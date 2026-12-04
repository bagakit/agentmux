import { mintObjectId } from '@agentmux/core/object-id'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import type { SpaceMountEvent } from '../src/shared/space-mount'
import { spaceMountFixture } from './helpers/space-mount-fixture'
import { readSourceConversationRecap, sourceConversationPort } from '../src/renderer/src/lib/focus-source-conversation'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks() })

it('the real registered Main/Preload/Renderer chain registers and edits only the selected original Core, then observes its shared CAS result', async () => {
  const f = await spaceMountFixture(cleanup), b = f.cores[1]!, local = f.cores[0]!
  const resources = await f.api.call('resources', { hostId: b.id })
  expect(resources).toMatchObject({ hostId: b.id, runtimeId: b.identity.runtimeId, workspaces: [{ workspaceId: b.workspace.id, hostId: 'local', path: b.workspace.path }] })
  const saved = await f.api.call('register', { hostId: b.id, registration: { runtimeId: resources.runtimeId, workspaceId: b.workspace.id,
    expectedResource: { hostId: 'local', workspacePath: b.workspace.path, projectRootPath: b.workspace.path } } })
  const target = { hostId: b.id, reference: saved.reference }, observations: SpaceMountEvent[] = []
  const choices = await f.api.call('hostChoices',target)
  expect(choices.hosts).toEqual([{hostId:'local',kind:'local',label:b.id+' original Node',runtimeId:b.identity.runtimeId},{hostId:b.id+'-original-remote',kind:'ssh',label:b.id+' Agent device',runtimeId:b.id+'-remote-runtime'}])
  expect(JSON.stringify(choices)).not.toContain('private-route.example'); expect(JSON.stringify(choices)).not.toContain('/private/original-key')
  const reader = await f.api.watch(target, observation => observations.push(observation)); cleanup.push(() => reader.dispose())
  const zone = reader.initial.scope.zones[0]!
  const receipt = await f.api.call('apply', { ...target, edit: { reference: saved.reference, expectedRevision: reader.initial.revision,
    changes: { zones: [{ ...zone, branch: 'source-cas-update' }] } } })
  expect(receipt.diskDurability).toBe('confirmed')
  await vi.waitFor(() => expect(observations).toContainEqual(expect.objectContaining({ type: 'snapshot', snapshot: expect.objectContaining({ revision: receipt.revision,
    scope: expect.objectContaining({ zones: [expect.objectContaining({ branch: 'source-cas-update' })] }) }) })))
  expect(await local.store.read()).toBeNull()
  expect((await b.store.read())!.graph.zones[0]!.branch).toBe('source-cas-update')
  await expect(f.api.call('snapshot', { ...target, hostId: 'local' })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  await expect(f.api.call('apply', { ...target, edit: { reference: { ...saved.reference, runtimeId: 'local-runtime' }, expectedRevision: receipt.revision, changes: {} } })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  expect(() => f.handlers.get('spaceMounts:call')!({ ...f.event, senderFrame: { ...f.sender.mainFrame } } as never, 'foreign-frame', 'resources', { hostId: b.id })).toThrow('Untrusted application')
})

it('closing the original window reader cancels its exact source subscription and leaves both Core graphs intact', async () => {
  const f = await spaceMountFixture(cleanup), b = f.cores[1]!
  const saved = await b.rpc.call('space.folder.register', { runtimeId: b.identity.runtimeId, workspaceId: b.workspace.id,
    expectedResource: { hostId: 'local', workspacePath: b.workspace.path, projectRootPath: b.workspace.path } })
  const abort = new AbortController(), events: SpaceMountEvent[] = []
  await f.api.watch({ hostId: b.id, reference: saved.reference }, event => events.push(event), abort.signal)
  expect(f.renderer.listenerCount('spaceMounts:event')).toBe(1)
  abort.abort()
  await vi.waitFor(() => expect(f.renderer.listenerCount('spaceMounts:event')).toBe(0))
  const before = await b.store.read(), zone = before!.graph.zones[0]!
  await b.rpc.call('space.apply', { reference: saved.reference, expectedRevision: before!.revision, changes: { zones: [{ ...zone, branch: 'after-window-close' }] } })
  expect(events).toEqual([])
  expect((await b.store.read())!.graph.zones[0]!.branch).toBe('after-window-close')
  expect(await f.cores[0]!.store.read()).toBeNull()
})

it('a changed configured carrier releases only its original mounted reader instead of adopting late source changes', async () => {
  const f = await spaceMountFixture(cleanup), b = f.cores[1]!
  const saved = await b.rpc.call('space.folder.register', { runtimeId: b.identity.runtimeId, workspaceId: b.workspace.id,
    expectedResource: { hostId: 'local', workspacePath: b.workspace.path, projectRootPath: b.workspace.path } })
  const events: SpaceMountEvent[] = []
  const reader = await f.api.watch({ hostId: b.id, reference: saved.reference }, event => events.push(event))
  f.routes.set(b.id, { client: { ...b.carrier } })
  await b.rpc.call('space.apply', { reference: saved.reference, expectedRevision: reader.initial.revision,
    changes: { zones: [{ ...reader.initial.scope.zones[0]!, branch: 'late-old-carrier' }] } })
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'error', error: expect.objectContaining({ code: 'RUNTIME_OWNER_MISMATCH' }) })))
  expect(events.some(event => event.type === 'snapshot')).toBe(false)
  expect(f.renderer.listenerCount('spaceMounts:event')).toBe(0)
  expect((await b.store.read())!.graph.zones[0]!.branch).toBe('late-old-carrier')
  expect(await f.cores[0]!.store.read()).toBeNull()
})

