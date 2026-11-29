// @vitest-environment happy-dom
/// <reference lib="es2024.promise" />
import { access, rm, writeFile } from 'node:fs/promises'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useConversationView } from '@agentmux/client-ui/use-conversation-view'
import { ConversationView } from '@agentmux/client-ui/components/ConversationView'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { createClientUiRoot } from './helpers/client-ui-render'
import { AgentMuxError } from '../../../packages/core/src/errors'
import { AgentMuxClient } from '../../../packages/core/src/client'
import { readCapturedHistoryOpening } from '../../../packages/core/src/captured-history'
import { api } from '../src/renderer/src/lib/api'

const closes: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  window.getSelection()?.removeAllRanges()
  const failures: unknown[] = []
  for (const close of closes.splice(0).reverse()) { try { await close() } catch (error) { failures.push(error) } }
  vi.restoreAllMocks(); vi.unstubAllGlobals()
  if (failures.length) throw new AggregateError(failures, 'Private reading transaction cleanup failed')
})
const reference = { hostId: 'local', agentSessionId: 'original-reading-transaction' }, source = { providerId: 'claude', nativeSessionId: 'original-native' }
const transcript = (body: string) => jsonl([{ type: 'assistant', sessionId: source.nativeSessionId, uuid: 'same-original',
  message: { role: 'assistant', content: body } }])
