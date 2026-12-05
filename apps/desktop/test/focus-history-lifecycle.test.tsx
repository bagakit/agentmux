// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryDescriptor } from '@agentmux/core'
import type { RuntimeEvent } from '../src/shared/contracts'
import { projectDesktopRuntimeEvent } from '../src/main/session-continuity-display'
import { api } from '../src/renderer/src/lib/api'
import { useFocusHistorySources, type FocusHistoryCatalogue } from '../src/renderer/src/lib/focus-history-sources'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { agentCreationFixture } from './helpers/agent-creation-fixture'

const dom = composerDOM()
let catalogue: FocusHistoryCatalogue, listeners: Set<(event: RuntimeEvent) => void>, visible: DocumentVisibilityState
const source = (hostId = 'local', agentSessionId = 'same-session', state: AgentSessionHistoryDescriptor['state'] = 'active'): AgentSessionHistoryDescriptor => ({ hostId, agentSessionId, state })
const active = (hostId = 'local', id = 'same-session'): RuntimeEvent => ({ type: 'core', hostId,
  event: projectDesktopRuntimeEvent({ type: 'agent-session', session: { ...agentCreationFixture(composerSession(id)), hostId } }) })
const removed = (hostId = 'local', id = 'same-session'): RuntimeEvent => ({ type: 'core', hostId,
  event: { type: 'run-removed', agentSessionId: id, run: { runId: 'original-run' }, evidence: { source: 'run-process', observedAt: 1 } } })
function Catalogue({ enabled = true }: { enabled?: boolean }) {
  catalogue = useFocusHistorySources(enabled, undefined, false)
  return <output>{catalogue.error ?? catalogue.sources.map(item => item.hostId + ':' + item.agentSessionId + ':' + item.state).join(',')}</output>
}
async function emit(...events: RuntimeEvent[]) {
  await act(async () => { for (const event of events) for (const listener of [...listeners]) listener(event) })
}
function deferred() {
  let resolve!: (sources: AgentSessionHistoryDescriptor[]) => void
  const promise = new Promise<AgentSessionHistoryDescriptor[]>(done => { resolve = done })
  return { promise, resolve }
}
beforeEach(() => {
  visible = 'visible'; listeners = new Set()
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible)
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(listener => { listeners.add(listener); return () => { listeners.delete(listener) } })
})

const local = { hostId: 'local', agentSessionId: 'same-session' }
const answer = (source: AgentSessionHistoryDescriptor) => ({ reference: { hostId: source.hostId, agentSessionId: source.agentSessionId }, source, issue: null })
const retired = source('local', local.agentSessionId, 'retired')

it('invalidates new exact Host identities and reopened sources without rescanning ordinary Session ticks', async () => {
  const original = [source(), source('local', 'closed', 'retired')]
  const read = vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: original, warnings: [] })
  const lookup = vi.spyOn(api.sessions, 'historySource').mockResolvedValueOnce(answer(source('other-host'))).mockResolvedValueOnce(answer(source('local', 'closed')))
  await dom.render(<Catalogue />)
  await emit(...Array.from({ length: 100 }, () => active()))
  expect(lookup).not.toHaveBeenCalled()
  await emit(...Array.from({ length: 100 }, () => active('other-host')))
  expect(lookup).toHaveBeenCalledExactlyOnceWith({ ...local, hostId: 'other-host' })
  await emit(active('local', 'closed'))
  expect(lookup).toHaveBeenLastCalledWith({ hostId: 'local', agentSessionId: 'closed' })
  await emit(...Array.from({ length: 100 }, () => active('local', 'closed')))
  expect(lookup).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenCalledOnce()
  expect(catalogue.sources).toEqual([source(), source('local', 'closed'), source('other-host')])
})

it.each([1, 100, 1000])('reads only the affected identity with %i unrelated retired sources', async count => {
  const unrelated = Array.from({ length: count }, (_, index) => source('remote', String(index), 'retired'))
  const inventory = vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [source(), ...unrelated], warnings: [] })
  const lookup = vi.spyOn(api.sessions, 'historySource').mockResolvedValue(answer(retired))
  await dom.render(<Catalogue />)
  await emit(removed())
  expect(inventory).toHaveBeenCalledOnce()
  expect(lookup).toHaveBeenCalledExactlyOnceWith(local)
  expect(catalogue.sources[0]).toBe(retired)
  expect(catalogue.sources.slice(1).every((item, index) => item === unrelated[index])).toBe(true)
  expect(catalogue.sources).toHaveLength(count + 1)
  expect(catalogue.available).toBe(true)
})

it('does not mark an absent active Session as observed and clears only its own warning on recovery', async () => {
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
  const lookup = vi.spyOn(api.sessions, 'historySource').mockResolvedValueOnce({ reference: local, source: null, issue: null })
    .mockResolvedValueOnce(answer(source('other-host'))).mockResolvedValueOnce(answer(source()))
  await dom.render(<Catalogue />); await emit(active())
  expect(catalogue.available).toBe(false)
  expect(catalogue.warnings).toContainEqual(expect.objectContaining({ hostId: 'local', code: 'HISTORY_COVERAGE_UNCONFIRMED' }))
  await emit(active('other-host'))
  expect(catalogue.error).not.toBeNull()
  await emit(active()); expect(lookup).toHaveBeenCalledTimes(3)
  expect(catalogue.sources).toEqual([source('other-host'), source()])
  expect(catalogue.available).toBe(true)
})

