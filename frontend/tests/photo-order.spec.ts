import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'

const photos = ['beagle', 'bottle', 'fernsehturm', 'liberty', 'ramen']
const fields = { sender: 'Лизы', recipient: 'Ольчику', title: 'Вместе', message: 'Обнимаю!' }

test.use({ hasTouch: true })

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({ status: 404 }))
  await page.route('**/api/add/demo', route => route.fulfill({ json: { status: 'ok' } }))
  await page.route('**/api/add/demo/preview', route => route.fulfill({ json: { palette: 0 } }))
  await page.goto('/add/demo')
  for (const [id, value] of Object.entries(fields)) await page.locator('#' + id).fill(value)
  await page.locator('#photo-file').setInputFiles(photos.map(name =>
    fileURLToPath(new URL(`../album/collage/${name}.webp`, import.meta.url))))
  await expect(page.locator('#preview-button')).toBeEnabled()
})

test('порядок после перетаскивания сохраняется в черновике, предпросмотре и при отправке', async ({ page }) => {
  const items = page.locator('#photo-list li')
  const images = items.locator('img')
  const last = await images.last().getAttribute('src')
  await items.nth(1).dragTo(items.nth(3))
  await items.last().dragTo(items.first())
  await expect(images.first()).toHaveAttribute('src', last!)

  await page.reload()
  await expect(images).toHaveCount(5)
  const cover = await images.first().getAttribute('src')
  await page.locator('#preview-button').click()
  await expect(page.locator('#cover-photo')).toHaveAttribute('src', cover!)

  let uploaded: File[] = []
  await page.route('**/api/add/demo/stories', async route => {
    const request = route.request()
    const body = await new Response(new Uint8Array(request.postDataBuffer()!), {
      headers: { 'Content-Type': request.headers()['content-type'] },
    }).formData()
    uploaded = body.getAll('photo') as File[]
    await route.fulfill({ json: { id: body.get('id') } })
  })
  await page.locator('#add-story').click()
  await expect(page.locator('#confirmation #cover-photo')).toHaveAttribute('src', cover!)
  expect(uploaded.map(file => file.name)).toEqual([
    'ramen.webp', 'beagle.webp', 'fernsehturm.webp', 'liberty.webp', 'bottle.webp',
  ])
})

test('касание сохраняет порядок, стрелки перемещают фото, после удаления обложкой становится следующее', async ({ page }) => {
  const images = page.locator('#photo-list img')
  const order = () => images.evaluateAll(nodes => nodes.map(node => node.getAttribute('src')!))
  const original = await order()
  await images.nth(1).tap()
  expect(await order()).toEqual(original)
  await images.nth(1).press('ArrowLeft')
  await expect(images.first()).toHaveAttribute('src', original[1])
  await page.keyboard.press('ArrowRight')
  expect(await order()).toEqual(original)
  await page.getByRole('button', { name: 'Удалить фото 1' }).click()
  await page.locator('#preview-button').click()
  await expect(page.locator('#cover-photo')).toHaveAttribute('src', original[1])
})

test('Escape и отпускание за пределами списка отменяют перенос фото', async ({ page }) => {
  const items = page.locator('#photo-list li')
  const cover = items.first().locator('img')
  const original = await cover.getAttribute('src')
  await items.last().hover()
  await page.mouse.down()
  await items.first().hover()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(cover).toHaveAttribute('src', original!)
  await items.last().dragTo(page.locator('#title'))
  await expect(cover).toHaveAttribute('src', original!)
})
