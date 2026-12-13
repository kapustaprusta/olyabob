import './style.css'

const status = document.querySelector<HTMLElement>('[role="status"]')!
const retry = document.querySelector<HTMLButtonElement>('footer button')!

async function checkConnection() {
  retry.hidden = true
  status.textContent = 'Проверяем подключение…'
  try {
    const response = await fetch('/api/health', { signal: AbortSignal.timeout(5000) })
    if (!response.ok || (await response.json()).status !== 'ok') {
      throw new Error('API unavailable')
    }
    status.textContent = 'Сервер подключён'
  } catch {
    status.textContent = 'Сервер недоступен'
    retry.hidden = false
  }
}

retry.addEventListener('click', checkConnection)
void checkConnection()
