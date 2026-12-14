import { byId, loadPage } from './main'
import { enablePhotoViewer, musicLabel, musicService, preloadNeighbors, preloadOriginals, renderCard, signature, songLink, stopCard, thumbnailUrl, type Story } from './card'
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
  const frame = image.parentElement!
  image.hidden = false
  frame.setAttribute('aria-busy', 'true')
  image.onload = image.onerror = () => {
    image.hidden = !image.naturalWidth
    frame.removeAttribute('aria-busy')
  }
  image.src = url
}

function storyRow(story: AlbumStory) {
  const row = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement
  applyPalette(row, story.palette)
  row.querySelector('a')!.href = '#story/' + story.id
  const photo = story.photos?.[0] ?? story.photo
  loadPhoto(row.querySelector('img')!, thumbnailUrl(photo))
  row.querySelector('.sender')!.textContent = signature(story.sender)
  row.querySelector('.title')!.textContent = story.title
  const label = row.querySelector('.audio-label')!
  const audio = story.audio
  if (audio?.kind === 'voice') {
    label.textContent = 'Голосовушка · ' + durationLabel(audio.duration)
  } else if (audio?.kind === 'song') {
    const url = songLink(audio.url)
    const type = musicLabel(url)
    const name = audio.title || (type !== 'Плейлист' && audio.artist) || (url && musicService(url))
    label.textContent = name ? type + ' · ' + name : type
  }
  return row
}

function openAlbum() {
  enablePhotoViewer()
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
  const rowStories = new WeakMap<Element, AlbumStory>()
  const visibleRows = new IntersectionObserver(entries => {
    if (contents.hidden) return
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue
      const story = rowStories.get(target)
      if (story) preloadNeighbors(story)
    }
  })

  function updateBackBar() {
    currentPage?.classList.toggle('is-scrolled', window.scrollY > 1)
  }

  function updateStories(next: AlbumStory[]) {
    // Stories are appended in submission order. Keep the existing links and photos in place.
    if (!contents.hidden && stories.every((story, i) => story.id === next[i]?.id)) {
      // A new story can appear before its thumbnail is ready. Retry failures once per refresh.
      for (const image of list.querySelectorAll<HTMLImageElement>('.story-photo[hidden]')) {
        loadPhoto(image, image.src)
      }
      list.append(...next.slice(stories.length).map(storyRow))
    } else {
      const active = document.activeElement
      const refocus = active instanceof HTMLAnchorElement && list.contains(active)
      visibleRows.disconnect()
      list.replaceChildren(...next.map(storyRow))
      if (refocus) {
        const target = [...list.querySelectorAll('a')].find(link => link.href === active.href) ?? contents
        target.focus(focusOptions)
      }
    }
    stories = next
    stories.forEach((story, i) => {
      if (!story.photos || story.photos.length < 2) return
      const row = list.children[i]
      rowStories.set(row, story)
      visibleRows.observe(row)
    })
    byId('empty').hidden = stories.length > 0
    list.hidden = !stories.length
    if (currentPage === contents) preloadOriginals(stories)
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
      renderCard(stories[index])
    } else {
      stopCard()
      position = undefined
    }
    const target = restore?.link ?? page
    target.focus(focusOptions)
    window.scrollTo(0, restore?.top ?? 0)
    updateBackBar()
    if (page === contents) preloadOriginals(stories)
    if (returning) {
      cancelLoad = loadPage('stories', (_, data) => updateStories(data as AlbumStory[]), { background: true })
    }
  }

  history.scrollRestoration = 'manual'
  // WebKit may draw rings when the dialog moves focus after a tap. Keep keyboard navigation visible.
  window.addEventListener('pointerdown', () => {
    focusOptions.focusVisible = false
    detail.classList.add('pointer-focus')
  })
  window.addEventListener('keydown', event => {
    focusOptions.focusVisible = true
    if (['Tab', 'Enter', ' '].includes(event.key)) detail.classList.remove('pointer-focus')
  })
  window.addEventListener('scroll', updateBackBar)
  window.addEventListener('hashchange', navigate)
  navigate()
}

openAlbum()
