import { parseMoteDialogueResult } from '../../../packages/core/src/mote/dialogue-contract.js'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client.js'
import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sourceFolderFixture } from '../../../packages/core/test/helpers/space-folder-directory-fixture.js'
import { createMoteConversationStartFixture } from './helpers/mote-conversation-start-fixture.js'
import { moteQuickBaseline } from '../../../packages/core/src/mote/preferences.js'
import { moteMainBaseline, spatialAgentOpenRecord } from '../../../packages/core/src/spatial-agent-open-contract.js'
import { parseMoteMainRolloverDecision } from '../../../packages/core/src/mote/main-period.js'
import { runSourceObjectCli } from '../../../packages/core/test/helpers/source-object-cli.js'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { AgentMuxError } from '../../../packages/core/src/errors.js'

// Keep the real private control endpoint on this source candidate, without
// borrowing a concurrently rebuilt listener asset.
vi.mock('node:child_process', async importOriginal => {
  const native = await importOriginal<typeof import('node:child_process')>()
  return { ...native, fork: (path: string | URL, args: string[], options: import('node:child_process').ForkOptions) => {
    const listener = String(path).endsWith('/dist/control-endpoint-listener-worker.js')
    return native.fork(listener ? new URL('../../../packages/core/src/control-endpoint-listener-worker.ts', import.meta.url) : path, args,
      { ...options, execArgv: listener ? ['--experimental-transform-types'] : options.execArgv })
  } }
})
const closes: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
async function facts(value: unknown) { if (process.env.MOTE_POLICY_FACTS) await appendFile(process.env.MOTE_POLICY_FACTS, JSON.stringify(value) + '\n') }
async function fixture(policy: 'idle' | 'keep-current' | 'unconfigured' = 'idle', observeRecovery: boolean | 'previous-attachment' = true, fallbackMain = false) {
  const f = await createMoteConversationStartFixture({ providerId: 'claude', fallbackMain }); closes.push(f.close)
  await facts({ scenario: 'private-root', root: f.h.root })
  await f.start('original-main'); await f.settledSetup('original-main')
  const main = await f.main.readCurrentMoteMain(f.target), session = (await f.h.client.readAgentSession(main.current!.sessionId))!
  async function savePolicy(value: typeof policy, id = 'saved-policy') {
    const read = await f.rpc.call('space.mote.preferences.read', { kind: 'quick', target: f.target }), baseline = moteQuickBaseline(read)!
    const { conversationRollover: _policy, ...values } = baseline.defaults
    const saved = await f.rpc.call('space.mote.preferences.save', { kind: 'quick', target: f.target, operationId: id, baseline,
      values: { ...values, ...(value === 'unconfigured' ? {} : { conversationRollover: value === 'idle' ? { kind: 'idle' as const, idleMs: 86400000 } : { kind: 'keep-current' as const } }) },
      destination: { kind: 'occurrence', displayWorkspaceId: main.current!.displayWorkspaceId, groupId: main.current!.groupId, tabId: main.current!.tabId, regionId: main.current!.regionId } })
    expect(['saved', 'unchanged'], saved.message ?? '').toContain(saved.status)
  }
  await savePolicy(policy)
  const query = (id: string) => ({ target: f.target, expectedRoleRevision: main.roleRevision!, input: {
    agentSessionId: session.agentSessionId, expectedRun: session.run, operationId: id, prompt: 'A separately new explicit question: ' + id,
    admissionIntent: { kind: 'manual-actor' as const }, execution: 'immediate' as const }, recovery: { operationId: 'recover-' + id } })
  // The previous Query really crossed the original input owner and lost its ACK.
  const old = query('old-unknown-query'), input = f.h.inner.kernel.input
  f.h.inner.kernel.input = vi.fn(async (...args: any[]) => { await input(...args); throw new AgentMuxError('Controlled original ACK gap', 'CTXMUX_INPUT_UNKNOWN', undefined, { disposition: 'unknown', confirmedInputBytes: null }) })
  const { recovery: _recovery, ...oldSubmit } = old
  await f.rpc.call('space.mote.dialogue.input.submit', oldSubmit)
  let original = await f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: old.input.operationId })
  const observer = f.h.inner.inputWaitingRecipients.get(session.agentSessionId)?.pending
  if (observer) await observer
  original = await f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: old.input.operationId })
  expect(original.input?.status).toBe('unknown')
  f.h.inner.kernel.input = input
  const before = (await f.h.store.readMetadata(session.agentSessionId))!
  const { nativeHandle: _native, nativeBinding: _binding, nativeSourceObservation: _source, nativeConfirmation: _confirmation, observedNativeHandle: _observed, nativeTurnEnds: _ends, nativeInteractionEnds: _interactions, nativeSubagents: _subagents, currentActivity: _activity, recoveryActivity: _recoveryActivity, ...withoutNative } = before
  await f.h.store.compareAndSwapMetadata(before, withoutNative); await f.h.inner.registry.load('local')
  let ended = true
  const status = f.h.inner.kernel.status
  f.h.inner.kernel.status = vi.fn(async (id: string) => id === session.run.runId && ended
    ? { ...await status(id), state: { type: 'exited', code: 0, signal: null }, acceptedInputBytes: null } : await status(id))
  const entry = { target: f.target, expectedRoleRevision: main.roleRevision!, reference: main.current!, expectedRun: session.run, operationId: 'original-unavailable-entry' }
  if (observeRecovery === 'previous-attachment') {
    ended = false
    const attached = await f.rpc.call('space.mote.dialogue.recovery.ensure', { ...entry, operationId: 'previous-main-attachment' })
    expect(attached.operation?.kind).toBe('reattachable')
    ended = true
  }
  const source = observeRecovery === true ? (await f.rpc.call('space.mote.dialogue.recovery.ensure', entry)).operation : null
  if (observeRecovery === true) expect(source).toMatchObject({ kind: 'unavailable', reason: 'native-handle-unavailable', previousRun: session.run, evidence: { kind: 'run-ended' } })
  const cli = (args: string[], value?: unknown, managed = false) => runSourceObjectCli(['--endpoint', 'unix:' + f.server.path, ...args], objectCliEnvironment(f.h.root, managed ? {
    AGENTMUX_AGENT_SESSION_ID: 'source', AGENTMUX_AGENT_CAPABILITY: f.h.capability
  } : {}), value === undefined ? '' : JSON.stringify(value), 30000, new URL('./fixtures/mote-continuity-rollover-loader.mjs', import.meta.url))
  const open = async (decision: import('../../../packages/core/src/mote/main-period.js').MoteMainRolloverDecision, request: ReturnType<typeof query>, frozenBaseline?: ReturnType<typeof moteMainBaseline>) => {
    const read = await f.rpc.call('space.mote.preferences.read', { kind: 'quick', target: f.target })
    return f.rpc.call('agent.open', { operationId: decision.creationOperationId, content: { kind: 'new-agent', executorId: 'saved' }, destination: { spaceId: f.target.spaceId, zoneId: f.target.zoneId, newTab: true }, focus: false,
      moteMain: { target: f.target, baseline: frozenBaseline ?? moteMainBaseline(moteQuickBaseline(read)!), expectedRoleRevision: decision.expectedRoleRevision,
        sourceOperationId: decision.creationOperationId + ':source', bindOperationId: decision.creationOperationId + ':bind', handover: true, rollover: decision,
        deferredInput: { operationId: request.input.operationId, prompt: request.input.prompt } } })
  }
  return { ...f, mainSnapshot: main, session, source: source!, entry, query, old: oldSubmit, original, savePolicy, cli, open, setEnded: (value: boolean) => { ended = value } }
}

