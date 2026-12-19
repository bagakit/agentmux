// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ContextSubscription, UserContextChange } from '@agentmux/core'
import { contextScopeId } from '@agentmux/core/mote-preferences'
import { api } from '../src/renderer/src/lib/api'
import { ContextSyncStatus } from '../src/renderer/src/components/ContextSyncStatus'
import { MoteCalendarContext } from '../src/renderer/src/components/MoteCalendarContext'
import { useContextRead } from '../src/renderer/src/components/settings/context/useContextRead'
import { useDeliveryPage } from '../src/renderer/src/components/settings/context/useDeliveryPage'
import { useExistingGrants } from '../src/renderer/src/components/settings/context/useExistingGrants'
import { sourceKey } from '../src/renderer/src/lib/context-source'
import { useSourceNames } from '../src/renderer/src/components/settings/context/useSourceNames'
import { HookActivity } from '../src/renderer/src/components/settings/automation/HookActivity'
import { composerDOM } from './helpers/composer-dom-fixture'
import { scratchWorkspace } from './fixtures/mote-workface'

const dom = composerDOM()
const source = { adapterId: 'chat', accountId: 'personal', channelId: 'group' }
const target = { spaceId: 'space', zoneId: 'home', expectedResource: {
  hostId: 'local', workspaceId: scratchWorkspace.id, workspacePath: scratchWorkspace.path
} }
const grant: ContextSubscription = { target, source, subscriptionId: 'grant', userId: 'local', active: true,
  receiving: true, collectedAt: null, more: false, issue: null, pending: false, reviewed: 0 }
const signal = { kind: 'subscription', scopeId: contextScopeId(target), subscriptionId: grant.subscriptionId, source } as const
const review = { ...signal, kind: 'review' } as const
const page = { subscriptions: [grant], next: null }
let change: (event: UserContextChange) => void
let connection: (state: 'ready' | 'unavailable') => void
const release = vi.fn()
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(200) })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  release.mockClear()
  vi.spyOn(api.userContext, 'onChange').mockImplementation((read, state) => {
    change = read
    connection = state
    return release
  })
})
afterEach(() => { vi.useRealTimers() })

function Inventory({ active = true, labels = false }: { active?: boolean; labels?: boolean }) {
  const read = useDeliveryPage(active, 'context.ls', { target, subscriptionId: grant.subscriptionId }, { progress: true })
  const rows = read.displayPage?.subscriptions
  const names = useSourceNames(labels ? read.key : undefined, rows)
  return <>
    <ContextSyncStatus />
    <button onClick={read.reload}>Refresh</button>
    <output>{rows?.map(row => row.receiving ? 'on' : 'off')} {[...names.values()]} {read.error}</output>
  </>
}

it('shares a single observer, ignores unrelated grants, merges bursts and exits with the last reader', async () => {
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ subscriptions: [{ ...grant, receiving: false }], next: null })
  const hooks = vi.spyOn(api.automation, 'call').mockResolvedValue({ events: [], next: null, buckets: [] })
  await dom.render(<><Inventory /><HookActivity {...grant} name="Home" /></>)
  await dom.click('.hook-activity button')
  expect(api.userContext.onChange).toHaveBeenCalledOnce()
  for (let index = 0; index < 100; index++) {
    change({ ...signal, subscriptionId: 'another' })
    change({ ...signal, scopeId: contextScopeId({ ...target, zoneId: 'another' }) })
    change({ kind: 'collection', source: { ...source, accountId: 'other' } })
  }
  await settle()
  expect(call).toHaveBeenCalledOnce()
  act(() => { for (let index = 0; index < 100; index++) change(signal) })
  await settle()
  expect(call).toHaveBeenCalledTimes(2)
  expect(dom.container.querySelector('output')!.textContent).toContain('off')
  expect(hooks).toHaveBeenCalledOnce()
  change({ ...signal, kind: 'activity' })
  await settle()
  expect(hooks).toHaveBeenCalledTimes(2)
  expect(call).toHaveBeenCalledTimes(2)
  await dom.click('.hook-activity button')
  change({ ...signal, kind: 'activity' })
  act(() => change(signal))
  await dom.render(<Inventory active={false} />)
  await settle()
  expect(release).toHaveBeenCalledOnce()
  expect(call).toHaveBeenCalledTimes(2)
  expect(hooks).toHaveBeenCalledTimes(2)
})

