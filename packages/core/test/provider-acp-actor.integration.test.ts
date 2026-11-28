import { parseAgentMuxMessageFrame, parseAgentMuxMessagePrefix } from '../src/agent-message-render.js'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import type { AgentMuxClientEvent, AgentMuxRunRef } from '../src/types.js'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { fileUploadRevision } from '../src/public-rpc-files.js'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'
import { acpActor } from '../src/providers/acp-owner.js'
import { consumeConversationWindowPage } from '../src/conversation-changes.js'
import { projectConversationWindow } from '../src/conversation.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'

const exec = promisify(execFile)
const entry = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
type RecordedRequest = { pid: number; id?: number | string; method: string; params: unknown; result?: unknown }

it.each([
  { providerId: 'antigravity', scenario: 'the original native writer is closed' },
  { providerId: 'fx', scenario: 'the executable speaks ACP under a different agent identity' }
])('cannot acknowledge a prompt when $scenario', async ({ providerId, scenario }) => {
  const root = await mkdtemp(join(tmpdir(), 'acp-original-writer-'))
  const release = join(root, 'session-ready')
  const closed = join(root, 'native-input-closed')
  const trace = join(root, 'native-requests.ndjson')
  await writeFile(release, '')
  // The deployed owner runs from the built package. Only the native CLI is a fixture.
  const { AgentProviderRegistry: BuiltRegistry } = await import('../dist/index.js')
  const built = new BuiltRegistry().get(providerId)
  const plan = await built.prepareManagedLaunch!({
    command: entry('./fixtures/acp-run-cli.mjs'), args: [], env: {
      ACP_RUN_TRACE: trace, ACP_RUN_RELEASE: release,
      ...(providerId === 'fx' ? { ACP_RUN_AGENT_NAME: 'another-agent' } : { ACP_RUN_CLOSE_INPUT_SIGNAL: closed })
    }
  }, 'original-writer-operation', { kind: 'create', workspacePath: root, invocationArgs: [], prompt: '', launchOptions: { interaction: 'acp' } })
  expect(JSON.parse(plan.plan.args[1]!)).toEqual({
    command: entry('./fixtures/acp-run-cli.mjs'), args: providerId === 'fx' ? ['acp'] : [], cwd: root,
    ...(providerId === 'fx' ? { expectedAgentName: 'fx' } : {})
  })
  const processEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENTMUX_') && !key.startsWith('CTXMUX_')))
  const child = spawn(plan.plan.command, plan.plan.args, { cwd: root, env: { ...processEnv, ...plan.plan.env }, stdio: ['ignore', 'ignore', 'pipe'] })
  let diagnostic = ''
  child.stderr.on('data', bytes => { diagnostic = (diagnostic + bytes.toString()).slice(-2048) })
  try {
    const { actorId, lifecycleOperationId, token } = plan.nativeActor!
    const identity = { actorId, lifecycleOperationId, processId: child.pid! }
    const signal = AbortSignal.timeout(8_000)
    const wrongPeer = providerId === 'fx'
    await until(() => access(wrongPeer ? trace : closed).then(() => true, () => false), Boolean, scenario, 6000)
      .catch(error => { throw new Error(diagnostic || error.message, { cause: error }) })
    const original = await until(() => acpActor.inspect(identity, token, signal), snapshot => snapshot.state !== 'initializing', scenario)
    expect(original).toMatchObject(wrongPeer
      ? { state: 'initialization-unconfirmed', stage: 'initialize' }
      : { state: 'ready', sessionId: 'fixture-original-acp-session' })
    const submission = acpActor.submitPrompt(identity, token, {
      sessionId: 'fixture-original-acp-session', requestId: 'acp-prompt-' + 'a'.repeat(64),
      prompt: 'a'.repeat(512 * 1024)
    }, signal)
    if (wrongPeer) await expect(submission).resolves.toMatchObject({ outcome: 'not-applied' })
    else await expect(submission).rejects.toMatchObject({ code: 'AGENT_ACP_ACTOR_UNCONFIRMED' })
    const requests: RecordedRequest[] = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.map(request => request.method)).toEqual(wrongPeer ? ['initialize'] : ['initialize', 'session/new'])
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      const cleanupTimeout = setTimeout(() => child.kill('SIGKILL'), 2000)
      try { await exited } finally { clearTimeout(cleanupTimeout) }
    }
    await rm(root, { recursive: true, force: true })
  }
}, 15000)

it('qualifies a terminal-only Executor without removing Antigravity ACP from the Host', async () => {
  const scope = await headlessFixture({ ownerEntry: entry('./fixtures/acp-spatial-host.mjs'),
    ownerNodeArgs: ['--experimental-transform-types', '--import', entry('./fixtures/acp-spatial-host-loader.mjs')] })
  const core = await scope.client()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
  let started: { agentSessionId: string; run: AgentMuxRunRef } | undefined
  try {
    const executorId = 'terminal-wrapper'
    const command = join(scope.root, 'terminal-wrapper.sh')
    await writeFile(command, '#!/bin/sh\nexec /bin/sleep 180\n', { mode: 0o700 })
    await rpc.call('settings.executors.register', { hostId: 'local', executorId, input: { config: {
      providerId: 'antigravity', label: 'Original terminal wrapper', command, args: [], env: {},
      injectAgentMuxGuide: false, terminalOnly: true
    } } })
    const exact = (await rpc.call('settings.executors.discover', { hostId: 'local', executorId })).executors[0]
    expect(exact).toMatchObject({ executorId, terminalOnly: true, launchOptions: [{ id: 'interaction', choices: [
      { id: 'terminal' }, { id: 'terminal-immediate' }
    ] }, { id: 'sandbox' }] })
    const original = (await rpc.call('settings.executors.discover', { hostId: 'local', executorId: 'antigravity' })).executors[0]
    expect(original?.launchOptions?.map(option => option.id)).toEqual(['interaction', 'sandbox'])

    const state = await new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'spatial-state.json')).read()
    const { spaceId, zoneId } = state!.graph.bindings[0]!
    const cli = [entry('../bin/amux'), '--endpoint', `unix:${scope.socketPath}`, 'agent', 'open', '--space', spaceId, '--zone', zoneId,
      '--new-tab', '--executor', executorId]
    const choices = join(scope.root, 'interaction.json')
    await writeFile(choices, JSON.stringify({ interaction: 'acp' }))
    const before = await core.listRuns()
    await expect(core.createAgentWithDelivery({ providerId: 'antigravity', executorId,
      createOperationId: 'refused-desktop-acp', workspacePath: scope.root, commandOverride: command,
      terminalOnly: true, launchOptions: { interaction: 'acp' } })).rejects.toMatchObject({
      code: 'AGENT_EXECUTOR_INTERACTION_UNSUPPORTED'
    })
    const refused = await exec(process.execPath, [...cli, '--operation-id', 'refused-acp', '--launch-options', choices], { env: scope.env })
      .then(result => result.stdout, error => error.stdout || error.stderr)
    expect(refused).toContain('AGENT_EXECUTOR_INTERACTION_UNSUPPORTED')
    expect(await core.listRuns()).toEqual(before)
    const result = await exec(process.execPath, [...cli, '--operation-id', 'allowed-terminal'], { env: scope.env })
    const { agentSessionId, runId } = JSON.parse(result.stdout).result.agent
    started = { agentSessionId, run: { runId } }
    expect(await core.readAgentSession(agentSessionId)).toMatchObject({ agentSessionId, executorId, run: { runId } })
    expect((await core.listRuns()).find(run => run.runId === runId)?.state).toBe('running')
  } finally {
    try {
      if (started) await core.stopAgent(started.agentSessionId, started.run, { operationId: 'stop-terminal-fixture' }).catch(() => {})
      await rpc.dispose()
    } finally { await scope.cleanup() }
  }
}, 30000)

