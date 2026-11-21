import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { chmod } from 'node:fs/promises'
import { createConnection, createServer, type Socket } from 'node:net'

type WireRecord = Record<string, unknown>
export type ActorIdentity = { actorId: string; lifecycleOperationId: string; processId: number }
type ActorCommand = WireRecord & { method: string }

const record = (value: unknown): WireRecord | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as WireRecord : undefined
const signature = (token: string, body: unknown) => createHmac('sha256', token).update(JSON.stringify(body)).digest('hex')
const verifies = (expected: string, observed: unknown) => typeof observed === 'string' && observed.length === expected.length &&
  /^[a-f0-9]{64}$/u.test(observed) && timingSafeEqual(Buffer.from(expected), Buffer.from(observed))
const socketPath = (token: string) => `/tmp/amxa-${createHash('sha256').update(token).digest('hex').slice(0, 32)}.sock`

export function createActorWire(services: {
  AgentMuxRpcLines: new () => { accept(chunk: Uint8Array, onValue: (value: unknown) => void): void }
  rpcEncode(value: unknown): string
  observeRead<T>(operation: Promise<T>, signal: AbortSignal): Promise<T>
}, unavailable: () => Error) {
  const { AgentMuxRpcLines, rpcEncode, observeRead } = services

  function connect(identity: ActorIdentity, token: string, command: ActorCommand, watching: boolean,
    receive: (value: WireRecord) => void, lost: (error: Error) => void): () => void {
    const request = { ...identity, nonce: randomBytes(32).toString('hex'), command }
    const socket = createConnection(socketPath(token))
    const lines = new AgentMuxRpcLines()
    let closed = false
    const close = () => { closed = true; socket.destroy() }
    const disconnect = () => { if (!closed) { close(); lost(unavailable()) } }
    socket.once('connect', () => {
      try {
        const frame = rpcEncode({ ...request, proof: signature(token, request) })
        if (watching) socket.write(frame)
        else socket.end(frame)
      } catch { disconnect() }
    })
    socket.once('error', disconnect)
    socket.once('close', disconnect)
    socket.on('data', (chunk: Buffer) => {
      try {
        lines.accept(chunk, value => {
          const frame = record(value)
          const result = record(frame?.result)
          if (!result || !verifies(signature(token, { request, result }), frame?.proof)) throw unavailable()
          receive(result)
        })
      } catch { disconnect() }
    })
    return close
  }

  async function call(identity: ActorIdentity, token: string, command: ActorCommand, signal: AbortSignal): Promise<WireRecord> {
    signal.throwIfAborted()
    let close!: () => void
    const result = new Promise<WireRecord>((resolve, reject) => { close = connect(identity, token, command, false, resolve, reject) })
    try { return await observeRead(result, signal) }
    finally { close() }
  }

  async function listen(identity: ActorIdentity, token: string, handlers: {
    apply(command: ActorCommand): Promise<unknown>
    watch(command: ActorCommand, send: (result: WireRecord) => void): (() => void) | undefined
  }): Promise<() => Promise<void>> {
    const sockets = new Set<Socket>()
    const server = createServer({ allowHalfOpen: true }, socket => {
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
      const lines = new AgentMuxRpcLines()
      socket.setTimeout(5_000, () => socket.destroy())
      socket.on('error', () => socket.destroy())
      let accepted = false, watching = false
      socket.on('data', (chunk: Buffer) => {
        try {
          lines.accept(chunk, value => {
            if (accepted) { socket.destroy(); return }
            const request = record(value)
            const command = record(request?.command)
            if (typeof command?.method !== 'string' || request?.actorId !== identity.actorId ||
                request?.lifecycleOperationId !== identity.lifecycleOperationId || request?.processId !== identity.processId ||
                typeof request.nonce !== 'string' || !/^[a-f0-9]{64}$/u.test(request.nonce)) { socket.destroy(); return }
            const signed = { ...identity, nonce: request.nonce, command }
            if (!verifies(signature(token, signed), request.proof)) { socket.destroy(); return }
            accepted = true
            const requestCommand = command as ActorCommand
            const encode = (result: unknown) => rpcEncode({ result, proof: signature(token, { request: signed, result }) })
            const unsubscribe = handlers.watch(requestCommand, result => {
              if (socket.destroyed) return
              if (socket.writableLength > 4 * 1024 * 1024) { socket.destroy(); return }
              socket.write(encode(result))
            })
            if (unsubscribe) {
              watching = true
              socket.setTimeout(0)
              socket.once('close', unsubscribe)
              return
            }
            void handlers.apply(requestCommand).then(result => {
              if (!socket.destroyed) socket.end(encode(result))
            }).catch(() => socket.destroy())
          })
        } catch { socket.destroy() }
      })
      socket.once('end', () => {
        if (watching) socket.destroy()
        else if (!accepted && !socket.writableEnded) socket.end()
      })
    })
    const close = async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
    const path = socketPath(token)
    server.listen(path)
    try {
      await once(server, 'listening')
      await chmod(path, 0o600)
      return close
    } catch (error) {
      await close()
      throw error
    }
  }

  return { connect, call, listen }
}
