import { byId } from './main'

export function durationLabel(seconds: number) {
  const whole = seconds > 0 ? Math.max(1, Math.round(seconds)) : 0
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0')
}

export function player(audioId: string, buttonId: string, timeId: string, waveId: string, statusId: string) {
  const audio = byId<HTMLAudioElement>(audioId)
  const button = byId(buttonId)
  const time = byId(timeId)
  const stops = byId(waveId).querySelectorAll('stop')
  const status = byId(statusId)
  const isEditor = audioId === 'voice-replay'
  const playLabel = isEditor ? 'Прослушать запись' : 'Воспроизвести голосовушку'
  const pauseLabel = isEditor ? 'Приостановить запись' : 'Приостановить голосовушку'
  const errorLabel = 'Не удалось воспроизвести запись. Попробуй ещё раз.'
  let recordedSeconds = 0
  let frame = 0

  function sync() {
    cancelAnimationFrame(frame)
    if (!audio.hasAttribute('src')) return
    const playing = !audio.paused && !audio.error && !audio.ended
    button.classList.toggle('is-playing', playing)
    button.setAttribute('aria-label', playing ? pauseLabel : playLabel)
    if (audio.error) status.textContent = errorLabel

    // A browser recording can have an infinite duration until the end of playback.
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : recordedSeconds
    const fraction = duration ? Math.min(1, audio.currentTime / duration) : 0
    for (const stop of stops) stop.setAttribute('offset', audio.ended ? '1' : fraction.toFixed(5))
    const elapsed = !isEditor && (playing || audio.currentTime > 0) && !audio.ended
    const label = durationLabel(elapsed ? Math.floor(audio.currentTime) : duration)
    if (time.textContent !== label) time.textContent = label
    if (playing) frame = requestAnimationFrame(sync)
  }

  for (const event of ['playing', 'pause', 'durationchange', 'ended', 'error', 'seeked']) {
    audio.addEventListener(event, sync)
  }
  window.addEventListener('pagehide', () => audio.pause())

  return {
    load(url: string, duration: number) {
      recordedSeconds = duration
      audio.src = url
      sync()
    },
    clear() {
      cancelAnimationFrame(frame)
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      button.classList.remove('is-playing')
    },
    pause() {
      audio.pause()
    },
    async toggle() {
      if (!audio.paused && !audio.ended && !audio.error) {
        audio.pause()
        return
      }
      status.textContent = ''
      if (audio.error) audio.load()
      else if (audio.ended) audio.currentTime = 0
      try {
        await audio.play()
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) status.textContent = errorLabel
      }
    },
  }
}