it('uses the selected Antigravity terminal delivery policy through Executor discovery and public launch', async () => {
  const scope = await headlessFixture({ ownerEntry: entry('./fixtures/acp-spatial-host.mjs'),
    ownerNodeArgs: ['--experimental-transform-types', '--import', entry('./fixtures/acp-spatial-host-loader.mjs')] })
  const core = await scope.client()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
  const started: { agentSessionId: string; run: AgentMuxRunRef }[] = []
  try {
    const trace = join(scope.root, 'agy-terminal-launch.ndjson')
    const command = join(scope.root, 'terminal-fixture.mjs')
    await writeFile(command, `#!${process.execPath}
import { appendFileSync } from 'node:fs'
appendFileSync(process.env.AGY_TERMINAL_TRACE, JSON.stringify(process.argv.slice(2)) + '\\n')
setInterval(() => {}, 1000)
`, { mode: 0o700 })
    const file = join(scope.root, 'native-settings.json')
    const originalSettings = '{"queuedMessages":"queue","historySize":9223372036854775807}'
    await writeFile(file, originalSettings)
    for (const [executorId, args] of [['agy-terminal', []], ['agy-inline', ['--prompt-interactive', '--', '-settings', originalSettings]],
      ['agy-file', [`--settings=${file}`]], ['agy-wrapper', []]] as const) {
      await core.configureHostExecutor({ executorId, config: { providerId: 'antigravity', label: executorId, command,
        args: [...args], env: { AGY_TERMINAL_TRACE: trace }, injectAgentMuxGuide: false,
        ...(executorId === 'agy-wrapper' ? { terminalOnly: true as const } : {}) } })
    }
    const advertised = (await rpc.call('settings.executors.discover', { hostId: 'local', executorId: 'agy-terminal' })).executors[0]
    expect(advertised?.launchOptions?.find(option => option.id === 'interaction')?.choices.map(choice => choice.id))
      .toEqual(['terminal', 'terminal-immediate', 'acp'])
    const state = await new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'spatial-state.json')).read()
    const { spaceId, zoneId } = state!.graph.bindings[0]!
    const options = join(scope.root, 'launch-options.json')
    await writeFile(options, JSON.stringify({ interaction: 'terminal-immediate' }))
    const cli = [entry('../bin/amux'), '--endpoint', `unix:${scope.socketPath}`, 'agent', 'open', '--space', spaceId, '--zone', zoneId, '--new-tab']
    const selectPolicy = ['--launch-options', options]
    const open = async (executorId: string, operationId: string, selected: readonly string[]) => {
      const opened = await exec(process.execPath, [...cli, '--executor', executorId, '--operation-id', operationId, ...selected], { env: scope.env })
      const { agentSessionId, runId } = JSON.parse(opened.stdout).result.agent
      started.push({ agentSessionId, run: { runId } })
      return await core.readAgentSession(agentSessionId)
    }
    const session = await open('agy-terminal', 'open-terminal-immediate', selectPolicy)
    expect(session?.launchOptions).toMatchObject({ interaction: 'terminal-immediate' })
    await open('agy-inline', 'open-with-inline-settings', selectPolicy)
    const rejected = async (executorId: string, operationId: string) =>
      await exec(process.execPath, [...cli, '--executor', executorId, '--operation-id', operationId, ...selectPolicy], { env: scope.env })
        .then(result => result.stdout, error => error.stdout || error.stderr)
    expect(await rejected('agy-file', 'refuse-settings-replacement')).toContain('AGENT_LAUNCH_OPTION_CONFLICT')
    await open('agy-wrapper', 'open-terminal-only-with-policy', selectPolicy)
    await open('agy-file', 'open-with-authored-settings', [])
    const invocations = await until(() => readFile(trace, 'utf8').then(body => body.trim().split('\n').map(line => JSON.parse(line))),
      values => values.length === 4, 'the original terminal launch argument lists')
    expect(invocations).toEqual([['--settings={"queuedMessages":"send-immediately"}'],
      ['--prompt-interactive', '--', '--settings={"queuedMessages":"send-immediately","historySize":9223372036854775807}'],
      ['--settings={"queuedMessages":"send-immediately"}'], [`--settings=${file}`]])
    expect(await readFile(file, 'utf8')).toBe(originalSettings)
  } finally {
    try {
      for (const original of started) await core.stopAgent(original.agentSessionId, original.run).catch(() => {})
      await rpc.dispose()
    } finally { await scope.cleanup() }
  }
}, 60000)

it.each([
  { providerId: 'dsh', argv: ['--profile', 'acp'], selectedMode: false },
  { providerId: 'fx', argv: ['acp'], selectedMode: false },
  { providerId: 'qwen-code', argv: ['--acp'], selectedMode: false },
  { providerId: 'goose', argv: ['acp'], selectedMode: false },
  { providerId: 'cline', argv: ['--acp'], selectedMode: false },
  { providerId: 'auggie', argv: ['--acp'], selectedMode: false },
  { providerId: 'codebuddy', argv: ['--acp'], selectedMode: false },
  { providerId: 'devin', argv: ['acp'], selectedMode: false },
  { providerId: 'kilo', argv: ['acp'], selectedMode: false },
  { providerId: 'qoder', argv: ['--acp'], selectedMode: false },
  { providerId: 'autohand', argv: ['--acp'], selectedMode: false },
  { providerId: 'muse', argv: ['acp'], selectedMode: false },
  { providerId: 'mistral-vibe', argv: [], selectedMode: false },
  { providerId: 'amp', argv: [], selectedMode: false },
  { providerId: 'mimo-code', argv: ['acp', '--port', '0'], selectedMode: false },
  { providerId: 'minimax-code', argv: ['acp'], selectedMode: false },
  { providerId: 'opencode2', argv: ['acp'], selectedMode: false },
  { providerId: 'kiro', argv: ['acp'], selectedMode: true },
  { providerId: 'omp', argv: ['--mode', 'acp'], selectedMode: true },
  { providerId: 'grok', argv: ['--permission-mode', 'default', 'agent', 'stdio'], selectedMode: true }
])('uses the exact $providerId invocation for creation, input and resume', async ({ providerId, argv, selectedMode }) => {
  const scope = await headlessFixture({ ownerEntry: entry('./fixtures/acp-spatial-host.mjs'),
    ownerNodeArgs: ['--experimental-transform-types', '--import', entry('./fixtures/acp-spatial-host-loader.mjs')] })
  const core = await scope.client()
  let started: { agentSessionId: string; run: AgentMuxRunRef } | undefined
  try {
    const invocation = join(scope.root, 'native-invocation.ndjson')
    const trace = join(scope.root, 'native-requests.ndjson')
    const release = join(scope.root, 'native-response-ready')
    await writeFile(release, 'resume the original')
    const catalog = await core.catalog()
    expect(catalog.find(item => item.id === providerId)).toMatchObject({ acpStrategy: { kind: 'adapter' } })
    const profile = providerId === 'mimo-code' ? {
      MIMOCODE_HOME: join(scope.root, 'custom profile'), XDG_DATA_HOME: join(scope.root, 'private data'),
      MIMOCODE_ENABLE_QUESTION_TOOL: 'true'
    } : undefined
    await core.configureHostExecutor({ executorId: providerId, config: {
      providerId, label: providerId, command: entry('./fixtures/acp-run-cli.mjs'), args: profile ? ['--port', '0'] : [],
      env: { ...(profile ? { ...profile, ACP_RUN_EXPECTED_ENV: JSON.stringify(profile), ACP_RUN_AGENT_NAME: 'MiMoCode' } : {}),
        ACP_RUN_EXPECTED_ARGS: JSON.stringify(argv), ...(providerId === 'fx' ? { ACP_RUN_AGENT_NAME: providerId } : {}),
        ACP_RUN_INVOCATION: invocation, ACP_RUN_TRACE: trace, ACP_RUN_RELEASE: release,
        ACP_RUN_RESUME_RELEASE: release }, injectAgentMuxGuide: false
    } })
    const state = await new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'spatial-state.json')).read()
    const { spaceId, zoneId } = state!.graph.bindings[0]!
    const cli = [entry('../bin/amux'), '--endpoint', `unix:${scope.socketPath}`]
    const launchOptions = join(scope.root, 'launch-options.json')
    await writeFile(launchOptions, JSON.stringify({ interaction: 'acp', ...(providerId === 'grok' ? { 'permission-mode': 'default' } : {}) }))
    const operationId = `open-${providerId}-fixture`
    const opened = await exec(process.execPath, [...cli, 'agent', 'open', '--space', spaceId, '--zone', zoneId,
      '--new-tab', '--executor', providerId, '--operation-id', operationId,
      ...(selectedMode ? ['--launch-options', launchOptions] : [])], { env: scope.env })
    const { agentSessionId, runId } = JSON.parse(opened.stdout).result.agent
    started = { agentSessionId, run: { runId } }
    const readInvocation = () => readFile(invocation, 'utf8').then(body => body.trim().split('\n').map(line => JSON.parse(line)), error => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    const [actualArgv] = await until(readInvocation, invocations => invocations.length > 0, 'invocation of the original native process')
    expect(actualArgv).toEqual(argv)
    await core.refreshAgentSession(agentSessionId, { runId })
    const original = await until(() => core.readAgentSession(agentSessionId), session =>
      session?.structuredPromptInput === true && !!session.nativeHandle, 'confirmed original native Session')
    expect(original).toMatchObject({ agentSessionId, providerId, run: { runId }, structuredPromptInput: true,
      nativeHandle: { kind: 'provider', providerId, sessionId: 'fixture-original-acp-session' } })
    expect((await core.statusAgent(agentSessionId)).capabilities).toMatchObject({ timeline: 'streaming', permission: 'respond' })
    const promptFile = join(scope.root, 'prompt.json')
    await writeFile(promptFile, JSON.stringify({ prompt: 'Original native permission diagnostic', expectedRun: { runId },
      execution: 'immediate', admissionIntent: { kind: 'session-conversation' } }))
    const input = JSON.parse((await exec(process.execPath, [...cli, 'agent', 'input', 'submit', '--session', agentSessionId,
      '--operation-id', `prompt-${providerId}-fixture`, '--input', promptFile], { env: scope.env })).stdout).result
    const admitted = await until(() => core.inspectAgentPromptSubmission(input.key), record =>
      record?.admission?.native?.outcome === 'admitted', 'confirmed original native prompt dispatch')
    const permission = await until(async () => (await core.readAgentSession(agentSessionId))?.pendingInteraction?.request,
      request => request?.kind === 'permission', 'the original Provider permission')
    expect(permission).toMatchObject({ evidence: { source: 'acp', acpAdapterId: providerId, acpSessionId: 'fixture-original-acp-session' } })
    const answer = join(scope.root, 'answer.json')
    await writeFile(answer, JSON.stringify({ agentSessionId, expectedRun: { runId },
      operationId: `permission-${providerId}-fixture`, expectedRequest: permission,
      response: { kind: 'permission', requestId: permission?.id, decision: { outcome: 'selected', optionId: 'native-allow-exact' } } }))
    const response = await exec(process.execPath, [...cli, 'agent', 'interaction', 'respond', '--input', answer], { env: scope.env })
    expect(JSON.parse(response.stdout).result).toMatchObject({ delivery: 'acp-acknowledged' })
    await until(() => core.statusAgent(agentSessionId), status => status.observation.semantic === 'idle',
      'the original native prompt completion')
    const restarted = JSON.parse((await exec(process.execPath, [...cli, 'agent', 'restart', '--session', agentSessionId,
      '--run', runId, '--operation-id', `restart-${providerId}-fixture`], { env: scope.env })).stdout).result.session
    started = restarted
    expect(restarted.run.runId).not.toBe(runId)
    expect(restarted).toMatchObject({ agentSessionId, nativeHandle: original!.nativeHandle })
    expect(await readInvocation()).toEqual([argv, argv])
    const requests: RecordedRequest[] = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.map(request => request.method)).toEqual(['initialize', 'session/new', 'session/prompt', 'client-response', 'initialize', 'session/resume'])
    expect(admitted?.admission?.native).toMatchObject({ requestId: requests[2]!.id })
    expect(requests[2]!.params).toMatchObject({ sessionId: 'fixture-original-acp-session',
      prompt: [{ type: 'text', text: expect.any(String) }] })
    expect(parseAgentMuxMessageFrame((requests[2]!.params as { prompt: { text: string }[] }).prompt[0]!.text))
      .toMatchObject({ body: 'Original native permission diagnostic', declaredHumanMessageId: expect.any(String) })
    expect(requests[5]!.params).toMatchObject({ sessionId: 'fixture-original-acp-session', cwd: scope.root })
  } finally {
    try {
      if (started) await core.stopAgent(started.agentSessionId, started.run, { operationId: `stop-${providerId}-fixture` }).catch(() => {})
    } finally { await scope.cleanup() }
  }
}, 60000)

