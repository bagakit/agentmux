// @vitest-environment happy-dom
import { act } from 'react'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient, AgentMuxControlServer, AgentMuxFileAgentSessionStore, AgentMuxSpatialStateStore, connectAgentMuxRpc, homeZoneId, type AgentMuxSpatialGraph } from '@agentmux/core'
import type { AgentMuxHostedForwardRpc } from '@agentmux/core/hosted'
import type { HostRouteChoice, HostRouteIdentity } from '@agentmux/core/host-route'
import { linkedMoteGroupMemberId, type MoteGroupSummary } from '@agentmux/core/mote/group'
import type { MoteDialoguePage } from '@agentmux/core/mote-dialogue'
import type { HostConfig, HostTransportSnapshot } from '../src/shared/contracts'
import { createMoteApp, moteClick, settleMoteApp } from './fixtures/mote-app'
import { moteTopics } from './fixtures/mote-workface'
import { spaceMountTransport } from './helpers/space-mount-fixture'
import { originalSourceRegionProjectionId, originalSourceTabProjectionId } from '../src/renderer/src/lib/original-space-navigation'
import { requestMoteGroupFloatingOpen, requestPmoTeamsTopicFloatingOpen, readPmoTeamsTopicFloatingState, updateMoteFloatingPreference } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { linkedMoteConnection, linkedMoteMainPosition, loadLinkedMote } from '../src/renderer/src/lib/linked-motes'
import { parseLinkedMotes } from '../src/renderer/src/lib/linked-mote-contract'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { registerConversationReadIpc } from '../src/main/conversation-read-ipc'
import { createPreloadConversationRead } from '../src/preload/conversation-read'
import { createConversationReadApi } from '../src/renderer/src/lib/conversation-read-api'
import { registerHostRoutesIpc } from '../src/main/host-routes-ipc'
import { createPreloadHostRoutes } from '../src/preload/host-routes'
import { createRendererHostRoutes } from '../src/renderer/src/lib/host-routes-client'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); vi.restoreAllMocks() })
const spaceId = 'collision-space', workspaceId = 'collision-workspace', tabId = 'collision-tab', regionId = 'collision-region'
const zoneId = homeZoneId(spaceId)
const sharedThread = 'same-group-thread-session'
const avatarTarget = { workspaceId, topicId: 'collision-topic', objectKey: spaceId }
const avatarImage = { width: 256, height: 256,
  dataUrl: 'data:image/png;base64,' + (await readFile(join(import.meta.dirname, '../resources/avatar-series/mote-silhouettes/klei.png'))).toString('base64') }

const routeIdentity = (id: string): HostRouteIdentity => ({ runtimeId: id + '-runtime', publicKey: id + '-key', fingerprint: id + '-fingerprint' })
const routeChoice = (id: string, runtime: string): HostRouteChoice => ({ id, agentTarget: { hostId: id, runtimeId: routeIdentity(runtime).runtimeId,
  adoptedRoute: { source: routeIdentity('peer-a'), hops: [{ edgeId: id, target: routeIdentity(runtime) }] } } })

