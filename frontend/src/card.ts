import { byId } from './main'
import { player } from './player'
import { applyPalette } from './palettes'
import card from './card.html?raw'
import './card.css'

export type Song = { kind: 'song', url: string, title?: string, artist?: string, resolvedUrl?: string }
export type Voice = { kind: 'voice', url: string, duration: number, wave?: string }
type Photo = { url: string, thumbnailUrl?: string }
export type Story = {
  palette: number
  sender: string
  recipient: string
  title: string
  message: string
  photo: Photo
  photos?: Photo[]
  audio: Song | Voice | null
}

export function signature(sender: string) {
  const name = sender.trim().replace(/^от\s+/i, '')
  return 'от ' + name
}

export function songLink(value: string) {
  if (!/^https?:\/\/[^\s/\\][^\s\\]*$/i.test(value)) return null
  try {
    const url = new URL(value)
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url
  } catch { /* The field can be empty or partially typed. */ }
  return null
}

export function musicService(url: URL) {
  switch (url.hostname) {
    case 'open.spotify.com':
    case 'spotify.link': return 'Spotify'
    case 'music.apple.com':
    case 'embed.music.apple.com': return 'Apple Music'
    case 'music.yandex.ru': return 'Яндекс Музыка'
    default: return url.hostname
  }
}

// Use the original link so the label survives a failed lookup and works for older stories.
export function musicLabel(url: URL | null) {
  if (!url) return 'Песня'
  switch (url.hostname) {
    case 'open.spotify.com': {
      const match = url.pathname.match(/^\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(?:embed\/)?(album|playlist)\/[a-z0-9]{22}\/?$/i)
      if (match) return match[1].toLowerCase() === 'playlist' ? 'Плейлист' : 'Альбом'
      break
    }
    case 'music.apple.com':
    case 'embed.music.apple.com':
      if (/^\/[a-z]{2}\/playlist\/(?:[^/]+\/)?pl\.[a-zA-Z0-9_-]{1,128}\/?$/.test(url.pathname)) return 'Плейлист'
      if (/^\/[a-z]{2}\/album\/(?:[^/]+\/)?\d{1,18}\/?$/.test(url.pathname) && !url.searchParams.has('i')) return 'Альбом'
      break
    case 'music.yandex.ru':
      if (/^\/(?:users\/[\w-][\w.-]{0,127}\/)?playlists\/(?:(?:lk|pl|ch)\.)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\/?$/i.test(url.pathname) ||
          /^\/users\/[\w-][\w.-]{0,127}\/playlists\/\d{1,18}\/?$/.test(url.pathname)) return 'Плейлист'
      if (/^\/album\/\d{1,18}\/?$/.test(url.pathname)) return 'Альбом'
  }
  return 'Песня'
}

// Only the bundled template is markup. All submitted text is rendered with textContent.
const article = byId('card')
article.innerHTML = card
const figure = article.querySelector('figure')!
const media = article.querySelector<HTMLElement>('.cover-media')!
const caption = byId('caption')
const songBadge = byId<HTMLAnchorElement>('song-badge')
const audioBadge = byId('audio-badge')
const status = byId('audio-status')
const voice = player('cover-voice', 'audio-badge', 'voice-duration', 'cover-wave', 'audio-status')
const wave = byId('cover-wave').querySelector('path')!
const defaultWave = wave.getAttribute('d')!
const photoTemplate = byId<HTMLImageElement>('cover-photo')
const missing = media.querySelector<HTMLElement>('.photo-unavailable')!
const controls = byId('photo-controls')
const counter = byId('photo-position')
const opener = byId<HTMLButtonElement>('photo-open')
const viewer = byId<HTMLDialogElement>('photo-viewer')
export const viewerState = 'photo-viewer'
const frame = byId('viewer-frame')
// Reuse list requests in the carousel, keeping at most two ten-photo stories in memory.
const thumbnails = new Map<string, HTMLImageElement>()
const thumbnailLimit = 20
// Keep loaded originals for the lifetime of the album page, across story changes.
const originals = new Map<string, HTMLImageElement>()
const queuedOriginals = new Set<string>()
const backgroundLoads = new Map<string, HTMLImageElement>()
const backgroundLimit = 2
const connection = (navigator as Navigator & { connection?: { saveData: boolean } }).connection
let pendingPhoto: { original?: HTMLImageElement } | undefined
let photos: Photo[] = []
let index = 0
let visibleIndex = 0
let swipe: PointerEvent | undefined
let swiped = false

