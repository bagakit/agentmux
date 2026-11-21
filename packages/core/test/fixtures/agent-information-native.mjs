import { fixtureEpoch } from '../../../../test/fixture-values.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'

/** Only normalized Provider and Runtime protocol inputs are controlled here.
 * Actual candidate Core owns scope, persistence, receipts, projection and public RPC. */
export async function informationNativeFixture(core, root, { mode = 'create', processId = process.pid, observeConfiguration, readConfigurationSnapshot } = {}) {
  const { AgentMuxClient, AgentMuxFileAgentSessionStore, defineAgentProvider, AgentMuxError } = core
  const id = 'information-original', runId = 'information-run-original', nativeId = 'information-native-original'
  const state = { mode: 'ready', configurationUnavailable: false, current: 'model-small', reads: 0, configurations: 0, writes: [], runtimeWrites: 0,
    observedAt: fixtureEpoch(2, 0, 123) }
  const configuration = () => ({ revision: 'revision-' + state.current, options: [{ id: 'model', name: 'Model', category: 'model',
    type: 'select', currentValue: state.current, choices: [{ value: 'model-small', name: 'Small model' },
      { value: 'model-large', name: 'Large model' }] }] })
  const provider = defineAgentProvider({ catalog: { id: 'information-fixture', label: 'Native information fixture',
    executable: 'native-fixture', expectedProcess: 'native-fixture', promptDelivery: 'positional-argv',
    readySignal: { kind: 'foreground-process', expectedProcess: 'native-fixture' },
    hookStrategy: { kind: 'none' }, resumeStrategy: { kind: 'none' }, acpStrategy: { kind: 'none' },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'none', providerResume: false, replyCorrelation: 'none' } },
    hook: { nativeHandle: { sessionIdKeys: ['session_id'] }, rules: [] }, buildArgs: (_prompt, args) => [...args],
    ...(observeConfiguration ? { observeConfiguration } : {}),
    async readInformation(context, nativeSessionId) {
      assert.equal(nativeSessionId, nativeId); assert.equal(context.processId, processId)
      context.signal.throwIfAborted(); state.reads++
      if (state.mode === 'unavailable') throw new AgentMuxError('The native account read is unavailable.', 'NATIVE_INFORMATION_UNAVAILABLE')
      const goalRead = state.mode.startsWith('goal-')
      const observedAt = state.observedAt + (goalRead ? state.reads * 1000 : 0)
      const nativeGoal = state.mode === 'goal-ready' ? { observedAt, goal: { objective: 'Review the original work.\nRecord evidence.',
        status: 'paused', tokenBudget: null, tokensUsed: 134, timeUsedSeconds: 12 } }
        : state.mode === 'goal-cleared' ? { observedAt, goal: null } : undefined
      return { nativeSessionId: state.mode === 'wrong-native' ? 'foreign-native' : nativeId,
        sourceId: state.mode === 'goal-gap-other-source' ? 'native-source-other' : 'native-source-original',
        observedAt, model: { id: state.current, scope: 'next-turn' }, plan: { id: 'team', name: 'Team' },
        limits: [{ id: 'weekly', name: 'Weekly', usedPercent: 25, windowMinutes: 10080, resetsAt: fixtureEpoch(8, 81_600) }],
        ...(nativeGoal ? { nativeGoal } : {}),
        issues: goalRead && !nativeGoal ? [{ field: 'nativeGoal', kind: 'unavailable', code: 'AGENT_NATIVE_GOAL_READ_FAILED',
          message: 'Reading the original native thread Goal failed.' }] : [] }
    },
    async readConfiguration(context, nativeSessionId) {
      assert.equal(nativeSessionId, nativeId); context.signal.throwIfAborted(); state.configurations++
      if (state.configurationUnavailable === 'null') return null
      if (state.configurationUnavailable) throw new AgentMuxError('The original configuration read is unavailable.', 'NATIVE_CONFIGURATION_UNAVAILABLE')
      return readConfigurationSnapshot ? structuredClone(readConfigurationSnapshot()) : configuration()
    },
    async setConfiguration(context, nativeSessionId, request) {
      assert.equal(nativeSessionId, nativeId); context.signal.throwIfAborted()
      assert.equal(request.expectedRevision, configuration().revision)
      state.writes.push(structuredClone(request))
      if (state.mode === 'refused') throw new AgentMuxError('The original native setting was explicitly refused.', 'AGENT_CONFIGURATION_NOT_APPLIED', undefined,
        { disposition: 'not_applied', confirmedInputBytes: 0 })
      if (state.mode !== 'fake-ack') state.current = request.value
      return configuration()
    }
  })
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.json'))
  const existing = await store.readMetadata(id)
  if (mode === 'restore') {
    assert.ok(existing, 'The restoring owner must load its original FileStore; no reseeding is allowed.')
    assert.equal(existing.run.runId, runId); assert.equal(existing.nativeHandle.sessionId, nativeId)
  } else {
    assert.equal(mode, 'create'); assert.equal(existing, null, 'The first owner must create exactly once.')
    await store.compareAndSwap(null, { kind: 'agent', agentSessionId: id, providerId: provider.id, executorId: provider.id,
      hostId: 'local', workspacePath: root, run: { runId }, retiredRuns: [],
      hookBindingId: 'information-binding-original', hookToken: 'private-fixture-token', createdAt: 1, updatedAt: 1,
      nativeHandle: { kind: 'provider', providerId: provider.id, sessionId: nativeId } })
  }
  const client = new AgentMuxClient({ store, providers: [provider] })
  await client.registry.load('local'); client.connected = true
  client.kernel.isConnected = () => true
  client.kernel.creationRuntimeIdentity = () => ({ runtimeId: 'information-runtime-original', instanceId: 'information-instance-original',
    buildIdentity: 'private-fixture', protocolVersion: 1 })
  const run = { nativeService: null, runId, lifecycleOperationId: null, program: 'native-fixture', args: [], workspacePath: root,
    pid: processId, state: { type: 'running' }, cols: 80, rows: 24, latestOutputBytes: 0, firstAvailableByte: 0, acceptedInputBytes: 0 }
  client.kernel.status = async requested => { assert.equal(requested, runId); return structuredClone(run) }
  client.kernel.list = async () => [structuredClone(run)]
  for (const method of ['input', 'openInput', 'start', 'stop']) client.kernel[method] = async () => {
    state.runtimeWrites++; throw new Error('Information observation must preserve the healthy original Runtime: ' + method)
  }
  return { client, store, state, run, id, runId, nativeId,
    input: { hostId: 'local', agentSessionId: id, expectedRun: { runId } }, close: () => client.dispose() }
}
