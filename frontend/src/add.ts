import { byId, closed, fileLimit, invalidLink, loadPage } from './main'
import { musicService, renderCard, showSong, signature, songLink, stopCard, type Song, type Story } from './card'
import { recorder } from './recorder'
import { applyPalette, isPalette } from './palettes'
import './add.css'

const editor = byId('story')
const fields = editor.querySelector<HTMLElement>('.fields')!
const preview = byId('preview')
const confirmation = byId('confirmation')
const sender = byId<HTMLInputElement>('sender')
const recipient = byId<HTMLInputElement>('recipient')
const title = byId<HTMLInputElement>('title')
const message = byId<HTMLTextAreaElement>('message')
const required = [sender, recipient, title, message]
const photoInput = byId<HTMLInputElement>('photo-file')
const photoButton = byId('photo-button')
const song = byId<HTMLInputElement>('song')
const chooseSong = byId<HTMLButtonElement>('choose-song')
const chooseVoice = byId('choose-voice')
const next = byId<HTMLButtonElement>('preview-button')
const back = byId<HTMLButtonElement>('back-story')
const submit = byId<HTMLButtonElement>('add-story')
const submitStatus = byId('submit-status')
const voice = recorder(update)

let api: string
let music = true
let photo: { url: string, file: File } | undefined
let selection = 0
let request: AbortController | undefined
let metadata: Promise<void> | undefined
let draft: Story
let previous: { content: string, id: string, body: FormData } | undefined

function show(screen: HTMLElement) {
  for (const step of [editor, preview, confirmation]) step.hidden = screen !== step
  const target = screen.querySelector('h1') ?? screen
  target.focus({ preventScroll: true })
  window.scrollTo(0, 0)
}

function update() {
  const invalidSong = music && !!song.value.trim() && !songLink(song.value.trim())
  song.setAttribute('aria-invalid', String(invalidSong))
  byId('song-status').textContent = invalidSong ? 'Вставь ссылку, которая начинается с https:// или http://.' : ''
  chooseSong.disabled = voice.active
  next.disabled = fields.inert || voice.busy || !photo || invalidSong || required.some(field => !field.value.trim())
}

for (const field of [...required, song]) {
  field.addEventListener('focus', () => field.classList.toggle('just-focused', field.value === ''))
  field.addEventListener('blur', () => field.classList.remove('just-focused'))
  field.addEventListener('input', () => {
    field.classList.remove('just-focused')
    update()
  })
}

function selectSong(selected: boolean) {
  music = selected
  if (music) voice.abandon()
  chooseSong.setAttribute('aria-pressed', String(music))
  chooseVoice.setAttribute('aria-pressed', String(!music))
  byId('song-panel').hidden = !music
  byId('voice-panel').hidden = music
  update()
}
chooseSong.onclick = () => selectSong(true)
chooseVoice.onclick = () => selectSong(false)

photoButton.onclick = () => photoInput.click()
photoInput.onchange = async () => {
  const file = photoInput.files?.[0]
  if (!file) return
  const current = ++selection
  const status = byId('photo-status')
  status.textContent = ''
  if (photo) URL.revokeObjectURL(photo.url)
  photo = undefined
  photoButton.textContent = 'Добавить фото'
  update()
  if (file.size > fileLimit) {
    status.textContent = 'Выбери фото до 20 МБ.'
    return
  }
  if (!photoInput.accept.split(',').includes(file.type)) {
    status.textContent = 'Подойдёт фотография в формате JPEG, PNG, GIF или WebP.'
    return
  }
  const image = new Image()
  image.alt = 'Заменить фото'
  const url = URL.createObjectURL(file)
  image.src = url
  try {
    await image.decode()
    if (selection !== current) return
    photo = { file, url }
    photoButton.replaceChildren(image)
    update()
  } catch {
    if (selection === current) status.textContent = 'Не удалось прочитать фото. Выбери другое.'
  } finally {
    if (photo?.url !== url) URL.revokeObjectURL(url)
  }
}

async function lookup(track: Song, signal: AbortSignal) {
  const link = songLink(track.url)
  if (!link || musicService(link) === link.hostname) return
  try {
    const response = await fetch(api + '/song?' + new URLSearchParams({ url: track.url }), {
      signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    })
    if (!response.ok) return
    const result = await response.json()
    if (signal.aborted || typeof result.title !== 'string' || !result.title.trim()) return
    track.title = result.title.trim()
    if (typeof result.artist === 'string') track.artist = result.artist.trim()
    showSong(track)
  } catch { /* The original song link remains usable when metadata is unavailable. */ }
}

