import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import type { AgentTerminalFrontendObservation } from '../src/agent-terminal-frontend.js'
import { codexFrontendSocketPath, observeCodexTerminalFrontend, openCodexFrontendControl } from '../src/providers/codex-managed-frontend.js'

const identity = { actorId: 'original', lifecycleOperationId: 'original-launch', processId: process.pid }
const observation = (message: string): AgentTerminalFrontendObservation => ({
  frontendId: 'original-frontend', state: 'attached', backendState: 'running', source: 'managed-process', observedAt: 1, message
})
function subscriber(token: string) {
  const messages: string[] = [], unavailable = vi.fn()
  const opening = observeCodexTerminalFrontend({
    nativeActor: { ...identity, token, protocolId: 'codex-app-server-v2-0.163', launch: { command: 'private', args: [] } },
    processId: process.pid, signal: new AbortController().signal, workspacePath: process.cwd(),
    onFrontend: frontend => { messages.push(frontend.message!) }, onUnavailable: unavailable
  })
  return { opening, messages, unavailable }
}

it('reads complete frontend frames and retains a split UTF-8 character', async () => {
  const token = randomBytes(32).toString('hex'), server = createServer()
  server.listen(codexFrontendSocketPath(token)); await once(server, 'listening')
  const connection = once(server, 'connection'), sub = subscriber(token)
  const [peer] = await connection as [Socket]
  let watcher: Awaited<typeof sub.opening> | undefined
  try {
    await once(peer, 'data')
    const frame = (message: string) => Buffer.from(JSON.stringify({ frontend: observation(message) }) + '\n')
    const unicode = frame('前端'), split = unicode.indexOf(Buffer.from('前')) + 1
    peer.write(Buffer.concat([frame('first'), unicode.subarray(0, split)]))
    watcher = await sub.opening
    const burst = Array.from({ length: 5 }, (_, i) => String(i).repeat(3500))
    // Kernel chunk sizes differ between platforms. Deliver this real wire burst to the
    // reader as one data callback, after Node has decoded the torn character.
    const originalEmit = Socket.prototype.emit, last = frame(burst.at(-1)!).toString()
    let collected = '', coalescing = true
    vi.spyOn(Socket.prototype, 'emit').mockImplementation(function (this: Socket, event, ...args) {
      if (coalescing && event === 'data' && typeof args[0] === 'string') {
        collected += args[0]
        if (!collected.endsWith(last)) return true
        args[0] = collected; coalescing = false
      }
      return Reflect.apply(originalEmit, this, [event, ...args])
    })
    peer.write(Buffer.concat([unicode.subarray(split), ...burst.map(frame)]))
    await expect.poll(() => sub.messages.length === 2 + burst.length || sub.unavailable.mock.calls.length > 0).toBe(true)
    expect(sub.messages.length, 'Every complete frame in the burst reaches the original reader').toBe(2 + burst.length)
    expect(sub.messages).toEqual(['first', '前端', ...burst])
    expect(sub.unavailable).not.toHaveBeenCalled()
    peer.write('x'.repeat(20_000))
    await expect.poll(() => sub.unavailable.mock.calls.length).toBe(1)
  } finally {
    vi.restoreAllMocks(); watcher?.dispose(); peer.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

it('retains a frontend watcher when the transport accepts a write under backpressure', async () => {
  const token = randomBytes(32).toString('hex')
  const server = await openCodexFrontendControl(token, identity, { current: () => observation('first'), reconnect: async () => observation('first') })
  const sub = subscriber(token), watcher = await sub.opening
  const original = Socket.prototype.write
  const write = vi.spyOn(Socket.prototype, 'write').mockImplementation(function (this: Socket, ...args: Parameters<typeof original>) {
    const accepted = Reflect.apply(original, this, args)
    return typeof args[0] === 'string' && args[0].includes('under-pressure') ? false : accepted
  })
  try {
    server.publish(observation('under-pressure')); server.publish(observation('after-pressure'))
    await expect.poll(() => sub.messages.length === 3 || sub.unavailable.mock.calls.length > 0).toBe(true)
    expect(sub.messages.length, 'Accepted writes keep the original reader attached').toBe(3)
    expect(sub.messages).toEqual(['first', 'under-pressure', 'after-pressure'])
    expect(sub.unavailable).not.toHaveBeenCalled()
  } finally { write.mockRestore(); watcher.dispose(); await server.close() }
})
