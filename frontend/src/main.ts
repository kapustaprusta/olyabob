import './style.css'

export function byId<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T
}

export const fileLimit = 20 * 1024 * 1024
export const invalidLink = 'Ссылка недействительна. Проверь, что она скопирована целиком.'
export const closed = 'Приём поздравлений завершён.'

export function loadPage(
  page: 'add' | 'album' | 'stories',
  ready: (base: string, data: unknown) => void | Promise<void>,
  { background = false } = {},
) {
  const section = page === 'stories' ? 'album' : page
  const match = location.pathname.match(/^\/(add|album)\/([^/]+)\/?$/)
  const loading = byId('loading')
  const status = byId('load-status')
  const retry = byId<HTMLButtonElement>('retry')
  const controller = new AbortController()

  async function load() {
    loading.hidden = background
    retry.hidden = true
    if (!match || match[1] !== section) {
      location.replace('/')
      return
    }

    const base = '/api/' + section + '/' + match[2]
    status.textContent = 'Загружаем…'
    try {
      const timeout = AbortSignal.timeout(10000)
      const response = await fetch(page === 'stories' ? base + '/stories' : base, {
        signal: AbortSignal.any?.([controller.signal, timeout]) ?? timeout,
      })
      if (controller.signal.aborted) return
      if (response.status === 404) {
        location.replace('/')
        return
      }
      if (response.status === 410) {
        status.textContent = closed
        return
      }
      if (!response.ok) throw new Error('API unavailable')
      const data = await response.json()
      if (controller.signal.aborted) return
      if (page === 'stories' ? !Array.isArray(data) : data?.status !== 'ok') {
        throw new Error('Unexpected API response')
      }
      await ready(base, data)
      loading.hidden = true
    } catch {
      if (controller.signal.aborted) return
      status.textContent = 'Не удалось загрузить страницу.'
      retry.hidden = false
    }
  }

  retry.onclick = load
  void load()
  return () => {
    controller.abort()
    loading.hidden = true
  }
}