it.each(['unconfigured', 'keep-current', 'idle'] as const)('the exact unavailable owner gives a new Query automatic continuation with %s idle settings', async policy => {
  const f = await fixture(policy), query = f.query('new-after-unavailable'), starts = f.h.started.length, writes = f.h.inner.kernel.input.mock.calls.length
  await f.rpc.call('space.mote.dialogue.read', { target: f.target }); await f.rpc.call('space.mote.dialogue.recovery.inspect', f.entry)
  expect(f.h.started).toHaveLength(starts); expect(f.h.inner.kernel.input).toHaveBeenCalledTimes(writes)
  const cli = await f.cli(['space', 'mote', 'dialogue', 'input', 'submit', '--input', '-'], query)
  expect(cli.code, cli.stderr || cli.stdout).toBe(0)
  const due = JSON.parse(cli.stdout).result
  expect(due.disposition, JSON.stringify(due)).toBe('rollover-required')
  expect(due.route).toBeNull(); expect(due.recovery).toBeUndefined()
  const decision = due.rollover.decision
  expect(decision).toMatchObject({ queryInputKey: { kind: 'prompt', agentSessionId: f.session.agentSessionId, expectedRun: f.session.run, submissionId: query.input.operationId },
    policy: { kind: 'continuity-unavailable' }, continuity: { operationId: f.source.operationId, previousRun: f.session.run, reason: 'native-handle-unavailable', evidence: f.source.evidence } })
  expect(parseMoteMainRolloverDecision(decision)).toEqual(decision)
  expect((await f.rpc.call('space.mote.dialogue.input.submit', query)).rollover?.decision?.creationOperationId).toBe(decision.creationOperationId)
  expect(await f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: query.input.operationId })).toEqual({ route: null, record: null, input: null })
  expect(f.h.started).toHaveLength(starts); expect(f.h.inner.kernel.input).toHaveBeenCalledTimes(writes)
  const ensure = vi.spyOn(f.h.client, 'ensureAgentContinuity').mockRejectedValue(new Error('No recovery is needed for the separate new period'))
  vi.spyOn(f.h.client, 'sessionHistorySources').mockRejectedValue(new Error('Original history unavailable'))
  const created = await f.open(decision, query)
  expect(created.outcome).toBe('opened')
  const setup = await f.cli(['space', 'mote', 'dialogue', 'setup', 'advance', '--input', '-'], { target: f.target, creation: { hostId: 'local', operationId: decision.creationOperationId } })
  expect(setup.code, setup.stderr || setup.stdout).toBe(0)
  const bound = await f.settledSetup(decision.creationOperationId)
  expect(bound.binding, bound.issue ?? '').toBe('confirmed'); expect(bound.reference?.sessionId).not.toBe(f.session.agentSessionId)
  expect(bound.deferredInput?.route?.key.submissionId).toBe(query.input.operationId)
  expect(bound.record?.moteMainFollowUps?.handoverInputKey?.submissionId).not.toBe(f.old.input.operationId)
  expect(ensure).not.toHaveBeenCalled()
  expect(await f.rpc.call('space.mote.dialogue.input.submit', f.old)).toEqual(f.original)
  const after = f.h.inner.kernel.input.mock.calls.length
  await f.setup(decision.creationOperationId); expect(f.h.inner.kernel.input).toHaveBeenCalledTimes(after)
  expect(f.h.started).toHaveLength(starts + 1); expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
  expect((await f.h.client.readAgentSession(f.session.agentSessionId))?.continuityOperations?.[f.entry.operationId]).toEqual(f.source)
  expect(spatialAgentOpenRecord((await f.spatial.read())!.graph, decision.creationOperationId)?.moteMain?.deferredInput?.operationId).toBe(query.input.operationId)
  await facts({ scenario: 'public-unavailable-rollover', root: f.h.root, source: f.source, due, bound, oldBefore: f.original, oldAfter: await f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: f.old.input.operationId }), startsBefore: starts, startsAfter: f.h.started.length, writesBefore: writes, writesAfter: after })
})

