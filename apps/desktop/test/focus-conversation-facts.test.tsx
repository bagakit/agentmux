// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { focusConversationReading, launcherTimelineRecap } from '@agentmux/client-ui/conversation-recap'
import { retainAgentTimelineWindows } from '@agentmux/core/timeline'
import type { AgentTimelineSnapshot } from '@agentmux/core'
import { conversationRevision, projectConversationSummary } from '@agentmux/core/conversation'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { useAppStore } from '../src/renderer/src/store'
import { createFocusProjectionSelector, createWorkspaceAgentContextsSelector, focusRecordFacts } from '../src/renderer/src/lib/focus-context'
import { compactCapturedTimeline } from '../src/renderer/src/lib/captured-timeline-presentation'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import type { RendererAgentTimelineSnapshot } from '../src/renderer/src/lib/session-state'

vi.mock('@agentmux/core/conversation', async original => {
  const actual = await original<typeof import('@agentmux/core/conversation')>()
  return { ...actual, projectConversationSummary: vi.fn(actual.projectConversationSummary) }
})
vi.mock('@agentmux/client-ui/conversation-recap', async original => {
  const actual = await original<typeof import('@agentmux/client-ui/conversation-recap')>()
  return { ...actual, focusConversationReading: vi.fn(actual.focusConversationReading) }
})
// Keep the original Focus, Store, Core projection and card. Isolate unrelated native paint and IO.
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
vi.mock('../src/renderer/src/lib/use-focus-hierarchy', () => ({ useFocusHierarchy: () => ({ facts: { topics: {}, worktrees: [] }, errors: [] }) }))
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { FocusNavigationPreview } from '../src/renderer/src/components/FocusNavigationPreview'

const project = vi.mocked(projectConversationSummary)
const initial = useAppStore.getState(), session = composerSession('facts-original'), foreign = composerSession('facts-foreign')
const workspace = composerConfig.workspaces[0]!
let root: Root, container: HTMLDivElement
function timeline(id = session.id, content = 'Original observed response'): AgentTimelineSnapshot {
  return { agentSessionId: id, sourceHostId: 'local', revision: 1, items: [{ id: 'reply', agentSessionId: id,
    kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Reply', content,
    createdAt: fixtureEpoch(0, 0, 1), updatedAt: fixtureEpoch(0, 0, 1) }] }
}
function input(accepted = timeline()) {
  return { sessions: [session], timelines: { [session.id]: accepted }, config: composerConfig, agentNames: {}, scratchTopicSnapshots: {} }
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useAppStore.setState({ ...input(), mainSurface: 'agents', tabs: {}, layouts: {}, recoveryCandidates: [],
    agentComposerDrafts: { [session.id]: 'Keep the original draft' } })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  project.mockClear()
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); useAppStore.setState(initial, true)
  project.mockClear(); vi.unstubAllGlobals()
})

it('reads only the newest reply when selecting the recap for the mounted Focus card', async () => {
  const { focusConversationReading: selectRecap } = await vi.importActual<typeof import('@agentmux/client-ui/conversation-recap')>('@agentmux/client-ui/conversation-recap')
  const accepted = timeline(), reply = accepted.items[0]!
  const items = [...Array.from({ length: 199 }, (_, index) => ({ ...reply, id: `past-${index}`, content: 'Older reply' })), reply]
  const reads: number[] = []
  const recap = vi.mocked(focusConversationReading)
  recap.mockClear()
  recap.mockImplementationOnce((records, latestId) => selectRecap(new Proxy(records, {
    get(target, property, receiver) {
      if (typeof property === 'string' && /^\d+$/.test(property)) reads.push(Number(property))
      return Reflect.get(target, property, receiver)
    }
  }), latestId))
  const original = input({ ...accepted, items })
  original.sessions = [{ ...session, status: { ...session.status, state: 'done' } }]
  useAppStore.setState(original)
  await act(async () => root.render(<GlobalFocusSurface />))
  expect(container.querySelector('.focus-context')?.getAttribute('aria-label')).toContain('Original observed response')
  expect(recap).toHaveBeenCalledTimes(1)
  expect(recap.mock.calls[0]![0]).toHaveLength(items.length)
  expect(reads).toHaveLength(1)
  expect(reads[0]).toBe(items.length - 1)
})

