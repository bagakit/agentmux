// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { agentTimelineAppendPreview } from '@agentmux/core/timeline'
import { fixture, NOW } from './fixtures/focus-history-public'
import { composerSession } from './helpers/composer-dom-fixture'
import { LauncherResumePicker } from '../src/renderer/src/components/LauncherResumePicker'
import { SessionConnectingSurface } from '../src/renderer/src/components/SessionConnectingSurface'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { SessionRecap } from '../src/renderer/src/components/SessionRecap'
import { SessionResultReview } from '../src/renderer/src/components/SessionResultReview'
import { api } from '../src/renderer/src/lib/api'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { useAppStore } from '../src/renderer/src/store'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
vi.mock('../src/renderer/src/components/ActivityView', () => ({ ActivityView: () => null }))

const URL = 'https://original-review.example.test/'
const DRAFT = 'Keep editing the original draft'

async function coldHistory() {
  const h = await fixture([], 2, { native: false, retire: false, sourceHostId: 'local' })
  const { hostId } = h.reference
  const workspace = { id: 'original-review-workspace', name: 'Original workspace', hostId, path: h.directory, kind: 'folder' as const }
  const sessions = await Promise.all(Array.from({ length: 2 }, async (_, index) => {
    const id = `archived-${index}`, run = { runId: `not-controlled-${id}` }
    const session = { ...composerSession(id, 'claude'), label: `Original result ${index}`, hostId, workspacePath: h.directory,
      status: { state: 'done' as const, source: 'native-hook' as const, observedAt: NOW - index },
      processState: 'exited' as const, updatedAt: NOW - index, control: { kind: 'agent' as const, hostId, agentSessionId: id, run } }
    await h.store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: {
      id: 'saved-result', agentSessionId: id, kind: 'assistant_message', status: 'complete', source: 'native-hook',
      title: 'Saved result', content: index === 0 ? `Original completed result ${URL}` : 'Another retained result',
      createdAt: NOW - index, updatedAt: NOW - index
    } })
    return session
  }))
  useAppStore.setState(state => ({ sessions, timelines: {}, agentComposerDrafts: { [sessions[0]!.id]: DRAFT },
    config: { ...state.config!, hosts: [{ id: hostId, kind: 'ssh', hostname: 'unused.invalid', label: 'Original Host' }], workspaces: [workspace] } }))
  return { ...h, workspace, original: sessions[0]!, other: sessions[1]! }
}

it('opened result Review reads its saved targets from the original source and retries only that history', async () => {
  const h = await coldHistory()
  const error = new Error('The original review history is temporarily unavailable')
  h.calls.timeline.mockRejectedValueOnce(error)
  await act(async () => h.root.render(<SessionPane sessionId={h.original.id} surfaceKind="agent" interactiveResize={false}
    visible readOnly linkOrigin={{ workspaceId: h.workspace.id, tabGroupId: 'original-review-group' }} />))
  expect(h.calls.timeline).not.toHaveBeenCalled()
  await h.click('Turn ended · Review Agent result')
  await h.wait(() => expect(h.element.querySelector('.session-result-review__details')?.textContent).toContain(error.message))
  expect(h.element.querySelector('.session-result-review__details')?.textContent).toContain('Continue in Session')
  await h.button('Retry history')
  await h.wait(() => expect(h.element.querySelector(`.session-result-review__details [title="${URL}"]`)).not.toBeNull())
  expect(h.calls.timeline.mock.calls.map(([control]) => control.agentSessionId)).toEqual([h.original.id, h.original.id])
  expect(useAppStore.getState().timelines[h.other.id]).toBeUndefined()
  expect(useAppStore.getState().agentComposerDrafts[h.original.id]).toBe(DRAFT)
})

