import { afterEach, expect, it } from 'vitest'
import { appendFile, readFile, stat, writeFile } from 'node:fs/promises'
import { codexNativeSourceId, codexTurnRecordEvidence } from '@agentmux/providers/codex/turn-evidence'
import { frontendRecoveryFixture } from './helpers/frontend-recovery-fixture.js'
import { until } from './helpers/headless-runtime-fixture.js'
import { runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { createWorkspaceLayout } from '../src/spatial-layout.js'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  const errors: unknown[] = []
  for (const close of cleanup.splice(0).reverse()) { try { await close() } catch (error) { errors.push(error) } }
  if (errors.length) throw new AggregateError(errors, 'Private reboot cleanup failed')
})
it.runIf(process.platform === 'darwin').each([
  'fresh activity', 'untouched completed turn', 'new raw input before reboot',
  'temporarily incomplete native snapshot', 'confirmed newer native turn'
] as const)('preserves the original native Session and workface across two actual Runtime/Core restarts without replaying its prompt (%s)', async scenario => {
  const f = await frontendRecoveryFixture(cleanup, 'code', false)
  let sdk = f.sdk
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.scope.socketPath } }); cleanup.push(() => rpc.dispose())
  const workface = (await rpc.call('space.commit', { expectedRevision: 0, graph: {
    spaces: [], bindings: [], zones: [{ zoneId: 'original-zone', workspaceId: 'original-workspace', kind: 'directory', hostId: 'local', directoryPath: f.scope.root, branch: null }],
    tabs: [{ tabId: 'original-tab', zoneId: 'original-zone', workspaceId: 'original-workspace', name: null, regionIds: ['original-region'] }],
    regions: [{ regionId: 'original-region', tabId: 'original-tab', kind: 'agent', agentSessionId: f.original.agentSessionId,
      runId: null, execution: { hostId: 'local', cwd: f.scope.root } }],
    layouts: { 'original-workspace': createWorkspaceLayout('original-group', ['original-tab']) },
    tabLayouts: { 'original-tab': { root: { type: 'leaf', regionId: 'original-region' }, activeRegionId: 'original-region' } }, resources: {}
  } })).state
  const original = await sdk.statusAgent(f.original.agentSessionId)
  // A Core owner restart must leave its healthy native process and input usable.
  await sdk.dispose(); await f.scope.restart(); sdk = await f.scope.client()
  const healthyRuns = await sdk.listRuns(), healthyFrontends = await f.starts()
  const healthyInputs = await readFile(f.native, 'utf8')
  const retained = healthyRuns.find(run => run.runId === original.run.runId)!
  expect(retained.acceptedInputBytes).not.toBeNull()
  const checked = await sdk.ensureAgentContinuity({ agentSessionId: f.original.agentSessionId, expectedRun: original.session.run,
    operationId: 'startup-healthy-original', trigger: 'startup' })
  expect(checked).toMatchObject({ kind: 'reattachable', previousRun: original.session.run,
    session: { agentSessionId: f.original.agentSessionId, nativeHandle: original.session.nativeHandle },
    run: { runId: original.run.runId, pid: original.run.pid, state: 'running' } })
  const afterCheck = await sdk.listRuns()
  expect(afterCheck.map(run => run.runId).sort()).toEqual(healthyRuns.map(run => run.runId).sort())
  expect(afterCheck.find(run => run.runId === retained.runId)?.acceptedInputBytes).toBe(retained.acceptedInputBytes)
  expect(await f.starts()).toEqual(healthyFrontends)
  expect(await readFile(f.native, 'utf8')).toBe(healthyInputs)
  const healthy = await sdk.reattachAgent(f.original.agentSessionId, 0, 'raw')
  expect(healthy.session.run).toEqual(original.session.run)
  expect((await sdk.statusAgent(f.original.agentSessionId)).run).toMatchObject({ runId: original.run.runId, pid: original.run.pid, state: 'running' })
  await sdk.writeAgent({ agentSessionId: f.original.agentSessionId, expectedRun: original.session.run, data: 'HEALTHY_RAW_INPUT', source: 'user' })
  const completion = scenario === 'fresh activity' ? undefined : await f.complete()
  if (completion) await until(() => sdk.statusAgent(f.original.agentSessionId), value =>
    value.session.semanticStatus?.state === 'done' && value.session.semanticStatus.nativeTurnId === 'original-turn',
  'confirmed original completion before reboot')
  let previous = await sdk.statusAgent(f.original.agentSessionId)
  const receipts: unknown[] = []
  for (let boot = 1; boot <= 2; boot++) {
    const previousRoot = previous.session.continuity?.intentOperationId ?? previous.session.continuity?.operationId
    const oldBudget = previousRoot ? previous.session.continuityOperations?.[previousRoot]?.supervision?.attemptCount : undefined
    const ownerId = f.scope.owner.ownerInstanceId, daemonPid = f.scope.nativeProcessId
    await sdk.dispose(); await f.scope.stopOwner()
    if (boot === 2 && completion) {
      // The private Runtime really restarts. Simulate remounting the same native
      // file by writing the original Provider hashes as emitted with the old st_dev.
      const saved = (await f.store.readMetadata(f.original.agentSessionId))!
      const prior = saved.continuityOperations!['startup-boot-1']!
      expect(prior.interruption).toMatchObject({ state: 'not-interrupted', nativeTurnId: 'original-turn', nativeObservedAt: Date.parse(completion.timestamp) })
      expect(saved.nativePromptPredecessor).toBeDefined()
      const file = await stat(f.record, { bigint: true })
      const bootSource = codexNativeSourceId(original.session.nativeHandle!.sessionId, { dev: file.dev + 1n, ino: file.ino })
      const oldCompletion = codexTurnRecordEvidence(completion, bootSource, original.session.nativeHandle!.sessionId, 0)!
      const interruption = { ...prior.interruption!, nativeSourceId: bootSource, evidenceId: oldCompletion.id }
      const operation = { ...prior, interruption }
      await f.store.compareAndSwap(saved, { ...saved, nativePromptPredecessor: {
        ...saved.nativePromptPredecessor!, sourceId: bootSource, evidenceId: oldCompletion.id
      }, continuity: operation, continuityOperations: { ...saved.continuityOperations, [operation.operationId]: operation } })
    }
    await f.scope.restartNativeDaemon()
    const incomplete = boot === 2 && scenario === 'temporarily incomplete native snapshot'
    const newer = boot === 2 && scenario === 'confirmed newer native turn'
    const originalSnapshot = incomplete ? await readFile(f.record, 'utf8') : undefined
    if (incomplete) await appendFile(f.record, '{"type":')
    if (newer) await appendFile(f.record, JSON.stringify({ type: 'event_msg', timestamp: new Date().toISOString(),
      payload: { type: 'task_started', turn_id: 'newer-than-original' } }) + '\n')
    await f.scope.restart(); sdk = await f.scope.client()
    expect(f.scope.owner.ownerInstanceId).not.toBe(ownerId); expect(f.scope.nativeProcessId).not.toBe(daemonPid)
    const ended = await sdk.statusAgent(f.original.agentSessionId)
    expect(ended.run).toMatchObject({ runId: previous.run.runId, state: 'interrupted' })
    const operationId = 'startup-boot-' + boot
    const result = await sdk.ensureAgentContinuity({ agentSessionId: f.original.agentSessionId, expectedRun: previous.session.run,
      operationId, trigger: 'startup', commandOverride: f.command, policy: { retryMaxAttempts: 0, recheckMaxAttempts: 1, recheckIntervalMs: 30 } })
    if (newer || boot === 2 && scenario === 'new raw input before reboot') {
      expect(result).toMatchObject({ kind: 'pending', reason: 'idle-unknown', continuity: { supervision: { attemptCount: 0 } } })
      expect((await sdk.statusAgent(f.original.agentSessionId)).session.run).toEqual(previous.session.run)
      break
    }
    if (incomplete) {
      expect(result).toMatchObject({ kind: 'pending', reason: 'provider-unverified',
        continuity: { operationId, previousRun: previous.session.run, supervision: { attemptCount: 0 } } })
      await until(() => f.store.readMetadata(f.original.agentSessionId),
        value => value?.continuity?.operationId === operationId && value.continuity.supervision?.phase === 'paused',
        'original startup observation entered its background queue')
      const starts = await f.starts()
      const suspended = await sdk.statusAgent(f.original.agentSessionId)
      expect(suspended.session.run).toEqual(previous.session.run)
      expect(suspended.session.continuity?.nextActionAt).toBeUndefined()
      await writeFile(f.record, originalSnapshot!)
      await until(() => f.starts(), next => next.length > starts.length, 'original startup resumed without another request')
      expect(await f.starts()).toHaveLength(starts.length + 1)
    } else expect(result.kind, JSON.stringify(result)).toBe('resumed')
    const after = await until(() => sdk.statusAgent(f.original.agentSessionId), value => value.session.terminalFrontend?.state === 'attached', 'new original native frontend')
    expect(after.session.agentSessionId).toBe(f.original.agentSessionId)
    expect(after.session.nativeHandle).toEqual(original.session.nativeHandle)
    expect(after.run.runId).not.toBe(previous.run.runId)
    expect(after.session.continuityOperations?.[operationId]).toMatchObject({ kind: 'resumed', previousRun: previous.session.run, newRun: after.session.run })
    if (previousRoot) expect(after.session.continuityOperations?.[previousRoot]?.supervision?.attemptCount).toBe(oldBudget)
    const currentRpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.scope.socketPath } }); cleanup.push(() => currentRpc.dispose())
    expect((await currentRpc.call('space.state', {})).state).toEqual(workface)
    const cli = await runCompiledObjectCli(['--endpoint', `unix:${f.scope.socketPath}`, 'agent', 'inspect', '--session', f.original.agentSessionId], f.scope.env)
    expect(cli.code, cli.stdout + cli.stderr).toBe(0); expect(cli.stdout).toContain(after.run.runId)
    receipts.push({ boot, ownerChanged: true, daemonChanged: true, originalSession: after.session.agentSessionId,
      nativeId: after.session.nativeHandle?.sessionId, previousRun: previous.run.runId, newRun: after.run.runId, workfaceRetained: true, cliCode: cli.code })
    // The new Run must acquire its own real native activity; an old predecessor
    // turn is historical evidence and cannot renew this Run's recovery age.
    if (boot === 1 && scenario === 'new raw input before reboot') {
      await sdk.writeAgent({ agentSessionId: f.original.agentSessionId, expectedRun: after.session.run, data: 'NEW_RAW_INPUT', source: 'user' })
      const current = await sdk.statusAgent(f.original.agentSessionId)
      expect(current.session.continuityOperations?.[operationId]?.resumedInputBoundary?.superseded).toBe(true)
    }
    if (boot < 2 && !completion) {
      await f.activity()
      previous = await until(() => sdk.statusAgent(f.original.agentSessionId), value => value.session.semanticStatus?.state === 'working' &&
        value.session.semanticStatus.nativeTurnId === 'new-original-turn', 'fresh activity on the resumed original Run')
    } else previous = after
  }
  const inputs = (await readFile(f.native, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  expect(inputs.filter(call => call.params.input.some((part: any) => part.text?.includes('ORIGINAL_PROMPT_DO_NOT_REPLAY')))).toHaveLength(1)
  console.log(JSON.stringify({ schema: 'agentmux.startup-two-reboots.v1', receipts, originalPromptCount: 1, healthyOwnerReattachment: true }))
})