it.each(['unchanged', 'late receipt', 'previous-attachment'] as const)('the first new Query can continue with %s recovery facts', async scenario => {
  const f = await fixture('unconfigured', scenario === 'previous-attachment' ? scenario : false)
  const query = f.query('first-send-after-exit'), starts = f.h.started.length, writes = f.h.inner.kernel.input.mock.calls.length
  const original = await f.h.client.readAgentSession(f.session.agentSessionId)
  expect(original?.continuity?.kind).toBe(scenario === 'previous-attachment' ? 'reattachable' : undefined)
  const due = await f.rpc.call('space.mote.dialogue.input.submit', query)
  expect(due.disposition).toBe('rollover-required')
  expect(due.route).toBeNull()
  expect(f.h.started).toHaveLength(starts)
  expect(f.h.inner.kernel.input).toHaveBeenCalledTimes(writes)
  if (scenario === 'late receipt') {
    const receipt = await f.rpc.call('space.mote.dialogue.recovery.ensure', f.entry)
    expect(receipt.operation?.kind).toBe('unavailable')
  }
  const decision = due.rollover!.decision!
  expect((await f.open(decision, query)).outcome).toBe('opened')
  const bound = await f.settledSetup(decision.creationOperationId)
  expect(bound.binding).toBe('confirmed')
  expect(bound.deferredInput?.route?.key.submissionId).toBe(query.input.operationId)
  expect(await f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: f.old.input.operationId })).toEqual(f.original)
  expect(f.h.started).toHaveLength(starts + 1)
})

it('a first send treats an unreadable lifecycle reservation as unknown', async () => {
  const f = await fixture('unconfigured', false), query = f.query('uncertain-first-send')
  const starts = f.h.started.length
  vi.spyOn(f.h.store, 'readLifecycleReservation').mockRejectedValue(new Error('Original lifecycle read failed'))
  const result = await f.rpc.call('space.mote.dialogue.input.submit', query).catch(error => ({ error }))
  expect('disposition' in result ? result.disposition : undefined).toBeUndefined()
  expect(f.h.started).toHaveLength(starts)
  expect((await f.main.readCurrentMoteMain(f.target)).current).toEqual(f.mainSnapshot.current)
})

it('an exact original turn condition cannot turn into a new Main query', async () => {
  const f = await fixture('unconfigured'), query = f.query('conditional-original-send')
  const { recovery: _recovery, input: { admissionIntent: _intent, ...original }, ...target } = query
  const result = await f.rpc.call('space.mote.dialogue.input.submit',
    { ...target, input: { ...original, afterSubmissionId: f.old.input.operationId } }).catch(error => ({ error }))
  expect('disposition' in result ? result.disposition : undefined).toBeUndefined()
  expect((await f.main.readCurrentMoteMain(f.target)).current).toEqual(f.mainSnapshot.current)
  expect(f.h.started).toHaveLength(1)
})