it('Launcher Resume reads a selected captured-only result without preloading another saved Session', async () => {
  const h = await coldHistory()
  await act(async () => h.root.render(<LauncherResumePicker workspace={h.workspace} />))
  expect(h.calls.timeline).not.toHaveBeenCalled()
  await h.button('Resume')
  const details = () => document.querySelector('[aria-label="Selected Session details"]')
  await h.wait(() => expect(details()?.textContent).toContain(`Original completed result ${URL}`))
  expect(details()?.textContent).toContain('Captured conversation')
  expect([...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Resume Session')?.disabled).toBe(false)
  expect(h.calls.timeline.mock.calls.map(([control]) => control.agentSessionId)).toEqual([h.original.id])
  expect(useAppStore.getState().timelines[h.other.id]).toBeUndefined()

  const another = document.querySelector<HTMLButtonElement>(`[role="option"][data-resume-key="${h.other.id}"]`)
  expect(another).not.toBeNull()
  await act(async () => another!.click())
  await h.wait(() => expect(details()?.textContent).toContain('Another retained result'))
  expect(h.calls.timeline.mock.calls.map(([control]) => control.agentSessionId)).toEqual([h.original.id, h.other.id])
})

it('releases a captured Review window after its last reader and reopens the updated original record', async () => {
  const h = await coldHistory()
  const { id, control } = h.original
  const origin = { workspaceId: h.workspace.id, tabGroupId: 'original-review-group' }
  const render = (first: boolean, second: boolean) => act(async () => h.root.render(<>
    <SessionResultReview sessionId={id} origin={origin} surfaceAnchor="--first" visible={first} />
    <SessionResultReview sessionId={id} origin={origin} surfaceAnchor="--second" visible={second} />
  </>))
  const open = async (index = 0) => act(async () => {
    const trigger = h.element.querySelectorAll<HTMLButtonElement>('.session-result-review__trigger')[index]
    expect(trigger).toBeDefined()
    trigger!.click()
  })
  const reviewDetails = () => h.element.querySelectorAll('.session-result-review__details')
  const observedHistory = () => useAppStore.getState().timelines[id]
  const expectSummaryOnly = () => {
    expect(observedHistory()?.bodyAvailable).toBe(false)
    expect(observedHistory()?.items.every(item => item.content === undefined)).toBe(true)
  }
  await render(true, true)
  await open(0)
  await h.wait(() => expect(h.element.querySelector(`[title="${URL}"]`)).not.toBeNull())
  await open(1)
  expect(reviewDetails()).toHaveLength(2)
  expect(h.calls.timeline).toHaveBeenCalledExactlyOnceWith(control)
  await render(false, true)
  expect(observedHistory()?.items).not.toHaveLength(0)
  expect(reviewDetails()).toHaveLength(1)
  const operationId = 'original-late-input'
  const prompt = 'Original submitted input'
  useAppStore.setState({ agentSteerQueues: { [id]: [{ operationId, text: prompt, status: 'deferred',
    awaitingExplicitSend: true, promptCondition: { expectedRun: control.run, afterSubmissionId: null } }] } })
  await render(false, false)
  expect(observedHistory()?.items.find(item => item.id === 'saved-result')?.content).toContain(URL)

  const receipt = await h.store.applyTimelineMutation({ type: 'append', agentSessionId: control.agentSessionId, item: {
    id: `prompt:${operationId}`, agentSessionId: id, kind: 'user_message', status: 'complete', source: 'user',
    title: 'Original input', content: prompt, createdAt: NOW + 1, updatedAt: NOW + 1
  } })
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: control.hostId, event: {
    type: 'agent-timeline', agentSessionId: id, sourceHostId: control.hostId, revision: receipt.revision,
    stream: receipt.stream, position: receipt.position, mutation: receipt.mutation,
    evidence: { source: 'native-hook', observedAt: NOW + 1, run: control.run }
  } }))
  await h.wait(() => expect(observedHistory()?.revision).toBe(receipt.revision))
  expect(observedHistory()?.items.map(item => item.id)).toContain(`prompt:${operationId}`)
  expect(useAppStore.getState().agentSteerQueues[id]).toBeUndefined()
  expectSummaryOnly()
  const readsAfterReceipt = h.calls.timeline.mock.calls.length

  // An original committed update arriving when nobody reads must not hydrate this
  // closed presentation. The next explicit open reads that update from Core.
  const nextUrl = 'https://updated-review.example.test/'
  const commit = await h.store.applyTimelineMutation({ type: 'update', agentSessionId: control.agentSessionId,
    itemId: 'saved-result', updatedAt: NOW + 2, content: `Updated original result ${nextUrl}` })
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: control.hostId, event: {
    type: 'agent-timeline', agentSessionId: control.agentSessionId, sourceHostId: control.hostId, revision: commit.revision,
    stream: commit.stream, position: commit.position, mutation: commit.mutation,
    evidence: { source: 'native-hook', observedAt: NOW + 2, run: control.run }
  } }))
  expectSummaryOnly()
  expect(h.calls.timeline).toHaveBeenCalledTimes(readsAfterReceipt)

  const closedHistory = observedHistory()
  const late = Promise.withResolvers<Awaited<ReturnType<typeof api.sessions.timeline>>>()
  h.calls.timeline.mockReturnValueOnce(late.promise)
  await render(true, false)
  await open()
  await render(false, false)
  await act(async () => late.resolve(await h.store.loadTimeline(control.agentSessionId)))
  expect(observedHistory()).toBe(closedHistory)

  await render(true, false)
  await open()
  await h.wait(() => expect(h.element.querySelector(`[title="${nextUrl}"]`)).not.toBeNull())
  expect(h.calls.timeline.mock.calls).toEqual(Array.from({ length: readsAfterReceipt + 2 }, () => [control]))
  expect(useAppStore.getState().sessions[0]?.control).toBe(control)
  expect(useAppStore.getState().agentComposerDrafts[id]).toBe(DRAFT)
})

