import { EventEmitter } from 'node:events'
import type { IpcMainInvokeEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import { registerConversationReadIpc } from '../src/main/conversation-read-ipc'
import { registerSearchIpc } from '../src/main/search-ipc'
import { SessionHistoryReadOwners } from '../src/main/session-history-read'
import { createRendererHistoryRead } from '../src/renderer/src/lib/history-read'

const sender = (id: number) => Object.assign(new EventEmitter(), { id, isDestroyed: (): boolean => false, send: vi.fn() })
const listeners = (page: EventEmitter) => [page.listenerCount('did-start-navigation'), page.listenerCount('destroyed')]

function ipc() {
  type Handler = (event: IpcMainInvokeEvent, ...args: any[]) => unknown
  const handlers = new Map<string, Handler>()
  const handle = (channel: string, handler: Handler) => { handlers.set(channel, handler) }
  const invoke = (page: ReturnType<typeof sender>, channel: string, token: string) =>
    handlers.get(channel)!({ sender: page } as unknown as IpcMainInvokeEvent, token, { hostId: 'local', agentSessionId: token })
  return { handle, invoke }
}

it.each([1, 24])('shares one document lifetime for %i conversation watches and an independent search', async count => {
  const { handle, invoke } = ipc(), a = sender(1), b = sender(2)
  const watches: AbortSignal[] = [], dispose = vi.fn(async () => {})
  const conversation = registerConversationReadIpc({ handle, connect: async () => ({
    call: vi.fn(), dispose, subscribe: async (method, input, options) => {
      expect(method).toBe('agent.conversation.watch')
      watches.push(options.signal!)
      options.onInitial({ ...input, sourceHostId: 'local', scope: { sources: [] }, coverage: [] } as never)
      return { subscriptionId: String(watches.length), dispose }
    }
  }) })
  let searchSignal!: AbortSignal, finish!: () => void
  const search = registerSearchIpc({ handle, query: async (_, signal) => {
    searchSignal = signal
    return new Promise<never>(resolve => { finish = () => resolve({} as never) })
  } })
  const tokens = Array.from({ length: count }, (_, i) => String(i))
  const results = await Promise.all(tokens.map(token => invoke(a, 'conversation:watch', token)))
  expect(results).toMatchObject(tokens.map(agentSessionId => ({ ok: true, value: { hostId: 'local', agentSessionId } })))
  expect(watches).toHaveLength(count)
  expect(listeners(a)).toEqual([1, 1])
  const pending = invoke(a, 'search:query', '0')
  await expect(invoke(b, 'conversation:watch', '0')).resolves.toMatchObject({ ok: true })
  await expect(invoke(a, 'conversation:watch', '0')).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining('already active') } })
  expect(listeners(a)).toEqual([1, 1])
  a.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
  a.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
  expect(watches.every(signal => !signal.aborted)).toBe(true)
  invoke(a, 'conversation:cancel', '0')
  expect(watches[0]!.aborted).toBe(true)
  expect(watches.slice(1).every(signal => !signal.aborted)).toBe(true)
  expect(searchSignal.aborted).toBe(false)
  expect(listeners(a)).toEqual([1, 1])
  a.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  expect(searchSignal.aborted).toBe(true)
  expect(watches.slice(0, count).every(signal => signal.aborted)).toBe(true)
  expect(watches[count]!.aborted).toBe(false)
  expect(listeners(a)).toEqual([0, 0])
  expect(listeners(b)).toEqual([1, 1])
  b.emit('destroyed')
  expect(watches[count]!.aborted).toBe(true)
  expect(listeners(b)).toEqual([0, 0])
  finish()
  await expect(pending).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining('reader closed') } })
  expect(dispose).toHaveBeenCalledTimes(count + 1)
  conversation.dispose(); search.dispose()
})

it('releases the original watch even if the renderer rejects its end notification', async () => {
  const { handle, invoke } = ipc(), page = sender(1), dispose = vi.fn(async () => {})
  let end!: (error: Error) => void
  const conversation = registerConversationReadIpc({ handle, connect: async () => ({
    call: vi.fn(), dispose, subscribe: async (_method, input, options) => {
      end = options.onEnd!
      options.onInitial(input as never)
      return { subscriptionId: 'original', dispose }
    }
  }) })
  await expect(invoke(page, 'conversation:watch', 'original')).resolves.toMatchObject({ ok: true })
  const failure = new Error('Renderer delivery failed')
  page.send.mockImplementation(() => { throw failure })
  let caught: unknown
  try { end(new Error('Observation stopped')) } catch (error) { caught = error }
  expect(caught).toBe(failure)
  expect(page.send).toHaveBeenCalledWith('conversation:observation', { token: 'original', ended: true, message: 'Observation stopped' })
  await new Promise(resolve => setImmediate(resolve))
  expect(dispose).toHaveBeenCalledTimes(1)
  expect(listeners(page)).toEqual([0, 0])
  conversation.dispose()
})

it('does not open or forward a cancelled watch after connection or subscription callbacks arrive late', async () => {
  const { handle, invoke } = ipc(), page = sender(1), dispose = vi.fn(async () => {})
  let late!: () => void
  const conversation = registerConversationReadIpc({ handle, connect: async () => ({
    call: vi.fn(), dispose, subscribe: async (_method, input, options) => {
      late = () => {
        options.onInitial(input as never)
        options.onEvent({ type: 'snapshot', data: {} } as never)
        options.onEnd?.()
      }
      return { subscriptionId: 'original', dispose }
    }
  }) })
  const connecting = invoke(page, 'conversation:watch', 'same')
  invoke(page, 'conversation:cancel', 'same')
  await Promise.resolve()
  expect(late).toBeUndefined()
  await expect(connecting).resolves.toMatchObject({ ok: false })
  const opening = invoke(page, 'conversation:watch', 'same')
  await Promise.resolve()
  page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  late()
  await expect(opening).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining('reader closed') } })
  expect(page.send).not.toHaveBeenCalled()
  expect(dispose).toHaveBeenCalledTimes(2)
  expect(listeners(page)).toEqual([0, 0])
  conversation.dispose()
})