it('the original two-Core Session authority reaches the real trusted Main IPC, Preload and Renderer adapter without a global Session map', async () => {
  const { createSpaceSessionsFixture } = await import('../../../packages/core/test/helpers/space-session-fixture')
  const { spaceMountTransport } = await import('./helpers/space-mount-fixture')
  const original = await createSpaceSessionsFixture(cleanup), sid = 'shared-member'
  await original.d.put(sid); await original.admit('D-in-B', 'runtime-d', sid, 'source-shared-member-op')
  const carrier = { forwardRpc: original.b.rpc.call.bind(original.b.rpc), subscribeRpc: original.b.rpc.subscribe.bind(original.b.rpc) }
  const f = spaceMountTransport(cleanup, [{ id: 'saved-b', carrier }]), events: import('../src/shared/space-mount').SpaceMountSessionsEvent[] = []
  const abort = new AbortController()
  const reader = await f.api.sessions({ hostId: 'saved-b', reference: original.reference }, event => events.push(event), abort.signal)
  expect(reader.initial.reference).toEqual(original.reference)
  await vi.waitFor(() => expect(events.some(value => value.type === 'observation' && value.observation.type === 'member' && value.observation.state.status === 'observed' && value.observation.member.runtimeId === 'runtime-d')).toBe(true))
  await original.d.put(sid, 2)
  await vi.waitFor(() => expect(events.some(value => value.type === 'observation' && value.observation.type === 'member' && value.observation.state.status === 'observed' && value.observation.state.session.updatedAt === 2)).toBe(true))
  expect(f.renderer.listenerCount('spaceMounts:sessionsEvent')).toBe(1)
  f.routes.set('saved-b', { client: { ...carrier } }); await original.d.put(sid, 3)
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'error', error: expect.objectContaining({ code: 'RUNTIME_OWNER_MISMATCH' }) })))
  expect(events.some(value => value.type === 'observation' && value.observation.type === 'member' && value.observation.state.status === 'observed' && value.observation.state.session.updatedAt === 3)).toBe(false)
  await vi.waitFor(() => expect(f.renderer.listenerCount('spaceMounts:sessionsEvent')).toBe(0))
  expect(await original.d.core.readAgentSession(sid)).not.toBeNull()
  abort.abort()
})

it('an unavailable original Host-choice catalogue preserves readable projects and never substitutes the observer configuration', async () => {
  const f = await spaceMountFixture(cleanup), b = f.cores[1]!
  const { writeFile } = await import('node:fs/promises')
  await writeFile(b.configurationPath, JSON.stringify({ workspaces:[b.workspace], hosts:[{id:'broken-original'}] }))
  const resources = await f.api.call('resources', { hostId:b.id })
  expect(resources.workspaces).toMatchObject([{workspaceId:b.workspace.id}])
  expect(JSON.stringify(resources)).not.toContain('local-original-remote')
  const saved = await f.api.call('register', {hostId:b.id,registration:{runtimeId:b.identity.runtimeId,workspaceId:b.workspace.id,expectedResource:{hostId:'local',workspacePath:b.workspace.path,projectRootPath:b.workspace.path}}})
  expect((await f.api.call('snapshot',{hostId:b.id,reference:saved.reference})).scope.zones).toMatchObject([{workspaceId:b.workspace.id}])
  await expect(f.api.call('hostChoices',{hostId:b.id,reference:saved.reference})).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'})
})

it('a pending foreign Agent-choice read cannot gate the original project list or the default source Agent path', async () => {
  const f = await spaceMountFixture(cleanup), b = f.cores[1]!
  const saved = await b.rpc.call('space.folder.register',{runtimeId:b.identity.runtimeId,workspaceId:b.workspace.id,expectedResource:{hostId:'local',workspacePath:b.workspace.path,projectRootPath:b.workspace.path}})
  let release!: () => void
  b.hostChoiceReads.wait = new Promise<void>(yes => { release = yes })
  const choices = f.api.call('hostChoices',{hostId:b.id,reference:saved.reference})
  let resources: Awaited<ReturnType<typeof f.api.call<'resources'>>> | undefined
  let pending: Promise<unknown> | undefined
  try {
    await vi.waitFor(() => expect(b.hostChoiceReads.calls).toBe(1))
    pending = f.api.call('resources',{hostId:b.id}).then(value => { resources = value })
    await vi.waitFor(() => expect(resources?.workspaces,'only the optional Agent choices are pending').toMatchObject([{workspaceId:b.workspace.id}]),{timeout:1000})
    expect(b.hostChoiceReads.calls).toBe(1)
    expect((await f.api.call('snapshot',{hostId:b.id,reference:saved.reference})).scope.space?.spaceId).toBe(saved.reference.spaceId)
  } finally { release(); await choices; await pending }
})


async function mountedMemberFixture() {
  const { createSpaceSessionsFixture } = await import('../../../packages/core/test/helpers/space-session-fixture')
  const { DEFAULT_CONFIG } = await import('../src/main/config-store')
  const { spaceMountTransport } = await import('./helpers/space-mount-fixture')
  const f = await createSpaceSessionsFixture(cleanup), sid = 'same-member-sid'
  await f.b.put(sid); const session = await f.d.put(sid), admission = await f.admit('D-in-B', f.d.owner.runtimeId, sid, 'original-member-window-op')
  const carrier = { forwardRpc: f.b.rpc.call.bind(f.b.rpc), subscribeRpc: f.b.rpc.subscribe.bind(f.b.rpc) }
  const store = (f.d.core as unknown as { store: import('../../../packages/core/src/agent-session-store').AgentMuxMemoryAgentSessionStore }).store
  const { RuntimeController } = await import('../src/main/runtime-controller')
  const runtime = new RuntimeController(store, async () => { throw new Error('Unexpected Host connection') })
  const hostId = 'original-b-carrier'
  const input = { hostId, target: { kind: 'conversation' as const, reference: f.reference, regionId: admission.address.regionId,
    runtimeId: f.d.owner.runtimeId, agentSessionId: sid, expectedAdmission: { kind: 'creation' as const, operationId: admission.requestId } } }
  const main = spaceMountTransport(cleanup, [{ id: hostId, carrier }], structuredClone(DEFAULT_CONFIG), runtime)
  const events: import('../src/shared/space-mount').SpaceMountMemberEvent[] = []
  const opened = vi.spyOn(main.runtime, 'openMountedSpaceMember')
  const surface = await main.api.member({ hostId: 'original-b-carrier', target: { reference: f.reference, regionId: admission.address.regionId,
    runtimeId: f.d.owner.runtimeId, agentSessionId: sid, expectedRun: session.run } }, event => events.push(event))
  const sourceSurface: import('../src/shared/space-mount').SpaceMountMemberSurface = await opened.mock.results[0]!.value
  const close = async () => { surface.dispose(); await sourceSurface.dispose() }
  cleanup.push(close)
  return { f, sid, session, admission, main, carrier, surface, sourceSurface, store, events, close, input }
}

