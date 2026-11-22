import { join } from 'node:path'
import { fixtureEpoch } from './helpers/fixture-values.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentContinuityAdmission } from '../src/agent-session-recovery/continuity-policy.js'
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '../src/agent-session-recovery/continuity-contract.js'
import { nativeInputSourceId } from '../src/native-input-correlation.js'
import { normalizeStoredAgentSession } from '../src/agent-session-store.js'
import { invalidateAgentIdleEvidence, nativeTurnCutAtInputClaim, transitionAgentSemanticStatus } from '../src/agent-semantic-state.js'
import type { AgentMuxStoredAgentSession, AgentRecoveryActivity } from '../src/types.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { hostedTestClient } from './helpers/hosted-runtime-port.js'

const now = fixtureEpoch(2)
const policy = { ...DEFAULT_AGENT_CONTINUITY_POLICY }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.restoreAllMocks(); vi.unstubAllEnvs()
})

function session(age = 1000): AgentMuxStoredAgentSession {
  const nativeHandle = { kind: 'provider' as const, providerId: 'codex', sessionId: 'original-native', transcriptPath: '/original.jsonl' }
  return { kind: 'agent', agentSessionId: 'original', providerId: 'codex', executorId: 'codex', hostId: 'local',
    workspacePath: '/original', run: { runId: 'original-run' }, retiredRuns: [], createdAt: 1, updatedAt: now,
    hookBindingId: 'original-binding', hookToken: 'original-token', nativeHandle,
    semanticStatus: { state: 'done', source: 'native-transcript', observedAt: now - age, nativeTurnId: 'original-turn' },
    nativeTurnEnds: { run: { runId: 'original-run' }, providerId: 'codex', nativeHandle,
      turns: { 'original-turn': { recordId: 'original-end', nativeObservedAt: now - age, observedAt: now } } } }
}

function interruptedSession(age?: number): AgentMuxStoredAgentSession {
  const original = session(age)
  original.semanticStatus!.state = 'running'
  original.semanticStatus!.observedAt = now
  original.nativeTurnEnds!.turns['original-turn']!.endReason = 'interrupted'
  return original
}

function admission(original: AgentMuxStoredAgentSession, at = now) {
  return agentContinuityAdmission({ session: original, trigger: 'startup', policy, admittedAt: at, now: at })
}

function retainedActivity(run: AgentMuxStoredAgentSession['run'], observedAt: number, state: AgentRecoveryActivity['state']): AgentRecoveryActivity {
  return { state, nativeSessionId: 'original-native', nativeTurnId: 'original-turn', sourceId: 'original-source',
    sequence: 2, run, hookReceiptId: 'original-hook', observedAt }
}