const pause = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
const wait = (assertion: () => void) => vi.waitFor(async () => { await pause(); assertion() }, { timeout: 7000, interval: 20 })
async function fixture() {
  let body = 'Original selected body', hold = false
  const native = await nativeHistoryFixture('claude', transcript(body), {
    nativeSessionId: source.nativeSessionId, agentSessionId: reference.agentSessionId
  })
  closes.push(native.close)
  for (const control of native.controls) control.mockImplementation(() => { throw new Error('A reading transaction cannot control Runtime') })
  closes.push(() => { for (const control of native.controls) expect(control).not.toHaveBeenCalled() })
  const originalChanges = native.client['nativeHistoryChangesPage']
  const changesDescriptor = Object.getOwnPropertyDescriptor(native.client, 'nativeHistoryChangesPage')
  const nativeChanges = vi.fn<typeof originalChanges>((...args) => originalChanges.call(native.client, ...args))
  // Keep the real checkpoint and exact-record lookup. Only the non-tail changes
  // leaf can inject the operation failure exercised below, with all arguments kept.
  native.client['nativeHistoryChangesPage'] = (...args) => args[1].tail
    ? originalChanges.call(native.client, ...args) : nativeChanges(...args)
  closes.push(() => {
    if (changesDescriptor) Object.defineProperty(native.client, 'nativeHistoryChangesPage', changesDescriptor)
    else Reflect.deleteProperty(native.client, 'nativeHistoryChangesPage')
  })
  const f = { ...native, nativeChanges }
  await desktopConversationReadBridge(f, closes)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div'); document.body.append(host); const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  let view!: ReturnType<typeof useConversationView>
  const admissions: Array<{ operation: string; anchor: unknown }> = []
  function Consumer({ active = true, slot }: { active?: boolean; slot?: string | undefined }) {
    view = useConversationView(api.conversation, reference, active, { beforeCommit(snapshot, operation) { admissions.push({ operation, anchor: snapshot.window.anchor }); return !hold } })
    const reading = view.reading
    return reading ? <ConversationView sessionId={reference.agentSessionId} executionHostId="local" active page={reading.historyPage ?? null} timeline={reading.captured}
      records={reading.records} originalRecords={reading.originalRecords} coverage={reading.timeline.coverage}
      {...(slot === undefined ? {} : { insertions: [{ key: 'extra-control', content: <button>{slot}</button> }] })} /> : null
  }
  const render = (active = true, slot?: string) => act(async () => root.render(<Consumer active={active} slot={slot} />))
  await render(); await wait(() => { expect(host.textContent).toContain(body); expect(view.loading).toBe(false); expect(view.inspect().dirty).toBe(false) })
  return { f, host, admissions, render, view: () => view, hold: (value: boolean) => { hold = value },
    body: async (value: string) => { await writeFile(f.path, transcript(value)); body = value } }
}
function anchorOf(view: ReturnType<typeof useConversationView>) {
  const record = view.snapshot!.units.flatMap(unit => unit.records)[0]!
  return { record: record.reference!, revision: record.revision, frontier: view.snapshot!.window.checkpoint }
}
it.each(['captured opening', 'view release'] as const)('keeps the private Store until the independent %s finishes', async held => {
  const f = await nativeHistoryFixture('claude', transcript('Original retained body'), { nativeSessionId: source.nativeSessionId })
  const ref = { hostId: f.session.hostId, agentSessionId: f.session.agentSessionId }
  const resumeOpening = Promise.withResolvers<void>(), resumeLookup = Promise.withResolvers<void>(), disposed = Promise.withResolvers<void>()
  const open = f.store[readCapturedHistoryOpening].bind(f.store)
  const captured = vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => {
    await resumeOpening.promise
    return open(...args)
  })
  const dispose = f.client.dispose.bind(f.client)
  vi.spyOn(f.client, 'dispose').mockImplementation(async () => { await dispose(); disposed.resolve() })
  const removal = vi.fn(rm)
  let closing: Promise<void> | undefined, receipt: ReturnType<typeof f.client.releaseConversationView> | undefined
  try {
    const first = await f.client.readAgentConversation({ ...ref, inputProjection: 'committed', processDetails: 'outline' })
    expect(first.window.itemCount).toBe(1)
    expect(first.window.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(['native'])
    const gap = first.coverage.find(row => row.source.kind === 'captured')?.gaps[0]
    expect(gap).toMatchObject({ code: 'AGENT_CONVERSATION_SOURCE_OPENING', continuation: expect.any(String) })
    expect(captured).toHaveBeenCalledOnce()
    const opening = captured.mock.results[0]!.value
    if (held === 'view release') {
      // Finish both source reads before isolating the release's own Store lookup.
      resumeOpening.resolve()
      await expect(opening).resolves.toBeDefined()
      const lookup = f.store.readHistorySource.bind(f.store)
      vi.spyOn(f.store, 'readHistorySource').mockImplementationOnce(async (...args) => {
        await resumeLookup.promise
        return lookup(...args)
      })
      receipt = f.client.releaseConversationView({ ...ref, view: first.window.view! })
      expect(f.store.readHistorySource).toHaveBeenCalledOnce()
    } else {
      const next = { ...ref, cursor: gap!.continuation!, processDetails: 'outline' as const }
      const cancellation = new AbortController()
      const waiting = f.client.readAgentConversation(next, { signal: cancellation.signal })
      cancellation.abort()
      await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
      await expect(f.client.releaseConversationView({ ...ref, view: first.window.view! }))
        .resolves.toMatchObject({ viewId: first.window.id, released: true })
      await expect(f.client.readAgentConversation(next)).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
    }
    closing = f.close(removal)
    await disposed.promise
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(removal).not.toHaveBeenCalled()
    resumeOpening.resolve(); resumeLookup.resolve()
    if (receipt) await expect(receipt).resolves.toMatchObject({ viewId: first.window.id, released: false })
    else await expect(opening).resolves.toBeDefined()
    await closing
    expect(removal).toHaveBeenCalledExactlyOnceWith(f.root, { recursive: true, force: true })
    await expect(access(f.root)).rejects.toHaveProperty('code', 'ENOENT')
  } finally {
    resumeOpening.resolve(); resumeLookup.resolve()
    await Promise.allSettled([captured.mock.results[0]?.value, receipt, closing ?? f.close()])
    await rm(f.root, { recursive: true, force: true })
  }
})

