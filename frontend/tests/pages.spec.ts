import { expect, test, type Page, type Route } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

const photo = fileURLToPath(new URL('../../interactive-mockups/friends-form/example-photo.jpg', import.meta.url))
const cake = fileURLToPath(new URL('../../interactive-mockups/album/assets/cake.jpg', import.meta.url))
const train = fileURLToPath(new URL('../../interactive-mockups/album/assets/train.jpg', import.meta.url))
const voice = fileURLToPath(new URL('../../interactive-mockups/friends-form/example-voice.m4a', import.meta.url))
const fields = { sender: 'Лизы', recipient: 'Ольчику', title: 'До первого автобуса', message: 'С днём рождения!' }

function albumPhoto(thumbnailUrl: string) {
  return { thumbnailUrl, url: '/full' + thumbnailUrl }
}

test.beforeEach(async ({ page, browserName }) => {
  if (browserName === 'webkit') {
    // WebKit omits multipart file bytes in intercepted requests. Let the browser encode
    // the same FormData before Playwright reads it with postDataBuffer().
    await page.addInitScript(() => {
      const send = XMLHttpRequest.prototype.send
      XMLHttpRequest.prototype.send = function (body) {
        if (!(body instanceof FormData)) return send.call(this, body)
        const encoded = new Response(body)
        this.setRequestHeader('Content-Type', encoded.headers.get('Content-Type')!)
        void encoded.arrayBuffer().then(bytes => send.call(this, bytes))
      }
    })
  }
  // All API calls in these scenarios stay inside the test, including failed retries.
  await page.route('**/api/**', route => route.fulfill({ status: 404 }))
  await page.route('**/api/add/demo', route => route.fulfill({ json: { status: 'ok' } }))
  await page.route('**/api/album/olya', route => route.fulfill({ json: { status: 'ok' } }))
  await page.route('**/api/add/demo/preview', route => route.fulfill({ json: { palette: 0 } }))
})

async function fill(page: Page) {
  await page.goto('/add/demo')
  for (const [key, value] of Object.entries(fields)) await page.locator('#' + key).fill(value)
  await expect(page.locator('#preview-button')).toBeDisabled()
  // Chrome omits file-backed bytes from intercepted requests. Keep the fixture in memory.
  await page.locator('#photo-file').setInputFiles({
    name: 'photo.jpg', mimeType: 'image/jpeg', buffer: readFileSync(photo),
  })
  await expect(page.locator('#preview-button')).toBeEnabled()
}

async function submitted(route: Route) {
  const request = route.request()
  expect(request.method()).toBe('POST')
  const response = new Response(new Uint8Array(request.postDataBuffer()!), {
    headers: { 'Content-Type': request.headers()['content-type'] },
  })
  return response.formData()
}

test('главная остаётся на / и не раскрывает содержимое альбома', async ({ page }) => {
  const apiRequests: string[] = []
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.url())
  })
  await page.goto('/')
  await expect(page).toHaveURL('/')
  await expect(page).toHaveTitle('olyabob.com')
  await expect(page.getByRole('heading', { name: 'Привет!' })).toBeVisible()
  await expect(page.locator('a, form, input')).toHaveCount(0)
  expect(apiRequests).toEqual([])
})

test('неизвестные страницы, неверные ключи и отсутствующие истории ведут на главную', async ({ page }) => {
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [] }))
  for (const path of [
    '/unknown?from=link', '/a/b/c', '/add/', '/album', '/add/demo/extra', '/album/olya/extra',
    '/add/wrong', '/album/demo', '/album/wrong#stories', '/album/olya#unknown', '/album/olya#story/missing',
  ]) {
    await page.goto(path)
    await expect(page, path).toHaveURL('/')
    await expect(page.getByRole('heading', { name: 'Привет!' })).toBeVisible()
  }
})

test('закрытый приём и повтор после сбоя', async ({ page }) => {
  await page.route('**/api/add/closed', route => route.fulfill({ status: 410 }))
  await page.goto('/add/closed')
  await expect(page.getByText('Приём поздравлений завершён.')).toBeVisible()
  await expect(page.locator('#story')).toBeHidden()
  await page.route('**/api/add/demo', route => route.fulfill({ status: 503 }), { times: 1 })
  await page.goto('/add/demo')
  await page.getByText('Попробовать ещё раз').click()
  await expect(page.getByRole('heading', { name: 'Твоя история' })).toBeVisible()
})

test('обязательные поля, возврат к форме, отправка без аудио и повтор после потери связи', async ({ page }) => {
  const attempts: FormData[] = []
  await page.route('**/api/add/demo/stories', async route => {
    const body = await submitted(route)
    attempts.push(body)
    if (attempts.length === 1) return route.abort()
    await route.fulfill({ json: { id: body.get('id'), palette: 0 } })
  })
  await fill(page)
  await page.locator('#message').fill(' ')
  await expect(page.locator('#preview-button')).toBeDisabled()
  await page.locator('#message').fill(fields.message)
  await page.locator('#preview-button').click()
  await expect(page.locator('#caption')).toHaveText('Ольчику от Лизы')
  await expect(page.locator('#photo-controls')).toBeHidden()
  await expect(page.locator('.cover-badge:visible')).toHaveCount(0)
  await page.getByText('К истории').click()
  await expect(page.locator('#message')).toHaveValue(fields.message)
  await page.locator('#preview-button').click()
  await page.locator('#add-story').click()
  await expect(page.locator('#submit-status')).toContainText('Попробуй ещё раз')
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation-heading')).toBeFocused()
  const card = page.locator('#confirmation #card')
  await expect(card).toBeVisible()
  await expect(card.locator('#caption')).toHaveText('Ольчику от Лизы')
  await expect(card.locator('#card-title')).toHaveText(fields.title)
  await expect(card.locator('#card-message')).toHaveText(fields.message)
  await expect(card.locator('.cover-badge:visible')).toHaveCount(0)
  await expect(page.locator('#preview')).toBeHidden()
  expect(attempts[1].get('id')).toMatch(/^[a-f0-9-]{36}$/)
  expect(attempts[0].get('id')).toEqual(attempts[1].get('id'))
  expect([...attempts[1].keys()].sort()).toEqual(['id', 'message', 'palette', 'photo', 'recipient', 'sender', 'title'])
  expect((attempts[1].get('photo') as File).size).toBeGreaterThan(0)
})

test('назад и вперёд между формой и предпросмотром без новых записей в истории браузера', async ({ page }) => {
  await fill(page)
  const next = page.locator('#preview-button')
  const count = await page.evaluate(() => history.length)
  await next.click()
  await expect(page.locator('#preview')).toBeVisible()
  await page.goBack()
  await expect(page.locator('#story')).toBeVisible()
  for (const [key, value] of Object.entries(fields)) await expect(page.locator('#' + key)).toHaveValue(value)
  await expect(page.locator('#photo-list img')).toBeVisible()
  await page.locator('#title').fill('Новая история')
  await page.goForward()
  await expect(page.locator('#card-title')).toHaveText('Новая история')
  await page.getByText('К истории').click()
  await next.click()
  await expect(page.locator('#preview')).toBeVisible()
  expect(await page.evaluate(() => history.length)).toBe(count + 1)

  await page.reload()
  await expect(page.locator('#story')).toBeVisible()
  await expect(page.locator('#title')).toHaveValue('Новая история')
  await next.click()
  await expect(page.locator('#preview')).toBeVisible()

  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/add/demo/stories', async route => {
    const body = await submitted(route)
    await pending
    await route.fulfill({ json: { id: body.get('id'), palette: 0 } })
  })
  await page.locator('#photo-open').click()
  await expect(page.locator('#photo-viewer')).toBeVisible()
  await page.goBack()
  await expect(page.locator('#photo-viewer')).toBeHidden()
  await page.locator('#add-story').click()
  await page.goForward()
  await expect.poll(() => page.evaluate(() => history.state)).toBe('story-preview')
  await expect(page.locator('#photo-viewer')).toBeHidden()
  await page.goBack()
  await expect(page.locator('#add-story')).toBeDisabled()
  await expect(page.locator('#story')).toBeHidden()
  release()
  await expect(page.locator('#confirmation')).toBeVisible()
  await page.goBack()
  await expect(page.locator('#confirmation')).toBeVisible()
  await expect(page.locator('#add-story')).toBeHidden()
})

test('фото в предпросмотре увеличивается, Назад и Вперёд сохраняют выбранный снимок', async ({ page }) => {
  await fill(page)
  await page.locator('#photo-file').setInputFiles(cake)
  await expect(page.locator('#photo-list img')).toHaveCount(2)
  const second = await page.locator('#photo-list img').last().getAttribute('src')
  await page.locator('#preview-button').click()
  await page.getByRole('button', { name: 'Увеличить фото' }).click()
  const viewer = page.getByRole('dialog', { name: 'Просмотр фото' })
  await expect(viewer).toBeVisible()
  await viewer.getByRole('button', { name: 'Следующее фото' }).click()
  await expect(viewer.locator('img')).toHaveAttribute('src', second!)
  await expect(viewer.locator('img')).toHaveCSS('object-fit', 'contain')
  await page.goBack()
  await expect(viewer).toBeHidden()
  await expect(page.locator('#preview #photo-open img')).toHaveAttribute('src', second!)
  await expect(page.locator('#add-story')).toBeEnabled()
  await page.goForward()
  await expect(viewer).toBeVisible()
  await expect(viewer.locator('img')).toHaveAttribute('src', second!)
  await page.keyboard.press('Escape')
  await expect(viewer).toBeHidden()
  await expect(page.locator('#preview #photo-position')).toHaveText('2/2')
  await page.goBack()
  await expect(page.locator('#story')).toBeVisible()
  await expect(page.locator('#message')).toHaveValue(fields.message)
  await expect(page.locator('#photo-list img')).toHaveCount(2)
})