describe('original native activity age for startup recovery', () => {
  it('uses the exact original native end without changing an unknown semantic entry time', () => {
    const original = session(), before = structuredClone(original)
    expect(admission(original)).toEqual({ kind: 'resume', reason: 'confirmed-idle', interruptedWorking: false })
    expect(original).toEqual(before)
    expect(original.semanticStatus?.stateEnteredAt).toBeUndefined()
  })

  it('never renews an old native end with its recent observation or a recent metadata/entry clock', () => {
    const original = session(policy.confirmedIdleWindowMs + 1)
    original.semanticStatus!.stateEnteredAt = now
    original.semanticStatus!.observedAt = now
    expect(admission(original)).toEqual({ kind: 'pending', reason: 'idle-window-expired' })
    original.nativeTurnEnds!.turns['original-turn']!.nativeObservedAt = now - policy.confirmedIdleWindowMs
    expect(admission(original).kind).toBe('resume')
    expect(admission(original, now + 1)).toEqual({ kind: 'pending', reason: 'idle-window-expired' })
  })

  it.each(['run', 'provider', 'native-id', 'native-path', 'turn', 'missing-time', 'future-time', 'missing-status', 'predecessor'] as const)
    ('does not inherit original idle age across %s', change => {
      const original = session()
      if (change === 'run' || change === 'predecessor') original.nativeTurnEnds!.run = { runId: 'previous-run' }
      if (change === 'provider') original.nativeTurnEnds!.providerId = 'claude'
      if (change === 'native-id') original.nativeTurnEnds!.nativeHandle = { ...original.nativeTurnEnds!.nativeHandle, sessionId: 'foreign-native' }
      if (change === 'native-path') original.nativeTurnEnds!.nativeHandle = { kind: 'provider', providerId: 'codex', sessionId: 'original-native', transcriptPath: '/foreign.jsonl' }
      if (change === 'turn') original.semanticStatus!.nativeTurnId = 'new-turn'
      if (change === 'missing-time') delete original.nativeTurnEnds!.turns['original-turn']!.nativeObservedAt
      if (change === 'future-time') original.nativeTurnEnds!.turns['original-turn']!.nativeObservedAt = now + 1
      if (change === 'missing-status' || change === 'predecessor') delete original.semanticStatus
      expect(admission(original)).toEqual({ kind: 'pending', reason: 'idle-unknown' })
    })

  it.each(['running', 'error'] as const)('does not turn a newer %s state into an old completed turn', state => {
    const original = session()
    original.semanticStatus = { state, source: 'native-transcript', observedAt: now, nativeTurnId: 'new-turn' }
    expect(admission(original)).toEqual({ kind: 'pending', reason: 'not-active' })
  })

  it('does not reuse an idle epoch consumed by a newer typed input, including a retained recovery activity', () => {
    const original = invalidateAgentIdleEvidence(session())
    original.recoveryActivity = retainedActivity(original.run, now - 1000, 'idle')
    expect(original.semanticStatus?.idleEvidenceConsumed).toBe(true)
    expect(admission(original)).toEqual({ kind: 'pending', reason: 'idle-unknown' })
    for (const trigger of ['manual', 'input']) {
      expect(agentContinuityAdmission({ session: original, trigger, policy, admittedAt: now, now })).toMatchObject({ kind: 'resume', reason: 'explicit-request' })
    }
  })

  it('uses accepted durable Hook activity through the same done policy without inventing entry time', () => {
    const original = session()
    original.semanticStatus!.source = 'native-hook'
    delete original.nativeTurnEnds
    original.recoveryActivity = retainedActivity(original.run, now - 1000, 'idle')
    expect(admission(original)).toMatchObject({ kind: 'resume', reason: 'confirmed-idle' })
    original.recoveryActivity.observedAt = now - policy.confirmedIdleWindowMs - 1
    expect(admission(original)).toEqual({ kind: 'pending', reason: 'idle-window-expired' })
  })

  it.each(['run', 'provider', 'native-id', 'unrelated-input'] as const)('does not auto-resume from retained activity for a different %s', change => {
    const original = session()
    delete original.semanticStatus
    const activity = original.recoveryActivity = retainedActivity(original.run, now - 1000, 'idle')
    if (change === 'run') activity.run = { runId: 'previous-run' }
    if (change === 'provider') original.providerId = 'claude'
    if (change === 'native-id') activity.nativeSessionId = 'different-native'
    if (change === 'unrelated-input') activity.promptSubmissionId = 'earlier-input'
    expect(admission(original)).toEqual({ kind: 'pending', reason: 'idle-unknown' })
  })

  it('uses acceptance order and does not inherit idle age from another main turn', () => {
    const original = session()
    original.semanticStatus = { state: 'done', source: 'native-hook', observedAt: now, nativeTurnId: 'other-turn', evidenceRevision: 2 }
    const activity = original.recoveryActivity = retainedActivity(original.run, now - 1000, 'idle')
    expect(admission(original)).toEqual({ kind: 'pending', reason: 'idle-unknown' })
    original.semanticStatus.stateEnteredAt = now
    activity.state = 'unknown'
    activity.mainState = 'idle'
    activity.evidenceRevision = 3
    expect(admission(original)).toEqual({ kind: 'pending', reason: 'idle-unknown' })
    original.semanticStatus.evidenceRevision = 4
    expect(admission(original)).toMatchObject({ kind: 'resume', reason: 'confirmed-idle' })
  })

  it('accepts the new main turn after a typed input consumed the previous idle', () => {
    const original = invalidateAgentIdleEvidence(session())
    original.semanticStatus!.evidenceRevision = 1
    original.promptCompletionAdmission = { submissionId: 'new-input', operationId: 'new-input', startByte: 0, endByte: 4 }
    original.recoveryActivity = { ...retainedActivity(original.run, now - 1000, 'idle'),
      promptSubmissionId: 'new-input', nativeTurnId: 'new-turn', evidenceRevision: 2 }
    expect(admission(original)).toMatchObject({ kind: 'resume', reason: 'confirmed-idle' })
  })
})