it.each(['joined', 'split', 'refusal', 'rpc-error'])('keeps the original ACP question and post-turn observations for %s', async background => {
  const scope = await headlessFixture({ ownerEntry: entry('./fixtures/acp-spatial-host.mjs'),
    ownerNodeArgs: ['--experimental-transform-types', '--import', entry('./fixtures/acp-spatial-host-loader.mjs')] })
  const core = await scope.client()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
  const failedActivity = new Map<string, Extract<AgentMuxClientEvent, { type: 'agent-timeline' }>>()
  const stopTimeline = core.onEvent(event => {
    if (event.type === 'agent-timeline' && event.mutation.type === 'upsert' &&
        event.mutation.item.content === 'Prompt reply' && event.mutation.item.status === 'failed') failedActivity.set(event.agentSessionId, event)
  }, { observeMessages: false })
  let started: { agentSessionId: string; run: AgentMuxRunRef } | undefined
  try {
    const trace = join(scope.root, 'native-requests.ndjson')
    const release = join(scope.root, 'ready')
    await writeFile(release, '')
    const stateDirectory = scope.env.AGENTMUX_STATE_DIRECTORY!
    const failedPrompt = background === 'refusal' || background === 'rpc-error'
    if (failedPrompt) await writeFile(join(stateDirectory, 'force-acp-reply-before-ack'), '')
    const executorId = 'agy-structured-fixture'
    await core.configureHostExecutor({ executorId, config: {
      providerId: 'antigravity', label: 'AGY structured', command: entry('./fixtures/acp-run-cli.mjs'),
      args: [], env: { ACP_RUN_TRACE: trace, ACP_RUN_RELEASE: release, ACP_RUN_RESUME_RELEASE: release,
        ACP_RUN_BACKGROUND: background }, injectAgentMuxGuide: false
    } })
    const spatial = new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'spatial-state.json'))
    const { spaceId, zoneId } = (await spatial.read())!.graph.bindings[0]!
    const options = join(scope.root, 'options.json')
    await writeFile(options, JSON.stringify({ interaction: 'acp' }))
    const cli = [entry('../bin/amux'), '--endpoint', `unix:${scope.socketPath}`]
    const opened = await exec(process.execPath, [...cli, 'agent', 'open', '--space', spaceId, '--zone', zoneId,
      '--new-tab', '--executor', executorId, '--launch-options', options, '--operation-id', 'create-native-question'], { env: scope.env })
    const { agentSessionId, runId } = JSON.parse(opened.stdout).result.agent
    const run = { runId }
    started = { agentSessionId, run }
    await core.refreshAgentSession(agentSessionId, run)
    const original = await until(() => core.readAgentSession(agentSessionId), session => !!session?.nativeHandle, 'the original AGY conversation')
    const promptFile = join(scope.root, 'prompt.json')
    await writeFile(promptFile, JSON.stringify({ prompt: 'Original prompt', expectedRun: run,
      execution: 'immediate', admissionIntent: { kind: 'session-conversation' } }))
    const submitted = JSON.parse((await exec(process.execPath, [...cli, 'agent', 'input', 'submit', '--session', agentSessionId,
      '--operation-id', 'original-prompt', '--input', promptFile], { env: scope.env })).stdout).result
    const question = await until(async () => (await core.readAgentSession(agentSessionId))?.pendingInteraction?.request,
      request => request !== undefined, 'the original native question')
    expect(question).toMatchObject({ kind: 'question', nativeToolCallId: 'interaction_9960062f', evidence: {
      source: 'acp', run, acpSessionId: 'fixture-original-acp-session'
    }, questions: [{ id: 'interaction_9960062f', prompt: 'Choose the next option',
      options: [{ id: '1', label: 'Same label' }, { id: '2', label: 'Same label' },
        ...(background === 'split' ? [{ id: '3', label: '3' }] : [])] }] })
    const readTimeline = () => core.sessionTimeline(agentSessionId)
    const replyStatus = failedPrompt ? 'failed' : 'complete'
    const timeline = await until(readTimeline, snapshot =>
      snapshot.items.some(item => item.content?.includes('Later update')) &&
        snapshot.items.some(item => item.content === 'Prompt reply' && item.status === replyStatus), 'post-turn output of the original AGY Session')
    expect(timeline.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ content: 'Prompt reply', kind: 'assistant_message', status: replyStatus }),
      expect.objectContaining({ content: 'Later update', kind: 'assistant_message' }),
      expect.objectContaining({ title: 'Background tool', kind: 'tool_call', status: 'complete' })
    ]))
    if (question?.kind !== 'question') throw new Error('The native question is not pending.')
    await expect(rpc.call('agent.interaction.respond', { agentSessionId, expectedRun: run, expectedRequest: question,
      operationId: 'wrong-choice-label', response: { kind: 'question', requestId: question.id, outcome: 'answered',
        answers: [{ questionId: 'interaction_9960062f', optionId: 'Same label' }] }
    })).rejects.toMatchObject({ code: 'INVALID_AGENT_INTERACTION_RESPONSE' })
    const answer = join(scope.root, 'answer.json')
    await writeFile(answer, JSON.stringify({ agentSessionId, expectedRun: run, expectedRequest: question,
      operationId: 'answer-exact-choice', response: { kind: 'question', requestId: question?.id, outcome: 'answered',
        answers: [{ questionId: 'interaction_9960062f', optionId: '2' }] } }))
    const first = await exec(process.execPath, [...cli, 'agent', 'interaction', 'respond', '--input', answer], { env: scope.env })
    const retried = await exec(process.execPath, [...cli, 'agent', 'interaction', 'respond', '--input', answer], { env: scope.env })
    expect(JSON.parse(first.stdout).result).toMatchObject({ delivery: 'acp-acknowledged' })
    expect(JSON.parse(retried.stdout).result).toEqual(JSON.parse(first.stdout).result)
    const failure = background === 'refusal' ? 'refusal' : background === 'rpc-error'
      ? 'The original ACP prompt returned JSON-RPC error -32077.' : undefined
    if (failure) {
      const status = await until(() => core.readAgentSession(agentSessionId), session => session?.semanticStatus?.state === 'error',
        'original ACP failure remains visible after later activity')
      expect(status?.semanticStatus).toMatchObject({ state: 'error', detail: failure, source: 'acp' })
    } else {
      await until(() => core.statusAgent(agentSessionId), status => status.observation.semantic === 'idle',
        'post-turn output does not keep the original Agent working')
    }
    const inspectPrompt = () => rpc.call('agent.input.inspect', { key: submitted.key })
    if (failedPrompt) {
      const observed = await until(() => failedActivity.get(agentSessionId), Boolean, 'the original failed ACP Activity through the hosted stream')
      expect(observed?.evidence).toMatchObject({ source: 'acp', run })
      expect((await rpc.call('agent.input.inspect', { key: { ...submitted.key, submissionId: 'unsubmitted-operation' } })).record).toBeNull()
      expect(await readFile(join(stateDirectory, 'acp-reply-before-ack'), 'utf8')).toBe('claimed')
      await expect(access(join(stateDirectory, 'acp-ack-during-activity'))).resolves.toBeUndefined()
      expect((await inspectPrompt()).record?.nativeResult?.state).toBe('failed')
    } else {
      expect((await inspectPrompt()).record?.nativeResult?.state).toBe('unknown')
    }
    const restarted = JSON.parse((await exec(process.execPath, [...cli, 'agent', 'restart', '--session', agentSessionId,
      '--run', runId, '--operation-id', 'resume-structured-agy'], { env: scope.env })).stdout).result.session
    started = restarted
    expect(restarted).toMatchObject({ agentSessionId, nativeHandle: original!.nativeHandle })
    expect(restarted.run.runId).not.toBe(runId)
    const requests: RecordedRequest[] = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    if (failedPrompt) {
      const keyFile = join(scope.root, 'inspect-original-prompt.json')
      await writeFile(keyFile, JSON.stringify({ key: submitted.key }))
      const inspected = await exec(process.execPath, [...cli, 'agent', 'input', 'inspect', '--input', keyFile], { env: scope.env })
      expect(JSON.parse(inspected.stdout).result.record, 'delivery and native failure for the original input operation').toMatchObject({
        admission: { acknowledged: true, native: { outcome: 'admitted' } },
        nativeResult: { state: 'failed', run, nativeSessionId: 'fixture-original-acp-session',
          nativeTurnId: requests[2]!.id, correlation: { kind: 'native-request-end' } }
      })
    }
    expect(requests.map(item => item.method)).toEqual(['initialize', 'session/new', 'session/prompt', 'client-response', 'initialize', 'session/resume'])
    expect(requests[3]).toMatchObject({ id: 49, result: { outcome: { outcome: 'selected', optionId: '2' } } })
    expect(requests[5]!.params).toMatchObject({ sessionId: 'fixture-original-acp-session', cwd: scope.root })
  } finally {
    stopTimeline()
    try {
      if (started) await core.stopAgent(started.agentSessionId, started.run, { operationId: 'stop-original-agy' }).catch(() => {})
      await rpc.dispose()
    } finally { await scope.cleanup() }
  }
}, 30000)

