export type DraftVoice = { file: Blob, duration: number, wave?: string, editorWave?: string }
export type DraftPhoto = { file: File, needsCompression: boolean }
export type Draft = {
  sender: string
  recipient: string
  title: string
  message: string
  song: string
  music: boolean
  photos: DraftPhoto[]
  voice?: DraftVoice
  previous?: { id: string, content: string, title?: string, artist?: string, resolvedUrl?: string }
}

type Media = { version: string, bytes: ArrayBuffer, type: string, name?: string, needsCompression?: boolean }
type StoredPhoto = { version: string, legacy?: boolean }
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
  const photoKey = (photo: StoredPhoto) => photo.legacy ? [key, 'photo'] : [key, 'photo', photo.version]
  const refs = new WeakMap<DraftPhoto, StoredPhoto>()
  const voiceKey = [key, 'voice']
  let db: IDBDatabase | undefined
  let disabled = false
  let snapshot: string | null
  let photos: StoredPhoto[] = []
  let audio: StoredVoice | undefined
  let last: Draft | undefined
  let pending = Promise.resolve()

  function unavailable() {
    disabled = true
    onError()
  }

  async function readFiles(): Promise<{ images: Media[], sound?: Media }> {
    db = await open()
    if (disabled) {
      db.close()
      return { images: [] }
    }
    db.onversionchange = () => {
      db?.close()
      unavailable()
    }
    if (!photos.length && !audio) return { images: [] }
    const tx = db.transaction(storeName)
    const files = tx.objectStore(storeName)
    const images: IDBRequest<Media>[] = photos.map(photo => files.get(photoKey(photo)))
    const sound: IDBRequest<Media> = files.get(voiceKey)
    await finished(tx)
    return { images: images.map(request => request.result), sound: sound.result }
  }

  async function load(): Promise<(Draft & { partial: boolean, photoCount: number }) | undefined> {
    try {
      snapshot = localStorage.getItem(localKey)
      if (snapshot) {
        const { photo, photos: stored, voice, ...fields } = JSON.parse(snapshot)
        photos = stored ?? (photo ? [{ version: photo, legacy: true }] : [])
        audio = voice
        last = { ...fields, photos: [] }
      }
      const { images, sound } = await bounded(readFiles())
      for (const [index, image] of images.entries()) {
        if (!last || !image || image.version !== photos[index].version) continue
        const file = new File([image.bytes], image.name!, { type: image.type })
        const photo = { file, needsCompression: !!image.needsCompression }
        refs.set(photo, photos[index])
        last.photos.push(photo)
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
    const partial = photos.length !== last.photos.length || !!(audio && !last.voice)
    return { ...last, partial, photoCount: photos.length }
  }

  // Safari can reject File and Blob in IndexedDB. Convert one attachment at a time.
  async function writeFile(id: string[], file?: Blob, version?: string, needsCompression?: boolean) {
    if (disabled) return
    const bytes = await file?.arrayBuffer()
    if (!db || disabled || localStorage.getItem(localKey) !== snapshot) return
    if (id === voiceKey && version !== audio?.version) return
    if (id !== voiceKey && version && !photos.some(photo => photo.version === version)) return
    const tx = db.transaction(storeName, 'readwrite')
    const files = tx.objectStore(storeName)
    if (file) files.put({ version, bytes, type: file.type, name: file instanceof File ? file.name : undefined, needsCompression }, id)
    else files.delete(id)
    await finished(tx)
  }

  function warnBeforeUnload(event: BeforeUnloadEvent) {
    event.preventDefault()
    event.returnValue = true
  }

  function enqueue(id: string[], file?: Blob, version?: string, needsCompression?: boolean) {
    if (file) window.addEventListener('beforeunload', warnBeforeUnload)
    const saving = pending.then(() => bounded(writeFile(id, file, version, needsCompression))).catch(unavailable)
    pending = saving
    void saving.then(() => {
      if (pending === saving) window.removeEventListener('beforeunload', warnBeforeUnload)
    })
  }

  // Replace bytes and the compression flag together, without rewriting a partially restored draft.
  function finishPhoto(photo: DraftPhoto, file: File) {
    photo.file = file
    photo.needsCompression = false
    const ref = refs.get(photo)
    if (ref) enqueue(photoKey(ref), file, ref.version)
  }

  // Write small fields synchronously so even an immediate reload keeps the last keystroke.
  function save(draft: Draft) {
    if (disabled) return pending
    try {
      if (localStorage.getItem(localKey) !== snapshot) throw new Error('Draft changed in another tab')
      const { photos: images, voice, ...fields } = draft
      // Stable file keys let us remove a photo without rewriting all subsequent ones.
      const before = photos
      photos = images.map(image => {
        const ref = refs.get(image) ?? { version: crypto.randomUUID() }
        refs.set(image, ref)
        return ref
      })
      const newVoice = voice?.file !== last?.voice?.file
      if (newVoice) {
        audio = voice && { version: crypto.randomUUID(), duration: voice.duration, wave: voice.wave, editorWave: voice.editorWave }
      }
      const next = JSON.stringify({ ...fields, photos, voice: audio })
      localStorage.setItem(localKey, next)
      snapshot = next
      last = draft
      for (const photo of before) {
        if (!photos.includes(photo)) enqueue(photoKey(photo))
      }
      for (const [i, photo] of photos.entries()) {
        if (!before.includes(photo)) enqueue(photoKey(photo), images[i].file, photo.version, images[i].needsCompression)
      }
      if (newVoice) enqueue(voiceKey, voice?.file, audio?.version)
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
      for (const photo of photos) files.delete(photoKey(photo))
      files.delete(voiceKey)
      await bounded(finished(tx))
    } catch {
      unavailable()
    } finally {
      snapshot = null
      photos = []
      audio = undefined
      last = undefined
    }
  }

  return { load, save, clear, finishPhoto, flush: () => pending }
}