async function twoSources({ groupEvidence = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'mote-linked-sources-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const cores = []
  for (const id of ['peer-a', 'peer-b']) {
    const identity = { runtimeId: id + '-runtime', ownerInstanceId: id + '-instance', protocolVersion: 2, processId: process.pid,
      ctxmux: null, availability: 'connected' as const }
    const host: HostConfig = { kind: 'ssh', id, label: id + ' Base', hostname: id + '.invalid', runtimeId: identity.runtimeId }
    const workspacePath = join(root, id), directoryPath = join(workspacePath, 'mote')
    const sessionId = id + '-original-session'
    const workspace = { workspaceId, hostId: 'local', path: workspacePath, name: id + ' Workspace', kind: 'directory',
      projectId: null, repoPath: null, branch: null }
    const store = new AgentMuxSpatialStateStore(join(root, id + '.json'))
    const graph: AgentMuxSpatialGraph = {
      spaces: [{ spaceId, kind: 'mote', name: '研究搭档', hostId: 'local', projectId: null, directoryPath, topicId: avatarTarget.topicId }],
      zones: [{ zoneId, kind: 'home', workspaceId, directoryPath, branch: null, hostId: 'local' }],
      bindings: [{ zoneId, spaceId }],
      tabs: [{ tabId, zoneId, workspaceId, name: '主对话', regionIds: [regionId] }],
      regions: [{ regionId, tabId, kind: 'agent', agentSessionId: sessionId, creationOperationId: id + '-admitted',
        runId: null, execution: { hostId: 'local', cwd: directoryPath, runtimeId: identity.runtimeId } }],
      layouts: {}, tabLayouts: {}, resources: {}
    }
    await store.commit({ expectedRevision: 0, graph })
    const main = { sessionId, hostId: 'local', displayWorkspaceId: workspaceId, groupId: 'original-group', tabId, regionId }
    const expected = { zoneId, spaceId, expectedResource: { hostId: 'local', workspaceId, workspacePath } }
    const read = vi.fn(async (query: { target: unknown }): Promise<MoteDialoguePage> => {
      expect(query.target).toEqual(expected)
      return { main: { target: expected, identity: { hostId: 'local', moteId: spaceId }, status: 'ready',
        resource: null, documentRevision: 'saved-original', roleRevision: 'current', current: main, issue: null },
      links: [], incarnation: null, throughSequence: 0, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null }
    })
    const fake = { call: async (method: string, params: { expectedRuntimeId?: string }) => {
      expect(method).toBe('runtime.owner.identity')
      if (params.expectedRuntimeId && params.expectedRuntimeId !== identity.runtimeId) throw Error('Another Runtime')
      return { owner: identity }
    }, assertFence: (fence: { runtimeId: string; ownerInstanceId: string } | undefined) => {
      if (fence) expect(fence).toEqual({ runtimeId: identity.runtimeId, ownerInstanceId: identity.ownerInstanceId })
    } }
    const avatar = vi.fn(async (_method: string, input: { target: unknown }) => {
      expect(input.target).toEqual(avatarTarget)
      return { target: avatarTarget, revision: 'sha256:' + 'a'.repeat(64), choice: null, image: avatarImage, issues: [] }
    })
    const choices = vi.fn(async () => ({ identity: routeIdentity(id), actor: { kind: 'user' as const, source: routeIdentity(id), id: 'local' },
      routes: id === 'peer-a' ? [routeChoice('other-runtime', 'other'), routeChoice('primary-device', 'peer-b'), routeChoice('secondary-device', 'peer-b')] : [], observedAt: 1 }))
    const journal = new AgentMuxFileAgentSessionStore(join(root, id + '-sessions.json'))
    const core = new AgentMuxClient({ store: journal })
    cleanup.push(() => core.dispose())
    if (groupEvidence) {
      await journal.compareAndSwap(null, { kind: 'agent', agentSessionId: sharedThread, providerId: 'codex', executorId: 'codex', hostId: 'local',
        workspacePath, run: { runId: id + '-thread-run' }, retiredRuns: [], hookBindingId: id + '-binding', hookToken: id + '-token', createdAt: 1, updatedAt: 1 })
      await core['persistAndPublishTimeline']({ type: 'upsert', agentSessionId: sharedThread, item: { agentSessionId: sharedThread, id: 'shared-record',
        kind: 'assistant_message', source: 'agentmux', title: 'Thread Original', content: 'Original Group Thread on ' + id, status: 'complete', createdAt: 2, updatedAt: 2 } },
        { source: 'agentmux', observedAt: 2 }, 'local')
    }
    const appendCaptured = (content: string) => core['persistAndPublishTimeline']({
      type: 'upsert', agentSessionId: sharedThread, item: { agentSessionId: sharedThread, id: 'isolated-reconnect-record',
        kind: 'assistant_message', source: 'agentmux', title: 'Reconnected original Thread', content, status: 'complete', createdAt: 3, updatedAt: 3 }
    }, { source: 'agentmux', observedAt: 3 }, 'local')
    const readConversation = vi.spyOn(core, 'readAgentConversation')
    const readWatch = vi.spyOn(core, 'observeConversation')
    const releaseView = vi.spyOn(core, 'releaseConversationView')
    const server = new AgentMuxControlServer({ socketPath: join(root, id + '.sock'), spatialState: store,
      coreClients: () => groupEvidence ? [{ hostId: 'local', client: core }] : [], snapshot: async () => ({ workspaces: [workspace] }),
      hostedRuntime: () => fake as never,
      hostRoutes: { choices } as never,
      moteDialogue: { read } as never, moteAvatars: { call: avatar } as never })
    cleanup.push(() => server.stop()); await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    cleanup.push(() => rpc.dispose())
    const link = await rpc.call('space.link.ensure', { target: { runtimeId: identity.runtimeId, spaceId }, operationId: 'publish-link' })
    const forwardRpc: AgentMuxHostedForwardRpc = (method, params, context, fence) => rpc.call(method, params, { ...context, ...(fence ? { runtimeFence: fence } : {}) })
    const carrier = { forwardRpc, subscribeRpc: rpc.subscribe.bind(rpc) }
    cores.push({ id, host, carrier, link, read, avatar, sessionId, path: server.path, choices, appendCaptured, readConversation, readWatch, releaseView })
  }
  const transport = spaceMountTransport(cleanup, cores)
  cores.forEach(core => Object.assign(transport.routes.get(core.id)!, { config: core.host }))
  transport.routes.set('local', transport.routes.get(cores[0]!.id)!)
  return { transport, a: cores[0]!, b: cores[1]! }
}

it('resolves a persisted cross-device Mote through trusted IPC to its exact source despite matching local IDs', async () => {
  const { transport, a, b } = await twoSources()
  const result = await transport.api.call('linkedMote', { hostId: b.id, address: b.link.address })
  expect(result.entry).toMatchObject({ hostId: b.id, reference: b.link.target, name: '研究搭档', baseName: b.host.label })
  expect(parseLinkedMotes(JSON.parse(JSON.stringify([result.entry])))).toEqual([result.entry])
  expect(linkedMoteMainPosition(result)).toMatchObject({ sessionId: b.sessionId, executionRuntimeId: b.link.address.runtimeId })
  expect(a.read).not.toHaveBeenCalled(); expect(b.read).toHaveBeenCalledTimes(1)
  expect(await transport.api.call('linkedMoteAvatar', { hostId: b.id, reference: result.entry.reference, avatar: result.entry.avatar! })).toEqual(avatarImage)
  expect(a.avatar).not.toHaveBeenCalled(); expect(b.avatar).toHaveBeenCalledTimes(1)
  await expect(transport.api.call('linkedMote', { hostId: a.id, address: b.link.address })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  expect(a.read).not.toHaveBeenCalled(); expect(b.read).toHaveBeenCalledTimes(1)
  expect(() => linkedMoteMainPosition({ ...result, current: { ...result.current!, sessionId: a.sessionId } })).toThrow('原主对话的位置仍待确认')
})

it('renders Base availability using only the confirmed carrier and preserves a linked row during failure', async () => {
  const app = createMoteApp()
  cleanup.push(() => app.dispose())
  const { transport, a, b } = await twoSources()
  const source = await transport.api.call('linkedMote', { hostId: b.id, address: b.link.address })
  const config = useAppStore.getState().config!
  const disconnected: HostTransportSnapshot = { state: 'disconnected', transport: 'ssh', fallback: false, establishedAt: 1, observedAt: 2 }
  expect(linkedMoteConnection(source.entry, { ...b.host, runtimeId: a.link.address.runtimeId }, disconnected)).toBe('unconfirmed')
  const { runtimeId: _, ...unpinned } = b.host
  expect(linkedMoteConnection(source.entry, unpinned, { ...disconnected, runtimeId: b.link.address.runtimeId })).toBe('disconnected')
  expect(linkedMoteConnection(source.entry, unpinned, disconnected)).toBe('unconfirmed')
  useAppStore.setState({ config: { ...config, hosts: [...config.hosts, a.host, b.host] }, hostTransports: { [b.id]: disconnected } })
  updateMoteFloatingPreference(() => ({ linkedMotes: [] }))
  const reader = vi.spyOn(api.spaceMounts, 'call').mockImplementation(transport.api.call)
  await app.mount()
  await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[0]!.id }))
  await settleMoteApp()
  const link = app.panel().querySelector<HTMLButtonElement>('[aria-label="链接其他设备上的 Mote"]')!
  await moteClick(link)
  const editor = document.querySelector<HTMLInputElement>('.linked-mote-dialog input')!
  await act(async () => {
    const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    value.call(editor, b.link.url); editor.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await moteClick(document.querySelector<HTMLButtonElement>('.linked-mote-dialog [type="submit"]')!)
  await vi.waitFor(() => expect(readPmoTeamsTopicFloatingState()?.linkedMotes).toEqual([source.entry]))
  const row = app.panel().querySelector<HTMLElement>('[data-linked-mote]')!
  expect(row.querySelector('[data-base-connection]')?.getAttribute('data-base-connection')).toBe('disconnected')
  expect(row.textContent).toContain('设备离线')
  await act(async () => {
    row.querySelector('button')!.focus()
    row.querySelector('[data-base-connection]')!.dispatchEvent(new MouseEvent('mouseenter'))
  })
  await vi.waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(b.host.label))
  const previousSelection = useAppStore.getState().workbenchSpaceSelection
  reader.mockRejectedValueOnce(Error('原设备连接暂不可用'))
  await moteClick(row.querySelector('button')!)
  expect(row.textContent).toContain('原设备连接暂不可用')
  expect(readPmoTeamsTopicFloatingState()?.linkedMotes).toEqual([source.entry])
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(previousSelection)
  await act(async () => useAppStore.setState({ hostTransports: { [b.id]: { ...disconnected, state: 'connected' } } }))
  await vi.waitFor(() => expect(row.querySelector('img')?.getAttribute('src')).toBe(avatarImage.dataUrl))
  await act(async () => useAppStore.setState({ hostTransports: { [b.id]: disconnected } }))
  expect(row.querySelector('img')?.getAttribute('src')).toBe(avatarImage.dataUrl)
  expect(row.querySelector('[data-base-connection]')?.getAttribute('data-base-connection')).toBe('disconnected')
  await act(async () => useAppStore.setState({ hostTransports: { [b.id]: { ...disconnected, state: 'connected' } } }))
  await moteClick(row.querySelector('button')!)
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ sourceRuntimeId: b.link.address.runtimeId,
    tabId: originalSourceTabProjectionId(source.location, tabId), regionId: originalSourceRegionProjectionId(source.location, regionId) })
  expect(a.read).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.launch).not.toHaveBeenCalled()
  await expect(loadLinkedMote(source.entry, { ...source.entry, reference: { ...source.entry.reference, spaceId: 'other' } })).rejects.toThrow('不同的对象')
  updateMoteFloatingPreference(() => ({ linkedMotes: [] }))
})