it('keeps the latest request on the mounted card when tools displace replies and another Agent authored an older input', async () => {
  const accepted = timeline(), reply = accepted.items[0]!
  const message = { ...reply, kind: 'user_message' as const, source: 'user' as const, publicContent: 'confirmed' as const }
  const peer = { ...message, id: 'peer', authorAgentSessionId: foreign.id, content: 'Earlier request from a peer' }
  const request = { ...message, id: 'request', authorHuman: true as const, content: 'Check the current delivery' }
  const activity = Array.from({ length: 250 }, (_, i) => ({ ...reply, id: `tool-${i}`, kind: 'tool_call' as const, content: 'Tool output' }))
  const captured = (items: AgentTimelineSnapshot['items'], revision: number) =>
    ({ ...accepted, revision, items: retainAgentTimelineWindows(items) })
  const facts = focusRecordFacts(projectConversationSummary({ agentSessionId: session.id, timeline: captured([peer], 1) }), peer.id)
  expect(facts.recap?.source).toBe('Last prompt')
  expect(facts.latest).toMatchObject({ currentResult: false, matchesRecap: true, detail: 'Prompt · Earlier request from a peer' })
  const items = [peer, reply, request]
  useAppStore.setState(input(captured(items, 2)))
  await act(async () => root.render(<GlobalFocusSurface />))
  const card = () => container.querySelector('.focus-context__recap')?.textContent
  expect(card()).toContain(request.content)
  const busy = compactCapturedTimeline(captured([...items, ...activity], 3), workspace.path)
  expect(busy.items.some(item => item.id === reply.id)).toBe(false)
  await act(async () => useAppStore.setState({ timelines: { [session.id]: busy } }))
  expect(card()).toContain(request.content)
  expect(card()).not.toContain(peer.content)
  expect(project.mock.calls.at(-1)?.[0].timeline?.items.map(item => item.id)).toEqual([peer.id, request.id])
  const answer = { ...reply, id: 'answer', content: 'Delivery checked' }
  await act(async () => useAppStore.setState(input(captured([...items, ...activity, answer], 4))))
  expect(card()).toContain(answer.content)
})

it('preserves reply priority, blank-reply semantics and prompt excerpts', () => {
  const entry = { kind: 'user-message' as const, role: 'message' as const, content: 'Original prompt' }
  const reply = { kind: 'assistant-message' as const, role: 'observation' as const, content: 'Last delivered reply' }
  const blank = { ...reply, content: ' \t' }
  expect(launcherTimelineRecap([reply, blank, entry])).toMatchObject({
    source: 'Last reply observation', reading: { text: reply.content }
  })
  expect(launcherTimelineRecap([entry, blank])).toBeNull()
  expect(launcherTimelineRecap([{ ...entry, content: 'Earlier prompt' }, entry, { ...entry, content: ' \n' }])).toMatchObject({
    source: 'Last prompt', reading: { text: entry.content }
  })
})

it('updates the mounted Focus card through the original status event without reprojecting unchanged text', async () => {
  const accepted = timeline(), other = timeline(foreign.id, 'Foreign observed response')
  const failed = { ...session, status: { ...session.status, state: 'error' as const, detail: 'Prior observation failed' } }
  useAppStore.setState({ sessions: [failed, foreign], timelines: { [session.id]: accepted, [foreign.id]: other } })
  await act(async () => root.render(<GlobalFocusSurface />))
  expect(project.mock.calls.map(([value]) => value.agentSessionId).sort()).toEqual([foreign.id, session.id].sort())
  let row = container.querySelector<HTMLElement>(`[data-session-id="${session.id}"].focus-context`)!
  expect(row).not.toBeNull(); expect(row.getAttribute('aria-label')).toContain('Original observed response')
  project.mockClear()
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
    type: 'agent-status', agentSessionId: session.id, state: 'error', detail: 'The original observation failed',
    evidence: { source: 'native-hook', run: session.control.run, observedAt: session.status.observedAt + 1 }
  } }))
  expect(useAppStore.getState().timelines[session.id]).toBe(accepted)
  expect(container.querySelector(`[data-session-id="${session.id}"].focus-context`)).toBe(row)
  expect(row.dataset.bucket).toBe('attention')
  expect(row.textContent).toContain('The original observation failed')
  expect(project).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState({ agentNames: { [session.id]: 'Renamed original' } }))
  expect(row.textContent).toContain('Renamed original'); expect(project).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Keep the original draft')
  expect(useAppStore.getState().sessions.find(value => value.id === session.id)?.control.run).toEqual(session.control.run)
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
    type: 'agent-status', agentSessionId: session.id, state: 'done',
    evidence: { source: 'native-hook', run: session.control.run, observedAt: session.status.observedAt + 2 }
  } }))
  row = container.querySelector<HTMLElement>(`[data-session-id="${session.id}"].focus-context`)!
  expect(row.dataset.bucket).toBe('results'); expect(project).not.toHaveBeenCalled()

  const changed = { ...accepted, revision: 2, items: [{ ...accepted.items[0]!, content: 'Changed observed response' }] }
  await act(async () => useAppStore.setState({ timelines: { [session.id]: changed, [foreign.id]: other } }))
  expect(row.getAttribute('aria-label')).toContain('Changed observed response')
  expect(row.getAttribute('aria-label')).not.toContain('Original observed response')
  expect(project.mock.calls.map(([value]) => value.agentSessionId)).toEqual([session.id])
})

