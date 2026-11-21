import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createJSONRPCErrorResponse, JSONRPCClient, type JSONRPCID, type JSONRPCResponse } from 'json-rpc-2.0'
export type AcpProbeFailureReason = 'spawn-failed' | 'transport-closed' | 'response-timeout' |
  'invalid-response' | 'incompatible-protocol' | 'rpc-error'

export type AcpWireServices = {
  observeRead<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T>
  isRpcId(value: unknown): value is JSONRPCID
  rpcEncode(value: unknown): string
  AgentMuxRpcLines: new () => {
    accept(chunk: Buffer, onFrame: (value: unknown) => void): void
    end(): void
  }
}

export class AcpTransportFailure extends Error {
  constructor(readonly reason: AcpProbeFailureReason) { super(reason) }
}

export function acpRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** This holds the sole ACP pipes for one original child. Losing a consumer does not close them. */
type NativeFrame = { method: string; params: unknown; id?: JSONRPCID }
type WriteReceipt = { resolve(): void; reject(error: unknown): void }

export function launchAcp({ observeRead, AgentMuxRpcLines, isRpcId, rpcEncode }: AcpWireServices, options: {
  command: string; args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv
  onNativeFrame?(frame: NativeFrame): boolean
}) {
  const child = spawn(options.command, [...options.args], {
    cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'ignore']
  })
  const transport = new AbortController()
  const failure = (reason: AcpProbeFailureReason) => transport.abort(new AcpTransportFailure(reason))
  const unavailable = () => failure('transport-closed')
  let started = false
  const ready = once(child, 'spawn').then(() => { started = true })
  void ready.catch(() => {})
  const closed = once(child, 'close').then(([code, signal]) => ({ code: code as number | null, signal: signal as NodeJS.Signals | null }))
  void closed.catch(() => {})
  child.on('error', () => failure(started ? 'transport-closed' : 'spawn-failed'))
  child.stdin.on('error', unavailable)
  child.stdout.on('error', unavailable)
  child.once('close', unavailable)
  const write = (value: unknown) => new Promise<void>((resolve, reject) => {
    child.stdin.write(rpcEncode(value), error => {
      if (error) { unavailable(); reject(error) }
      else resolve()
    })
  })
  const client = new JSONRPCClient<WriteReceipt | undefined>((value, receipt) => {
    const sending = write(value)
    if (receipt) void sending.then(receipt.resolve, receipt.reject)
    return sending
  })
  const frames = new AgentMuxRpcLines()
  const responseObservers = new Map<string, (response: JSONRPCResponse) => void>()
  const receive = (response: JSONRPCResponse) => {
    // Deliver the matching response before another frame in this stdout chunk.
    if (typeof response.id === 'string') {
      const observer = responseObservers.get(response.id)
      responseObservers.delete(response.id)
      observer?.(response)
    }
    client.receive(response)
  }
  child.stdout.on('data', (chunk: Buffer) => {
    if (transport.signal.aborted) return
    try {
      frames.accept(chunk, value => {
        const message = acpRecord(value)
        if (!message || message.jsonrpc !== '2.0') throw new AcpTransportFailure('invalid-response')
        if (typeof message.method === 'string') {
          if (Object.hasOwn(message, 'id') && !isRpcId(message.id)) throw new AcpTransportFailure('invalid-response')
          const id = isRpcId(message.id) ? message.id : undefined
          const handled = options.onNativeFrame?.({ method: message.method, params: message.params, ...(id === undefined ? {} : { id }) })
          if (!handled && id !== undefined) void write(createJSONRPCErrorResponse(id, -32601, 'ACP client method is unavailable.')).catch(unavailable)
          return
        }
        if (!Object.hasOwn(message, 'id') || !isRpcId(message.id) || Object.hasOwn(message, 'result') === Object.hasOwn(message, 'error')) {
          throw new AcpTransportFailure('invalid-response')
        }
        if (Object.hasOwn(message, 'result')) receive({ jsonrpc: '2.0', id: message.id, result: message.result })
        else {
          const error = acpRecord(message.error)
          if (typeof error?.code !== 'number' || !Number.isSafeInteger(error.code) || typeof error.message !== 'string') {
            throw new AcpTransportFailure('invalid-response')
          }
          // Error bodies can contain account details or credentials.
          receive(createJSONRPCErrorResponse(message.id, error.code, 'The original ACP request was refused.'))
        }
      })
    } catch { failure('invalid-response') }
  })
  child.stdout.once('end', () => {
    try { frames.end(); unavailable() }
    catch { failure('invalid-response') }
  })
  const request = async (method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> => {
    const lifetime = signal ? AbortSignal.any([signal, transport.signal]) : transport.signal
    lifetime.throwIfAborted()
    return await observeRead(Promise.resolve(client.request(method, params, undefined)), lifetime)
  }
  const requestWithId = (id: string, method: string, params: Record<string, unknown>) => {
    transport.signal.throwIfAborted()
    return observeRead(Promise.resolve(client.requestAdvanced({ jsonrpc: '2.0', id, method, params }, undefined)), transport.signal)
  }
  const dispatchWithId = (id: string, method: string, params: Record<string, unknown>, onResponse: (response: JSONRPCResponse) => void) => {
    transport.signal.throwIfAborted()
    let receipt!: WriteReceipt
    const written = new Promise<void>((resolve, reject) => { receipt = { resolve, reject } })
    responseObservers.set(id, onResponse)
    const response = observeRead(Promise.resolve(client.requestAdvanced({ jsonrpc: '2.0', id, method, params }, receipt)), transport.signal)
      .finally(() => responseObservers.delete(id))
    return { written: observeRead(written, transport.signal), response }
  }
  const cancel = async (sessionId: string): Promise<void> => {
    transport.signal.throwIfAborted()
    await write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })
  }
  const respond = async (id: Exclude<JSONRPCID, null>, result: unknown): Promise<void> => {
    transport.signal.throwIfAborted()
    await write({ jsonrpc: '2.0', id, result })
  }
  let shutdown: Promise<void> | undefined
  return { ready, closed, request, requestWithId, dispatchWithId, cancel, respond, close: () => shutdown ??= (async () => {
    unavailable()
    client.rejectAllPendingRequests('The scoped ACP client has closed.')
    child.stdin.end()
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return
    const terminate = setTimeout(() => { child.kill('SIGTERM') }, 500)
    const force = setTimeout(() => { child.kill('SIGKILL') }, 1000)
    try { await closed } finally { clearTimeout(terminate); clearTimeout(force) }
  })() }
}

export async function initializeAcp(process: Pick<ReturnType<typeof launchAcp>, 'request'>, signal?: AbortSignal,
  clientCapabilities: Record<string, unknown> = {}): Promise<unknown> {
  return await process.request('initialize', { protocolVersion: 1, clientCapabilities, clientInfo: { name: 'agentmux', version: '1' } }, signal)
}