function loadImage(url: string, priority: 'high' | 'low') {
  const image = photoTemplate.cloneNode() as HTMLImageElement
  image.fetchPriority = priority
  image.src = url
  return image
}

export function thumbnailUrl(photo: Photo) {
  // Older album responses can omit the thumbnail link for a newly added slide.
  return photo.thumbnailUrl ?? photo.url + '?size=thumb'
}

function thumbnailFor(photo: Photo, priority: 'high' | 'low' = 'high') {
  // The form already has a local file. Keep its temporary URL out of the album cache.
  if (photo.url.startsWith('blob:')) return loadImage(photo.url, priority)
  const url = thumbnailUrl(photo)
  let image = thumbnails.get(url)
  if (!image || (image.complete && !image.naturalWidth)) {
    image = loadImage(url, priority)
  } else if (priority === 'high') {
    image.fetchPriority = 'high'
  }
  thumbnails.delete(url)
  thumbnails.set(url, image)
  if (thumbnails.size > thumbnailLimit) thumbnails.delete(thumbnails.keys().next().value!)
  return image
}

export function preloadNeighbors({ photos }: Story) {
  if (connection?.saveData || !photos || photos.length < 2) return
  // Both arrows wrap, so the second and last slides are one tap from the cover.
  thumbnailFor(photos[1], 'low')
  if (photos.length > 2) thumbnailFor(photos[photos.length - 1], 'low')
}

function startQueuedOriginal(url: string, priority: 'high' | 'low') {
  queuedOriginals.delete(url)
  const image = loadImage(url, priority)
  backgroundLoads.set(url, image)
  const finish = () => {
    image.onload = image.onerror = null
    backgroundLoads.delete(url)
    loadQueuedOriginals()
  }
  // Let the browser defer decoding offscreen photos until they are needed.
  image.onerror = finish
  image.onload = () => {
    image.hidden = false
    originals.set(url, image)
    // The thumbnail can fail before the background download finishes.
    if (!viewer.open && !pendingPhoto && !missing.hidden && photos[index]?.url === url) displayPhoto(image)
    finish()
  }
}

function loadQueuedOriginals() {
  if (connection?.saveData) return
  for (const url of queuedOriginals) {
    if (backgroundLoads.size >= backgroundLimit) break
    startQueuedOriginal(url, 'low')
  }
}

export function preloadOriginals(stories: Story[]) {
  if (connection?.saveData) return
  for (const story of stories) {
    for (const { url } of story.photos?.length ? story.photos : [story.photo]) {
      if (!originals.has(url) && !backgroundLoads.has(url)) queuedOriginals.add(url)
    }
  }
  // Start after the list thumbnails have been requested.
  if (queuedOriginals.size) requestAnimationFrame(loadQueuedOriginals)
}

// Keep the first visible aspect ratio for this slide, including thumbnail rounding.
function sizeViewer(image: HTMLImageElement) {
  viewer.style.setProperty('--photo-ratio', String(image.naturalWidth / image.naturalHeight))
}

function displayPhoto(image: HTMLImageElement) {
  const current = byId('cover-photo')
  if (viewer.open && !image.hidden && (visibleIndex !== index || current.hidden)) sizeViewer(image)
  visibleIndex = index
  image.alt = photos.length > 1 ? `Фото ${index + 1} из ${photos.length}` : 'Фото из истории'
  image.classList.toggle('is-portrait', image.naturalHeight > image.naturalWidth)
  if (current !== image) current.replaceWith(image)
  opener.disabled = false
  missing.hidden = !image.hidden
  counter.textContent = `${index + 1}/${photos.length}`
}

