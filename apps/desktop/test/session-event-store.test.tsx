// @vitest-environment happy-dom
import { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DesktopAgentSessionDisplay, RuntimeEvent } from '../src/shared/contracts'
import { ProjectActivity } from '../src/renderer/src/components/ProjectActivity'
import { useAppStore } from '../src/renderer/src/store'
import { rendererPerformance } from '../src/renderer/src/lib/renderer-performance'
import { parseRendererPerformanceSnapshot } from '@agentmux/core/control'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'

const original = useAppStore.getState()
let root: Root, container: HTMLDivElement, commits = 0
const session = () => ({ ...composerSession('event-owner'),
  agentSessionUpdatedAt: 1000, updatedAt: 1000,
  status: { state: 'working' as const, source: 'native-hook' as const, observedAt: 1000 } })
const statusEvent = (observedAt: number, state: 'waiting' | 'working' = 'working'): RuntimeEvent => ({
  type: 'core', hostId: session().control.hostId, event: { type: 'agent-status', agentSessionId: session().control.agentSessionId,
    state, evidence: { source: 'native-hook', observedAt, run: session().control.run } }
})
const snapshot = (): DesktopAgentSessionDisplay => ({
  kind: 'agent', agentSessionId: session().control.agentSessionId, providerId: session().providerId, executorId: session().executorId,
  hostId: session().hostId, workspacePath: session().workspacePath, createdAt: 1, updatedAt: 1000,
  run: session().control.run, retiredRuns: [], semanticStatus: { state: 'working', source: 'native-hook', observedAt: 1000 },
  turnUsage: { inputTokens: 11, outputTokens: 7, totalTokens: 18, observedAt: 2000 }
})
const sessionEvent = (value = snapshot()): RuntimeEvent => ({
  type: 'core', hostId: value.hostId, event: { type: 'agent-session', session: value }
})
function Activity() {
  const sessions = useAppStore(state => state.sessions)
  return <Profiler id="event-activity" onRender={() => commits++}><ProjectActivity sessions={sessions} /></Profiler>
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useAppStore.setState({ ...original, config: composerConfig, loading: false, sessions: [session(), composerSession('unrelated-owner')],
    agentSteerQueues: {}, pendingAgentLaunches: {}, timelines: {}, tabs: {}, layouts: {} }, true)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  await act(async () => root.render(<Activity />)); commits = 0
  expect(container.querySelector('.project-activity')).not.toBeNull()
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(original, true); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('attributes real Store events by protocol type while retaining noop, useful update and early-return behavior', async () => {
  const before = rendererPerformance.snapshot().sessionEvents, state = useAppStore.getState()
  await act(async () => useAppStore.getState().applyEvent(statusEvent(999)))
  expect(useAppStore.getState()).toBe(state); expect(commits).toBe(0)
  await act(async () => useAppStore.getState().applyEvent(sessionEvent()))
  const changed = useAppStore.getState()
  expect(changed.sessions[0]?.kind === 'agent' && changed.sessions[0].turnUsage?.totalTokens).toBe(18)
  expect(changed.sessions[1]).toBe(state.sessions[1]); expect(commits).toBeGreaterThan(0)
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: session().hostId,
    event: { type: 'control-endpoint-state', state: 'available', evidence: { source: 'run-process', observedAt: 2000 } } }))
  expect(useAppStore.getState()).toBe(changed)
  const after = rendererPerformance.snapshot().sessionEvents
  expect(after.count - before.count).toBe(3)
  for (const kind of ['agent-status', 'agent-session', 'control-endpoint-state'] as const) expect(after.byType[kind].count - before.byType[kind].count).toBe(1)
  expect(after.byType.unknown.count).toBe(before.byType.unknown.count)
})

