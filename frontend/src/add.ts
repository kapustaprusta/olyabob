import { byId, closed, fileLimit, invalidLink, loadPage } from './main'
import { musicService, renderCard, showSong, songLink, stopCard, viewerState, type Song, type Story } from './card'
import { recorder } from './recorder'
import { createDraft, type Draft, type DraftPhoto } from './draft'
import PhotoWorker from './photo.worker?worker&inline'
import { applyPalette, isPalette } from './palettes'
import './add.css'

type Photo = { source: DraftPhoto, url: string, cancel?: () => void }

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
const photoButton = byId<HTMLButtonElement>('photo-button')
const photoList = byId('photo-list')
const photoStatus = byId('photo-status')
const photoLimit = 10
const photos: Photo[] = []
const song = byId<HTMLInputElement>('song')
const chooseSong = byId<HTMLButtonElement>('choose-song')
const chooseVoice = byId('choose-voice')
const next = byId<HTMLButtonElement>('preview-button')
const back = byId<HTMLButtonElement>('back-story')
const submit = byId<HTMLButtonElement>('add-story')
const submitLabel = byId('add-story-label')
const uploadProgress = byId<HTMLProgressElement>('upload-progress')
const submitStatus = byId('submit-status')
const draftStatus = byId('draft-status')
const voice = recorder(changed)
const previewState = 'story-preview'

let api: string
let storage: ReturnType<typeof createDraft>
let music = true
let decoding = false
let request: AbortController | undefined
let metadata: Promise<void> | undefined
let draft: Story | undefined
let previous: Draft['previous']

function saveDraft() {
  return storage.save({
    sender: sender.value, recipient: recipient.value, title: title.value, message: message.value,
    song: song.value, music, voice: voice.recording, previous,
    photos: photos.map(photo => photo.source),
  })
}

function changed() {
  update()
  if (!editor.hidden) void saveDraft()
}

function show(screen: HTMLElement) {
  if (screen !== editor) screen.querySelector('.submit-story')!.before(byId('card'))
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
  photoInput.disabled = photoButton.disabled = photos.length >= photoLimit
  photoButton.hidden = photos.length >= photoLimit
  next.disabled = fields.inert || voice.busy || decoding || !photos.length || invalidSong || required.some(field => !field.value.trim())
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
  const files = Array.from(photoInput.files ?? [])
  photoInput.value = ''
  void selectPhotos(files.map(file => ({
    file, needsCompression: file.size > 1024 * 1024 && file.type !== 'image/gif',
  })))
}

function movePhoto(from: number, to: number) {
  if (from === to || to < 0 || to >= photos.length) return
  const [photo] = photos.splice(from, 1)
  photos.splice(to, 0, photo)
  renderPhotos()
  changed()
  photoList.children[to].querySelector('img')!.focus({ preventScroll: true })
}

function enablePhotoOrder(image: HTMLImageElement, index: number) {
  let start: PointerEvent | undefined
  let target: Element | undefined

  function targetAt(event: PointerEvent) {
    return document.elementFromPoint(event.clientX, event.clientY)?.closest('#photo-list li') ?? undefined
  }

  function reset() {
    start = undefined
    image.classList.remove('dragging')
    image.style.translate = ''
    target?.classList.remove('drop-target')
    target = undefined
  }

  image.draggable = false
  image.tabIndex = 0
  image.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight')
  image.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return
    start = event
    image.focus({ preventScroll: true })
    image.setPointerCapture(event.pointerId)
  }
  image.onpointermove = event => {
    if (event.pointerId !== start?.pointerId) return
    const dx = event.clientX - start.clientX
    const dy = event.clientY - start.clientY
    if (!image.classList.contains('dragging') && Math.hypot(dx, dy) < 6) return
    image.classList.add('dragging')
    image.style.translate = `${dx}px ${dy}px`
    target?.classList.remove('drop-target')
    target = targetAt(event)
    target?.classList.add('drop-target')
  }
  image.onpointerup = event => {
    if (event.pointerId !== start?.pointerId) return
    const drop = image.classList.contains('dragging') && targetAt(event)
    reset()
    if (drop) movePhoto(index, Array.from(photoList.children).indexOf(drop))
  }
  image.onpointercancel = image.onlostpointercapture = reset
  image.onkeydown = event => {
    if (event.key === 'Escape') reset()
    if (start || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    movePhoto(index, index + (event.key === 'ArrowLeft' ? -1 : 1))
  }
}

