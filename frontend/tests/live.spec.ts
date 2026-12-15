import { expect, test, type Page, type Response } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// This test writes two stories. Run only on a disposable stack with the default demo keys.
test.skip(process.env.WRITE_TEST_STORIES !== '1', 'Requires an isolated album')
test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } })

const photo = fileURLToPath(new URL('../../interactive-mockups/friends-form/example-photo.jpg', import.meta.url))
const cake = fileURLToPath(new URL('../../interactive-mockups/album/assets/cake.jpg', import.meta.url))

async function fill(page: Page, title: string, photos = [photo]) {
  await page.goto('/add/demo')
  await page.getByLabel('От кого').fill('Лизы')
  await page.getByLabel('Кому').fill('Ольчику')
  await page.getByLabel('Название истории').fill(title)
  await page.getByLabel('Текст поздравления').fill('С днём рождения!\nОбнимаю.')
  await page.locator('#photo-file').setInputFiles(photos)
}

async function frameColor(page: Page) {
  return page.locator('.cover-media').evaluate(el => getComputedStyle(el, '::before').backgroundColor)
}

test('две формы открыты вместе, в альбоме остаются подтверждённые цвета, карусель и голос', async ({ browser, context, page, baseURL }) => {
  expect(new URL(baseURL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/)
  const album = await context.newPage()
  await album.goto('/album/olya')
  const open = album.getByText('Погнали!')
  await expect(open).toBeVisible()
  const other = await browser.newPage({ baseURL })
  const name = 'Голос ' + randomUUID()
  await fill(page, name, [photo, cake])
  await page.getByRole('button', { name: 'Голосовое' }).click()
  await page.getByRole('button', { name: 'Начать запись' }).click()
  await expect(page.locator('#voice-time')).toHaveText('0:01')
  await page.getByRole('button', { name: 'Остановить и сохранить запись' }).click()
  await page.getByRole('button', { name: 'Предпросмотр' }).click()
  await expect(page.locator('#audio-badge')).toBeVisible()
  await expect(page.locator('#photo-position')).toHaveText('1/2')
  const before = await frameColor(page)

  await fill(other, 'Фото ' + randomUUID())
  await other.getByRole('button', { name: 'Предпросмотр' }).click()
  await expect(other.locator('#preview')).toBeVisible()
  expect(await frameColor(other)).toBe(before)
  await other.getByRole('button', { name: 'Добавить историю' }).click()
  await expect(other.locator('#confirmation')).toBeVisible()
  await other.close()

  await page.locator('#add-story').click()
  await expect(page.locator('#submit-status')).toContainText('Проверь обновлённый цвет')
  const after = await frameColor(page)
  expect(after).not.toBe(before)
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation #card-title')).toHaveText(name)
  await expect(page.locator('#confirmation #audio-badge')).toBeVisible()
  await expect(page.locator('#confirmation #photo-position')).toHaveText('1/2')
  expect(await frameColor(page)).toBe(after)

  // A full-size response may arrive as soon as the list opens.
  const originals = new Map<string, Response>()
  album.on('response', response => {
    const url = new URL(response.url())
    if (!url.search && /\/photo(-\d+)?$/.test(url.pathname)) originals.set(url.pathname, response)
  })
  await open.click()
  const row = album.getByRole('link').filter({ hasText: name })
  await expect(row.locator('.print')).toHaveCSS('background-color', after)
  await row.click()
  await expect(album.locator('#card-title')).toHaveText(name)
  await expect(album.locator('#cover-wave path')).toHaveAttribute('d', (await page.locator('#cover-wave path').getAttribute('d'))!)
  expect(await frameColor(album)).toBe(after)
  const image = album.locator('#cover-photo')
  async function checkPhoto(path: string) {
    await expect(image).toBeVisible()
    await expect(image).toHaveAttribute('src', /\?size=thumb$/)
    expect(await image.evaluate((img: HTMLImageElement) => Math.max(img.naturalWidth, img.naturalHeight))).toBeLessThanOrEqual(480)
    const displayed = new URL((await image.getAttribute('src'))!, baseURL)
    await image.click()
    await expect(album.locator('#viewer-frame img')).toHaveAttribute('src', displayed.pathname)
    const response = originals.get(displayed.pathname)
    expect(response).toBeDefined()
    expect((await response!.body()).equals(readFileSync(path))).toBe(true)
    await album.keyboard.press('Escape')
    await expect(album.locator('#photo-viewer')).toBeHidden()
  }
  await checkPhoto(photo)
  await album.getByRole('button', { name: 'Воспроизвести голосовушку' }).click()
  await album.getByRole('button', { name: 'Следующее фото' }).click()
  await expect(album.locator('#photo-position')).toHaveText('2/2')
  await checkPhoto(cake)
  await expect.poll(() => album.locator('#cover-voice').evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeGreaterThan(0)
})