it('opens and rejoins one ACP Session, then awaits an exact resume before binding a replacement Run', async () => {
  const scope = await headlessFixture({ ownerEntry: entry('./fixtures/acp-spatial-host.mjs'),
    ownerNodeArgs: ['--experimental-transform-types', '--import', entry('./fixtures/acp-spatial-host-loader.mjs')] })
  let core = await scope.client()
  let started: { agentSessionId: string; run: AgentMuxRunRef } | undefined
  try {
    const trace = join(scope.root, 'acp-run.ndjson'), release = join(scope.root, 'release-original-native-reply')
    const resumeRelease = join(scope.root, 'release-original-native-resume-reply')
    const cancelRelease = join(scope.root, 'release-original-native-cancel-reply')
    const configRelease = join(scope.root, 'release-original-native-configuration-reply')
    const executorId = 'structured-acp-test'
    await core.configureHostExecutor({ executorId, config: {
      providerId: 'antigravity', label: 'Structured ACP test', command: entry('./fixtures/acp-run-cli.mjs'),
      args: [], env: { ACP_RUN_TRACE: trace, ACP_RUN_RELEASE: release, ACP_RUN_RESUME_RELEASE: resumeRelease, ACP_RUN_CANCEL_RELEASE: cancelRelease, ACP_RUN_CONFIGURATION_RELEASE: configRelease }, injectAgentMuxGuide: false
    } })
    const createOperationId = 'original-structured-acp'
    const spatial = new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'spatial-state.json'))
    const state = await spatial.read()
    const { spaceId, zoneId } = state!.graph.bindings[0]!
    const launchOptions = join(scope.root, 'launch-options.json')
    await writeFile(launchOptions, JSON.stringify({ interaction: 'acp' }))
    const cli = [entry('../bin/amux'), '--endpoint', `unix:${scope.socketPath}`]
    const inputEpoch = await core.readAgentInputEpoch()
    const opened = await exec(process.execPath, [...cli, 'agent', 'open', '--space', spaceId, '--zone', zoneId, '--new-tab', '--executor', executorId,
      '--launch-options', launchOptions, '--prompt', 'Original creation draft', '--operation-id', createOperationId,
      ...(inputEpoch ? ['--input-epoch', inputEpoch] : [])], { env: scope.env }).catch(error => {
      const report = JSON.parse(error.stdout || error.stderr || '{}')
      if (report.ok !== true || report.result?.outcome !== 'partial') throw error
      return { stdout: JSON.stringify(report) }
    })
    const result = JSON.parse(opened.stdout).result
    expect(result).toMatchObject({ outcome: 'partial', agent: { initialPrompt: 'unconfirmed' } })
    const session = (await core.readAgentSession(result.agent.agentSessionId))!
    started = session
    expect(session.run).toEqual({ runId: result.agent.runId })
    expect((await spatial.read())?.graph.regions.some(region => region.agentSessionId === session.agentSessionId && region.runId === session.run.runId)).toBe(true)
    const allCalls = async (): Promise<RecordedRequest[]> => await readFile(trace, 'utf8').then(body => body.trim().split('\n').map(line => JSON.parse(line)), error => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    const calls = async () => (await allCalls()).filter(call => call.method !== 'session/set_config_option')
    const initial = await until(calls, calls => calls.length >= 2, 'exact ACP initialization and creation')
    expect(initial.map(call => call.method)).toEqual(['initialize', 'session/new'])
    expect(initial[1]!.params).toEqual({ cwd: scope.root, mcpServers: [] })
    expect(initial[0]!.pid).toBe(initial[1]!.pid)
    const nativePid = initial[0]!.pid
    const original = (await core.listRuns()).find(run => run.runId === session.run.runId)!
    expect(original.state).toBe('running')
    expect(session.nativeHandle).toBeUndefined()
    const initialKey = session.creation?.initialInputKey
    expect(initialKey).toMatchObject({ agentSessionId: session.agentSessionId, expectedRun: session.run })
    expect(await core.inspectAgentPromptSubmission(initialKey!)).toBeNull()
    expect(await calls()).toEqual(initial)
    const owner = scope.owner
    await core.dispose()
    const restarted = await scope.restart()
    expect(restarted.owner.runtimeId).toBe(owner.runtimeId)
    expect(restarted.owner.ownerInstanceId).not.toBe(owner.ownerInstanceId)
    core = await scope.client()
    const current = (await core.listRuns()).find(run => run.runId === session.run.runId)!
    expect(current).toMatchObject({ runId: original.runId, pid: original.pid, state: 'running' })
    expect(() => process.kill(nativePid, 0)).not.toThrow()
    await writeFile(release, 'complete the original request')
    const saved = await until(() => core.readAgentSession(session.agentSessionId), value => value?.creation?.initialPrompt === 'confirmed', 'original ACP identity and deferred input from the restarted Core')
    expect(saved).toMatchObject({ agentSessionId: session.agentSessionId, run: session.run, structuredPromptInput: true,
      nativeHandle: { kind: 'provider', providerId: 'antigravity', sessionId: 'fixture-original-acp-session' } })
    const initialInput = await until(calls, value => value.length >= 3, 'the original launch draft on the restarted Core')
    expect(initialInput.map(call => call.method)).toEqual(['initialize', 'session/new', 'session/prompt'])
    expect(initialInput[2]).toMatchObject({ pid: nativePid, params: { sessionId: 'fixture-original-acp-session',
      prompt: [{ type: 'text', text: expect.any(String) }] } })
    expect(parseAgentMuxMessagePrefix((initialInput[2]!.params as { prompt: { text: string }[] }).prompt[0]!.text))
      .toMatchObject({ body: 'Original creation draft', declaredHumanMessageId: expect.any(String) })
    expect(saved?.creation?.initialInputKey).toEqual(initialKey)
    expect((await core.inspectAgentPromptSubmission(initialKey!))?.admission).toMatchObject({
      inputKey: initialKey, intent: { message: { userContent: 'Original creation draft' }, prompt: (initialInput[2]!.params as { prompt: { text: string }[] }).prompt[0]!.text }, native: { outcome: 'admitted', requestId: initialInput[2]!.id }
    })
    const inspected = await exec(process.execPath, [entry('../bin/amux'), '--endpoint', `unix:${scope.socketPath}`, 'agent', 'inspect',
      '--provider-native', 'fixture-original-acp-session', '--provider', 'antigravity'], { env: scope.env })
    expect(JSON.parse(inspected.stdout).result.session).toMatchObject({ agentSessionId: session.agentSessionId, run: session.run })
    await expect(core.writeAgent({ agentSessionId: session.agentSessionId, expectedRun: session.run, data: 'ordinary terminal input', source: 'user' }))
      .rejects.toMatchObject({ code: 'AGENT_ACP_TERMINAL_INPUT_UNAVAILABLE', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } })
    expect(await calls()).toEqual(initialInput)
    expect(() => process.kill(nativePid, 0)).not.toThrow()

    const inspectConfiguration = async (operationId?: string) => JSON.parse((await exec(process.execPath,
      [...cli, 'agent', 'configuration', 'inspect', '--host', 'local', '--session', session.agentSessionId,
        ...(operationId ? ['--operation-id', operationId] : ['--run', session.run.runId])], { env: scope.env })).stdout).result
    const declaration = await inspectConfiguration()
    expect(declaration).toMatchObject({ kind: 'configuration', target: { agentSessionId: session.agentSessionId, expectedRun: session.run },
      snapshot: { options: [
        { id: 'native-mode', currentValue: 'native-ask' },
        { id: 'native-model', currentValue: 'native-small', choices: [
          { value: 'native-small', group: { id: 'available', name: 'Available models' } },
          { value: 'native-large', group: { id: 'available', name: 'Available models' } }
        ] },
        { id: 'native-verbose', type: 'boolean', currentValue: false }
      ] } })
    const configurationInput = { target: declaration.target, operationId: 'original-native-model-selection',
      expectedRevision: declaration.snapshot.revision, configId: 'native-model', value: 'native-large' }
    const chooseConfiguration = async (input: Record<string, unknown>) => {
      const file = join(scope.root, 'configuration-set.json')
      await writeFile(file, JSON.stringify(input))
      const output = await exec(process.execPath, [...cli, 'agent', 'configuration', 'set', '--input', file], { env: scope.env })
        .catch(error => {
          const report = JSON.parse(error.stdout || error.stderr || '{}')
          if (report.ok !== true) throw error
          return { stdout: JSON.stringify(report) }
        })
      return JSON.parse(output.stdout).result
    }
    const configCalls = async () => (await allCalls()).filter(call => call.method === 'session/set_config_option')
    const changing = chooseConfiguration(configurationInput)
    void changing.catch(() => {})
    await until(configCalls, value => value.length === 1, 'one original native model setter')
    expect((await inspectConfiguration()).snapshot).toEqual(declaration.snapshot)
    expect(await Promise.race([changing.then(() => 'returned'), wait(175, 'pending')])).toBe('pending')
    await writeFile(configRelease, 'return the complete original configuration')
    const changed = await changing
    expect(changed).toMatchObject({ outcome: 'applied', diskDurability: 'confirmed',
      acknowledgement: { options: [
        { id: 'native-mode', currentValue: 'native-plan' }, { id: 'native-model', currentValue: 'native-large' },
        { id: 'native-verbose', currentValue: false }
      ] } })
    expect(await configCalls()).toEqual([{ pid: nativePid, id: changed.nativeOperationId, method: 'session/set_config_option',
      params: { sessionId: 'fixture-original-acp-session', configId: 'native-model', value: 'native-large' } }])
    expect(await chooseConfiguration(configurationInput)).toEqual(changed)
    expect((await chooseConfiguration({ ...configurationInput, operationId: 'stale-revision-native-change', value: 'native-small' })).outcome).toBe('not-applied')
    expect(await configCalls()).toHaveLength(1)
    const booleanConfiguration = await chooseConfiguration({ ...configurationInput, operationId: 'original-boolean-native-selection',
      configId: 'native-verbose', value: true, expectedRevision: changed.acknowledgement.revision })
    expect(booleanConfiguration).toMatchObject({ outcome: 'applied', acknowledgement: { options: [
      { id: 'native-mode', currentValue: 'native-plan' }, { id: 'native-model', currentValue: 'native-large' },
      { id: 'native-verbose', type: 'boolean', currentValue: true }
    ] } })
    expect((await configCalls())[1]).toMatchObject({ id: booleanConfiguration.nativeOperationId,
      params: { sessionId: 'fixture-original-acp-session', configId: 'native-verbose', value: true, type: 'boolean' } })

    const promptFile = join(scope.root, 'prompt.json')
    await writeFile(promptFile, JSON.stringify({ prompt: 'Original structured request', expectedRun: session.run, execution: 'immediate', admissionIntent: { kind: 'session-conversation' } }))
    const submit = () => exec(process.execPath, [...cli, 'agent', 'input', 'submit', '--session', session.agentSessionId,
      '--operation-id', 'original-structured-prompt', '--input', promptFile], { env: scope.env })
    const promptResult = JSON.parse((await submit()).stdout).result
    const promptCalls = await until(calls, value => value.length >= 4, 'the original native session/prompt', 4_000)
      .catch(async error => { throw new Error(JSON.stringify((await core.inspectAgentInput({ key: promptResult.key }))?.control ?? promptResult.input ?? null), { cause: error }) })
    const originalPromptReceipt = await until(() => core.inspectAgentPromptSubmission(promptResult.key),
      record => record?.admission?.native?.outcome === 'admitted', 'the original durable ACP input acknowledgement')
    const promptRequest = promptCalls[3]!
    expect(promptRequest).toMatchObject({ pid: nativePid, method: 'session/prompt',
      params: { sessionId: 'fixture-original-acp-session', prompt: [{ type: 'text', text: expect.any(String) }] } })
    expect(parseAgentMuxMessageFrame((promptRequest.params as { prompt: { text: string }[] }).prompt[0]!.text))
      .toMatchObject({ body: 'Original structured request', declaredHumanMessageId: expect.any(String) })
    expect(originalPromptReceipt?.admission?.native).toMatchObject({ outcome: 'admitted', requestId: promptRequest.id })
    expect(originalPromptReceipt?.admission?.native).not.toHaveProperty('turnId')
    expect(JSON.parse((await submit()).stdout).result.record.admission.native).toEqual(originalPromptReceipt?.admission?.native)
    expect(await calls()).toEqual(promptCalls)
    const updated = await until(() => core.readAgentSession(session.agentSessionId), value =>
      value?.nativeConfiguration?.options.some(option => option.currentValue === 'native-active'),
      'the original pushed configuration with a current model outside its choices', 4_000)
    expect(updated?.run).toEqual(session.run)
    expect(updated?.nativeConfiguration?.options).toMatchObject([
      { id: 'native-mode', currentValue: 'native-ask' },
      { id: 'native-model', currentValue: 'native-active', choices: [
        { value: 'native-large', group: { id: 'available', name: 'Available models' } }
      ] },
      { id: 'native-verbose', currentValue: false }
    ])
    const updatedRead = await inspectConfiguration()
    expect(updatedRead.snapshot).toEqual(updated?.nativeConfiguration)
    const currentChoice = { ...configurationInput, expectedRevision: updatedRead.snapshot.revision }
    const rejected = await chooseConfiguration({ ...currentChoice, operationId: 'unlisted-native-model', value: 'native-active' })
    expect(rejected).toMatchObject({ outcome: 'not-applied', acknowledgement: null })
    expect(await configCalls()).toHaveLength(2)
    const selectedModel = await chooseConfiguration({ ...currentChoice, operationId: 'offered-native-model' })
    expect(selectedModel).toMatchObject({ outcome: 'applied', acknowledgement: { options: [
      { id: 'native-mode', currentValue: 'native-plan' },
      { id: 'native-model', currentValue: 'native-large', choices: [] },
      { id: 'native-verbose', currentValue: false }
    ] } })
    expect((await configCalls()).slice(2)).toEqual([{ pid: nativePid, id: selectedModel.nativeOperationId, method: 'session/set_config_option',
      params: { sessionId: 'fixture-original-acp-session', configId: 'native-model', value: 'native-large' } }])
    const readPermission = async () => (await core.readAgentSession(session.agentSessionId))?.pendingInteraction?.request
    const permission = await until(readPermission, request => request?.kind === 'permission', 'first exact ACP permission')
    const usage = (await core.readAgentSession(session.agentSessionId))?.contextWindowUsage
    expect(usage).toEqual({ usedTokens: 34250, capacityTokens: 137000, observedAt: expect.any(Number) })
    const readUsageThroughCli = async () => JSON.parse((await exec(process.execPath,
      [...cli, 'agent', 'inspect', '--session', session.agentSessionId], { env: scope.env })).stdout).result.session
    const sessionWithUsage = await readUsageThroughCli()
    expect(sessionWithUsage.contextWindowUsage).toEqual(usage)
    expect(sessionWithUsage.turnUsage).toBeUndefined()
    expect(permission).toMatchObject({ kind: 'permission', nativeToolCallId: 'original-tool-call', options: [
      { id: 'native-allow-exact', kind: 'allow-once' }, { id: 'native-deny-exact', kind: 'reject-once' }
    ] })
    const timeline = await until(() => core.sessionTimeline(session.agentSessionId),
      result => result.items.some(item => item.kind === 'tool_call' && item.status === 'complete'), 'actual ACP activity updates')
    expect(timeline.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'assistant_message', content: 'ACP fixture assistant content' }),
      expect.objectContaining({ kind: 'tool_call', title: 'Original tool activity', status: 'complete' })
    ]))
    expect(timeline.items).not.toEqual(expect.arrayContaining([expect.objectContaining({ content: 'Foreign message' })]))

    await core.dispose()
    await scope.restart()
    core = await scope.client()
    expect((await inspectConfiguration()).snapshot).toEqual(selectedModel.acknowledgement)
    expect((await inspectConfiguration(configurationInput.operationId)).operation).toMatchObject({
      outcome: 'applied', nativeOperationId: changed.nativeOperationId, acknowledgement: changed.acknowledgement
    })
    const liveConfiguration = await until(() => core.readAgentSession(session.agentSessionId),
      value => value?.nativeConfiguration?.revision === selectedModel.acknowledgement.revision, 'the same native configuration in the Core consumer projection')
    expect(liveConfiguration?.nativeConfiguration).toEqual(selectedModel.acknowledgement)
    expect(await configCalls()).toHaveLength(3)
    const originalPermission = await until(readPermission, request => request?.id === permission?.id && !request?.responseUnavailableReason,
      'same unanswered ACP permission after Core restart')
    expect(originalPermission).toEqual(permission)
    const rejoinedUsage = await until(readUsageThroughCli, current => current?.contextWindowUsage !== undefined,
      'the original native context-window observation on the same actor after Core restart', 4_000)
    expect(rejoinedUsage.contextWindowUsage).toEqual(usage)
    expect(rejoinedUsage.turnUsage).toBeUndefined()
    expect(await calls()).toEqual(promptCalls)
    const answerFile = join(scope.root, 'permission-answer.json')
    await writeFile(answerFile, JSON.stringify({ agentSessionId: session.agentSessionId, expectedRun: session.run,
      operationId: 'original-structured-permission-answer', expectedRequest: originalPermission,
      response: { kind: 'permission', requestId: originalPermission?.id, decision: { outcome: 'selected', optionId: 'native-deny-exact' } } }))
    const answered = await exec(process.execPath, [...cli, 'agent', 'interaction', 'respond', '--input', answerFile], { env: scope.env })
    expect(JSON.parse(answered.stdout).result).toMatchObject({ delivery: 'acp-acknowledged', expectedRequest: originalPermission })
    const answeredCalls = await until(calls, value => value.length >= 5, 'exact native response on the original permission')
    expect(answeredCalls[4]).toEqual({ pid: nativePid, id: 41, method: 'client-response', result: { outcome: { outcome: 'selected', optionId: 'native-deny-exact' } } })
    const nextPermission = await until(readPermission, request => !!request && request.id !== originalPermission?.id, 'new ACP permission occurrence')
    expect(nextPermission?.evidence).toMatchObject({ acpBindingId: originalPermission?.evidence.acpBindingId })

    const cancel = (promptOperationId: string) => exec(process.execPath, [...cli, 'agent', 'interrupt', '--session', session.agentSessionId, '--run', session.run.runId,
      '--prompt-operation-id', promptOperationId], { env: scope.env })
    await expect(cancel('foreign-prompt-operation')).rejects.toMatchObject({ stderr: expect.stringContaining('AGENT_ACP_CANCEL_UNCONFIRMED') })
    expect(await calls()).toEqual(answeredCalls)
    const cancelling = cancel('original-structured-prompt')
    void cancelling.catch(() => {})
    const cancelCalls = await until(calls, value => value.length >= 7, 'the original native cancel and permission cancellation')
    expect(cancelCalls[5]).toEqual({ pid: nativePid, method: 'session/cancel', params: { sessionId: 'fixture-original-acp-session' } })
    expect(cancelCalls[6]).toEqual({ pid: nativePid, id: '41', method: 'client-response', result: { outcome: { outcome: 'cancelled' } } })
    expect(await Promise.race([cancelling.then(() => 'returned'), wait(175, 'pending')])).toBe('pending')
    expect((await core.listRuns()).find(run => run.runId === session.run.runId)).toMatchObject({ pid: original.pid, state: 'running' })
    await writeFile(cancelRelease, 'complete the original cancelled prompt')
    const cancelled = JSON.parse((await cancelling).stdout).result
    expect(cancelled).toEqual({ agentSessionId: session.agentSessionId, runId: session.run.runId, promptOperationId: 'original-structured-prompt' })
    expect(JSON.parse((await cancel('original-structured-prompt')).stdout).result).toEqual(cancelled)
    expect(await calls()).toEqual(cancelCalls)
    const finalActivity = await until(() => core.sessionTimeline(session.agentSessionId),
      result => result.items.some(item => item.kind === 'assistant_message' && item.status === 'complete'), 'final Activity from the original cancelled turn')
    expect(finalActivity.items.filter(item => item.kind === 'assistant_message')).toEqual([
      expect.objectContaining({ content: 'ACP fixture assistant content', status: 'complete' })
    ])
    expect(await readPermission()).toBeUndefined()
    expect(() => process.kill(nativePid, 0)).not.toThrow()

    const restartRequest = { agentSessionId: session.agentSessionId, expectedRun: session.run, operationId: 'restore-original-acp-session' }
    const restarting = exec(process.execPath, [...cli, 'agent', 'restart', '--session', restartRequest.agentSessionId,
      '--run', restartRequest.expectedRun.runId, '--operation-id', restartRequest.operationId], { env: scope.env })
    void restarting.catch(() => {})
    const resumedCalls = await until(calls, value => value.length >= 9, 'replacement child already requesting the original ACP session')
    expect(resumedCalls.map(call => call.method)).toEqual(['initialize', 'session/new', 'session/prompt', 'session/prompt', 'client-response', 'session/cancel', 'client-response', 'initialize', 'session/resume'])
    expect(resumedCalls[7]!.pid).not.toBe(nativePid)
    expect(resumedCalls[8]).toMatchObject({ pid: resumedCalls[7]!.pid,
      params: { sessionId: 'fixture-original-acp-session', cwd: scope.root, mcpServers: [] } })
    const beforeAck = await core.inspectAgentRestart(restartRequest)
    expect(beforeAck.phase).not.toBe('restarted')
    expect((await core.readAgentSession(session.agentSessionId))?.run).toEqual(session.run)
    await writeFile(resumeRelease, 'complete the original resume request')
    const resumed = JSON.parse((await restarting).stdout).result.session
    started = resumed
    expect(resumed.agentSessionId).toBe(session.agentSessionId)
    expect(resumed.run.runId).not.toBe(session.run.runId)
    expect(resumed.nativeHandle).toEqual(saved?.nativeHandle)
    const inspectedPromptFile = join(scope.root, 'inspect-cancelled-prompt.json')
    await writeFile(inspectedPromptFile, JSON.stringify({ key: promptResult.key }))
    const inspectedPrompt = await exec(process.execPath, [...cli, 'agent', 'input', 'inspect', '--input', inspectedPromptFile], { env: scope.env })
    expect(JSON.parse(inspectedPrompt.stdout).result.record.nativeResult).toMatchObject({
      state: 'interrupted', run: session.run, nativeSessionId: 'fixture-original-acp-session',
      nativeTurnId: promptRequest.id, correlation: { kind: 'native-request-end' }
    })
    expect((await readUsageThroughCli()).contextWindowUsage).toBeUndefined()
    expect(await calls()).toEqual(resumedCalls)

    process.kill(resumedCalls[7]!.pid, 'SIGTERM')
    await until(async () => (await core.listRuns()).find(run => run.runId === resumed.run.runId),
      run => run !== undefined && run.state !== 'running', 'confirmed terminal state on the exact ACP Run')
    const resumeInput = { agentSessionId: session.agentSessionId, operationId: 'resume-with-original-draft', prompt: 'Original resumed draft',
      ...(inputEpoch ? { inputEpoch } : {}) }
    const withDraft = await core.resumeAgent(resumeInput)
    started = withDraft
    expect(withDraft.nativeHandle).toEqual(saved?.nativeHandle)
    const withDraftCalls = await until(calls, value => value.length >= 12, 'typed SDK resume with the original deferred draft')
    expect(withDraftCalls.slice(9).map(call => call.method)).toEqual(['initialize', 'session/resume', 'session/prompt'])
    expect(withDraftCalls[11]).toMatchObject({ pid: withDraftCalls[10]!.pid, params: { sessionId: 'fixture-original-acp-session',
      prompt: [{ type: 'text', text: expect.stringMatching(/Original resumed draft$/u) }] } })
    expect((await core.resumeAgent(resumeInput)).run).toEqual(withDraft.run)
    expect(await calls()).toEqual(withDraftCalls)

    await writeFile(resumeRelease, 'mismatch')
    const wrongReply = { agentSessionId: session.agentSessionId, expectedRun: withDraft.run, operationId: 'original-acp-with-foreign-ack' }
    await expect(core.restartAgent(wrongReply)).rejects.toMatchObject({ code: 'AGENT_RESUME_UNCONFIRMED' })
    expect((await core.inspectAgentRestart(wrongReply)).phase).not.toBe('restarted')
    const retained = await core.readAgentSession(session.agentSessionId)
    expect(retained?.nativeHandle).toEqual(saved?.nativeHandle)
    expect(retained?.run).toEqual(withDraft.run)
    expect((await calls()).slice(12).map(call => call.method)).toEqual(['initialize', 'session/resume'])
    await core.stopAgent(started.agentSessionId, started.run, { operationId: 'stop-original-structured-acp' })
    started = undefined
  } finally {
    try {
      if (started) await core.stopAgent(started.agentSessionId, started.run, { operationId: 'stop-original-structured-acp' }).catch(() => {})
    } finally { await scope.cleanup() }
  }
}, 65_000)


