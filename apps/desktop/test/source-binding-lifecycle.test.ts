// @vitest-environment happy-dom
import { createWorkspaceLayout } from '@agentmux/layout'
import { createSourceNoticeSelector, sourceBindingNotices } from '../src/renderer/src/lib/source-binding-notices'
import { afterEach, expect, it, vi } from 'vitest'
import { openMountedSpaceReader } from '../src/renderer/src/lib/mounted-space-reader'
import { useAppStore } from '../src/renderer/src/store'
import { createSourceBindingLifecycle, createSourceReaders } from '../src/renderer/src/lib/source-binding-lifecycle'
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
  const publish = vi.fn((patch: Partial<Pick<ReturnType<typeof useAppStore.getState>, 'mountedSpaceObservations' | 'mountedSpaceSessions'>>) => {
    state = { ...state, ...patch }
  })
  const open = vi.fn(() => ({ status: undefined, refresh: vi.fn() }))
  const readers = createSourceReaders(() => owner, open)
  const owner: ReturnType<typeof createSourceBindingLifecycle> = createSourceBindingLifecycle(() => state, publish, readers)
  const read = vi.spyOn(api.spaceMounts, 'call')
  return { readers, owner, open, read, publish, entries, get: () => state }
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

it('returns an unfinished foreground read to its original route only after the last reader releases', async () => {
  const f = fixture(), { key, target } = f.entries[0]!
  const a = new AbortController(), b = new AbortController()
  f.read.mockRejectedValue(Error('offline'))
  f.readers.track(target, a.signal)
  f.publish({ mountedSpaceObservations: { [key]: { reading: true } },
    mountedSpaceSessions: { [key]: { reading: true, members: {}, lastConfirmed: {} } } })
  await f.owner.start()
  f.readers.track(target, b.signal)
  a.abort()
  f.owner.refresh()
  await Promise.resolve()
  expect(f.read).not.toHaveBeenCalled()
  expect(f.owner.diagnostics()).toEqual([{ tabId: f.entries[0]!.tab.id, phase: 'foreground', attempts: 0 }])
  b.abort()
  await vi.waitFor(() => expect(f.owner.diagnostics()[0]).toMatchObject({ phase: 'unavailable', attempts: 1 }))
  expect(f.get().mountedSpaceObservations).toMatchObject({ [key]: { reading: false } })
  expect(f.get().mountedSpaceSessions).toMatchObject({ [key]: { reading: false } })
  f.owner.connected()
  await vi.waitFor(() => expect(f.read).toHaveBeenCalledTimes(2))
  expect(f.read.mock.calls.map(call => call[1])).toEqual(Array(2).fill({ hostId: target.hostId, reference: target.reference }))
  f.owner.dispose()
})

it('hands off a background read to a replacement foreground reader without consuming a late result', async () => {
  const f = fixture(), { target } = f.entries[0]!
  const first = deferred<never>(), a = new AbortController(), b = new AbortController()
  f.read.mockImplementationOnce(() => first.promise).mockRejectedValue(Error('offline'))
  const start = f.owner.start()
  f.readers.track(target, a.signal)
  expect(f.read.mock.calls[0]![2]?.aborted).toBe(true)
  a.abort()
  f.readers.track(target, b.signal)
  first.reject(Error('late'))
  await start
  expect(f.publish).not.toHaveBeenCalled()
  expect(f.read).toHaveBeenCalledOnce()
  b.abort()
  await vi.waitFor(() => expect(f.publish).toHaveBeenCalledOnce())
  expect(f.read).toHaveBeenCalledTimes(2)
  f.owner.dispose()
})

it('does not resume a released reader on a replacement route or after shutdown', async () => {
  const f = fixture(), { key, target } = f.entries[0]!
  const a = new AbortController()
  f.readers.track(target, a.signal)
  await f.owner.start()
  f.get().mountedSpaceInputs[key] = { target: { ...target, hostId: 'mesh-space:other' }, drafts: {} }
  a.abort()
  await Promise.resolve()
  f.owner.connected()
  const b = new AbortController()
  f.readers.track(target, b.signal)
  b.abort()
  f.owner.dispose()
  await Promise.resolve()
  expect(f.read).not.toHaveBeenCalled()
  expect(f.publish).not.toHaveBeenCalled()
})

it('coalesces repeated effect replacement and wakes only that source, leaving other offline devices deferred', async () => {
  const f = fixture([saved('one'), saved('two', 'other')])
  const { target } = f.entries[0]!
  f.read.mockRejectedValue(Error('offline'))
  await f.owner.start()
  expect(f.read).toHaveBeenCalledTimes(2)
  for (let i = 0; i < 3; i++) {
    const controller = new AbortController()
    f.readers.track(target, controller.signal)
    controller.abort()
  }
  await vi.waitFor(() => expect(f.publish).toHaveBeenCalledTimes(3))
  expect(f.read).toHaveBeenCalledTimes(3)
  expect(f.read.mock.calls[2]![1]).toEqual({ hostId: target.hostId, reference: target.reference })
  expect(f.open).toHaveBeenCalledOnce()
  f.owner.dispose()
})