it('retires a pre-watch reply, keeps the last rows on failure and catches up on reconnect without a write', async () => {
  const slow = Promise.withResolvers<typeof page>()
  const call = vi.spyOn(api.userContext, 'call').mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce({ subscriptions: [{ ...grant, receiving: false }], next: null })
    .mockRejectedValueOnce(new Error('Cannot read'))
    .mockResolvedValueOnce({ subscriptions: [], next: null })
  await dom.render(<Inventory />)
  await act(async () => connection('ready'))
  act(() => { for (let index = 0; index < 100; index++) change(signal) })
  await act(async () => slow.resolve(page))
  const output = () => dom.container.querySelector('output')!.textContent
  expect(output()).not.toContain('on')
  await settle()
  expect(output()).toContain('off')
  await act(async () => connection('unavailable'))
  expect(dom.container.textContent).toContain('Reconnecting')
  await dom.click('button')
  expect(output()).toContain('off')
  expect(output()).toContain('Cannot read')
  await act(async () => connection('ready'))
  await settle()
  expect(dom.container.textContent).not.toContain('Reconnecting')
  expect(output()!.trim()).toBe('')
  expect(call.mock.calls.map(([method]) => method)).toEqual(Array(4).fill('context.ls'))
})

it('refreshes only the private label for an exact source and retains the previous name in flight', async () => {
  const named = (displayName: string) => ({ sources: [{ source, displayName, enabled: true, revision: displayName,
    more: false, collectedAt: null, retention: 'full' as const, issue: null, range: null, coverage: 'unknown' as const }], next: null })
  const rename = Promise.withResolvers<ReturnType<typeof named>>()
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValueOnce(page).mockResolvedValueOnce(named('Original'))
    .mockReturnValueOnce(rename.promise)
  await dom.render(<Inventory labels />)
  change({ kind: 'source', source: { ...source, accountId: 'another' } })
  await settle()
  expect(call).toHaveBeenCalledTimes(2)
  change({ kind: 'source', source })
  await settle()
  expect(dom.container.textContent).toContain('Original')
  await act(async () => rename.resolve(named('Updated')))
  expect(dom.container.textContent).toContain('Updated')
  expect(call.mock.calls.map(([method]) => method)).toEqual(['context.ls', 'context.sources', 'context.sources'])
})

it.each(['collection', 'hook', 'activity'] as const)('checks an in-flight %s against the incoming sharing page', async kind => {
  function Sharing() {
    const { displayPage } = useDeliveryPage(true, 'context.sharing', {})
    return <output>{displayPage?.items.map(row => row.subscription.reviewed)}</output>
  }
  const hook = { subscriptionId: grant.subscriptionId, source, enabled: true }
  const shared = (reviewed: number) => ({ items: [{ subscription: { ...grant, reviewed }, hook }], next: null })
  const slow = Promise.withResolvers<ReturnType<typeof shared>>()
  const last = Promise.withResolvers<ReturnType<typeof shared>>()
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValueOnce({ items: [], next: null })
    .mockReturnValueOnce(slow.promise).mockReturnValueOnce(last.promise)
  await dom.render(<Sharing />)
  act(() => change(signal))
  await settle()
  const event: UserContextChange = kind === 'collection' ? { kind, source } : { ...signal, kind }
  for (let index = 0; index < 100; index++) change(event)
  await act(async () => slow.resolve(shared(1)))
  // Collection and activity do not change receiving. A rule change needs a new check.
  expect(dom.container.textContent).toBe(kind === 'hook' ? '' : '1')
  await settle()
  expect(call).toHaveBeenCalledTimes(3)
  change(kind === 'collection' ? { kind, source: { ...source, accountId: 'other' } }
    : { ...signal, kind, scopeId: contextScopeId({ ...target, zoneId: 'other' }) })
  await act(async () => last.resolve(shared(2)))
  await settle()
  expect(dom.container.textContent).toBe('2')
  expect(call).toHaveBeenCalledTimes(3)
})