function cancelPhoto() {
  // Only cancel a download started by the viewer. Shared downloads keep running.
  pendingPhoto?.original?.removeAttribute('src')
  pendingPhoto = undefined
  media.removeAttribute('aria-busy')
  counter.removeAttribute('aria-busy')
  frame.removeAttribute('aria-busy')
}

async function showPhoto(position: number) {
  cancelPhoto()
  index = (position + photos.length) % photos.length
  const photo = photos[index]
  // The form already shows the original. Keep its temporary URL out of the album cache.
  const loadOriginal = viewer.open && !photo.url.startsWith('blob:')
  const cached = loadOriginal && originals.get(photo.url)
  if (cached) {
    displayPhoto(cached)
    return
  }

  const keep = viewer.open && visibleIndex === index && !byId('cover-photo').hidden
  const busy = viewer.open ? frame : controls.hidden ? media : counter
  busy.setAttribute('aria-busy', 'true')
  // Jump the queue on tap, but let the album finish the download even if the viewer closes.
  if (loadOriginal && queuedOriginals.has(photo.url)) startQueuedOriginal(photo.url, 'high')
  const shared = loadOriginal ? backgroundLoads.get(photo.url) : undefined
  if (shared) shared.fetchPriority = 'high'
  const request = { original: loadOriginal && !shared ? loadImage(photo.url, 'high') : undefined }
  pendingPhoto = request
  const next = shared ?? request.original ?? thumbnailFor(photo)
  const thumb = loadOriginal && !keep ? thumbnailFor(photo) : undefined
  // The preview may finish after the original, or after the user has moved on.
  const preview = thumb?.decode().then(() => {
    if (pendingPhoto !== request) return
    thumb.hidden = false
    displayPhoto(thumb)
  }, () => {})
  try {
    await next.decode()
    next.hidden = false
  } catch {
    if (pendingPhoto !== request) return
    await preview
    next.hidden = true
  }
  if (pendingPhoto !== request) return
  pendingPhoto = undefined
  busy.removeAttribute('aria-busy')
  if (request.original && !next.hidden) originals.set(photo.url, next)
  if (!viewer.open && next.hidden) displayPhoto(originals.get(photo.url) ?? next)
  else if (!next.hidden || (!keep && byId('cover-photo') !== thumb)) displayPhoto(next)
}

byId('photo-prev').onclick = () => showPhoto(index - 1)
byId('photo-next').onclick = () => showPhoto(index + 1)

document.addEventListener('keydown', event => {
  if (photos.length < 2 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  showPhoto(index + (event.key === 'ArrowLeft' ? -1 : 1))
})
for (const area of [media, viewer]) {
  area.onpointerdown = event => {
    swiped = false
    const target = event.target as Element
    if (photos.length < 2 || !event.isPrimary || event.button !== 0 || target.closest('button:not(#photo-open),a')) return
    swipe = event
    const capture = opener.contains(target) ? opener : area
    capture.setPointerCapture(event.pointerId)
  }
  area.onpointercancel = () => { swipe = undefined }
  area.onpointerup = event => {
    if (!swipe || swipe.pointerId !== event.pointerId) return
    const dx = event.clientX - swipe.clientX
    const dy = event.clientY - swipe.clientY
    swipe = undefined
    swiped = Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy)
    if (swiped) showPhoto(index + (dx < 0 ? 1 : -1))
  }
}

function closeViewer() {
  if (!viewer.open) return
  cancelPhoto()
  index = visibleIndex
  const thumbnail = thumbnails.get(thumbnailUrl(photos[index]))
  if (thumbnail?.naturalWidth && thumbnail.complete) {
    thumbnail.hidden = false
    displayPhoto(thumbnail)
  }
  missing.textContent = 'Открыть фото'
  opener.replaceChildren(byId('cover-photo'), missing)
  songBadge.before(controls)
  viewer.close()
}