function showThumbnail(item: Element, image: HTMLImageElement, index: number) {
  image.alt = 'Фото ' + (index + 1)
  if (photos.length > 1) enablePhotoOrder(image, index)
  item.removeAttribute('aria-busy')
  item.prepend(image)
}

function renderPhotos() {
  photoButton.textContent = photos.length ? 'Добавить ещё' : 'Добавить фото'
  photoList.replaceChildren(...photos.map((photo, index) => {
    const item = document.createElement('li')
    if (photo.url) {
      const image = new Image()
      image.src = photo.url
      showThumbnail(item, image, index)
    } else {
      item.setAttribute('aria-busy', 'true')
    }
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.setAttribute('aria-label', 'Удалить фото ' + (index + 1))
    remove.onclick = () => {
      photo.cancel?.()
      if (photo.url) URL.revokeObjectURL(photo.url)
      photos.splice(index, 1)
      photoStatus.textContent = ''
      renderPhotos()
      changed()
      const buttons = photoList.querySelectorAll('button')
      const target = buttons[index] ?? buttons[index - 1] ?? photoButton
      target.focus()
    }
    item.append(remove)
    return item
  }))
}

function compressPhoto(photo: Photo) {
  const { file } = photo.source
  if (!window.OffscreenCanvas) return file
  // A failed or stalled encoder must not prevent submitting the original.
  return new Promise<File>(resolve => {
    const worker = new PhotoWorker()
    const cancel = () => finish()
    const timeout = window.setTimeout(cancel, 30000)
    function finish(blob?: Blob) {
      clearTimeout(timeout)
      photo.cancel = undefined
      worker.terminate()
      resolve(blob ? new File([blob], file.name, { type: blob.type, lastModified: file.lastModified }) : file)
    }
    photo.cancel = cancel
    worker.onmessage = event => finish(event.data)
    worker.onerror = worker.onmessageerror = cancel
    worker.postMessage(file)
  }).catch(() => {
    photo.cancel?.()
    return file
  })
}