it('keeps current classification and full recap while only presentation facts change', () => {
  const body = 'Complete original response. '.repeat(120), accepted = timeline(session.id, body)
  const select = createFocusProjectionSelector(), original = input(accepted), before = select(original).contexts[0]!
  expect(project).toHaveBeenCalledTimes(1); expect(before.recap?.reading?.text).toBe(body.trim())
  project.mockClear()
  const updated = { ...session, status: { ...session.status, state: 'done' as const } }
  const after = select({ ...original, sessions: [updated], agentNames: { [session.id]: 'Updated name' } }).contexts[0]!
  expect(after.name).toBe('Updated name'); expect(after.bucket).toBe('results')
  expect(after.recap).toBe(before.recap); expect(after.recap?.reading?.truncated).toBe(false)
  expect(project).not.toHaveBeenCalled()
  project.mockClear()
  const next = { ...accepted, revision: 2, items: [...accepted.items, { ...accepted.items[0]!, id: 'next-request', kind: 'user_message' as const, content: 'Continue with this request' }] }
  const changed = select({ ...original, sessions: [updated], timelines: { [session.id]: next } }).contexts[0]!
  expect(project).toHaveBeenCalledTimes(1); expect(changed.bucket).toBe('idle')
  expect(project.mock.results[0]!.value.at(-1)?.content).toBe('Continue with this request')
  expect(changed.detailIsRecap).toBe(false)
  expect(changed.recap?.reading?.text).toBe('Continue with this request')
})

it('reuses Core conversation facts when an admitted status clears only live tool provenance', async () => {
  const accepted: RendererAgentTimelineSnapshot = { ...timeline(), liveTool: { itemId: 'active-tool', hostId: session.hostId,
    runId: session.control.run.runId, epoch: 1, observedAt: session.status.observedAt, startedAt: session.status.observedAt } }
  const failed = { ...session, status: { ...session.status, state: 'error' as const, detail: 'Prior observation failed' } }
  useAppStore.setState({ sessions: [failed], timelines: { [session.id]: accepted } })
  await act(async () => root.render(<GlobalFocusSurface />))
  const row = container.querySelector<HTMLElement>(`[data-session-id="${session.id}"].focus-context`)!
  expect(row.getAttribute('aria-label')).toContain('Original observed response')
  expect(project).toHaveBeenCalledTimes(1); project.mockClear()
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
    type: 'agent-status', agentSessionId: session.id, state: 'error', detail: 'Current observation failed',
    evidence: { source: 'native-hook', run: session.control.run, observedAt: session.status.observedAt + 1 }
  } }))
  const cleared = useAppStore.getState().timelines[session.id]!
  expect(cleared).not.toBe(accepted); expect(cleared).not.toHaveProperty('liveTool')
  expect(cleared.items).toBe(accepted.items); expect(cleared.stream).toBe(accepted.stream)
  expect(cleared.revision).toBe(accepted.revision); expect(cleared.sourceHostId).toBe(accepted.sourceHostId)
  expect(container.querySelector(`[data-session-id="${session.id}"].focus-context`)).toBe(row)
  expect(row.dataset.bucket).toBe('attention'); expect(row.textContent).toContain('Current observation failed')
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Keep the original draft')
  expect(useAppStore.getState().sessions[0]!.control.run).toEqual(session.control.run)
  expect(project).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState({ timelines: { [session.id]: { ...cleared,
    items: [{ ...cleared.items[0]!, content: 'Different accepted history at the same revision' }] } } }))
  expect(row.getAttribute('aria-label')).toContain('Different accepted history at the same revision')
  expect(project).toHaveBeenCalledTimes(1)
})

