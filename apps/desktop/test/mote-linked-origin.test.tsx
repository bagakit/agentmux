// @vitest-environment happy-dom
import { act } from 'react'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxSpatialStateStore, connectAgentMuxRpc, homeZoneId, type AgentMuxSpatialGraph } from '@agentmux/core'
import type { AgentMuxHostedForwardRpc } from '@agentmux/core/hosted'
import type { MoteDialoguePage } from '@agentmux/core/mote-dialogue'
import type { HostConfig, HostTransportSnapshot } from '../src/shared/contracts'
import { createMoteApp, moteClick, settleMoteApp } from './fixtures/mote-app'
import { moteTopics } from './fixtures/mote-workface'
import { spaceMountTransport } from './helpers/space-mount-fixture'
import { originalSourceRegionProjectionId, originalSourceTabProjectionId } from '../src/renderer/src/lib/original-space-navigation'
import { requestPmoTeamsTopicFloatingOpen, readPmoTeamsTopicFloatingState, updateMoteFloatingPreference } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { linkedMoteConnection, linkedMoteMainPosition, loadLinkedMote } from '../src/renderer/src/lib/linked-motes'
import { parseLinkedMotes } from '../src/renderer/src/lib/linked-mote-contract'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); vi.restoreAllMocks() })
const spaceId = 'collision-space', workspaceId = 'collision-workspace', tabId = 'collision-tab', regionId = 'collision-region'
const zoneId = homeZoneId(spaceId)
const avatarTarget = { workspaceId, topicId: 'collision-topic', objectKey: spaceId }
const avatarImage = { width: 256, height: 256,
  dataUrl: 'data:image/png;base64,' + (await readFile(join(import.meta.dirname, '../resources/avatar-series/mote-silhouettes/klei.png'))).toString('base64') }

async function twoSources() {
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
    const server = new AgentMuxControlServer({ socketPath: join(root, id + '.sock'), spatialState: store,
      coreClients: () => [], snapshot: async () => ({ workspaces: [workspace] }),
      hostedRuntime: () => fake as never,
      moteDialogue: { read } as never, moteAvatars: { call: avatar } as never })
    cleanup.push(() => server.stop()); await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    cleanup.push(() => rpc.dispose())
    const link = await rpc.call('space.link.ensure', { target: { runtimeId: identity.runtimeId, spaceId }, operationId: 'publish-link' })
    const forwardRpc: AgentMuxHostedForwardRpc = (method, params, context, fence) => rpc.call(method, params, { ...context, ...(fence ? { runtimeFence: fence } : {}) })
    const carrier = { forwardRpc, subscribeRpc: rpc.subscribe.bind(rpc) }
    cores.push({ id, host, carrier, link, read, avatar, sessionId })
  }
  const transport = spaceMountTransport(cleanup, cores)
  cores.forEach(core => Object.assign(transport.routes.get(core.id)!, { config: core.host }))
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
