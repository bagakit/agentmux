import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError } from './errors.js'
import { mintObjectId } from './object-id.js'
import { pngImageDimensions } from './png-image.js'
import { writeNewCliFile } from './cli-atomic-file.js'

import { parseBrowserScreenshot, type BrowserScreenshot } from './browser-screenshot.js'

type CaptureTarget = { browserId: string; operationId: string }
type CaptureReport = { runOperation: { browserId: string; id: string }; outcome: { kind: string }; result?: unknown }
type ReadResult = (params: CaptureTarget & { code: string | BrowserScreenshot }) => Promise<CaptureReport>

function captureOf(report: unknown, kind = 'screenshot', readOperationId?: string): Record<string, unknown> {
  const r = report as { outcome?: { kind?: string }; result?: unknown }
  if (r?.outcome?.kind !== 'completed') {
    if (readOperationId) {
      throw new AgentMuxError(`Retained ${kind} result read ${readOperationId} has no confirmed result. The original capture was not repeated.`,
        'BROWSER_CAPTURE_RESULT_READ_FAILED', JSON.stringify({ readOperationId, outcome: r?.outcome }))
    }
    throw new AgentMuxError(`The original ${kind} program has no confirmed result. Inspect its operation; capture was not repeated.`, 'BROWSER_CAPTURE_UNAVAILABLE')
  }
  if (!r.result || typeof r.result !== 'object') {
    throw new AgentMuxError(`The completed program returned no usable ${kind} result. Inspect its operation; capture was not repeated.`, 'BROWSER_CAPTURE_UNAVAILABLE')
  }
  return r.result as Record<string, unknown>
}

function requireReceipt({ runOperation }: CaptureReport, target: CaptureTarget): void {
  if (runOperation.browserId !== target.browserId || runOperation.id !== target.operationId) {
    throw new AgentMuxError(`Cannot confirm the Browser receipt for ${target.browserId} operation ${target.operationId}. Inspect the operation; capture was not repeated.`, 'CONTROL_PROTOCOL_ERROR')
  }
}

/** A screenshot names its page inside the payload. HAR only has the browser.run receipt. */
export async function resolveBrowserCaptureReport(report: CaptureReport, target: CaptureTarget,
  read: ReadResult, kind: 'screenshot' | 'HAR' = 'screenshot') {
  requireReceipt(report, target)
  const resolved = await readRetainedResult(report, target, read, kind)
  if (kind === 'screenshot' && (resolved.result as { browserId?: unknown })?.browserId !== target.browserId) {
    throw new AgentMuxError('Cannot confirm the screenshot belongs to the requested Browser. Inspect the original operation; capture was not repeated.', 'CONTROL_PROTOCOL_ERROR')
  }
  return resolved
}