test('при ошибке или отмене добавления отправляется исходная фотография', async ({ page }) => {
  let uploaded: File | undefined
  await page.route('**/api/add/demo/stories', async route => {
    const body = await submitted(route)
    uploaded = body.get('photo') as File
    await route.fulfill({ json: { id: body.get('id'), palette: 0 } })
  })
  await fill(page)
  const input = page.locator('#photo-file')
  const image = page.locator('#photo-list img')
  const src = await image.getAttribute('src')
  for (const file of [
    { name: 'unsupported.heic', mimeType: 'image/heic', buffer: Buffer.from('heic') },
    { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('broken') },
    { name: 'large.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(20 * 1024 * 1024 + 1) },
  ]) {
    await input.setInputFiles(file)
    await expect(page.locator('#photo-status')).toBeVisible()
    await expect(image).toHaveAttribute('src', src!)
    await expect(page.locator('#preview-button')).toBeEnabled()
  }
  await input.dispatchEvent('cancel')
  await page.locator('#preview-button').click()
  await expect(page.locator('#cover-photo')).toHaveAttribute('src', src!)
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation')).toBeVisible()
  expect(Buffer.from(await uploaded!.arrayBuffer()).equals(readFileSync(photo))).toBe(true)
})

test('крупный JPEG уменьшается до сохранения черновика и отправляется без повторного сжатия', async ({ page }) => {
  await fill(page)
  const originalSize = await page.locator('#photo-list img').evaluate(async (img: HTMLImageElement) => {
    const canvas = document.createElement('canvas')
    canvas.width = 3200
    canvas.height = 2400
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = ctx.createPattern(img, 'repeat')!
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!), 'image/jpeg', 0.99))
    const files = new DataTransfer()
    files.items.add(new File([blob], 'large.jpg', { type: blob.type }))
    const input = document.querySelector<HTMLInputElement>('#photo-file')!
    input.files = files.files
    input.dispatchEvent(new Event('change'))
    return blob.size
  })
  expect(originalSize).toBeGreaterThan(1024 * 1024)
  await expect(page.locator('#preview-button')).toBeEnabled()
  const image = page.locator('#photo-list img').nth(1)
  await expect(image).toHaveJSProperty('naturalWidth', 2048)
  await expect(image).toHaveJSProperty('naturalHeight', 1536)
  const fileSize = () => image.evaluate(async (img: HTMLImageElement) => (await (await fetch(img.src)).blob()).size)
  const preparedSize = await fileSize()
  expect(preparedSize).toBeLessThan(originalSize * 0.9)
  await page.reload()
  await expect(page.locator('#preview-button')).toBeEnabled()
  expect(await fileSize()).toBe(preparedSize)

  let uploaded: File | undefined
  await page.route('**/api/add/demo/stories', async route => {
    const body = await submitted(route)
    uploaded = body.getAll('photo')[1] as File
    await route.fulfill({ json: { id: body.get('id') } })
  })
  await page.locator('#preview-button').click()
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation')).toBeVisible()
  expect(uploaded?.name).toBe('large.jpg')
  expect(uploaded?.type).toBe('image/jpeg')
  expect(uploaded?.size).toBe(preparedSize)
})

test('пока фото готовится, можно писать, добавлять ещё и удалять снимки из очереди', async ({ page }) => {
  await fill(page)
  await page.evaluate(() => {
    const decode = HTMLImageElement.prototype.decode
    HTMLImageElement.prototype.decode = async function () {
      HTMLImageElement.prototype.decode = decode
      await new Promise(resolve => window.addEventListener('resume-photo', resolve, { once: true }))
      return decode.call(this)
    }
  })
  const input = page.locator('#photo-file')
  await input.setInputFiles(cake)
  const pending = page.locator('#photo-list [aria-busy]')
  await expect(pending).toHaveCount(1)
  await expect(page.getByText('Готовим фото')).toHaveCount(0)
  await expect(page.locator('#preview-button')).toBeDisabled()
  await page.locator('#message').fill('Дописываю поздравление')
  await input.setInputFiles(train)
  await expect(pending).toHaveCount(2)
  await page.getByRole('button', { name: 'Удалить фото 2' }).click()
  await page.evaluate(() => window.dispatchEvent(new Event('resume-photo')))
  await expect(page.locator('#preview-button')).toBeEnabled()
  await expect(pending).toHaveCount(0)
  await page.reload()
  await expect(page.locator('#message')).toHaveValue('Дописываю поздравление')
  await expect(page.locator('#photo-list img')).toHaveCount(2)
  const last = page.locator('#photo-list img').last()
  expect(await last.evaluate(async (img: HTMLImageElement) => (await (await fetch(img.src)).blob()).size))
    .toBe(readFileSync(train).length)
})

test('карточка показывает долю отправленных байтов и убирает прогресс при ошибке', async ({ page }) => {
  await fill(page)
  await page.route('**/api/add/demo/stories', route => route.abort())
  await page.evaluate(() => {
    const send = XMLHttpRequest.prototype.send
    XMLHttpRequest.prototype.send = function (body) {
      this.upload.dispatchEvent(new ProgressEvent('progress', { lengthComputable: true, loaded: 3, total: 8 }))
      window.addEventListener('resume-upload', () => send.call(this, body), { once: true })
    }
  })
  await page.locator('#preview-button').click()
  await page.locator('#add-story').click()
  const progress = page.getByRole('progressbar', { name: 'Отправка истории' })
  await expect(progress).toBeVisible()
  await expect(progress).toHaveJSProperty('value', 37)
  await expect(page.locator('#add-story')).toContainText('37%')
  await expect(page.locator('#add-story')).toBeDisabled()
  await page.evaluate(() => window.dispatchEvent(new Event('resume-upload')))
  await expect(page.locator('#submit-status')).toContainText('Попробуй ещё раз')
  await expect(progress).toBeHidden()
  await expect(page.locator('#add-story')).toBeEnabled()
})

test('можно выбрать несколько фото, удалить одно и отправить в порядке миниатюр', async ({ page }) => {
  let uploaded: File[] = []
  await page.route('**/api/add/demo/stories', async route => {
    const body = await submitted(route)
    uploaded = body.getAll('photo') as File[]
    await route.fulfill({ json: { id: body.get('id'), palette: 0 } })
  })
  await fill(page)
  await page.locator('#photo-file').setInputFiles([
    { name: 'remove.jpg', mimeType: 'image/jpeg', buffer: readFileSync(photo) },
    { name: 'cake.jpg', mimeType: 'image/jpeg', buffer: readFileSync(cake) },
  ])
  const images = page.locator('#photo-list img')
  await expect(images).toHaveCount(3)
  const first = await images.first().getAttribute('src')
  const last = await images.last().getAttribute('src')
  await page.getByRole('button', { name: 'Удалить фото 2' }).click()
  await expect(images).toHaveCount(2)
  await page.locator('#preview-button').click()
  const cover = page.locator('#cover-photo')
  await expect(cover).toHaveAttribute('src', first!)
  await page.getByRole('button', { name: 'Следующее фото' }).click()
  await expect(cover).toHaveAttribute('src', last!)
  await expect(page.locator('#photo-position')).toHaveText('2/2')
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation #cover-photo')).toHaveAttribute('src', first!)
  await expect(page.locator('#photo-position')).toHaveText('1/2')
  await page.getByRole('button', { name: 'Следующее фото' }).click()
  await expect(cover).toHaveAttribute('src', last!)
  await expect(cover).toBeVisible()
  await page.getByRole('button', { name: 'Увеличить фото' }).click()
  await expect(page.locator('#viewer-frame img')).toHaveAttribute('src', last!)
  await page.keyboard.press('ArrowLeft')
  await expect(page.locator('#viewer-frame img')).toHaveAttribute('src', first!)
  await page.goBack()
  await expect(page.locator('#photo-viewer')).toBeHidden()
  await expect(page.locator('#confirmation #photo-open img')).toBeVisible()
  await page.getByRole('button', { name: 'Добавить новую историю' }).click()
  await expect(page.locator('#photo-list img')).toHaveCount(0)
  expect(await page.evaluate(url => fetch(url).then(() => true, () => false), last!)).toBe(false)
  expect(uploaded.map(file => file.name)).toEqual(['photo.jpg', 'cake.jpg'])
  expect(Buffer.from(await uploaded[1].arrayBuffer()).equals(readFileSync(cake))).toBe(true)
})