it('separates visible grants from confirmed access until a live read settles, even under constant collection', async () => {
  function Review() {
    const { page, displayPage, refreshing } = useDeliveryPage(true, 'context.ls', { target }, { progress: true })
    return <output>{displayPage?.subscriptions.length} shown · {page?.subscriptions.length ?? 'unknown'} confirmed
      {refreshing && ' · checking'}</output>
  }
  const text = () => dom.container.querySelector('output')!.textContent
  const revoked = Promise.withResolvers<typeof page>()
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValueOnce(page).mockReturnValueOnce(revoked.promise)
  await dom.render(<Review />)
  expect(text()).toBe('1 shown · 1 confirmed')
  await act(async () => change(signal))
  expect(text()).toBe('1 shown · unknown confirmed · checking')
  await settle()
  change({ kind: 'collection', source })
  await act(async () => revoked.resolve({ subscriptions: [], next: null }))
  expect(text()).toBe('0 shown · 0 confirmed')
  await settle()
  expect(call).toHaveBeenCalledTimes(2)
})

it('refreshes just the changed name when a whole grant page falls outside the first directory page', async () => {
  const grants = Array.from({ length: 50 }, (_, i) => ({
    ...grant, subscriptionId: 'sub' + i, source: { ...source, channelId: 'z' + i }
  }))
  const changed = grants[1]!.source
  const row = { enabled: true, revision: 'saved', more: false, collectedAt: null, retention: 'full' as const,
    issue: null, range: null, coverage: 'unknown' as const }
  let name = 'Original'
  const call = vi.spyOn(api.userContext, 'call').mockImplementation(async (method, input) => {
    if (method === 'context.ls') return { subscriptions: grants, next: null }
    if (method !== 'context.sources') throw new Error(method)
    if ('source' in input && input.source) return { sources: [{ ...row, source: input.source,
      displayName: input.source.channelId === changed.channelId ? name : 'Other' }], next: null }
    return { sources: [{ ...row, source }], next: source }
  })
  function Names() {
    const read = useDeliveryPage(true, 'context.ls', { target })
    const names = useSourceNames(read.key, read.displayPage?.subscriptions)
    return <output>{names.size} {[...names.values()].join(' ')}</output>
  }
  await dom.render(<Names />)
  expect(dom.container.textContent).toContain('Original')
  name = 'Updated'
  call.mockClear()
  for (let i = 0; i < 10; i++) change({ kind: 'source', source: changed })
  await settle()
  expect(call.mock.calls).toEqual([['context.sources', { source: changed }]])
  expect(dom.container.textContent).toContain('50 Other Updated')
})

it('finishes an off-page access check across progress and discards it as soon as membership changes', async () => {
  const home = { target, name: 'Home', archived: false }
  const selected = [{ ...source, channelId: 'off-page' }]
  const key = sourceKey(selected[0]!)
  function Check() {
    const read = useDeliveryPage(true, 'context.ls', { target }, { progress: true })
    const lookup = useExistingGrants(home, selected, read.page?.subscriptions, !!read.page?.next, read.error)
    const result = lookup(key)
    return <output>{result && 'item' in result && result.item === null ? 'absent' : 'checking'}</output>
  }
  const pending = Promise.withResolvers<{ items: []; next: null }>()
  const call = vi.spyOn(api.userContext, 'call').mockImplementation(async method =>
    method === 'context.ls' ? { subscriptions: [{ ...grant }], next: grant.subscriptionId } : pending.promise)
  await dom.render(<Check />)
  change({ kind: 'collection', source })
  await settle()
  expect(call.mock.calls.map(([method]) => method)).toEqual(['context.ls', 'context.sharing', 'context.ls'])
  await act(async () => pending.resolve({ items: [], next: null }))
  expect(dom.container.textContent).toBe('absent')
  act(() => change({ ...signal, source: selected[0]!, subscriptionId: 'added' }))
  expect(dom.container.textContent).toBe('checking')
  await settle()
  expect(call.mock.calls.filter(([method]) => method === 'context.sharing')).toHaveLength(2)
})

