// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { act } from 'react'
import type { SpaceSnapshot } from '@agentmux/core'
import type { MemberConversationEvent, SpaceMountMemberSurface, SpaceMountRecord } from '../src/shared/space-mount'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { agentContextForSession, focusNeutralGroupSummary } from '../src/renderer/src/lib/focus-context'
import { focusMatchesState } from '../src/renderer/src/lib/focus-filters'
import { focusSourceWorkspace, matchingFocusContext, unobservedFocusContext } from '../src/renderer/src/lib/focus-source-model'
import { sourceConversationPort } from '../src/renderer/src/lib/focus-source-conversation'
import type { MountedSpaceRegion } from '../src/renderer/src/lib/space-mount-view'
import { useFocusSources } from '../src/renderer/src/lib/use-focus-sources'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { FocusProjectLanes } from '../src/renderer/src/components/FocusProjectLanes'
import { deriveFocusProjectLanes, focusProjectKey } from '../src/renderer/src/lib/focus-project-lanes'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()

it('reuses the actual ordinary Context only with the original Runtime and canonical SID witness', () => {
  const session = composerSession('presentation-key')
  session.control.agentSessionId = 'original-sid'
  const context = agentContextForSession(session, undefined, 'Original task name', composerConfig.workspaces[0], null)
  expect(matchingFocusContext([context], new Map(), 'runtime-b', 'original-sid')).toBeUndefined()
  expect(matchingFocusContext([context], new Map([['local', 'runtime-a']]), 'runtime-b', 'original-sid')).toBeUndefined()
  expect(matchingFocusContext([context], new Map([['local', 'runtime-b']]), 'runtime-b', 'original-sid')).toBe(context)
  expect(matchingFocusContext([context], new Map([['local', 'runtime-b']]), 'runtime-b', 'presentation-key')).toBeUndefined()
})

it('two access routes preserve one original configured project by exact resource and Runtime, without guessing from cwd', () => {
  const resource = composerConfig.workspaces[0]!, target: SpaceMountRecord = { hostId: 'source-route', reference: { runtimeId: 'runtime-b', spaceId: 'space-b' }, zoneId: 'zone', workspaceId: resource.id }
  const member = { zone: { zoneId: 'zone', workspaceId: resource.id, hostId: 'local', directoryPath: resource.path, kind: 'directory' } } as MountedSpaceRegion
  const snapshot = { scope: { space: { kind: 'folder', name: 'Original project', directoryPath: resource.path } } } as SpaceSnapshot
  expect(focusSourceWorkspace(target, member, snapshot, composerConfig, new Map([['local', 'runtime-b']]))).toBe(resource)
  expect(focusSourceWorkspace(target, member, snapshot, composerConfig, new Map([['local', 'runtime-a']]))?.hostId).toBe(JSON.stringify(['source-host', 'runtime-b', 'local']))
  const local = { ...target, hostId: 'local' }
  expect(focusSourceWorkspace(local, member, snapshot, composerConfig)).not.toBe(resource)
  const changed = { ...member, zone: { ...member.zone!, directoryPath: resource.path + '/different-resource' } }
  expect(focusSourceWorkspace(target, changed, snapshot, composerConfig, new Map([['local', 'runtime-b']]))).not.toBe(resource)
})

it('labels the original project by its witnessed device without changing the selection identity', async () => {
  const resource = composerConfig.workspaces[0]!
  const target: SpaceMountRecord = { hostId: 'carrier', reference: { runtimeId: 'source', spaceId: 'origin' }, zoneId: 'zone', workspaceId: resource.id }
  const config = { ...composerConfig, hosts: [...composerConfig.hosts, { id: 'carrier', kind: 'ssh' as const, label: 'Build machine', hostname: 'farm' }] }
  useAppStore.setState({ config })
  const snapshot = { scope: { space: { kind: 'folder', name: 'Original project', directoryPath: resource.path } } } as SpaceSnapshot
  const access = { identity: { runtimeId: 'source', agentSessionId: 'sid' }, locations: [], open() {}, select() {}, refresh() {} }
  const onSelect = vi.fn()
  async function heading(hostId: string, runtime: string) {
    const member = { zone: { zoneId: 'zone', workspaceId: resource.id, hostId, directoryPath: resource.path, kind: 'directory' } } as MountedSpaceRegion
    const workspace = focusSourceWorkspace(target, member, snapshot, config, new Map([['carrier', runtime]]))
    const context = unobservedFocusContext('source', 'sid', workspace, undefined, undefined, access)
    const lanes = deriveFocusProjectLanes([context], config)
    await dom.render(<FocusProjectLanes lanes={lanes} selectedProjectKey="all" onSelect={onSelect} renderLane={(_, title) => title} />)
    return dom.container.querySelector<HTMLButtonElement>('[data-focus-project-scope-control]')!
  }
  const original = await heading('local', 'source')
  expect(original.textContent).toBe('Original projectRemoteBuild machine')
  await act(async () => original.click())
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(focusProjectKey(JSON.stringify(['source-host', 'source', 'local']), JSON.stringify(['source-workspace', 'source', resource.id])))
  // A changed binding or a different Host in the Source namespace cannot borrow this device.
  expect((await heading('local', 'other')).textContent).toBe('Original projectUnknown')
  expect((await heading('carrier', 'source')).textContent).toBe('Original projectUnknown')
})

