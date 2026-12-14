// Canvas only paints the current frame. Keep animated images intact.
async function stillPhoto(file: File) {
  if (file.type === 'image/jpeg') return true
  const header = new Uint8Array(await file.slice(0, 65536).arrayBuffer())
  if (file.type === 'image/webp') {
    // The animation flag lives in the extended WebP header.
    return String.fromCharCode(...header.subarray(12, 16)) !== 'VP8X' || !(header[20] & 2)
  }
  // An animated PNG must have an acTL chunk before its first IDAT.
  const data = new DataView(header.buffer)
  for (let offset = 8; offset + 8 <= data.byteLength; offset += 12 + data.getUint32(offset)) {
    const chunk = String.fromCharCode(...header.subarray(offset + 4, offset + 8))
    if (chunk === 'acTL') return false
    if (chunk === 'IDAT') return true
  }
  return false
}

async function compress(file: File) {
  if (!await stillPhoto(file)) return
  const image = await createImageBitmap(file)
  try {
    const scale = Math.min(1, 2048 / Math.max(image.width, image.height))
    if (scale === 1 && file.type === 'image/png') return
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(image.width * scale)),
      Math.max(1, Math.round(image.height * scale)),
    )
    const context = canvas.getContext('2d')
    if (!context) return
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const result = await canvas.convertToBlob({ type: file.type, quality: 0.92 })
    if (result.type === file.type && result.size > 0 && result.size < file.size * 0.9) return result
  } finally {
    image.close()
  }
}

self.onmessage = async ({ data }: MessageEvent<File>) => {
  const result = await compress(data).catch(() => undefined)
  self.postMessage(result)
}
