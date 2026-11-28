// @vitest-environment node
import { expect, it } from 'vitest'
import { writeFile, chmod, readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { verifyPackageBuild } from '../../../scripts/package-build-identity.mjs'
import { headlessFixture, until } from '../../../packages/core/test/helpers/headless-runtime-fixture'
import { connectAgentMuxRpc, type AgentMuxRpcClient } from '../../../packages/core/src/public-rpc-client'

it('original public continuity keeps durable SID/native handle after private owner and native process restart, with one resumed Run', async () => {
  const repository = resolve(import.meta.dirname, '../../..')
  // Use the published module layout, including the worker entries resolved relative
  // to Core. A one-file bundle of index.ts cannot exercise those child processes.
  const core = join(repository, 'packages/core')
  await verifyPackageBuild(core)
  const out = process.env.MOTE_RECOVERY_NATIVE_RECEIPT
  let scope: Awaited<ReturnType<typeof headlessFixture>> | undefined
  let rpc: AgentMuxRpcClient | undefined, releaseObservation = () => {}
  try {
    scope = await headlessFixture({ ownerEntry: join(core, 'test/fixtures/headless-runtime-worker.mjs') })
    rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
    const transport = rpc
    let originalOwnerId: string | undefined, heldOwnerId: string | undefined
    const restartObservation = new Promise<void>(resolve => { releaseObservation = resolve })
    const client = await scope.client({ call: transport.call.bind(transport), dispose: transport.dispose.bind(transport),
      async subscribe(method, params, options) {
        // Let the original subscription reach the owner and receive its actual
        // fence refusal. Only delay admission of the replacement observation.
        if (method === 'runtime.events' && originalOwnerId && !heldOwnerId &&
          'fence' in params && params.fence && params.fence.ownerInstanceId !== originalOwnerId) {
          heldOwnerId = params.fence.ownerInstanceId
          await restartObservation
        }
        return await transport.subscribe(method, params, options)
      } }), command = join(scope.root, 'native-fixture.mjs')
    // The existing fixture CLI predates process-witness admission. Hold an actual
    // private main record open, so the original Provider discovers the real PID/FD.
    await writeFile(command, '#!/usr/bin/env node\n' + `import * as nativeFixtureFs from 'node:fs';import {join as nativeFixtureJoin} from 'node:path';
const nativeFixtureId='native-'+process.env.AGENTMUX_AGENT_SESSION_ID,nativeFixturePath=nativeFixtureJoin(process.env.AGENTMUX_STATE_DIRECTORY,'rollout-'+nativeFixtureId+'.jsonl');
if(!nativeFixtureFs.existsSync(nativeFixturePath))nativeFixtureFs.writeFileSync(nativeFixturePath,JSON.stringify({type:'session_meta',payload:{id:nativeFixtureId,source:'cli'}})+'\\n');nativeFixtureFs.openSync(nativeFixturePath,'a+');
const nativeFixtureTurn='private-fixture-turn-'+process.pid;let nativeFixtureOrdinal=nativeFixtureFs.readFileSync(nativeFixturePath,'utf8').trim().split('\\n').length;
` + (await readFile(join(repository, 'packages/core/test/fixtures/fake-codex-cli.mjs'), 'utf8')).replace(/^#!.*\n/, '').replace('const request = async (body) => {', `const request = async (body) => { if(body.eventName==='SessionStart'||body.eventName==='Stop')nativeFixtureFs.appendFileSync(nativeFixturePath,JSON.stringify({type:'event_msg',ordinal:++nativeFixtureOrdinal,timestamp:new Date().toISOString(),payload:{type:body.eventName==='SessionStart'?'task_started':'task_complete',thread_id:nativeFixtureId,turn_id:nativeFixtureTurn}})+'\\n'); body = {...body,payload:{...body.payload,hook_event_name:body.eventName,turn_id:nativeFixtureTurn}};`))
    await chmod(command, 0o700)
    const original = await client.createAgent({ providerId: 'codex', executorId: 'codex', workspacePath: scope.root,
      commandOverride: command, injectAgentMuxGuide: false, createOperationId: 'mote-original-private-create' })
    await client.reattachAgent(original.agentSessionId, 0, 'terminal')
    const native = await until(() => client.agentSession(original.agentSessionId), s => Boolean(s.nativeHandle) && s.semanticStatus?.state === 'done', 'original native identity and completed turn')
    const transcript = await readFile(native.nativeHandle!.kind === 'provider' ? native.nativeHandle!.transcriptPath! : '', 'utf8')
    const owner = client.runtimeOwnerIdentity()!
    originalOwnerId = owner.ownerInstanceId
    await scope.restartNativeDaemon()
    const replacement = await scope.restart()
    expect(replacement.owner.runtimeId).toBe(owner.runtimeId)
    expect(replacement.owner.ownerInstanceId).not.toBe(originalOwnerId)
    await until(() => client.runtimeOwnerIdentity(), s => s?.availability === 'connected' &&
      s.ownerInstanceId === replacement.owner.ownerInstanceId && heldOwnerId === s.ownerInstanceId, 'reconnected private owner')
    // Owner discovery precedes the original Session observation. Make that real
    // transport interval deterministic instead of mistaking identity for readiness.
    expect(heldOwnerId).toBe(replacement.owner.ownerInstanceId)
    expect(() => client.agentSession(original.agentSessionId)).toThrow(expect.objectContaining({ code: 'RUNTIME_UNAVAILABLE' }))
    const observation = client.connect()
    releaseObservation()
    await observation
    const saved = await client.agentSession(original.agentSessionId)
    expect(saved.agentSessionId).toBe(original.agentSessionId); expect(saved.nativeHandle).toEqual(native.nativeHandle)
    const request = { agentSessionId: original.agentSessionId, expectedRun: original.run, commandOverride: command, env: {}, operationId: 'mote-private-native-continuity' }
    const results = await Promise.all([client.ensureAgentContinuity(request), client.ensureAgentContinuity(request)])
    const current = await client.agentSession(original.agentSessionId)
    if (out) await writeFile(out, JSON.stringify({ passed: false, phase: 'continuity-response', results, current }, null, 2))
    // Concurrent retries of the same operation receive its one durable admission.
    // A different intent against the old Run must still fail the exact Run fence.
    for (const result of results) expect(result).toMatchObject({
      kind: 'resumed', previousRun: original.run, run: current.run,
      session: { agentSessionId: original.agentSessionId, nativeHandle: native.nativeHandle },
      continuity: { operationId: request.operationId, admittedAt: expect.any(Number),
        previousRun: original.run, newRun: current.run }
    })
    expect(results[1].continuity!.admittedAt).toBe(results[0].continuity!.admittedAt)
    const stale = await client.ensureAgentContinuity({ ...request, operationId: 'mote-private-stale-run' })
    expect(stale).toMatchObject({ kind: 'conflict', reason: 'session-run-changed',
      agentSessionId: original.agentSessionId, previousRun: original.run, currentRun: current.run })
    expect((await readFile(current.nativeHandle!.kind === 'provider' ? current.nativeHandle!.transcriptPath! : '', 'utf8')).startsWith(transcript)).toBe(true)
    expect(current.nativeHandle).toEqual(native.nativeHandle); expect(current.agentSessionId).toBe(original.agentSessionId)
    expect((await client.listRuns()).filter(run => run.agentSessionId === original.agentSessionId && run.state === 'running')).toHaveLength(1)
    expect(current.run.runId).not.toBe(original.run.runId)
    if (out) await writeFile(out, JSON.stringify({ passed: true, boundary: 'Private original Core/Hosted/native ctxmux process restart and fixture CLI; no models/auth/live user Runs.', originalSid: original.agentSessionId, nativeHandle: native.nativeHandle, originalRun: original.run, resumedRun: current.run, ownerRestarted: true, nativeDaemonRestarted: true, ownerIdentityPrecededSessionObservation: heldOwnerId === replacement.owner.ownerInstanceId, observationAdmissionAwaited: true, calls: 3, originalContinuationOperationIds: 1, results: results.map(r => r.kind), runningRuns: 1, originalTranscriptPrefixRetained: true, staleRunReceipt: 'session-run-changed' }, null, 2))
  } finally {
    releaseObservation()
    await scope?.cleanup(); await rpc?.dispose()
  }
}, 90_000)
