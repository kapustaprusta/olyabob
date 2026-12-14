import { byId, loadPage } from './main'
import { musicService, renderCard, signature, songLink, stopCard, type Story } from './card'
import { durationLabel } from './player'
import { applyPalette } from './palettes'
import '../../interactive-mockups/album/collage.css'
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
  const photo = story.photos?.[0] ?? story.photo
  loadPhoto(row.querySelector('img')!, photo.thumbnailUrl ?? photo.url)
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

function openAlbum() {
  const portrait = byId<HTMLImageElement>('album-portrait')
  const collage = cover.querySelector<HTMLElement>('.collage')!
  collage.style.visibility = 'hidden'
  void portrait.decode()
    .catch(() => { portrait.hidden = true })
    .finally(() => { collage.style.visibility = '' })

  const focusOptions: FocusOptions = { preventScroll: true }
  let stories: AlbumStory[] = []
  let currentPage: HTMLElement | undefined
  let cancelLoad: (() => void) | undefined
  let position: { top: number, link: HTMLAnchorElement } | undefined

  function updateBackBar() {
    currentPage?.classList.toggle('is-scrolled', window.scrollY > 1)
  }

  function updateStories(next: AlbumStory[]) {
    // Stories are appended in submission order. Keep the existing links and photos in place.
    if (!contents.hidden && stories.every((story, i) => story.id === next[i]?.id)) {
      list.append(...next.slice(stories.length).map(storyRow))
    } else {
      const active = document.activeElement
      const refocus = active instanceof HTMLAnchorElement && list.contains(active)
      list.replaceChildren(...next.map(storyRow))
      if (refocus) {
        const target = [...list.querySelectorAll('a')].find(link => link.href === active.href) ?? contents
        target.focus(focusOptions)
      }
    }
    stories = next
    byId('empty').hidden = stories.length > 0
    list.hidden = !stories.length
  }

  function navigate() {
    cancelLoad?.()
    cancelLoad = undefined
    const storyId = location.hash.match(/^#story\/([^/]+)$/)?.[1]
    const onCover = !location.hash || location.hash === '#cover'
    if (!onCover && location.hash !== '#stories' && !storyId) return location.replace('/')
    const missingStory = storyId && !stories.some(story => story.id === storyId)
    if (!currentPage || (currentPage === cover && !onCover) || missingStory) {
      cover.hidden = true
      cancelLoad = loadPage(onCover ? 'album' : 'stories', (_, data) => {
        if (!onCover) updateStories(data as AlbumStory[])
        cancelLoad = undefined
        showPage(onCover, storyId)
      })
    } else {
      showPage(onCover, storyId)
    }
  }

  function showPage(onCover: boolean, storyId?: string) {
    const index = storyId ? stories.findIndex(story => story.id === storyId) : -1
    if (storyId && index < 0) return location.replace('/')
    const page = onCover ? cover : index >= 0 ? detail : contents
    const returning = page === contents && currentPage === detail
    const restore = returning ? position : undefined
    if (page === detail && currentPage === contents) {
      position = { top: window.scrollY, link: list.children[index].querySelector('a')! }
    }
    currentPage = page
    for (const section of [cover, contents, detail]) section.hidden = section !== page
    if (page === detail) {
      renderCard(stories[index], list.children[index].querySelector('img')!)
    } else {
      stopCard()
      position = undefined
    }
    const target = restore?.link ?? page
    target.focus(focusOptions)
    window.scrollTo(0, restore?.top ?? 0)
    updateBackBar()
    if (returning) {
      cancelLoad = loadPage('stories', (_, data) => updateStories(data as AlbumStory[]), { background: true })
    }
  }

  history.scrollRestoration = 'manual'
  // WebKit can show a focus ring when restoring the story link after a tap.
  window.addEventListener('pointerdown', () => { focusOptions.focusVisible = false })
  window.addEventListener('keydown', () => { focusOptions.focusVisible = true })
  window.addEventListener('scroll', updateBackBar)
  window.addEventListener('hashchange', navigate)
  navigate()
}

openAlbum()