it('captures Core items and stream identities independently of the Timeline wrapper', () => {
  const accepted = timeline(), original = input(accepted), select = createFocusProjectionSelector()
  select(original); project.mockClear()
  accepted.items = [{ ...accepted.items[0]!, content: 'Replaced original items' }]
  expect(select({ ...original, timelines: { [session.id]: { ...accepted } } }).contexts[0]!.recap?.reading?.text).toBe('Replaced original items')
  expect(project).toHaveBeenCalledTimes(1); project.mockClear()
  accepted.stream = { epoch: 'same-source-epoch', sequence: 1, revision: accepted.revision, origin: 'beginning', gaps: [],
    positions: [{ id: accepted.items[0]!.id, firstSequence: 1, sequence: 1, revision: conversationRevision(accepted.items[0]) }] }
  select({ ...original, timelines: { [session.id]: { ...accepted } } })
  expect(project).toHaveBeenCalledTimes(1); project.mockClear()
  accepted.stream = { ...accepted.stream, sequence: 2, positions: [{ ...accepted.stream.positions[0]!, sequence: 2 }] }
  select({ ...original, timelines: { [session.id]: { ...accepted } } })
  expect(project).toHaveBeenCalledTimes(1)
})

it.each(['completed', 'interrupted', 'failed'] as const)('keeps the %s turn in its original Focus group across body release and restore', outcome => {
  const accepted = timeline(session.id, 'A long response '.repeat(500))
  const turnOutcome = outcome === 'failed'
    ? { status: outcome, failure: { code: 'failure', message: 'Failed', recovery: 'Retry', nativeTurnId: 'turn' } }
    : { status: outcome }
  accepted.items[0]!.turnOutcome = turnOutcome
  const original = input(accepted)
  original.sessions = [{ ...session, status: { ...session.status, state: 'done' } }]
  const compact = compactCapturedTimeline(accepted, session.workspacePath)
  expect(compact.items[0]).not.toHaveProperty('content')
  const select = createFocusProjectionSelector()
  for (const snapshot of [accepted, compact, structuredClone(accepted)]) {
    const row = select({ ...original, timelines: { [session.id]: snapshot } }).contexts[0]!
    expect(row.recap?.text).toContain('A long response')
    expect(row.bucket).toBe(outcome === 'completed' ? 'results' : 'idle')
    expect(row.lastCompletedAt).toBeUndefined()
  }
})

it('invalidates independently captured revision and source facts even if the input object is reused', () => {
  const accepted = timeline(), original = input(accepted), select = createFocusProjectionSelector()
  select(original); project.mockClear()
  accepted.items[0] = { ...accepted.items[0]!, content: 'New revision of original response' }; accepted.revision++
  const revised = select({ ...original, timelines: { ...original.timelines } }).contexts[0]!
  expect(project).toHaveBeenCalledTimes(1); expect(revised.recap?.reading?.text).toBe('New revision of original response')
  project.mockClear(); accepted.sourceHostId = 'another-source'
  const foreignHost = select({ ...original, timelines: { ...original.timelines } }).contexts[0]!
  expect(foreignHost).toMatchObject({ recap: null, lastActivityAt: null })
  expect(project).not.toHaveBeenCalled()
  project.mockClear(); accepted.agentSessionId = 'another-session'
  const changed = select({ ...original, timelines: { ...original.timelines } }).contexts[0]!
  expect(changed.recap).toBeNull()
  expect(project).not.toHaveBeenCalled()
  accepted.agentSessionId = session.control.agentSessionId
  accepted.sourceHostId = session.control.hostId
  const restored = select({ ...original, timelines: { ...original.timelines } }).contexts[0]!
  expect(restored.recap?.reading?.text).toBe('New revision of original response')
})

it.each(['metadata', 'full'] as const)('skips unrelated Store publications during %s Focus', mode => {
  const sessions = Array.from({ length: 64 }, (_, index) => composerSession(`focus-session-${index}`))
  const snapshots = Object.fromEntries(sessions.map(({ id }) => [id, timeline(id)]))
  let reads = 0
  const timelines = new Proxy(snapshots, {
    get(target, key, receiver) {
      if (Object.hasOwn(target, key)) reads++
      return Reflect.get(target, key, receiver)
    }
  })
  const store = { ...input(), sessions, timelines }
  const select = createFocusProjectionSelector()
  const first = select(store, true, mode)
  expect(reads).toBeGreaterThanOrEqual(sessions.length)
  reads = 0
  for (let event = 0; event < 20; event++) {
    const unrelated = { ...store, connectionObservation: event }
    expect(select(unrelated, true, mode)).toBe(first)
  }
  expect(reads, 'unrelated Store publications must not read Session timelines').toBe(0)
  const changed = snapshots[sessions[0]!.id]!
  changed.items = [{ ...changed.items[0]!, content: 'New published response' }]
  changed.revision++
  const updated = select({ ...store, timelines: { ...snapshots } }, true, mode)
  expect(updated.contexts[0]?.recap?.reading?.text).toBe('New published response')
  expect(updated.contexts[1]).toBe(first.contexts[1])
})

