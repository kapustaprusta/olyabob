import { expect, test, type Page, type Route } from '@playwright/test'
import { readFileSync } from 'node:fs'

const fields = { sender: 'Лизы', recipient: 'Ольчику', title: 'На остановке', message: 'Обнимаю!\nС днём рождения!' }
const photo = readFileSync(new URL('../../interactive-mockups/friends-form/example-photo.jpg', import.meta.url))
const cake = readFileSync(new URL('../../interactive-mockups/album/assets/cake.jpg', import.meta.url))
const posts = '**/api/add/demo/stories'

test.beforeEach(async ({ context }) => {
  await context.route('**/api/**', route => route.fulfill({ status: 404 }))
  await context.route('**/api/add/*', route => route.fulfill({ json: { status: 'ok' } }))
  await context.route('**/api/add/demo/preview', route => route.fulfill({ json: { palette: 0 } }))
})

async function fill(page: Page) {
  await page.goto('/add/demo')
  await fillFields(page)
}

async function fillFields(page: Page) {
  for (const [id, value] of Object.entries(fields)) await page.locator('#' + id).fill(value)
  await page.locator('#photo-file').setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: photo })
  await expect(page.locator('#preview-button')).toBeEnabled()
}

async function submission(route: Route) {
  const request = route.request()
  return new Response(new Uint8Array(request.postDataBuffer()!), {
    headers: { 'Content-Type': request.headers()['content-type'] },
  }).formData()
}

