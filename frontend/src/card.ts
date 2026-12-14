import { byId } from './main'
import { player } from './player'
import { applyPalette } from './palettes'
import card from './card.html?raw'
import './card.css'

export type Song = { kind: 'song', url: string, title?: string, artist?: string }
export type Voice = { kind: 'voice', url: string, duration: number, wave?: string }
type Photo = { url: string, thumbnailUrl?: string, displayUrl?: string }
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

// Only the bundled template is markup. All submitted text is rendered with textContent.
byId('card').innerHTML = card
const figure = byId('card').querySelector('figure')!
const media = byId('card').querySelector<HTMLElement>('.cover-media')!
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
const opener = byId('photo-open')
const viewer = byId<HTMLDialogElement>('photo-viewer')
// Reuse list requests in the carousel, keeping at most two ten-photo stories in memory.
const thumbnails = new Map<string, HTMLImageElement>()
const thumbnailLimit = 20
const connection = (navigator as Navigator & { connection?: { saveData: boolean } }).connection
let pendingPhoto: HTMLImageElement | undefined
let prefetched: HTMLImageElement | undefined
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

function thumbnailFor(photo: Photo, priority: 'high' | 'low' = 'high') {
  const url = photo.thumbnailUrl
  if (!url) return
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

// Keep the first visible aspect ratio for this slide, including thumbnail rounding.
function sizeViewer(image: HTMLImageElement) {
  viewer.style.setProperty('--photo-ratio', String(image.naturalWidth / image.naturalHeight))
}

function displayPhoto(image: HTMLImageElement) {
  if (viewer.open && visibleIndex !== index && !image.hidden) sizeViewer(image)
  visibleIndex = index
  image.alt = photos.length > 1 ? `Фото ${index + 1} из ${photos.length}` : 'Фото из истории'
  image.classList.toggle('is-portrait', image.naturalHeight > image.naturalWidth)
  byId('cover-photo').replaceWith(image)
  missing.hidden = !image.hidden
  counter.textContent = `${index + 1}/${photos.length}`
  counter.removeAttribute('aria-busy')
}

async function showPhoto(position: number) {
  index = (position + photos.length) % photos.length
  // Keep the visible photo and its number together until the next frame is ready.
  pendingPhoto?.removeAttribute('src')
  pendingPhoto = undefined
  const photo = photos[index]
  const url = viewer.open ? photo.url : photo.displayUrl ?? photo.url
  // Enlarge the photo that was tapped, keeping its decoded pixels until the original arrives.
  const current = byId<HTMLImageElement>('cover-photo')
  const keep = viewer.open && visibleIndex === index && !current.hidden
  if (keep) {
    counter.removeAttribute('aria-busy')
    if (current.getAttribute('src') === url) return
  } else {
    counter.setAttribute('aria-busy', 'true')
  }
  const thumb = keep ? undefined : thumbnailFor(photo)
  let next = prefetched
  prefetched = undefined
  if (next?.getAttribute('src') !== url) {
    next?.removeAttribute('src')
    next = loadImage(url, 'high')
  }
  next.fetchPriority = 'high'
  pendingPhoto = next
  // Either image may arrive first. A late thumbnail must never replace a
  // sharper image or a newer selection, even after wrapping around the carousel.
  const preview = thumb?.decode().then(() => {
    if (pendingPhoto !== next) return
    thumb.hidden = false
    displayPhoto(thumb)
  }, () => {})
  try {
    await next.decode()
    next.hidden = false
  } catch {
    if (pendingPhoto !== next) return
    await preview
    next.hidden = true
  }
  if (pendingPhoto !== next) return
  pendingPhoto = undefined
  if (!next.hidden || (!keep && byId('cover-photo') !== thumb)) displayPhoto(next)

  // Only warm the next album slide, after the current one is ready.
  const following = photos[index + 1]?.displayUrl
  if (!viewer.open && following && !connection?.saveData) {
    prefetched = loadImage(following, 'low')
  }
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
  opener.replaceChildren(byId('cover-photo'))
  songBadge.before(missing, controls)
  viewer.close()
}

export function enablePhotoViewer() {
  opener.append(photoTemplate)
  opener.hidden = false
  opener.onclick = event => {
    const photo = byId<HTMLImageElement>('cover-photo')
    if (photo.hidden || (event.detail && swiped)) return
    opener.focus({ preventScroll: true })
    // Keep the card visible behind the blurred backdrop while the carousel moves into the dialog.
    const snapshot = photo.cloneNode() as HTMLImageElement
    snapshot.removeAttribute('id')
    snapshot.alt = ''
    opener.replaceChildren(snapshot)
    sizeViewer(photo)
    byId('viewer-frame').append(photo, missing, controls)
    viewer.showModal()
    showPhoto(visibleIndex)
  }
  // Pointer capture can send a click on the photo to the dialog. Only dismiss a tap on the backdrop.
  let backdropPress: PointerEvent | undefined
  viewer.addEventListener('pointerdown', event => {
    backdropPress = event.isPrimary && event.target === viewer ? event : undefined
  })
  viewer.onclick = event => {
    if (!backdropPress || event.target !== viewer) return
    const { clientX, clientY } = event
    if (Math.hypot(clientX - backdropPress.clientX, clientY - backdropPress.clientY) > 10) return
    if (document.elementFromPoint(clientX, clientY) === viewer) closeViewer()
  }
  viewer.oncancel = event => {
    event.preventDefault()
    closeViewer()
  }
}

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
    status.textContent = 'Ссылка на песню недоступна.'
    return
  }
  const name = song.title || 'Песня'
  const artist = song.artist || musicService(url)
  byId('song-title').textContent = name
  byId('song-artist').textContent = artist
  songBadge.title = name + ' · ' + artist
  songBadge.setAttribute('aria-label', songBadge.title + '. Открыть в новой вкладке')
  songBadge.href = url.href
  songBadge.hidden = false
}

audioBadge.onclick = voice.toggle

export function stopCard() {
  closeViewer()
  photos = []
  swipe = undefined
  pendingPhoto?.removeAttribute('src')
  pendingPhoto = undefined
  prefetched?.removeAttribute('src')
  prefetched = undefined
  photoTemplate.hidden = missing.hidden = true
  byId('cover-photo').replaceWith(photoTemplate)
  controls.hidden = true
  counter.removeAttribute('aria-busy')
  songBadge.hidden = audioBadge.hidden = true
  songBadge.removeAttribute('href')
  voice.clear()
  status.textContent = ''
}

export function renderCard(story: Story) {
  stopCard()
  applyPalette(byId('preview'), story.palette)
  photos = story.photos?.length ? story.photos : [story.photo]
  controls.hidden = photos.length < 2
  counter.textContent = `1/${photos.length}`
  if (!connection?.saveData) {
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