it.each(['run-unknown', 'other-receipt', 'other-role', 'provider-unavailable', 'unknown-start', 'fresh-running', 'fresh-native', 'fresh-status-gap'] as const)(
  '%s cannot authorize an unavailable decision from stale or uncertain evidence', async variant => {
    const f = await fixture(), starts = f.h.started.length, query = f.query('new-with-' + variant)
    if (variant === 'fresh-running') {
      const status = f.h.client.statusAgent.bind(f.h.client)
      vi.spyOn(f.h.client, 'statusAgent').mockImplementation(async (id, options) => {
        const result = await status(id, options)
        return id !== f.session.agentSessionId ? result : { ...result, run: { ...result.run, state: 'running' as const } }
      })
    } else if (variant === 'fresh-native' || variant === 'fresh-status-gap') {
      const status = f.h.client.statusAgent.bind(f.h.client)
      vi.spyOn(f.h.client, 'statusAgent').mockImplementation(async (id, options) => {
        if (id === f.session.agentSessionId && variant === 'fresh-status-gap') throw new Error('Original Runtime observation unavailable')
        const result = await status(id, options)
        return id !== f.session.agentSessionId ? result : { ...result, session: { ...result.session,
          nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'later-original-native-source' } } }
      })
    } else {
      const read = f.h.client.readAgentSession.bind(f.h.client)
      vi.spyOn(f.h.client, 'readAgentSession').mockImplementation(async id => {
        const original = await read(id)
        if (!original || id !== f.session.agentSessionId) return original
        const value = structuredClone(original), source = value.continuity!
        if (variant === 'run-unknown') source.evidence = { kind: 'run-unknown', observedAt: source.observedAt, message: 'Unknown original Run' }
        if (variant === 'other-receipt') source.operationId = 'another-original-operation'
        if (variant === 'other-role') source.moteMainEntry!.expectedRoleRevision = 'another-role'
        if (variant === 'provider-unavailable') source.reason = 'provider-unavailable'
        if (variant !== 'other-receipt') value.continuityOperations![source.operationId] = source
        if (variant === 'unknown-start') value.continuityOperations!['original-unknown-start'] = { ...source, operationId: 'original-unknown-start', kind: 'starting', reason: 'operation-unconfirmed' }
        return value
      })
      if (variant === 'unknown-start') {
        const status = f.h.client.statusAgent.bind(f.h.client)
        vi.spyOn(f.h.client, 'statusAgent').mockImplementation(async (id, options) => {
          const result = await status(id, options)
          return id !== f.session.agentSessionId ? result : { ...result, session: { ...result.session, continuityOperations: { ...result.session.continuityOperations,
            'original-unknown-start': { ...f.source, operationId: 'original-unknown-start', kind: 'starting' as const, reason: 'operation-unconfirmed' } } } }
        })
      }
    }
    // Core may retain/decline this new original recovery input. Neither is
    // permission to appoint a replacement or to reuse the old unknown Query.
    const result = await f.rpc.call('space.mote.dialogue.input.submit', query).catch(cause => ({ issue: cause }))
    expect('disposition' in result ? result.disposition : undefined).toBeUndefined()
    expect(f.h.started).toHaveLength(starts); expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
    expect((await f.main.readCurrentMoteMain(f.target)).current).toEqual(f.mainSnapshot.current)
    const old = await f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: f.old.input.operationId })
    expect(old).toEqual(f.original)
  })

it.each(['role', 'running', 'native', 'query-claimed'] as const)('creation rejects a decision after the original %s changes', async variant => {
  const f = await fixture(), query = f.query('new-before-' + variant), due = await f.rpc.call('space.mote.dialogue.input.submit', query)
  expect(due.disposition).toBe('rollover-required')
  const decision = due.rollover!.decision!, starts = f.h.started.length
  const frozen = moteMainBaseline(moteQuickBaseline(await f.rpc.call('space.mote.preferences.read', { kind: 'quick', target: f.target }))!)
  if (variant === 'role') {
    const read = await f.rpc.call('space.mote.preferences.read', { kind: 'quick', target: f.target }), baseline = moteQuickBaseline(read)!
    const { conversation: _conversation, ...values } = baseline.defaults
    expect((await f.rpc.call('space.mote.preferences.save', { kind: 'quick', target: f.target, operationId: 'later-role', baseline, values,
      destination: { kind: 'occurrence', displayWorkspaceId: f.mainSnapshot.current!.displayWorkspaceId, groupId: f.mainSnapshot.current!.groupId, tabId: f.mainSnapshot.current!.tabId, regionId: f.mainSnapshot.current!.regionId } })).status).toBe('saved')
  } else if (variant === 'running') f.setEnded(false)
  else if (variant === 'native') {
    const status = f.h.client.statusAgent.bind(f.h.client)
    vi.spyOn(f.h.client, 'statusAgent').mockImplementation(async (id, options) => {
      const result = await status(id, options)
      return id !== f.session.agentSessionId ? result : { ...result, session: { ...result.session,
        nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'native-appeared-before-creation' } } }
    })
  } else {
    f.setEnded(false)
    await f.h.client.submitAgentPrompt({ ...query.input, authorHuman: true })
    f.setEnded(true)
    expect(await f.h.client.inspectAgentInput({ key: decision.queryInputKey! })).not.toBeNull()
  }
  await expect(f.open(decision, query, frozen)).rejects.toMatchObject({ code: variant === 'query-claimed' ? 'MOTE_MAIN_INPUT_PREEXISTING' : 'MOTE_MAIN_CHANGED' })
  expect(f.h.started).toHaveLength(starts); expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
  expect(await f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: f.old.input.operationId })).toEqual(f.original)
})