test('новая история начинается с пустой формы и получает свой UUID даже с теми же данными', async ({ page }) => {
  const stories: FormData[] = []
  await page.route(posts, async route => {
    const body = await submission(route)
    stories.push(body)
    await route.fulfill({ json: { id: body.get('id'), palette: 0 } })
  })
  await fill(page)
  await page.reload()
  await expect(page.locator('#draft-status')).toContainText('Черновик восстановлен')
  await page.locator('#photo-file').setInputFiles({ name: 'bad.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('bad') })
  await expect(page.locator('#photo-status')).toBeVisible()
  await page.locator('#preview-button').click()
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation')).toBeVisible()
  const cover = await page.locator('#confirmation #cover-photo').getAttribute('src')
  await page.getByRole('button', { name: 'Добавить новую историю' }).click()
  await expect(page.locator('#story-heading')).toBeFocused()
  await expect(page.locator('#draft-status')).toBeEmpty()
  for (const id of Object.keys(fields)) await expect(page.locator('#' + id)).toHaveValue('')
  await expect(page.locator('#photo-list img')).toHaveCount(0)
  await expect(page.locator('#photo-button')).toHaveText('Добавить фото')
  await expect(page.locator('#photo-status')).toBeEmpty()
  await expect(page.locator('#preview-button')).toBeDisabled()
  expect(await page.evaluate(url => fetch(url).then(() => true, () => false), cover!)).toBe(false)

  await fillFields(page)
  await page.locator('#preview-button').click()
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation')).toBeVisible()
  expect(stories).toHaveLength(2)
  expect(stories[1].get('id')).not.toBe(stories[0].get('id'))
  expect(stories[1].getAll('photo')).toHaveLength(1)
})

test('после потери ответа черновик сохраняет все фото, поля, ссылку на альбом и UUID до успешной отправки', async ({ page }) => {
  const attempts: FormData[] = []
  const resolvedUrl = 'https://open.spotify.com/album/6OyOqMxm2E9OTschfVmYaG'
  await page.route('**/api/add/demo/song?*', route => route.fulfill({ json: { title: 'DIVA', artist: 'CREAM SODA', resolvedUrl } }), { times: 1 })
  await page.route(posts, async route => {
    const body = await submission(route)
    attempts.push(body)
    if (attempts.length === 1) return route.abort()
    await route.fulfill({ json: { id: body.get('id'), palette: 2 } })
  })
  await fill(page)
  await page.locator('#photo-file').setInputFiles({ name: 'cake.jpg', mimeType: 'image/jpeg', buffer: cake })
  await expect(page.locator('#preview-button')).toBeEnabled()
  const url = 'https://spotify.link/short'
  await page.locator('#song').fill(url)
  await page.reload()
  await expect(page.locator('#song')).toHaveValue(url)
  await page.locator('#preview-button').click()
  await page.locator('#add-story').click()
  await expect(page.locator('#submit-status')).toContainText('Попробуй ещё раз')

  await page.reload()
  await expect(page.locator('#message')).toHaveValue(fields.message)
  await page.goto('/add/other')
  await expect(page.locator('#story')).toBeVisible()
  await expect(page.locator('#sender')).toHaveValue('')
  await page.goto('/add/demo')
  await expect(page.locator('#draft-status')).toContainText('Черновик восстановлен')
  for (const [id, value] of Object.entries(fields)) await expect(page.locator('#' + id)).toHaveValue(value)
  await expect(page.locator('#photo-list img')).toHaveCount(2)
  await expect(page.locator('#song')).toHaveValue(url)
  await page.locator('#preview-button').click()
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation')).toHaveAttribute('data-palette', '2')
  await expect(page.locator('#confirmation #song-badge')).toHaveAttribute('href', resolvedUrl)
  await expect(page.locator('#confirmation #song-title')).toHaveText('DIVA')
  expect(attempts[1].get('id')).toEqual(attempts[0].get('id'))
  expect(attempts[1].getAll('photo').map(file => (file as File).name)).toEqual(['photo.jpg', 'cake.jpg'])
  expect(attempts[0].get('song_url')).toBe(resolvedUrl)
  expect(attempts[1].get('song_url')).toBe(resolvedUrl)
  expect(attempts[1].get('song_title')).toBe('DIVA')
  expect(attempts[1].get('song_artist')).toBe('CREAM SODA')
  await page.reload()
  await expect(page.locator('#story')).toBeVisible()
  await expect(page.locator('#message')).toHaveValue('')
  await expect(page.locator('#photo-list img')).toHaveCount(0)
})

test('закрытие вкладки во время подготовки сохраняет очередь и порядок, сжатие продолжается при открытии', async ({ page, context }) => {
  await fill(page)
  await page.evaluate(() => {
    HTMLImageElement.prototype.decode = () => new Promise<void>(() => {})
  })
  const large = Buffer.concat([cake, Buffer.alloc(1024 * 1024)])
  const files = Array.from({ length: 9 }, (_, i) => ({
    name: `photo-${i}.jpg`, mimeType: 'image/jpeg', buffer: i === 1 ? large : cake,
  }))
  await page.locator('#photo-file').setInputFiles(files)
  await expect(page.locator('#photo-list [aria-busy]')).toHaveCount(9)
  await expect(page.locator('#preview-button')).toBeDisabled()
  await page.locator('#photo-list img').press('ArrowRight')
  // Wait for storage, keeping the very first decode blocked.
  await expect.poll(() => page.evaluate(() => new Promise<number>((resolve, reject) => {
    const request = indexedDB.open('olyabob-media', 1)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const count = db.transaction('files').objectStore('files').count()
      count.onerror = () => reject(count.error)
      count.onsuccess = () => resolve(count.result)
      db.close()
    }
  }))).toBe(10)
  expect(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true)
  await page.close()

  const reopened = await context.newPage()
  await reopened.goto('/add/demo')
  await expect(reopened.locator('#draft-status')).toContainText('Черновик восстановлен')
  await expect(reopened.locator('#photo-list img')).toHaveCount(10)
  await expect(reopened.locator('#preview-button')).toBeEnabled()
  await reopened.reload()
  let uploaded: File[] = []
  await reopened.route(posts, async route => {
    const body = await submission(route)
    uploaded = body.getAll('photo') as File[]
    await route.fulfill({ json: { id: body.get('id') } })
  })
  await reopened.locator('#preview-button').click()
  await reopened.locator('#add-story').click()
  await expect(reopened.locator('#confirmation')).toBeVisible()
  expect(uploaded.map(file => file.name)).toEqual([files[0].name, 'photo.jpg', ...files.slice(1).map(file => file.name)])
  expect(uploaded[2].size).toBeLessThan(large.length)
})

test('если вкладка закрыта до записи файла, форма предупреждает о неполном наборе фото', async ({ page, context }) => {
  await fill(page)
  await page.evaluate(() => {
    File.prototype.arrayBuffer = () => new Promise<ArrayBuffer>(() => {})
    HTMLImageElement.prototype.decode = () => new Promise<void>(() => {})
  })
  await page.locator('#photo-file').setInputFiles({ name: 'cake.jpg', mimeType: 'image/jpeg', buffer: cake })
  await expect(page.locator('#photo-list [aria-busy]')).toHaveCount(1)
  expect(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(false)
  await page.close()
  const reopened = await context.newPage()
  await reopened.goto('/add/demo')
  await expect(reopened.locator('#photo-list img')).toHaveCount(1)
  await expect(reopened.locator('#draft-status')).toContainText('Сохранилось 1 из 2 фото')
})

test('черновик со старым одиночным фото можно дополнить и удалить первое фото', async ({ page }) => {
  await page.goto('/add/demo')
  await expect(page.locator('#story')).toBeVisible()
  await page.evaluate(async ({ fields, encoded }) => {
    const key = '/api/add/demo'
    const version = crypto.randomUUID()
    localStorage.setItem('olyabob:' + key, JSON.stringify({ ...fields, music: true, song: '', photo: version }))
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0)).buffer
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('olyabob-media', 1)
      request.onsuccess = () => {
        const tx = request.result.transaction('files', 'readwrite')
        tx.objectStore('files').put({ version, bytes, type: 'image/jpeg', name: 'old.jpg' }, [key, 'photo'])
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject()
      }
      request.onerror = () => reject()
    })
  }, { fields, encoded: photo.toString('base64') })
  await page.reload()
  await expect(page.locator('#photo-list img')).toBeVisible()
  await page.locator('#photo-file').setInputFiles({ name: 'cake.jpg', mimeType: 'image/jpeg', buffer: cake })
  await expect(page.locator('#preview-button')).toBeEnabled()
  await page.reload()
  await expect(page.locator('#photo-list img')).toHaveCount(2)
  await page.getByRole('button', { name: 'Удалить фото 1' }).click()
  await page.reload()
  await expect(page.locator('#photo-list img')).toHaveCount(1)
  let uploaded: FormData | undefined
  await page.route(posts, async route => {
    uploaded = await submission(route)
    await route.fulfill({ json: { id: uploaded.get('id'), palette: 0 } })
  })
  await page.locator('#preview-button').click()
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation')).toBeVisible()
  expect((uploaded!.get('photo') as File).name).toBe('cake.jpg')
})

