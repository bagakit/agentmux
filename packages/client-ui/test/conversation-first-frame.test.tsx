// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { nativeHistoryFixture, jsonl } from '../../core/test/fixtures/native-history-session.js'
import { isolateCoreFixtureEnvironment } from '../../../apps/desktop/test/helpers/isolate-core-environment.js'
import { readCapturedHistoryOpening } from '../../core/src/captured-history.js'
import { AgentMuxError } from '../../core/src/errors.js'
import { AgentMuxClient } from '../../core/src/client.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'
import { ConversationView } from '../src/components/ConversationView.js'
import { projectConversationWindow } from '../src/lib/conversation-records.js'
import type { ConversationPresentationController } from '../src/lib/use-conversation-record-layout.js'
import { useConversationView } from '../src/lib/use-conversation-view.js'

const cleanups: Array<() => unknown | Promise<unknown>> = []
const platform: ClientUiPlatform = { copyText: async () => true, overlayContainer: () => document.body,
  bindComposerFocus: () => () => {}, renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const directory = await mkdtemp('/tmp/amx-first-')
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  isolateCoreFixtureEnvironment(directory)
})
afterEach(async () => {
  getSelection()?.removeAllRanges()
  const failures: unknown[] = []
  try { for (const cleanup of cleanups.splice(0).reverse()) { try { await cleanup() } catch (error) { failures.push(error) } } }
  finally { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs() }
  if (failures.length) throw new AggregateError(failures, 'First-frame private fixture cleanup failed')
})
function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve }); return { promise, release } }
async function until(condition: () => boolean) {
  for (let i = 0; i < 200 && !condition(); i++) await act(async () => { await new Promise(done => setTimeout(done, 5)) })
  expect(condition()).toBe(true)
}
function pauseNativeOpening(client: AgentMuxClient, wait: Promise<void>) {
  const provider = client.providers.get('claude'), native = provider.readSessionHistoryPage!.bind(provider)
  return vi.spyOn(provider as { readSessionHistoryPage: typeof native }, 'readSessionHistoryPage').mockImplementationOnce(async context => {
    await wait
    return native(context)
  })
}
async function fixture(reconnect = false) {
  const rows = [{ type: 'assistant', uuid: 'first-original', sessionId: 'native-main',
    message: { role: 'assistant', content: 'Original first accepted body.' } }]
  if (reconnect) rows.unshift({ type: 'user', uuid: 'previous', sessionId: 'native-main',
    message: { role: 'user', content: 'Previously read question.' } })
  const f = await nativeHistoryFixture('claude', jsonl(rows))
  cleanups.push(f.close)
  cleanups.push(async () => {
    expect(await readFile(f.path)).toEqual(f.before.native)
    expect(await f.store.readMetadata(f.session.agentSessionId)).toMatchObject({ agentSessionId: f.session.agentSessionId, run: f.session.run, nativeHandle: f.session.nativeHandle })
    expect(f.controls.flatMap(control => control.mock.calls)).toEqual([])
  })
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  const controller: { current: ConversationPresentationController | null } = { current: null }
  const next = reconnect ? f.createClient(() => new AgentMuxClient({ store: f.store })) : f.client
  if (reconnect) cleanups.push(() => next.dispose())
  cleanups.push(async () => { await act(async () => root.unmount()); host.remove() })
  let view!: ReturnType<typeof useConversationView>
  const admissions: string[] = []
  function Consumer({ client, active, identity }: { client: AgentMuxClient; active: boolean; identity: string | undefined }) {
    // The shorter replacement page would displace the focused earlier message.
    view = useConversationView(client, { hostId: 'local', agentSessionId: f.session.agentSessionId }, active,
      { ...(identity ? { identity } : {}), limit: client === f.client ? 100 : 1, beforeCommit: (snapshot, operation) => {
        admissions.push(operation)
        return controller.current?.canPresent(projectConversationWindow(snapshot)) !== false
      } })
    const reading = view.snapshot && projectConversationWindow(view.snapshot)
    return <ClientUiProvider platform={platform}>{reading ? <ConversationView active={active} sessionId={f.session.agentSessionId} executionHostId="local"
      presentation={{ controller, pending: view.held, onRelease: view.acceptHeld }}
      page={reading.historyPage ?? null} timeline={reading.captured} records={reading.records} originalRecords={reading.originalRecords} coverage={reading.timeline.coverage} /> : null}</ClientUiProvider>
  }
  return { ...f, host, next, view: () => view, admissions, render: (client = f.client, active = true, identity?: string) => act(async () => root.render(<Consumer client={client} active={active} identity={identity} />)) }
}

