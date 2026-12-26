// @vitest-environment happy-dom
import { createWorkspaceLayout } from '@agentmux/layout'
import { createSourceNoticeSelector, sourceBindingNotices } from '../src/renderer/src/lib/source-binding-notices'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '../src/renderer/src/store'
import { createSourceBindingLifecycle } from '../src/renderer/src/lib/source-binding-lifecycle'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { originalSourceRegionProjectionId, originalSourceSessionId, originalSourceTabProjectionId, originalSourceWorkspaceId } from '../src/shared/original-source-address'
import { spaceMountKey } from '../src/shared/space-mount'
import { deferred } from './helpers/deferred'

afterEach(() => vi.restoreAllMocks())

function saved(id: string, spaceId = 'space') {
  const target = { reference: { runtimeId: 'peer', spaceId }, hostId: 'mesh-space:private-fixture', zoneId: 'zone', workspaceId: 'original' }
  const source = { reference: target.reference, tabId: 'tab-' + id, zoneId: target.zoneId, workspaceId: target.workspaceId }
  const regionId = 'region-' + id
  const tab = createWorkbenchTab(originalSourceTabProjectionId(source, source.tabId), {
    kind: 'agent', phase: 'attached', workspaceId: originalSourceWorkspaceId(source),
    regionId: originalSourceRegionProjectionId(source, regionId), sessionId: originalSourceSessionId(source, source.tabId, regionId, id),
    source: { ...source, regionId, agentSessionId: id, runId: 'run-' + id }
  })
  return { tab: { ...tab, source }, target, key: spaceMountKey(target.reference) }
}

function fixture(entries = [saved('one')]) {
  let state = { ...useAppStore.getState(), mountedSpaceObservations: {}, mountedSpaceSessions: {},
    tabs: Object.fromEntries(entries.map(({ tab }) => [tab.id, tab])),
    mountedSpaceInputs: Object.fromEntries(entries.map(({ key, target }) => [key, { target, drafts: {} }])) }
  const publish = vi.fn((patch: Pick<ReturnType<typeof useAppStore.getState>, 'mountedSpaceObservations'>) => {
    state = { ...state, ...patch }
  })
  const owner = createSourceBindingLifecycle(() => state, publish)
  const read = vi.spyOn(api.spaceMounts, 'call')
  return { owner, read, publish, entries, get: () => state }
}

it('coalesces a recovery signal racing a failure and reads only the deferred original route', async () => {
  const rows = [saved('one'), saved('two'), saved('other', 'alternate')]
  const f = fixture(rows), first = deferred<never>()
  f.read.mockImplementationOnce(() => first.promise)
    .mockRejectedValueOnce(Object.assign(Error('not authorized'), { code: 'CONTROL_PERMISSION_DENIED' }))
    .mockRejectedValue(Error('offline'))
  const start = f.owner.start()
  expect(f.read).toHaveBeenCalledTimes(2)
  f.owner.connected()
  f.owner.refresh()
  f.owner.connected()
  first.reject(Error('lost connection'))
  await start
  expect(f.read).toHaveBeenCalledTimes(3)
  expect(f.read.mock.calls[2]![1]).toEqual(f.read.mock.calls[0]![1])
  expect(f.publish).toHaveBeenCalledTimes(3)
  // Unrelated tabs must not be enumerated again during a deferred check.
  f.get().tabs = new Proxy(f.get().tabs, { ownKeys() { throw Error('enumerated unrelated views') } })
  f.owner.connected()
  await vi.waitFor(() => expect(f.publish).toHaveBeenCalledTimes(4))
  f.owner.dispose()
  f.owner.connected()
  expect(f.read).toHaveBeenCalledTimes(4)
})