it.each(['swap', 'commit', 'cancelled member', 'disconnected', 'restarted'])('invalidates only the original conversation reader once when its configured carrier is replaced (%s)', async mode => {
  const replacing = mode === 'commit' || mode === 'cancelled member'
  const { f, sid, session, input, main, carrier, surface, events } = await mountedMemberFixture()
  const { hostId } = input
  const views = f.d.core['conversationReadState']['views']
  const nextCarrier = { ...carrier, onEvent: () => () => {} }
  const owner = { ...f.b.owner }
  Object.assign(carrier, { runtimeOwnerIdentity: () => ({ ...owner }) })
  const peer = await f.d.core.readAgentConversation({ hostId: 'local', agentSessionId: sid })
  const release = vi.spyOn(f.d.core, 'releaseConversationView')
  const notices: import('../src/shared/space-mount').SpaceMountMemberEvent[] = []
  const reader = await main.api.reading(input, event => notices.push(event))
  cleanup.push(() => reader.dispose())
  const watches = vi.spyOn(f.d.core, 'observeConversation')
  const other = vi.spyOn(f.b.core, 'readAgentConversation')
  const raw = f.d.core.readAgentConversation.bind(f.d.core)
  const original = vi.spyOn(f.d.core, 'readAgentConversation')
  const read = () => reader.call('conversationRead', { input: { limit: 1 } })
  const failure = { code: 'RUNTIME_OWNER_MISMATCH' }
  const ended = (items: typeof notices) => items.filter(event => event.type === 'error')
  // A temporary configuration reservation rejects a call without replacing its client.
  const reservations = Reflect.get(main.runtime, 'hostReconfigurationReservations') as Set<string>
  vi.spyOn(reservations, 'has').mockReturnValueOnce(true)
  await expect(read()).rejects.toMatchObject(failure)
  expect(ended(notices)).toEqual([])
  const page = await read()
  expect([...views.keys()]).toEqual([peer.window.id, page.window.id])
  await expect(reader.call('conversationWatch', { readerId: mintObjectId(), view: page.window.view! })).resolves.toMatchObject({ agentSessionId: sid })
  const watch = await watches.mock.results[0]!.value
  expect(watch.closed.aborted).toBe(false)
  const host = main.routes.get(hostId)!
  const freshCalls = vi.spyOn(nextCarrier, 'forwardRpc')
  const oldCalls = vi.spyOn(host.client, 'forwardRpc')
  const warnings = vi.spyOn(console, 'warn')
  const dispose = vi.fn(async () => [...views.keys()])
  if (replacing) {
    // A Run-bound member can share this carrier without granting the pure
    // reader ownership of its Terminal or independent observation.
    const full = await surface.call('conversationRead', { input: {} })
    await surface.call('conversationWatch', { readerId: mintObjectId() })
    const independent = await watches.mock.results[1]!.value
    const executionHost = { dispose: vi.fn(async () => {}) }
    Object.assign(host, { unsubscribe: () => {}, executionHost })
    Object.assign(carrier, { dispose })
    const late = holdSourceReply<Awaited<ReturnType<typeof raw>>>()
    original.mockImplementationOnce(async (...args) => late.hold(await raw(...args)))
    const cancellation = new AbortController()
    const pending = expect(mode === 'cancelled member'
      ? surface.call('conversationRead', { input: {} }, cancellation.signal) : read()).rejects.toThrow()
    const issued = await late.minted
    oldCalls.mockClear()
    try {
      if (mode === 'cancelled member') {
        cancellation.abort()
        await pending
      }
      main.runtime.commit({ hosts: [{ id: hostId, client: nextCarrier as never, executionHost: {} as never, config: {} as never }],
        removedHostIds: [], reservedHostIds: [hostId], hostSignatures: new Map() })
      expect(ended(notices)).toHaveLength(1)
      expect(executionHost.dispose).toHaveBeenCalledOnce()
      await vi.waitFor(() => expect(watch.closed.aborted).toBe(true))
      await vi.waitFor(() => expect([...views.keys()]).toEqual([peer.window.id, issued.window.id]))
      expect(views.has(full.window.id)).toBe(false)
      expect(independent.closed.aborted).toBe(false)
      expect(dispose).not.toHaveBeenCalled()
      expect(views.has(issued.window.id)).toBe(true)
    } finally { late.resume(); await pending }
  } else {
    if (mode === 'restarted') owner.ownerInstanceId = mintObjectId()
    if (mode === 'disconnected') Object.assign(carrier, { remoteTransportObservation: () => ({ state: 'disconnected' }) })
    main.routes.set(hostId, { client: nextCarrier, historyObservationDisposers: new Set() })
  }
  const stale = await Promise.allSettled([read(), reader.call('conversationWatch', { readerId: mintObjectId() }),
    reader.call('conversationRelease', { viewId: peer.window.id })])
  expect(stale.map(result => result.status)).toEqual(['rejected', 'rejected', 'rejected'])
  expect(ended(notices)).toEqual([expect.objectContaining({ error: expect.objectContaining(failure) })])
  await vi.waitFor(() => expect(watch.closed.aborted).toBe(true))
  await vi.waitFor(() => expect(host.historyObservationDisposers?.size).toBe(0))
  expect(freshCalls).not.toHaveBeenCalled()
  if (mode === 'disconnected' || mode === 'restarted') {
    expect(oldCalls).not.toHaveBeenCalled()
    expect(release).not.toHaveBeenCalled()
    expect([...views.keys()]).toEqual([peer.window.id, page.window.id])
    expect(warnings).toHaveBeenCalledWith(expect.anything(), expect.objectContaining(mode === 'disconnected' ? { code: 'CONTROL_UNAVAILABLE' } : failure))
    await f.d.core.releaseConversationView({ hostId: 'local', agentSessionId: sid, view: page.window.view! })
  } else {
    const count = replacing ? 3 : 1
    expect(oldCalls).toHaveBeenCalledTimes(count)
    for (const call of oldCalls.mock.calls) expect(call[3]).toEqual({ runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId })
    expect(release).toHaveBeenCalledTimes(count)
    expect([...views.keys()]).toEqual([peer.window.id])
    if (replacing) {
      expect(dispose).toHaveBeenCalledOnce()
      await expect(dispose.mock.results[0]!.value).resolves.toEqual([peer.window.id])
    }
  }
  await expect(surface.call('read', {})).rejects.toMatchObject(failure)
  expect(ended(events)).toEqual([])
  const next = await main.api.reading(input, () => {})
  cleanup.push(() => next.dispose())
  const resumed = await next.call('conversationRead', { input: { limit: 1 } })
  expect(resumed.agentSessionId).toBe(sid)
  expect([...views.keys()]).toEqual([peer.window.id, resumed.window.id])
  next.dispose()
  await vi.waitFor(() => expect([...views.keys()]).toEqual([peer.window.id]))
  await f.d.core.releaseConversationView({ hostId: 'local', agentSessionId: sid, view: peer.window.view! })
  expect(views.size).toBe(0)
  expect(original).toHaveBeenCalledTimes(replacing ? 4 : 2)
  expect(other).not.toHaveBeenCalled()
  expect((await f.d.core.readAgentSession(sid))!.run).toEqual(session.run)
})