it('holds no original bodies from an unopened live source and reads its exact saved result upon Review', async () => {
  const h = await fixture([], 2, { native: false, retire: false, sourceHostId: 'local' })
  const { hostId } = h.reference, id = 'archived-1', run = { runId: `not-controlled-${id}` }
  const control = { kind: 'agent' as const, hostId, agentSessionId: id, run }
  const workspace = { id: 'incoming-original-workspace', name: 'Workspace', hostId, path: h.directory, kind: 'folder' as const }
  const session = { ...composerSession(id, 'claude'), hostId, control, workspacePath: h.directory,
    status: { state: 'done' as const, source: 'native-hook' as const, observedAt: NOW } }
  useAppStore.setState(state => ({ sessions: [session], timelines: {}, agentSteerQueues: {}, agentComposerDrafts: { [id]: DRAFT },
    config: { ...state.config!, workspaces: [workspace] } }))
  const text = 'Original private load fixture '.repeat(4300)
  const bodies = Array.from({ length: 12 }, (_, index) => `${text}${index} ${index === 11 ? URL : ''}`)
  for (const [index, content] of bodies.entries()) {
    const at = NOW + index
    const commit = await h.store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: {
      id: `result-${index}`, agentSessionId: id, kind: 'assistant_message', status: 'complete', source: 'native-hook',
      title: 'Result', content, createdAt: at, updatedAt: at
    } })
    useAppStore.getState().applyEvent({ type: 'core', hostId, event: {
      type: 'agent-timeline', agentSessionId: id, sourceHostId: hostId, revision: commit.revision,
      stream: commit.stream, position: commit.position, mutation: commit.mutation,
      evidence: { source: 'native-hook', observedAt: at, run }
    } })
  }
  const closed = useAppStore.getState().timelines[id]
  expect(closed?.items).toHaveLength(12)
  expect(closed?.items.reduce((bytes, item) => bytes + Buffer.byteLength(item.content ?? ''), 0)).toBe(0)
  expect(agentContextForSession(session, closed, undefined, workspace, null).recap?.text).toContain('Original private load fixture')
  expect(h.calls.timeline).not.toHaveBeenCalled()

  await act(async () => h.root.render(<SessionResultReview sessionId={id} origin={{ workspaceId: workspace.id, tabGroupId: 'incoming-group' }}
    surfaceAnchor="--incoming" visible />))
  await h.button('Review')
  await h.wait(() => expect(h.element.querySelector(`[title="${URL}"]`)).not.toBeNull())
  expect(useAppStore.getState().timelines[id]?.items.map(item => item.content)).toEqual(bodies)
  expect(h.calls.timeline).toHaveBeenCalledExactlyOnceWith(control)
  expect(useAppStore.getState().sessions[0]?.control).toBe(control)
  expect(useAppStore.getState().agentComposerDrafts[id]).toBe(DRAFT)
})