test('после перезагрузки и прерывания перезаписи остаётся готовое голосовое', async ({ page }) => {
  await page.addInitScript(() => {
    const getUserMedia = async () => {
      const context = new AudioContext()
      const tone = context.createOscillator()
      const output = context.createMediaStreamDestination()
      tone.connect(output)
      tone.start()
      const track = output.stream.getAudioTracks()[0]
      window.addEventListener('interrupt', () => track.dispatchEvent(new Event('mute')), { once: true })
      return output.stream
    }
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia } })
  })
  await fill(page)
  await page.locator('#choose-voice').click()
  await page.locator('#record').click()
  await expect(page.locator('#voice-time')).toHaveText('0:01')
  await page.locator('#record').click()
  await expect(page.locator('#rerecord')).toBeVisible()
  const wave = await page.locator('#record-wave path').getAttribute('d')
  await page.locator('#choose-song').click()
  await page.reload()
  await expect(page.locator('#song')).toBeVisible()
  await page.locator('#choose-voice').click()
  await expect(page.locator('#record-wave path')).toHaveAttribute('d', wave!)
  const source = await page.locator('#voice-replay').getAttribute('src')
  await page.locator('#rerecord').click()
  await expect(page.locator('#voice-field')).toHaveAttribute('data-state', 'recording')
  await page.evaluate(() => window.dispatchEvent(new Event('interrupt')))
  await expect(page.locator('#record-status')).toContainText('Предыдущая запись сохранена')
  await expect(page.locator('#voice-replay')).toHaveAttribute('src', source!)
  await page.reload()
  await expect(page.locator('#voice-panel')).toBeVisible()
  await page.locator('#preview-button').click()
  await page.getByRole('button', { name: 'Воспроизвести голосовушку' }).click()
  await expect(page.getByRole('button', { name: 'Приостановить голосовушку' })).toBeVisible()
})

test('если хранилище файлов стало недоступно, остаются текст и оба предупреждения', async ({ page }) => {
  await fill(page)
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { value: undefined }))
  await page.reload()
  await expect(page.locator('#message')).toHaveValue(fields.message)
  await expect(page.locator('#draft-status')).toContainText('Часть черновика восстановлена')
  await expect(page.locator('#draft-status')).toContainText('Не удалось сохранить')
  await expect(page.locator('#photo-list img')).toHaveCount(0)
  await expect(page.locator('#preview-button')).toBeDisabled()
})

for (const failure of ['отключена база', 'исчерпана квота']) {
  test('отправка при ошибке хранилища, ' + failure, async ({ page }) => {
    await page.addInitScript(disabled => {
      if (disabled) Object.defineProperty(window, 'indexedDB', { value: undefined })
      else IDBObjectStore.prototype.put = () => { throw new DOMException('Storage full', 'QuotaExceededError') }
    }, failure === 'отключена база')
    await page.route(posts, async route => {
      const body = await submission(route)
      await route.fulfill({ json: { id: body.get('id'), palette: 0 } })
    })
    await fill(page)
    await expect(page.locator('#draft-status')).toContainText('Не удалось сохранить')
    await page.locator('#preview-button').click()
    await page.locator('#add-story').click()
    await expect(page.locator('#confirmation')).toBeVisible()
    await page.reload()
    await expect(page.locator('#story')).toBeVisible()
    await expect(page.locator('#sender')).toHaveValue('')
  })
}

test('поздний успех отправки не стирает изменения в соседней вкладке', async ({ context, page }) => {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route(posts, async route => {
    const body = await submission(route)
    await pending
    await route.fulfill({ json: { id: body.get('id'), palette: 0 } })
  })
  await fill(page)
  await page.locator('#preview-button').click()
  const sent = page.waitForRequest(posts)
  await page.locator('#add-story').click()
  await sent
  const other = await context.newPage()
  await other.goto('/add/demo')
  await expect(other.locator('#title')).toHaveValue(fields.title)
  await other.locator('#title').fill('Новая история')
  release()
  await expect(page.locator('#confirmation')).toBeVisible()
  await page.getByRole('button', { name: 'Добавить новую историю' }).click()
  await page.locator('#title').fill('Другая история')
  await other.reload()
  await expect(other.locator('#title')).toHaveValue('Новая история')
  await expect(other.locator('#photo-list img')).toBeVisible()
})