describe('exact native interruption for startup recovery', () => {
  it('qualifies recent interruption under the existing active recovery policy', () => {
    const original = interruptedSession()
    expect(admission(original)).toMatchObject({ kind: 'resume', reason: 'recent-activity' })
    const timing = { session: original, trigger: 'startup' as const, admittedAt: now, now }
    expect(agentContinuityAdmission({ ...timing, policy: { ...policy, activeRecovery: 'manual' } })).toEqual({
      kind: 'pending', reason: 'active-manual' })
    expect(agentContinuityAdmission({ ...timing, policy: { ...policy, activeRecoveryDelayMs: 1 } })).toEqual({
      kind: 'pending', reason: 'active-delay', nextActionAt: now + 1 })
  })

  it.each(['run', 'provider', 'locator', 'turn', 'source', 'completed', 'absent', 'missing-time', 'future-time', 'old-time'] as const)
    ('does not qualify an unconfirmed or expired interruption (%s)', change => {
      const original = interruptedSession(change === 'old-time' ? policy.confirmedIdleWindowMs + 1 : undefined)
      const ends = original.nativeTurnEnds!
      if (change === 'run') ends.run = { runId: 'foreign-run' }
      if (change === 'provider') ends.providerId = 'foreign-provider'
      if (change === 'locator' && ends.nativeHandle.kind === 'provider') ends.nativeHandle = {
        ...ends.nativeHandle, transcriptPath: ends.nativeHandle.transcriptPath + '.different' }
      if (change === 'turn') original.semanticStatus!.nativeTurnId = 'other-turn'
      if (change === 'source') original.nativeSourceObservation = { state: 'changed', run: original.run, observedAt: now, reason: 'source-changed' }
      if (change === 'completed') ends.turns['original-turn']!.endReason = 'completed'
      if (change === 'absent') delete original.nativeTurnEnds
      if (change === 'missing-time') delete ends.turns['original-turn']!.nativeObservedAt
      if (change === 'future-time') ends.turns['original-turn']!.nativeObservedAt = now + 1
      expect(admission(original).kind).toBe('pending')
    })

  it.each(['exact', 'equal-time', 'foreign-run', 'foreign-source', 'other-turn', 'queued'] as const)
    ('uses only an exact native admission as turn attribution (%s)', kind => {
      const original = interruptedSession()
      const plan = { kind: 'native-rpc' as const, protocolId: 'fixture', actorId: 'original-actor',
        sourceId: nativeInputSourceId({ providerId: 'codex', nativeSessionId: kind === 'foreign-source' ? 'foreign' : 'original-native' }),
        threadId: 'original-native', operation: 'start-or-steer' as const }
      const exact = kind === 'exact' || kind === 'equal-time'
      original.promptCompletionAdmission = {
        submissionId: 'original-input', operationId: 'original-input', transport: 'native', acknowledged: true,
        ...(kind === 'equal-time' ? { nativeTurnCut: { claimedAt: now - 1000, previousTurnId: 'earlier-turn' } } : {}),
        native: { plan, outcome: 'admitted', ...(kind === 'queued' ? { queuedSubmissionId: 'queue-id' }
          : { turnId: kind === 'other-turn' ? 'other-turn' : 'original-turn' }) },
        intent: { run: kind === 'foreign-run' ? { runId: 'other-run' } : original.run,
          ownerInstanceId: 'original-owner', prompt: 'Original prompt', plan }
      }
      expect(admission(original).kind).toBe(exact ? 'resume' : 'pending')
    })

  it.each(['observed', 'late'] as const)('a newer input seals off the original interruption even when it arrives %s', order => {
    const original = interruptedSession()
    const retainedEnd = original.nativeTurnEnds!
    const interruptedStatus = original.semanticStatus!
    if (order === 'late') {
      original.semanticStatus = { ...interruptedStatus, state: 'working' }
      delete original.nativeTurnEnds
    }
    original.promptCompletionAdmission = { submissionId: 'next-input', operationId: 'next-input', startByte: 0, endByte: 4,
      nativeTurnCut: nativeTurnCutAtInputClaim(original, now) }
    const consumed = normalizeStoredAgentSession(original)
    consumed.semanticStatus = transitionAgentSemanticStatus(consumed.semanticStatus, {
      ...interruptedStatus, source: 'native-hook', observedAt: now + 1 }, 2)
    consumed.nativeTurnEnds = retainedEnd
    consumed.semanticStatus = transitionAgentSemanticStatus(consumed.semanticStatus, {
      ...interruptedStatus, observedAt: now + 2 }, 3)
    expect(admission(consumed, now + 2).kind).toBe('pending')

    retainedEnd.turns['original-turn']!.nativeObservedAt = now + 1
    expect(admission(consumed, now + 2).kind).toBe('pending')

    retainedEnd.turns['unattributed-turn'] = { ...retainedEnd.turns['original-turn']!, nativeObservedAt: now - 1 }
    consumed.semanticStatus = { ...interruptedStatus, nativeTurnId: 'unattributed-turn' }
    expect(admission(consumed, now + 2).kind).toBe('pending')

    retainedEnd.turns['new-turn'] = { ...retainedEnd.turns['original-turn']!, nativeObservedAt: now + 3 }
    consumed.semanticStatus = { ...interruptedStatus, nativeTurnId: 'new-turn' }
    expect(admission(consumed, now + 4)).toMatchObject({ kind: 'resume', reason: 'recent-activity' })
  })
})

