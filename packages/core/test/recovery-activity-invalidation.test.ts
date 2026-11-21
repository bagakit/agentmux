import { afterEach, describe, expect, it } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore, loadAgentSessions } from '../src/agent-session-store.js'
import type { AgentMuxStoredAgentSession, NativeHookEnvelope } from '../src/types.js'
import { activityCertaintyClient } from './fixtures/activity-certainty-client.js'
import { activityEvidenceSupersedes } from '../src/agent-semantic-state.js'

const closes: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close() })
const native = (sequence: number, extra: Record<string, unknown> = {}) => ({
  session_id: 'native-main', sourceId: 'original-source', sequence, turnId: 'original-turn', ...extra
})
const tool = { session_id: 'native-main', tool_name: 'Bash', tool_use_id: 'new-main-tool', tool_input: { command: 'true' } }
async function harness(name: string) {
  const h = await activityCertaintyClient(name, 'claude')
  closes.push(h.close)
  const saved = async () => (await h.sessions())[0]!
  const start = () => h.hook('turn.start', 'original-start', native(1))
  const end = () => h.hook('turn.complete', 'original-end', native(2, { reason: 'answer', isAborted: false, backgroundWork: 'none' }))
  return { ...h, name, saved, start, end }
}
async function coldOwner(h: Awaited<ReturnType<typeof harness>>) {
  await h.client.dispose()
  const store = new AgentMuxFileAgentSessionStore(h.store.path)
  const client = new AgentMuxClient({ store })
  closes.push(() => client.dispose())
  const core = client as unknown as {
    connected: boolean
    registry: { load(host: string): Promise<void> }
    kernel: { isConnected(): boolean; status(id: string): Promise<typeof h.run> }
    acceptHookEvent(event: NativeHookEnvelope, signal: AbortSignal): Promise<void>
  }
  await core.registry.load('local')
  core.connected = true
  core.kernel.isConnected = () => true
  core.kernel.status = async () => h.run
  return { client, saved: async () => (await loadAgentSessions(store))[0]!,
    hook: (eventName: string, receiptId: string, payload: Record<string, unknown>) => core.acceptHookEvent({
      agentSessionId: h.name, providerId: 'claude', runId: h.run.runId, eventName, receiptId,
      payload: { hook_event_name: eventName, ...payload }
    }, AbortSignal.timeout(5_000)) }
}
async function legacyInterruptedOwner(h: Awaited<ReturnType<typeof harness>>) {
  await h.start()
  await h.end()
  const recorded = await h.saved()
  expect(recorded.recoveryActivity).toMatchObject({ state: 'idle', interruption: 'not-interrupted' })
  // Existing Sessions can contain a confirmed interruption recorded by an older observer.
  await h.store.compareAndSwap(recorded, { ...recorded, recoveryActivity: { ...recorded.recoveryActivity!, interruption: 'interrupted' } })
  const original = await coldOwner(h)
  expect((await original.saved()).recoveryActivity).toMatchObject({ state: 'idle', interruption: 'interrupted' })
  return original
}

function expectOriginal(session: AgentMuxStoredAgentSession, name: string) {
  expect(session.agentSessionId).toBe(name)
  expect(session.nativeHandle).toMatchObject({ kind: 'provider', providerId: 'claude', sessionId: 'native-main' })
  expect(session.run.runId).toBe(`certainty-run-${name}`)
}