function populatedSnapshot(size: number) {
  const base = snapshot()
  return {
    ...base,
    nativeHandle: { kind: 'provider', providerId: base.providerId, sessionId: 'payload-original-native' },
    nativeSubagents: { run: base.run, providerId: base.providerId, nativeSessionId: 'payload-original-native', unconfirmed: false,
      sessions: Array.from({ length: size }, (_, i) => ({ nativeAgentId: 'child-' + i, hookReceiptId: 'payload-hook-' + i,
        phase: 'running' as const, state: 'working' as const, observedAt: base.updatedAt })) },
    pendingInteraction: { request: { kind: 'question', id: 'original-request', agentSessionId: base.agentSessionId,
      evidence: { source: 'native-hook', observedAt: base.updatedAt, run: base.run },
      questions: [{ id: 'question', prompt: 'payload-question-' + 'x'.repeat(1024 * size), options: [], acceptsText: true }] } },
    creation: { createOperationId: 'original-create', createdRun: { ...base.run }, initialPrompt: 'not-requested' },
    toolExecution: { bindingId: 'original-binding', resourceHostId: 'resource', resourceRuntimeId: 'runtime', workspacePath: base.workspacePath },
    workPlacement: { agentHostId: base.hostId, resourceHostId: 'resource' }
  } satisfies DesktopAgentSessionDisplay
}

// Count only the synthetic ASCII payload entering structured clone, including inside larger objects.
function payloadBytes(value: unknown): number {
  if (typeof value === 'string' && value.startsWith('payload-')) return value.length
  if (!value || typeof value !== 'object') return 0
  return Object.values(value).reduce<number>((bytes, item) => bytes + payloadBytes(item), 0)
}

function eventOwner() {
  const row = useAppStore.getState().sessions[0]
  if (row?.kind !== 'agent' || row.id !== 'event-owner') throw Error('Expected the original Agent')
  return row
}

it.each([1, 256])('does not recopy unchanged question and child facts on replay or usage updates (%i children)', async size => {
  const source = populatedSnapshot(size)
  const clone = vi.spyOn(globalThis, 'structuredClone')
  const bytes = () => clone.mock.calls.reduce((sum, [value]) => sum + payloadBytes(value), 0)
  const publish = async () => {
    const frame = structuredClone(sessionEvent(source))
    expect(bytes()).toBeGreaterThan(1024 * size)
    clone.mockClear() // Transfer is complete before the renderer starts projecting.
    commits = 0
    let copied = 0
    await act(async () => {
      useAppStore.getState().applyEvent(frame)
      copied = bytes()
    })
    clone.mockClear()
    return copied
  }
  await publish()
  const before = useAppStore.getState(), row = eventOwner()
  expect(row.nativeSubagents?.sessions).toHaveLength(size)
  expect(row.pendingInteraction).toEqual(source.pendingInteraction.request)
  expect(container.querySelector('.project-activity__metric--needs-you')).not.toBeNull()
  const replay = await publish()
  expect(useAppStore.getState()).toBe(before)
  expect(commits).toBe(0)
  source.turnUsage = { ...source.turnUsage!, outputTokens: 8, totalTokens: 19 }
  const update = await publish()
  const after = useAppStore.getState(), changed = eventOwner()
  expect(changed.turnUsage?.totalTokens).toBe(19)
  expect(changed.pendingInteraction).toBe(row.pendingInteraction)
  expect(changed.nativeSubagents).toBe(row.nativeSubagents)
  expect(after.sessions[1]).toBe(before.sessions[1])
  expect(commits).toBeGreaterThan(0)
  expect({ replay, update }).toEqual({ replay: 0, update: 0 })
})