test('в предпросмотре и истории только вертикальные фото заполняют рамку, счётчик остаётся справа вверху', async ({ page }) => {
  await page.goto('/add/demo')
  const photos = await page.evaluate(() => [[3024, 1964], [900, 2000], [900, 900]].map(([width, height]) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')!
    ctx.lineWidth = 40
    ctx.strokeRect(0, 0, width, height)
    const url = canvas.toDataURL()
    return { width, height, url, thumbnailUrl: url }
  }))

  async function checkPhoto(index: number, fit: 'cover' | 'contain') {
    const image = page.locator('#cover-photo')
    await expect(image).toBeVisible()
    await expect(image).toHaveJSProperty('naturalWidth', photos[index].width)
    await expect(image).toHaveJSProperty('naturalHeight', photos[index].height)
    await expect(image).toHaveCSS('object-fit', fit)
    if (fit === 'cover') await expect(image).toHaveCSS('padding', '0px')
    else await expect(image).not.toHaveCSS('padding-bottom', '0px')
  }

  async function checkControls() {
    await expect(page.locator('#photo-position')).toHaveText('1/3')
    const [frame, counter, prev, next] = await page.evaluate(() =>
      ['cover-photo', 'photo-position', 'photo-prev', 'photo-next'].map(id => {
        const { top, right, width, height } = document.getElementById(id)!.getBoundingClientRect()
        return { top, right, width, height }
      }))
    // The rotated photo's bounding box adds up to 14px to one of the two insets.
    const insets = [counter.top - frame.top, frame.right - counter.right]
    expect(Math.min(...insets)).toBeGreaterThan(5)
    expect(Math.max(...insets)).toBeLessThan(30)
    expect(Math.abs(prev.top - next.top)).toBeLessThan(1)
    expect(Math.round(Math.min(prev.width, prev.height, next.width, next.height))).toBeGreaterThanOrEqual(44)
    const arrows = await page.locator('#photo-controls svg').evaluateAll(icons =>
      icons.map(icon => [icon.clientWidth, icon.clientHeight]))
    expect(arrows).toEqual([[24, 24], [24, 24]])
  }

  for (const [key, value] of Object.entries(fields)) await page.locator('#' + key).fill(value)
  await page.locator('#photo-file').setInputFiles(photos.map(({ url }, i) => ({
    name: i + '.png', mimeType: 'image/png', buffer: Buffer.from(url.split(',')[1], 'base64'),
  })))
  await page.locator('#preview-button').click()
  await checkPhoto(0, 'contain')
  await checkControls()
  await page.locator('#photo-next').click()
  await checkPhoto(1, 'cover')
  await page.locator('#photo-prev').click()
  await checkPhoto(0, 'contain')

  const story = { ...fields, palette: 2, photo: photos[0], audio: { kind: 'song', url: 'https://example.com/song' } }
  await page.route('**/api/album/olya/stories', route => route.fulfill({
    json: [{ ...story, id: '1', photos }, { ...story, id: '2' }, { ...story, id: '3', photo: photos[1] }],
  }))
  await page.goto('/album/olya#story/1')
  await checkPhoto(0, 'contain')
  await checkControls()
  await page.locator('#photo-next').click()
  await checkPhoto(1, 'cover')
  await page.locator('#photo-next').click()
  await checkPhoto(2, 'contain')
  await page.locator('#photo-prev').click()
  await checkPhoto(1, 'cover')
  await page.goto('/album/olya#story/2')
  await expect(page.locator('#photo-controls')).toBeHidden()
  await checkPhoto(0, 'contain')
  await page.goto('/album/olya#story/3')
  await checkPhoto(1, 'cover')
})

test('в истории от одной до десяти фотографий', async ({ page }) => {
  await fill(page)
  const input = page.locator('#photo-file')
  const ten = Array.from({ length: 10 }, (_, i) => ({
    name: i + '.jpg', mimeType: 'image/jpeg', buffer: readFileSync(photo),
  }))
  await input.setInputFiles(ten)
  await expect(page.locator('#photo-status')).toContainText('не больше 10 фото')
  await expect(page.locator('#photo-list img')).toHaveCount(1)
  await page.getByRole('button', { name: 'Удалить фото 1' }).click()
  await expect(page.locator('#preview-button')).toBeDisabled()
  await input.setInputFiles(ten)
  await expect(page.locator('#photo-list img')).toHaveCount(10)
  await expect(page.locator('#photo-button')).toBeHidden()
  await page.getByRole('button', { name: 'Удалить фото 10' }).click()
  await expect(page.locator('#photo-button')).toBeVisible()
})

test('альбом в предпросмотре и отправке сохраняет название, исполнителя и ссылку', async ({ page }) => {
  const url = 'https://open.spotify.com/album/6OyOqMxm2E9OTschfVmYaG?si=test&utm_source=share'
  await page.route('**/api/add/demo/song?*', route => {
    expect(new URL(route.request().url()).searchParams.get('url')).toBe(url)
    return route.fulfill({ json: { title: 'DIVA', artist: 'CREAM SODA' } })
  })
  let submittedAlbum: FormData
  await page.route('**/api/add/demo/stories', async route => {
    submittedAlbum = await submitted(route)
    await route.fulfill({ status: 201, json: { id: submittedAlbum.get('id'), palette: 0 } })
  })
  await fill(page)
  await page.getByLabel('Ссылка на песню, альбом или плейлист').fill(url)
  await page.locator('#preview-button').click()
  await expect(page.locator('#song-title')).toHaveText('DIVA')
  await expect(page.locator('#song-artist')).toHaveText('CREAM SODA')
  await expect(page.locator('#song-badge')).toHaveAttribute('href', url)
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation')).toBeVisible()
  expect(submittedAlbum!.get('song_url')).toBe(url)
  expect(submittedAlbum!.get('song_title')).toBe('DIVA')
  expect(submittedAlbum!.get('song_artist')).toBe('CREAM SODA')
})

test('предпросмотр плейлиста по короткой ссылке использует название и тип, отправка сохраняет ссылку на плейлист', async ({ page }) => {
  const resolvedUrl = 'https://open.spotify.com/playlist/37i9dQZEVXbMDoHDwVN2tF'
  await page.route('**/api/add/demo/song?*', route => route.fulfill({ json: { title: 'Top 50', artist: '', resolvedUrl } }))
  let body: FormData
  await page.route('**/api/add/demo/stories', async route => {
    body = await submitted(route)
    await route.fulfill({ status: 201, json: { id: body.get('id'), palette: 0 } })
  })
  await fill(page)
  await page.getByLabel('Ссылка на песню, альбом или плейлист').fill('https://spotify.link/example')
  await page.locator('#preview-button').click()
  await expect(page.locator('#song-title')).toHaveText('Top 50')
  await expect(page.locator('#song-artist')).toHaveText('Плейлист')
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation')).toBeVisible()
  expect(body!.get('song_url')).toBe(resolvedUrl)
  expect(body!.get('song_title')).toBe('Top 50')
  expect(body!.has('song_artist')).toBe(false)
})

test('плейлисты в списке и карточке показывают название и тип даже при сохранённом имени автора', async ({ page }) => {
  const links = [
    { url: 'https://open.spotify.com/intl-ru/playlist/37i9dQZEVXbMDoHDwVN2tF?si=123', title: 'Top 50', artist: 'Spotify' },
    { url: 'https://music.apple.com/us/playlist/hits/pl.f4d106fed2bd41149aaacabb233eb5eb', title: 'Hits' },
    { url: 'https://embed.music.apple.com/ru/playlist/pl.u-r2yBDVqsRBdJDzb', title: 'Вечер' },
    { url: 'https://music.yandex.ru/users/music-blog/playlists/2465/', title: 'Новинки' },
    { url: 'https://music.yandex.ru/playlists/40ef289a-01b1-b139-af5a-f2ca1d22743a?utm_source=share', title: 'Рок' },
    { url: 'https://music.yandex.ru/playlists/lk.40ef289a-01b1-b139-af5a-f2ca1d22743a', artist: 'Автор' },
  ]
  const stories = links.map((audio, palette) => ({
    ...fields, id: String(palette), palette, photo: { url: '/photo', thumbnailUrl: '/thumb' }, audio: { kind: 'song', ...audio },
  }))
  await page.route('**/thumb', route => route.fulfill({ path: cake }))
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: stories }))
  await page.goto('/album/olya#stories')
  await expect(page.locator('#story-list .audio-label')).toHaveText([
    'Плейлист · Top 50', 'Плейлист · Hits', 'Плейлист · Вечер',
    'Плейлист · Новинки', 'Плейлист · Рок', 'Плейлист · Яндекс Музыка',
  ])
  for (const [index, item] of links.entries()) {
    await page.goto('/album/olya#story/' + index)
    await expect(page.locator('#song-title')).toHaveText(item.title || 'Плейлист')
    await expect(page.locator('#song-artist')).toHaveText(item.title ? 'Плейлист' : 'Яндекс Музыка')
    await expect(page.locator('#song-badge')).toHaveAttribute('href', item.url)
  }
})

test('список и карточка различают альбомы и отдельные песни даже без названия', async ({ page }) => {
  const links = [
    { url: 'https://open.spotify.com/album/6OyOqMxm2E9OTschfVmYaG?si=share', title: 'DIVA', artist: 'CREAM SODA' },
    { url: 'https://open.spotify.com/intl-ru/embed/album/6OyOqMxm2E9OTschfVmYaG/' },
    { url: 'https://open.spotify.com/track/7gsOiVgS9JO6V2wU7KqY79', title: 'Heavy Wave' },
    { url: 'https://music.apple.com/us/album/alps/42?l=ru', title: 'Alps' },
    { url: 'https://music.apple.com/us/album/alps/42?i=1', title: 'Northern Seaside' },
    { url: 'https://music.yandex.ru/album/42' },
    { url: 'https://music.yandex.ru/album/42/track/1' },
  ]
  const stories = links.map((audio, palette) => ({
    ...fields, id: String(palette), palette, photo: { url: '/photo', thumbnailUrl: '/thumb' }, audio: { kind: 'song', ...audio },
  }))
  await page.route('**/thumb', route => route.fulfill({ path: cake }))
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: stories }))
  await page.goto('/album/olya#stories')
  await expect(page.locator('#story-list .audio-label')).toHaveText([
    'Альбом · DIVA', 'Альбом · Spotify', 'Песня · Heavy Wave', 'Альбом · Alps',
    'Песня · Northern Seaside', 'Альбом · Яндекс Музыка', 'Песня · Яндекс Музыка',
  ])
  await page.locator('#story-list a').first().click()
  await expect(page.locator('#song-title')).toHaveText('DIVA')
  await expect(page.locator('#song-artist')).toHaveText('CREAM SODA')
  await expect(page.locator('#song-badge')).toHaveAttribute('href', links[0].url)
  await page.goto('/album/olya#story/5')
  await expect(page.locator('#song-title')).toHaveText('Альбом')
  await expect(page.locator('#song-artist')).toHaveText('Яндекс Музыка')
})

