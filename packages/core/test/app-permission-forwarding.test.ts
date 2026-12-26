import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { forwardAgentMuxRpcStdio } from '../src/agentmux-rpc-stdio.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { AgentMuxRpcDispatcher, AgentMuxRpcLines, rpcEncode, type AgentMuxRpcConnection } from '../src/public-rpc-wire.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const local = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } } as const
const document = { windowId: 'main', documentGeneration: 'original' }
const personal = { ...document, surface: 'human-context' } as const
const linked = { target: { kind: 'human-chat', chatId: 'Kzd5Qt1abCSX', messageId: 'RZKvsfW7q8xy' }, inputPolicy: 'preserve' } as const
const ordinary = { ...document, surface: 'space' } as const
const request = (id: string, method: string, params: unknown) => ({ jsonrpc: '2.0', id, method, params })
const denied = { error: { data: { code: 'CONTROL_PERMISSION_DENIED' } } }

it('prevents SSH stdio from acquiring Unix page authority while forwarding ordinary exact observations unmodified', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'page-stdio-')), path = join(directory, 'peer.sock')
  const received: unknown[] = []
  const server = createServer(socket => {
    const lines = new AgentMuxRpcLines()
    socket.on('data', chunk => lines.accept(chunk, value => {
      received.push(value)
      socket.write(rpcEncode({ jsonrpc: '2.0', id: (value as { id: string }).id, result: {} }))
    }))
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve))
  const input = new PassThrough(), output = new PassThrough(), abort = new AbortController()
  const replies = new AgentMuxRpcLines(), responses: unknown[] = []
  output.on('data', chunk => replies.accept(chunk, value => { responses.push(value) }))
  const forwarding = forwardAgentMuxRpcStdio({ endpoint: { transport: 'unix', path }, input, output, signal: abort.signal })
  try {
    const caller = { agentSessionId: 'caller', capability: 'fixture-only' }
    const focus = { target: { kind: 'surface', surface: 'human-context' }, inputPolicy: 'preserve' }
    const forbidden = [request('defaults', 'settings.set', { key: 'humanContext.agentPage.capture', value: 'true' }),
      request('grant', 'app.permission.grant', { ...personal, operationId: 'test', runId: 'run', agentSessionId: 'caller', allow: ['focus'] }),
      request('revoke', 'app.permission.revoke', { grantId: 'grant' }), request('list', 'app.permission.ls', {}),
      request('linked', 'app.focus', linked), request('linked-alias', 'space.focus', { ...linked, caller }),
      request('open', 'app.focus', focus), request('alias', 'space.focus', { ...focus, caller }),
      request('scroll', 'app.scroll', { ...personal, viewport: 'main', direction: 'down', caller }),
      request('agent', 'app.capture', { target: personal, caller }), request('user', 'app.capture', { target: personal }),
      request('window', 'app.capture', { target: document }), request('region', 'app.capture', { target: { ...document, region: {} } }),
      request('record', 'app.record.start', { target: document, operationId: 'video', durationMs: 500, fps: 1 }),
      ...['inspect', 'stop', 'read'].map(action => request(action, 'app.record.' + action, { operationId: 'video' }))]
    for (const item of forbidden) input.write(rpcEncode(item))
    input.write(rpcEncode([request('mixed', 'app.window.ls', {}), request('batch', 'app.permission.ls', {})]))
    const allowed = [request('ordinary', 'app.capture', { target: ordinary }), request('managed', 'app.capture', { target: document, caller }),
      request('navigate', 'app.focus', { ...focus, target: { kind: 'surface', surface: 'space' } })]
    for (const item of allowed) input.write(rpcEncode(item))
    await vi.waitFor(() => expect(responses).toHaveLength(forbidden.length + 1 + allowed.length))
    expect(received).toEqual(allowed)
    for (const { id } of forbidden) expect(responses).toContainEqual(expect.objectContaining({ id, error: expect.objectContaining({ data: expect.objectContaining(denied.error.data) }) }))
    expect(responses.find(Array.isArray)).toMatchObject([{ id: 'mixed', ...denied }, { id: 'batch', ...denied }])
  } finally {
    abort.abort(); await forwarding; input.destroy(); output.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  }
})