it('isolates same-clock replacements, rejects an unrelated Run and removes withdrawn facts from the original Agent', async () => {
  const initial = populatedSnapshot(2), id = initial.agentSessionId
  useAppStore.setState({ agentComposerDrafts: { [id]: 'Keep my draft' } })
  const publish = (value: DesktopAgentSessionDisplay) => act(async () => useAppStore.getState().applyEvent(sessionEvent(value)))
  await publish(initial)
  const before = eventOwner()
  const replacement = structuredClone(initial)
  initial.nativeHandle.sessionId = 'caller-mutation'
  expect(before.nativeHandle).toEqual(replacement.nativeHandle)
  initial.creation.createdRun.runId = 'caller-mutation'
  expect(before.creation?.createdRun).toEqual(replacement.run)
  replacement.pendingInteraction.request.questions[0]!.prompt = 'Revised question'
  replacement.nativeSubagents.sessions[1]!.hookReceiptId = 'revised-hook'
  await publish(replacement)
  const accepted = useAppStore.getState(), row = eventOwner()
  replacement.pendingInteraction.request.questions[0]!.prompt = 'Caller mutation'
  replacement.nativeSubagents.sessions[1]!.hookReceiptId = 'caller-mutation'
  expect(before.pendingInteraction).toEqual(initial.pendingInteraction.request)
  expect(row).toMatchObject({ control: { run: replacement.run }, creation: replacement.creation, toolExecution: initial.toolExecution,
    workPlacement: initial.workPlacement, pendingInteraction: { questions: [{ prompt: 'Revised question' }] } })
  expect(row.nativeSubagents?.sessions[1]?.hookReceiptId).toBe('revised-hook')
  await publish({ ...snapshot(), run: { runId: 'unrelated-run' }, updatedAt: initial.updatedAt + 1 })
  expect(useAppStore.getState().sessions).toBe(accepted.sessions)
  await publish(snapshot())
  const cleared = useAppStore.getState()
  for (const key of ['pendingInteraction', 'nativeSubagents', 'nativeHandle', 'toolExecution', 'workPlacement', 'creation'])
    expect(cleared.sessions[0]).not.toHaveProperty(key)
  expect(container.querySelector('.project-activity__metric--needs-you')).toBeNull()
  expect(cleared.sessions[0]?.control).toEqual(before.control)
  expect(cleared.agentComposerDrafts[id]).toBe('Keep my draft')
})

it('includes original synchronous subscribers, preserves the exact thrown error and excludes later microtasks', async () => {
  let mono = performance.now(), later = false
  vi.spyOn(performance, 'now').mockImplementation(() => mono)
  const before = rendererPerformance.snapshot().sessionEvents
  const off = useAppStore.subscribe(() => { mono += 11; queueMicrotask(() => { later = true; mono += 100 }) })
  try {
    await act(async () => useAppStore.getState().applyEvent(statusEvent(2000, 'waiting')))
    expect(later).toBe(true)
    expect(rendererPerformance.snapshot().sessionEvents.byType['agent-status'].totalMs - before.byType['agent-status'].totalMs).toBe(11)
    expect(useAppStore.getState().sessions[0]?.status.state).toBe('waiting')
  } finally { off() }
  const beforeThrow = rendererPerformance.snapshot().sessionEvents, error = new Error('synthetic synchronous subscriber failure')
  const offThrow = useAppStore.subscribe(() => { mono += 17; throw error })
  try {
    await act(async () => {
      let caught: unknown
      try { useAppStore.getState().applyEvent(sessionEvent()) } catch (failure) { caught = failure }
      expect(caught).toBe(error)
    })
    const after = rendererPerformance.snapshot().sessionEvents
    expect(after.byType['agent-session'].count - beforeThrow.byType['agent-session'].count).toBe(1)
    expect(after.byType['agent-session'].totalMs - beforeThrow.byType['agent-session'].totalMs).toBe(17)
    expect(after.totalMs - beforeThrow.totalMs).toBe(17)
    const changed = useAppStore.getState().sessions[0]
    expect(changed?.kind === 'agent' && changed.turnUsage?.totalTokens).toBe(18)
  } finally { offThrow() }
})

it('keeps a slow real Store event on its original source after focus, Run and payload changes', async () => {
  let mono = performance.now()
  vi.spyOn(performance, 'now').mockImplementation(() => mono)
  const incoming = statusEvent(2000, 'waiting'), original = session()
  const off = useAppStore.subscribe(() => { mono += 80 })
  try { await act(async () => useAppStore.getState().applyEvent(incoming)) } finally { off() }
  const before = parseRendererPerformanceSnapshot(rendererPerformance.snapshot()).slowEvents.at(-1)!
  expect(before).toMatchObject({ kind: 'session-event', detail: 'agent-status', source: {
    hostId: original.control.hostId, sessionId: original.control.agentSessionId, runId: original.control.run.runId,
    regionId: null, instanceId: null
  } })
  if (incoming.event.type === 'agent-status') incoming.event.evidence.run = { runId: 'changed-input-run' }
  await act(async () => useAppStore.setState({ mainSurface: 'agents', sessions: [composerSession('replacement-owner')] }))
  const after = parseRendererPerformanceSnapshot(rendererPerformance.snapshot()).slowEvents.find(row => row.id === before.id)!
  expect(after.source).toEqual(before.source)
  expect(after.source!.runId).toBe(original.control.run.runId)
})