it.each([false, true])('finishes the new native opening behind a focused original when captured content arrives first (parked=%s)', async parked => {
  const f = await fixture(true), wait = gate(), agentSessionId = f.session.agentSessionId
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
    id: 'captured-original', agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete',
    title: 'Captured', content: 'Captured original.', createdAt: 2, updatedAt: 2 } })
  await f.render()
  await until(() => !f.view().loading && f.view().inspect().watch.bound && !f.view().inspect().dirty &&
    f.view().reading?.historyPage?.items.length === 2 && f.view().reading?.captured.items.length === 1)
  const displayed = f.view().snapshot!
  const [question, answer] = f.view().reading!.historyPage!.items
  const previous = [...f.host.querySelectorAll<HTMLElement>('[data-native-record-id]')].find(row => row.dataset.nativeRecordId === question!.id)!
  const action = previous.querySelector<HTMLButtonElement>('.conversation-actions-trigger')!
  await act(async () => action.focus())
  expect(document.activeElement).toBe(action)
  const held = pauseNativeOpening(f.next, wait.promise)
  const reads = vi.spyOn(f.next, 'readAgentConversation')
  try {
    await f.render(f.next)
    await until(() => held.mock.calls.length > 0 && reads.mock.settledResults[0]?.type === 'fulfilled')
    const first: Awaited<ReturnType<typeof f.next.readAgentConversation>> = await reads.mock.results[0]!.value
    expect(first.window.id).not.toBe(displayed.window.id)
    expect(first.window.itemCount).toBeGreaterThan(0)
    expect(first.window.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(['captured'])
    const opening = first.coverage.find(source => source.source.kind === 'native')?.gaps
      .find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
    expect(opening).toBeTruthy()
    expect(f.view().snapshot).toBe(displayed)
    expect(document.activeElement).toBe(action)
    if (parked) {
      await until(() => reads.mock.calls[1]?.[0].cursor === opening && f.view().held)
      await f.render(f.next, false)
      await until(() => reads.mock.settledResults[1]?.type === 'rejected')
      expect(reads.mock.calls[1]![1]?.signal?.aborted).toBe(true)
      expect(document.activeElement).toBe(action)
      await f.render(f.next)
      await until(() => reads.mock.settledResults[2] !== undefined)
      expect(reads.mock.calls[2]![0].view).toBe(first.window.view)
      await expect(reads.mock.results[2]!.value).resolves.toMatchObject({ window: { id: first.window.id, revision: first.window.revision } })
    }
    wait.release()
    await until(() => held.mock.settledResults[0]?.type === 'fulfilled' && f.view().held && !f.view().inspect().inFlight)
    expect(reads.mock.calls.filter(([input]) => input.cursor === opening)).toHaveLength(parked ? 2 : 1)
    const ready = f.view().inspect().pending!
    expect(ready.window.id).toBe(first.window.id)
    expect(ready.window.revision).toBeGreaterThan(first.window.revision)
    expect(ready.window.checkpoint.frontier.cuts.map(cut => cut.kind).sort()).toEqual(['captured', 'native'])
    expect(f.view().snapshot).toBe(displayed)
    expect(document.activeElement).toBe(action)
    await act(async () => action.blur())
    await until(() => {
      const state = f.view().inspect()
      return state.watch.bound && !state.inFlight && !state.dirty && !state.held && state.snapshot?.window.id === ready.window.id
    })
    expect(f.view().error).toBeNull()
    expect(previous.isConnected).toBe(false)
    expect(f.view().reading?.historyPage?.items.map(item => item.id)).toEqual([answer!.id])
    expect(f.host.textContent).toContain('Original first accepted body.')
    expect(f.host.textContent).toContain('Captured original.')
  } finally { wait.release() }
})