async function recoveryFixture(options: { age?: number; consumed?: boolean; unknown?: boolean;
  onlyNativeActivity?: 'active' | 'idle'; interrupted?: boolean } = {}) {
  const h = await rpcOwnerFixture(['original'], undefined, root => ({
    nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'original-native', transcriptPath: join(root, 'original.jsonl') } }))
  cleanups.push(h.close)
  const core = h.client as any, provider = h.client.providers.get('codex'), oldRun = { runId: 'run-original' }
  const started: any[] = []
  core.kernel.creationRuntimeIdentity = () => ({ runtimeId: 'fixture-runtime', instanceId: 'fixture-runtime', protocolVersion: 1, buildIdentity: 'fixture' })
  const newRun = () => ({ ...h.run('resumed-original'), program: started[0]?.program ?? provider.executable,
    args: started[0]?.args ?? [], lifecycleOperationId: started[0]?.operationKey ?? null })
  core.kernel.status = vi.fn(async (id: string) => id === oldRun.runId
    ? { ...h.run(id), state: { type: 'interrupted', reason: 'daemon_restart' } } : newRun())
  core.kernel.list = vi.fn(async () => started.length ? [newRun()] : [])
  core.kernel.start = vi.fn(async (spec: any) => { started.push(spec); return newRun() })
  core.kernel.startPrepared = (spec: any, operationKey: string) => core.kernel.start({ ...spec, operationKey })
  core.probePreparedAgent = vi.fn(async () => ({ providerId: 'codex', executable: provider.executable, installed: true, capabilities: provider.catalog.capabilities }))
  core.ensureTerminalHandshakeOrDegrade = async (value: unknown) => value
  core.hookServer.isRunning = () => true
  core.hookServer.createBinding = (_session: string, _provider: string, bindingId: string) => ({ bindingId, endpoint: {
    url: 'http://127.0.0.1:0', token: 'token'.padEnd(43, 'T') }, bindRun: async () => {}, close: async () => {} })
  await core.registry.update('original', oldRun, (value: AgentMuxStoredAgentSession) => {
    const at = Date.now(), age = options.age ?? 1000
    const original = options.interrupted ? interruptedSession(age) : session(age)
    original.semanticStatus!.observedAt = options.interrupted ? at : at - age
    original.nativeTurnEnds = { ...original.nativeTurnEnds!, run: oldRun, nativeHandle: value.nativeHandle!, turns: {
      'original-turn': { ...original.nativeTurnEnds!.turns['original-turn']!, nativeObservedAt: at - age, observedAt: at } } }
    const next: AgentMuxStoredAgentSession = { ...value, updatedAt: at, semanticStatus: original.semanticStatus!, nativeTurnEnds: original.nativeTurnEnds }
    if (options.onlyNativeActivity) {
      delete next.semanticStatus
      delete next.nativeTurnEnds
      next.recoveryActivity = retainedActivity(oldRun, at - 1000, options.onlyNativeActivity)
    }
    if (options.unknown) { delete next.semanticStatus; if (next.nativeTurnEnds) next.nativeTurnEnds.run = { runId: 'previous-run' } }
    return options.consumed ? invalidateAgentIdleEvidence(next) : next
  })
  const hosted = await hostedTestClient(h.client); cleanups.push(hosted.dispose)
  return { ...h, core, started, hosted, oldRun, request: { agentSessionId: 'original', expectedRun: oldRun,
    operationId: 'startup-original', trigger: 'startup', policy: { reminderMode: 'off' as const, recheckMaxAttempts: 0 } } }
}