it('drains a lifecycle invalidation received during the original catalogue read without overlapping reads', async () => {
  const first = deferred(), second = deferred()
  const read = vi.spyOn(api.sessions, 'historySources').mockReturnValueOnce(first.promise.then(sources => ({ sources, warnings: [] })))
  const lookup = vi.spyOn(api.sessions, 'historySource').mockReturnValueOnce(second.promise.then(([item]) => answer(item!)))
  await dom.render(<Catalogue />); await emit(removed())
  expect(lookup).not.toHaveBeenCalled()
  await act(async () => first.resolve([source()]))
  expect(lookup).toHaveBeenCalledExactlyOnceWith(local); expect(catalogue.loading).toBe(true)
  await act(async () => second.resolve([retired]))
  expect(catalogue.sources).toEqual([retired]); expect(catalogue.available).toBe(true)
  expect(read).toHaveBeenCalledOnce()
})

it('preserves a newer reopen invalidation through an older in-flight catalogue and subsequent ordinary ticks', async () => {
  const pending = deferred()
  const read = vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [source()], warnings: [] })
  const lookup = vi.spyOn(api.sessions, 'historySource').mockReturnValueOnce(pending.promise.then(([item]) => answer(item!))).mockResolvedValueOnce(answer(source()))
  await dom.render(<Catalogue />)
  await emit(removed(), active())
  expect(lookup).toHaveBeenCalledOnce()
  await act(async () => pending.resolve([retired]))
  expect(lookup).toHaveBeenCalledTimes(2); expect(catalogue.sources).toEqual([source()])
  await emit(...Array.from({ length: 100 }, () => active()))
  expect(read).toHaveBeenCalledOnce(); expect(lookup).toHaveBeenCalledTimes(2); expect(catalogue.available).toBe(true)
})

it('coalesces hidden lifecycle changes and fences a hidden late catalogue before resuming its original owner', async () => {
  const original = [source()], late = deferred()
  const read = vi.spyOn(api.sessions, 'historySources').mockResolvedValueOnce({ sources: original, warnings: [] })
    .mockResolvedValueOnce({ sources: [retired, source('other-host', local.agentSessionId, 'retired')], warnings: [] })
  const lookup = vi.spyOn(api.sessions, 'historySource').mockReturnValueOnce(late.promise.then(([item]) => answer(item!)))
  await dom.render(<Catalogue />)
  await emit(removed()); expect(lookup).toHaveBeenCalledOnce()
  await act(async () => { visible = 'hidden'; document.dispatchEvent(new Event('visibilitychange')) })
  await emit(removed(), active('other-host'), removed('other-host'))
  await act(async () => late.resolve([retired]))
  expect(catalogue.sources).toBe(original); expect(catalogue.error).toBeNull(); expect(read).toHaveBeenCalledOnce()
  await act(async () => { visible = 'visible'; document.dispatchEvent(new Event('visibilitychange')) })
  expect(read).toHaveBeenCalledTimes(2); expect(catalogue.sources[0]).toBe(retired)
  expect(lookup).toHaveBeenCalledOnce()
})

it('retains the original catalogue and explicit retry after a lifecycle read fails', async () => {
  const original = [source()]
  const read = vi.spyOn(api.sessions, 'historySources').mockResolvedValueOnce({ sources: original, warnings: [] })
  const lookup = vi.spyOn(api.sessions, 'historySource').mockRejectedValueOnce(Error('Original lifecycle source unavailable')).mockResolvedValueOnce(answer(retired))
  await dom.render(<Catalogue />); await emit(removed())
  expect(catalogue.sources).toBe(original); expect(catalogue.error).toContain('Original lifecycle source unavailable')
  expect(catalogue.available).toBe(false); expect(read).toHaveBeenCalledOnce()
  await act(async () => catalogue.refresh())
  expect(catalogue.sources).toEqual([retired]); expect(catalogue.error).toBeNull()
  expect(lookup).toHaveBeenCalledTimes(2); expect(read).toHaveBeenCalledOnce()
})

it('tracks lifecycle invalidation while disabled and ignores removal without an exact Session identity', async () => {
  const original = [source()], retired = [source('local', 'same-session', 'retired')]
  const read = vi.spyOn(api.sessions, 'historySources').mockResolvedValueOnce({ sources: original, warnings: [] }).mockResolvedValueOnce({ sources: retired, warnings: [] })
  await dom.render(<Catalogue />)
  const event = removed(); if (event.type !== 'core' || event.event.type !== 'run-removed') throw Error('Exact fixture required')
  delete event.event.agentSessionId
  await emit(event); expect(read).toHaveBeenCalledTimes(1)
  await dom.render(<Catalogue enabled={false} />); await emit(removed(), removed())
  expect(read).toHaveBeenCalledTimes(1); expect(catalogue.sources).toBe(original)
  await dom.render(<Catalogue />)
  expect(read).toHaveBeenCalledTimes(2); expect(catalogue.sources).toBe(retired)
})