it.each(['view', 'route', 'reader', 'shutdown'])('discards a delayed response after %s changes', async change => {
  const { owner, read, publish, entries, get } = fixture()
  const pending = deferred<never>(), { tab, target, key } = entries[0]!
  read.mockImplementation(() => pending.promise)
  const work = owner.start()
  if (change === 'view') get().tabs[tab.id] = { ...tab }
  if (change === 'route') get().mountedSpaceInputs[key] = { target: { ...target, hostId: 'mesh-space:replacement' }, drafts: {} }
  if (change === 'reader') owner.readerStarted(key)
  if (change === 'shutdown') owner.dispose()
  if (change === 'shutdown' || change === 'reader') expect(read.mock.calls[0]![2]?.aborted).toBe(true)
  pending.reject(Error('late'))
  await work
  expect(publish).not.toHaveBeenCalled()
  owner.dispose()
})

it('does not let volume or shutdown fan out reads beyond two active original Spaces', async () => {
  const f = fixture(Array.from({ length: 1024 }, (_, i) => saved(String(i), 'space-' + i)))
  const gate = deferred<never>()
  f.read.mockImplementation(() => gate.promise)
  const start = f.owner.start()
  expect(f.read).toHaveBeenCalledTimes(2)
  f.owner.dispose()
  gate.reject(Error('stopped'))
  await start
  expect(f.read).toHaveBeenCalledTimes(2)
  expect(f.publish).not.toHaveBeenCalled()
})

it('groups only placed failed views by device, separates denied access and withdraws each resolved notice', async () => {
  const a = saved('one'), b = saved('two'), hidden = saved('hidden'), c = saved('third', 'alternate')
  const f = fixture([a, b, hidden, c])
  const open = vi.fn()
  const placed = [a, b, c].map(({ tab }) => tab.id)
  const get = () => ({ ...f.get(), activateTab: open,
    layouts: { [a.tab.workspaceId]: createWorkspaceLayout('group', placed) } })
  f.read.mockRejectedValueOnce(Error('offline')).mockRejectedValueOnce(Object.assign(Error('denied'), { code: 'CONTROL_PERMISSION_DENIED' }))
  await f.owner.start()
  const notices = sourceBindingNotices(get(), get)
  expect(notices).toHaveLength(2)
  expect(notices.find(n => n.category === 'connections')?.notice.notice.step).toContain('2 tabs')
  const denied = notices.find(n => n.category === 'agents')!
  expect(denied.notice.notice.step).toContain('denied')
  denied.action!.run()
  expect(open).toHaveBeenCalledWith(a.tab.workspaceId, 'group', c.tab.id)
  f.owner.readerStarted(a.key)
  f.publish({ mountedSpaceObservations: { ...f.get().mountedSpaceObservations, [a.key]: { reading: true } } })
  expect(sourceBindingNotices(get(), get).map(n => n.id)).toEqual([denied.id])
  placed.pop()
  denied.action!.run()
  expect(open).toHaveBeenCalledTimes(1)
  expect(sourceBindingNotices(get(), get)).toEqual([])
  f.owner.dispose()
})

it('keeps the inbox stable across unrelated publications and never scans detached history', async () => {
  const f = fixture(), { tab } = f.entries[0]!
  f.read.mockRejectedValue(Error('offline'))
  await f.owner.start()
  const state = f.get()
  state.layouts = { [tab.workspaceId]: createWorkspaceLayout('display', [tab.id]) }
  let reads = 0
  state.tabs = new Proxy(state.tabs, {
    ownKeys() { throw Error('enumerated unrelated historical views') },
    get(target, key, receiver) { reads++; return Reflect.get(target, key, receiver) }
  })
  const select = createSourceNoticeSelector(f.get)
  const first = select(state)
  expect(first).toHaveLength(1)
  const initial = reads
  for (let i = 0; i < 4096; i++) if (select(state) !== first) throw Error('inbox changed without new evidence')
  expect(reads).toEqual(initial)
  expect(select({ ...state, mountedSpaceSessions: {} })).toBe(first)
  f.owner.dispose()
})