test('песня и смена палитры между предпросмотром и отправкой', async ({ page }) => {
  const link = 'https://music.yandex.ru/track/1'
  await page.route('**/api/add/demo/song?*', route => route.fulfill({ json: { title: 'Alps', artist: 'Motorama' } }))
  await page.route('**/api/add/demo/preview', route => route.fulfill({ json: { palette: 19 } }))
  const attempts: FormData[] = []
  await page.route('**/api/add/demo/stories', async route => {
    const body = await submitted(route)
    attempts.push(body)
    if (attempts.length === 1) return route.fulfill({ status: 409, json: { error: 'palette_changed', palette: 0 } })
    await route.fulfill({ status: 201, json: { id: body.get('id'), palette: 0 } })
  })
  await fill(page)
  for (const invalid of ['file:///wrong', 'http:wrong', 'https://example.com/a b']) {
    await page.locator('#song').fill(invalid)
    await expect(page.locator('#preview-button')).toBeDisabled()
  }
  await page.locator('#song').fill(link)
  await page.locator('#preview-button').click()
  await expect(page.locator('#song-title')).toHaveText('Alps')
  await expect(page.locator('#song-badge')).toHaveAttribute('href', link)
  await expect(page.locator('#preview')).toHaveAttribute('data-palette', '19')
  await page.locator('#add-story').click()
  await expect(page.locator('#submit-status')).toContainText('Проверь обновлённый цвет')
  await expect(page.locator('#preview')).toHaveAttribute('data-palette', '0')
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation')).toBeVisible()
  expect(attempts[0].get('palette')).toBe('19')
  expect(attempts[1].get('palette')).toBe('0')
  expect(attempts[1].get('id')).toEqual(attempts[0].get('id'))
  expect(attempts[1].get('song_url')).toBe(link)
  expect(attempts[1].get('song_title')).toBe('Alps')
  expect(attempts[1].get('song_artist')).toBe('Motorama')
  expect(attempts[1].has('voice')).toBe(false)
})

test('при отказе в доступе к микрофону форма предлагает добавить ссылку на музыку', async ({ page }) => {
  await page.context().grantPermissions([])
  await page.goto('/add/demo')
  await page.locator('#choose-voice').click()
  await page.getByRole('button', { name: 'Начать запись' }).click()
  const hint = page.locator('#record-status')
  await expect(hint).toHaveText('Разреши доступ к микрофону в настройках браузера или добавь ссылку на музыку.')
  await expect(hint).toHaveCSS('color', 'rgb(180, 35, 74)')
  await page.locator('#choose-song').click()
  await expect(hint).toBeHidden()
  await expect(page.getByLabel('Ссылка на песню, альбом или плейлист')).toBeVisible()
})

test('запись голоса, прослушивание и отправка', async ({ page }) => {
  await page.addInitScript(() => {
    // A generated tone exercises the browser MediaRecorder without using the user's microphone.
    const getUserMedia = async () => {
      const context = new AudioContext()
      const tone = context.createOscillator()
      const output = context.createMediaStreamDestination()
      tone.connect(output)
      tone.start()
      return output.stream
    }
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia } })
  })
  let submission: FormData | undefined
  await page.route('**/api/add/demo/stories', async route => {
    submission = await submitted(route)
    await route.fulfill({ status: 201, json: { id: submission.get('id'), palette: 0 } })
  })
  await fill(page)
  await page.locator('#song').fill('https://example.com/song')
  await page.locator('#choose-voice').click()
  await page.getByRole('button', { name: 'Начать запись' }).click()
  await expect(page.locator('#preview-button')).toBeDisabled()
  await expect(page.locator('#voice-time')).toHaveText('0:01')
  await page.getByRole('button', { name: 'Остановить и сохранить запись' }).click()
  await expect(page.getByRole('button', { name: 'Записать ещё раз' })).toBeVisible()
  await page.locator('#preview-button').click()
  await page.getByRole('button', { name: 'Воспроизвести голосовушку' }).click()
  await page.getByRole('button', { name: 'Приостановить голосовушку' }).click()
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation')).toBeVisible()
  await page.getByRole('button', { name: 'Воспроизвести голосовушку' }).click()
  await expect(page.getByRole('button', { name: 'Приостановить голосовушку' })).toBeVisible()
  expect((submission!.get('voice') as File).size).toBeGreaterThan(0)
  expect(Number(submission!.get('voice_duration_ms'))).toBeGreaterThan(0)
  expect(submission!.has('song_url')).toBe(false)

  await page.getByRole('button', { name: 'Добавить новую историю' }).click()
  await expect(page.locator('#cover-voice')).not.toHaveAttribute('src')
  await expect(page.locator('#song')).toBeVisible()
  await expect(page.locator('#song')).toHaveValue('')
  await page.locator('#choose-voice').click()
  await expect(page.getByRole('button', { name: 'Начать запись' })).toBeVisible()
  await expect(page.locator('#voice-replay')).not.toHaveAttribute('src')
  await expect(page.locator('#rerecord')).toBeHidden()
  await page.locator('#title').fill('Новая история')
  await page.reload()
  await expect(page.locator('#title')).toHaveValue('Новая история')
  await expect(page.locator('#draft-status')).toHaveText('Черновик восстановлен на этом устройстве.')
  await expect(page.locator('#photo-list img')).toHaveCount(0)
})

test('портрет обложки загружается с высоким приоритетом даже без скриптов', async ({ page }) => {
  await page.route('**/*', route => route.request().resourceType() === 'script' ? route.abort() : route.fallback())
  await page.goto('/album/olya')
  const portrait = page.locator('#album-portrait')
  await expect(portrait).toHaveAttribute('fetchpriority', 'high')
  expect(await portrait.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
})

test('коллаж ждёт портрета, а кнопка открытия альбома доступна сразу', async ({ page }) => {
  let hold!: (route: Route) => void
  const pending = new Promise<Route>(resolve => { hold = resolve })
  await page.route('**/portrait*.webp', hold)
  await page.goto('/album/olya', { waitUntil: 'domcontentloaded' })
  const request = await pending
  await expect(page.getByText('Погнали!')).toBeVisible()
  await expect(page.locator('.collage')).toBeHidden()

  await request.continue()
  await expect(page.locator('#album-portrait')).toBeVisible()
  await expect(page.locator('.collage')).toBeVisible()
})

test('пустой альбом не содержит демоисторий', async ({ page }) => {
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [] }))
  await page.goto('/album/olya')
  await page.getByText('Погнали!').click()
  await expect(page.getByRole('heading', { name: 'Истории', exact: true })).toBeVisible()
  await expect(page.getByText('Здесь появятся истории от друзей.')).toBeVisible()
  await expect(page.locator('#story-list li')).toHaveCount(0)
})

test('индикаторы обложек исчезают независимо при загрузке и ошибке', async ({ page }) => {
  const stories = ['slow', 'ready', 'broken'].map((id, palette) => ({
    ...fields, id, palette, photo: albumPhoto('/cover/' + id), audio: null,
  }))
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: stories }))
  await page.route('**/cover/ready', route => route.fulfill({ path: cake }))
  await page.route('**/cover/broken', route => route.fulfill({ status: 404 }))
  let release!: (route: Route) => void
  const pending = new Promise<Route>(resolve => { release = resolve })
  await page.route('**/cover/slow', release)
  await page.route('**/full/cover/*', route => route.fulfill({ path: cake }))
  await page.goto('/album/olya#stories', { waitUntil: 'domcontentloaded' })
  const frames = page.locator('#story-list .print')
  const slow = frames.first()
  await expect(slow).toHaveAttribute('aria-busy', 'true')
  await expect.poll(() => slow.evaluate(el => getComputedStyle(el, '::before').opacity)).toBe('1')
  await expect(frames.nth(1).locator('img')).toHaveCSS('opacity', '1')
  await expect(frames.last().locator('img')).toBeHidden()
  await expect(page.locator('.print[aria-busy]')).toHaveCount(1)
  await (await pending).fulfill({ path: train })
  await expect(slow.locator('img')).toHaveCSS('opacity', '1')
  await expect(page.locator('.print[aria-busy]')).toHaveCount(0)
})

test('по прямой ссылке на историю оригиналы загружаются только при увеличении выбранных фото', async ({ page }) => {
  // Even an older response with displayUrl must not trigger intermediate-size downloads.
  const photos = [1, 2, 3].map(i => ({
    url: '/full/' + i, thumbnailUrl: '/small/' + i, displayUrl: '/slide/' + i,
  }))
  const story = { ...fields, id: '1', palette: 0, photo: photos[0], photos, audio: null }
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [story] }))
  const requests: string[] = []
  const large = () => requests.filter(path => !path.startsWith('/small/'))
  await page.route(/\/(small|slide|full)\/\d$/, route => {
    const path = new URL(route.request().url()).pathname
    requests.push(path)
    return route.fulfill({ path: path.endsWith('/2') ? train : cake })
  })

  await page.goto('/album/olya#story/1')
  await expect.poll(() => [...requests].sort()).toEqual(['/small/1', '/small/2', '/small/3'])
  const cover = page.locator('#cover-photo')
  await expect(cover).toHaveAttribute('src', '/small/1')
  await expect(cover).toHaveCSS('object-fit', 'cover')
  await page.locator('#photo-next').click()
  await expect(cover).toHaveAttribute('src', '/small/2')
  expect(large()).toEqual([])

  await cover.click()
  const viewer = page.getByRole('dialog')
  await expect(viewer.locator('img')).toHaveAttribute('src', '/full/2')
  expect(large()).toEqual(['/full/2'])
  await viewer.locator('#photo-prev').click()
  await expect(viewer.locator('img')).toHaveAttribute('src', '/full/1')
  await page.keyboard.press('Escape')
  await expect(viewer).toBeHidden()
  await page.locator('#photo-prev').click()
  await expect(cover).toHaveAttribute('src', '/small/3')
  expect(large()).toEqual(['/full/2', '/full/1'])
})