const groupBase = (members: MoteGroupSummary['members'] = []): MoteGroupSummary => ({ id: 'linked-source-room', name: '跨设备研究',
  revision: 1, members, avatarMoteIds: [], announcement: null, topic: null, lastMessage: null })
const button = (label: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLButtonElement>('button')]
  .find(node => node.textContent?.trim() === label || node.getAttribute('aria-label') === label)!

async function exposeGroup(group: MoteGroupSummary, transport: Awaited<ReturnType<typeof twoSources>>['transport'], b: Awaited<ReturnType<typeof twoSources>>['b']) {
  const app = createMoteApp({ readAgentConversations: true }); cleanup.push(() => app.dispose())
  const source = await transport.api.call('linkedMote', { hostId: b.id, address: b.link.address })
  const config = useAppStore.getState().config!
  useAppStore.setState({ config: { ...config, hosts: [...config.hosts, b.host] }, hostTransports: {
    [b.id]: { state: 'connected', runtimeId: source.entry.reference.runtimeId, transport: 'ssh', fallback: false, establishedAt: 1, observedAt: 2 }
  } })
  updateMoteFloatingPreference(() => ({ linkedMotes: [source.entry] }))
  cleanup.push(() => act(async () => { updateMoteFloatingPreference(() => ({ linkedMotes: [] })) }))
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(transport.api.call)
  const call = vi.spyOn(api.moteGroup, 'call').mockImplementation(async (method, input) => {
    if (method === 'space.mote.group.list') return { groups: [group], nextBeforeSequence: null } as never
    if (method === 'space.mote.group.inspect') return { group, messages: [], nextBeforeSequence: null, viewerId: 'local' } as never
    if (method === 'space.mote.group.members.add' && 'members' in input) {
      group = { ...group, revision: group.revision + 1, members: [...group.members,
        { moteId: linkedMoteGroupMemberId(source.entry.reference), reference: source.entry.reference, name: source.entry.name, role: 'member', state: 'active', thread: null }] }
      return { group } as never
    }
    throw Error('Unexpected Group action: ' + method)
  })
  await app.mount()
  await act(async () => requestMoteGroupFloatingOpen(group.id))
  await settleMoteApp()
  return { app, call, source }
}