async function selectPhotos(files: DraftPhoto[], restoring = false) {
  photoStatus.textContent = ''
  if (!files.length) return
  if (files.length + photos.length > photoLimit) {
    photoStatus.textContent = `В одной истории может быть не больше ${photoLimit} фото.`
    return
  }
  const accepted = photoInput.accept.split(',')
  if (files.some(({ file }) => file.size > fileLimit)) {
    photoStatus.textContent = 'Выбери фото до 20 МБ каждое.'
    return
  }
  if (files.some(({ file }) => !accepted.includes(file.type))) {
    photoStatus.textContent = 'Подойдут фотографии в формате JPEG, PNG, GIF или WebP.'
    return
  }
  photos.push(...files.map(source => ({ source, url: '' })))
  // Persist the whole selection before the first worker or image decode can stall.
  if (!restoring) void saveDraft()
  renderPhotos()
  const running = decoding
  decoding = true
  update()
  if (running) return
  // Process one full-size photo at a time, including any added while this loop is running.
  try {
    while (true) {
      const photo = photos.find(item => !item.url)
      if (!photo) break
      const { source } = photo
      const file = source.needsCompression ? await compressPhoto(photo) : source.file
      if (!photos.includes(photo)) continue
      const url = URL.createObjectURL(file)
      try {
        const image = new Image()
        image.src = url
        photo.cancel = () => image.removeAttribute('src')
        await image.decode()
        const index = photos.indexOf(photo)
        if (index < 0) continue
        if (source.needsCompression) storage.finishPhoto(source, file)
        photo.url = url
        // Keep focus and any drag in progress on the other thumbnails.
        showThumbnail(photoList.children[index], image, index)
      } catch {
        const index = photos.indexOf(photo)
        if (index < 0) continue
        photos.splice(index, 1)
        if (!restoring) void saveDraft()
        photoStatus.textContent = 'Не удалось прочитать фото. Проверь выбранные файлы.'
        renderPhotos()
        update()
      } finally {
        photo.cancel = undefined
        if (!photo.url) URL.revokeObjectURL(url)
      }
      if (photos.every(item => item.url)) await storage.flush()
    }
  } finally {
    decoding = false
    update()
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
    if (link.hostname === 'spotify.link' && typeof result.resolvedUrl === 'string') track.resolvedUrl = result.resolvedUrl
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

async function fingerprint(draft: Story) {
  const audio = draft.audio
  const images = []
  for (const photo of photos) images.push(await digest(photo.source.file))
  // Preserve the fingerprint of pending submissions from the single-photo form.
  return JSON.stringify([
    draft.sender, draft.recipient, draft.title, draft.message, images.length === 1 ? images[0] : images,
    audio?.kind, audio?.kind === 'song' ? audio.url : null,
    audio?.kind === 'voice' ? [Math.round(audio.duration * 1000), await digest(voice.recording!.file)] : null,
  ])
}

async function openPreview() {
  if (!photos.length || next.disabled || editor.hidden) return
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
      photo: photos[0], photos,
      audio: music ? (url ? { kind: 'song', url } : null) : voice.recording ?? null,
    }
    const audio = draft.audio
    const retry = previous && previous.content === await fingerprint(draft) ? previous : undefined
    if (signal.aborted) return
    if (retry && audio?.kind === 'song') {
      audio.title = retry.title
      audio.artist = retry.artist
      audio.resolvedUrl = retry.resolvedUrl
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
  if (!confirmation.hidden || !api || history.state === viewerState) return
  if (submit.disabled) {
    // Keep the submitted values immutable until we know whether the server saved them.
    if (history.state !== previewState) history.pushState(previewState, '')
    return
  }
  if (history.state === previewState) {
    if (preview.hidden) void openPreview()
    return
  }
  request?.abort()
  metadata = undefined
  back.disabled = false
  stopCard()
  show(editor)
})

async function submission(draft: Story) {
  const audio = draft.audio
  const content = await fingerprint(draft)
  if (previous?.content !== content) {
    const track = audio?.kind === 'song' ? audio : undefined
    previous = { content, id: crypto.randomUUID(), title: track?.title, artist: track?.artist, resolvedUrl: track?.resolvedUrl }
  }

  const id = previous.id
  const body = new FormData()
  body.set('id', id)
  body.set('palette', String(draft.palette))
  for (const key of ['sender', 'recipient', 'title', 'message'] as const) body.set(key, draft[key])
  for (const photo of photos) body.append('photo', photo.source.file)
  if (audio?.kind === 'song') {
    body.set('song_url', audio.resolvedUrl || audio.url)
    if (audio.title) body.set('song_title', audio.title)
    if (audio.artist) body.set('song_artist', audio.artist)
  } else if (audio?.kind === 'voice') {
    body.set('voice', voice.recording!.file)
    body.set('voice_duration_ms', String(Math.round(audio.duration * 1000)))
  }
  return { id, body }
}

const submissionErrors: Record<number, string> = {
  400: 'Не удалось добавить историю. Проверь поля и ссылку на музыку.',
  404: invalidLink,
  409: 'Эта история уже была отправлена с другими данными. Проверь поздравление.',
  410: closed,
  413: 'Файлы слишком большие. Выбери фото поменьше или сократи запись.',
  415: 'Не удалось прочитать файл. Попробуй другое фото или перезапиши голосовое.',
}

function uploadStory(body: FormData) {
  return new Promise<XMLHttpRequest>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', api + '/stories')
    xhr.timeout = 10 * 60 * 1000
    xhr.responseType = 'json'
    xhr.upload.onprogress = event => {
      if (!event.lengthComputable || !event.total) return
      const percent = Math.floor(event.loaded * 100 / event.total)
      uploadProgress.value = percent
      submitLabel.textContent = `Отправляем… ${percent}%`
    }
    xhr.upload.onload = () => {
      uploadProgress.value = 100
      submitLabel.textContent = 'Сохраняем историю…'
    }
    xhr.onload = () => resolve(xhr)
    xhr.onerror = xhr.onabort = xhr.ontimeout = reject
    uploadProgress.removeAttribute('value')
    uploadProgress.hidden = false
    submitLabel.textContent = 'Отправляем…'
    xhr.send(body)
  })
}