test('список загружает по два оригинала, просмотр подхватывает запрос и открывает фото вне очереди', async ({ page }) => {
  const photos = [1, 2, 3, 4, 5].map(i => ({
    url: '/full/' + i, thumbnailUrl: '/small/' + i, displayUrl: '/slide/' + i,
  }))
  const stories = [{ ...fields, id: '1', palette: 0, photo: photos[0], photos, audio: null }]
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: stories }))
  await page.route('**/small/*', route => route.fulfill({ path: cake }))
  const requests: string[] = []
  const pending = new Map<string, Route>()
  await page.route(/\/(full|slide)\/\d$/, route => {
    const path = new URL(route.request().url()).pathname
    requests.push(path)
    pending.set(path, route)
  })
  const requested = () => [...requests].sort()
  const finish = (i: number) => pending.get('/full/' + i)!.fulfill({ path: train, headers: { 'Cache-Control': 'no-store' } })

  await page.goto('/album/olya')
  await expect(page.getByText('Погнали!')).toBeVisible()
  expect(requests).toEqual([])
  await page.getByText('Погнали!').click()
  await expect.poll(requested).toEqual(['/full/1', '/full/2'])
  const row = page.locator('#story-list a')
  await expect(row.locator('img')).toHaveAttribute('src', '/small/1')
  await row.click()
  const image = page.locator('#cover-photo')
  const frame = page.locator('#viewer-frame')
  await expect(image).toHaveAttribute('src', '/small/1')
  await image.click()
  await expect(frame).toHaveAttribute('aria-busy', 'true')
  await expect(image).toHaveAttribute('src', '/small/1')
  expect(requested()).toEqual(['/full/1', '/full/2'])

  // Both background requests are still pending. The selected slide can bypass the queue.
  await page.keyboard.press('ArrowLeft')
  await expect.poll(requested).toEqual(['/full/1', '/full/2', '/full/5'])
  await expect(image).toHaveAttribute('src', '/small/5')
  await page.keyboard.press('ArrowRight')
  await expect(image).toHaveAttribute('src', '/small/1')
  await expect(frame).toHaveAttribute('aria-busy', 'true')
  expect(requested()).toEqual(['/full/1', '/full/2', '/full/5'])
  // Even a slide opened out of order keeps loading after the viewer moves on.
  await finish(5)
  await finish(1)
  await expect(image).toHaveAttribute('src', '/full/1')
  await expect(frame).not.toHaveAttribute('aria-busy')
  await expect.poll(requested).toEqual(['/full/1', '/full/2', '/full/3', '/full/5'])
  await finish(2)
  await expect.poll(requested).toEqual(photos.map(photo => photo.url))
  await Promise.all([finish(3), finish(4)])

  const loading = await frame.evaluateHandle(el => {
    const events: string[] = []
    new MutationObserver(() => events.push('busy')).observe(el, { attributeFilter: ['aria-busy'] })
    return events
  })
  await page.keyboard.press('ArrowRight')
  await expect(image).toHaveAttribute('src', '/full/2')
  await expect(image).toHaveJSProperty('fetchPriority', 'low')
  await page.keyboard.press('ArrowLeft')
  await expect(image).toHaveAttribute('src', '/full/1')
  await page.keyboard.press('ArrowLeft')
  await expect(image).toHaveAttribute('src', '/full/5')
  await expect(image).toHaveJSProperty('fetchPriority', 'high')
  await page.keyboard.press('ArrowRight')
  await expect(image).toHaveAttribute('src', '/full/1')
  expect(await loading.jsonValue()).toEqual([])
  await page.keyboard.press('Escape')
  await expect(image).toHaveAttribute('src', '/small/1')
  expect(requested()).toEqual(photos.map(photo => photo.url))

  const added = { url: '/full/6', thumbnailUrl: '/small/6', displayUrl: '/slide/6' }
  stories.push({ ...stories[0], id: '2', photo: added, photos: [added] })
  await page.getByText('К историям').click()
  await expect.poll(requested).toEqual([...photos, added].map(photo => photo.url))
  await finish(6)
})

test('загруженные оригиналы повторно открываются без миниатюры и индикатора до перезагрузки альбома', async ({ page }) => {
  const photos = [1, 2].map(i => ({ url: '/full/' + i, thumbnailUrl: '/small/' + i }))
  const story = { ...fields, id: '1', palette: 0, photo: photos[0], photos, audio: null }
  const other = { ...fields, id: '2', palette: 1, photo: { url: '/full/3', thumbnailUrl: '/small/3' }, audio: null }
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [story, other] }))
  await page.route('**/small/*', route => route.fulfill({ path: cake }))
  const requests: string[] = []
  await page.route('**/full/*', route => {
    const path = new URL(route.request().url()).pathname
    requests.push(path)
    return route.fulfill({ path: path === '/full/1' ? cake : train, headers: { 'Cache-Control': 'no-store' } })
  })

  await page.goto('/album/olya#story/1')
  const cover = page.locator('#photo-open img')
  const frame = page.locator('#viewer-frame')
  const image = frame.locator('img')
  await cover.click()
  await expect(image).toHaveAttribute('src', '/full/1')
  const first = await image.elementHandle()
  await page.keyboard.press('ArrowRight')
  await expect(image).toHaveAttribute('src', '/full/2')
  const second = await image.elementHandle()

  // Capture even a loading state that disappears before the next browser paint.
  const changes = await frame.evaluateHandle(el => {
    const log: string[] = []
    new MutationObserver(records => {
      for (const record of records) {
        if (record.attributeName) log.push(record.attributeName)
        for (const node of record.addedNodes) {
          if (node instanceof HTMLImageElement) log.push(node.getAttribute('src')!)
        }
      }
    }).observe(el, { attributeFilter: ['aria-busy'], childList: true })
    return log
  })
  await page.keyboard.press('ArrowLeft')
  await expect(image).toHaveAttribute('src', '/full/1')
  expect(await changes.jsonValue()).toEqual(['/full/1'])
  expect(await image.evaluate((el, original) => el === original, first)).toBe(true)

  async function checkCachedPair() {
    await cover.click()
    await expect(image).toHaveAttribute('src', '/full/1')
    expect(await image.evaluate((el, original) => el === original, first)).toBe(true)
    await page.keyboard.press('ArrowRight')
    await expect(image).toHaveAttribute('src', '/full/2')
    expect(await image.evaluate((el, original) => el === original, second)).toBe(true)
    expect(await changes.jsonValue()).not.toContain('aria-busy')
  }

  async function switchStory(id: string) {
    await page.keyboard.press('Escape')
    await page.getByText('К историям').click()
    await page.locator(`#story-list a[href="#story/${id}"]`).click()
  }

  await page.keyboard.press('Escape')
  await checkCachedPair()
  expect(requests).toEqual(['/full/1', '/full/2'])

  await switchStory('2')
  await cover.click()
  await expect(image).toHaveAttribute('src', '/full/3')
  await changes.evaluate(log => { log.length = 0 })
  await switchStory('1')
  await checkCachedPair()
  expect(requests).toEqual(['/full/1', '/full/2', '/full/3'])

  await page.reload()
  await cover.click()
  await expect(image).toHaveAttribute('src', '/full/1')
  expect(requests).toEqual(['/full/1', '/full/2', '/full/3', '/full/1'])
})

test('список готовит оригиналы всех историй и соседние миниатюры видимых, учитывая экономию трафика', async ({ page }) => {
  const stories = Array.from({ length: 10 }, (_, i) => {
    const photos = [1, 2, 3, 4].map(n => ({
      url: `/full/${i}/${n}`, thumbnailUrl: `/small/${i}/${n}`,
    }))
    return { ...fields, id: String(i), palette: 0, photo: photos[0], photos, audio: null }
  })
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: stories }))
  const requests: string[] = []
  await page.route(/\/(small|slide|full)\/\d+\/\d$/, route => {
    requests.push(new URL(route.request().url()).pathname)
    return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="40"/>' })
  })
  await page.goto('/album/olya#stories')
  const originals = () => requests.filter(path => path.startsWith('/full/')).sort()
  const extra = () => requests.filter(path => !path.startsWith('/full/') && !/^\/small\/\d+\/1$/.test(path))
  await expect.poll(extra).toContain('/small/0/2')
  await expect.poll(extra).toContain('/small/0/4')
  await expect.poll(originals).toEqual(stories.flatMap(story => story.photos.map(photo => photo.url)).sort())
  expect(extra()).not.toContain('/small/9/2')
  await page.locator('#story-list li').last().scrollIntoViewIfNeeded()
  await expect.poll(extra).toContain('/small/9/2')
  expect(extra().every(path => /^\/small\/\d+\/[24]$/.test(path))).toBe(true)

  await page.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true } }))
  await page.waitForLoadState('networkidle')
  requests.length = 0
  await page.reload()
  await page.waitForLoadState('networkidle')
  expect(requests).toContain('/small/0/1')
  expect(extra()).toEqual([])
  expect(originals()).toEqual([])
  await page.locator('#story-list a').first().click()
  await page.locator('#cover-photo').click()
  await expect(page.locator('#viewer-frame img')).toHaveAttribute('src', '/full/0/1')
  expect(originals()).toEqual(['/full/0/1'])
})