next.onclick = async () => {
  if (!photo || next.disabled) return
  voice.abandon()
  fields.inert = true
  next.disabled = true
  const status = byId('preview-status')
  status.textContent = ''
  try {
    const response = await fetch(api + '/preview', { signal: AbortSignal.timeout(10000), cache: 'no-store' })
    if (response.status === 404 || response.status === 410) {
      status.textContent = response.status === 410 ? closed : invalidLink
      return
    }
    const result = await response.json()
    if (!response.ok || !isPalette(result.palette)) throw new Error('Preview unavailable')
    const url = song.value.trim()
    draft = {
      palette: result.palette,
      sender: sender.value.trim(), recipient: recipient.value.trim(),
      title: title.value.trim(), message: message.value.trim(),
      photo: { url: photo.url },
      audio: music ? (url ? { kind: 'song', url } : null) : voice.recording ?? null,
    }
    submitStatus.textContent = ''
    show(preview)
    renderCard(draft)
    if (draft.audio?.kind === 'song') {
      request = new AbortController()
      metadata = lookup(draft.audio, request.signal)
    }
  } catch {
    status.textContent = 'Не удалось открыть предпросмотр. Попробуй ещё раз.'
  } finally {
    fields.inert = false
    update()
  }
}

back.onclick = () => {
  request?.abort()
  metadata = undefined
  stopCard()
  show(editor)
}

function submission() {
  // A retry must reuse both the UUID and the multipart values, even after returning to the editor.
  const content = JSON.stringify([draft.sender, draft.recipient, draft.title, draft.message,
    draft.photo.url, draft.audio?.kind, draft.audio?.url])
  if (previous?.content === content) {
    // A fresh preview may have a new palette. The server recognises an already saved UUID.
    previous.body.set('palette', String(draft.palette))
    return previous
  }

  const id = crypto.randomUUID()
  const body = new FormData()
  body.set('id', id)
  body.set('palette', String(draft.palette))
  for (const key of ['sender', 'recipient', 'title', 'message'] as const) body.set(key, draft[key])
  body.set('photo', photo!.file)
  const audio = draft.audio
  if (audio?.kind === 'song') {
    body.set('song_url', audio.url)
    if (audio.title) body.set('song_title', audio.title)
    if (audio.artist) body.set('song_artist', audio.artist)
  } else if (audio?.kind === 'voice') {
    body.set('voice', voice.recording!.file)
    body.set('voice_duration_ms', String(Math.round(audio.duration * 1000)))
  }
  previous = { content, id, body }
  return previous
}

const submissionErrors: Record<number, string> = {
  400: 'Не удалось добавить историю. Проверь поля и ссылку на песню.',
  404: invalidLink,
  409: 'Эта история уже была отправлена с другими данными. Проверь поздравление.',
  410: closed,
  413: 'Файлы слишком большие. Выбери фото поменьше или сократи запись.',
  415: 'Не удалось прочитать файл. Попробуй другое фото или перезапиши голосовое.',
}

submit.onclick = async () => {
  if (submit.disabled) return
  submit.disabled = back.disabled = true
  submitStatus.textContent = ''
  byId('add-story-label').textContent = 'Добавляем…'
  try {
    await metadata
    const current = submission()
    const response = await fetch(api + '/stories', {
      method: 'POST', body: current.body, signal: AbortSignal.timeout(60000),
    })
    if (response.status === 409) {
      const conflict = await response.json().catch(() => null)
      if (conflict?.error === 'palette_changed' && isPalette(conflict.palette)) {
        draft.palette = conflict.palette
        applyPalette(preview, draft.palette)
        current.body.set('palette', String(draft.palette))
        submitStatus.textContent = 'В альбоме появилась новая история. Проверь обновлённый цвет и нажми «Добавить историю» ещё раз.'
        return
      }
    }
    if (submissionErrors[response.status]) {
      submitStatus.textContent = submissionErrors[response.status]
      return
    }
    if (!response.ok || (await response.json()).id !== current.id) throw new Error('Story not confirmed')
    byId<HTMLImageElement>('confirmation-photo').src = draft.photo.url
    byId('confirmation-title').textContent = draft.title
    byId('confirmation-sender').textContent = signature(draft.sender)
    byId('confirmation-sender').hidden = false
    stopCard()
    show(confirmation)
    previous = undefined
  } catch {
    submitStatus.textContent = 'Не удалось добавить историю. Попробуй ещё раз.'
  } finally {
    byId('add-story-label').textContent = 'Добавить историю'
    submit.disabled = back.disabled = false
  }
}

loadPage('add', base => {
  api = base
  editor.hidden = false
  update()
})
