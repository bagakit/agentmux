import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import type { AgentMuxRunRef } from '../src/types.js'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'

const exec = promisify(execFile)
const entry = (path: string) => fileURLToPath(new URL(path, import.meta.url))

it('answers an OMP ACP form on the original callback through the public CLI', async () => {
  const scope = await headlessFixture({ ownerEntry: entry('./fixtures/acp-spatial-host.mjs'),
    ownerNodeArgs: ['--experimental-transform-types', '--import', entry('./fixtures/acp-spatial-host-loader.mjs')] })
  let core = await scope.client()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
  let started: { agentSessionId: string; run: AgentMuxRunRef } | undefined
  try {
    const trace = join(scope.root, 'requests.ndjson')
    const frames = async () => (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const release = join(scope.root, 'ready')
    await writeFile(release, '')
    await core.configureHostExecutor({ executorId: 'omp', config: { providerId: 'omp', label: 'OMP',
      command: entry('./fixtures/acp-run-cli.mjs'), args: [], injectAgentMuxGuide: false,
      env: { ACP_RUN_EXPECTED_ARGS: '["--mode","acp"]', ACP_RUN_TRACE: trace, ACP_RUN_RELEASE: release, ACP_RUN_REQUEST_FORM: '1' } } })
    const grid = new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'spatial-state.json'))
    const { spaceId, zoneId } = (await grid.read())!.graph.bindings[0]!
    const cli = async (args: string[]) => JSON.parse((await exec(process.execPath, [
      entry('../bin/amux'), '--endpoint', `unix:${scope.socketPath}`, ...args
    ], { env: scope.env })).stdout).result
    const launch = join(scope.root, 'launch.json')
    await writeFile(launch, JSON.stringify({ interaction: 'acp' }))
    const { agent: { agentSessionId, runId } } = await cli(['agent', 'open', '--space', spaceId, '--zone', zoneId, '--new-tab',
      '--executor', 'omp', '--operation-id', 'open-form', '--launch-options', launch])
    const run = { runId }
    started = { agentSessionId, run }
    await core.refreshAgentSession(agentSessionId, run)
    await until(() => core.readAgentSession(agentSessionId), session => session?.nativeHandle?.kind === 'provider', 'original OMP')
    const prompt = join(scope.root, 'prompt.json')
    await writeFile(prompt, JSON.stringify({ expectedRun: run, execution: 'immediate',
      admissionIntent: { kind: 'session-conversation' }, prompt: 'Ask for release and label' }))
    await cli(['agent', 'input', 'submit', '--session', agentSessionId, '--operation-id', 'start-form', '--input', prompt])
    const expectedRequest = await until(async () => (await core.readAgentSession(agentSessionId))?.pendingInteraction?.request,
      request => request?.kind === 'question', 'original form')
    expect(expectedRequest).toMatchObject({ kind: 'question', canDecline: true, evidence: { source: 'acp', run, acpAdapterId: 'omp' },
      questions: [
        { id: 'q0', prompt: 'Which release?', acceptsText: true, options: [{ id: 'stable-id' }, { id: 'canary-id' }] },
        { id: 'q1', prompt: 'What label?', acceptsText: true, options: [{ id: 'default-label' }] }
      ] })
    if (!expectedRequest || expectedRequest.kind !== 'question') throw new Error('No original form')
    const foreign = await until(frames, seen => seen.some(frame => frame.method === 'client-response' && frame.id === 81),
      'the foreign form was refused', 4000)
    expect(foreign.find(frame => frame.method === 'client-response' && frame.id === 81)?.error?.code).toBe(-32601)
    const operation = { agentSessionId, expectedRun: run, expectedRequest, operationId: 'answer-form' }
    await expect(rpc.call('agent.interaction.respond', { ...operation, response: {
      kind: 'question', requestId: expectedRequest.id, outcome: 'answered',
      answers: [{ questionId: 'q0', optionId: 'Stable' }, { questionId: 'q1', text: 'custom' }]
    } })).rejects.toMatchObject({ code: 'INVALID_AGENT_INTERACTION_RESPONSE' })
    await rpc.dispose()
    await core.dispose()
    await scope.restart()
    core = await scope.client()
    expect(await until(async () => (await core.readAgentSession(agentSessionId))?.pendingInteraction?.request,
      request => request?.id === expectedRequest.id, 'the original form after rejoining its Run')).toEqual(expectedRequest)
    const answer = join(scope.root, 'answer.json')
    await writeFile(answer, JSON.stringify({ ...operation, response: {
      kind: 'question', requestId: expectedRequest.id, outcome: 'answered',
      answers: [{ questionId: 'q1', text: 'rehearsal build' }, { questionId: 'q0', optionId: 'stable-id' }]
    } }))
    const args = ['agent', 'interaction', 'respond', '--input', answer]
    const receipt = await cli(args)
    expect(receipt).toMatchObject({ delivery: 'acp-acknowledged', nativeAdoption: 'unknown', run })
    expect(await cli(args)).toEqual(receipt)
    await until(() => core.statusAgent(agentSessionId), status => status.observation.semantic === 'idle', 'original form finished')
    for (const outcome of ['declined', 'cancelled']) {
      await cli(['agent', 'input', 'submit', '--session', agentSessionId, '--operation-id', `start-${outcome}`, '--input', prompt])
      const question = await until(async () => (await core.readAgentSession(agentSessionId))?.pendingInteraction?.request,
        request => request?.kind === 'question' && request.id !== expectedRequest.id, 'following form')
      await writeFile(answer, JSON.stringify({ agentSessionId, expectedRun: run, expectedRequest: question,
        operationId: `answer-${outcome}`, response: { kind: 'question', requestId: question?.id, outcome } }))
      expect(await cli(args)).toMatchObject({ delivery: 'acp-acknowledged', run })
      await until(() => core.readAgentSession(agentSessionId), session => Boolean(session) &&
        session?.pendingInteraction?.request.id !== question?.id, 'following form no longer awaits an answer')
    }
    const traceFrames = await frames()
    expect(traceFrames[0]).toMatchObject({ method: 'initialize', params: { clientCapabilities: { elicitation: { form: {} } } } })
    expect(traceFrames.filter(frame => frame.method === 'client-response')).toEqual([
      expect.objectContaining({ id: 81, error: { code: -32601, message: expect.any(String) } }),
      expect.objectContaining({ id: 82, result: { action: 'accept', content: { q0: 'stable-id', q1__other: 'rehearsal build' } } }),
      expect.objectContaining({ id: 81, error: { code: -32601, message: expect.any(String) } }),
      expect.objectContaining({ id: 82, result: { action: 'decline' } }),
      expect.objectContaining({ id: 81, error: { code: -32601, message: expect.any(String) } }),
      expect.objectContaining({ id: 82, result: { action: 'cancel' } })
    ])
    expect(new Set(traceFrames.map(frame => frame.pid)).size).toBe(1)
  } finally {
    try {
      if (started) await core.stopAgent(started.agentSessionId, started.run, { operationId: 'close-form' }).catch(() => {})
      await rpc.dispose()
    } finally { await scope.cleanup() }
  }
}, 45000)
