// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore as store, type AgentSteerQueueEntry } from '../src/renderer/src/store'

const initial = store.getState(), session = composerSession(), sid = session.id, run = session.control.run
const key = { kind: 'prompt' as const, agentSessionId: sid, expectedRun: run, submissionId: 'target' }
const ref = { key, waitGeneration: 1 }
const receipt: AgentInputSubmissionReceipt = { key, ref, status: 'waiting', observation: 'owned', persistence: 'confirmed',
  admission: null, control: { ref, state: 'enabled', at: 1 } }
function row(operationId: string): AgentSteerQueueEntry {
  return { operationId, text: operationId, origin: 'manual', runId: run.runId, status: 'deferred', promptCondition: null,
    execution: 'immediate', directInputControl: session.control, directInputBinding: { expectedRun: run,
      admissionIntent: { kind: 'session-conversation' } }, inputIntakeStarted: true }
}
const queue = () => store.getState().agentSteerQueues[sid]!
function publish(input = receipt) {
  store.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'agent-input', receipt: structuredClone(input) } })
}
beforeEach(async () => {
  const dispose = await store.getState().initialize()
  dispose()
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue()
  store.setState({ config: composerConfig, sessions: [session], agentSteerQueues: {}, agentSteerInFlight: {}, timelines: {} })
})
afterEach(() => { store.setState(initial, true); vi.restoreAllMocks() })

it.each([0, 128, 2048])('projects the original receipt after appending and reordering around %i archived entries', size => {
  let reads = 0
  const archived = Array.from({ length: size }, (_, i) => ({ ...row('archived'), archived: true as const,
    get operationId() { reads++; return 'old-' + i } }))
  store.setState({ agentSteerQueues: { [sid]: [...archived, row('target'), row('neighbor')] } })
  // Cold registration includes the restored records, later receipts do not.
  publish({ ...receipt, observationPosition: { ownerId: 'owner', sequence: 1 } })
  expect(queue()[size]!.inputReceipt?.observation).toBe('owned')
  for (let i = 0; i < 3; i++) {
    expect(store.getState().enqueueAgentSteer(sid, 'new', undefined, 'added-' + i)).toBe(true)
    store.getState().moveAgentSteer(sid, 'target', i % 2 ? 'up' : 'down')
    const offset = size + (i % 2 ? 0 : 1)
    const changed = { ...receipt, observationPosition: { ownerId: 'owner', sequence: i + 2 } }
    const previous = queue()
    const notify = vi.fn()
    const stop = store.subscribe(notify)
    reads = 0
    try {
      publish(changed)
      const current = queue()
      publish(changed)
      publish({ ...receipt, observationPosition: { ownerId: 'owner', sequence: 1 } })
      expect(reads).toBe(0)
      expect(queue()).toBe(current)
      expect(notify).toHaveBeenCalledTimes(1)
      expect(current[offset]!.inputReceipt).toEqual(changed)
      expect(previous[offset]!.inputReceipt?.observationPosition?.sequence).toBe(i + 1)
    } finally { stop() }
  }
})

it('rechecks the Host and Run on each candidate, including after replacement of the owner queue', () => {
  const otherHost = { ...row('target'), directInputControl: { ...session.control, hostId: 'foreign' } }
  const otherRun = { ...row('target'), directInputControl: { ...session.control, run: { runId: 'other' } } }
  store.setState({ agentSteerQueues: { [sid]: [otherRun, row('target'), otherHost] } })
  publish()
  expect(queue().map(entry => entry.inputReceipt)).toEqual([undefined, receipt, undefined])
  store.setState({ agentSteerQueues: { [sid]: [row('target'), otherHost, otherRun] } })
  publish()
  expect(queue().map(entry => entry.inputReceipt)).toEqual([receipt, undefined, undefined])
})
