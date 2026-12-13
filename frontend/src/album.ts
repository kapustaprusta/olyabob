import { byId, loadPage } from './main'
import { musicService, renderCard, signature, songLink, stopCard, type Story } from './card'
import { durationLabel } from './player'
import { applyPalette } from './palettes'
import friendsPhoto from '../../interactive-mockups/friends-form/example-photo.jpg'
import './album.css'

type AlbumStory = Story & { id: string }
const cover = byId('cover')
const contents = byId('stories')
const detail = byId('detail')
const list = byId('story-list')
const template = byId<HTMLTemplateElement>('story-row')

function loadPhoto(image: HTMLImageElement, url: string) {
  image.onerror = () => { image.hidden = true }
  image.src = url
}

function storyRow(story: AlbumStory) {
  const row = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement
  applyPalette(row, story.palette)
  row.querySelector('a')!.href = '#story/' + story.id
  loadPhoto(row.querySelector('img')!, story.photo.url)
  row.querySelector('.sender')!.textContent = signature(story.sender)
  row.querySelector('.title')!.textContent = story.title
  const label = row.querySelector('.audio-label')!
  const audio = story.audio
  if (audio?.kind === 'voice') {
    label.textContent = 'Голосовушка · ' + durationLabel(audio.duration)
  } else if (audio?.kind === 'song') {
    const url = songLink(audio.url)
    const name = audio.title || audio.artist || (url && musicService(url))
    label.textContent = name ? 'Песня · ' + name : 'Песня'
  }
  return row
}

function openAlbum(stories: AlbumStory[]) {
  loadPhoto(byId<HTMLImageElement>('friends-photo'), friendsPhoto)
  const photo = byId<HTMLImageElement>('cover-photo')
  const missing = document.createElement('span')
  missing.className = 'photo-unavailable'
  missing.textContent = 'Фото недоступно'
  photo.after(missing)
  photo.onerror = () => {
    photo.hidden = true
    missing.hidden = false
  }
  byId('empty').hidden = stories.length > 0
  list.hidden = !stories.length
  list.replaceChildren(...stories.map(storyRow))
  let position: { top: number, link: HTMLAnchorElement } | undefined

  function navigate() {
    const match = location.hash.match(/^#story\/(.+)$/)
    const index = match ? stories.findIndex(story => story.id === match[1]) : -1
    const page = index >= 0 ? detail : (match || location.hash === '#stories' ? contents : cover)
    const restore = page === contents && !detail.hidden ? position : undefined
    if (page === detail && !contents.hidden) {
      position = { top: window.scrollY, link: list.children[index].querySelector('a')! }
    }
    for (const section of [cover, contents, detail]) section.hidden = section !== page
    if (page === detail) {
      photo.hidden = false
      missing.hidden = true
      renderCard(stories[index])
    } else {
      stopCard()
      position = undefined
    }
    const target = restore?.link ?? page
    target.focus({ preventScroll: true })
    window.scrollTo(0, restore?.top ?? 0)
  }

  history.scrollRestoration = 'manual'
  window.addEventListener('hashchange', navigate)
  navigate()
}

loadPage('album', (_, stories) => openAlbum(stories as AlbumStory[]))
