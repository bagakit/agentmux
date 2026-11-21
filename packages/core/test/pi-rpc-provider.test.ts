import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import type { AgentMuxInteractionResponse, AgentMuxRunRef, AgentMuxQuestionRequest } from '../src/types.js'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import { AgentProviderRegistry } from '../src/agent-provider.js'
import { parsePiDialog, piDialogResponse, parsePiSession } from '@agentmux/providers/pi/rpc'
import { normalizeNativeSessionId, normalizeNativeTranscriptPath } from '../src/agent-native-locator.js'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'

const exec = promisify(execFile)
const entry = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
const options = { interaction: 'rpc' }

it('qualifies native RPC and Terminal independently and checks the original transcript header before launch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amux-pi-launch-'))
  try {
    const provider = new AgentProviderRegistry().get('pi')
    expect(provider.catalog.acpStrategy).toEqual({ kind: 'none' })
    expect(provider.catalog.launchOptions.find(item => item.id === 'interaction')?.choices.map(item => item.id)).toEqual(['terminal', 'rpc'])
    const plan = { command: '/original/pi', args: ['--executor-flag', 'value'], env: { PI_CODING_AGENT_DIR: root } }
    const context = { workspacePath: root, invocationArgs: plan.args, prompt: 'Do not send on argv' }
    expect(await provider.prepareManagedLaunch!(plan, 'pi-terminal', { ...context, kind: 'create' })).toEqual({ plan })
    const transcriptPath = join(root, 'authoritative session.jsonl')
    const nativeHandle = { kind: 'provider' as const, providerId: 'pi', sessionId: 'original', transcriptPath }
    const resume = { ...context, kind: 'resume' as const, launchOptions: options, originalResume: { nativeHandle, launchOptions: options } }
    await writeFile(transcriptPath, JSON.stringify({ type: 'session', id: 'foreign', cwd: root }) + '\n')
    await expect(provider.prepareManagedLaunch!(plan, 'pi-wrong-file', resume)).rejects.toMatchObject({ code: 'AGENT_PI_RPC_RESUME_SOURCE_UNCONFIRMED' })
    await writeFile(transcriptPath, JSON.stringify({ type: 'session', id: 'original', cwd: root }) + '\n')
    const prepared = await provider.prepareManagedLaunch!(plan, 'pi-exact-file', resume)
    expect(prepared.promptDelivery).toBe('post-launch')
    expect(prepared.plan.env.PI_CODING_AGENT_DIR).toBe(root)
    expect(JSON.parse(prepared.plan.args[1]!)).toEqual({ command: plan.command,
      args: [...plan.args, '--mode', 'rpc', '--session', transcriptPath], cwd: root, resume: { sessionId: 'original', sessionFile: transcriptPath } })
    await expect(provider.prepareManagedLaunch!(plan, 'pi-mixed-mode', { ...resume, launchOptions: { interaction: 'terminal' } })).rejects
      .toMatchObject({ code: 'AGENT_PI_RPC_RESUME_SOURCE_UNCONFIRMED' })
    expect(parsePiSession({ sessionId: 'original', sessionFile: 'relative.jsonl', isStreaming: false, isCompacting: false },
      { normalizeNativeSessionId, normalizeNativeTranscriptPath })).toBeUndefined()
    const confirm = parsePiDialog({ type: 'extension_ui_request', id: 'native-answer', method: 'confirm', title: 'Arbitrary', message: 'Question' })!
    expect(piDialogResponse(confirm, { outcome: 'selected', optionId: 'no' })).toEqual({ type: 'extension_ui_response', id: 'native-answer', confirmed: false })
    expect(piDialogResponse(confirm, { outcome: 'text', text: 'false' })).toBeUndefined()
    const editor = parsePiDialog({ type: 'extension_ui_request', id: 'native-editor', method: 'editor', title: 'Edit', prefill: 'Original\ntext' })!
    expect(piDialogResponse(editor, { outcome: 'text', text: '' })).toEqual({ type: 'extension_ui_response', id: 'native-editor', value: '' })
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps a healthy original actor unconfirmed when Pi reports a different valid session file with the same id', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'amux-pi-resume-'))
  const cwd = await realpath(directory)
  const transcriptPath = join(cwd, 'expected.jsonl')
  const trace = join(cwd, 'rpc-trace.ndjson')
  const sessionId = 'same-id-two-files'
  const header = JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd }) + '\n'
  await Promise.all([writeFile(transcriptPath, header), writeFile(`${transcriptPath}.different`, header)])
  const { AgentProviderRegistry: BuiltRegistry } = await import('../dist/index.js')
  const provider = new BuiltRegistry().get('pi')
  const nativeHandle = { kind: 'provider' as const, providerId: 'pi', sessionId, transcriptPath }
  const invocationArgs = [entry('./fixtures/pi-rpc-cli.mjs')]
  const prepared = await provider.prepareManagedLaunch!({ command: process.execPath, args: [], env: { PI_FIXTURE_TRACE: trace,
    PI_FIXTURE_MISMATCH: '1', ...(process.env.AGENTMUX_PI_TEST_ACTOR_LOADER ? { NODE_OPTIONS: `--import=${process.env.AGENTMUX_PI_TEST_ACTOR_LOADER}` } : {})
  } }, 'wrong-file-live-pi', { kind: 'resume', workspacePath: cwd, invocationArgs, launchOptions: options,
    originalResume: { launchOptions: options, nativeHandle } })
  const child = spawn(prepared.plan.command, prepared.plan.args, { cwd, env: { PATH: process.env.PATH, ...prepared.plan.env },
    stdio: ['ignore', 'ignore', 'pipe'] })
  child.stderr.resume()
  try {
    await until(() => readFile(trace, 'utf8').catch(() => ''), body => body.includes('get_state'), 'original CLI reported native state')
    await expect(provider.managedStructured!.attach({ nativeActor: prepared.nativeActor!, processId: child.pid!, workspacePath: cwd,
      signal: AbortSignal.timeout(5_000) })).rejects.toMatchObject({ code: 'AGENT_PI_RPC_UNCONFIRMED' })
    expect(child.exitCode).toBeNull()
    expect(await readFile(transcriptPath, 'utf8')).toBe(header)
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), 1000)
      try { await exited } finally { clearTimeout(timer) }
    }
    await rm(directory, { recursive: true, force: true })
  }
}, 30000)