function enablePhotoViewer() {
  function openViewer() {
    if (viewer.open || opener.disabled || !photos.length) return
    const photo = byId<HTMLImageElement>('cover-photo')
    opener.focus({ preventScroll: true })
    if (!photo.hidden) sizeViewer(photo)
    // Use a thumbnail or local file for the backdrop without refetching a remote original.
    if (!photo.hidden && (photo.src.startsWith('blob:') || photo.getAttribute('src') !== photos[visibleIndex].url)) {
      const snapshot = photo.cloneNode() as HTMLImageElement
      snapshot.removeAttribute('id')
      snapshot.alt = ''
      opener.replaceChildren(snapshot)
    }
    missing.textContent = 'Фото недоступно'
    frame.append(photo, missing, controls)
    viewer.showModal()
    showPhoto(visibleIndex)
  }

  // Keep the story URL and its current slide while Back dismisses the viewer.
  opener.onclick = event => {
    if (event.detail && swiped) return
    history.pushState(viewerState, '')
    openViewer()
  }
  window.addEventListener('popstate', event => {
    if (event.state !== viewerState) closeViewer()
    // Forward can revisit a closed photo while the form is submitting.
    else if (opener.inert) history.back()
    else openViewer()
  })
  // Reload starts on the card. Return to its existing history entry.
  if (history.state === viewerState) history.back()

  // Pointer capture can send a click on the photo to the dialog. Only dismiss a tap on the backdrop.
  let backdropPress: PointerEvent | undefined
  viewer.addEventListener('pointerdown', event => {
    backdropPress = event.isPrimary && event.target === viewer ? event : undefined
  })
  viewer.onclick = event => {
    if (!backdropPress || event.target !== viewer) return
    const { clientX, clientY } = event
    if (Math.hypot(clientX - backdropPress.clientX, clientY - backdropPress.clientY) > 10) return
    if (document.elementFromPoint(clientX, clientY) === viewer) history.back()
  }
  viewer.oncancel = event => {
    event.preventDefault()
    history.back()
  }
}
enablePhotoViewer()

function fitCaption() {
  if (!media.clientHeight) return
  figure.classList.remove('long-caption')
  if (caption.getBoundingClientRect().height > media.clientHeight * 0.87) {
    figure.classList.add('long-caption')
  }
}
new ResizeObserver(fitCaption).observe(media)
document.fonts.addEventListener('loadingdone', fitCaption)

export function showSong(song: Song) {
  const url = songLink(song.url)
  if (!url) {
    status.textContent = 'Ссылка на музыку недоступна.'
    return
  }
  const label = musicLabel(song.resolvedUrl ? songLink(song.resolvedUrl) : url)
  const name = song.title || label
  const subtitle = (label === 'Плейлист' ? song.title && label : song.artist) || musicService(url)
  byId('song-title').textContent = name
  byId('song-artist').textContent = subtitle
  songBadge.title = name + ' · ' + subtitle
  songBadge.setAttribute('aria-label', songBadge.title + '. Открыть в новой вкладке')
  songBadge.href = url.href
  songBadge.hidden = false
}

audioBadge.onclick = voice.toggle

export function stopCard() {
  closeViewer()
  photos = []
  swipe = undefined
  cancelPhoto()
  opener.disabled = true
  photoTemplate.hidden = missing.hidden = true
  byId('cover-photo').replaceWith(photoTemplate)
  controls.hidden = true
  songBadge.hidden = audioBadge.hidden = true
  songBadge.removeAttribute('href')
  voice.clear()
  status.textContent = ''
}

export function renderCard(story: Story) {
  stopCard()
  applyPalette(article.parentElement!, story.palette)
  photos = story.photos?.length ? story.photos : [story.photo]
  controls.hidden = photos.length < 2
  counter.textContent = `1/${photos.length}`
  if (!photos[0].url.startsWith('blob:') && !connection?.saveData) {
    for (let i = 0; i < photos.length; i++) {
      thumbnailFor(photos[i], i < 2 || i === photos.length - 1 ? 'high' : 'low')
    }
  }
  showPhoto(0)
  caption.textContent = story.recipient + ' ' + signature(story.sender)
  byId('card-title').textContent = story.title
  byId('card-message').textContent = story.message
  fitCaption()
  const audio = story.audio
  if (audio?.kind === 'song') {
    showSong(audio)
  } else if (audio?.kind === 'voice') {
    wave.setAttribute('d', audio.wave || defaultWave)
    audioBadge.hidden = false
    voice.load(audio.url, audio.duration)
  }
}