describe('native recovery evidence through the actual Hook and FileStore owners', () => {
  it.each([false, true])('persists first binding/start and accepts its exact native end after a cold Core owner (main tool=%s)', async withTool => {
    const h = await harness(`recovery-cold-${withTool}`)
    expect((await h.saved()).nativeHandle).toBeUndefined()
    await h.start()
    const first = await h.saved()
    expectOriginal(first, h.name)
    expect(first.recoveryActivity).toMatchObject({ state: 'active', sourceId: 'original-source', sequence: 1,
      nativeTurnId: 'original-turn', hookReceiptId: 'original-start' })
    expect(h.client.agentSession(h.name).currentActivity).toMatchObject({ state: 'active', nativeTurnId: 'original-turn' })
    if (withTool) {
      await h.hook('PreToolUse', 'same-turn-tool', tool)
      expect((await h.saved()).recoveryActivity).toMatchObject({ state: 'active', sourceId: 'original-source', nativeTurnId: 'original-turn' })
    }
    const cold = await coldOwner(h)
    expect(cold.client.agentSession(h.name).currentActivity).toBeUndefined()
    await cold.hook('turn.complete', 'after-restart-end', native(2, { reason: 'aborted', isAborted: true }))
    const after = await cold.saved()
    expectOriginal(after, h.name)
    expect(after.recoveryActivity).toMatchObject({ state: 'unknown', mainState: 'idle', sequence: 2,
      nativeTurnId: 'original-turn', hookReceiptId: 'after-restart-end' })
    expect(after.recoveryActivity).not.toHaveProperty('interruption')
    const status = await cold.client.statusAgent(h.name)
    expect(status.run.state).toBe('running')
    expect(status.session.currentActivity).toMatchObject({ state: 'unknown', mainState: 'idle', nativeTurnId: 'original-turn' })
    expect(status.session.currentActivity).not.toHaveProperty('interruption')
  })

  it.each(['SessionStart', 'delivery-gap', 'source-conflict'])
  ('does not retain a previous native interruption after %s, including after reopening its FileStore', async kind => {
    const h = await harness(`recovery-invalid-${kind}`)
    const original = await legacyInterruptedOwner(h)
    const receiptId = 'new-authoritative-boundary'
    if (kind === 'SessionStart') await original.hook(kind, receiptId, { session_id: 'native-main', source: 'resume' })
    else if (kind === 'delivery-gap') await original.hook('AgentMuxActivityUnavailable', receiptId, native(3, { reason: 'delivery-gap' }))
    else await original.hook('turn.start', receiptId, native(3, { sourceId: 'changed-source', turnId: 'changed-turn' }))
    const saved = await original.saved()
    expectOriginal(saved, h.name)
    expect(saved.recoveryActivity).toMatchObject({ state: 'unknown', hookReceiptId: receiptId })
    expect(saved.recoveryActivity).not.toHaveProperty('interruption')
    const cold = await coldOwner(h)
    expect((await cold.saved()).recoveryActivity).toEqual(saved.recoveryActivity)
    expect((await cold.client.statusAgent(h.name)).run.state).toBe('running')
  })

  it('keeps historical activity when a separate observer cannot capture its identity', async () => {
    const h = await harness('recovery-unconfirmed-other-source')
    const original = await legacyInterruptedOwner(h)
    const before = await original.saved()
    await original.hook('AgentMuxActivityUnavailable', 'uncaptured-observer', {
      sourceId: 'uncaptured-source', sequence: 1, reason: 'source-identity-unavailable' })
    const after = await original.saved()
    expectOriginal(after, h.name)
    expect(after.recoveryActivity).toEqual(before.recoveryActivity)
    expect((await original.client.statusAgent(h.name)).run.state).toBe('running')
  })

  it('records a new user prompt ahead of historical interruption evidence', async () => {
    const h = await harness('recovery-new-user-prompt')
    const original = await legacyInterruptedOwner(h)
    await original.hook('UserPromptSubmit', 'new-user-prompt', { session_id: 'native-main', prompt: 'A new original user request.' })
    const saved = await original.saved()
    expectOriginal(saved, h.name)
    expect(saved.recoveryActivity).toMatchObject({ hookReceiptId: 'original-end', interruption: 'interrupted' })
    expect(saved.semanticStatus).toMatchObject({ state: 'working' })
    expect(activityEvidenceSupersedes(saved.semanticStatus, saved.recoveryActivity)).toBe(true)
    const cold = await coldOwner(h)
    const replayed = await cold.saved()
    expect(activityEvidenceSupersedes(replayed.semanticStatus, replayed.recoveryActivity)).toBe(true)
  })

  it('does not treat a late tool Hook as a new turn after the retained native end', async () => {
    const h = await harness('recovery-late-tool')
    const original = await legacyInterruptedOwner(h)
    await original.hook('PreToolUse', 'late-tool', tool)
    const saved = await original.saved()
    expectOriginal(saved, h.name)
    expect(saved.recoveryActivity).toMatchObject({ hookReceiptId: 'original-end', interruption: 'interrupted' })
    expect(activityEvidenceSupersedes(saved.semanticStatus, saved.recoveryActivity)).toBe(false)
    await original.hook('turn.start', 'observed-new-turn', native(3, { turnId: 'next-turn' }))
    const next = await original.saved()
    expect(next.recoveryActivity).toMatchObject({ state: 'active', nativeTurnId: 'next-turn', hookReceiptId: 'observed-new-turn' })
    expect(next.recoveryActivity).not.toHaveProperty('interruption')
  })

  it.each(['idle', 'unknown'])('retains an unqualified end without a matching start after %s', async prior => {
    const h = await harness(`recovery-unobserved-turn-${prior}`)
    await h.start()
    if (prior === 'idle') await h.end()
    else await h.hook('turn.complete', 'unknown-original-end', native(2, { reason: 'aborted', isAborted: true }))
    expect((await h.saved()).recoveryActivity).toMatchObject({ state: prior, nativeTurnId: 'original-turn' })
    await h.hook('turn.complete', 'new-unobserved-end', native(3, { turnId: 'unobserved-turn', reason: 'aborted', isAborted: true }))
    expect((await h.saved()).recoveryActivity).toMatchObject({ state: 'unknown', nativeTurnId: 'unobserved-turn',
      hookReceiptId: 'new-unobserved-end' })
    expect((await h.client.statusAgent(h.name)).observation.semantic).toBe('unknown')
  })

  it.each(['aborted', 'error'])('preserves the current native turn after a late %s end of the old turn', async reason => {
    const h = await harness(`recovery-new-turn-${reason}`)
    await h.start()
    await h.end()
    await h.hook('turn.start', 'next-start', native(3, { turnId: 'next-turn' }))
    expect((await h.saved()).recoveryActivity).toMatchObject({ state: 'active', nativeTurnId: 'next-turn', sequence: 3 })
    expect((await h.saved()).recoveryActivity).not.toHaveProperty('interruption')
    await h.hook('turn.complete', 'late-old-end', native(4, { reason, isAborted: reason === 'aborted' }))
    expect((await h.saved()).recoveryActivity).toMatchObject({ state: 'active', nativeTurnId: 'next-turn', sequence: 3 })
    expect((await h.client.statusAgent(h.name)).observation.semantic).toBe('active')
    if (reason === 'error') {
      const outcomes = (await h.client.sessionTimeline(h.name)).items.flatMap(item => item.turnOutcome ? [item.turnOutcome] : [])
      expect(outcomes).toContainEqual(expect.objectContaining({ status: 'failed',
        failure: expect.objectContaining({ nativeTurnId: 'original-turn' }) }))
    }
    await h.hook('turn.complete', 'next-end', native(5, { turnId: 'next-turn', reason: 'answer', isAborted: false, backgroundWork: 'none' }))
    expect((await h.saved()).recoveryActivity).toMatchObject({ state: 'idle', interruption: 'not-interrupted', nativeTurnId: 'next-turn', sequence: 5 })
  })
})
