import { byId } from './main'
import { player } from './player'
import { applyPalette } from './palettes'
import card from './card.html?raw'
import './card.css'

export type Song = { kind: 'song', url: string, title?: string, artist?: string }
export type Voice = { kind: 'voice', url: string, duration: number, wave?: string }
export type Story = {
  palette: number
  sender: string
  recipient: string
  title: string
  message: string
  photo: { url: string }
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
  songBadge.hidden = audioBadge.hidden = true
  songBadge.removeAttribute('href')
  voice.clear()
  status.textContent = ''
}

export function renderCard(story: Story) {
  stopCard()
  applyPalette(byId('preview'), story.palette)
  byId<HTMLImageElement>('cover-photo').src = story.photo.url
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