it('removes an optional native identity while reusing the unchanged conversation', () => {
  const original = input(), select = createFocusProjectionSelector()
  const before = select({ ...original, sessions: [{ ...session, nativeSessionId: 'original-native' }] }).contexts[0]!
  expect(before.nativeSessionId).toBe('original-native'); project.mockClear()
  const after = select({ ...original, sessions: [session] }).contexts[0]!
  expect(after).not.toHaveProperty('nativeSessionId')
  expect(after.recap).toBe(before.recap); expect(project).not.toHaveBeenCalled()
})

it('keeps the captured source epoch independent of the numeric revision', () => {
  const accepted = timeline(), select = createFocusProjectionSelector(), original = input(accepted)
  const stream = (epoch: string): NonNullable<AgentTimelineSnapshot['stream']> => ({ epoch, sequence: 1,
    revision: accepted.revision, origin: 'beginning', gaps: [], positions: [{ id: accepted.items[0]!.id,
      firstSequence: 1, sequence: 1, revision: conversationRevision(accepted.items[0]) }] })
  accepted.stream = stream('original-epoch')
  const before = select(original).contexts[0]!
  expect(before.recap?.reading?.text).toBe('Original observed response'); project.mockClear()
  accepted.items = [{ ...accepted.items[0]!, content: 'Response from another original epoch' }]
  accepted.stream = stream('next-epoch')
  const after = select({ ...original, timelines: { ...original.timelines } }).contexts[0]!
  expect(after.recap?.reading?.text).toBe('Response from another original epoch')
  expect(project).toHaveBeenCalledTimes(1)
})

it('retires removed Session facts and preserves empty and process-only observations', () => {
  const accepted = timeline(), original = input(accepted), select = createFocusProjectionSelector()
  select(original); project.mockClear()
  expect(select({ ...original, sessions: [] }).contexts).toEqual([])
  expect(select(original).contexts[0]!.recap?.reading?.text).toBe('Original observed response')
  expect(project).not.toHaveBeenCalled()
  const process = { ...accepted, revision: 2, items: [{ ...accepted.items[0]!, kind: 'tool_call' as const, toolName: 'inspect', content: 'Process details' }] }
  const observed = select({ ...original, timelines: { [session.id]: process } }).contexts[0]!
  expect(observed.recap).toBeNull(); project.mockClear()
  const renamed = select({ ...original, timelines: { [session.id]: process }, agentNames: { [session.id]: 'Process owner' } }).contexts[0]!
  expect(renamed.recap).toBeNull(); expect(project).not.toHaveBeenCalled()
  const empty = select({ ...original, timelines: { [session.id]: { ...accepted, revision: 3, items: [] } } }).contexts[0]!
  expect(empty.recap).toBeNull(); expect(project).toHaveBeenCalledTimes(1)
})