async function openDisclosure(selector: string, root: ParentNode) {
  const details = root.querySelector<HTMLDetailsElement>(selector)!
  expect(details).not.toBeNull()
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  await settleMoteApp()
  return details
}

it('uses an exact linked Base in the original Group picker', async () => {
  const { transport, a, b } = await twoSources()
  const routes = registerHostRoutesIpc({ handle: (channel, fn) => { transport.handlers.set(channel, (event, ...args) => fn(event, ...args as never)) },
    call: (target, method, input, signal) => transport.runtime.callHostRoute(target, method, input, signal) })
  cleanup.push(routes.dispose)
  const publicRoutes = createRendererHostRoutes(createPreloadHostRoutes(transport.ipc))
  const readRoutes = vi.spyOn(api.hostRoutes, 'call').mockImplementation(publicRoutes.call)
  a.choices.mockRejectedValueOnce(new Error('Saved Base routes temporarily unavailable'))
  const group = groupBase(), { app, call, source } = await exposeGroup(group, transport, b)
  expect(readRoutes).not.toHaveBeenCalled()
  await moteClick(button('群资料', app.panel()))
  const picker = await openDisclosure('.mote-group-settings__invite', app.panel())
  const peer = [...picker.querySelectorAll<HTMLLabelElement>('label')].find(label => label.textContent?.includes(b.host.label))!
  expect(peer.querySelector('[data-base-connection]')?.getAttribute('data-base-connection')).toBe('connected')
  await moteClick(peer.querySelector<HTMLInputElement>('input')!)
  await vi.waitFor(() => expect(picker.textContent).toContain('Saved Base routes temporarily unavailable'))
  expect([...picker.querySelectorAll('input')].some(input => input !== peer.querySelector('input') && !input.disabled)).toBe(true)
  await moteClick(button('重读 Base 路由', picker))
  const route = await vi.waitFor(() => {
    const found = button(source.entry.name + ' 的邀请路由', picker)
    expect(found).toBeDefined(); return found
  })
  const invite = button('邀请成员', picker)
  expect(invite.disabled).toBe(true)
  await moteClick(route)
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"][data-value]')].filter(option => option.closest('.selection-field__menu'))
  expect(options.map(option => option.dataset.value)).toEqual(['primary-device', 'secondary-device'])
  await moteClick(options[1]!)
  await moteClick(invite)
  expect(readRoutes).toHaveBeenCalledWith({ hostId: 'local' }, 'route.choices', {}, expect.any(AbortSignal))
  expect(a.choices).toHaveBeenCalledTimes(2); expect(b.choices).not.toHaveBeenCalled()
  expect(call.mock.calls.filter(([method]) => method === 'space.mote.group.members.add')).toEqual([['space.mote.group.members.add',
    { groupId: group.id, expectedRevision: 1, operationId: expect.any(String), members: [{ reference: b.link.target, routeId: 'secondary-device' }] }]])
  expect(call.mock.calls.some(([method]) => method === 'space.mote.group.create')).toBe(false)
  const member = app.panel().querySelector('.mote-group-settings__member')!
  expect(member.textContent).toContain(source.entry.name)
  expect(member.querySelector('[data-base-connection]')).not.toBeNull()
  await act(async () => useAppStore.setState(state => ({ hostTransports: { ...state.hostTransports, [b.id]: { ...state.hostTransports[b.id]!, state: 'disconnected' } } })))
  expect(member.querySelector('[data-base-connection]')?.getAttribute('data-base-connection')).toBe('disconnected')
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled()
})

