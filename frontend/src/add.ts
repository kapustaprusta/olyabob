import { byId, closed, fileLimit, invalidLink, loadPage } from './main'
import { musicService, renderCard, showSong, signature, songLink, stopCard, type Song, type Story } from './card'
import { recorder } from './recorder'
import { createDraft, type Draft } from './draft'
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
const draftStatus = byId('draft-status')
const voice = recorder(changed)
const previewState = 'story-preview'

let api: string
let storage: ReturnType<typeof createDraft>
let music = true
let photo: { url: string, file: File } | undefined
let selection = 0
let decoding = false
let request: AbortController | undefined
let metadata: Promise<void> | undefined
let draft: Story
let previous: Draft['previous']

function saveDraft() {
  return storage.save({
    sender: sender.value, recipient: recipient.value, title: title.value, message: message.value,
    song: song.value, music, photo: photo?.file, voice: voice.recording, previous,
  })
}

function changed() {
  update()
  if (!editor.hidden) void saveDraft()
}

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
  next.disabled = fields.inert || voice.busy || decoding || !photo || invalidSong || required.some(field => !field.value.trim())
}

for (const field of [...required, song]) {
  field.addEventListener('focus', () => field.classList.toggle('just-focused', field.value === ''))
  field.addEventListener('blur', () => field.classList.remove('just-focused'))
  field.addEventListener('input', () => {
    field.classList.remove('just-focused')
    changed()
  })
}

function selectSong(selected: boolean) {
  music = selected
  if (music) voice.abandon()
  chooseSong.setAttribute('aria-pressed', String(music))
  chooseVoice.setAttribute('aria-pressed', String(!music))
  byId('song-panel').hidden = !music
  byId('voice-panel').hidden = music
  changed()
}
chooseSong.onclick = () => selectSong(true)
chooseVoice.onclick = () => selectSong(false)

photoButton.onclick = () => photoInput.click()
photoInput.onchange = () => {
  const file = photoInput.files?.[0]
  photoInput.value = ''
  void selectPhoto(file)
}
photoInput.addEventListener('cancel', () => void selectPhoto())

async function selectPhoto(file?: File) {
  const current = ++selection
  const status = byId('photo-status')
  status.textContent = ''
  decoding = false
  update()
  if (!file) return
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
  decoding = true
  update()
  try {
    await image.decode()
    if (selection !== current) return
    if (photo) URL.revokeObjectURL(photo.url)
    photo = { file, url }
    photoButton.replaceChildren(image)
    if (!editor.hidden) await saveDraft()
  } catch {
    if (selection === current) status.textContent = 'Не удалось прочитать фото. Выбери другое.'
  } finally {
    if (photo?.url !== url) URL.revokeObjectURL(url)
    if (selection === current) {
      decoding = false
      update()
    }
  }
}

function withTimeout(signal: AbortSignal, ms: number) {
  const timeout = AbortSignal.timeout(ms)
  return AbortSignal.any?.([signal, timeout]) ?? timeout
}

async function lookup(track: Song, signal: AbortSignal) {
  const link = songLink(track.url)
  if (!link || musicService(link) === link.hostname) return
  try {
    const response = await fetch(api + '/song?' + new URLSearchParams({ url: track.url }), {
      signal: withTimeout(signal, 6000),
    })
    if (!response.ok) return
    const result = await response.json()
    if (signal.aborted || typeof result.title !== 'string' || !result.title.trim()) return
    track.title = result.title.trim()
    if (typeof result.artist === 'string') track.artist = result.artist.trim()
    showSong(track)
  } catch { /* The original song link remains usable when metadata is unavailable. */ }
}

// Object URLs change on reload. Hash each file once, only when submitting or checking a retry.
const hashes = new WeakMap<Blob, string>()
async function digest(file: Blob) {
  let hash = hashes.get(file)
  if (!hash) {
    const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
    hash = btoa(String.fromCharCode(...new Uint8Array(bytes)))
    hashes.set(file, hash)
  }
  return hash
}

async function fingerprint() {
  const audio = draft.audio
  return JSON.stringify([
    draft.sender, draft.recipient, draft.title, draft.message, await digest(photo!.file),
    audio?.kind, audio?.kind === 'song' ? audio.url : null,
    audio?.kind === 'voice' ? [Math.round(audio.duration * 1000), await digest(voice.recording!.file)] : null,
  ])
}

async function openPreview() {
  if (!photo || next.disabled || editor.hidden) return
  voice.abandon()
  fields.inert = true
  next.disabled = true
  request = new AbortController()
  const { signal } = request
  const status = byId('preview-status')
  status.textContent = ''
  try {
    const response = await fetch(api + '/preview', {
      signal: withTimeout(signal, 10000), cache: 'no-store',
    })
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
    const audio = draft.audio
    const retry = previous && previous.content === await fingerprint() ? previous : undefined
    if (signal.aborted) return
    if (retry && audio?.kind === 'song') {
      audio.title = retry.title
      audio.artist = retry.artist
    }
    if (history.state !== previewState) history.pushState(previewState, '')
    submitStatus.textContent = ''
    show(preview)
    renderCard(draft)
    metadata = !retry && audio?.kind === 'song' ? lookup(audio, signal) : undefined
  } catch {
    if (!signal.aborted) status.textContent = 'Не удалось открыть предпросмотр. Попробуй ещё раз.'
  } finally {
    fields.inert = false
    update()
  }
}