it('strict public decision and person creation keep source and caller authority exact', async () => {
  const f = await fixture(), query = f.query('strict-new-query'), due = await f.rpc.call('space.mote.dialogue.input.submit', query)
  expect(due.disposition).toBe('rollover-required')
  const decision = due.rollover!.decision!
  for (const change of [
    { continuity: { ...decision.policy.kind === 'continuity-unavailable' ? decision.continuity : {}, reason: 'provider-unavailable' } },
    { activity: { sourceId: 'display-only' } },
    { policy: { kind: 'continuity-unavailable', idleMs: 0 } },
    { queryInputKey: undefined },
    { continuity: { ...decision.policy.kind === 'continuity-unavailable' ? decision.continuity : {}, previousRun: { runId: 'another-run' } } },
    { continuity: { ...decision.policy.kind === 'continuity-unavailable' ? decision.continuity : {}, evidence: { kind: 'run-unknown', observedAt: 1 } } }
  ]) for (const code of ['CONTROL_PROTOCOL_ERROR', 'INVALID_CLI_ARGUMENT'] as const)
    expect(() => parseMoteMainRolloverDecision({ ...decision, ...change }, code)).toThrow(expect.objectContaining({ code }))
  const read = await f.rpc.call('space.mote.preferences.read', { kind: 'quick', target: f.target })
  const intent = { target: f.target, baseline: moteMainBaseline(moteQuickBaseline(read)!), expectedRoleRevision: decision.expectedRoleRevision,
    sourceOperationId: decision.creationOperationId + ':source', bindOperationId: decision.creationOperationId + ':bind', handover: true,
    rollover: decision, deferredInput: { operationId: query.input.operationId, prompt: query.input.prompt } }
  const starts = f.h.started.length, denied = await f.cli(['agent', 'open', '--executor', 'saved', '--space', f.target.spaceId, '--zone', f.target.zoneId,
    '--new-tab', '--operation-id', decision.creationOperationId, '--mote-main', '-'], intent, true)
  expect(denied.code).not.toBe(0); expect(denied.stdout + denied.stderr).toContain('CONTROL_PERMISSION_DENIED')
  expect(f.h.started).toHaveLength(starts)
  const help = await f.cli(['space', 'mote', 'dialogue', 'input', 'submit', '--help'])
  expect(help.code).toBe(0); expect(help.stdout).toContain('continuity-unavailable'); expect(help.stdout).toContain('independently of idle rotation')
})

it('a source Host clock ahead does not invalidate the exact unavailable receipt or creation revalidation', async () => {
  const f = await fixture(), sourceTime = Date.now() + 60000, read = f.h.client.readAgentSession.bind(f.h.client), status = f.h.client.statusAgent.bind(f.h.client)
  function sourceClock<S extends import('../../../packages/core/src/types.js').AgentMuxAgentSession>(original: S): S {
    const value = structuredClone(original)
    if (value.agentSessionId === f.session.agentSessionId && value.continuity?.operationId === f.source.operationId) {
      value.continuity.evidence = { ...f.source.evidence, observedAt: sourceTime }
      value.continuityOperations![f.source.operationId] = value.continuity
    }
    return value
  }
  vi.spyOn(f.h.client, 'readAgentSession').mockImplementation(async id => { const value = await read(id); return value && sourceClock(value) })
  vi.spyOn(f.h.client, 'statusAgent').mockImplementation(async (id, options) => { const value = await status(id, options); return { ...value, session: sourceClock(value.session) } })
  const query = f.query('new-from-ahead-clock'), due = await f.rpc.call('space.mote.dialogue.input.submit', query)
  expect(due.disposition).toBe('rollover-required')
  const decision = due.rollover!.decision!
  expect(decision.policy.kind).toBe('continuity-unavailable')
  if (decision.policy.kind !== 'continuity-unavailable') throw Error('Expected exact unavailable source')
  expect(decision.continuity.evidence.observedAt).toBe(sourceTime); expect(decision.evaluatedAt).toBeLessThan(sourceTime)
  expect(parseMoteMainRolloverDecision(decision)).toEqual(decision)
  expect((await f.open(decision, query)).outcome).toBe('opened')
  const bound = await f.settledSetup(decision.creationOperationId)
  expect(bound.binding, bound.issue ?? '').toBe('confirmed'); expect(bound.deferredInput?.route?.key.submissionId).toBe(query.input.operationId)
  expect(await f.rpc.call('space.mote.dialogue.input.submit', f.old)).toEqual(f.original)
  await facts({ scenario: 'source-clock-domain', sourceTime, decision, binding: bound.binding, reference: bound.reference })
})

it.each(['creation', 'rollover'] as const)('continues only the original first Thread question after a route gap during %s', async mode => {
  const sample = mode === 'creation' ? await createMoteConversationStartFixture({ providerId: 'claude' }) : await fixture('keep-current', false)
  if (mode === 'creation') closes.push(sample.close)
  const { h, rpc, target } = sample
  const thread = { operationId: 'first-original-question', prompt: 'Retain only this first question' }
  const submit = h.client.submitAgentPrompt.bind(h.client)
  let interrupted = false
  const intake = vi.spyOn(h.client, 'submitAgentPrompt').mockImplementation(async (input, context) => {
    if (input.operationId === thread.operationId && !interrupted) {
      interrupted = true
      throw new AgentMuxError('Original intake disconnected after route claim', 'CONTROL_UNAVAILABLE')
    }
    return submit(input, context)
  })
  const started = h.started.length
  const initial = await rpc.call('space.mote.dialogue.input.submit', { target, thread })
  expect(initial.setup?.binding, initial.setup?.issue ?? '').toBe('confirmed')
  expect(interrupted).toBe(true)
  const effects = intake.mock.calls.length
  const inspect = () => rpc.call('space.mote.dialogue.input.inspect', { target, operationId: thread.operationId, thread: true })
  const held = await inspect()
  expect(held).toMatchObject({ retryRecovery: true, record: null, input: null,
    setup: { operationId: initial.setup!.operationId, binding: 'confirmed', reference: initial.setup!.reference } })
  expect(held.route!.reference).toEqual(initial.setup!.reference)
  expect((await rpc.call('space.mote.dialogue.input.submit', { target, thread })).input).toBeNull()
  expect(intake).toHaveBeenCalledTimes(effects)
  const retry = { target, thread, retryRecovery: true as const }
  const accepted = await rpc.call('space.mote.dialogue.input.submit', retry)
  expect(accepted.route).toEqual(held.route)
  expect(accepted.input).toMatchObject({ key: held.route!.key, persistence: 'confirmed' })
  expect((await rpc.call('space.mote.dialogue.input.submit', retry)).input?.ref).toEqual(accepted.input!.ref)
  await vi.waitFor(async () => expect((await inspect()).record?.admission?.intent?.message?.userContent).toBe(thread.prompt), { timeout: 10000 })
  expect(h.started).toHaveLength(started + 1)
  expect(intake).toHaveBeenCalledTimes(effects + 1)
})