it('merges review progress for the incoming page without interrupting access or certifying a revoked grant', async () => {
  function InventoryPage() {
    const { page } = useDeliveryPage(true, 'context.ls', { target }, { progress: true })
    return <output>{page ? page.subscriptions[0]?.reviewed ?? 'absent' : 'unconfirmed'}</output>
  }
  const incoming = Promise.withResolvers<typeof page>()
  const pending = Promise.withResolvers<typeof page>()
  const updated = (reviewed: number) => ({ subscriptions: [{ ...grant, reviewed }], next: null })
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValueOnce({ subscriptions: [], next: null })
    .mockReturnValueOnce(incoming.promise).mockResolvedValueOnce(updated(2))
    .mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ subscriptions: [], next: null })
  await dom.render(<InventoryPage />)
  act(() => change(signal))
  await settle()
  for (let i = 0; i < 100; i++) change(review)
  await act(async () => incoming.resolve(updated(1)))
  expect(dom.container.textContent).toBe('1')
  await settle()
  expect(dom.container.textContent).toBe('2')
  change({ ...review, subscriptionId: 'off-page' })
  change({ ...review, scopeId: contextScopeId({ ...target, zoneId: 'other' }) })
  await settle()
  expect(call).toHaveBeenCalledTimes(3)
  act(() => change(review))
  await settle()
  expect(dom.container.textContent).toBe('2')
  act(() => change(signal))
  expect(dom.container.textContent).toBe('unconfirmed')
  await act(async () => pending.resolve(updated(3)))
  expect(dom.container.textContent).toBe('unconfirmed')
  await settle()
  expect(dom.container.textContent).toBe('absent')
  expect(call).toHaveBeenCalledTimes(5)
})

it('refreshes only the open calendar and implicit event cursor after a review burst', async () => {
  const ref = { subscriptionId: grant.subscriptionId }
  function Readers() {
    const access = useDeliveryPage(true, 'context.ls', { target })
    const sharing = useDeliveryPage(true, 'context.sharing', {})
    const latest = useContextRead(true, 'context.events', ref, { source })
    const originals = useContextRead(true, 'context.events', { ...ref, after: 0 }, { source })
    return <output>{access.page && sharing.page && 'confirmed'} · {latest.page?.subscription.reviewed} · {originals.page?.subscription.reviewed}</output>
  }
  let reviewed = 1
  const call = vi.spyOn(api.userContext, 'call').mockImplementation(async method => {
    const subscription = { ...grant, reviewed }
    if (method === 'context.ls') return { subscriptions: [subscription], next: null }
    if (method === 'context.sharing') return { items: [{ subscription, hook: { ...ref, source, enabled: false } }], next: null }
    if (method === 'context.events') return { subscription, events: [], next: null }
    throw Error('Unexpected action ' + method)
  })
  await dom.render(<><Readers /><MoteCalendarContext active target={target} name="Home" archived={false} /></>)
  await dom.click('.mote-calendar__context')
  const text = () => document.querySelector('.mote-context')?.textContent
  expect(text()).toContain('Reviewed through #1')
  expect(api.userContext.onChange).toHaveBeenCalledOnce()
  call.mockClear()
  reviewed = 2
  act(() => { for (let i = 0; i < 100; i++) change(review) })
  expect(dom.container.querySelector('output')?.textContent).toBe('confirmed · 1 · 1')
  await settle()
  expect(dom.container.querySelector('output')?.textContent).toBe('confirmed · 2 · 1')
  expect(text()).toContain('Reviewed through #2')
  expect(call.mock.calls).toEqual([['context.events', ref], ['context.ls', { target }]])
})
