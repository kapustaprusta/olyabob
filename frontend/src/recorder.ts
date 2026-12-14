import { byId, fileLimit } from './main'
import { durationLabel, player } from './player'
import type { Voice } from './card'
import type { DraftVoice } from './draft'

type Recording = Voice & DraftVoice
type Capture = {
  stream?: MediaStream
  recorder?: MediaRecorder
  context?: AudioContext
  started: number
  stopped?: number
  frame: number
  levels: number[]
}

const barCount = 40

function wavePath(levels: Float32Array) {
  const bars = []
  for (let i = 0; i < levels.length; i++) {
    const height = Math.max(.15, Math.min(14, levels[i] * 55))
    bars.push('M' + (i * 4 + 2) + ' ' + (16 - height).toFixed(2) + 'v' + (2 * height).toFixed(2))
  }
  return bars.join('')
}

// Each bar covers a proportional slice of the whole clip, even on a short recording.
function envelope(levels: number[], count: number) {
  const result = new Float32Array(count)
  if (levels.length) {
    for (let i = 0; i < count; i++) {
      const start = i * levels.length / count
      const end = (i + 1) * levels.length / count
      let energy = 0
      for (let j = Math.floor(start); j < end; j++) {
        const weight = Math.min(end, j + 1) - Math.max(start, j)
        energy += (levels[j] || 0) ** 2 * weight
      }
      result[i] = Math.sqrt(energy / (end - start))
    }
  }
  return wavePath(result)
}

function release(session: Capture) {
  cancelAnimationFrame(session.frame)
  session.stream?.getTracks().forEach(track => track.stop())
  if (session.context && session.context.state !== 'closed') void session.context.close().catch(() => {})
}