submit.onclick = async () => {
  if (submit.disabled || preview.hidden || !draft) return
  submit.disabled = back.disabled = true
  byId('photo-open').inert = true
  submitStatus.textContent = ''
  submitLabel.textContent = 'Готовим историю…'
  try {
    await metadata
    const current = await submission(draft)
    // Persist the UUID and song metadata before the first byte can reach the server.
    await saveDraft()
    const { status, response } = await uploadStory(current.body)
    if (status === 409 && response?.error === 'palette_changed' && isPalette(response.palette)) {
      draft.palette = response.palette
      applyPalette(preview, draft.palette)
      submitStatus.textContent = 'В альбоме появилась новая история. Проверь обновлённый цвет и нажми «Добавить историю» ещё раз.'
      return
    }
    if (submissionErrors[status]) {
      submitStatus.textContent = submissionErrors[status]
      return
    }
    if (status < 200 || status >= 300 || response?.id !== current.id) throw new Error('Story not confirmed')
    await storage.clear()
    history.replaceState(null, '')
    // A retry can confirm an earlier submission with a different palette.
    if (isPalette(response.palette)) draft.palette = response.palette
    // The album keeps the resolved link and uses the standard voice waveform.
    if (draft.audio?.kind === 'song' && draft.audio.resolvedUrl) draft.audio.url = draft.audio.resolvedUrl
    if (draft.audio?.kind === 'voice') draft.audio = { ...draft.audio, wave: undefined }
    show(confirmation)
    renderCard(draft)
    photoList.replaceChildren()
    photoStatus.textContent = ''
    for (const field of [...required, song]) field.value = ''
    draft = undefined
    previous = undefined
  } catch {
    submitStatus.textContent = 'Не удалось добавить историю. Попробуй ещё раз.'
  } finally {
    uploadProgress.hidden = true
    submitLabel.textContent = 'Добавить историю'
    submit.disabled = back.disabled = false
    byId('photo-open').inert = false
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
  byId('another-story').onclick = () => {
    // The confirmation card uses the local photos and recording until it closes.
    stopCard()
    for (const photo of photos.splice(0)) URL.revokeObjectURL(photo.url)
    renderPhotos()
    voice.clear()
    selectSong(true)
    restored = ''
    showDraftStatus()
    show(editor)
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
      await selectPhotos(saved.photos, true)
      if (saved.photoCount !== photos.length) {
        restored = `Часть черновика восстановлена. Сохранилось ${photos.length} из ${saved.photoCount} фото. Добавь недостающие снимки и проверь голосовое.`
      } else {
        restored = saved.partial
          ? 'Часть черновика восстановлена. Проверь фотографии и голосовое перед отправкой.'
          : 'Черновик восстановлен на этом устройстве.'
      }
    }
  } catch {
    restored = 'Не удалось полностью восстановить черновик. Проверь поля и вложения.'
  }
  showDraftStatus()
  api = base
  editor.hidden = false
  update()
})