it.each([false, true])('keeps each original window on the carrier generation that read it (prior page %s)', async prior => {
  const { f, sid, main, input, carrier } = await mountedMemberFixture()
  const host = main.routes.get(input.hostId)!
  Object.assign(carrier, { runtimeOwnerIdentity: () => ({ ...f.b.owner }) })
  const reader = await main.api.reading(input, () => {})
  const read = () => reader.call('conversationRead', { input: { limit: 1 } })
  const previous = prior ? await read() : undefined
  const continuing = prior ? await read() : undefined
  const views = f.d.core['conversationReadState']['views']
  const old = f.b.owner.ownerInstanceId
  await f.b.disconnect()
  await f.b.reconnect()
  expect(f.b.owner.ownerInstanceId).not.toBe(old)
  const forwarded = vi.spyOn(host.client, 'forwardRpc')
  const page = await read()
  if (continuing) {
    // Returning any page uses the latest reference for this exact window,
    // including a new receipt for the same window after reconnection.
    const releases = vi.spyOn(f.d.core, 'releaseConversationView')
    for (const original of [page, continuing]) {
      const { view, checkpoint, id } = original.window
      const revision = await reader.call('conversationChanges', { input: { view: view!, checkpoint } })
      expect(revision.window.id).toBe(id)
      expect(revision.window.view).not.toBe(view)
      await expect(reader.call('conversationRelease', { viewId: id })).resolves.toMatchObject({ viewId: id, released: true })
      expect(releases).toHaveBeenLastCalledWith(expect.objectContaining({ view: revision.window.view }))
    }
  }
  const warnings = vi.spyOn(console, 'warn')
  reader.dispose()
  await vi.waitFor(() => expect(host.historyObservationDisposers?.size).toBe(0))
  expect(views.has(page.window.id)).toBe(false)
  // The independent full member may refresh its Session on the same carrier.
  const invocations = forwarded.mock.calls.flatMap(([method, params, , fence]) => {
    if (method !== 'space.member.call') return []
    const { call, target } = params as import('@agentmux/core/space-member').SpaceMemberParams['space.member.call']
    return 'kind' in target && target.kind === 'conversation' && call.method === 'runtime.invoke'
      ? [[call.params.invocation.method, fence]] : []
  })
  const changed = ['readConversationChanges', 'releaseConversationView']
  const expected = ['readAgentConversation', ...(prior ? [...changed, ...changed] : ['releaseConversationView'])]
  expect(invocations).toEqual(expected.map(method => [method, { runtimeId: f.b.owner.runtimeId, ownerInstanceId: f.b.owner.ownerInstanceId }]))
  if (previous) {
    expect(views.has(previous.window.id)).toBe(true)
    expect(warnings).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ code: 'RUNTIME_OWNER_MISMATCH' }))
    await f.d.core.releaseConversationView({ hostId: 'local', agentSessionId: sid, view: previous.window.view! })
  }
  expect(views.size).toBe(0)
})

it('rejects an original reader whose carrier retired during the opening', async () => {
  const { main, input, carrier } = await mountedMemberFixture()
  const host = main.routes.get(input.hostId)!
  const dispose = vi.fn(async () => {})
  Object.assign(carrier, { dispose })
  Object.assign(host, { unsubscribe() {}, executionHost: { dispose: async () => {} } })
  const listener = vi.fn()
  const opening = main.runtime.openMountedSpaceMember(input, {} as never, listener, new AbortController().signal)
  main.runtime.commit({ hosts: [], removedHostIds: [input.hostId], reservedHostIds: [input.hostId], hostSignatures: new Map() })
  await expect(opening).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  expect(dispose).toHaveBeenCalledOnce()
  expect(host.historyObservationDisposers?.size).toBe(0)
  expect(listener).toHaveBeenCalledOnce()
})

