import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'

const picture = fileURLToPath(new URL('../../interactive-mockups/album/assets/cake.jpg', import.meta.url))
const photos = [1, 2].map(n => ({ url: '/full/' + n, thumbnailUrl: '/thumb/' + n }))
const story = {
  id: '1', palette: 0, sender: 'Лизы', recipient: 'Оле', title: 'История', message: 'Ура!',
  photo: photos[0], photos, audio: null,
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: [story] }))
  await page.route('**/thumb/*', route => route.fulfill({ path: picture }))
  await page.route('**/full/*', route => route.fulfill({ path: picture }))
})

test('при возврате в список повторно загружаются только недоступные обложки', async ({ page }) => {
  const rows = ['late', 'ready', 'absent'].map(id => {
    const photo = { url: '/full/' + id, thumbnailUrl: '/thumb/' + id }
    return { ...story, id, photo, photos: [photo] }
  })
  await page.route('**/api/album/olya/stories', route => route.fulfill({ json: rows }))
  const requests = new Map<string, number>()
  await page.route('**/thumb/*', route => {
    const id = route.request().url().split('/').pop()!
    const count = (requests.get(id) ?? 0) + 1
    requests.set(id, count)
    if (id === 'absent' || (id === 'late' && count === 1)) return route.fulfill({ status: 404 })
    return route.fulfill({ path: picture })
  })

  await page.goto('/album/olya#stories')
  const covers = page.locator('#story-list .story-photo')
  await expect(page.locator('#story-list img[hidden]')).toHaveCount(2)
  await expect(covers.nth(1)).toHaveJSProperty('complete', true)
  const ready = await covers.nth(1).elementHandle()
  await page.locator('#story-list a').first().click()
  await expect(page.locator('#cover-photo')).toBeVisible()
  await page.getByText('К историям').click()
  await expect(covers.first()).toBeVisible()
  await expect.poll(() => covers.first().evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0)
  await expect.poll(() => requests.get('absent')).toBe(2)
  await expect(covers.last()).toBeHidden()
  expect(await covers.nth(1).evaluate((el, prev) => el === prev, ready)).toBe(true)
  expect(requests.get('ready')).toBe(1)
  expect(requests.get('absent')).toBe(2)
})

test('по прямой ссылке Назад и Вперёд закрывают и открывают выбранное фото', async ({ page }) => {
  await page.goto('/')
  await page.goto('/album/olya#story/1')
  const viewer = page.getByRole('dialog')
  await page.locator('#photo-open').click()
  await viewer.locator('#photo-next').click()
  await expect(viewer.locator('img')).toHaveAttribute('src', '/full/2')
  await page.goBack()
  await expect(viewer).toBeHidden()
  await expect(page).toHaveURL('/album/olya#story/1')
  await expect(page.locator('#photo-open')).toBeFocused()
  await expect(page.locator('#photo-position')).toHaveText('2/2')
  await page.goForward()
  await expect(viewer.locator('img')).toHaveAttribute('src', '/full/2')
  await page.goBack()
  await expect(viewer).toBeHidden()
  await page.goBack()
  await expect(page).toHaveURL('/')
})

test('повторное закрытие по кнопке Назад, Esc и клику на фон не добавляет лишних шагов до списка', async ({ page }) => {
  await page.goto('/album/olya#stories')
  await page.locator('#story-list a').click()
  const viewer = page.getByRole('dialog')
  for (const close of [
    () => page.goBack(),
    () => page.keyboard.press('Escape'),
    () => viewer.click({ position: { x: 8, y: 8 } }),
  ]) {
    await page.locator('#photo-open').click()
    await expect(viewer).toBeVisible()
    await close()
    await expect(viewer).toBeHidden()
    await expect(page.locator('#photo-open')).toBeFocused()
  }
  await page.goBack()
  await expect(page.locator('#stories')).toBeVisible()
})

test('после обновления увеличенного фото Назад из карточки возвращает в список', async ({ page }) => {
  await page.goto('/album/olya#stories')
  await page.locator('#story-list a').click()
  await page.locator('#photo-open').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.reload()
  await expect(page.locator('#photo-open')).toBeVisible()
  await expect(page.getByRole('dialog')).toBeHidden()
  await page.goBack()
  await expect(page.locator('#stories')).toBeVisible()
})