it('shares accepted conversation facts across the actual transient preview, Focus and Space directory', async () => {
  const accepted = timeline(), original = input(accepted)
  // Toggling the tooltip must keep the open Timeline reader mounted in the same slot.
  const views = (preview: boolean) => <>{preview && <FocusNavigationPreview />}<GlobalFocusSurface /></>
  original.sessions = [{ ...session, status: { ...session.status, state: 'done' } }]
  useAppStore.setState(original)
  await act(async () => root.render(<FocusNavigationPreview />))
  expect(container.querySelector('[data-preview-session]')?.textContent).toContain('Original observed response')
  expect(project).toHaveBeenCalledTimes(1)
  project.mockClear()
  await act(async () => root.render(views(true)))
  expect(container.querySelector('.focus-context')?.getAttribute('aria-label')).toContain('Original observed response')
  const directory = createWorkspaceAgentContextsSelector()
  expect(directory([session], original.timelines, {}, workspace, null)[0]!.recap?.reading?.text).toBe('Original observed response')
  expect(project).not.toHaveBeenCalled()
  await act(async () => root.render(views(false)))
  expect(container.querySelector('[data-preview-session]')).toBeNull()
  await act(async () => root.render(views(true)))
  expect(container.querySelector('[data-preview-session]')?.textContent).toContain('Original observed response')
  expect(useAppStore.getState().timelines[session.id]).toBe(accepted)
  expect(project).not.toHaveBeenCalled()
  accepted.revision++
  accepted.items[0] = { ...accepted.items[0]!, content: 'Current source response' }
  await act(async () => useAppStore.setState({ timelines: { ...original.timelines } }))
  expect(project).toHaveBeenCalledTimes(1)
  expect(container.querySelector('[data-preview-session]')?.textContent).toContain('Current source response')
  expect(container.querySelector('.focus-context')?.getAttribute('aria-label')).toContain('Current source response')
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Keep the original draft')
  expect(useAppStore.getState().sessions[0]?.control.run).toEqual(session.control.run)
  project.mockClear()
  await act(async () => root.render(<FocusNavigationPreview />))
  const released = useAppStore.getState().timelines
  expect(released[session.id]?.bodyAvailable).toBe(false)
  expect(released[session.id]?.items[0]).not.toHaveProperty('content')
  expect(container.querySelector('[data-preview-session]')?.textContent).toContain('Current source response')
  expect(directory([session], released, {}, workspace, null)[0]!.recap?.reading?.text).toBe('Current source response')
  expect(project).toHaveBeenCalledTimes(1)
})

it('validates shared source facts even for a fresh reader and seeds a reused Timeline wrapper', () => {
  const accepted = timeline(), original = input(accepted), first = createFocusProjectionSelector()
  first(original); project.mockClear()
  const wrapper = { ...accepted }
  first({ ...original, timelines: { [session.id]: wrapper } })
  createFocusProjectionSelector()({ ...original, timelines: { [session.id]: wrapper } })
  expect(project).not.toHaveBeenCalled()
  for (const change of [
    () => { wrapper.items = [{ ...wrapper.items[0]!, content: 'New items at the original revision' }] },
    () => { wrapper.revision++ },
    () => { delete wrapper.sourceHostId },
    () => { wrapper.stream = { epoch: 'next-epoch', sequence: 1, revision: wrapper.revision, positions: [], gaps: [], origin: 'beginning' } }
  ]) {
    change(); project.mockClear()
    createFocusProjectionSelector()({ ...original, timelines: { [session.id]: wrapper } })
    expect(project).toHaveBeenCalledTimes(1)
  }
  project.mockClear()
  wrapper.agentSessionId = foreign.control.agentSessionId
  wrapper.items[0] = { ...wrapper.items[0]!, agentSessionId: wrapper.agentSessionId, content: 'Other owner response' }
  const rejected = createFocusProjectionSelector()({ ...original, timelines: { [session.id]: wrapper } })
  expect(rejected.contexts[0]!.recap).toBeNull()
  expect(project).not.toHaveBeenCalled()
  const matched = createFocusProjectionSelector()({ ...original, sessions: [foreign], timelines: { [foreign.id]: wrapper } })
  expect(matched.contexts[0]!.recap?.reading?.text).toBe('Other owner response')
  expect(project.mock.calls.map(([input]) => input.agentSessionId)).toEqual([foreign.control.agentSessionId])
})

it('reuses the same small facts in the existing workspace selector and refreshes its actual owner', () => {
  const accepted = timeline(), select = createWorkspaceAgentContextsSelector()
  const before = select([session], { [session.id]: accepted }, {}, workspace, null)[0]!
  expect(project).toHaveBeenCalledTimes(1); project.mockClear()
  const next = { ...session, status: { ...session.status, state: 'done' as const } }
  const moved = { ...workspace, name: 'Updated workspace' }
  const after = select([next], { [session.id]: accepted }, { [session.id]: 'Renamed workspace Agent' }, moved, null)[0]!
  expect(after.recap).toBe(before.recap); expect(after.name).toBe('Renamed workspace Agent')
  expect(after.workspace).toBe(moved); expect(after.bucket).toBe('results'); expect(project).not.toHaveBeenCalled()
  accepted.revision++; accepted.items[0] = { ...accepted.items[0]!, content: 'Updated workspace response' }
  const revised = select([next], { [session.id]: accepted }, {}, moved, null)[0]!
  expect(project).toHaveBeenCalledTimes(1); expect(revised.recap?.reading?.text).toBe('Updated workspace response')
})
