import { parseHumanSourceParams, parseHumanSourceResult, type HumanSourceParamsMap, type HumanSourceResultMap } from './human-sources.js'
import { invalid } from './human.js'

type Request = HumanSourceParamsMap['context.resource']
type Result = HumanSourceResultMap['context.resource']

/** Write one validated chunk at a time. The caller owns publication of the
 * destination, and may only commit it after this promise fulfills. */
export async function downloadContextResource(
  target: Pick<Request, 'source' | 'sequence' | 'resourceId'>,
  read: (params: Request, signal?: AbortSignal) => Promise<Result>,
  write: (bytes: Uint8Array) => Promise<void>,
  signal?: AbortSignal
): Promise<number> {
  const { source, sequence, resourceId } = target
  const address = parseHumanSourceParams('context.resource', { source, sequence, resourceId })
  let id: string | undefined
  let offset = 0
  try {
    for (;;) {
      signal?.throwIfAborted()
      const input = { ...address, transfer: { ...(id && { id }), offset } }
      let raw: Result
      try {
        raw = await read(input, signal)
      } catch (error) {
        // An older Host can reject the new field before admitting a transfer.
        // Never replay an accepted read or fall back on an authorization failure.
        const e = error as { rpcCode?: number; code?: string; controlFailure?: unknown } | null
        if (id || e?.rpcCode !== -32602 || e.code !== 'INVALID_CONTROL_REQUEST' || e.controlFailure) throw error
        signal?.throwIfAborted()
        const result = parseHumanSourceResult('context.resource', await read(address, signal), address)
        signal?.throwIfAborted()
        const data = Buffer.from(result.base64, 'base64')
        await write(data)
        signal?.throwIfAborted()
        return data.length
      }
      const { transfer, base64 } = parseHumanSourceResult('context.resource', raw, input)
      if (!transfer) invalid()
      id = transfer.id
      if (transfer.done) {
        signal?.throwIfAborted()
        id = undefined
        return offset
      }
      if (transfer.pending) continue
      const data = Buffer.from(base64, 'base64')
      offset += data.length
      if (!Number.isSafeInteger(offset)) invalid()
      signal?.throwIfAborted()
      await write(data)
    }
  } finally {
    if (id) {
      // Release the Host reader even when the caller's signal is already aborted.
      try { await read({ ...address, transfer: { id, offset, cancel: true } }, AbortSignal.timeout(5000)) }
      catch { /* A disconnected reader is also retired by the Host's idle expiry. */ }
    }
  }
}
