import { AgentMuxError } from './errors.js'
import { rpcCount, rpcRecord, rpcString } from './rpc-data.js'

type Clip = { x: number; y: number; width: number; height: number }
type Reference = {
  kind: 'browser-result-artifact'; id: string; browserId: string; operationId: string; workspaceId: string
  navigationId: string; format: 'json'; byteLength: number; maxReadBytes: number; capturedAt: number
}
export type BrowserScreenshot =
  | { kind: 'capture'; within?: string; clip?: Clip; pixelRatio?: number }
  | { kind: 'capture-read'; reference: Reference; proof: string; offset: number }

function invalid(): never {
  throw new AgentMuxError('Check the exact screenshot selector, CSS rectangle, pixel ratio or original result reference.', 'INVALID_CONTROL_REQUEST')
}
function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : invalid()
}

/** A fixed capture operation or a bounded read of its result. No caller code in either operation. */
export function parseBrowserScreenshot(value: unknown): BrowserScreenshot {
  const { kind } = rpcRecord(value)
  if (kind === 'capture-read') {
    const p = rpcRecord(value, ['kind', 'reference', 'proof', 'offset'])
    const r = rpcRecord(p.reference, ['kind', 'id', 'workspaceId', 'browserId', 'operationId', 'navigationId', 'format', 'byteLength', 'capturedAt', 'maxReadBytes'])
    if (r.kind !== 'browser-result-artifact' || r.format !== 'json' || r.maxReadBytes !== 65536 ||
        !Number.isSafeInteger(r.capturedAt) || !Number.isSafeInteger(p.offset)) invalid()
    const byteLength = rpcCount(r.byteLength, 0, 8 * 1024 * 1024)
    return { kind, proof: rpcString(p.proof, 'Screenshot receipt'), offset: rpcCount(p.offset, 0, byteLength - 1),
      reference: { kind: r.kind, id: rpcString(r.id, 'Result'), browserId: rpcString(r.browserId, 'Browser'),
        operationId: rpcString(r.operationId, 'Operation'), workspaceId: rpcString(r.workspaceId, 'Workspace'),
        navigationId: rpcString(r.navigationId, 'Navigation'), format: r.format,
        byteLength, maxReadBytes: r.maxReadBytes, capturedAt: rpcCount(r.capturedAt, 0) } }
  }
  const p = rpcRecord(value, ['kind', 'within', 'clip', 'pixelRatio'])
  if (kind !== 'capture' || p.within !== undefined && p.clip !== undefined) invalid()
  const shot: BrowserScreenshot = { kind }
  if (p.within !== undefined) {
    if (typeof p.within !== 'string' || !p.within.trim() || p.within.includes('\0')) invalid()
    shot.within = p.within
  }
  if (p.clip !== undefined) {
    const r = rpcRecord(p.clip, ['x','y','width','height'])
    shot.clip = { x: number(r.x), y: number(r.y), width: number(r.width), height: number(r.height) }
    if (!shot.clip.width || !shot.clip.height) invalid()
  }
  if (p.pixelRatio !== undefined) {
    shot.pixelRatio = number(p.pixelRatio)
    if (!shot.pixelRatio || shot.pixelRatio > 4) invalid()
  }
  return shot
}

/** For owners that already authorize full programs. Only the issuing Desktop can redeem a capture-read. */
export function browserRunProgram(input: string | BrowserScreenshot): string {
  if (typeof input === 'string') return input
  const { kind, ...options } = parseBrowserScreenshot(input)
  if (kind !== 'capture') invalid()
  return `return await captureScreenshot(${JSON.stringify(options)})`
}