it('recovers a stalled Mesh opening without renewing a healthy peer or reviving a late receipt', async () => {
  const { target } = saved('late')
  const opening = { reference: target.reference, source: { runtimeId: 'peer', ownerInstanceId: 'original' }, revision: 1 }
  const snapshot = { ...opening, scope: { space: null, zones: [], tabs: [], regions: [], bindings: [] } }
  const late = deferred<Awaited<ReturnType<typeof api.spaceMounts.watch>>>(), staleDispose = vi.fn()
  const watch = vi.spyOn(api.spaceMounts, 'watch').mockImplementationOnce(() => late.promise)
    .mockResolvedValue({ initial: snapshot, dispose: vi.fn() })
  const sessions = vi.spyOn(api.spaceMounts, 'sessions').mockResolvedValue({ initial: opening, dispose: vi.fn() })
  const publish = vi.fn(), controller = new AbortController()
  vi.useFakeTimers()
  try {
    const reader = openMountedSpaceReader(target, controller.signal, { observeSpaceMount: publish, observeSpaceMountSessions: vi.fn() })
    await vi.advanceTimersByTimeAsync(16_000)
    expect(reader.status.space).toMatchObject({ attempts: 2, phase: 'observed', lastFailure: { code: 'CONTROL_TIMEOUT', stage: 'opening' } })
    expect(watch.mock.calls[0]![2]?.aborted).toBe(true)
    const count = publish.mock.calls.length
    late.resolve({ initial: { ...snapshot, revision: 9 }, dispose: staleDispose })
    watch.mock.calls[0]![1]({ type: 'snapshot', snapshot: { ...snapshot, revision: 10 } })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(publish).toHaveBeenCalledTimes(count)
    expect(staleDispose).toHaveBeenCalledOnce()
    expect(watch).toHaveBeenCalledTimes(2)
    expect(sessions).toHaveBeenCalledOnce()
    expect(sessions.mock.calls[0]![2]?.aborted).toBe(false)
  } finally { controller.abort(); vi.useRealTimers() }
})

it('paces repeated short Mesh streams, keeps a denied sibling closed and cancels pending recovery on release', async () => {
  const { target } = saved('offline')
  const initial = { reference: target.reference, source: { runtimeId: 'peer', ownerInstanceId: 'original' }, revision: 1 }
  const watch = vi.spyOn(api.spaceMounts, 'watch').mockRejectedValue(Object.assign(Error('Access denied'), { code: 'CONTROL_PERMISSION_DENIED' }))
  const sessions = vi.spyOn(api.spaceMounts, 'sessions').mockResolvedValue({ initial, dispose: vi.fn() })
  const disconnect = () => sessions.mock.calls.at(-1)![1]({ type: 'error', error: { code: 'CONTROL_UNAVAILABLE', message: 'offline' } })
  const controller = new AbortController()
  vi.useFakeTimers()
  try {
    const reader = openMountedSpaceReader(target, controller.signal, { observeSpaceMount: vi.fn(), observeSpaceMountSessions: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    expect(reader.status.space.phase).toBe('denied')
    for (const seconds of [1, 2, 4, 8, 16, 32, 60, 60]) {
      const count = sessions.mock.calls.length
      disconnect()
      await vi.advanceTimersByTimeAsync(0)
      disconnect()
      await vi.advanceTimersByTimeAsync(seconds * 1000 - 1)
      expect(sessions).toHaveBeenCalledTimes(count + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(sessions).toHaveBeenCalledTimes(count + 2)
    }
    disconnect()
    await vi.advanceTimersByTimeAsync(0)
    disconnect()
    const count = sessions.mock.calls.length
    controller.abort()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sessions).toHaveBeenCalledTimes(count)
    expect(watch).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  } finally { controller.abort(); vi.useRealTimers() }
})

it('rejects the queued opening of a released route before a different device takes the same Space', async () => {
  const { target } = saved('moved')
  const replacement = { ...target, hostId: 'mesh-space:other-device' }
  const late = deferred<Awaited<ReturnType<typeof api.spaceMounts.watch>>>(), dispose = vi.fn()
  const watch = vi.spyOn(api.spaceMounts, 'watch').mockImplementationOnce(() => late.promise)
    .mockImplementation(() => new Promise(() => {}))
  vi.spyOn(api.spaceMounts, 'sessions').mockImplementation(() => new Promise(() => {}))
  const publish = vi.fn()
  const readers = createSourceReaders(() => undefined, (source, signal, views) =>
    openMountedSpaceReader(source, signal, { observeSpaceMount: publish, observeSpaceMountSessions: vi.fn() }, views))
  const first = new AbortController(), next = new AbortController()
  try {
    readers.track(target, first.signal)
    late.resolve({ initial: { reference: target.reference, source: { runtimeId: 'peer', ownerInstanceId: 'old' },
      revision: 10, scope: { space: null, zones: [], tabs: [], regions: [], bindings: [] } }, dispose })
    first.abort()
    readers.track(replacement, next.signal)
    expect(watch.mock.calls[0]![2]?.aborted).toBe(true)
    await Promise.resolve()
    expect(dispose).toHaveBeenCalledOnce()
    expect(publish.mock.calls.some(([, update]) => update.snapshot)).toBe(false)
    expect(watch.mock.calls[1]![2]?.aborted).toBe(false)
  } finally { first.abort(); next.abort(); await Promise.resolve() }
})
