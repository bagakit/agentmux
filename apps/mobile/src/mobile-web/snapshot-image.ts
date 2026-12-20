const maxFileBytes = 12 * 1024 * 1024
const maxPixels = 16_000_000
const maxEdge = 1920
const maxJpegBytes = 512 * 1024

export class SnapshotIssue extends Error {}

function checkPixels(width: number, height: number) {
  if (!width || !height || width * height > maxPixels) throw new SnapshotIssue('请选择不超过 1600 万像素的截图。')
}

// Bound the decoder's input before allocating pixels. Skip JPEG metadata, including EXIF thumbnails.
async function checkHeader(file: File) {
  if (file.size > maxFileBytes) throw new SnapshotIssue('请选择不超过 12 MB 的截图。')
  if (file.type === 'image/png' && file.size >= 33) {
    const header = new DataView(await file.slice(0, 24).arrayBuffer())
    if (header.getUint32(0) === 0x89504e47 && header.getUint32(4) === 0x0d0a1a0a &&
        header.getUint32(8) === 13 && header.getUint32(12) === 0x49484452) {
      return checkPixels(header.getUint32(16), header.getUint32(20))
    }
  }
  if (file.type === 'image/jpeg' && file.size >= 10) {
    const header = new DataView(await file.slice(0, 1024 * 1024).arrayBuffer())
    if (header.getUint16(0) === 0xffd8) {
      for (let i = 2; i + 4 <= header.byteLength && header.getUint8(i) === 0xff;) {
        const marker = header.getUint8(i + 1)
        if (marker === 0xff) { i++; continue }
        const size = header.getUint16(i + 2)
        if (size < 2 || i + size + 2 > header.byteLength || marker === 0xda || marker === 0xd9) break
        if (marker >= 0xc0 && marker <= 0xc2 && size >= 8) return checkPixels(header.getUint16(i + 7), header.getUint16(i + 5))
        i += size + 2
      }
    }
  }
  throw new SnapshotIssue('请选择有效的 PNG 或 JPEG 截图。')
}

function scaledCopy(image: ImageBitmap | HTMLCanvasElement, edge: number) {
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, edge / Math.max(image.width, image.height))
  canvas.width = Math.max(1, Math.round(image.width * scale))
  canvas.height = Math.max(1, Math.round(image.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new SnapshotIssue('无法创建预览，请关闭其他页面后再试。')
  context.fillStyle = 'white'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

export async function openSnapshot(file: File) {
  await checkHeader(file)
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' })
  try {
    checkPixels(image.width, image.height)
    return scaledCopy(image, maxEdge)
  } finally { image.close() }
}

function jpeg(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => {
    if (!blob?.size || blob.type !== 'image/jpeg') reject(new SnapshotIssue('无法生成 JPEG 预览，请重新选择截图。'))
    else resolve(blob)
  }, 'image/jpeg', quality))
}

// Only the bytes of this re-encoded preview can leave the editor.
export async function encodeSnapshot(canvas: HTMLCanvasElement) {
  let blob = await jpeg(canvas, 0.88)
  if (blob.size > maxJpegBytes) blob = await jpeg(canvas, 0.63)
  if (blob.size > maxJpegBytes) {
    const small = scaledCopy(canvas, 960)
    try { blob = await jpeg(small, 0.56) }
    finally { small.width = 0 }
  }
  if (blob.size > maxJpegBytes) throw new SnapshotIssue('截图压缩后仍超过 512 KB，请裁剪后重新选择。')
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = reader.onabort = () => reject(new SnapshotIssue('无法读取预览，请重新选择截图。'))
    reader.readAsDataURL(blob)
  })
}
