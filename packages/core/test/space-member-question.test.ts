import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import { readSpaceSnapshot } from '../src/space-authority-stream.js'
import { classifyInputFailure } from '../src/input-outcome.js'
import { connectSpaceMember } from '../src/space-member-client.js'
import { parseSpaceMemberParams } from '../src/space-member-codec.js'
import { hostRouteScope } from '../src/host-route.js'
import { encodeHostedValue } from '../src/hosted-value.js'
import { defineAgentProvider } from '../src/agent-provider.js'
import { hostedTestOwner } from './helpers/hosted-runtime-port.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { questionReplyOwner } from './helpers/question-reply-owner.js'
import { createSpaceSessionsFixture } from './helpers/space-session-fixture.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import type { AgentMuxClient } from '../src/client.js'
import type { AgentMuxAcpEvent } from '../src/types.js'
import type { AgentMuxHostedInvocation } from '../src/hosted-client-contract.js'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const release of cleanup.splice(0).reverse()) await release(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

async function localMember(f: { client: AgentMuxClient; root: string; close(): Promise<void> }, agentSessionId: string) {
  cleanup.push(f.close)
  const owner = hostedTestOwner(f.client), hosted = new AgentMuxHostedRuntimeService(f.client, null, () => owner)
  cleanup.push(() => hosted.dispose())
  const spatialState = new AgentMuxSpatialStateStore(join(f.root, 'space.json'))
  const { spaceId, zoneId } = await spatialState.registerFolder({ id: 'project', name: 'Project', path: f.root, hostId: 'local' })
  const session = f.client.agentSession(agentSessionId), { executorId } = session
  const admission = await spatialState.admitAgentOpen({ request: { schemaVersion: 5, operation: 'agent.open', requestId: 'original-C',
    content: { kind: 'new-agent', executorId }, destination: { spaceId, zoneId, newTab: true }, focus: false }, agentSessionId,
    execution: { hostId: 'local', runtimeId: owner.runtimeId, executorRevision: 'revision', workspaceId: 'project', workspacePath: f.root }, regionResource: {} })
  const target = { reference: { runtimeId: owner.runtimeId, spaceId }, regionId: admission.record.address.regionId, runtimeId: owner.runtimeId,
    agentSessionId, expectedRun: session.run, expectedAdmission: { kind: 'creation' as const, operationId: 'original-C' } }
  const path = join(f.root, 'member.sock')
  const server = new AgentMuxControlServer({ socketPath: path, spatialState, hostedRuntime: () => hosted, coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path } }); cleanup.push(() => rpc.dispose())
  const client = await connectSpaceMember(rpc, target); cleanup.push(() => client.dispose())
  const removeMember = async () => {
    const control = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path } })
    try {
      const snapshot = await readSpaceSnapshot(control, target.reference)
      await control.call('space.apply', { reference: target.reference, expectedRevision: snapshot.revision,
        changes: { remove: { tabs: [admission.record.address.tabId], regions: [target.regionId] } } })
      const current = await readSpaceSnapshot(control, target.reference)
      expect(current.scope.regions.find(region => region.regionId === target.regionId)).toBeUndefined()
    } finally { await control.dispose() }
  }
  return { client, target, rpc, path, removeMember }
}