export function recorder(onChange: () => void) {
  const supported = typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof MediaRecorder === 'function'
  const field = byId('voice-field')
  const button = byId<HTMLButtonElement>('record')
  const rerecord = byId('rerecord')
  const status = byId('record-status')
  const timer = byId('voice-time')
  const path = byId('record-wave').querySelector('path')!
  const replay = player('voice-replay', 'record', 'voice-time', 'record-wave', 'record-status')
  const emptyWave = envelope([], barCount)
  let saved: Recording | undefined
  let capture: Capture | undefined

  field.hidden = !supported
  path.setAttribute('d', emptyWave)
  if (!supported) status.textContent = 'Запись недоступна в этом браузере. Можно добавить ссылку на песню или альбом.'

  function update() {
    const active = capture?.recorder
    const ready = capture ? undefined : saved
    field.dataset.state = active ? 'recording' : capture ? 'waiting' : ready ? 'saved' : 'empty'
    field.hidden = !supported && !ready
    rerecord.hidden = !ready || !supported
    timer.hidden = !ready && !active
    button.setAttribute('aria-disabled', String(!!capture && active?.state !== 'recording'))
    if (ready) {
      path.setAttribute('d', ready.editorWave ?? emptyWave)
      replay.load(ready.url, ready.duration)
    } else {
      const label = active ? 'Остановить и сохранить запись' : capture ? 'Ожидание доступа к микрофону' : 'Начать запись'
      button.setAttribute('aria-label', label)
      if (!active) path.setAttribute('d', emptyWave)
    }
    onChange()
  }

  function setRecording(recording: DraftVoice) {
    if (saved) URL.revokeObjectURL(saved.url)
    saved = { ...recording, kind: 'voice', url: URL.createObjectURL(recording.file) }
  }

  function monitor(session: Capture, stream: MediaStream) {
    const levels = new Float32Array(barCount)
    const samples = new Float32Array(1024)
    let analyser: AnalyserNode | undefined
    try {
      const context = session.context
      if (context) {
        analyser = context.createAnalyser()
        analyser.fftSize = samples.length
        context.createMediaStreamSource(stream).connect(analyser)
      }
    } catch { analyser = undefined }
    let previous = -Infinity
    function draw(now: number) {
      if (capture !== session || session.recorder?.state !== 'recording') return
      if (now - previous >= 40) {
        previous = now
        const elapsed = now - session.started
        timer.textContent = durationLabel(Math.floor(elapsed / 1000))
        if (analyser) {
          analyser.getFloatTimeDomainData(samples)
          let energy = 0
          for (const sample of samples) energy += sample * sample
          const rms = Math.sqrt(energy / samples.length)
          levels.copyWithin(0, 1)
          levels[levels.length - 1] = rms
          path.setAttribute('d', wavePath(levels))
          const slot = Math.floor(elapsed / 50)
          session.levels[slot] = Math.max(session.levels[slot] || 0, rms)
        }
      }
      session.frame = requestAnimationFrame(draw)
    }
    draw(performance.now())
  }

  function abandon() {
    replay.pause()
    if (!capture) return
    const session = capture
    capture = undefined
    if (session.recorder?.state === 'recording') session.recorder.stop()
    release(session)
    update()
  }

  async function start() {
    if (!supported || capture) return
    replay.clear()
    status.textContent = ''
    button.focus({ preventScroll: true })
    const session: Capture = { started: 0, frame: 0, levels: [] }
    capture = session
    update()
    try {
      session.context = new AudioContext()
      void session.context.resume().catch(() => {})
    } catch { /* The microphone can work without a level meter. */ }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (capture !== session) {
        stream.getTracks().forEach(track => track.stop())
        return
      }
      session.stream = stream
      const active = new MediaRecorder(stream)
      const parts: Blob[] = []
      let size = 0
      let failed = false
      let interrupted = false
      for (const track of stream.getAudioTracks()) {
        track.onmute = track.onended = () => {
          if (capture !== session || session.stopped !== undefined) return
          interrupted = true
          session.stopped = performance.now()
          if (active.state === 'recording') active.stop()
        }
      }
      active.onerror = () => { failed = true }
      active.ondataavailable = ({ data }) => {
        if (!data.size) return
        size += data.size
        if (size <= fileLimit) parts.push(data)
        else if (active.state === 'recording') active.stop()
      }
      active.onstop = () => {
        if (capture !== session) return
        const duration = ((session.stopped ?? performance.now()) - session.started) / 1000
        capture = undefined
        release(session)
        // Some browsers stop MediaRecorder before dispatching the track's ended event.
        interrupted ||= session.stopped === undefined
        if (size > fileLimit) {
          status.textContent = 'Запись больше 20 МБ. Запиши сообщение покороче.'
        } else if (interrupted && saved) {
          status.textContent = 'Запись прервалась. Предыдущая запись сохранена.'
        } else if (failed || !parts.length) {
          status.textContent = 'Запись не сохранилась. Попробуй ещё раз.'
        } else {
          const file = new Blob(parts, { type: active.mimeType || parts[0].type })
          setRecording({ file, duration, wave: envelope(session.levels, 16), editorWave: envelope(session.levels, barCount) })
          if (interrupted) status.textContent = 'Запись прервалась. Прослушай, что удалось сохранить.'
        }
        update()
      }
      active.start(1000)
      session.recorder = active
      session.started = performance.now()
      monitor(session, stream)
    } catch (error) {
      if (capture !== session) return
      release(session)
      capture = undefined
      status.textContent = error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'Разреши доступ к микрофону в настройках браузера или добавь ссылку на песню или альбом.'
        : 'Не удалось включить микрофон. Попробуй ещё раз или добавь ссылку на песню или альбом.'
    }
    update()
  }

  rerecord.onclick = start
  button.onclick = () => {
    if (capture) {
      if (capture.recorder?.state === 'recording') {
        capture.stopped = performance.now()
        capture.recorder.stop()
        cancelAnimationFrame(capture.frame)
        update()
      }
    } else if (saved) {
      void replay.toggle()
    } else {
      void start()
    }
  }
  window.addEventListener('pagehide', abandon)
  return {
    abandon,
    clear() {
      replay.clear()
      if (saved) URL.revokeObjectURL(saved.url)
      saved = undefined
      if (supported) status.textContent = ''
      timer.textContent = '0:00'
      update()
    },
    restore(recording: DraftVoice) {
      setRecording(recording)
      update()
    },
    get busy() { return !!capture },
    get active() { return !!capture?.recorder },
    get recording() { return saved },
  }
}