it.each(['navigate', 'dispose', 'cancel'])('keeps a reentrant reader when the blocked original settles after %s', async action => {
  const owner = new SessionHistoryReadOwners(), page = sender(1)
  let finish!: () => void, next!: Promise<string>, current!: AbortSignal
  const original = owner.read(page, 'same', signal => new Promise<void>(done => {
    finish = done
    signal.addEventListener('abort', () => {
      next = owner.read(page, 'same', async signal => {
        current = signal
        return new Promise<string>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      })
    })
  }))
  if (action === 'navigate') page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  else if (action === 'dispose') owner.dispose()
  else owner.cancel(page.id, 'same')
  expect(current.aborted).toBe(false)
  finish()
  await expect(original).rejects.toThrow('reader closed')
  expect(listeners(page)).toEqual([1, 1])
  owner.cancel(page.id, 'same')
  expect(current.aborted).toBe(true)
  await expect(next).rejects.toThrow('reader closed')
  expect(listeners(page)).toEqual([0, 0])
})

it('propagates setup and read failures and can acquire a fresh document afterwards', async () => {
  const owner = new SessionHistoryReadOwners(), page = sender(1), read = vi.fn(async () => 'ready')
  const failNavigation = (event: string) => { if (event === 'did-start-navigation') throw new Error('navigation subscription failed') }
  page.on('newListener', failNavigation)
  await expect(owner.read(page, 'same', read)).rejects.toThrow('navigation subscription failed')
  page.off('newListener', failNavigation)
  expect(listeners(page)).toEqual([0, 0])
  await expect(owner.read(page, 'same', () => { throw new Error('query failed') })).rejects.toThrow('query failed')
  expect(listeners(page)).toEqual([0, 0])
  await expect(owner.read(page, 'same', async () => 'reopened')).resolves.toBe('reopened')
  page.isDestroyed = () => true
  await expect(owner.read(page, 'same', read)).rejects.toThrow('reader closed')
  expect(read).not.toHaveBeenCalled()
  expect(listeners(page)).toEqual([0, 0])
})

it('cancels only the exact sender read, and ordinary completion releases its listeners', async () => {
  const owners = new SessionHistoryReadOwners(), a = sender(1), b = sender(2)
  let release!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  let first!: AbortSignal, second!: AbortSignal
  const cancelled = owners.read(a, 'same-token', async signal => { first = signal; await paused; return 'a' })
  const retained = owners.read(b, 'same-token', async signal => { second = signal; await paused; return 'b' })
  const rejected = expect(cancelled).rejects.toThrow('reader closed')
  owners.cancel(a.id, 'same-token')
  expect(first.aborted).toBe(true); expect(second.aborted).toBe(false)
  release(); await rejected; await expect(retained).resolves.toBe('b')
  expect(a.listenerCount('destroyed')).toBe(0); expect(b.listenerCount('did-start-navigation')).toBe(0)
  await expect(owners.read(a, 'same-token', async () => 'reused after release')).resolves.toBe('reused after release')
})

it('navigation, owner destruction and dispose cancel readers without any Agent control operation', async () => {
  const owners = new SessionHistoryReadOwners(), a = sender(1), signals: AbortSignal[] = []
  const read = () => owners.read(a, 'original', async signal => { signals.push(signal); return await new Promise<string>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }) })
  let result = read(), rejected = expect(result).rejects.toThrow('reader closed')
  a.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false }); expect(signals[0]!.aborted).toBe(false)
  a.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }); await rejected
  result = read(); rejected = expect(result).rejects.toThrow('reader closed'); a.emit('destroyed'); await rejected
  result = read(); rejected = expect(result).rejects.toThrow('reader closed'); owners.dispose(); await rejected
  expect(a.listenerCount('destroyed')).toBe(0)
})

it('Renderer cancellation remains local, crosses only a callback, and rejects late results', async () => {
  const reference = { hostId: 'original-host', agentSessionId: 'original-agent' }
  const controller = new AbortController(), cancelled = vi.fn(), release = vi.fn()
  let finish!: (value: never) => void
  const transport = vi.fn(async (_reference, _input, context) => {
    expect(context).not.toHaveProperty('signal')
    context.onAbort(cancelled)
    return await new Promise<never>(resolve => { finish = resolve })
  })
  // Transport fixture binds its cleanup to the exact local signal listener.
  transport.mockImplementationOnce(async (_reference, _input, context) => {
    const cleanup = context.onAbort(cancelled)
    return await new Promise<never>(resolve => { finish = value => { cleanup(); release(); resolve(value) } })
  })
  const read = createRendererHistoryRead(transport), reason = new Error('original local cancellation')
  const pending = read(reference, { source: 'native' }, { signal: controller.signal })
  const rejected = expect(pending).rejects.toBe(reason)
  controller.abort(reason); expect(cancelled).toHaveBeenCalledTimes(1); finish({} as never)
  await rejected; expect(release).toHaveBeenCalledTimes(1)
  await expect(read(reference, { source: 'native' }, { signal: controller.signal })).rejects.toBe(reason)
  expect(transport).toHaveBeenCalledTimes(1)
})