it('keeps the original history gap readable on reopen without retaining its late reply after Review closes', async () => {
  const h = await coldHistory()
  const { id, control } = h.original
  const origin = { workspaceId: h.workspace.id, tabGroupId: 'original-review-group' }
  const render = (visible: boolean) => act(async () => h.root.render(<SessionResultReview sessionId={id}
    origin={origin} surfaceAnchor="--originalReview" visible={visible} />))
  await render(true)
  await h.button('Review')
  await h.wait(() => expect(h.element.querySelector(`[title="${URL}"]`)).not.toBeNull())

  const updatedUrl = 'https://after-original-gap.example.test/'
  await h.store.applyTimelineMutation({ type: 'update', agentSessionId: id, itemId: 'saved-result',
    updatedAt: NOW + 1, content: 'Original update omitted by the transport' })
  const commit = await h.store.applyTimelineMutation({ type: 'update', agentSessionId: id, itemId: 'saved-result',
    updatedAt: NOW + 2, content: `Original updated result ${updatedUrl}` })
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.sessions.timeline>>>()
  h.calls.timeline.mockReturnValueOnce(pending.promise)
  const saved = await h.store.loadTimeline(id)
  try {
    await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: control.hostId, event: {
      type: 'agent-timeline', agentSessionId: id, sourceHostId: control.hostId, revision: commit.revision,
      stream: commit.stream, position: commit.position, mutation: commit.mutation,
      evidence: { source: 'native-hook', observedAt: NOW + 2, run: control.run }
    } }))
    expect(h.calls.timeline.mock.calls).toEqual([[control], [control]])
    await render(false)
    const closed = useAppStore.getState().timelines[id]
    expect(closed?.bodyAvailable).toBe(false)
    await act(async () => pending.resolve(saved))
    expect(useAppStore.getState().timelines[id], 'a display gap must not retain late bodies after the last reader closes').toBe(closed)

    await render(true)
    await h.button('Review')
    await h.wait(() => expect(h.element.querySelector(`[title="${updatedUrl}"]`)).not.toBeNull())
    expect(h.calls.timeline.mock.calls).toEqual([[control], [control], [control]])
    expect(useAppStore.getState().sessions[0]?.control).toBe(control)
    expect(useAppStore.getState().agentComposerDrafts[id]).toBe(DRAFT)
    expect(useAppStore.getState().timelines[h.other.id]).toBeUndefined()
  } finally {
    pending.resolve(saved)
  }
})