test('кнопки и клавиатура листают миниатюры без повторных запросов', async ({ page }) => {
  const photos = [1, 2, 3].map(i => ({ url: '/full/' + i, thumbnailUrl: '/small/' + i }))
  const story = { ...fields, id: '1', palette: 0, photo: photos[0], photos, audio: null }
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [story] }))
  const requested: string[] = []
  await page.route('**/small/*', route => {
    const path = new URL(route.request().url()).pathname
    requested.push(path)
    return route.fulfill({ path: path === '/small/2' ? photo : cake })
  })
  await page.route('**/full/*', route => route.fulfill({ path: route.request().url().endsWith('/2') ? photo : cake }))
  await page.goto('/album/olya#stories')
  const row = page.locator('#story-list a')
  await expect.poll(() => [...requested].sort()).toEqual(['/small/1', '/small/2', '/small/3'])
  await row.click()
  const cover = page.locator('#cover-photo')
  const check = async (position: number) => {
    await expect(cover).toHaveAttribute('src', '/small/' + position)
    await expect(cover).toBeVisible()
    await expect(cover).toHaveAttribute('alt', 'Фото ' + position + ' из 3')
    await expect(page.locator('#photo-position')).toHaveText(position + '/3')
    await expect(page.locator('#photo-position')).not.toHaveAttribute('aria-busy')
  }
  await check(1)
  await page.locator('#photo-prev').click()
  await check(3)
  await page.keyboard.press('ArrowRight')
  await check(1)
  await page.locator('#photo-next').click()
  await check(2)
  await expect(cover).toHaveCSS('object-fit', 'contain')
  expect(requested).toHaveLength(3)
})

test('номер меняется вместе с миниатюрой, медленное фото можно пролистать', async ({ page }) => {
  const photos = [1, 2, 3].map(i => ({ url: '/full/' + i, thumbnailUrl: '/small/' + i }))
  const story = { ...fields, id: '1', palette: 0, photo: photos[0], photos, audio: null }
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [story] }))
  await page.route('**/small/1', route => route.fulfill({ path: cake }))
  await page.route('**/small/3', route => route.fulfill({ path: photo }))
  let release!: (route: Route) => void
  const second = new Promise<Route>(resolve => { release = resolve })
  await page.route('**/small/2', release)

  await page.goto('/album/olya#story/1', { waitUntil: 'domcontentloaded' })
  const cover = page.locator('#cover-photo')
  const counter = page.locator('#photo-position')
  await expect(cover).toHaveAttribute('src', '/small/1')
  await page.locator('#photo-next').click()
  await expect(cover).toHaveAttribute('src', '/small/1')
  await expect(counter).toHaveText('1/3')
  await expect(counter).toHaveAttribute('aria-busy', 'true')
  const spinner = () => counter.evaluate(el => getComputedStyle(el, '::before').opacity)
  await expect.poll(spinner).toBe('1')
  await page.locator('#photo-next').click()
  await expect(cover).toHaveAttribute('src', '/small/3')
  await expect(counter).toHaveText('3/3')
  await expect(counter).not.toHaveAttribute('aria-busy')
  await expect.poll(spinner).toBe('0')
  await page.locator('#photo-prev').click()
  await expect(counter).toHaveText('3/3')
  await (await second).fulfill({ path: train })
  await expect(cover).toHaveAttribute('src', '/small/2')
  await expect(counter).toHaveText('2/3')
  await expect(counter).not.toHaveAttribute('aria-busy')
})

test('в просмотре поздние ответы не заменяют выбранное фото, при ошибке остаётся миниатюра', async ({ page }) => {
  const photos = [1, 2, 3].map(i => ({ url: '/full/' + i, thumbnailUrl: '/small/' + i }))
  const story = { ...fields, id: '1', palette: 0, photo: photos[0], photos, audio: null }
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [story] }))
  const pending = new Map<string, Route>()
  await page.route(/\/(small|full)\/\d$/, route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/small/1' || path === '/small/3') return route.fulfill({ path: cake })
    if (path === '/full/2') return route.fulfill({ path: train })
    pending.set(path, route)
  })
  await page.goto('/album/olya#story/1', { waitUntil: 'domcontentloaded' })
  const cover = page.locator('#cover-photo')
  const frame = page.locator('#viewer-frame')
  const counter = page.locator('#photo-position')
  await expect(cover).toHaveAttribute('src', '/small/1')
  await page.locator('#photo-next').click()
  await expect(counter).toHaveAttribute('aria-busy', 'true')
  await cover.click()
  await expect.poll(() => pending.has('/full/1')).toBe(true)
  await expect(frame).toHaveAttribute('aria-busy', 'true')
  await expect(counter).not.toHaveAttribute('aria-busy')

  await page.locator('#photo-next').click()
  await expect(cover).toHaveAttribute('src', '/full/2')
  await expect(frame).not.toHaveAttribute('aria-busy')
  await pending.get('/small/2')!.fulfill({ path: train })
  await pending.get('/full/1')!.fulfill({ path: cake })
  await page.waitForLoadState('networkidle')
  await expect(cover).toHaveAttribute('src', '/full/2')
  await expect(counter).toHaveText('2/3')

  await page.locator('#photo-next').click()
  await expect(cover).toHaveAttribute('src', '/small/3')
  await expect(frame).toHaveAttribute('aria-busy', 'true')
  await expect.poll(() => pending.has('/full/3')).toBe(true)
  await pending.get('/full/3')!.fulfill({ status: 503 })
  await expect(frame).not.toHaveAttribute('aria-busy')
  await expect(cover).toHaveAttribute('src', '/small/3')
  await expect(cover).toBeVisible()
  await expect(counter).toHaveText('3/3')
  await expect(page.getByText('Фото недоступно')).toBeHidden()

  // A failed original must still be retried on the next visit.
  await page.route('**/full/3', route => route.fulfill({ path: photo }))
  await page.locator('#photo-prev').click()
  await expect(cover).toHaveAttribute('src', '/full/2')
  await page.locator('#photo-next').click()
  await expect(cover).toHaveAttribute('src', '/full/3')
  await expect(frame).not.toHaveAttribute('aria-busy')
})

test('пока загружается следующее фото, вертикальный снимок сохраняет масштаб и номер', async ({ page }) => {
  const photos = [albumPhoto('/cake'), albumPhoto('/train')]
  const story = {
    ...fields, id: '1', palette: 0, photo: photos[0], photos,
    audio: { kind: 'song', url: 'https://example.com/song' },
  }
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [story] }))
  await page.route('**/cake', route => route.fulfill({ path: cake }))
  let hold!: (route: Route) => void
  const pending = new Promise<Route>(resolve => { hold = resolve })
  await page.route('**/train', hold)

  // The card preloads the second thumbnail, whose response this test holds back.
  await page.goto('/album/olya#story/1', { waitUntil: 'domcontentloaded' })
  const cover = page.locator('#cover-photo')
  const counter = page.locator('#photo-position')
  await expect(cover).toHaveCSS('object-fit', 'cover')
  await page.locator('#photo-next').click()
  const next = await pending
  await expect(cover).toBeVisible()
  await expect(cover).toHaveAttribute('src', '/cake')
  await expect(cover).toHaveCSS('object-fit', 'cover')
  await expect(cover).toHaveCSS('padding', '0px')
  await expect(counter).toHaveText('1/2')
  await expect(cover).toHaveAttribute('alt', 'Фото 1 из 2')

  await next.fulfill({ path: train })
  await expect(counter).toHaveText('2/2')
  await expect(cover).toHaveAttribute('src', '/train')
  await expect(cover).toHaveAttribute('alt', 'Фото 2 из 2')
  await expect(cover).toHaveCSS('object-fit', 'cover')
})

test('карусель листается с клавиатуры, свайпом и кнопками даже при недоступном снимке', async ({ page }) => {
  const photos = [albumPhoto('/photo'), { url: '/missing' }, albumPhoto('/cake')]
  const story = { ...fields, id: '1', palette: 0, photo: photos[0], photos, audio: null }
  const old = { ...fields, id: '2', palette: 2, photo: photos[0], audio: null }
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [story, old] }))
  await page.route('**/photo', route => route.fulfill({ path: photo }))
  await page.route('**/missing?size=thumb', route => route.fulfill({ status: 404 }))
  let originals = 0
  await page.route('**/missing', route => {
    originals++
    return route.fulfill({ status: 404 })
  })
  await page.route('**/cake', route => route.fulfill({ path: cake }))
  await page.goto('/album/olya#stories')
  const rows = page.locator('#story-list a')
  await expect(rows.first().locator('img')).toHaveAttribute('src', '/photo')
  await expect.poll(() => originals).toBe(1)
  await rows.first().click()
  const cover = page.locator('#cover-photo')
  await expect(cover).toHaveAttribute('src', '/photo')
  await page.keyboard.press('ArrowLeft')
  await expect(cover).toHaveAttribute('src', '/cake')
  await expect(cover).toHaveCSS('object-fit', 'cover')
  await page.getByRole('button', { name: 'Предыдущее фото' }).click()
  await expect(page.getByText('Открыть фото')).toBeVisible()
  await expect(cover).toHaveCSS('object-fit', 'contain')
  expect(originals).toBe(1)
  await page.locator('#photo-open').click()
  await expect(page.getByText('Фото недоступно')).toBeVisible()
  expect(originals).toBe(2)
  await page.keyboard.press('Escape')
  await page.keyboard.press('ArrowRight')
  await expect(cover).toBeVisible()
  await expect(cover).toHaveCSS('object-fit', 'cover')
  await expect(page.getByText('Открыть фото')).toBeHidden()
  const box = (await cover.boundingBox())!
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width * .7, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .3, y)
  await page.mouse.up()
  await expect(page.locator('#photo-position')).toHaveText('1/3')
  await page.getByText('К историям').click()
  await rows.last().click()
  await expect(cover).toHaveAttribute('src', '/photo')
  await expect(page.locator('#photo-controls')).toBeHidden()
})