it('reads linked Group Threads at their original Runtime', async () => {
  const { transport, a, b } = await twoSources({ groupEvidence: true })
  const ipc = registerConversationReadIpc({ handle: (channel, fn) => { transport.handlers.set(channel, (event, ...args) => fn(event, ...args as never)) },
    connect: () => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: a.path } }),
    connectSource: (source, signal) => transport.runtime.connectOriginalConversation(source, signal) })
  cleanup.push(ipc.dispose)
  const reader = createConversationReadApi(createPreloadConversationRead(transport.ipc))
  const originalPort = vi.spyOn(api.conversation, 'atSource').mockImplementation(reader.atSource)
  vi.spyOn(api.conversation, 'readAgentConversation').mockImplementation(reader.readAgentConversation)
  vi.spyOn(api.conversation, 'readConversationChanges').mockImplementation(reader.readConversationChanges)
  vi.spyOn(api.conversation, 'observeConversation').mockImplementation(reader.observeConversation)
  vi.spyOn(api.conversation, 'releaseConversationView').mockImplementation(reader.releaseConversationView)
  const group = groupBase([{ moteId: linkedMoteGroupMemberId(b.link.target), reference: b.link.target, name: '彼方 Thread',
    role: 'member', state: 'active', thread: { runtimeId: b.link.target.runtimeId, agentSessionId: sharedThread } }])
  const { app } = await exposeGroup(group, transport, b)
  await moteClick(button('Club 成员', app.panel()))
  const views = app.panel().querySelector('.mote-group__conversation-views')!
  await moteClick(button('彼方 Thread', views))
  const thread = app.panel().querySelector('.mote-group__original-thread')!
  expect(thread).not.toBeNull()
  await vi.waitFor(() => expect(a.readConversation.mock.calls.length + b.readConversation.mock.calls.length).toBeGreaterThan(0))
  expect(a.readConversation).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(thread.textContent).toContain('Original Group Thread on peer-b'))
  expect(originalPort).toHaveBeenCalledWith({ hostId: b.id, expectedRuntimeId: b.link.target.runtimeId })
  expect(a.readConversation).not.toHaveBeenCalled()
  expect(thread.textContent).not.toContain('Original Group Thread on peer-a')
  expect(b.readConversation).toHaveBeenCalledWith(expect.objectContaining({ hostId: 'local', agentSessionId: sharedThread }), expect.anything())
  await vi.waitFor(() => expect(b.readWatch).toHaveBeenCalled())
  const wrongSource = reader.atSource({ hostId: a.id, expectedRuntimeId: b.link.target.runtimeId })
  await expect(wrongSource.readAgentConversation({ hostId: 'local', agentSessionId: sharedThread })).rejects.toThrow('Another Runtime')
  expect(a.readConversation).not.toHaveBeenCalled()
  const initialReadingIssue = thread.querySelector('.activity-feed__reading-service')?.textContent
  const originalCarrier = transport.routes.get(b.id)!
  transport.routes.delete(b.id)
  const appended = 'A new captured message from peer-b during loss of its Desktop carrier'
  await b.appendCaptured(appended)
  expect(thread.textContent).not.toContain(appended)
  await moteClick(button('重读原对话', thread))
  await vi.waitFor(() => {
    expect(thread.querySelector('.activity-feed__reading-service')?.textContent).toContain('The original Space Host is not configured')
    expect(button('重读原对话', thread).disabled).toBe(false)
  })
  expect(thread.textContent).toContain('Original Group Thread on peer-b')
  expect(a.readConversation).not.toHaveBeenCalled()
  transport.routes.set(b.id, originalCarrier)
  const readsBeforeReconnect = b.readConversation.mock.calls.length
  await moteClick(button('重读原对话', thread))
  await vi.waitFor(() => expect(b.readConversation.mock.calls.length).toBeGreaterThan(readsBeforeReconnect))
  expect(b.readConversation).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: 'local', agentSessionId: sharedThread }), expect.anything())
  const reconnectedPage = await b.readConversation.mock.results[readsBeforeReconnect]!.value
  expect(JSON.stringify(reconnectedPage)).toContain(appended)
  expect(reconnectedPage.coverage).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: { kind: 'native-unavailable', providerId: 'codex' }, current: 'unavailable' }),
    expect.objectContaining({ source: expect.objectContaining({ kind: 'captured' }), current: 'partial' })
  ]))
  expect(a.readConversation).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(thread.textContent).toContain(appended))
  expect(thread.querySelector('.activity-feed__reading-service')?.textContent).toBe(initialReadingIssue)
  expect(thread.textContent).toContain('Original Group Thread on peer-b')
  const coverageRows = [...thread.querySelectorAll<HTMLElement>('[data-coverage-source]')]
  const nativeLabel = coverageRows.find(row => row.dataset.coverageSource === JSON.stringify({ kind: 'native-unavailable', providerId: 'codex' }))
    ?.querySelector('p')?.textContent
  expect(nativeLabel).toContain('codex · Native source unconfirmed')
  expect(nativeLabel).toContain('Current: unavailable')
  expect(coverageRows.map(row => row.querySelector('p')?.textContent).filter(label => label?.startsWith('Captured history'))).toHaveLength(1)
  expect(a.readConversation).not.toHaveBeenCalled()
  await moteClick(button('群聊', views))
  await vi.waitFor(() => expect(b.releaseView).toHaveBeenCalledWith(expect.objectContaining({ hostId: 'local', agentSessionId: sharedThread })))
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled()
})
