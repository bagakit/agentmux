import { lazy, Suspense } from 'react'
import type { UserContextResultMap } from '@agentmux/core'
import { MemoryRandomAccessSource } from '@agentmux/editor-extensions/bytes'

type Resource = UserContextResultMap['context.resource']
type DocumentKind = 'text' | 'pdf'
const TEXT_LIMIT = 512 * 1024
const plain = new Set(('txt md markdown csv tsv log json jsonl ndjson xml yaml yml ini conf toml sql sh py js ts tsx jsx go java kt c h cc cpp rs rb php css proto thrift html htm xhtml svg').split(' '))

// A name only offers an explicit read. The response must still match the
// original resource and meet the reader's format checks.
export function filePreviewKind(name: string) {
  const ext = /\.([a-z0-9]{1,12})$/i.exec(name)?.[1]?.toLowerCase()
  if (!ext) return
  if (plain.has(ext)) return 'text'
  if (ext === 'pdf') return 'pdf'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) return 'image'
  if (['mp3', 'ogg', 'wav'].includes(ext)) return 'audio'
  if (['mp4', 'm4v', 'mov'].includes(ext)) return 'video'
}

export function originalBytes(file: Resource, limit?: number) {
  // Decode whole base64 quanta only, including one extra byte to detect truncation.
  const decoded = atob(limit ? file.base64.slice(0, Math.ceil((limit + 1) / 3) * 4) : file.base64)
  const bytes = new Uint8Array(decoded.length)
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i)
  return bytes
}

const Pdf = lazy(() => import('@agentmux/editor-extensions/pdf')
  .then(({ PdfReader }) => ({ default: PdfReader }))
  .catch(() => ({ default: () => <p role="alert">Could not load the PDF reader. You can still save the file.</p> })))

/** No URL, Markdown interpretation, embedded HTML or guessed system viewer. */
export function readDocument(file: Resource, kind: DocumentKind, name: string) {
  const unsupported = 'This file does not match its format. Save the original to inspect it.'
  if (file.mimeType !== 'application/octet-stream') throw Error(unsupported)
  if (kind === 'pdf') {
    const data = originalBytes(file)
    if (!data.length || !new TextDecoder().decode(data.subarray(0, 8)).startsWith('%PDF-')) throw Error(unsupported)
    const source = new MemoryRandomAccessSource(data)
    return {
      format: 'PDF · Read only',
      content: <Suspense fallback={<p role="status">Loading PDF reader…</p>}><Pdf source={source} name={name} passive /></Suspense>
    }
  }
  const bytes = originalBytes(file, TEXT_LIMIT)
  const truncated = bytes.length > TEXT_LIMIT
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, TEXT_LIMIT), { stream: truncated })
  } catch { throw Error('This file is not UTF-8 text. You can still save the original.') }
  if (/[\x00-\x08\x0b\x0e-\x1f]/u.test(text)) throw Error(unsupported)
  return {
    format: 'Plain text · UTF-8' + (truncated ? ' · First 512 KiB' : ''),
    content: <pre dir="auto" tabIndex={0} aria-label="File contents">{text}</pre>
  }
}