test('закрытие одиночного фото во время загрузки убирает индикатор и сохраняет миниатюру', async ({ page }) => {
  const picture = { url: '/full/1', thumbnailUrl: '/small/1' }
  const story = { ...fields, id: '1', palette: 0, photo: picture, audio: null }
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [story] }))
  await page.route('**/small/1', route => route.fulfill({ path: cake }))
  let release!: (route: Route) => void
  const pending = new Promise<Route>(resolve => { release = resolve })
  await page.route('**/full/1', release)
  await page.goto('/album/olya#story/1')
  const cover = page.locator('#cover-photo')
  const frame = page.locator('#viewer-frame')
  await cover.click()
  await expect(frame).toHaveAttribute('aria-busy', 'true')
  await expect(frame.locator('img')).toHaveAttribute('src', '/small/1')
  await expect.poll(() => frame.evaluate(el => {
    const ring = getComputedStyle(el, '::after')
    const centered = (start: string, end: string) => start === 'auto' && end === 'auto'
      || (parseFloat(start) > 0 && Math.abs(parseFloat(start) - parseFloat(end)) < 1)
    return {
      visible: ring.content !== 'none' && ring.opacity === '1' && parseFloat(ring.width) > 0,
      horizontal: ring.left === ring.right && centered(ring.marginLeft, ring.marginRight),
      vertical: ring.top === ring.bottom && centered(ring.marginTop, ring.marginBottom),
      pointerEvents: ring.pointerEvents,
    }
  })).toEqual({ visible: true, horizontal: true, vertical: true, pointerEvents: 'none' })
  await page.keyboard.press('Escape')
  await expect(frame).not.toHaveAttribute('aria-busy')
  await expect(cover).toHaveAttribute('src', '/small/1')
  await (await pending).fulfill({ path: train })
  await page.waitForLoadState('networkidle')
  await expect(cover).toHaveAttribute('src', '/small/1')
  await expect(cover).toBeVisible()
})

test('замена миниатюры на оригинал не сдвигает увеличенное фото, стрелки и номер', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 840 })
  const photos = [1, 2].map(i => ({ url: '/full/' + i, thumbnailUrl: '/small/' + i }))
  const story = { ...fields, id: '1', palette: 0, photo: photos[0], photos, audio: null }
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [story] }))
  const svg = (width: number, height: number) => ({
    contentType: 'image/svg+xml',
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%"/></svg>`,
  })
  await page.route('**/small/1', route => route.fulfill(svg(191, 240)))
  await page.route('**/small/2', route => route.fulfill(svg(240, 135)))
  const pending = new Map<string, Route>()
  await page.route('**/full/*', route => { pending.set(new URL(route.request().url()).pathname, route) })

  await page.goto('/album/olya#story/1', { waitUntil: 'domcontentloaded' })
  const cover = page.locator('#cover-photo')
  await expect(cover).toHaveAttribute('src', '/small/1')
  await cover.click()
  const viewer = page.getByRole('dialog')
  const frame = viewer.locator('#viewer-frame')
  const layout = () => viewer.evaluate(el =>
    ['img', '#viewer-frame', '#photo-prev', '#photo-next', '#photo-position'].map(selector =>
      el.querySelector(selector)!.getBoundingClientRect().toJSON()))
  await page.evaluate(() => document.fonts.ready)

  // Resizing to a thumbnail rounds the shorter side to a whole pixel.
  for (const [i, width, height] of [[1, 1914, 2400], [2, 2400, 1354]]) {
    if (i === 2) await viewer.locator('#photo-next').click()
    await expect(viewer.locator('img')).toHaveAttribute('src', '/small/' + i)
    await expect(viewer.getByRole('status')).toHaveText(i + '/2')
    await expect(viewer.getByRole('status')).not.toHaveAttribute('aria-busy')
    await expect(frame).toHaveAttribute('aria-busy', 'true')
    await expect.poll(() => pending.has('/full/' + i)).toBe(true)
    const before = await layout()
    expect(Math.max(before[0].width, before[0].height)).toBeGreaterThan(600)
    expect(before[0].width / before[0].height).toBeCloseTo(width / height, 1)
    await pending.get('/full/' + i)!.fulfill(svg(width, height))
    await expect(viewer.locator('img')).toHaveAttribute('src', '/full/' + i)
    await expect(frame).not.toHaveAttribute('aria-busy')
    expect(await layout()).toEqual(before)
  }
})

test('фото увеличивается на размытом фоне, после Esc карточка показывает выбранный кадр', async ({ page, browserName }) => {
  const viewport = { width: 960, height: 720 }
  await page.setViewportSize(viewport)
  const photos = [1, 2, 3].map(i => ({ url: '/full/' + i, thumbnailUrl: '/small/' + i }))
  const story = { ...fields, id: '1', palette: 0, photo: photos[0], photos, audio: null }
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [story] }))
  await page.route('**/small/*', route => route.fulfill({ path: route.request().url().endsWith('/3') ? photo : cake }))
  await page.route('**/full/*', route => route.fulfill({ path: route.request().url().endsWith('/3') ? photo : train }))
  await page.goto('/album/olya#story/1')
  const cover = page.locator('#cover-photo')
  const counterStyle = () => page.locator('#photo-position').evaluate(el => {
    const { height, padding, borderRadius, fontSize, fontWeight, color, backgroundColor } = getComputedStyle(el)
    return { height, padding, borderRadius, fontSize, fontWeight, color, backgroundColor }
  })
  await page.locator('#photo-next').click()
  await expect(cover).toHaveAttribute('src', '/small/2')
  const cardPhoto = (await cover.boundingBox())!
  const cardCounter = await counterStyle()
  const cardBorder = await cover.evaluate(el => getComputedStyle(el).boxShadow)
  await cover.click()

  const viewer = page.getByRole('dialog')
  const image = viewer.locator('img')
  await expect(image).toHaveAttribute('src', '/full/2')
  await expect(viewer.getByRole('button')).toHaveCount(2)
  // Browsers initially focus either the dialog or its first enabled arrow.
  await expect(page.locator('#photo-viewer:focus-within')).toBeVisible()
  await expect(page.locator(':focus')).toHaveCSS('outline-style', 'none')
  await expect(image).toBeVisible()
  await expect(image).toHaveCSS('object-fit', 'contain')
  expect(await viewer.boundingBox()).toEqual({ x: 0, y: 0, ...viewport })
  await expect(viewer).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(page.locator('body')).toHaveCSS('filter', /blur\([1-9]\d*px\)/)
  const { x, y, width, height } = (await image.boundingBox())!
  expect(width).toBeGreaterThan(cardPhoto.width)
  expect(height).toBeGreaterThan(cardPhoto.height)
  expect(Math.min(x, y, viewport.width - x - width, viewport.height - y - height)).toBeGreaterThan(0)
  expect(await counterStyle()).toEqual(cardCounter)
  expect(await image.evaluate(el => getComputedStyle(el).boxShadow)).toContain(cardBorder)
  const arrows = viewer.locator('.photo-arrows svg')
  await expect(arrows).toHaveCount(2)
  for (const arrow of await arrows.all()) {
    await expect(arrow).toHaveCSS('width', '24px')
    await expect(arrow).toHaveCSS('height', '24px')
  }

  async function checkControls(aspectRatio: number) {
    const [frame, counter, prev, next] = await viewer.evaluate(el =>
      ['img', '#photo-position', '#photo-prev', '#photo-next'].map(selector => {
        const { left, right, top, width, height } = el.querySelector(selector)!.getBoundingClientRect()
        return { left, right, top, width, height }
      }))
    expect(frame.width / frame.height).toBeCloseTo(aspectRatio)
    expect(counter.top - frame.top).toBeCloseTo(10, 0)
    expect(frame.right - counter.right).toBeCloseTo(10, 0)
    expect(prev.left).toBeCloseTo(frame.left, 0)
    expect(next.right).toBeCloseTo(frame.right, 0)
    for (const button of [prev, next]) {
      expect(button).toMatchObject({ width: 44, height: 44 })
      expect(button.top + button.height / 2).toBeCloseTo(frame.top + frame.height / 2, 0)
    }
  }

  await checkControls(4 / 5)
  await image.click()
  await expect(viewer).toBeVisible()
  await viewer.click({ position: { x: 10, y: viewport.height / 2 } })
  await expect(viewer).toBeHidden()
  const open = page.getByRole('button', { name: 'Увеличить фото' })
  await expect(open).toBeFocused()
  await expect(open).toHaveCSS('outline-style', 'none')

  await page.keyboard.press('Enter')
  await expect(image).toHaveAttribute('src', '/full/2')
  // WebKit on macOS uses Option+Tab to include buttons in keyboard navigation.
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
  await expect(viewer.locator('button:focus')).toHaveCSS('outline-style', 'solid')
  await viewer.getByRole('button', { name: 'Следующее фото' }).click()
  await expect(image).toHaveAttribute('src', '/full/3')
  await checkControls(1)
  await page.mouse.move(600, 360)
  await page.mouse.down()
  await page.mouse.move(360, 360)
  await page.mouse.up()
  await expect(image).toHaveAttribute('src', '/full/1')
  await page.keyboard.press('ArrowLeft')
  await expect(image).toHaveAttribute('src', '/full/3')
  await expect(viewer.getByRole('status')).toHaveText('3/3')
  await page.keyboard.press('Escape')
  await expect(viewer).toBeHidden()
  await expect(page.locator('body')).toHaveCSS('filter', 'none')
  await expect(cover).toHaveAttribute('src', /\/3$/)
  await expect(page.locator('#photo-position')).toHaveText('3/3')
})