it('keeps ordinary and single forwarded captures, and rechecks a direct private frame after a slower batch sibling', async () => {
  const owner = await rpcOwnerFixture(['managed'])
  const client = Object.assign(owner.client, { runtimeOwnerIdentity: () => ({ runtimeId: 'runtime', availability: 'connected' }) })
  const coreClients = () => [{ hostId: 'local', client: client as never }]
  const bounds = { x: 0, y: 0, width: 1, height: 1 }
  const page = { windows: [{ ...document, target: null, presentation: 'visible' as const, bounds, focused: false }], recordedOperation: null }
  const image = { width: 1, height: 1, format: 'png', scale: 1,
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }
  const pixels: unknown[] = []
  const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let delaying = false
  const desktop = new AgentMuxRpcService({ coreClients, approvePageGrant: async () => true,
    observeHumanContextPageDefaults(update) { update({ focus: false, capture: false }); return () => {} },
    windows: { call: async (_method, input) => {
      if ('operationId' in input && input.operationId === 'slow') await release.promise
      return page
    } },
    captures: { call: async (_method, input, context) => {
      if (!('target' in input)) throw new Error('Unexpected recording')
      await context.assertCurrent?.()
      pixels.push(input.target)
      if (delaying) held.resolve()
      return { target: input.target, startedAt: 1, observedAt: 2, image, bounds,
        layers: [{ kind: 'renderer', webContentsId: 1, browserId: null, bounds }] } as never
    } } })
  const host = new AgentMuxRpcService({ coreClients, forwardPagePermissions: true,
    forwardControl: (method, input, context) => desktop.call(method, input, {
      ...local, ...(context.caller ? { caller: context.caller } : {})
    }) })
  const channel: AgentMuxRpcConnection = { ...local, signal: new AbortController().signal, stream: true,
    afterResponse: [], send: vi.fn(), activate: vi.fn(), cancel: async () => true }
  const capture = request('restricted', 'app.capture', { caller: owner.credentials, target: personal })
  const safe = request('ordinary', 'app.capture', { caller: owner.credentials, target: ordinary })
  const original = request('person', 'app.capture', { target: personal })
  const forward = new AgentMuxRpcDispatcher(host)
  try {
    const { grant } = await host.call('app.permission.grant', { ...personal, operationId: 'approval', runId: 'run-managed',
      agentSessionId: 'managed', allow: ['capture'] }, local)
    expect(await forward.receive(request('linked', 'app.focus', { ...linked, caller: owner.credentials }), channel)).toMatchObject(denied)
    expect(await forward.receive([capture, safe, original], channel)).toMatchObject([
      { id: 'restricted', ...denied }, { id: 'ordinary', result: { target: ordinary } }, { id: 'person', result: { target: personal } }])
    expect(pixels).toHaveLength(2)
    expect(await forward.receive([capture], channel)).toMatchObject([{ id: 'restricted', result: { target: personal } }])
    expect(await forward.receive(capture, channel)).toMatchObject({ result: { target: personal } })
    delaying = true
    const pending = new AgentMuxRpcDispatcher(desktop).receive([capture, request('slow', 'app.window.ls', { operationId: 'slow' })], channel)
    await held.promise
    await host.call('app.permission.revoke', { grantId: grant.grantId }, local)
    release.resolve()
    expect(await pending).toMatchObject([{ id: 'restricted', ...denied }, { id: 'slow', result: { windows: page.windows } }])
    expect(pixels).toHaveLength(5)
  } finally {
    release.resolve()
    await host.dispose(); await desktop.dispose(); await owner.close()
  }
})

it('binds saved chat navigation to the same Agent, page and live focus grant as opening Human Context', async () => {
  const { focusFacts } = await import('./fixtures/desktop-focus-facts.js')
  const owner = await rpcOwnerFixture(['managed'])
  const client = Object.assign(owner.client, { runtimeOwnerIdentity: () => ({ runtimeId: 'runtime', availability: 'connected' }) })
  const navigated = vi.fn()
  let change!: (defaults: { focus: boolean }) => void
  const desktop = new AgentMuxRpcService({
    coreClients: () => [{ hostId: 'local', client: client as never }],
    approvePageGrant: async () => true,
    observeHumanContextPageDefaults(update) { change = update; return () => {} },
    windows: { call: async () => ({ windows: [{ ...document, target: null, presentation: 'visible', focused: true,
      bounds: { x: 0, y: 0, width: 100, height: 100 } }], recordedOperation: null }) },
    execute: async (request, _, context) => {
      if (request.operation !== 'focus' || request.target.kind !== 'human-chat') throw Error('Wrong operation')
      expect(context?.authorizePageFocus).toBeTypeOf('function')
      await context!.authorizePageFocus!()
      navigated(request.target)
      const result = focusFacts(request)
      result.navigation.selection.surface = result.navigation.selection.mainSurface = 'human-context'
      result.presentation = { ...result.presentation, state: 'main-visible', provenance: 'observed', tabId: null, regionId: null,
        humanChat: { chatId: linked.target.chatId, messageId: linked.target.messageId } }
      return result
    }
  })
  const channel: AgentMuxRpcConnection = { ...local, signal: new AbortController().signal, stream: true,
    afterResponse: [], send: vi.fn(), activate: vi.fn(), cancel: async () => true }
  const forward = new AgentMuxRpcDispatcher(desktop)
  const navigate = () => forward.receive(request('open', 'app.focus', { ...linked, caller: owner.credentials }), channel)
  try {
    expect(await navigate()).toMatchObject({ result: { navigation: { requested: linked.target, state: 'applied' } } })
    expect(navigated).toHaveBeenCalledExactlyOnceWith(linked.target)
    navigated.mockClear()
    change({ focus: false })
    expect(await navigate()).toMatchObject(denied)
    const { grant } = await desktop.call('app.permission.grant', { ...personal, operationId: 'approval',
      runId: 'run-managed', agentSessionId: 'managed', allow: ['focus'] }, local)
    expect(await navigate()).toMatchObject({ result: { navigation: { requested: linked.target, state: 'applied' } } })
    await desktop.call('app.permission.revoke', { grantId: grant.grantId }, local)
    expect(await navigate()).toMatchObject(denied)
    expect(navigated).toHaveBeenCalledExactlyOnceWith(linked.target)
  } finally { await desktop.dispose(); await owner.close() }
})