it.each(['done', 'active', 'idle', 'interrupted'] as const)('Hosted SDK resumes the same conversation from exact retained activity (%s)', async state => {
  const h = await recoveryFixture({ interrupted: state === 'interrupted',
    ...(state === 'active' || state === 'idle' ? { onlyNativeActivity: state } : {}) })
  const result = await h.hosted.sdk.ensureAgentContinuity(h.request)
  expect(result.kind, 'reason' in result ? result.reason + ': ' + (await h.store.readMetadata('original'))?.continuity?.error : undefined).toBe('resumed')
  expect(result).toMatchObject({ kind: 'resumed', previousRun: h.oldRun,
    session: { agentSessionId: 'original', nativeHandle: { providerId: 'codex', sessionId: 'original-native' } } })
  expect(h.started).toHaveLength(1)
  expect(h.started[0].args).toContain('original-native')
  expect(h.core.kernel.input).not.toHaveBeenCalled()
  expect(h.core.kernel.stop).not.toHaveBeenCalled()
  expect((await h.store.readMetadata('original'))?.run.runId).toBe('resumed-original')
})

it.each([
  { age: policy.confirmedIdleWindowMs + 10_000, reason: 'idle-window-expired' },
  { consumed: true, reason: 'idle-unknown' },
  { unknown: true, reason: 'idle-unknown' }
])('Hosted SDK retains the original Run and explicit recovery path for $reason ($age/$consumed/$unknown)', async options => {
  const h = await recoveryFixture(options)
  expect(await h.hosted.sdk.ensureAgentContinuity(h.request)).toMatchObject({ kind: 'pending', reason: options.reason })
  expect(h.started).toHaveLength(0)
  expect(h.core.kernel.input).not.toHaveBeenCalled()
  expect(h.core.kernel.stop).not.toHaveBeenCalled()
  expect((await h.store.readMetadata('original'))?.run).toEqual(h.oldRun)
  expect(await h.hosted.sdk.ensureAgentContinuity({ ...h.request, operationId: 'manual-original', trigger: 'manual' })).toMatchObject({ kind: 'resumed' })
  expect(h.started).toHaveLength(1)
})