it('a source locator without a Run stays an unknown Context and cannot acquire recovery or control', () => {
  const access = { identity: { runtimeId: null, agentSessionId: 'original-sid' }, locations: [], open() {}, select() {}, refresh() {} }
  const context = unobservedFocusContext('', 'original-sid', composerConfig.workspaces[0], undefined, 'Original metadata unavailable', access)
  expect(context.control).toBeUndefined()
  expect(context.runUnobserved).toBe(true)
  expect(focusMatchesState(context, ['unknown'])).toBe(true)
  expect(focusMatchesState(context, ['recovery'])).toBe(false)
  expect(focusNeutralGroupSummary([context])).toMatchObject({ label: 'Activity unknown' })
})

it('the shared conversation port refuses another original target without ever selecting observer-local input', async () => {
  const call = vi.fn(), surface = { call } as unknown as SpaceMountMemberSurface
  const port = sourceConversationPort(surface, 'original-sid', new Map(), new AbortController().signal)
  expect(() => port.readAgentConversation({ hostId: 'local', agentSessionId: 'other-sid' })).toThrow('another original Agent')
  expect(() => port.readAgentConversation({ hostId: 'observer-host', agentSessionId: 'original-sid' })).toThrow('another original Agent')
  expect(call).not.toHaveBeenCalled()
})

it('independent source conversation readers retain separate leases through dismissal and Source closure', async () => {
  const call = vi.fn(async (method: string, { readerId }: { readerId: string }) => method === 'conversationWatch' ? { hostId: 'local', agentSessionId: 'original-sid', sourceHostId: 'local', scope: { sources: [] }, coverage: [], readerId } : undefined)
  const surface = { call } as unknown as SpaceMountMemberSurface, listeners = new Map<string, (event: MemberConversationEvent) => void>(), lifetime = new AbortController()
  const port = sourceConversationPort(surface, 'original-sid', listeners, lifetime.signal), first = vi.fn(), second = vi.fn()
  const a = await port.observeConversation({ hostId: 'local', agentSessionId: 'original-sid' }, first)
  const b = await port.observeConversation({ hostId: 'local', agentSessionId: 'original-sid' }, second)
  const [one, two] = call.mock.calls.map(([, input]) => input.readerId)
  expect(one).not.toBe(two)
  expect(listeners.size).toBe(2)
  const unavailable = { hostId: 'local', agentSessionId: 'original-sid', sourceHostId: 'local', source: { kind: 'captured' }, kind: 'unavailable' } as const
  listeners.get(two!)!(unavailable)
  expect(second).toHaveBeenCalledWith(unavailable)
  expect(b.closed.aborted).toBe(false)
  a.dispose()
  expect(call).toHaveBeenCalledWith('conversationUnwatch', { readerId: one })
  expect(listeners.has(two!)).toBe(true)
  expect(b.closed.aborted).toBe(false)
  lifetime.abort()
  // Main closes the remaining reader with its surface. Never send a late
  // unwatch through a disposed surface or accidentally release the first twice.
  expect(call.mock.calls.filter(([method]) => method === 'conversationUnwatch')).toEqual([
    ['conversationUnwatch', { readerId: one }]
  ])
  expect(listeners.size).toBe(0)
  expect(b.closed.aborted).toBe(true)
})