it('finishes the original Session check after a timeline read before removing its Store', async () => {
  const f = await nativeHistoryFixture('claude', transcript('Original retained body'))
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), disposed = Promise.withResolvers<void>()
  const load = f.store.loadTimeline.bind(f.store)
  vi.spyOn(f.store, 'loadTimeline').mockImplementationOnce(async id => {
    const value = await load(id)
    entered.resolve()
    await release.promise
    return value
  })
  const dispose = f.client.dispose.bind(f.client)
  vi.spyOn(f.client, 'dispose').mockImplementation(async () => { await dispose(); disposed.resolve() })
  const removal = vi.fn(rm)
  const pending = f.client.sessionTimeline(f.session.agentSessionId)
  let closing: Promise<void> | undefined
  try {
    await entered.promise
    closing = f.close(removal)
    await disposed.promise
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(removal).not.toHaveBeenCalled()
    const check = vi.spyOn(f.store, 'readRecordDeletion')
    release.resolve()
    await expect(pending).resolves.toMatchObject({ sourceHostId: f.session.hostId })
    await closing
    expect(removal).toHaveBeenCalledExactlyOnceWith(f.root, { recursive: true, force: true })
    expect(check).toHaveBeenCalledBefore(removal)
    await expect(access(f.root)).rejects.toHaveProperty('code', 'ENOENT')
  } finally {
    release.resolve()
    await Promise.allSettled([pending, closing ?? f.close()])
    await rm(f.root, { recursive: true, force: true })
  }
})

it('drains the original SQLite operation of a derived client before deleting the private history fixture', async () => {
  const f = await nativeHistoryFixture('claude', transcript('Original retained body'))
  const derived = f.createClient(() => new AgentMuxClient({ store: f.store }))
  const queue = derived['messageQueue']
  const withFileLock = queue['withFileLock'].bind(queue)
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), disposed = Promise.withResolvers<void>()
  queue['withFileLock'] = async (operation, durableReceipt, transaction) => {
    entered.resolve()
    await release.promise
    return withFileLock(operation, durableReceipt, transaction)
  }
  const dispose = f.client.dispose.bind(f.client)
  vi.spyOn(f.client, 'dispose').mockImplementation(async () => { await dispose(); disposed.resolve() })
  const removal = vi.fn(rm)
  const pending = queue.messageChanges()
  let closing: Promise<void> | undefined
  try {
    await entered.promise
    await derived.dispose()
    closing = f.close(removal)
    await disposed.promise
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(removal).not.toHaveBeenCalledWith(f.root, expect.anything())
    release.resolve()
    await expect(pending).resolves.toMatchObject({ cut: { incarnation: expect.any(String) } })
    await closing
    expect(removal).toHaveBeenCalledWith(f.root, { recursive: true, force: true })
    await expect(access(f.root)).rejects.toHaveProperty('code', 'ENOENT')
  } finally {
    release.resolve()
    await Promise.allSettled([pending, closing ?? f.close()])
    await rm(f.root, { recursive: true, force: true })
  }
})

