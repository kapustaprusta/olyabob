import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

// This test writes two stories. Run only on a disposable stack with the default demo keys.
test.skip(process.env.WRITE_TEST_STORIES !== '1', 'Requires an isolated album')
test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } })

const photo = fileURLToPath(new URL('../../interactive-mockups/friends-form/example-photo.jpg', import.meta.url))

async function fill(page: Page, title: string) {
  await page.goto('/add/demo')
  await page.getByLabel('От кого').fill('Лизы')
  await page.getByLabel('Кому').fill('Ольчику')
  await page.getByLabel('Название истории').fill(title)
  await page.getByLabel('Текст поздравления').fill('С днём рождения!\nОбнимаю.')
  await page.locator('#photo-file').setInputFiles(photo)
}

async function frameColor(page: Page) {
  return page.locator('.cover-media').evaluate(el => getComputedStyle(el, '::before').backgroundColor)
}

test('две формы открыты вместе, в альбоме остаются подтверждённые цвета, фото и голос', async ({ context, page, baseURL }) => {
  expect(new URL(baseURL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/)
  const album = await context.newPage()
  await album.goto('/album/olya')
  const open = album.getByText('Погнали!')
  await expect(open).toBeVisible()
  const other = await context.newPage()
  const name = 'Голос ' + randomUUID()
  await fill(page, name)
  await page.getByRole('button', { name: 'Голосовое' }).click()
  await page.getByRole('button', { name: 'Начать запись' }).click()
  await expect(page.locator('#voice-time')).toHaveText('0:01')
  await page.getByRole('button', { name: 'Остановить и сохранить запись' }).click()
  await page.getByRole('button', { name: 'Предпросмотр' }).click()
  await expect(page.locator('#audio-badge')).toBeVisible()
  const before = await frameColor(page)

  await fill(other, 'Фото ' + randomUUID())
  await other.getByRole('button', { name: 'Предпросмотр' }).click()
  await expect(other.locator('#preview')).toBeVisible()
  expect(await frameColor(other)).toBe(before)
  await other.getByRole('button', { name: 'Добавить историю' }).click()
  await expect(other.locator('#confirmation')).toBeVisible()

  await page.locator('#add-story').click()
  await expect(page.locator('#submit-status')).toContainText('Проверь обновлённый цвет')
  const after = await frameColor(page)
  expect(after).not.toBe(before)
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation')).toBeVisible()

  await open.click()
  const row = album.getByRole('link').filter({ hasText: name })
  await expect(row.locator('.print')).toHaveCSS('background-color', after)
  await row.click()
  await expect(album.locator('#card-title')).toHaveText(name)
  expect(await frameColor(album)).toBe(after)
  await expect.poll(() => album.locator('#cover-photo').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await album.getByRole('button', { name: 'Воспроизвести голосовушку' }).click()
  await expect.poll(() => album.locator('#cover-voice').evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeGreaterThan(0)
})