it.each([false, true])('does not reconnect a known disconnected original carrier to close a reader (restored %s)', async restored => {
  const { f, sid, main, input, carrier } = await mountedMemberFixture()
  Object.assign(carrier, { runtimeOwnerIdentity: () => ({ ...f.b.owner }) })
  const reader = await main.api.reading(input, () => {})
  const page = await reader.call('conversationRead', { input: { limit: 1 } })
  let connected = false
  Object.assign(carrier, { remoteTransportObservation: () => ({ state: connected ? 'connected' : 'disconnected' }) })
  const requests = vi.spyOn(carrier, 'forwardRpc'), warnings = vi.spyOn(console, 'warn')
  if (restored) {
    await expect(reader.call('conversationRelease', { viewId: page.window.id })).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    expect(requests).not.toHaveBeenCalled()
    connected = true
  }
  reader.dispose()
  await vi.waitFor(() => expect(main.routes.get(input.hostId)?.historyObservationDisposers?.size).toBe(0))
  expect(requests).toHaveBeenCalledTimes(restored ? 1 : 0)
  expect(f.d.core['conversationReadState']['views'].has(page.window.id)).toBe(!restored)
  expect(warnings).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ code: 'CONTROL_UNAVAILABLE' }))
  if (!restored) await f.d.core.releaseConversationView({ hostId: 'local', agentSessionId: sid, view: page.window.view! })
})

it.each(['viewId', 'sourceHostId'] as const)('only accepts its issued reading window and the matching release %s', async key => {
  const { f, main, input, surface, close } = await mountedMemberFixture()
  const peer = await main.api.reading(input, () => {})
  cleanup.push(() => peer.dispose())
  const original = await surface.call('conversationRead', { input: { limit: 1 } })
  const other = await peer.call('conversationRead', { input: { limit: 1 } })
  const views = f.d.core['conversationReadState']['views']
  const release = f.d.core.releaseConversationView.bind(f.d.core)
  const calls = vi.spyOn(f.d.core, 'releaseConversationView').mockImplementationOnce(async request => ({
    ...await release(request), [key]: key === 'viewId' ? other.window.id : 'another-source'
  }))
  await expect(surface.call('conversationRelease', { viewId: other.window.id })).rejects.toMatchObject({ code: 'SPACE_MEMBER_TARGET_MISMATCH' })
  expect(calls).not.toHaveBeenCalled()
  await expect(surface.call('conversationRelease', { viewId: original.window.id })).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  await close()
  expect(calls).toHaveBeenCalledOnce()
  expect([...views.keys()]).toEqual([other.window.id])
  await expect(peer.call('conversationRelease', { viewId: other.window.id })).resolves.toMatchObject({ viewId: other.window.id, released: true })
  expect(views.size).toBe(0)
})

it.each(['quit', 'explicit', 'lost ACK'])('releases independent member windows without waiting on an unconfirmed receipt (%s)', async mode => {
  const { f, main, input, carrier, surface, sourceSurface } = await mountedMemberFixture()
  const views = f.d.core['conversationReadState']['views']
  const dispose = vi.fn(() => f.b.rpc.dispose())
  Object.assign(carrier, { dispose })
  Object.assign(main.routes.get(input.hostId)!, { unsubscribe() {}, executionHost: { dispose: async () => {} } })
  const reader = mode === 'quit' ? await main.api.reading(input, () => {}) : surface
  const page = await reader.call('conversationRead', { input: { limit: 1 } })
  let accepted = page
  if (mode !== 'quit') {
    await reader.call('conversationRead', { input: { limit: 1 } })
    const update = (window: typeof page.window) => reader.call('conversationChanges', { input: { view: window.view!, checkpoint: window.checkpoint } })
    accepted = await update(page.window)
    const newest = await update(accepted.window)
    expect(newest.window.id).toBe(page.window.id)
    expect(new Set([page, accepted, newest].map(value => value.window.view)).size).toBe(3)
  }
  const raw = f.d.core.releaseConversationView.bind(f.d.core)
  const late = holdSourceReply<Awaited<ReturnType<typeof raw>>>()
  const releases = vi.spyOn(f.d.core, 'releaseConversationView').mockImplementationOnce(async (...args) => {
    const result = await late.hold(await raw(...args))
    if (mode === 'lost ACK') throw new Error('Original release receipt lost')
    return result
  })
  const warnings = vi.spyOn(console, 'warn')
  const request = new AbortController()
  const returning = mode === 'quit' ? undefined : reader.call('conversationRelease', { viewId: accepted.window.id }, request.signal)
  const explicit = !returning ? reader.dispose() : mode === 'lost ACK' ? expect(returning).rejects.toThrow()
    : expect(returning).resolves.toMatchObject({ viewId: page.window.id, released: true })
  expect((await late.minted).viewId).toBe(page.window.id)
  request.abort()
  const closing = mode === 'quit' ? main.runtime.dispose() : sourceSurface.dispose()
  try {
    if (mode === 'quit') {
      await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
      await closing
      await vi.waitFor(() => expect(warnings).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ code: 'CONTROL_CANCELLED' })))
    } else await vi.waitFor(() => expect(views.size).toBe(0))
  } finally { late.resume(); await Promise.all([explicit, closing]) }
  if (mode === 'lost ACK') expect(warnings).toHaveBeenCalledWith(expect.anything(), expect.any(Error))
  expect(releases).toHaveBeenCalledTimes(mode === 'quit' ? 1 : 2)
  expect(views.size).toBe(0)
})