it('joins the identified first message from a Launcher creation to Antigravity history over the public conversation reader', async () => {
  const scope = await headlessFixture({ ownerEntry: entry('./fixtures/acp-spatial-host.mjs'),
    ownerNodeArgs: ['--experimental-transform-types', '--import', entry('./fixtures/acp-spatial-host-loader.mjs')] })
  const core = await scope.client()
  let original: { agentSessionId: string; run: AgentMuxRunRef } | undefined
  try {
    const trace = join(scope.root, 'native-requests.ndjson')
    const release = join(scope.root, 'startup-ready')
    await writeFile(release, '')
    const executorId = 'startup-acp'
    const nativeSessionId = '829bc99d-fcb4-4ce3-8c7c-679b38b9c207'
    await core.configureHostExecutor({ executorId, config: {
      providerId: 'antigravity', label: 'ACP startup fixture', command: entry('./fixtures/acp-run-cli.mjs'), args: [],
      env: { ACP_RUN_TRACE: trace, ACP_RUN_RELEASE: release, ACP_RUN_NATIVE_HISTORY_ID: nativeSessionId }, injectAgentMuxGuide: false
    } })
    const state = await new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'spatial-state.json')).read()
    const { spaceId, zoneId } = state!.graph.bindings[0]!
    const options = join(scope.root, 'launch-options.json')
    await writeFile(options, JSON.stringify({ interaction: 'acp' }))
    const cli = [entry('../bin/amux'), '--endpoint', `unix:${scope.socketPath}`]
    const body = 'Read the original [Image 1: "./preview.png"]'
    const opened = await exec(process.execPath, [...cli, 'agent', 'open', '--space', spaceId, '--zone', zoneId, '--new-tab',
      '--executor', executorId, '--launch-options', options, '--operation-id', 'original-startup', '--prompt', body], { env: scope.env })
      .catch(error => {
        if (!error.stdout) throw error
        return { stdout: String(error.stdout) }
      })
    const opening = JSON.parse(opened.stdout)
    expect(opening.ok).toBe(true)
    const { agent } = opening.result
    const agentSessionId = agent.agentSessionId as string
    const run = { runId: agent.runId as string }
    original = { agentSessionId, run }
    await until(() => core.readAgentSession(agentSessionId), session => session?.nativeHandle?.sessionId === nativeSessionId,
      'the original Antigravity history source')
    const promptCalls = async () => (await readFile(trace, 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line) as RecordedRequest).filter(request => request.method === 'session/prompt')
    const sent = await until(promptCalls, calls => calls.length > 0, 'the unchanged ACP startup dispatch', 8_000)
    const wire = (sent[0]!.params as { prompt: Array<{ text: string }> }).prompt[0]!.text
    const readHistory = () => core.sessionHistoryPage(agentSessionId, { limit: 5 }).catch(error => {
      if (!String(error).includes('ENOENT')) throw error
      return undefined
    })
    const native = await until(readHistory, page => !!page?.items.some(item => item.kind === 'assistant-message'), 'the original startup input in Antigravity history')
    expect(await promptCalls()).toHaveLength(1)
    expect(parseAgentMuxMessagePrefix(wire)).toMatchObject({ body, declaredHumanMessageId: expect.any(String) })
    const page = await settledConversationOpening(input => core.readAgentConversation(input), { hostId: 'local', agentSessionId, limit: 30 })
    try {
      const read = consumeConversationWindowPage(page)
      if (read.kind !== 'complete') throw new Error('Expected the original bounded conversation')
      const { inputs } = projectConversationWindow(read.snapshot)
      expect(inputs).toHaveLength(1)
      expect(inputs[0]).toMatchObject({ content: body })
      expect(inputs[0]?.records.map(record => record.original.kind).sort()).toEqual(['captured', 'native'])
      expect(native?.items.find(item => item.kind === 'user-message')?.conversation?.adoptedInput?.key).toEqual(inputs[0]?.inputRef)
    } finally {
      if (page.window.view) await core.releaseConversationView({ hostId: 'local', agentSessionId, view: page.window.view })
    }
  } finally {
    try {
      if (original) await core.stopAgent(original.agentSessionId, original.run, { operationId: 'stop-original-startup' }).catch(() => {})
    } finally {
      await scope.cleanup()
    }
  }
}, 45_000)