it('keeps the original Pi RPC invocation, pending dialogs and session file across Core and native process restarts', async () => {
  const scope = await headlessFixture({ ownerEntry: entry('./fixtures/acp-spatial-host.mjs'),
    ownerNodeArgs: ['--experimental-transform-types', '--import', entry('./fixtures/acp-spatial-host-loader.mjs')] })
  let core = await scope.client()
  let current: { agentSessionId: string; run: AgentMuxRunRef } | undefined
  try {
    const trace = join(scope.root, 'native.ndjson')
    const invocation = [entry('./fixtures/pi-rpc-cli.mjs'), '--executor-argument', 'configured value']
    const profile = join(scope.root, 'custom-pi-profile')
    const workspace = await realpath(scope.root)
    const transcriptPath = join(workspace, 'Pi case file.jsonl')
    const nativeSessionId = 'fixture-pi-native-session'
    await core.configureHostExecutor({ executorId: 'pi-original', config: { providerId: 'pi', label: 'Original Pi', command: process.execPath,
      args: invocation, env: { PI_FIXTURE_TRACE: trace, PI_CODING_AGENT_DIR: profile,
        ...(process.env.AGENTMUX_PI_TEST_ACTOR_LOADER ? { NODE_OPTIONS: `--import=${process.env.AGENTMUX_PI_TEST_ACTOR_LOADER}` } : {}) },
      injectAgentMuxGuide: false } })
    const state = await new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'spatial-state.json')).read()
    const { spaceId, zoneId } = state!.graph.bindings[0]!
    const cli = async (args: string[]) => {
      const report = await exec(process.execPath, [entry('../bin/amux'), '--endpoint', `unix:${scope.socketPath}`, ...args], { env: scope.env })
        .then(result => JSON.parse(result.stdout), error => {
          const parsed = JSON.parse(error.stdout || error.stderr || '{}')
          if (parsed.ok !== true) throw new Error(JSON.stringify(parsed), { cause: error })
          return parsed
        })
      return report.result
    }
    const data = async (name: string, value: unknown) => {
      const path = join(scope.root, `${name}.json`)
      await writeFile(path, JSON.stringify(value))
      return path
    }
    const opened = await cli(['agent', 'open', '--space', spaceId, '--zone', zoneId, '--new-tab', '--executor', 'pi-original',
      '--operation-id', 'open-pi-rpc', '--launch-options', await data('launch-options', options)])
    const { agentSessionId, runId } = opened.agent
    const run = { runId }
    current = { agentSessionId, run }
    const read = () => core.readAgentSession(agentSessionId)
    const readRegion = async () => (await cli(['space', 'state'])).state.graph.regions.find((region: { agentSessionId?: string }) =>
      region.agentSessionId === agentSessionId)
    const originalRegion = await readRegion()
    expect(originalRegion).toMatchObject({ kind: 'agent', agentSessionId, tabId: expect.any(String), regionId: expect.any(String) })
    const original = await until(read, session => session?.structuredPromptInput === true && Boolean(session.nativeHandle), 'confirmed Pi RPC session')
    expect(original?.nativeHandle).toEqual({ kind: 'provider', providerId: 'pi', sessionId: nativeSessionId })
    expect((await core.statusAgent(agentSessionId)).capabilities.permission).toBe('none')

    const inspectConfig = async () => await cli(['agent', 'configuration', 'inspect', '--host', 'local', '--session', agentSessionId, '--run', runId])
    const originalConfiguration = await inspectConfig()
    const modelId = JSON.stringify(['fixture', 'original'])
    const nextModelId = JSON.stringify(['fixture', 'other'])
    expect(originalConfiguration.snapshot.options).toMatchObject([{ id: 'model', currentValue: modelId },
      { id: 'thinking', currentValue: 'medium', choices: [{ value: 'off' }, { value: 'medium' }, { value: 'high' }] }])
    const setConfig = async (operationId: string, configId: string, value: string, expectedRevision: string) =>
      await cli(['agent', 'configuration', 'set', '--input', await data(operationId, {
        target: originalConfiguration.target, operationId, configId, value, expectedRevision
      })])
    expect(await setConfig('pi-stale-model', 'model', nextModelId, 'stale-revision')).toMatchObject({ outcome: 'not-applied' })
    const modelChange = await setConfig('pi-model', 'model', nextModelId, originalConfiguration.snapshot.revision)
    expect(modelChange).toMatchObject({ outcome: 'applied', acknowledgement: { options: [{ id: 'model', currentValue: nextModelId }, { id: 'thinking' }] } })
    expect(await setConfig('pi-thinking', 'thinking', 'high', modelChange.acknowledgement.revision))
      .toMatchObject({ outcome: 'applied', acknowledgement: { options: [{ id: 'model' }, { id: 'thinking', currentValue: 'high' }] } })

    const submit = async (operationId: string, prompt: string, expectedRun = run) => await cli(['agent', 'input', 'submit',
      '--session', agentSessionId, '--operation-id', operationId, '--input', await data(operationId, {
        prompt, expectedRun, execution: 'immediate', admissionIntent: { kind: 'session-conversation' }
      })])
    const observed = async (prompt: Awaited<ReturnType<typeof submit>>) => await until(() => core.inspectAgentPromptSubmission(prompt.key),
      record => record?.admission?.native?.outcome === 'admitted', 'admitted Pi native prompt')
    await observed(await submit('pi-handled-command', '/handled'))
    const rejected = await submit('pi-rejected-command', '/rejected')
    await until(() => core.inspectAgentPromptSubmission(rejected.key), record => record?.admission?.native?.outcome === 'not-applied', 'original Pi rejected prompt')
    await observed(await submit('pi-native-form', 'Native forms'))
    const next = async (title: string) => {
      const result = await until(async () => (await read())?.pendingInteraction?.request,
        value => value?.kind === 'question' && value.questions[0]?.title === title && !value.responseUnavailableReason, `Pi question ${title}`)
      return result as AgentMuxQuestionRequest
    }
    let request = await next('Choose one')
    expect(request.evidence).toMatchObject({ source: 'native-rpc', nativeProtocolId: 'pi-rpc', nativeSessionId, run })
    expect((await read())?.semanticStatus).toMatchObject({ source: 'native-rpc', state: 'working' })
    expect((await core.statusAgent(agentSessionId)).observation.source).toBe('native-rpc')
    expect(request.questions[0]?.options[1]?.label).toBe('岩石\u2028🪨')
    const firstRequestId = request.id
    const readTrace = async () => (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))

    await scope.restart()
    core = await scope.client()
    request = await next('Choose one')
    expect(request.id).toBe(firstRequestId)
    expect((await read())?.run).toEqual(run)
    expect(await readRegion()).toMatchObject({ agentSessionId, tabId: originalRegion.tabId, regionId: originalRegion.regionId })
    expect((await readTrace()).filter(item => item.type === 'invocation')).toEqual([expect.objectContaining({
      argv: [...invocation.slice(1), '--mode', 'rpc'], cwd: workspace, profile, credentialLeaked: false
    })])
    expect((await readTrace()).filter(item => item.type === 'set_model')).toEqual([expect.objectContaining({ provider: 'fixture', modelId: 'other' })])

    const respond = async (request: AgentMuxQuestionRequest, operationId: string, response: AgentMuxInteractionResponse) =>
      await cli(['agent', 'interaction', 'respond', '--input', await data(operationId, { agentSessionId, expectedRun: run,
        operationId, expectedRequest: request, response })])
    const select: AgentMuxInteractionResponse = { kind: 'question', requestId: request.id, outcome: 'answered',
      answers: [{ questionId: request.questions[0]!.id, optionId: '1' }] }
    expect(await respond(request, 'pi-answer-select', select)).toMatchObject({ delivery: 'native-rpc-written', nativeAdoption: 'unknown' })
    expect(await respond(request, 'pi-answer-select', select)).toMatchObject({ delivery: 'native-rpc-written' })
    const answered = request
    request = await next('Confirmation')
    await expect(respond(answered, 'pi-stale-select', select)).rejects.toThrow(/UNKNOWN_AGENT_INTERACTION|AGENT_INTERACTION_UNCONFIRMED/u)
    expect(await respond(request, 'pi-answer-confirm', { kind: 'question', requestId: request.id, outcome: 'answered',
      answers: [{ questionId: request.questions[0]!.id, optionId: 'no' }] })).toMatchObject({ delivery: 'native-rpc-written' })
    request = await next('Enter a value')
    expect(request.questions[0]).toMatchObject({ acceptsText: true, textPlaceholder: 'example' })
    const originalText = '第一行\nSecond\u2028line'
    expect(await respond(request, 'pi-answer-input', { kind: 'question', requestId: request.id, outcome: 'answered',
      answers: [{ questionId: request.questions[0]!.id, text: originalText }] })).toMatchObject({ delivery: 'native-rpc-written' })
    request = await next('Review draft')
    expect(request.questions[0]).toMatchObject({ acceptsText: true, textInitialValue: 'Original\nDraft' })
    expect(await respond(request, 'pi-answer-editor', { kind: 'question', requestId: request.id, outcome: 'cancelled' }))
      .toMatchObject({ delivery: 'native-rpc-written' })
    const finished = await until(read, session => session?.semanticStatus?.state === 'done' && Boolean(session.nativeHandle?.kind === 'provider' &&
      session.nativeHandle.transcriptPath) && !session.pendingInteraction, 'native settled and persisted Pi file')
    expect(finished?.nativeHandle).toEqual({ kind: 'provider', providerId: 'pi', sessionId: nativeSessionId, transcriptPath })
    expect((await readTrace()).filter(item => item.type === 'extension_ui_response').map(({ pid: _pid, ...item }) => item)).toEqual([
      { type: 'extension_ui_response', id: 'native-select', value: '岩石\u2028🪨' },
      { type: 'extension_ui_response', id: 'native-confirm', confirmed: false },
      { type: 'extension_ui_response', id: 'native-input', value: originalText },
      { type: 'extension_ui_response', id: 'native-editor', cancelled: true }
    ])
    const history = await cli(['agent', 'history', '--host', 'local', '--session', agentSessionId, '--source', 'native'])
    expect(JSON.stringify(history)).toContain('Pi succeeded')

    const diagnostics: string[] = []
    const unsubscribe = core.onEvent(event => {
      if (event.type === 'agent-error' && event.agentSessionId === agentSessionId) diagnostics.push(`${event.code} ${event.message}`)
    })
    const restarted = (await cli(['agent', 'restart', '--session', agentSessionId, '--run', runId, '--operation-id', 'pi-restart'])).session
    current = restarted
    expect(restarted.agentSessionId).toBe(agentSessionId)
    expect(restarted.run.runId).not.toBe(runId)
    expect(restarted.nativeHandle).toEqual(finished?.nativeHandle)
    try {
      await until(read, session => session?.run.runId === restarted.run.runId && session.structuredPromptInput === true, 'continued ready Pi RPC session')
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n${diagnostics.join('\n')}`, { cause: error })
    } finally { unsubscribe() }
    expect(await readRegion()).toMatchObject({ agentSessionId, tabId: originalRegion.tabId, regionId: originalRegion.regionId })
    const requests = await readTrace()
    const invocations = requests.filter(item => item.type === 'invocation')
    expect(invocations).toHaveLength(2)
    expect(invocations[0].pid).not.toBe(invocations[1].pid)
    expect(invocations[1].argv).toEqual([...invocation.slice(1), '--mode', 'rpc', '--session', transcriptPath])
    expect(invocations[1].originalInputs).toEqual(['Native forms'])
    expect(requests.some(item => ['switch_session', 'new_session', 'fork'].includes(item.type))).toBe(false)
    await observed(await submit('pi-followup', 'Continue original', restarted.run))
    await observed(await submit('pi-abort-original', 'Abort me', restarted.run))
    const interrupt = (promptOperationId: string) => cli(['agent', 'interrupt', '--session', agentSessionId, '--run', restarted.run.runId,
      '--prompt-operation-id', promptOperationId])
    await expect(interrupt('foreign-prompt-operation')).rejects.toThrow(/AGENT_STRUCTURED_CANCEL_UNCONFIRMED/u)
    expect(await interrupt('pi-abort-original')).toMatchObject({ agentSessionId, runId: restarted.run.runId, promptOperationId: 'pi-abort-original' })
    expect((await readTrace()).filter(item => item.type === 'abort')).toHaveLength(1)
    expect((await core.listRuns()).find(item => item.runId === restarted.run.runId)?.state).toBe('running')
  } finally {
    if (current) await core.stopAgent(current.agentSessionId, current.run, { operationId: 'stop-pi-rpc-fixture' }).catch(() => {})
    await scope.cleanup()
  }
}, 60000)
