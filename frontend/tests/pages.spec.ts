import { expect, test } from '@playwright/test'

for (const [path, title] of [
  ['/add/demo', 'Твоя история'],
  ['/album/demo', 'Ольчик, с днём рождения!'],
]) {
  test(path, async ({ page }) => {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title)
    await expect(page.getByRole('status')).toHaveText('Сервер подключён')
  })
}

test('повторная проверка после сбоя API', async ({ page }) => {
  await page.route('**/api/health', route => route.fulfill({ status: 503 }), { times: 1 })
  await page.goto('/add/')
  await expect(page.getByRole('status')).toHaveText('Сервер недоступен')
  await page.getByRole('button', { name: 'Повторить' }).click()
  await expect(page.getByRole('status')).toHaveText('Сервер подключён')
})