it('keeps the original open Review while a preview crosses its full history read', async () => {
  const h = await coldHistory(), { id, control } = h.original
  await act(async () => h.root.render(<SessionResultReview sessionId={id}
    origin={{ workspaceId: h.workspace.id, tabGroupId: 'original-review-group' }} surfaceAnchor="--crossing" visible />))
  await h.button('Review')
  await h.wait(() => expect(h.element.querySelector(`[title="${URL}"]`)).not.toBeNull())
  const older = await h.store.loadTimeline(id)
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.sessions.timeline>>>()
  h.calls.timeline.mockReturnValueOnce(pending.promise)
  const reading = useAppStore.getState().resyncTimeline(id, { observationOnly: true })
  try {
    const nextUrl = 'https://crossing-original-preview.example.test/'
    const message = `Read this new answer ${nextUrl} ${'a'.repeat(4096)}`
    const commit = await h.store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: {
      id: 'preview-crossing', agentSessionId: id, kind: 'assistant_message', status: 'complete', source: 'native-hook',
      title: 'Current original answer', content: message,
      createdAt: NOW + 2, updatedAt: NOW + 2
    } })
    const preview = agentTimelineAppendPreview({ ...commit, type: 'agent-timeline', sourceHostId: control.hostId,
      evidence: { source: 'native-hook', run: control.run, observedAt: NOW + 2 } })!
    expect(preview.item.displayExcerpt).toHaveLength(800)
    await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: control.hostId, event: preview }))
    expect(useAppStore.getState().timelines[id]?.items.find(item => item.id === 'saved-result')?.content).toContain(URL)
    expect(useAppStore.getState().timelines[id]?.items.some(item => item.id === 'preview-crossing')).toBe(false)
    await act(async () => { pending.resolve(older); await reading })
    await h.wait(() => expect(h.element.querySelector(`[title="${nextUrl}"]`)).not.toBeNull())
    expect(h.calls.timeline.mock.calls).toEqual([[control], [control], [control]])
    expect(useAppStore.getState().timelines[id]?.items.find(item => item.id === 'preview-crossing')?.content).toBe(message)
    expect(useAppStore.getState().agentComposerDrafts[id]).toBe(DRAFT)
  } finally { pending.resolve(older); await reading }
})

it('a visible original restore stage reads one bounded captured recap when its native excerpt is unavailable', async () => {
  const h = await coldHistory()
  const readCaptured = vi.spyOn(api.sessions, 'readHistory')
  const restore = vi.fn()
  const render = (visible: boolean) => act(async () => h.root.render(<SessionConnectingSurface phase="restore"
    session={h.original.control} presentationId={h.original.id} surfaceKind="agent" visible={visible}
    actions={<button type="button" onClick={restore}>Continue original</button>} />))
  await render(false)
  expect(readCaptured).not.toHaveBeenCalled()
  expect(h.calls.page).not.toHaveBeenCalled()
  await render(true)
  await h.wait(() => expect(h.element.querySelector('.session-recap__excerpt')?.textContent ?? '').toContain(`Original completed result ${URL}`))
  expect(h.element.querySelector('.session-recap__source')?.textContent).toContain('Captured conversation')
  expect(h.calls.page.mock.calls).toHaveLength(1)
  await h.button('Continue original')
  expect(restore).toHaveBeenCalledTimes(1)
  expect(readCaptured).toHaveBeenCalledExactlyOnceWith({ hostId: h.reference.hostId, agentSessionId: h.original.id },
    { source: 'captured', limit: 6 }, { signal: expect.any(AbortSignal) })
  expect(h.calls.timeline).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts[h.original.id]).toBe(DRAFT)
  await render(false)
  await render(true)
  expect(readCaptured).toHaveBeenCalledTimes(1)
})

it('reuses the original native recap on hide and reveal without rereading its source', async () => {
  const h = await fixture([{ id: 'original-recap', body: 'Original native recap', at: NOW }], 1, { retire: false })
  const render = (visible: boolean) => act(async () => h.root.render(<SessionRecap session={h.reference} visible={visible} context />))
  const recap = () => h.element.querySelector('.session-recap__excerpt')?.textContent
  await render(true)
  await h.wait(() => expect(recap()).toBe('Original native recap'))
  expect(h.element.textContent).toContain('All available saved records were read.')
  await render(false)
  await render(true)
  await h.wait(() => expect(recap()).toBe('Original native recap'))
  expect(h.calls.page.mock.calls).toEqual([[h.reference, { limit: 6 }]])
})
