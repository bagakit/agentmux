import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import type { AgentMuxRunRef, AgentPromptInputKey } from '../src/types.js'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'

const exec = promisify(execFile)
const entry = (path: string) => fileURLToPath(new URL(path, import.meta.url))

it('steers only the exact active Grok prompt, then answers its original question', async () => {
  const scope = await headlessFixture({ ownerEntry: entry('./fixtures/acp-spatial-host.mjs'),
    ownerNodeArgs: ['--experimental-transform-types', '--import', entry('./fixtures/acp-spatial-host-loader.mjs')] })
  const core = await scope.client()
  let active: { agentSessionId: string; run: AgentMuxRunRef } | undefined
  try {
    const trace = join(scope.root, 'grok.ndjson')
    const release = join(scope.root, 'ready')
    await writeFile(release, '')
    await core.configureHostExecutor({ executorId: 'grok', config: { providerId: 'grok', label: 'Grok structured',
      command: entry('./fixtures/acp-run-cli.mjs'), args: [], injectAgentMuxGuide: false,
      env: { ACP_RUN_EXPECTED_ARGS: '["agent","stdio"]', ACP_RUN_TRACE: trace, ACP_RUN_RELEASE: release, ACP_RUN_GROK_INTERACTION: '1' } } })
    const grid = new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'spatial-state.json'))
    const { spaceId, zoneId } = (await grid.read())!.graph.bindings[0]!
    const cli = async (args: string[]) => JSON.parse((await exec(process.execPath, [
      entry('../bin/amux'), '--endpoint', `unix:${scope.socketPath}`, ...args
    ], { env: scope.env })).stdout).result
    const launch = join(scope.root, 'launch.json')
    await writeFile(launch, JSON.stringify({ interaction: 'acp' }))
    const { agent: { agentSessionId, runId } } = await cli(['agent', 'open', '--space', spaceId, '--zone', zoneId, '--new-tab',
      '--executor', 'grok', '--operation-id', 'grok-open', '--launch-options', launch])
    const run = { runId }
    active = { agentSessionId, run }
    await core.refreshAgentSession(agentSessionId, run)
    await until(() => core.readAgentSession(agentSessionId), session => session?.nativeHandle?.kind === 'provider', 'original Grok')
    const file = join(scope.root, 'input.json')
    const nativeSessionId = 'fixture-original-acp-session'
    const submit = async (operationId: string, prompt: string, expectedTurnId?: string) => {
      await writeFile(file, JSON.stringify({ expectedRun: run, execution: 'immediate', prompt,
        admissionIntent: expectedTurnId === undefined ? { kind: 'session-conversation' } : {
          kind: 'native-conversation', source: { providerId: 'grok', nativeSessionId }, expectedTurnId
        } }))
      return await cli(['agent', 'input', 'submit', '--session', agentSessionId,
        '--operation-id', operationId, '--input', file]) as { key: AgentPromptInputKey }
    }
    const initial = await submit('forefront', 'Original Grok foreground prompt')
    const foreground = await until(() => core.inspectAgentPromptSubmission(initial.key),
      input => input?.admission?.native?.outcome === 'admitted', 'native original input')
    const expectedTurnId = foreground?.admission?.native?.requestId
    expect(expectedTurnId).toMatch(/^acp-prompt-[a-f0-9]{64}$/u)
    await submit('stale-target', 'Do not deliver', 'another-native-turn')
    const rejected = await submit('rejected-native', 'Native rejection', expectedTurnId)
    const rejection = await until(() => core.inspectAgentPromptSubmission(rejected.key),
      input => input?.admission?.native?.outcome === 'not-applied', 'native explicit rejection', 4000).catch(async cause => {
      await writeFile(file, JSON.stringify({ key: rejected.key }))
      const state = await cli(['agent', 'input', 'inspect', '--input', file])
      const methods = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line).method)
      throw new Error(JSON.stringify({ input: state?.input, record: state?.record, methods }), { cause })
    })
    expect(rejection?.admission?.native).toMatchObject({ outcome: 'not-applied', plan: { expectedTurnId } })
    const steered = await submit('steer-native', 'Consider a narrower change', expectedTurnId)
    const queued = await until(() => core.inspectAgentPromptSubmission(steered.key),
      input => input?.admission?.native?.outcome === 'admitted', 'native interjection accepted')
    expect(queued?.admission?.native).toMatchObject({ outcome: 'admitted', turnId: expectedTurnId,
      plan: { operation: 'steer', expectedTurnId } })
    expect((await submit('steer-native', 'Consider a narrower change', expectedTurnId)).key).toEqual(steered.key)
    const question = await until(async () => (await core.readAgentSession(agentSessionId))?.pendingInteraction?.request,
      request => request?.kind === 'question', 'original Grok question')
    expect(question).toMatchObject({ kind: 'question', nativeToolCallId: 'grok-original-question',
      evidence: { source: 'acp', run, acpSessionId: nativeSessionId }, questions: [{ id: 'route', prompt: 'Which route?',
        options: [{ id: 'native-option', label: 'Balanced' }], acceptsText: true }] })
    expect((await core.statusAgent(agentSessionId)).observation).toMatchObject({ process: 'running', semantic: 'awaiting-input' })
    await writeFile(file, JSON.stringify({ agentSessionId, expectedRun: run, expectedRequest: question, operationId: 'answer-native',
      response: { kind: 'question', requestId: question?.id, outcome: 'answered', answers: [{ questionId: 'route', text: 'Narrow it to one file' }] } }))
    expect(await cli(['agent', 'interaction', 'respond', '--input', file])).toMatchObject({ delivery: 'acp-acknowledged', nativeAdoption: 'unknown' })
    // The original callback returns and its prompt settles on the native wire without a second prompt or cancel.
    await until(() => core.readAgentSession(agentSessionId), session =>
      Boolean(session) && session?.pendingInteraction?.request.id !== question?.id, 'original Grok question settled')
    const frames = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(frames.filter(frame => frame.method === '_x.ai/interject').map(frame => frame.params)).toEqual([
      { sessionId: nativeSessionId, text: 'Native rejection' }, { sessionId: nativeSessionId, text: 'Consider a narrower change' }
    ])
    expect(frames.filter(frame => frame.method === 'session/prompt')).toHaveLength(1)
    expect(frames.some(frame => frame.method === 'session/cancel')).toBe(false)
    expect(frames.filter(frame => frame.method === 'client-response')).toEqual([expect.objectContaining({ id: 71, result: {
      outcome: 'accepted', answers: { 'Which route?': ['Other'] }, annotations: { 'Which route?': { notes: 'Narrow it to one file' } }
    } })])
  } finally {
    try {
      if (active) await core.stopAgent(active.agentSessionId, active.run, { operationId: 'stop-grok-fixture' }).catch(() => {})
    } finally { await scope.cleanup() }
  }
}, 30000)