it('the original member submits a native record reply once and recovers its exact prompt receipt without an event lease', async () => {
  const f = await questionReplyOwner(), { client, target, rpc, path } = await localMember(f, f.input.agentSessionId)
  const input = { ...f.input, authorHuman: true as const, sourceChannel: 'question-reply' as const }
  const managed = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path }, credentials: f.credentials }); cleanup.push(() => managed.dispose())
  const denied = await connectSpaceMember(managed, target); cleanup.push(() => denied.dispose())
  await expect(denied.replySessionQuestion(input)).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
  const wrong = await connectSpaceMember(rpc, { ...target, expectedAdmission: { kind: 'creation', operationId: 'another-C' } })
  cleanup.push(() => wrong.dispose())
  await expect(wrong.replySessionQuestion(input)).rejects.toMatchObject({ code: 'SPACE_MEMBER_ADMISSION_UNCONFIRMED' })
  await expect(client.replySessionQuestion({ ...input, source: { ...input.source, nativeSessionId: 'other-identity' } }))
    .rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  expect(f.send).not.toHaveBeenCalled()
  const receipt = await client.replySessionQuestion(input)
  expect(receipt).toMatchObject({ operationId: input.operationId, recordId: input.recordId, source: input.source, outcome: 'submitted' })
  const cli = await runSourceObjectCli(['--endpoint', 'unix:' + path, 'space', 'member', 'call', '--input', '-'], objectCliEnvironment(f.root),
    JSON.stringify({ target, call: { method: 'runtime.invoke', params: { consumerId: 'cli-member', fence: { runtimeId: target.runtimeId,
      ownerInstanceId: hostedTestOwner(f.client).ownerInstanceId }, invocation: { method: 'replySessionQuestion', args: [input] } } } }))
  expect(cli.code, cli.stderr).toBe(0)
  expect(JSON.parse(cli.stdout).result.value).toEqual(receipt)
  expect((await client.inspectAgentPromptSubmission(f.key))?.admission).toMatchObject({ acknowledged: true, transport: 'native' })
  expect(f.send).toHaveBeenCalledOnce()
  expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it.each(['preparation', 'claimed'] as const)('revoking membership during native %s prevents the historical answer and keeps ordinary input', async stage => {
  const f = await questionReplyOwner(), { client, removeMember } = await localMember(f, f.input.agentSessionId)
  const provider = f.client.providers.get(f.input.source.providerId), prepare = provider.prepareNativeInput!
  let removed = false
  provider.prepareNativeInput = async (...args) => {
    const prepared = await prepare(...args), verify = prepared.assertCurrent.bind(prepared)
    prepared.assertCurrent = async () => {
      const capabilities = await verify()
      const claim = await f.store.readPromptAdmission(f.key.agentSessionId, f.key.expectedRun, f.key.submissionId)
      if (!removed && (stage === 'preparation' || claim?.admission)) { await removeMember(); removed = true }
      return capabilities
    }
    return prepared
  }
  const result = await client.replySessionQuestion({ ...f.input, authorHuman: true, sourceChannel: 'question-reply' })
    .then(receipt => ({ receipt }), error => ({ code: error.code, message: error.message }))
  expect(removed, JSON.stringify(result)).toBe(true)
  expect(f.send).not.toHaveBeenCalled()
  expect(result).toMatchObject({ code: stage === 'preparation' ? 'SPACE_MEMBER_ADMISSION_UNCONFIRMED' : 'AGENT_PROMPT_INPUT_NOT_APPLIED' })
  const claim = await f.client.inspectAgentPromptSubmission(f.key)
  if (stage === 'preparation') expect(claim).toBeNull()
  else expect(claim?.admission).toMatchObject({ inputKey: f.key, notApplied: true, native: { outcome: 'not-applied' } })
  await f.client.writeAgent({ agentSessionId: f.input.agentSessionId, expectedRun: f.input.expectedRun, source: 'user', data: 'Ordinary local input' })
  expect(f.rawInput).toHaveBeenCalledWith(f.input.expectedRun.runId, 'Ordinary local input')
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

async function pendingMember() {
  const provider = defineAgentProvider({ catalog: { id: 'member-acp', label: 'Member ACP', executable: process.execPath,
    expectedProcess: 'node', promptDelivery: 'positional-argv', readySignal: { kind: 'foreground-process', expectedProcess: 'node' },
    hookStrategy: { kind: 'none' }, resumeStrategy: { kind: 'none' }, acpStrategy: { kind: 'adapter' },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: false, replyCorrelation: 'none' } },
    buildArgs: (_prompt, args) => [...args], hook: { rules: [] } })
  const sid = 'member-acp-session'
  const f = await rpcOwnerFixture([sid], undefined, () => ({ providerId: provider.id, executorId: provider.id }), () => ({ providers: [provider] }))
  const { client, target, rpc, removeMember } = await localMember(f, sid)
  let emit!: (event: AgentMuxAcpEvent) => void
  const respondQuestion = vi.fn(async () => {}), respondPermission = vi.fn(async () => {})
  await f.client.bindAcp(sid, { adapterId: 'member-adapter', sessionId: 'native',
    onEvent(listener) { emit = listener; return () => {} }, respondQuestion, respondPermission, close: async () => {} })
  emit({ type: 'question', requestId: 'native-question', questions: [{ id: 'q', prompt: 'Which path?', options: [], acceptsText: true }] })
  const request = await vi.waitFor(async () => {
    const current = (await client.readAgentSession(sid))?.pendingInteraction?.request
    if (current?.kind !== 'question') throw Error('Waiting for original question')
    return current
  })
  const response = { kind: 'question' as const, requestId: request.id, outcome: 'answered' as const, answers: [{ questionId: 'q', text: 'Keep both' }] }
  const input = { agentSessionId: sid, expectedRun: target.expectedRun, operationId: 'original-answer', expectedRequest: request, response }
  return { f, sid, client, target, rpc, removeMember, emit, respondQuestion, respondPermission, request, response, input }
}

it('revoking membership while reading an original question leaves the pending request answerable by its authorized owner', async () => {
  const { f, sid, client, input, removeMember, respondQuestion } = await pendingMember()
  const inspect = f.client.inspectAgentInteractionOperation.bind(f.client)
  vi.spyOn(f.client, 'inspectAgentInteractionOperation').mockImplementationOnce(async selector => {
    const original = await inspect(selector)
    await removeMember()
    return original
  })
  await expect(client.respondAgentInteraction(input)).rejects.toMatchObject({ code: 'SPACE_MEMBER_ADMISSION_UNCONFIRMED' })
  expect(respondQuestion).not.toHaveBeenCalled()
  expect(await inspect({ agentSessionId: sid, operationId: input.operationId })).toBeNull()
  expect((await f.client.readAgentSession(sid))?.pendingInteraction?.request).toEqual(input.expectedRequest)
  const accepted = await f.client.respondAgentInteraction({ ...input, operationId: 'independent-authorized-answer' })
  expect(accepted).toMatchObject({ delivery: 'acp-acknowledged', run: input.expectedRun })
  expect(respondQuestion).toHaveBeenCalledOnce()
})

it('the original member delivers a pending question to the real ACP bridge and inspects its receipt without granting permissions', async () => {
  const { f, sid, client, target, rpc, emit, respondQuestion, respondPermission, request, response, input } = await pendingMember()
  const changed = { ...request, questions: request.questions.map(question => ({ ...question, prompt: 'Different intent' })) }
  await expect(client.respondAgentInteraction({ ...input, expectedRequest: changed })).rejects.toMatchObject({ code: 'UNKNOWN_AGENT_INTERACTION' })
  expect(respondQuestion).not.toHaveBeenCalled()
  const receipt = await client.respondAgentInteraction(input)
  expect(receipt).toMatchObject({ operationId: input.operationId, authorHuman: true, expectedRequest: request, response, delivery: 'acp-acknowledged' })
  expect(await client.inspectAgentInteractionOperation({ agentSessionId: sid, operationId: input.operationId })).toEqual(receipt)
  expect(await client.respondAgentInteraction(input)).toEqual(receipt)
  expect(respondQuestion).toHaveBeenCalledExactlyOnceWith('native-question', { outcome: 'answered', answers: response.answers }, expect.any(AbortSignal))
  emit({ type: 'permission', requestId: 'native-permission', title: 'Confirm', options: [{ id: 'allow', label: 'Allow', kind: 'allow-once' }] })
  const permission = await vi.waitFor(async () => {
    const current = (await client.readAgentSession(sid))?.pendingInteraction?.request
    if (current?.kind !== 'permission') throw Error('Waiting for original permission request')
    return current
  })
  const decision = { ...input, operationId: 'permission-attempt', expectedRequest: permission,
    response: { requestId: permission.id, kind: 'permission' as const, decision: { outcome: 'selected' as const, optionId: 'allow' } } }
  await expect(rpc.call('space.member.call', { target, call: { method: 'runtime.invoke', params: { consumerId: 'permission-attempt',
    fence: { runtimeId: target.runtimeId, ownerInstanceId: hostedTestOwner(f.client).ownerInstanceId },
    invocation: { method: 'respondAgentInteraction', args: [decision] } } } })).rejects.toMatchObject({
      code: 'CONTROL_PERMISSION_DENIED', detail: undefined, controlFailure: undefined })
  expect(await client.inspectAgentInteractionOperation({ agentSessionId: sid, operationId: decision.operationId })).toBeNull()
  expect((await client.readAgentSession(sid))?.pendingInteraction?.request).toEqual(permission)
  expect(respondPermission).not.toHaveBeenCalled(); expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

const identity = { reference: { runtimeId: 'B', spaceId: 'project' }, regionId: 'region', runtimeId: 'D', agentSessionId: 'sid',
  expectedAdmission: { kind: 'creation' as const, operationId: 'C' } }
const target = { ...identity, expectedRun: { runId: 'original-run' } }
const original = { agentSessionId: target.agentSessionId, expectedRun: target.expectedRun, operationId: 'answer' }
const pending = { ...original, expectedRequest: { id: 'request', kind: 'question' as const, agentSessionId: target.agentSessionId,
  questions: [{ id: 'q', prompt: 'Select', options: [], acceptsText: true as const }],
  evidence: { source: 'acp' as const, observedAt: 1, acpAdapterId: 'adapter', acpSessionId: 'native', run: target.expectedRun } },
  response: { requestId: 'request', kind: 'question' as const, outcome: 'answered' as const, answers: [{ questionId: 'q', text: 'Answer' }] } }
const historical = { ...original, afterSubmissionId: null, source: { providerId: 'provider', nativeSessionId: 'native' },
  recordId: 'record', turnId: 'turn', answers: [{ questionId: 'q', answer: 'Answer' }] }
const invoke = (method: string, ...args: unknown[]) => ({ method: 'runtime.invoke' as const, params: { consumerId: 'original-consumer',
  fence: { runtimeId: 'D', ownerInstanceId: 'D-instance' }, invocation: encodeHostedValue({ method, args }) } })

it.each([['respondAgentInteraction', pending], ['replySessionQuestion', historical]] as const)(
  '%s stays on the original Run and cannot become a delegated method, a reading operation or caller authority', (method, input) => {
    const call = invoke(method, input)
    expect(parseSpaceMemberParams('space.member.call', { target, call })).toEqual({ target, call })
    expect(() => hostRouteScope(call, false)).toThrow(expect.objectContaining({ code: 'HOST_ROUTE_INVALID' }))
    for (const kind of ['session', 'conversation']) expect(() => parseSpaceMemberParams('space.member.call', { target: { ...identity, kind }, call }))
      .toThrow(expect.objectContaining({ code: 'CONTROL_PERMISSION_DENIED' }))
    const parse = (...args: unknown[]) => parseSpaceMemberParams('space.member.call', { target, call: invoke(method, ...args) })
    for (const change of [{ agentSessionId: 'another-sid' }, { expectedRun: { runId: 'another-run' } },
      { moteSource: { spaceId: 'another-space', regionId: target.regionId, tabId: 't', zoneId: 'z' } }])
      expect(() => parse({ ...input, ...change })).toThrow(expect.objectContaining({ code: 'SPACE_MEMBER_TARGET_MISMATCH' }))
    expect(() => parse(input, { caller: 'forged' })).toThrow(expect.objectContaining({ code: 'INVALID_CONTROL_REQUEST' }))
    for (const change of [{ sourceDevice: {} }, { externalAction: {} }, { caller: {} }, { authorAgentSessionId: 'another-sid' },
      { commandOverride: 'untrusted' }, { args: [] }, { env: {} }])
      expect(() => parse({ ...input, ...change })).toThrow(expect.objectContaining({ code: 'INVALID_CONTROL_REQUEST' }))
  })

it('rejects a permission decision even with an exact Run and rejects an unrelated question inside an otherwise valid answer', () => {
  const parse = (change: object) => parseSpaceMemberParams('space.member.call', { target, call: invoke('respondAgentInteraction', { ...pending, ...change }) })
  const { expectedRequest, response } = pending
  const permission = { ...expectedRequest, kind: 'permission', title: 'Permission', options: [{ id: 'allow', kind: 'allow-once', label: 'Allow' }] }
  const decision = { kind: 'permission', requestId: permission.id, decision: { outcome: 'selected', optionId: 'allow' } }
  for (const change of [{ expectedRequest: permission, response: decision }, { response: decision }, { expectedRequest: permission }])
    expect(() => parse(change)).toThrow(expect.objectContaining({ code: 'CONTROL_PERMISSION_DENIED' }))
  for (const change of [{ expectedRequest: { ...expectedRequest, agentSessionId: 'another-sid' } },
    { expectedRequest: { ...expectedRequest, evidence: { ...expectedRequest.evidence, run: { runId: 'another-run' } } } },
    { response: { ...response, requestId: 'another-request' } }])
    expect(() => parse(change)).toThrow(expect.objectContaining({ code: 'SPACE_MEMBER_TARGET_MISMATCH' }))
})

it('a replaced execution Run rejects both original answers without writing to the Source namesake or its successor', async () => {
  const f = await createSpaceSessionsFixture(cleanup), sid = target.agentSessionId
  await f.b.put(sid, 1, target.expectedRun.runId); await f.d.put(sid, 1, target.expectedRun.runId)
  const admitted = await f.admit('D-in-B', f.d.owner.runtimeId, sid, 'C')
  const client = await connectSpaceMember(f.b.rpc, { ...target, reference: f.reference, regionId: admitted.address.regionId, runtimeId: f.d.owner.runtimeId })
  cleanup.push(() => client.dispose())
  expect((await client.readAgentSession(sid))?.run).toEqual(target.expectedRun)
  const successor = await f.d.put(sid, 2, 'successor')
  const read = vi.spyOn(f.d.core, 'readAgentSession'), localReply = vi.spyOn(f.b.core, 'replySessionQuestion'), localAnswer = vi.spyOn(f.b.core, 'respondAgentInteraction')
  await expect(client.replySessionQuestion(historical)).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  await expect(client.respondAgentInteraction(pending)).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  expect(read).not.toHaveBeenCalled()
  expect(localAnswer).not.toHaveBeenCalled(); expect(localReply).not.toHaveBeenCalled()
  expect(await client.inspectAgentInteractionOperation({ agentSessionId: sid, operationId: pending.operationId })).toBeNull()
  expect(await client.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: sid, expectedRun: target.expectedRun, submissionId: historical.operationId })).toBeNull()
  expect((await f.d.core.readAgentSession(sid))?.run).toEqual(successor.run)
})

it('an adopted member route cannot delegate answers or fall back to the direct user carrier', async () => {
  const f = await createSpaceSessionsFixture(cleanup), sid = target.agentSessionId
  await f.d.put(sid, 1, target.expectedRun.runId)
  const identity = (runtimeId: string) => ({ runtimeId, publicKey: runtimeId + '-key', fingerprint: runtimeId + '-fingerprint' })
  const admitted = await f.admit('D-in-B', f.d.owner.runtimeId, sid, 'C', {
    source: identity(f.b.owner.runtimeId), hops: [{ edgeId: 'original-D', target: identity(f.d.owner.runtimeId) }] })
  const route = { ...target, reference: f.reference, regionId: admitted.address.regionId, runtimeId: f.d.owner.runtimeId }
  const answer = vi.spyOn(f.d.core, 'respondAgentInteraction'), reply = vi.spyOn(f.d.core, 'replySessionQuestion')
  const fence = { runtimeId: route.runtimeId, ownerInstanceId: f.d.owner.ownerInstanceId }
  const invocations: AgentMuxHostedInvocation[] = [{ method: 'respondAgentInteraction', args: [pending] }, { method: 'replySessionQuestion', args: [historical] }]
  for (const invocation of invocations) {
    const result = f.b.rpc.call('space.member.call', { target: route, call: { method: 'runtime.invoke', params: { consumerId: 'reader',
      fence, invocation } } })
    await expect(result).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED', detail: 'not_applied',
      controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } })
    const kind = invocation.method === 'respondAgentInteraction' ? 'interaction' : 'question'
    const refusal = await result.catch(error => error)
    expect(classifyInputFailure(kind, refusal).phase).toBe('rejected')
    expect(classifyInputFailure(kind, refusal, { previous: 'unknown' }).phase).toBe('unknown')
  }
  expect(answer).not.toHaveBeenCalled(); expect(reply).not.toHaveBeenCalled()
})