it('submits an ordinary Thread question through the public CLI and converges concurrent questions on one successor', async () => {
  const f = await fixture('keep-current', false)
  const starts = f.h.started.length
  const a = { target: f.target, thread: { operationId: 'thread-question-a', prompt: 'A new question from Desktop' } }
  const b = { target: f.target, thread: { operationId: 'thread-question-b', prompt: 'A new question from Mobile' } }
  const args = ['space', 'mote', 'dialogue', 'input', 'submit', '--input', '-']
  const results = await Promise.all([
    f.rpc.call('space.mote.dialogue.input.submit', a),
    f.rpc.call('space.mote.dialogue.input.submit', b)
  ])
  const creations = results.filter(result => result.setup?.binding === 'confirmed')
  expect(creations, JSON.stringify(results)).toHaveLength(1)
  const result = creations[0]!
  const winner = result.setup!.queryOperationId === a.thread.operationId ? a : b
  const successor = result.setup!.reference!.sessionId
  expect(successor).not.toBe(f.session.agentSessionId)
  expect(results.every(reading => reading.route?.key.agentSessionId === successor)).toBe(true)
  const replay = await f.cli(args, winner)
  expect(replay.code, replay.stderr || replay.stdout).toBe(0)
  expect(JSON.parse(replay.stdout).result.setup.reference.sessionId).toBe(successor)
  for (const request of [a, b]) {
    const inspect = await f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, thread: true, operationId: request.thread.operationId })
    expect(inspect.route?.key).toMatchObject({ agentSessionId: successor, submissionId: request.thread.operationId })
    expect(inspect.record?.agentSessionId).toBe(successor)
    const seen = inspect.record?.admission?.intent?.message?.userContent
    if (seen !== undefined) expect(seen).toBe(request.thread.prompt)
    expect(inspect.input?.key).toEqual(inspect.route?.key)
  }
  expect(f.h.started).toHaveLength(starts + 1)
  const changed = await f.cli(args, { ...winner, thread: { ...winner.thread, prompt: 'Changed bytes' } })
  expect(changed.code).not.toBe(0)
  const mixed = await f.cli(args, { ...b, thread: { ...b.thread, agentSessionId: f.session.agentSessionId } })
  expect(mixed.code).not.toBe(0)
  const inspected = await f.cli(['space', 'mote', 'dialogue', 'input', 'inspect', '--input', '-'],
    { target: f.target, thread: true, operationId: winner.thread.operationId })
  expect(inspected.code, inspected.stderr || inspected.stdout).toBe(0)
  expect(JSON.parse(inspected.stdout).result.setup.reference.sessionId).toBe(successor)
  expect((await f.main.readCurrentMoteMain(f.target)).current?.sessionId).toBe(successor)
  const inspection = { target: f.target, thread: true as const, operationId: winner.thread.operationId }
  const { result: confirmed } = JSON.parse(inspected.stdout)
  expect(() => parseMoteDialogueResult('space.mote.dialogue.input.inspect', {
    ...confirmed, setup: { ...confirmed.setup, target: { ...f.target, spaceId: 'another-mote' } }
  }, inspection)).toThrow()
  const inspectCreation = f.h.client.inspectAgentCreation.bind(f.h.client)
  vi.spyOn(f.h.client, 'inspectAgentCreation').mockImplementation(async id => {
    if (id === successor) throw new Error('Original creation observation temporarily unavailable')
    return inspectCreation(id)
  })
  const observedWithGap = await f.rpc.call('space.mote.dialogue.input.inspect', inspection)
  expect(observedWithGap.setup).toMatchObject({ creation: 'unconfirmed', binding: 'confirmed',
    reference: { sessionId: successor } })
  expect(observedWithGap.route?.key).toEqual(confirmed.route.key)
  expect(await f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: f.old.input.operationId })).toEqual(f.original)
  expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
  await facts({ scenario: 'public-thread-successor', oldInput: f.original, successor, result, startsBefore: starts, startsAfter: f.h.started.length })
})

