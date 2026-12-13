export type DraftVoice = { file: Blob, duration: number, wave?: string, editorWave?: string }
export type Draft = {
  sender: string
  recipient: string
  title: string
  message: string
  song: string
  music: boolean
  photo?: File
  voice?: DraftVoice
  previous?: { id: string, content: string, title?: string, artist?: string }
}

type Media = { version: string, bytes: ArrayBuffer, type: string, name?: string }
type StoredVoice = Omit<DraftVoice, 'file'> & { version: string }
const storeName = 'files'

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('olyabob-media', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onerror = request.onblocked = () => reject()
    request.onsuccess = () => resolve(request.result)
  })
}

function finished(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject()
    if (tx.mode === 'readwrite') tx.commit?.()
  })
}

// A stalled browser database must not block opening or submitting the form.
async function bounded<T>(task: Promise<T>) {
  let timer: number | undefined
  const timeout = new Promise<never>((_, reject) => { timer = window.setTimeout(reject, 4000) })
  try {
    return await Promise.race([task, timeout])
  } finally {
    clearTimeout(timer)
  }
}

export function createDraft(key: string, onError: () => void) {
  const localKey = 'olyabob:' + key
  const photoKey = [key, 'photo']
  const voiceKey = [key, 'voice']
  let db: IDBDatabase | undefined
  let disabled = false
  let snapshot: string | null
  let photoID: string | undefined
  let audio: StoredVoice | undefined
  let last: Draft | undefined
  let pending = Promise.resolve()

  function unavailable() {
    disabled = true
    onError()
  }

  async function readFiles(): Promise<{ image?: Media, sound?: Media }> {
    db = await open()
    if (disabled) {
      db.close()
      return {}
    }
    db.onversionchange = () => {
      db?.close()
      unavailable()
    }
    if (!photoID && !audio) return {}
    const tx = db.transaction(storeName)
    const files = tx.objectStore(storeName)
    const image: IDBRequest<Media> = files.get(photoKey)
    const sound: IDBRequest<Media> = files.get(voiceKey)
    await finished(tx)
    return { image: image.result, sound: sound.result }
  }

  async function load(): Promise<(Draft & { partial: boolean }) | undefined> {
    try {
      snapshot = localStorage.getItem(localKey)
      if (snapshot) {
        const { photo, voice, ...fields } = JSON.parse(snapshot)
        photoID = photo
        audio = voice
        last = fields
      }
      const { image, sound } = await bounded(readFiles())
      if (last && image && image.version === photoID) {
        last.photo = new File([image.bytes], image.name!, { type: image.type })
      }
      if (last && audio && sound?.version === audio.version) {
        last.voice = { ...audio, file: new Blob([sound.bytes], { type: sound.type }) }
      }
    } catch {
      db?.close()
      db = undefined
      unavailable()
    }
    if (!last) return
    const partial = !!((photoID && !last.photo) || (audio && !last.voice))
    return { ...last, partial }
  }

  // Safari can reject File and Blob in IndexedDB. Convert only changed attachments.
  async function writeFile(id: string[], file?: Blob, version?: string) {
    const bytes = await file?.arrayBuffer()
    if (!db || disabled || localStorage.getItem(localKey) !== snapshot) return
    if (version !== (id === photoKey ? photoID : audio?.version)) return
    const tx = db.transaction(storeName, 'readwrite')
    const files = tx.objectStore(storeName)
    if (file) files.put({ version, bytes, type: file.type, name: file instanceof File ? file.name : undefined }, id)
    else files.delete(id)
    await finished(tx)
  }

  // Write small fields synchronously so even an immediate reload keeps the last keystroke.
  function save(draft: Draft) {
    if (disabled) return pending
    try {
      if (localStorage.getItem(localKey) !== snapshot) throw new Error('Draft changed in another tab')
      const { photo, voice, ...fields } = draft
      const newPhoto = photo !== last?.photo
      const newVoice = voice?.file !== last?.voice?.file
      if (newPhoto) photoID = photo && crypto.randomUUID()
      if (newVoice) {
        audio = voice && { version: crypto.randomUUID(), duration: voice.duration, wave: voice.wave, editorWave: voice.editorWave }
      }
      const next = JSON.stringify({ ...fields, photo: photoID, voice: audio })
      localStorage.setItem(localKey, next)
      snapshot = next
      last = draft
      if (newPhoto || newVoice) {
        const writes = [pending]
        if (newPhoto) writes.push(writeFile(photoKey, photo, photoID))
        if (newVoice) writes.push(writeFile(voiceKey, voice?.file, audio?.version))
        pending = bounded(Promise.all(writes)).then(() => {}, unavailable)
      }
    } catch {
      unavailable()
    }
    return pending
  }

  async function clear() {
    try {
      await pending
      // An older request may have finished while another tab edited its own copy.
      if (localStorage.getItem(localKey) !== snapshot) return
      localStorage.removeItem(localKey)
      if (!db) return
      const tx = db.transaction(storeName, 'readwrite')
      const files = tx.objectStore(storeName)
      files.delete(photoKey)
      files.delete(voiceKey)
      await bounded(finished(tx))
    } catch {
      unavailable()
    }
  }

  return { load, save, clear }
}