it('keeps an exact confirmed deleted terminal through stale lifecycle ticks and an older in-flight body catalogue', async () => {
  const pending = deferred(), old = { ...source('local', 'same-session', 'retired'), retiredAt: 1,
    history: { providerId: 'codex', executorId: 'codex', workspacePath: '/private/synthetic-history' } } as AgentSessionHistoryDescriptor
  const read = vi.spyOn(api.sessions, 'historySources').mockReturnValueOnce(pending.promise.then(sources => ({ sources, warnings: [] })))
    .mockResolvedValue({ sources: [old], warnings: [] })
  await dom.render(<Catalogue />)
  const receipt = { hostId: 'local', agentSessionId: 'same-session', retiredAt: 1, persistence: 'confirmed' as const,
    deletion: { operationId: 'original-delete', retirementRevision: '1'.repeat(64), deletedAt: 2, phase: 'pending' as const } }
  await act(async () => catalogue.acceptDeletion(receipt))
  await emit(active(), removed())
  await act(async () => pending.resolve([old]))
  expect(catalogue.sources, 'delete-terminal-survives-stale-lifecycle-and-body-catalogue').toEqual([{ hostId: receipt.hostId, agentSessionId: receipt.agentSessionId,
    state: 'deleted', retiredAt: receipt.retiredAt, recordDeletion: receipt.deletion }])
  expect(catalogue.sources[0]!.history, 'delete-terminal-does-not-republish-history-descriptor').toBeUndefined()
  expect(read.mock.calls.length).toBeGreaterThan(0)
  await emit(...Array.from({ length: 20 }, () => active()))
  expect(catalogue.sources[0]!.state).toBe('deleted')
})

it('rechecks a retained change outside the first page after the reader returns', async () => {
  const first = source('local', 'first')
  const read = vi.spyOn(api.sessions, 'historySources').mockResolvedValueOnce({ sources: [source()], warnings: [] })
    .mockResolvedValueOnce({ sources: [first], next: [{ hostId: 'local', agentSessionId: 'first' }], warnings: [] })
  const exact = vi.spyOn(api.sessions, 'historySource').mockResolvedValueOnce(answer(retired))
  await dom.render(<Catalogue />)
  await dom.render(<Catalogue enabled={false} />)
  await emit(removed(), removed())
  expect(exact).not.toHaveBeenCalled()
  await dom.render(<Catalogue />)
  expect(read).toHaveBeenCalledTimes(2)
  expect(exact).toHaveBeenCalledExactlyOnceWith(local)
  expect(catalogue.sources).toEqual([retired, first])
  expect(catalogue.error).toBeNull()
})

it('does not let a late continuation republish a deleted source when a reader was hidden', async () => {
  const page = deferred()
  const first = source('local', 'first')
  vi.spyOn(api.sessions, 'historySources').mockResolvedValueOnce({ sources: [first], next: [{ hostId: 'local', agentSessionId: 'first' }], warnings: [] })
    .mockReturnValueOnce(page.promise.then(sources => ({ sources, warnings: [] })))
    .mockResolvedValueOnce({ sources: [first], warnings: [] })
  await dom.render(<Catalogue />)
  await act(async () => catalogue.loadMore!())
  await dom.render(<Catalogue enabled={false} />)
  const recordDeletion = { operationId: 'delete', retirementRevision: '1'.repeat(64), deletedAt: 2, phase: 'complete' as const }
  await emit({ type: 'core', hostId: 'local', event: { type: 'agent-session-record-deleted', agentSessionId: local.agentSessionId, retiredAt: 1, recordDeletion } })
  await act(async () => page.resolve([retired]))
  await dom.render(<Catalogue />)
  expect(catalogue.sources).toEqual([first, { ...local, state: 'deleted', retiredAt: 1, recordDeletion }])
  expect(catalogue.error).toBeNull()
})

it('retries an absent reopen even when the previous confirmed state was active', async () => {
  const pending = deferred()
  const read = vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [source()], warnings: [] })
  const lookup = vi.spyOn(api.sessions, 'historySource')
    .mockReturnValueOnce(pending.promise.then(([item]) => answer(item!)))
    .mockResolvedValueOnce({ reference: local, source: null, issue: null })
    .mockResolvedValueOnce(answer(source()))
  await dom.render(<Catalogue />)
  await emit(removed(), active())
  await act(async () => pending.resolve([source()]))
  expect(catalogue.error).not.toBeNull()
  await act(async () => catalogue.refresh())
  expect(lookup).toHaveBeenCalledTimes(3)
  expect(catalogue.error).toBeNull()
  expect(catalogue.available).toBe(true)
  expect(read).toHaveBeenCalledOnce()
})