it.each([1, 1000])('point-reads warm Thread submissions and receipts with %i unrelated Sessions', async count => {
  const f = await fixture('keep-current', false, true)
  const original = f.session.agentSessionId
  const { revision, graph } = (await f.spatial.read())!
  for (let i = 0; i < count; i++) {
    const spaceId = 'other-space-' + i, zoneId = 'other-zone-' + i, tabId = 'other-tab-' + i, regionId = 'other-region-' + i
    graph.spaces.push({ ...graph.spaces[0]!, spaceId, kind: 'topic', name: spaceId })
    graph.zones.push({ ...graph.zones[0]!, zoneId })
    graph.bindings.push({ spaceId, zoneId })
    graph.tabs.push({ ...graph.tabs[0]!, tabId, zoneId, regionIds: [regionId] })
    graph.regions.push({ regionId, tabId, kind: 'agent', agentSessionId: 'other-session-' + i, runId: 'other-run-' + i,
      execution: { hostId: 'local', cwd: f.h.root } })
  }
  await f.spatial.commit({ expectedRevision: revision, graph })
  const decode = vi.spyOn(f.spatial as unknown as { decode(source: string): unknown }, 'decode')
  const full = vi.spyOn(f.spatial, 'read')
  const main = await f.main.readCurrentMoteMain(f.target)
  expect(main.current?.sessionId).toBe(original)
  expect(decode).toHaveBeenCalledTimes(1)
  const submit = (operationId: string) => f.rpc.call('space.mote.dialogue.input.submit', {
    target: f.target, thread: { operationId, prompt: 'New question ' + operationId } })
  const inspect = (operationId: string) => f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, thread: true, operationId })
  const expectWarm = () => { expect(full).not.toHaveBeenCalled(); expect(decode).not.toHaveBeenCalled() }
  f.setEnded(false)
  decode.mockClear(); full.mockClear()
  const admission = vi.spyOn(f.spatial, 'readMoteMainSetup')
  const first = await submit('healthy-question')
  expect(admission).toHaveBeenCalledWith('original-main')
  expect(first.route?.key.agentSessionId).toBe(original)
  expect((await inspect('healthy-question')).route?.key).toEqual(first.route!.key)
  expectWarm()

  f.setEnded(true)
  const next = await submit('succession-question')
  const successor = next.setup?.reference?.sessionId
  expect(next.setup?.binding).toBe('confirmed')
  expect(successor).toBeTruthy()
  expect(successor).not.toBe(original)
  await inspect('succession-question')
  decode.mockClear(); full.mockClear()
  const seen = await inspect('succession-question')
  expect(seen.setup?.reference?.sessionId).toBe(successor)
  expect(seen.route?.key).toEqual(next.route!.key)
  expect((await submit('after-succession')).route?.key.agentSessionId).toBe(successor)
  expect((await inspect('healthy-question')).route?.key).toEqual(first.route!.key)
  expectWarm()
})

it('point-reads the retired Files Zone and its Core-only closeout target while preserving conflicts', async () => {
  const f = await sourceFolderFixture(closes)
  const original = await f.rpc.call('space.folder.inspect', { runtimeId: f.source.runtimeId, path: f.directory })
  const target = await f.rpc.call('space.folder.register', { runtimeId: f.source.runtimeId, directory: original.resource! })
  const configuration = JSON.parse(await readFile(f.configurationPath, 'utf8'))
  const worktree = { id: 'closed-worktree', name: 'Closed', hostId: 'local', kind: 'worktree', repoPath: f.directory,
    path: join(f.root, 'original-worktree'), closeout: { targetWorkspaceId: target.workspaceId } }
  await mkdir(worktree.path)
  await writeFile(join(worktree.path, 'original.txt'), 'Original closed worktree bytes')
  await writeFile(f.configurationPath, JSON.stringify({ ...configuration, workspaces: [worktree] }))
  const state = (await f.spatial.read())!, zoneId = 'original-worktree-zone', spaceId = target.reference.spaceId
  state.graph.resources['zone:' + zoneId] = { spaceId, closeoutTargetWorkspaceId: target.workspaceId,
    originalZone: { zoneId, workspaceId: worktree.id, hostId: 'local', kind: 'worktree', directoryPath: worktree.path, branch: 'old' } }
  await f.spatial.commit({ expectedRevision: state.revision, graph: state.graph })
  const request = { zoneId, spaceId, path: 'original.txt', expectedResource: { hostId: 'local', workspaceId: worktree.id, workspacePath: worktree.path } }
  expect(await f.rpc.call('file.read', request)).toMatchObject({ result: { status: 'read', document: { content: 'Original closed worktree bytes' } } })
  const conflict = { id: target.workspaceId, name: 'Conflicting config', hostId: 'local', path: f.directory, repoPath: join(f.root, 'another-project') }
  await writeFile(f.configurationPath, JSON.stringify({ ...configuration, workspaces: [worktree, conflict] }))
  expect(await f.rpc.call('file.read', request)).toMatchObject({ resource: null, result: { status: 'unknown' } })
})