/** Each read has its own receipt, but every chunk must reference the original operation. */
async function readRetainedResult(report: CaptureReport, target: CaptureTarget, read: ReadResult, kind: string) {
  const original = captureOf(report, kind)
  if (original.kind !== 'browser-result-artifact') return report
  const { captureProof, ...reference } = original
  const total = reference.byteLength
  if (reference.browserId !== target.browserId || reference.operationId !== target.operationId ||
      reference.format !== 'json' || typeof total !== 'number' || !Number.isSafeInteger(total) ||
      total < 1 || total > 8 * 1024 * 1024 || reference.maxReadBytes !== 65536) {
    throw new AgentMuxError(`The retained ${kind} result does not match the original Browser operation or exceeds its result contract.`, 'CONTROL_PROTOCOL_ERROR')
  }
  const chunks: Buffer[] = []
  for (let offset = 0; offset < total;) {
    const request = { browserId: target.browserId, operationId: mintObjectId(),
      code: kind === 'screenshot' && captureProof !== undefined
        ? parseBrowserScreenshot({ kind: 'capture-read', reference, offset, proof: captureProof })
        : `return await readResult(${JSON.stringify(reference)},{offset:${offset},maxBytes:${reference.maxReadBytes}})` }
    let continued: CaptureReport
    try {
      continued = await read(request)
    } catch (error) {
      throw new AgentMuxError(`${kind} result read ${request.operationId} is unconfirmed: ${error instanceof Error ? error.message : String(error)}. Keep the original capture; it was not repeated.`, 'BROWSER_CAPTURE_RESULT_READ_FAILED')
    }
    requireReceipt(continued, request)
    const chunk = captureOf(continued, kind, request.operationId)
    const bytes = typeof chunk.data === 'string' ? Buffer.from(chunk.data, 'base64') : Buffer.alloc(0)
    const next = offset + bytes.length
    if (!isDeepStrictEqual(chunk.reference, reference) || chunk.encoding !== 'base64' || chunk.offset !== offset ||
        chunk.totalBytes !== total || !bytes.length || bytes.length > reference.maxReadBytes || bytes.toString('base64') !== chunk.data ||
        chunk.returnedBytes !== bytes.length || next > total || chunk.nextOffset !== (next === total ? null : next)) {
      throw new AgentMuxError(`The retained ${kind} continuation changed or made no progress. The original capture was not repeated.`, 'CONTROL_PROTOCOL_ERROR')
    }
    chunks.push(bytes); offset = next
  }
  const json = Buffer.concat(chunks).toString('utf8')
  let result: unknown
  try {
    result = JSON.parse(json)
  } catch {
    throw new AgentMuxError(`The retained ${kind} result is not valid JSON. Inspect the original operation; capture was not repeated.`, 'CONTROL_PROTOCOL_ERROR')
  }
  return { ...report, result, resultArtifact: reference }
}

export async function writeBrowserCaptureFile(path: string, report: unknown) {
  const capture = captureOf(report), image = capture.image as { mimeType?: string; dataUrl?: string; width?: number; height?: number; byteLength?: number }
  if (image?.mimeType !== 'image/png' || typeof image.dataUrl !== 'string' || !image.dataUrl.startsWith('data:image/png;base64,')) throw new AgentMuxError('The original capture has no bounded PNG payload.', 'CONTROL_PROTOCOL_ERROR')
  const data = image.dataUrl.slice('data:image/png;base64,'.length), size = pngImageDimensions(data, 'CONTROL_PROTOCOL_ERROR')
  const bytes = Buffer.from(data, 'base64')
  if (size.width !== image.width || size.height !== image.height || bytes.length !== image.byteLength) throw new AgentMuxError('Screenshot PNG dimensions or byte count changed before export.', 'CONTROL_PROTOCOL_ERROR')
  return { ...await writeNewCliFile(path, async write => { await write(bytes) }), sha256: createHash('sha256').update(bytes).digest('hex') }
}

export async function writeBrowserHarFile(path: string, report: unknown) {
  const capture = captureOf(report, 'HAR')
  const log = capture.log as { version?: unknown; entries?: unknown; _capture?: { content?: unknown } } | undefined
  if (log?.version !== '1.2' || !Array.isArray(log.entries) || log._capture?.content !== 'metadata-only')
    throw new AgentMuxError('Return finishHarCapture() from the original Browser program to export its HAR.', 'BROWSER_CAPTURE_UNAVAILABLE')
  const bytes = JSON.stringify(capture) + '\n'
  return { ...await writeNewCliFile(path, bytes), sha256: createHash('sha256').update(bytes).digest('hex') }
}

/** Keep capture metadata in stdout after the original bytes have a file destination. */
export function browserCaptureCliMetadata(report: unknown): unknown {
  const r = report as { result?: unknown }
  if (!r?.result || typeof r.result !== 'object') return report
  const capture = r.result as Record<string, unknown>, image = capture.image
  const log = capture.log as { entries?: unknown; _capture?: unknown } | undefined
  if (log && Array.isArray(log.entries)) return { ...r, result: { entryCount: log.entries.length, coverage: log._capture } }
  if (!image || typeof image !== 'object') return report
  const { dataUrl: _pixels, ...metadata } = image as Record<string, unknown>
  return { ...r, result: { ...capture, image: metadata } }
}