it.each([
  { slow: 'native', changed: false, earlyBlur: false },
  { slow: 'captured', changed: false, earlyBlur: false },
  { slow: 'captured', changed: true, earlyBlur: false },
  { slow: 'captured', changed: true, earlyBlur: true }
] as const)('continues refresh when $slow opens last (changed epoch $changed, early blur $earlyBlur)', async ({ slow, changed, earlyBlur }) => {
  const f = await fixture(), wait = gate(), agentSessionId = f.session.agentSessionId
  const commit = await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
    id: 'captured-original', agentSessionId, kind: 'user_message', source: 'user', status: 'complete',
    title: 'Captured', content: 'Captured original.', createdAt: 2, updatedAt: 2 } })
  const captured = f.store[readCapturedHistoryOpening].bind(f.store)
  const pauseCaptured = (gate: Promise<void>) =>
    vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => {
      await gate
      const opening = await captured(...args)
      if (!changed || !('page' in opening)) return opening
      const { page } = opening
      return { page: { ...page, stream: { ...page.stream, epoch: 'replacement-epoch' } } }
    })
  // The first native body can be read even before captured has an epoch.
  const initial = gate()
  if (slow === 'native') pauseCaptured(initial.promise)
  try {
    await f.render()
    await until(() => f.view().reading?.historyPage?.items.length === 1 && f.view().inspect().watch.bound &&
      (slow === 'native' || f.view().reading?.captured.items.length === 1 && !f.view().inspect().inFlight))
    const displayed = f.view().snapshot!
    expect(displayed.scope.sources.find(source => source.kind === 'captured')?.epoch)
      .toBe(slow === 'native' ? undefined : commit.stream.epoch)
    const action = [...f.host.querySelectorAll<HTMLButtonElement>('.conversation-actions-trigger')]
      .find(node => Boolean(node.closest('[data-native-record-id]')) === (slow === 'native'))!
    await act(async () => action.focus())
    const opening = slow === 'native' ? pauseNativeOpening(f.client, wait.promise) : pauseCaptured(wait.promise)
    const reads = vi.spyOn(f.client, 'readAgentConversation')
    await act(async () => { void f.view().refresh() })
    await until(() => opening.mock.calls.length > 0 && reads.mock.settledResults[0]?.type === 'fulfilled')
    const first: Awaited<ReturnType<typeof f.client.readAgentConversation>> = await reads.mock.results[0]!.value
    expect(first.window.id).not.toBe(displayed.window.id)
    expect(first.window.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual([slow === 'native' ? 'captured' : 'native'])
    const cursor = first.coverage.find(source => source.source.kind === slow)?.gaps
      .find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
    expect(cursor).toBeTruthy()
    await until(() => reads.mock.calls.some(([request]) => request.cursor === cursor))
    expect(f.view().snapshot).toBe(displayed)
    expect(document.activeElement).toBe(action)
    if (earlyBlur) {
      await act(async () => action.blur())
      expect(f.view().snapshot).toBe(displayed)
    }
    wait.release()
    await until(() => !f.view().inspect().inFlight)
    expect(reads.mock.calls.filter(([request]) => request.cursor === cursor)).toHaveLength(1)
    if (changed) {
      expect(f.view().error).toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
      if (!earlyBlur) {
        expect(document.activeElement).toBe(action)
        await act(async () => action.blur())
      }
      expect(f.view().snapshot).toBe(displayed)
      expect(f.view().inspect().pending).toBeNull()
      expect(f.view().inspect().watch.windowId).toBe(displayed.window.id)
      expect(f.host.textContent).toContain('Captured original.')
      await act(async () => { await f.view().retry!() })
      await until(() => !f.view().loading && !f.view().error && f.view().snapshot !== displayed)
      expect(f.view().snapshot!.scope.sources.find(source => source.kind === 'captured')?.epoch).toBe(commit.stream.epoch)
      return
    }
    await act(async () => action.blur())
    await until(() => !f.view().held && !f.view().inspect().dirty && !f.view().inspect().inFlight)
    expect(f.view().snapshot!.window.id).toBe(first.window.id)
    expect(f.view().snapshot!.scope.sources.find(source => source.kind === 'captured')?.epoch).toBe(commit.stream.epoch)
    expect(f.view().snapshot!.window.checkpoint.frontier.cuts.map(cut => cut.kind).sort()).toEqual(['captured', 'native'])
    expect(f.host.textContent).toContain('Original first accepted body.')
    expect(f.host.textContent).toContain('Captured original.')
  } finally { initial.release(); wait.release() }
})