next.onclick = openPreview
back.onclick = () => {
  back.disabled = true
  history.back()
}

window.addEventListener('popstate', () => {
  if (!confirmation.hidden || !api) return
  if (submit.disabled) {
    // Keep the submitted values immutable until we know whether the server saved them.
    if (history.state !== previewState) history.pushState(previewState, '')
    return
  }
  if (history.state === previewState) {
    void openPreview()
    return
  }
  request?.abort()
  metadata = undefined
  back.disabled = false
  stopCard()
  show(editor)
})

async function submission() {
  const audio = draft.audio
  const content = await fingerprint()
  if (previous?.content !== content) {
    const track = audio?.kind === 'song' ? audio : undefined
    previous = { content, id: crypto.randomUUID(), title: track?.title, artist: track?.artist }
  }

  const id = previous.id
  const body = new FormData()
  body.set('id', id)
  body.set('palette', String(draft.palette))
  for (const key of ['sender', 'recipient', 'title', 'message'] as const) body.set(key, draft[key])
  body.set('photo', photo!.file)
  if (audio?.kind === 'song') {
    body.set('song_url', audio.url)
    if (audio.title) body.set('song_title', audio.title)
    if (audio.artist) body.set('song_artist', audio.artist)
  } else if (audio?.kind === 'voice') {
    body.set('voice', voice.recording!.file)
    body.set('voice_duration_ms', String(Math.round(audio.duration * 1000)))
  }
  return { id, body }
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
  if (submit.disabled || preview.hidden) return
  submit.disabled = back.disabled = true
  submitStatus.textContent = ''
  byId('add-story-label').textContent = 'Добавляем…'
  try {
    await metadata
    const current = await submission()
    // Persist the UUID and song metadata before the first byte can reach the server.
    await saveDraft()
    const response = await fetch(api + '/stories', {
      method: 'POST', body: current.body, signal: AbortSignal.timeout(60000),
    })
    if (response.status === 409) {
      const conflict = await response.json().catch(() => null)
      if (conflict?.error === 'palette_changed' && isPalette(conflict.palette)) {
        draft.palette = conflict.palette
        applyPalette(preview, draft.palette)
        submitStatus.textContent = 'В альбоме появилась новая история. Проверь обновлённый цвет и нажми «Добавить историю» ещё раз.'
        return
      }
    }
    if (submissionErrors[response.status]) {
      submitStatus.textContent = submissionErrors[response.status]
      return
    }
    if (!response.ok || (await response.json()).id !== current.id) throw new Error('Story not confirmed')
    await storage.clear()
    history.replaceState(null, '')
    byId<HTMLImageElement>('confirmation-photo').src = draft.photo.url
    byId('confirmation-title').textContent = draft.title
    byId('confirmation-sender').textContent = signature(draft.sender)
    byId('confirmation-sender').hidden = false
    stopCard()
    show(confirmation)
    for (const field of [...required, song]) field.value = ''
    previous = undefined
  } catch {
    submitStatus.textContent = 'Не удалось добавить историю. Попробуй ещё раз.'
  } finally {
    byId('add-story-label').textContent = 'Добавить историю'
    submit.disabled = back.disabled = !confirmation.hidden
  }
}

loadPage('add', async base => {
  // Reload always starts in the editor, without a preview marker from the old document.
  if (history.state === previewState) history.replaceState(null, '')
  let restored = ''
  let warning = ''
  function showDraftStatus() {
    draftStatus.textContent = [restored, warning].filter(Boolean).join(' ')
  }
  storage = createDraft(base, () => {
    warning = 'Не удалось сохранить черновик на этом устройстве. Не закрывай страницу до отправки.'
    showDraftStatus()
  })
  try {
    const saved = await storage.load()
    if (saved) {
      sender.value = saved.sender
      recipient.value = saved.recipient
      title.value = saved.title
      message.value = saved.message
      song.value = saved.song
      previous = saved.previous
      if (saved.voice) voice.restore(saved.voice)
      selectSong(saved.music)
      if (saved.photo) await selectPhoto(saved.photo)
      restored = saved.partial || (saved.photo && !photo)
        ? 'Часть черновика восстановлена. Проверь фотографию и голосовое перед отправкой.'
        : 'Черновик восстановлен на этом устройстве.'
    }
  } catch {
    restored = 'Не удалось полностью восстановить черновик. Проверь поля и вложения.'
  }
  showDraftStatus()
  api = base
  editor.hidden = false
  update()
})