it('refuses a Thread operation whose deterministic creation key belongs to a Source association', async () => {
  const f = await fixture('keep-current', false)
  const identity = f.mainSnapshot.identity!, operationId = 'occupied-thread-question'
  const key = 'mote-thread-start:' + createHash('sha256').update(JSON.stringify(['main-start', identity.hostId, identity.moteId, operationId])).digest('hex')
  const zone = (await f.spatial.readSpaceZone(f.target.zoneId, f.target.spaceId))!.zones[0]!
  const reference = { kind: 'coordinator-agent' as const, runtimeId: 'other-runtime',
    binding: { bindingId: 'existing-binding', agentSessionId: 'another-agent', createOperationId: 'another-creation' } }
  const sourceRuntimeId = f.h.inner.kernel.creationRuntimeIdentity().runtimeId
  await f.spatial.associateAgentOpen({ operation: 'agent.open', requestId: key, focus: false,
    destination: { spaceId: f.target.spaceId, zoneId: f.target.zoneId, newTab: true },
    content: { kind: 'agent-session', reference, expectedResource: { runtimeId: sourceRuntimeId,
      workspaceId: zone.workspaceId, workspacePath: zone.directoryPath! } } }, sourceRuntimeId, async () => {})
  const before = f.h.started.length, writes = f.h.inner.kernel.input.mock.calls.length
  await expect(f.rpc.call('space.mote.dialogue.input.submit', { target: f.target, thread: { operationId, prompt: 'New question' } }))
    .rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  expect(await f.spatial.readMoteMainSetup(key)).toMatchObject({ occupied: true, record: null })
  expect(f.h.started).toHaveLength(before)
  expect(f.h.inner.kernel.input).toHaveBeenCalledTimes(writes)
  expect((await f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId })).route).toBeNull()
})

it('resumes the same Thread creation after Host restart between creation and binding', async () => {
  const f = await fixture('keep-current', false)
  const starts = f.h.started.length
  const request = { target: f.target, thread: { operationId: 'thread-restart-cut', prompt: 'Original question across Host restart' } }
  await f.rpc.dispose()
  await f.server.stop()
  let successor: string | undefined
  const first = new AgentMuxControlServer({ socketPath: f.server.path, ...f.options, spatialAgentControl: async (input, context) => {
    const result = await f.options.spatialAgentControl(input, context)
    if (result?.operation === 'agent.open' && result.agent) {
      successor = result.agent.agentSessionId
      throw new AgentMuxError('Test loses the Host reply after original creation', 'CONTROL_UNAVAILABLE')
    }
    return result
  } })
  await first.start(); closes.push(() => first.stop())
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: first.path } })
  closes.push(() => client.dispose())
  try { await client.call('space.mote.dialogue.input.submit', request) } catch { /* original reply was deliberately lost */ }
  expect(successor).toBeDefined()
  expect((await f.main.readCurrentMoteMain(f.target)).current?.sessionId).toBe(f.session.agentSessionId)
  await client.dispose(); await first.stop()
  const next = new AgentMuxControlServer({ ...f.options, socketPath: f.server.path })
  await next.start(); closes.push(() => next.stop())
  const reconnected = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: next.path } })
  closes.push(() => reconnected.dispose())
  const read = await reconnected.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: request.thread.operationId, thread: true })
  expect(read.setup?.binding).toBe('unconfirmed')
  expect(read.route).toBeNull()
  const bound = await reconnected.call('space.mote.dialogue.input.submit', request)
  expect(bound.setup?.binding).toBe('confirmed')
  expect(bound.route?.key.agentSessionId).toBe(successor)
  expect(f.h.started).toHaveLength(starts + 1)
  expect(await reconnected.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: f.old.input.operationId })).toEqual(f.original)
})

it('continues a Thread whose original Grok Run exited without a native source', async () => {
  const f = await createMoteConversationStartFixture({ providerId: 'grok' })
  closes.push(f.close)
  const original = await f.start('legacy-grok-main')
  expect(original.outcome).toBe('opened')
  const setup = await f.settledSetup('legacy-grok-main')
  expect(setup.binding).toBe('confirmed')
  const main = (await f.main.readCurrentMoteMain(f.target)).current!
  const session = (await f.h.client.readAgentSession(main.sessionId))!
  expect(session.providerId).toBe('grok')
  expect(session.nativeHandle).toBeUndefined()
  const status = f.h.inner.kernel.status
  f.h.inner.kernel.status = vi.fn(async (id: string) => id === session.run.runId
    ? { ...await status(id), state: { type: 'exited', code: 0, signal: null }, acceptedInputBytes: null }
    : await status(id))
  const before = await f.h.store.readMetadata(main.sessionId)
  const operationId = 'fresh-logical-grok-question'
  const value = await f.rpc.call('space.mote.dialogue.input.submit', { target: f.target,
    thread: { operationId, prompt: 'Question authored after the previous Grok Run exited' } })
  expect(value.setup?.binding, value.setup?.issue ?? '').toBe('confirmed')
  expect(value.setup?.reference?.sessionId).not.toBe(main.sessionId)
  expect(value.route?.key.submissionId).toBe(operationId)
  expect(value.route?.key.agentSessionId).toBe(value.setup?.reference?.sessionId)
  expect(await f.h.store.readMetadata(main.sessionId)).toMatchObject({ agentSessionId: before!.agentSessionId, run: before!.run })
  expect(f.h.started).toHaveLength(2)
  expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
})