it('a closed original watch cannot be installed by its late opening receipt', async () => {
  const listeners = new Map<string, (event: MemberConversationEvent) => void>()
  const call = vi.fn(async (method: string, { readerId }: { readerId: string }) => {
    expect(method).toBe('conversationWatch')
    listeners.get(readerId)?.({ kind: 'closed' })
    return { hostId: 'local', agentSessionId: 'original-sid', sourceHostId: 'local', scope: { sources: [] }, coverage: [], readerId }
  })
  const port = sourceConversationPort({ call } as unknown as SpaceMountMemberSurface, 'original-sid', listeners, new AbortController().signal)
  await expect(port.observeConversation({ hostId: 'local', agentSessionId: 'original-sid' }, vi.fn())).rejects.toThrow('observation ended')
  expect(call).toHaveBeenCalledTimes(1)
  expect(listeners.size).toBe(0)
})

it('changing a Host configuration revokes only its old alias witness until the current owner responds', async () => {
  const resource = composerConfig.workspaces[0]!, reference = { runtimeId: 'runtime-b', spaceId: 'original-space' }
  const target: SpaceMountRecord = { hostId: 'local', reference, zoneId: 'original-zone', workspaceId: resource.id }
  const source = { runtimeId: reference.runtimeId, ownerInstanceId: 'source-owner' }, snapshot = { reference, source, revision: 1,
    scope: { space: { spaceId: reference.spaceId, kind: 'folder', name: resource.name, directoryPath: resource.path, hostId: 'local', projectId: null },
      zones: [{ zoneId: target.zoneId, workspaceId: resource.id, hostId: 'local', directoryPath: resource.path, kind: 'directory', branch: null }],
      tabs: [{ tabId: 'original-tab', zoneId: target.zoneId, workspaceId: resource.id, name: null, regionIds: ['original-region'] }],
      regions: [{ tabId: 'original-tab', regionId: 'original-region', kind: 'agent', agentSessionId: 'original-sid', runId: null, execution: { hostId: 'local', cwd: resource.path } }], bindings: [] } } as SpaceSnapshot
  vi.spyOn(api.spaceMounts, 'watch').mockResolvedValue({ initial: snapshot, dispose() {} })
  vi.spyOn(api.spaceMounts, 'sessions').mockResolvedValue({ initial: { reference, source, revision: 1 }, dispose() {} })
  let answer: ((value: { hostId: string; runtimeId: string; workspaces: [] }) => void) | undefined
  const witness = vi.fn()
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input) => {
    if (method === 'agentNameInspect') throw Error('Independent name observation unavailable')
    if (method !== 'resources') throw Error('Unexpected Source request')
    witness(input)
    if (witness.mock.calls.length === 1) return { hostId: 'local', runtimeId: 'runtime-b', workspaces: [] } as never
    return await new Promise<{ hostId: string; runtimeId: string; workspaces: [] }>(resolve => { answer = resolve }) as never
  })
  const member = vi.spyOn(api.spaceMounts, 'member')
  useAppStore.getState().mountSpace(target, false)
  const session = composerSession('original-sid'), context = agentContextForSession(session, undefined, 'Keep original task', resource, null), contexts = [context]
  function Consumer() {
    const value = useFocusSources({ visible: true, contexts, onCloseOriginal: () => {} })
    return <>{value.readers}<output data-aliases>{value.aliases.size}</output><output data-source-contexts>{value.contexts.length}</output></>
  }
  await dom.render(<Consumer />)
  await act(async () => { await vi.waitFor(() => expect(dom.container.querySelector('[data-aliases]')?.textContent).toBe('1')) })
  const before = useAppStore.getState().config!
  await act(async () => { useAppStore.setState({ config: { ...before, hosts: before.hosts.map(host => ({ ...host, label: 'Changed original configuration' })) } }) })
  expect(dom.container.querySelector('[data-aliases]')?.textContent).toBe('0')
  expect(dom.container.querySelector('[data-source-contexts]')?.textContent).toBe('1')
  expect(witness.mock.calls).toEqual([[{ hostId: 'local' }], [{ hostId: 'local' }]])
  await act(async () => { answer!({ hostId: 'local', runtimeId: 'runtime-c', workspaces: [] }) })
  expect(dom.container.querySelector('[data-aliases]')?.textContent).toBe('0')
  expect(context.name).toBe('Keep original task')
  expect(member).not.toHaveBeenCalled()
})