it('a held original-anchor frame keeps displayed history and coverage together until admission with its original operation', async () => {
  const x = await fixture(), accepted = x.view().snapshot!, anchor = anchorOf(x.view())
  x.hold(true)
  await act(async () => { await x.view().reveal(anchor) })
  expect(x.view().held, JSON.stringify({ state: x.view().inspect(), error: x.view().error?.message, admissions: x.admissions })).toBe(true); expect(x.view().snapshot).toBe(accepted)
  expect(x.view().historical, 'Pending navigation cannot publish historical metadata ahead of its displayed body').toBe(false)
  expect(x.view().inspect().pending!.window.anchor).toEqual(anchor)
  x.hold(false)
  await act(async () => x.view().acceptHeld())
  expect(x.admissions.at(-1)!.operation, 'Held admission must replay original anchor intent').toBe('latest')
  expect(x.view().snapshot!.window.anchor).toEqual(anchor); expect(x.view().historical).toBe(true); expect(x.view().held).toBe(false)
  expect(x.f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})
it('parking and resuming a held frame preserve its original admission intent and displayed metadata', async () => {
  const x = await fixture(), accepted = x.view().snapshot!, anchor = anchorOf(x.view())
  x.hold(true); await act(async () => { await x.view().reveal(anchor) })
  await x.render(false); await x.render(true)
  await wait(() => expect(x.view().loading).toBe(false))
  expect(x.admissions.at(-1)!.operation, 'Resume of the same held view must preserve original anchor admission').toBe('latest')
  expect(x.view().snapshot).toBe(accepted); expect(x.view().historical).toBe(false)
  x.hold(false); await act(async () => x.view().acceptHeld())
  expect(x.admissions.at(-1)!.operation).toBe('latest'); expect(x.view().snapshot!.window.anchor).toEqual(anchor); expect(x.view().historical).toBe(true)
})
it('the shared real Core consumer retains a selected same-ID native body version until its Range is cleared', async () => {
  const x = await fixture(), node = x.host.querySelector('.log-turn__body p')!.firstChild!, selection = window.getSelection()!, range = document.createRange()
  range.selectNodeContents(node); selection.removeAllRanges(); selection.addRange(range)
  const old = selection.toString()
  await x.body('Changed version of the same original')
  await act(async () => { await x.view().refresh() })
  expect(x.host.textContent, 'A same-ID selected version is part of placement protection').toContain('Original selected body')
  expect(x.host.textContent).not.toContain('Changed version of the same original'); expect(node.isConnected).toBe(true); expect(selection.toString()).toBe(old)
  await act(async () => { selection.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
  await wait(() => expect(x.host.textContent).toContain('Changed version of the same original'))
})

it('changing the content of a fixed presentation slot does not recheck unchanged record placements', async () => {
  const x = await fixture()
  await wait(() => expect(x.view().inspect()).toMatchObject({ dirty: false, loading: false, watch: { bound: true, binding: false } }))
  await x.render(true, 'First adjacent control')
  const thread = x.host.querySelector('.conversation-native-thread')!, records = x.view().reading!.records
  const text = thread.querySelector('.log-turn__body p')!.firstChild!, selection = window.getSelection()!, range = document.createRange()
  range.selectNodeContents(text)
  selection.removeAllRanges()
  selection.addRange(range)
  await act(async () => { document.dispatchEvent(new Event('selectionchange')) })
  const queries = vi.spyOn(thread, 'querySelectorAll')
  // A fresh selection read after a DOM write can force synchronous layout in
  // Chromium. A label-only commit must not revalidate the mounted records.
  const getSelection = window.getSelection.bind(window)
  let afterCommit = 0
  const sample = vi.spyOn(window, 'getSelection').mockImplementation(() => {
    if (thread.textContent?.includes('Updated adjacent control')) afterCommit++
    return getSelection()
  })
  await x.render(true, 'Updated adjacent control')
  sample.mockRestore()
  expect(afterCommit).toBe(0)
  expect(x.view().reading!.records).toBe(records)
  expect(thread.textContent).toContain('Updated adjacent control')
  expect(selection.getRangeAt(0)).toBe(range)
  expect(range.startContainer).toBe(text)
  expect(queries.mock.calls.filter(([selector]) => selector === '[data-conversation-layout-key]')).toHaveLength(0)
})

it('a held source failure remains an operation service error while displayed coverage stays with its accepted body', async () => {
  const x = await fixture()
  // Until both cuts and the watch are settled, changes() may only join the opening captured page.
  await wait(() => {
    const state = x.view().inspect()
    expect(state).toMatchObject({ dirty: false, inFlight: false, watch: { bound: true, binding: false } })
    expect(state.snapshot!.window.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(expect.arrayContaining(['captured', 'native']))
  })
  const accepted = x.view().snapshot!, before = x.f.nativeChanges.mock.calls.length
  const failure = new AgentMuxError('Exact native read temporarily unavailable.', 'AGENT_SESSION_HISTORY_UNAVAILABLE')
  x.hold(true)
  x.f.nativeChanges.mockRejectedValueOnce(failure)
  await act(async () => { await x.view().changes() })
  expect(x.f.nativeChanges.mock.settledResults[before]).toEqual({ type: 'rejected', value: failure })
  expect(x.view().held).toBe(true); expect(x.view().snapshot).toBe(accepted)
  expect(x.view().snapshot!.coverage).toEqual(accepted.coverage)
  expect(x.view().error, 'An accurately failed current read needs a service action even while its frame is held').toBeTruthy()
  expect(x.view().error!.message).toContain('Exact native read temporarily unavailable')
  expect(x.view().observationError).toBeNull(); expect(x.host.textContent).toContain('Original selected body')
  x.hold(false); await act(async () => x.view().acceptHeld())
  expect(x.view().snapshot!.coverage.find(source => source.source.kind === 'native')!.current).toBe('unavailable')
  expect(x.view().error).toBeTruthy()
})
