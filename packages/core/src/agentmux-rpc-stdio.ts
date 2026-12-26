import { createConnection } from 'node:net'
import { PassThrough, Transform, type Readable, type Writable } from 'node:stream'
import type { AgentMuxRpcEndpoint } from './public-rpc.js'
import { AgentMuxError } from './errors.js'
import { rpcTransportError as transportError } from './rpc-transport-error.js'
import { isAppCaptureMethod } from './app-capture.js'
import { isDesktopSurface } from './desktop-focus-control.js'
import { appFocusPage, isAppPermissionMethod, isPageDefaultWrite, requiresAppPagePermission } from './app-permission.js'
import { isLocalMessageLinkCall, isLocalStorageCall } from './rpc-local-user.js'
import { isMountedTerminalMethod } from './mounted-terminal-contract.js'
import { isAgentMuxRpcDeviceMethod } from './public-rpc-device.js'
import { AgentMuxRpcLines, parseRpcRequest, rpcFailure, rpcEncode } from './public-rpc-frame.js'

/** Both directions share the existing bounded decoder and emit whole original frames. */
export function createAgentMuxRpcFrameStream(consume: (value: unknown, raw: Buffer) => Buffer | void | Promise<Buffer | void>, budget?: { reserve(bytes: number): void; release(bytes: number): void }): Transform {
  const lines = new AgentMuxRpcLines()
  let pieces: Buffer[] = [], heldBytes = 0
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      const accept = async () => {
        let offset = 0
        while (offset < chunk.byteLength) {
          const newline = chunk.indexOf(10, offset)
          const end = newline < 0 ? chunk.byteLength : newline + 1
          const part = chunk.subarray(offset, end)
          budget?.reserve(part.byteLength); heldBytes += part.byteLength
          pieces.push(Buffer.from(part))
          let complete = false, value: unknown
          lines.accept(part, parsed => { complete = true; value = parsed })
          if (complete) {
            const raw = Buffer.concat(pieces), reserved = heldBytes; pieces = []; heldBytes = 0
            try { const outgoing = await consume(value, raw); if (outgoing) stream.push(outgoing) }
            finally { budget?.release(reserved) }
          }
          offset = end
        }
      }
      void accept().then(() => callback(), error => callback(error))
    },
    flush(callback) { try { lines.end(); callback() } catch (error) { callback(error as Error) } },
    destroy(error, callback) { pieces = []; budget?.release(heldBytes); heldBytes = 0; callback(error) }
  })
  return stream
}

function localPageOperation({ method, params }: ReturnType<typeof parseRpcRequest>): boolean {
  if (isAppPermissionMethod(method) || method === 'app.scroll' || isPageDefaultWrite(method, (params as { key?: unknown })?.key)) return true
  if (method === 'browser.run' && typeof (params as {code?: unknown})?.code === 'object') return true
  const target = (params as { target?: { surface?: unknown } } | undefined)?.target
  if (method === 'app.focus' || method === 'space.focus') return requiresAppPagePermission(appFocusPage(target))
  const surface = target?.surface
  if (!isAppCaptureMethod(method)) return false
  if (requiresAppPagePermission(surface)) return true
  // A managed caller keeps its exact identity at the receiver. Without one,
  // a window, Region or recording ID could expose the local person's content.
  // Explicit ordinary screenshots retain their independent page check in Main.
  if (Object.hasOwn(params ?? {}, 'caller')) return false
  return method !== 'app.capture' || !isDesktopSurface(surface)
}

/** Standard SSH stdio forwarding relays to the existing Unix business owner. It owns no Runtime. */
export async function forwardAgentMuxRpcStdio(options: { endpoint: AgentMuxRpcEndpoint; input: Readable; output: Writable; signal?: AbortSignal }): Promise<void> {
  if (options.endpoint.transport !== 'unix') throw new AgentMuxError('Stdio forwarding requires a Unix RPC endpoint.', 'INVALID_CLI_ARGUMENT')
  const outgoing = new PassThrough()
  // Validate a complete frame before forwarding any member. Ordinary bytes keep
  // their original spelling, while the maintained stream owns backpressure.
  const gate = createAgentMuxRpcFrameStream(async (value, raw) => {
    if (Array.isArray(value) && !value.length) throw new AgentMuxError('An RPC batch cannot be empty.', 'CONTROL_PROTOCOL_ERROR')
    const requests = (Array.isArray(value) ? value : [value]).map(parseRpcRequest)
    // Preserve the managed caller for the original Host to authenticate. A
    // callerless remote request must never acquire the Unix user's authority.
    const localPage = requests.some(localPageOperation)
    const localStorage = requests.some(request => isLocalStorageCall(request.method, request.params))
    const localMessage = requests.some(request => isLocalMessageLinkCall(request.method))
    const localTerminal = requests.some(request => isMountedTerminalMethod(request.method))
    if (!localTerminal && !localMessage && !localPage && !localStorage && !requests.some(request => isAgentMuxRpcDeviceMethod(request.method) &&
      (request.method !== 'device.link' || !Object.hasOwn(request.params ?? {}, 'caller')))) return raw
    const error = new AgentMuxError(localTerminal
      ? 'Use the original local Unix endpoint for mounted Terminal requests and reviews. No part of the frame was forwarded.'
      : localMessage
      ? 'Use the original local Unix endpoint to share or read a saved message. No part of the frame was forwarded.'
      : localStorage
      ? 'Use this storage operation only on the original local Unix endpoint. No part of the frame was forwarded.'
      : localPage
      ? 'This page or recording request requires the original local endpoint. No part of the frame was forwarded.'
      : 'Device management cannot be forwarded through stdio. Use the local Unix client and original Host confirmation.', 'CONTROL_PERMISSION_DENIED')
    const responses = requests.filter(request => Object.hasOwn(request, 'id')).map(request => rpcFailure(request.id!, error))
    if (responses.length) {
      const encoded = rpcEncode(Array.isArray(value) ? responses : responses[0])
      await new Promise<void>((resolve, reject) => outgoing.write(encoded, error => error ? reject(error) : resolve()))
    }
  })
  // A local denial cannot be inserted inside an upstream response/notification.
  const responses = createAgentMuxRpcFrameStream((_value, raw) => raw)
  const socket = createConnection({ path: options.endpoint.path })
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const stop = (error?: Error, boundary: 'protocol' | 'connection' = 'protocol') => { if (settled) return; settled = true
      options.input.unpipe(gate); gate.unpipe(socket); gate.destroy()
      socket.unpipe(responses); responses.unpipe(outgoing); responses.destroy()
      outgoing.unpipe(options.output); outgoing.destroy(); socket.destroy(); options.signal?.removeEventListener('abort', abort)
      if (error) reject(transportError(error, boundary)); else resolve() }
    const abort = () => stop()
    options.signal?.addEventListener('abort', abort, { once: true })
    socket.once('error', error => stop(error, 'connection')); gate.once('error', error => stop(error))
    responses.once('error', error => stop(error)); outgoing.once('error', error => stop(error, 'connection'))
    options.input.once('error', error => stop(error, 'connection')); options.output.once('error', error => stop(error, 'connection'))
    socket.once('connect', () => {
      outgoing.pipe(options.output, { end: false })
      options.input.pipe(gate).pipe(socket); socket.pipe(responses).pipe(outgoing, { end: false })
    })
    responses.once('end', () => outgoing.end()); outgoing.once('end', () => stop())
    socket.once('close', () => { if (!socket.readableEnded) stop() })
    if (options.signal?.aborted) abort()
  })
}
