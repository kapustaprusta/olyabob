import { expect, test, type Route } from '@playwright/test'
import { fileURLToPath } from 'node:url'

const image = fileURLToPath(new URL('../../interactive-mockups/album/assets/cake.jpg', import.meta.url))
const photo = { url: '/full/1', thumbnailUrl: '/small/1' }
const story = { id: '1', palette: 0, sender: 'Лизы', recipient: 'Оле', title: 'Вместе', message: 'Ура!', photo, audio: null }

test('карточка подхватывает оригинал при сбое миниатюры и сохраняет его при перелистывании без сети', async ({ page }) => {
  const photos = [photo, { url: '/full/2', thumbnailUrl: '/small/2' }]
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [{ ...story, photos }] }))
  await page.route('**/small/1', route => route.fulfill({ path: image }))
  await page.route('**/small/2', route => route.abort('internetdisconnected'))
  await page.route('**/full/1', route => route.fulfill({ path: image }))
  let release!: (route: Route) => void
  const pending = new Promise<Route>(resolve => { release = resolve })
  let downloads = 0
  await page.route('**/full/2', route => {
    downloads++
    if (downloads === 1) release(route)
    else return route.abort('internetdisconnected')
  })

  await page.goto('/album/olya#stories', { waitUntil: 'domcontentloaded' })
  await page.locator('#story-list a').click()
  const cover = page.locator('#cover-photo')
  await expect(cover).toHaveAttribute('src', '/small/1')
  await page.locator('#photo-next').click()
  await expect(page.getByText('Открыть фото')).toBeVisible()
  await (await pending).fulfill({ path: image, headers: { 'Cache-Control': 'no-store' } })
  await expect(cover).toHaveAttribute('src', '/full/2')
  await expect(cover).toBeVisible()
  await page.locator('#photo-prev').click()
  await expect(cover).toHaveAttribute('src', '/small/1')
  await page.locator('#photo-next').click()
  await expect(cover).toHaveAttribute('src', '/full/2')
  await expect(cover).toBeVisible()
  await expect(page.locator('#photo-position')).toHaveText('2/2')
  await expect(page.getByText('Открыть фото')).toBeHidden()
  await cover.click()
  await expect(page.locator('#viewer-frame img')).toHaveAttribute('src', '/full/2')
  await page.keyboard.press('Escape')
  await expect(page.locator('#photo-viewer')).toBeHidden()
  await page.route('**/small/2', route => route.fulfill({ path: image }))
  await page.locator('#photo-prev').click()
  await expect(cover).toHaveAttribute('src', '/small/1')
  await page.locator('#photo-next').click()
  await expect(cover).toHaveAttribute('src', '/small/2')
  expect(downloads).toBe(1)
})

for (const outcome of ['загрузка', 'ошибка', 'уход из истории']) {
  test('индикатор одиночного фото в карточке — ' + outcome, async ({ page }) => {
    await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [story] }))
    let release!: (route: Route) => void
    const pending = new Promise<Route>(resolve => { release = resolve })
    await page.route('**/small/1', route => route.fulfill({ path: image }))
    await page.route('**/small/1', release, { times: 1 })
    await page.route('**/full/1', route => route.fulfill({ path: image }))
    await page.goto('/album/olya#story/1', { waitUntil: 'domcontentloaded' })
    const media = page.locator('.cover-media')
    const spinner = () => media.evaluate(el => getComputedStyle(el, '::after').opacity)
    await expect(media).toBeVisible()
    await expect(page.locator('#photo-controls')).toBeHidden()
    await expect(media).toHaveAttribute('aria-busy', 'true')
    await expect.poll(spinner).toBe('1')
    const request = await pending
    if (outcome === 'уход из истории') {
      await page.getByText('К историям').click()
      await expect(media).not.toHaveAttribute('aria-busy')
      await request.fulfill({ path: image })
      await expect(page.locator('#story-list')).toBeVisible()
    } else if (outcome === 'ошибка') {
      await request.fulfill({ status: 404 })
      await expect(page.getByText('Открыть фото')).toBeVisible()
    } else {
      await request.fulfill({ path: image })
      await expect(page.locator('#cover-photo')).toBeVisible()
    }
    await expect(media).not.toHaveAttribute('aria-busy')
    await expect.poll(spinner).toBe('0')
  })
}