it.each(['native', 'file-references', 'unavailable'] as const)('sends the original ACP image input as %s when its resources allow it', async delivery => {
  const scope = await headlessFixture({ ownerEntry: entry('./fixtures/acp-spatial-host.mjs'),
    ownerNodeArgs: ['--experimental-transform-types', '--import', entry('./fixtures/acp-spatial-host-loader.mjs')] })
  const core = await scope.client()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
  let original: { agentSessionId: string; run: AgentMuxRunRef } | undefined
  try {
    const trace = join(scope.root, 'acp-image.ndjson'), release = join(scope.root, 'release-original-session')
    await writeFile(release, 'ready')
    const executorId = 'native-acp-image-test'
    const nativeSessionId = '829bc99d-fcb4-4ce3-8c7c-679b38b9c207'
    await core.configureHostExecutor({ executorId, config: {
      providerId: 'antigravity', label: 'Original ACP image fixture', command: entry('./fixtures/acp-run-cli.mjs'),
      args: [], env: { ACP_RUN_TRACE: trace, ACP_RUN_RELEASE: release, ACP_RUN_IMAGES: delivery === 'native' ? 'enabled' : 'absent', ACP_RUN_NATIVE_HISTORY_ID: nativeSessionId },
      injectAgentMuxGuide: false
    } })
    const spatial = new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'spatial-state.json'))
    const { spaceId, zoneId } = (await spatial.read())!.graph.bindings[0]!
    const options = join(scope.root, 'launch-options.json')
    await writeFile(options, JSON.stringify({ interaction: 'acp' }))
    const cli = [entry('../bin/amux'), '--endpoint', `unix:${scope.socketPath}`]
    const opened = await exec(process.execPath, [...cli, 'agent', 'open', '--space', spaceId, '--zone', zoneId, '--new-tab',
      '--executor', executorId, '--launch-options', options, '--operation-id', 'original-image-conversation'], { env: scope.env })
    const { agent } = JSON.parse(opened.stdout).result
    original = { agentSessionId: agent.agentSessionId, run: { runId: agent.runId } }
    const { agentSessionId, run } = original
    await until(() => core.readAgentSession(agentSessionId), state => state?.nativeHandle?.sessionId === nativeSessionId, 'the exact native image-session endpoint')
    const calls = async (): Promise<RecordedRequest[]> => (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const nativePid = (await calls())[0]!.pid
    const dataBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
    const bytes = Buffer.from(dataBase64, 'base64')
    const upload = { hostId: 'local', agentSessionId, expectedRun: run, operationId: 'exact-original-acp-upload',
      name: 'image.png', mimeType: 'image/png', byteLength: bytes.length, revision: fileUploadRevision(bytes) }
    const uploaded = delivery === 'unavailable' ? undefined : await rpc.call('file.upload', { ...upload, dataBase64 })
    if (uploaded && uploaded.status !== 'uploaded') throw Error('Expected the original upload reference')
    const prompt = 'Read the original @image.png'
    const reference = { upload, start: prompt.indexOf('@'), end: prompt.length, bodyRevision: fileUploadRevision(new TextEncoder().encode(prompt)) }
    const promptFile = join(scope.root, 'prompt.json')
    const submit = async (operationId: string, inputImages: typeof reference[], promptText = prompt) => {
      await writeFile(promptFile, JSON.stringify({ expectedRun: run, prompt: promptText, inputImages,
        admissionIntent: { kind: 'session-conversation' }, execution: 'immediate' }))
      return JSON.parse((await exec(process.execPath, [...cli, 'agent', 'input', 'submit', '--session', agentSessionId,
        '--operation-id', operationId, '--input', promptFile], { env: scope.env })).stdout).result
    }
    const receipt = await submit('original-prompt-with-image', [reference])
    const inspect = () => rpc.call('agent.input.inspect', { key: receipt.key })
    if (uploaded) {
      const sentText = delivery === 'native' ? 'Read the original [Image 1]' : `Read the original [Image 1: ${JSON.stringify(uploaded.path)}]`
      const sent = await until(calls, value => value.some(request => request.method === 'session/prompt'),
        'the original prompt and image content on the native subprocess', 6_000)
        .catch(async error => { throw new Error(JSON.stringify(await inspect()), { cause: error }) })
      const nativePrompt = sent.find(request => request.method === 'session/prompt')!
      expect(nativePrompt).toMatchObject({ pid: nativePid, params: { sessionId: nativeSessionId,
        prompt: [{ type: 'text', text: expect.any(String) }, ...(delivery === 'native' ? [{ type: 'image', mimeType: 'image/png', data: dataBase64 }] : [])] } })
      const admitted = await until(() => core.inspectAgentPromptSubmission(receipt.key), value => value?.admission?.native?.outcome === 'admitted',
        'the original native image input acknowledgement')
      const wire = admitted?.admission?.intent?.prompt
      expect(wire).toBe((nativePrompt.params?.prompt as Array<{ text?: string }>)[0]?.text)
      expect(parseAgentMuxMessageFrame(wire ?? '')).toMatchObject({ body: sentText, declaredHumanMessageId: expect.any(String) })
      expect(admitted?.admission).toMatchObject({ native: { requestId: nativePrompt.id }, intent: { message: { inputImages: [{ upload }] } } })
      expect(admitted?.admission?.intent?.imageDelivery).toBe(delivery === 'file-references' ? delivery : undefined)
      expect(JSON.stringify(admitted)).not.toContain(dataBase64)
      const items = await until(() => core.sessionHistoryPage(agentSessionId, { limit: 5 }), value =>
        value.items.some(item => item.kind === 'assistant-message'), 'the original on-disk history through the public Core reader')
      expect(items).toMatchObject({ source: { providerId: 'antigravity', nativeSessionId }, items: [
        { kind: 'user-message', contentParts: [{ kind: 'text', text: wire }] },
        { kind: 'assistant-message', contentParts: [{ kind: 'text', text: 'Original native history reply' }] }
      ] })
      await expect(core.sessionHistoryPage(agentSessionId, { limit: 5, refreshNativeSource: true, requireCurrentSource: true }))
        .resolves.toMatchObject({ source: items.source, items: items.items })

    } else {
      const waiting = await until(inspect, value => JSON.stringify(value).includes('AGENT_PROMPT_IMAGE_UNAVAILABLE'),
        'confirmed negotiation refusal for this exact original image input')
      expect(waiting.input).toMatchObject({ key: receipt.key, status: 'waiting', persistence: 'confirmed',
        control: { waiting: { failure: { code: 'AGENT_PROMPT_IMAGE_UNAVAILABLE', detail: '1',
          controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } } } } })
      expect(await rpc.call('agent.input.resource', { key: receipt.key, index: 0, revision: upload.revision, maxBytes: bytes.length }))
        .toMatchObject({ status: 'unavailable' })
      expect(await core.inspectAgentPromptSubmission(receipt.key)).toBeNull()
      expect((await calls()).map(request => request.method)).toEqual(['initialize', 'session/new'])
      await submit('ordinary-text-same-native-session', [], 'Read the original text')
      const text = await until(calls, value => value.some(request => request.method === 'session/prompt'),
        'ordinary text still reaches the same native subprocess')
      expect(text.at(-1)).toMatchObject({ pid: nativePid, params: { sessionId: nativeSessionId, prompt: [{ type: 'text', text: expect.any(String) }] } })
      const wire = (text.at(-1)!.params?.prompt as Array<{ text: string }>)[0]!.text
      expect(parseAgentMuxMessageFrame(wire)).toMatchObject({ body: 'Read the original text', declaredHumanMessageId: expect.any(String) })
    }
  } finally {
    try {
      if (original) await core.stopAgent(original.agentSessionId, original.run, { operationId: 'stop-original-acp-image-session' }).catch(() => {})
    } finally {
      await rpc.dispose()
      await scope.cleanup()
    }
  }
}, 50_000)