it.each([
  ['new', false], ['borrowed', false], ['new', true], ['borrowed', true]
] as const)('cancels a %s conversation window before D replies through B (close reader immediately %s)', async (mode, closing) => {
  const { f, sid, main, input, surface, store } = await mountedMemberFixture()
  await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: { id: 'original-reply', agentSessionId: sid,
    kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Retained result', content: 'Original D body', createdAt: 1, updatedAt: 1 } })
  const reader = await main.api.reading(input, () => {})
  cleanup.push(() => reader.dispose())
  const warnings = vi.spyOn(console, 'warn')
  const original = await reader.call('conversationRead', { input: {} })
  const peer = await surface.call('conversationRead', { input: {} })
  expect(original.window.id).not.toBe(peer.window.id)
  // On close only the peer remains entitled to use its own window.
  const borrowed = closing ? peer : original
  const raw = f.d.core.readAgentConversation.bind(f.d.core)
  const late = holdSourceReply<Awaited<ReturnType<typeof raw>>>()
  vi.spyOn(f.d.core, 'readAgentConversation').mockImplementationOnce(async (...args) => late.hold(await raw(...args)))
  const controller = new AbortController(), publish = vi.fn()
  const port = sourceConversationPort(reader, sid, new Map(), new AbortController().signal)
  const pending = mode === 'new'
    ? expect(readSourceConversationRecap(port, sid, controller.signal, publish)).rejects.toThrow()
    : reader.call('conversationRead', { input: { cursor: borrowed.window.replay } }, controller.signal).then(
      page => expect(page.window.id).toBe(borrowed.window.id),
      () => expect(controller.signal.aborted).toBe(true))
  const settled = vi.fn()
  void pending.then(settled, settled)
  const issued = await late.minted
  const release = f.d.core.releaseConversationView.bind(f.d.core), returned: string[] = []
  vi.spyOn(f.d.core, 'releaseConversationView').mockImplementation(async request => {
    const receipt = await release(request)
    returned.push(receipt.viewId)
    if (closing && mode === 'new' && receipt.viewId === issued.window.id) throw Error('Late window release ACK lost')
    return receipt
  })
  try {
    if (mode === 'borrowed') expect(issued.window.id).toBe(borrowed.window.id)
    else expect([original.window.id, peer.window.id]).not.toContain(issued.window.id)
    controller.abort()
    if (closing) reader.dispose()
    // The peer traverses the same two Unix RPC connections after the cancel, while D still holds the reply.
    await expect(surface.call('conversationRead', { input: { cursor: peer.window.replay } })).resolves.toMatchObject({ window: { id: peer.window.id } })
    if (closing) await expect(reader.call('conversationCheckpoint', { input: {} })).rejects.toThrow()
    await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce())
  } finally { late.resume() }
  await pending
  expect(publish).not.toHaveBeenCalled()
  async function resumeOriginal(holder: typeof reader, page: typeof original) {
    const replay = await holder.call('conversationRead', { input: { cursor: page.window.replay } })
    expect(replay.window.id).toBe(page.window.id)
    expect(JSON.stringify(replay.items)).toContain('Original D body')
    await expect(holder.call('conversationRelease', { viewId: page.window.id })).resolves.toMatchObject({ viewId: page.window.id, released: true })
  }
  if (!closing) await resumeOriginal(reader, original)
  await resumeOriginal(surface, peer)
  if (mode === 'new') {
    await vi.waitFor(async () => {
      const status = await raw({ hostId: 'local', agentSessionId: sid, cursor: issued.window.replay, processDetails: 'deferred' })
        .then(() => 'still readable', error => error.code)
      expect(status).toBe('AGENT_CONVERSATION_VIEW_EXPIRED')
    })
  }
  if (closing && mode === 'new') {
    await vi.waitFor(() => expect(warnings).toHaveBeenCalledWith('[space-member] Late conversation view return unconfirmed', sid, expect.any(String)))
  }
  const expected = [original.window.id, peer.window.id]
  if (mode === 'new') expected.push(issued.window.id)
  await vi.waitFor(() => expect([...returned].sort()).toEqual(expected.sort()))
})

it.each(['Source', 'Main', 'Renderer'])('releases the exact cancelled conversation view at the %s reply boundary without publishing its body', async boundary => {
  const { f, sid, main, carrier, surface, sourceSurface, store, close } = await mountedMemberFixture()
  await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: { id: 'original-reply', agentSessionId: sid,
    kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Retained result', content: 'Original body', createdAt: 1, updatedAt: 1 } })
  const release = vi.spyOn(f.d.core, 'releaseConversationView')
  const peer = await surface.call('conversationRead', { input: {} })
  const read = vi.spyOn(f.d.core, 'readAgentConversation')
  const controller = new AbortController(), lifetime = new AbortController()
  const port = sourceConversationPort(surface, sid, new Map(), lifetime.signal)
  if (boundary === 'Source') {
    const forward = carrier.forwardRpc
    carrier.forwardRpc = async (method, params, context) => {
      const result = await forward(method, params, context)
      if (method === 'space.member.call') controller.abort()
      return result
    }
  } else if (boundary === 'Main') {
    const owner = sourceSurface.call.bind(sourceSurface)
    sourceSurface.call = async (method, input, signal) => {
      const result = await owner(method, input, signal)
      if (method === 'conversationRead') controller.abort()
      return result
    }
  } else {
    const invoke = main.handlers.get('spaceMounts:memberCall')!
    main.handlers.set('spaceMounts:memberCall', async (event, ...args) => {
      const result = await invoke(event, ...args)
      if (args[2] === 'conversationRead') controller.abort()
      return result
    })
  }
  const publish = vi.fn()
  await expect(readSourceConversationRecap(port, sid, controller.signal, publish)).rejects.toThrow()
  expect(read).toHaveBeenCalledOnce()
  const issued = (await read.mock.results[0]!.value).window.id
  expect(issued).not.toBe(peer.window.id)
  expect(publish).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(release).toHaveBeenCalledOnce())
  await expect(Promise.all(release.mock.results.map(result => result.value))).resolves.toEqual([
    expect.objectContaining({ agentSessionId: sid, viewId: issued, released: true })
  ])
  await expect(surface.call('conversationRelease', { viewId: peer.window.id })).resolves.toMatchObject({ viewId: peer.window.id, released: true })
  await close()
  expect(release).toHaveBeenCalledTimes(2)
})