it('keeps the accepted body while an empty first frame on a replacement connection is still opening', async () => {
  const f = await fixture(true), wait = gate()
  await f.render()
  await until(() => Boolean(f.host.textContent?.includes('Original first accepted body.')))
  const displayed = f.view().snapshot!
  const opening = pauseNativeOpening(f.next, wait.promise)
  const reads = vi.spyOn(f.next, 'readAgentConversation')
  try {
    await f.render(f.next)
    await until(() => opening.mock.calls.length > 0 && reads.mock.settledResults[0]?.type === 'fulfilled')
    const first: Awaited<ReturnType<typeof f.next.readAgentConversation>> = await reads.mock.results[0]!.value
    expect(first.window.itemCount).toBe(0)
    expect(first.window.id).not.toBe(displayed.window.id)
    expect(f.view().snapshot).toBe(displayed)
    expect(f.host.textContent).toContain('Original first accepted body.')
    wait.release()
    await until(() => f.view().snapshot?.window.id === first.window.id && !f.view().loading)
    expect(f.host.textContent).toContain('Original first accepted body.')
  } finally { wait.release() }
})

it('does not carry the body to another reading identity with the same Session label', async () => {
  const f = await fixture()
  await f.render()
  await until(() => Boolean(f.host.textContent?.includes('Original first accepted body.')))
  await f.render(f.client, false, 'another-original')
  expect(f.view().snapshot).toBeNull()
  expect(f.host.textContent).not.toContain('Original first accepted body.')
})

it('publishes its first accepted latest body while the exact original view observer is still pending', async () => {
  const f = await fixture(), opening = gate(), observe = f.client.observeConversation.bind(f.client)
  let entered = false, completed = false
  vi.spyOn(f.client, 'observeConversation').mockImplementation(async (input, callback, options) => {
    if (input.view) { entered = true; await opening.promise }
    const handle = await observe(input, callback, options)
    if (input.view) completed = true
    return handle
  })
  try {
    await f.render(); await until(() => entered)
    await until(() => f.host.textContent!.includes('Original first accepted body.'))
    expect(completed, 'First original body must not depend on its pending exact observer').toBe(false)
    expect(f.admissions).toContain('latest'); expect(f.view().snapshot?.units.length).toBeGreaterThan(0)
    const body = f.host.querySelector('.log-turn__body')
    opening.release(); await until(() => !f.view().loading && f.view().inspect().watch.bound)
    expect(completed).toBe(true); expect(f.host.querySelector('.log-turn__body')).toBe(body)
  } finally { opening.release() }
})

it('keeps the accepted original body and observation error after observer rejection, then recovers the same view', async () => {
  const f = await fixture(), recovery = gate(), observe = f.client.observeConversation.bind(f.client)
  let openings = 0
  vi.spyOn(f.client, 'observeConversation').mockImplementation(async (input, callback, options) => {
    if (input.view && ++openings === 1) throw new AgentMuxError('Controlled exact view observer unavailable.', 'AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE')
    if (input.view) await recovery.promise
    return observe(input, callback, options)
  })
  try {
    await f.render(); await until(() => Boolean(f.view().observationError))
    expect(f.view().observationError?.message).toContain('Controlled exact view observer unavailable.')
    expect(f.host.textContent).toContain('Original first accepted body.')
    const id = f.view().snapshot!.window.id, body = f.host.querySelector('.log-turn__body')
    await until(() => openings >= 2)
    expect(f.view().snapshot!.window.id).toBe(id); expect(f.host.querySelector('.log-turn__body')).toBe(body)
    expect(f.view().observationError).not.toBeNull()
    recovery.release(); await until(() => !f.view().loading && !f.view().observationError && f.view().inspect().watch.bound)
    expect(f.view().snapshot!.window.id).toBe(id); expect(f.host.querySelector('.log-turn__body')).toBe(body)
  } finally { recovery.release() }
})
