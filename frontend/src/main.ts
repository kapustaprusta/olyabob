import './style.css'

export function byId<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T
}

export const fileLimit = 20 * 1024 * 1024
export const invalidLink = 'Ссылка недействительна. Проверь, что она скопирована целиком.'
export const closed = 'Приём поздравлений завершён.'

// A friend checks the invitation. Only the album link can request the actual stories.
export function loadPage(page: 'add' | 'album', ready: (base: string, data: unknown) => void | Promise<void>) {
  const match = location.pathname.match(/^\/(add|album)\/([^/]+)\/?$/)
  const status = byId('load-status')
  const retry = byId<HTMLButtonElement>('retry')

  async function load() {
    retry.hidden = true
    if (!match || match[1] !== page) {
      status.textContent = invalidLink
      return
    }

    const base = '/api/' + page + '/' + match[2]
    status.textContent = 'Загружаем…'
    try {
      const response = await fetch(page === 'add' ? base : base + '/stories', {
        signal: AbortSignal.timeout(10000),
      })
      if (response.status === 404 || response.status === 410) {
        status.textContent = response.status === 410 ? closed : invalidLink
        return
      }
      if (!response.ok) throw new Error('API unavailable')
      const data = await response.json()
      if (page === 'add' ? data?.status !== 'ok' : !Array.isArray(data)) {
        throw new Error('Unexpected API response')
      }
      await ready(base, data)
      byId('loading').hidden = true
    } catch {
      status.textContent = 'Не удалось загрузить страницу.'
      retry.hidden = false
    }
  }

  retry.onclick = load
  void load()
}