it('closes a cancelled conversation watch whose Main reply was already sent while a peer stays live', async () => {
  const { f, sid, main, surface, close } = await mountedMemberFixture()
  const watches = vi.spyOn(f.d.core, 'observeConversation')
  const controller = new AbortController(), lifetime = new AbortController()
  const port = sourceConversationPort(surface, sid, new Map(), lifetime.signal)
  const reference = { hostId: 'local', agentSessionId: sid }
  const peer = await port.observeConversation(reference, () => {})
  const invoke = main.handlers.get('spaceMounts:memberCall')!
  main.handlers.set('spaceMounts:memberCall', async (event, ...args) => {
    const result = await invoke(event, ...args)
    if (args[2] === 'conversationWatch') controller.abort()
    return result
  })
  await expect(port.observeConversation(reference, () => {}, { signal: controller.signal })).rejects.toThrow()
  const [original, cancelled] = await Promise.all(watches.mock.results.map(result => result.value))
  await vi.waitFor(() => expect(cancelled.closed.aborted).toBe(true))
  expect(original.closed.aborted).toBe(false)
  peer.dispose()
  await vi.waitFor(() => expect(original.closed.aborted).toBe(true))
  await close()
})

it('the original member Core SDK reaches fixed trusted Main IPC and the scoped presenter without putting a foreign SID in A', async () => {
  const { f, sid, session, main, carrier, surface, store, events } = await mountedMemberFixture()
  const write = vi.spyOn(f.d.core, 'writeAgent').mockResolvedValue({ runId: session.run.runId, appliedByteRange: { startByte: 0, endByte: 4 }, acceptedThroughByte: 4 })
  const snapshot = await surface.call('read', {})
  expect(snapshot).toMatchObject({ id: surface.initial.id, hostId: surface.initial.hostId, workspacePath: session.workspacePath,
    control: { kind: 'agent', hostId: surface.initial.hostId, agentSessionId: sid, run: session.run } })
  expect(snapshot.id).not.toBe(sid); expect(snapshot.hostId).not.toBe('local'); expect(snapshot.hostId).not.toBe('D-in-B')
  await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: { id: 'source-result', agentSessionId: sid,
    kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Original result', content: 'Original D work remains source-qualified', createdAt: 1, updatedAt: 1 } })
  const observerConversation = vi.spyOn(f.b.core, 'readAgentConversation').mockRejectedValue(Error('Never read the source-local same-SID conversation'))
  const released = vi.spyOn(f.d.core, 'releaseConversationView')
  const conversation = await surface.call('conversationRead', { input: { limit: 3, processDetails: 'deferred' } })
  expect(conversation.agentSessionId).toBe(sid); expect(JSON.stringify(conversation)).toContain('Original D work remains source-qualified')
  expect(conversation.agentSessionId).not.toBe(surface.initial.id); expect(observerConversation).not.toHaveBeenCalled()
  await expect(surface.call('conversationRead', { input: { agentSessionId: 'another-sid' } } as never)).rejects.toMatchObject({ code: 'SPACE_MEMBER_TARGET_MISMATCH' })
  const cut = await surface.call('conversationCheckpoint', { input: {} })
  const changes = await surface.call('conversationChanges', { input: { checkpoint: cut.checkpoint, view: conversation.window.view!, processDetails: 'deferred' } })
  expect(changes.window.id).toBe(conversation.window.id)
  const originalWatches = vi.spyOn(f.d.core, 'observeConversation')
  const one = await surface.call('conversationWatch', { readerId: mintObjectId(), view: conversation.window.view! })
  const two = await surface.call('conversationWatch', { readerId: mintObjectId(), view: conversation.window.view! })
  expect(one).toMatchObject({ agentSessionId: sid }); expect(two.readerId).not.toBe(one.readerId)
  await expect(surface.call('conversationWatch', { readerId: one.readerId })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(originalWatches).toHaveBeenCalledTimes(2)
  const firstHandle = await originalWatches.mock.results[0]!.value, secondHandle = await originalWatches.mock.results[1]!.value
  await surface.call('conversationUnwatch', { readerId: one.readerId })
  await vi.waitFor(() => expect(firstHandle.closed.aborted).toBe(true))
  expect(secondHandle.closed.aborted).toBe(false)
  const update = await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: { id: 'source-followup', agentSessionId: sid,
    kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Original continuation', content: 'Followed original D source', createdAt: 2, updatedAt: 2 } })
  ;(f.d.core as unknown as { publisher: import('../../../packages/core/src/client-event-publisher').AgentMuxClientEventPublisher }).publisher.publishTimeline(update, { source: 'native-hook', observedAt: 2, run: session.run }, 'local')
  await vi.waitFor(() => expect(events.some(event => event.type === 'conversation' && event.readerId === two.readerId && event.observation.kind === 'invalidated')).toBe(true))
  expect(events.some(event => event.type === 'conversation' && event.readerId === one.readerId)).toBe(false)
  await surface.call('conversationUnwatch', { readerId: two.readerId })
  expect(await surface.call('conversationRelease', { viewId: conversation.window.id })).toMatchObject({ agentSessionId: sid, released: true })
  expect(released).toHaveBeenCalledWith(expect.objectContaining({ hostId: 'local', agentSessionId: sid, view: changes.window.view }))
  await surface.call('write', { data: 'ping', source: 'user' }); expect(write).toHaveBeenCalledOnce()
  expect(write.mock.calls[0]?.[0]).toMatchObject({ agentSessionId: sid, expectedRun: session.run, data: 'ping' })
  expect(() => main.handlers.get('spaceMounts:memberCall')!({ ...main.event, senderFrame: { ...main.sender.mainFrame } } as never, 'foreign-call', 'other-view', 'write', { data: 'bad', source: 'user' })).toThrow('Untrusted application')
  main.routes.set('original-b-carrier', { client: { ...carrier } })
  await expect(surface.call('write', { data: 'late', source: 'user' })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  expect(write).toHaveBeenCalledOnce(); expect(await f.d.core.readAgentSession(sid)).toMatchObject({ run: session.run })
})

async function memberConversationFixture() {
  const member = await mountedMemberFixture()
  const { f, sid, store, surface } = member
  const reference = { hostId: 'local', agentSessionId: sid }
  const record = { ...reference, source: { kind: 'captured' as const, recordId: 'long-original' } }
  for (const [i, id] of ['first', 'second', record.source.recordId].entries()) {
    await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: { id, agentSessionId: sid,
      kind: 'assistant_message', source: 'acp', status: 'complete', title: 'Source reply',
      content: id === record.source.recordId ? 'payload'.repeat(15_000) : id, createdAt: i + 1, updatedAt: i + 1 } })
  }
  const release = vi.spyOn(f.d.core, 'releaseConversationView')
  const fragment = () => surface.call('conversationRead', { input: { record, maxBytes: 32768 } })
  return { ...member, reference, release, fragment }
}

function holdSourceReply<T>() {
  let resume!: () => void, captured!: (page: T) => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  const minted = new Promise<T>(resolve => { captured = resolve })
  return { resume, minted, hold: async (page: T) => { captured(page); await gate; return page } }
}

it.each(['explicit', 'close'])('releases each member conversation view once across partial frames and late revisions (%s)', async mode => {
  const { f, surface, close, release, fragment } = await memberConversationFixture()
  const first = await surface.call('conversationRead', { input: { limit: 1, maxBytes: 1048576 } })
  expect(first.window.navigation.older).toEqual(expect.any(String))
  let older = await surface.call('conversationRead', { input: { cursor: first.window.navigation.older!, limit: 1, maxBytes: 1048576 } })
  while (!older.window.complete) {
    expect(older.nextCursor).toEqual(expect.any(String))
    older = await surface.call('conversationRead', { input: { cursor: older.nextCursor!, limit: 1, maxBytes: 1048576 } })
  }
  expect(first.window.view).toEqual(expect.any(String))
  expect(older.window.id).toBe(first.window.id)
  expect(older.window.view).toEqual(expect.any(String))
  expect(older.window.view).not.toBe(first.window.view)
  const partial = await fragment()
  expect(partial.window).toMatchObject({ complete: false, view: null, replay: expect.any(String) })
  expect(partial.window.id).not.toBe(first.window.id)
  const changes = f.d.core.readConversationChanges.bind(f.d.core)
  const late = holdSourceReply<Awaited<ReturnType<typeof changes>>>()
  vi.spyOn(f.d.core, 'readConversationChanges').mockImplementationOnce(async (...args) => late.hold(await changes(...args)))
  const changing = surface.call('conversationChanges', { input: { view: older.window.view!, checkpoint: older.window.checkpoint } })
  const page = await late.minted
  const pending = mode === 'close' ? expect(changing).rejects.toThrow() : changing
  const closing = mode === 'close' ? close() : undefined
  try {
    expect(page.window.id).toBe(first.window.id)
    if (closing) await vi.waitFor(() => expect(f.d.core['conversationReadState']['views'].size).toBe(0))
    else await expect(surface.call('conversationRelease', { viewId: first.window.id })).resolves.toMatchObject({ viewId: first.window.id, released: true })
  } finally { late.resume(); await Promise.all([pending, closing]) }
  if (!closing) await close()
  const receipts = await Promise.all(release.mock.results.map(result => result.value))
  expect(receipts).toHaveLength(2)
  expect(new Map(receipts.map(({ viewId, released }) => [viewId, released]))).toEqual(new Map([[first.window.id, true], [partial.window.id, true]]))
})

it('closes independent member readers before releasing a late first conversation fragment', async () => {
  const { f, sid, surface, reference, close, release, fragment } = await memberConversationFixture()
  const watches = vi.spyOn(f.d.core, 'observeConversation')
  const first = await surface.call('conversationWatch', { readerId: mintObjectId() })
  const second = await surface.call('conversationWatch', { readerId: mintObjectId() })
  expect(first.readerId).not.toBe(second.readerId)
  expect(watches).toHaveBeenCalledTimes(2)
  const a = await watches.mock.results[0]!.value, b = await watches.mock.results[1]!.value
  expect([a.agentSessionId, b.agentSessionId]).toEqual([sid, sid])
  await surface.call('conversationUnwatch', { readerId: first.readerId })
  await vi.waitFor(() => expect(a.closed.aborted).toBe(true))
  expect(b.closed.aborted).toBe(false)

  const read = f.d.core.readAgentConversation.bind(f.d.core)
  const late = holdSourceReply<Awaited<ReturnType<typeof read>>>()
  vi.spyOn(f.d.core, 'readAgentConversation').mockImplementationOnce(async (...args) => late.hold(await read(...args)))
  const reading = fragment()
  const page = await late.minted
  const closed = close()
  const rejected = expect(reading).rejects.toThrow()
  try {
    // A pending fragment holds the transport open. Main must release the
    // remaining reader now, before client teardown could mask a leaked lease.
    await vi.waitFor(() => expect(b.closed.aborted).toBe(true))
  } finally {
    late.resume()
    await Promise.all([closed, rejected])
  }
  expect(page.window).toMatchObject({ complete: false, view: null, replay: expect.any(String) })
  await expect(Promise.all(release.mock.results.map(result => result.value))).resolves.toEqual([
    expect.objectContaining({ ...reference, viewId: page.window.id, released: true }),
  ])
})