test.describe('просмотр одиночного фото', () => {
  test.use({ hasTouch: true })

  test('одиночное фото открывается без кнопок и закрывается касанием фона или Esc', async ({ page }) => {
    const story = { ...fields, id: '1', palette: 0, photo: albumPhoto('/photo'), audio: null }
    await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [story] }))
    await page.route('**/photo', route => route.fulfill({ path: photo }))
    await page.goto('/album/olya#story/1')
    const open = page.getByRole('button', { name: 'Увеличить фото' })
    const viewer = page.getByRole('dialog')
    const image = viewer.locator('img')

    await page.locator('#cover-photo').tap()
    await expect(image).toHaveAttribute('src', '/full/photo')
    await expect(viewer.getByRole('button')).toHaveCount(0)
    await image.tap()
    await expect(viewer).toBeVisible()
    await viewer.tap({ position: { x: 195, y: 10 } })
    await expect(viewer).toBeHidden()
    await expect(open).toBeFocused()
    await expect(open).toHaveCSS('outline-style', 'none')

    await page.keyboard.press('Enter')
    await expect(viewer).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(open).toBeFocused()
    await expect(open).toHaveCSS('outline-style', 'solid')
  })
})

test('«Погнали!» и возврат из карточки по ссылке или через браузер обновляют список', async ({ page }) => {
  const story = { ...fields, id: '1', palette: 0, photo: albumPhoto('/photo'), audio: null }
  const records: typeof story[] = []
  let requests = 0
  await page.route('**/api/album/olya/stories', route => {
    requests++
    return route.fulfill({ json: records })
  })
  await page.route('**/photo', route => route.fulfill({ path: photo }))
  await page.goto('/album/olya')
  const open = page.getByText('Погнали!')
  await expect(open).toBeVisible()
  expect(requests).toBe(0)
  records.push(story)
  await open.click()
  const titles = page.locator('#story-list .title')
  await expect(titles).toHaveText([story.title])
  await expect(page.locator('#empty')).toBeHidden()
  expect(requests).toBe(1)

  await page.getByText('К обложке').click()
  await expect(open).toBeVisible()
  expect(requests).toBe(1)
  const next = { ...story, id: '2', title: 'Торт на двоих' }
  records.push(next)
  await open.click()
  await expect(titles).toHaveText([story.title, next.title])
  await titles.last().click()
  await expect(page.locator('#card-title')).toHaveText(next.title)
  expect(requests).toBe(2)

  const third = { ...story, id: '3', title: 'Первый поезд к морю' }
  records.push(third)
  await page.getByText('К историям').click()
  await expect(titles).toHaveText([story.title, next.title, third.title])
  await expect(page.locator('#story-list a').nth(1)).toBeFocused()
  expect(requests).toBe(3)

  await titles.last().click()
  await expect(page.locator('#card-title')).toHaveText(third.title)
  records.push({ ...story, id: '4', title: 'Новая история' })
  await page.goBack()
  await expect(titles).toHaveText([story.title, next.title, third.title, 'Новая история'])
  await expect(page.locator('#story-list a').nth(2)).toBeFocused()
  expect(requests).toBe(4)
})

test.describe('возврат к списку историй', () => {
  test.use({ hasTouch: true })

  test('рамка фокуса видна с клавиатуры и скрыта после касания', async ({ page }) => {
    const story = { ...fields, id: '1', palette: 0, photo: albumPhoto('/photo'), audio: null }
    const records = [story]
    await page.route('**/api/album/olya/stories', route => route.fulfill({ json: records }))
    await page.route('**/photo', route => route.fulfill({ path: photo }))
    await page.goto('/album/olya#stories')
    const row = page.locator('#story-list a[href="#story/1"]')
    const back = page.getByText('К историям')

    await row.tap()
    await back.tap()
    await expect(row).toBeFocused()
    await expect(row).toHaveCSS('outline-style', 'none')

    await row.press('Enter')
    await expect(back).toBeVisible()
    await back.press('Enter')
    await expect(row).toBeFocused()
    await expect(row).toHaveCSS('outline-style', 'solid')

    await row.tap()
    await expect(back).toBeVisible()
    records.unshift({ ...story, id: '2' })
    await page.goBack()
    await expect(page.locator('#story-list a')).toHaveCount(2)
    await expect(row).toBeFocused()
    await expect(row).toHaveCSS('outline-style', 'none')
  })
})

test('при возврате список доступен сразу, даже если обновление задержалось или не удалось', async ({ page }) => {
  const story = { ...fields, id: '1', palette: 0, photo: albumPhoto('/photo'), audio: null }
  const url = '**/api/album/olya/stories'
  await page.route(url, route => route.fulfill({ json: [story] }))
  await page.route('**/photo', route => route.fulfill({ path: photo }))
  await page.goto('/album/olya#story/1')
  const back = page.getByText('К историям')
  const row = page.locator('#story-list a')
  await expect(back).toBeVisible()

  let hold!: (route: Route) => void
  const pending = new Promise<Route>(resolve => { hold = resolve })
  await page.route(url, hold, { times: 1 })
  await back.click()
  const refresh = await pending
  await expect(page.locator('#loading')).toBeHidden()
  await row.click()
  await expect(back).toBeVisible()
  await refresh.fulfill({ json: [] })

  await page.route(url, route => route.fulfill({ status: 503 }), { times: 1 })
  const failed = page.waitForResponse(url)
  await back.click()
  expect((await failed).status()).toBe(503)
  await expect(page.locator('#loading')).toBeHidden()
  await expect(row).toBeFocused()
  await row.click()
  await expect(page.locator('#card-title')).toHaveText(story.title)
})

test('только в списке заголовок занимает не больше трёх строк', async ({ page }) => {
  const titles = ['Как мы пропустили последний автобус и пели любимые песни на остановке до самого утра', 'Лето']
  const records = titles.map((title, i) => ({
    ...fields, title, id: String(i), palette: i, photo: albumPhoto('/photo'), audio: null,
  }))
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: records }))
  await page.route('**/photo', route => route.fulfill({ path: photo }))
  await page.goto('/album/olya#stories')
  const list = page.locator('#story-list .title')
  await expect(list).toHaveText(titles)
  const lines = (el: Element) => Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))
  expect(await list.first().evaluate(lines)).toBe(3)
  expect(await list.last().evaluate(lines)).toBe(1)
  await list.first().click()
  const heading = page.locator('#card-title')
  await expect(heading).toHaveText(titles[0])
  expect(await heading.evaluate(lines)).toBeGreaterThan(3)
})

test('цвет списка и карточки определяется палитрой из API, а не порядком в списке', async ({ page }) => {
  const root = '/api/album/olya/stories/'
  const records = [19, 0, 2].map((palette, i) => ({
    ...fields, id: String(i), palette, photo: albumPhoto(root + i + '/photo'),
    audio: i === 0 ? { kind: 'voice', duration: 5, url: root + i + '/voice' } : null,
  }))
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: records }))
  await page.route('**/photo', route => route.fulfill({ path: photo }))
  await page.route('**/voice', route => route.fulfill({ path: voice }))
  await page.goto('/album/olya')
  await page.getByText('Погнали!').click()
  const rows = page.locator('#story-list li')
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText('Голосовушка · 0:05')
  for (const [index, story] of records.entries()) {
    const row = rows.nth(index)
    await expect(row).toHaveAttribute('data-palette', String(story.palette))
    const color = await row.locator('.print').evaluate(el => getComputedStyle(el).backgroundColor)
    await row.locator('a').click()
    await expect(page.locator('#card-title')).toHaveText(story.title)
    await expect(page.locator('#preview')).toHaveAttribute('data-palette', String(story.palette))
    expect(await page.locator('.cover-media').evaluate(el => getComputedStyle(el, '::before').backgroundColor)).toBe(color)
    await page.getByText('К историям').click()
    await expect(row.locator('a')).toBeFocused()
  }
  await page.getByText('К обложке').click()
  await expect(page.locator('#cover')).toBeVisible()
})

test('ссылки назад остаются сверху при прокрутке, а список сохраняет позицию', async ({ page }) => {
  const records = Array.from({ length: 14 }, (_, i) => ({
    ...fields, id: String(i), palette: i, message: fields.message.repeat(100), photo: albumPhoto('/photo'), audio: null,
  }))
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: records }))
  await page.route('**/photo', route => route.fulfill({ path: photo }))
  await page.goto('/album/olya#stories')

  async function waitForPage(selector: string) {
    const section = page.locator(selector)
    await expect(section).toBeVisible()
    await section.evaluate(async el => {
      await Promise.all([document.fonts.ready, ...el.getAnimations().map(animation => animation.finished)])
    })
  }

  async function expectSeparator(visible: boolean) {
    const bar = page.locator('.back-bar:visible')
    await expect.poll(() => bar.evaluate(el => getComputedStyle(el, '::after').opacity)).toBe(visible ? '1' : '0')
  }

  async function clickBack(name: string) {
    const link = page.getByRole('link', { name })
    await expect(link).toBeInViewport({ ratio: 1 })
    const { x, y, width, height } = (await link.boundingBox())!
    expect(y).toBeLessThan(height)
    // Click at the visible position so Playwright cannot scroll the link into view.
    await page.mouse.click(x + width / 2, y + height / 2)
  }

  const row = page.locator('#story-list a').nth(7)
  await waitForPage('#stories')
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  await expectSeparator(false)
  await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const top = await page.evaluate(() => window.scrollY)
  expect(top).toBeGreaterThan(0)
  await expectSeparator(true)
  await row.click()
  await waitForPage('#detail')
  await expectSeparator(false)
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect(page.locator('#card-title')).not.toBeInViewport()
  await expectSeparator(true)
  await clickBack('К историям')
  await waitForPage('#stories')
  await expect(row).toBeFocused()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(top)
  await expectSeparator(true)
  await clickBack('К обложке')
  await expect(page.locator('#cover')).toBeVisible()
})
