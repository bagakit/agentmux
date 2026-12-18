import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { crc32 } from 'node:zlib'
import { build } from 'esbuild'
import WebSocket from 'ws'
import { activateRuntime } from '../node_modules/@ctxmux/sdk/dist/index.js'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { matchesProviderNativeSessionTarget } from '../src/agent-native-locator.js'
import { spawn } from 'node:child_process'
import type { AgentPromptInputKey } from '../src/agent-prompt-condition.js'
import { createNativeInputCorrelation } from '../src/native-input-correlation.js'
import { consumeConversationWindowPage, projectConversationWindow, type ConversationWindowAssembly } from '../src/conversation.js'
import { fileUploadRevision } from '../src/public-rpc-files.js'
import { AgentMuxClient } from '../src/client.js'
import { AgentTerminalScreen } from '../src/agent-terminal-screen.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { AgentProviderRegistry } from '../src/agent-provider.js'
import { AgentMuxError } from '../src/errors.js'
import { parseAgentMuxMessagePrefix, renderAgentMuxMessageEnvelope } from '../src/agent-message-render.js'
import { quotedEnvelope } from './helpers/channel-quote-fixture.js'
import { offlineEndpoint } from './helpers/codex-offline-endpoint.js'
import { privateCodexConfigArgs } from './helpers/private-codex-config.js'
import { prepareCodexToolExecutionLaunch } from '../src/providers/codex-tool-execution-launch.js'
import { readCodexLaunchProtocol } from '../src/providers/codex-managed-capabilities.js'
import { prepareCodexManagedLaunch } from '../src/providers/codex-native-input.js'
import * as runner from '../src/process-runner.js'

// Source tests launch the actual endpoint worker, not a compiled stale copy.
vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>()
  return { ...actual, fork: ((path: string | URL, args: readonly string[], options: import('node:child_process').ForkOptions) =>
    actual.fork(String(path).endsWith('/control-endpoint-listener-worker.js')
      ? fileURLToPath(new URL('../src/control-endpoint-listener-worker.ts', import.meta.url)) : path, args, options)) as typeof actual.fork }
})
function fact(kind: string, value: unknown) {
  if (process.env.AGENTMUX_CURRENT_CODEX_FACTS) appendFileSync(process.env.AGENTMUX_CURRENT_CODEX_FACTS, JSON.stringify({ kind, value }) + '\n')
}
const cleanups: Array<() => Promise<void>> = []
async function cleanupOwned() {
  const errors: unknown[] = []
  for (const close of cleanups.splice(0).reverse()) try { await close() } catch (error) { errors.push(error) }
  if (errors.length) throw new AggregateError(errors, 'Private carrier cleanup failed')
}
afterEach(async () => { try { await cleanupOwned() } finally { vi.restoreAllMocks(); vi.unstubAllEnvs() } })

function fullQuote(repetitions = 2500): string {
  const channelQuote = structuredClone(quotedEnvelope.channelQuote!)
  channelQuote.records[0]!.content = '完整原文 <&> "换行"\n'.repeat(repetitions)
  const wire = renderAgentMuxMessageEnvelope({ ...quotedEnvelope, channelQuote, body: 'PRIVATE_QUEUE_CURRENT_REQUEST 原请求' })
  expect(parseAgentMuxMessagePrefix(wire)?.declaredChannelQuote?.quote).toEqual(channelQuote)
  expect(Buffer.byteLength(wire)).toBeGreaterThan(65_536)
  return wire
}

async function fixture(mode: 'ordinary' | 'queue' | 'managed-create', release = mode === 'managed-create' ? '0.171.0' : '0.165.0',
  terminal?: { cols: number; rows: number }, withUploads = false) {
  const native = true, queue = mode === 'queue', managedCreate = mode === 'managed-create'
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-current-codex-')))
  cleanups.push(() => rm(root, { recursive: true }))
  for (const name of ['runtime', 'state', 'native-home', 'bin']) await mkdir(join(root, name), { mode: 0o700 })
  for (const key of Object.keys(process.env)) if (/^(AGENTMUX_|CTXMUX_)/u.test(key) && !/^AGENTMUX_(TEST_CODEX_BINARY|CURRENT_CODEX_)/u.test(key)) vi.stubEnv(key, undefined)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', join(root, 'runtime')); vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'state'))
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.ndjson'))
  const inputs: string[] = [], endpoint = native ? await offlineEndpoint(join(root, 'native-home'), inputs, root) : undefined
  if (endpoint) cleanups.push(async () => { for (const socket of endpoint.sockets) socket.destroy(); await new Promise<void>(resolve => endpoint.endpoint.close(() => resolve())) })
  if (managedCreate) {
    // Keep the managed argv intact. Apply the same private fixture settings as the ordinary
    // TUI in its disposable home, before the first table in the local endpoint configuration.
    const config = join(root, 'native-home', 'config.toml')
    const settings = privateCodexConfigArgs.filter(value => value !== '--config').join('\n')
    await writeFile(config, settings + '\n' + await readFile(config, 'utf8') + '\n[tui]\nresume_cwd = "current"\n')
  }
  const provider = new AgentProviderRegistry().get(native ? 'codex' : 'pi')
  const entry = join(root, 'managed-entry.mjs')
  const nativeCommand = process.env[`AGENTMUX_TEST_CODEX_BINARY_${release.replaceAll('.', '_')}`] ?? process.env.AGENTMUX_TEST_CODEX_BINARY ?? 'codex'
  if (native) {
    const observed = (await runner.runProcess(nativeCommand, ['--version'], { timeoutMs: 5000 })).stdout.trim()
    if (release === 'installed') fact('installed', observed)
    else expect(observed).toBe('codex-cli ' + release)
    const helper = join(root, 'native-process-proof')
    expect(await runner.runProcess('cc', ['-Wall', '-Wextra', '-Werror', fileURLToPath(new URL('../native/native-socket-peer.c', import.meta.url)), '-lproc', '-o', helper], { timeoutMs: 10_000 }))
      .toMatchObject({ exitCode: 0, stderr: '' })
    const run = runner.runProcess
    vi.spyOn(runner, 'runProcess').mockImplementation((command, args, options) =>
      run(command.endsWith('/native-socket-peer-darwin') ? helper : command, args, options))
    await build({ entryPoints: [fileURLToPath(new URL('../src/providers/codex-managed-run.ts', import.meta.url))], outfile: entry,
      bundle: true, platform: 'node', format: 'esm', target: 'node24',
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      plugins: [{ name: 'actual-native-process-helper-path', setup(b) { b.onLoad({ filter: /\.ts$/ }, async ({ path }) => {
        const original = await readFile(path, 'utf8'), contents = path.endsWith('/agent-native-process.ts')
          ? original.replaceAll("fileURLToPath(new URL('../dist/native-socket-peer-darwin', import.meta.url))", JSON.stringify(helper)) : original
        const sha = (text: string) => createHash('sha256').update(text).digest('hex')
        if (process.env.AGENTMUX_CURRENT_CODEX_LOADED) appendFileSync(process.env.AGENTMUX_CURRENT_CODEX_LOADED,
          JSON.stringify({ path, consumer: 'native-worker', originalSHA256: sha(original), sha256: sha(contents), fixturePathMapping: original !== contents }) + '\n')
        return { contents, loader: 'ts' }
      }) } }]
    })
  }
  // Override only how the test opens its native process. Discovery, identity,
  // readiness, durable queue protocol and receipts remain the original Provider.
  const { planManagedHooks: _managedHookPlan, ...unmanagedProvider } = provider
  const launchProvider = managedCreate ? provider : { ...unmanagedProvider,
    catalog: { ...provider.catalog, hookStrategy: { kind: 'native', installation: 'unmanaged' } as const } }
  const providers = [{ ...launchProvider,
    ...(queue ? { buildLaunch: (context: Parameters<typeof provider.buildLaunch>[0]) => ({ command: process.execPath, args: [fileURLToPath(new URL('./fixtures/codex-current-queue-worker.mjs', import.meta.url)), root, 'original', join(root, 'native-home')], env: { ...context.env } }) } : {}),
    prepareManagedLaunch: async (...args: Parameters<NonNullable<typeof provider.prepareManagedLaunch>>) => {
      // This scenario starts from an already ordinary terminal, independently
      // of the installed CLI. Resume is always prepared by the real Provider.
      if (mode === 'ordinary' && args[2].kind === 'create') {
        fact('ordinary-plan', { command: args[0].command, args: args[0].args, kind: args[2].kind })
        return { plan: args[0] }
      }
      const prepared = await provider.prepareManagedLaunch!(...args)
      if (queue) {
        expect(prepared.nativeActor).toBeUndefined(); expect(prepared).toEqual({ plan: args[0] })
        fact('ordinary-plan', { command: prepared.plan.command, args: prepared.plan.args, kind: args[2].kind })
        return prepared
      }
      expect(prepared.nativeActor, JSON.stringify(prepared.managedLaunchRelease)).toBeDefined()
      return { ...prepared, plan: { ...prepared.plan, args: [...prepared.plan.args.slice(0, -2), entry, prepared.plan.args.at(-1)!] } }
    } }]
  const activation = await activateRuntime({ executable: fileURLToPath(new URL('../vendor/ctxmux/darwin-arm64/bin/ctxmuxd', import.meta.url)),
    socketPath: join(root, 'runtime', 'ctxmux.sock'), stateDir: join(root, 'state', 'ctxmux'),
    env: { AGENTMUX_AGENT_SESSION_ID: undefined, AGENTMUX_AGENT_CAPABILITY: undefined }, timeoutMs: 5000,
    childDisposition: { mode: 'detached', stdout: 'ignore', stderr: 'pipe' } })
  cleanups.push(async () => {
    for (const run of await activation.client.list()) { if (run.state.type === 'running') await activation.client.stop(await activation.client.prepareStop(run.id)); await activation.client.remove(run.id) }
    const remainingRuns = (await activation.client.list()).length
    await activation.shutdown(); await activation.dispose()
    fact('cleanup', { remainingRuns })
  })
  const storePath = join(root, 'sessions.json'), store = () => new AgentMuxFileAgentSessionStore(storePath)
  const uploads = withUploads ? new (await import('../../../apps/host/dist/file-upload-owner.js')).FileUploadOwner(join(root, 'uploads')) : undefined
  const openClient = () => new AgentMuxClient({ store: store(), ...(uploads ? { inputResources: uploads } : {}), providers })
  let client = openClient(); await client.connect()
  cleanups.push(() => client.dispose())
  const output = join(root, 'input.jsonl')
  const session = await client.createAgent({ agentSessionId: 'original', createOperationId: 'original-create', providerId: provider.id, executorId: provider.id,
    workspacePath: root, injectAgentMuxGuide: false, commandOverride: native ? nativeCommand : process.execPath,
    ...(!queue ? { prompt: 'PRIVATE_QUEUE_INITIAL_ORIGINAL' } : {}),
    args: queue ? [] : ['--sandbox', 'read-only', '--ask-for-approval', 'never', '--model', 'private-queue',
      ...(terminal ? [...privateCodexConfigArgs, '--config', 'check_for_update_on_startup=false'] : [])],
    ...terminal,
    env: { AGENTMUX_TEST_INPUT_WITNESS: output, ...(native ? { CODEX_HOME: join(root, 'native-home'), HOME: root } : {}) } })
  const initial = await vi.waitFor(async () => {
    await client.refreshAgentSession('original', session.run)
    const status = await client.statusAgent('original')
    if (terminal) {
      expect(status.run).toMatchObject({ state: 'running', pid: expect.any(Number) })
      expect(inputs.some(text => text.includes('PRIVATE_QUEUE_INITIAL_ORIGINAL'))).toBe(true)
      expect((await store().readMetadata('original'))?.nativeActor).toBeUndefined()
    } else if (native) {
      expect(status.session.nativeHandle?.sessionId, JSON.stringify(status.session.terminalFrontend)).toEqual(expect.any(String))
      const stored = await store().readMetadata('original')
      if (managedCreate) {
        expect(stored?.nativeActor?.initializationControl).toBe(true)
        expect(status.session.terminalFrontend, JSON.stringify({ frontend: status.session.terminalFrontend,
          initialInput: stored?.initialInput?.state, inputOutcome: stored?.promptCompletionAdmission?.transport === 'native' ? stored.promptCompletionAdmission.native.outcome : undefined,
          requestCount: inputs.length })).toMatchObject({ state: 'attached', backendState: 'running',
          initialization: { native: { state: 'confirmed', sessionId: status.session.nativeHandle!.sessionId } } })
        expect(stored?.initialInput).toMatchObject({ delivery: 'post-launch', state: 'native-admitted' })
        expect(inputs.filter(text => text.includes('PRIVATE_QUEUE_INITIAL_ORIGINAL'))).toHaveLength(1)
      } else {
        expect(stored?.nativeActor).toBeUndefined()
        expect(status.session.semanticStatus?.state).toBe('done')
      }
    }
    else expect(status.run.pid).toBe(JSON.parse(await readFile(output + '.ready', 'utf8')).pid)
    return status
  }, { timeout: 20_000, interval: 100 }).catch(async error => {
    if (terminal) {
      const replay = await client.readRunReplay(session.run)
      fact('ordinary-startup-failure', { run: replay.run, output: replay.replay.map(chunk => chunk.data).join('').slice(-5000) })
    }
    throw error
  })
  let currentRun = session.run, currentStatus = initial
  const key = (id: string) => ({ kind: 'prompt' as const, agentSessionId: 'original', expectedRun: currentRun, submissionId: id })
  const input = (id: string, prompt: string) => ({ agentSessionId: 'original', expectedRun: currentRun, operationId: id, prompt,
    execution: 'immediate' as const, authorHuman: true, admissionIntent: native ? { kind: 'session-conversation' as const } : { kind: 'manual-actor' as const } })
  let releaseResponse: (() => void) | undefined
  let responseGate: Promise<void> | undefined
  let responseHeld = false
  const originalHandler = endpoint!.endpoint.listeners('request')[0]!
  endpoint!.endpoint.removeAllListeners('request')
  endpoint!.endpoint.on('request', async (request, response) => {
    if (request.method !== 'GET' && responseGate) { responseHeld = true; await responseGate }
    Reflect.apply(originalHandler, endpoint!.endpoint, [request, response])
  })
  cleanups.push(async () => { releaseResponse?.() })
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), coreClients: () => [{ hostId: 'local', client }] }); await server.start(); cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanups.push(() => rpc.dispose())
  return { root, inputs, uploads, requests: endpoint!.requests, session, initial, key, input, store, rpc, server,
    resumeOriginal: async () => {
      await activation.client.stop(await activation.client.prepareStop(currentRun.runId))
      await vi.waitFor(async () => expect((await client.statusAgent('original')).run.state).not.toBe('running'))
      const resumed = await client.resumeAgent({ agentSessionId: 'original', operationId: 'current-resume', prompt: 'PRIVATE_QUEUE_RESUMED_ORIGINAL',
        args: ['--sandbox', 'read-only', '--ask-for-approval', 'never', '--model', 'private-queue'],
        env: { CODEX_HOME: join(root, 'native-home'), HOME: root } })
      currentRun = resumed.run
      currentStatus = await vi.waitFor(async () => {
        await client.refreshAgentSession('original', resumed.run)
        const status = await client.statusAgent('original')
        expect(status.session.nativeHandle?.sessionId).toBe(initial.session.nativeHandle!.sessionId)
        expect(status.session.semanticStatus?.state, JSON.stringify(status.session.terminalFrontend)).toBe('done')
        expect(status.session.terminalFrontend).toMatchObject({ state: 'attached', backendState: 'running' })
        expect(status.session.terminalFrontend?.initialization?.native).toMatchObject({ state: 'confirmed', sessionId: initial.session.nativeHandle!.sessionId })
        return status
      }, { timeout: 20_000, interval: 100 })
      return currentStatus
    },
    get currentStatus() { return currentStatus },
    finishOriginalRun: async () => { await activation.client.stop(await activation.client.prepareStop(session.run.runId)) },
    waitForHeldTurn: async () => { await vi.waitFor(() => expect(responseHeld).toBe(true)) },
    hold: () => {
      responseHeld = false
      responseGate = new Promise<void>(resolve => { releaseResponse = resolve })
      return () => { responseGate = undefined; releaseResponse?.() }
    }, get client() { return client },
    receipt: async (id: string, status: string, explicit = false) => vi.waitFor(async () => {
      const value = await client.inspectAgentInput({ key: key(id) })
      const detail = JSON.stringify({ status: value?.status, control: value?.control })
      expect(value?.status, detail).toBe(status)
      if (explicit) expect(value?.control.waiting?.wake, detail).toBe('explicit-rejoin')
      return value!
    }, { timeout: 15_000, interval: 100 }),
    terminalInputs: async () => (await readFile(output, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error })).trim().split('\n').filter(Boolean).map(line => JSON.parse(line).text as string),
    reopen: async () => { await client.dispose(); client = openClient(); await client.connect();
      const current = await client.statusAgent('original'); expect(current.run).toMatchObject({ runId: currentStatus.run.runId, pid: currentStatus.run.pid, state: 'running' });
      expect(matchesProviderNativeSessionTarget(initial.session.nativeHandle, current.session.nativeHandle)).toBe(true) },
    close: cleanupOwned }
}


async function adopted(h: Awaited<ReturnType<typeof fixture>>, key: AgentPromptInputKey, correlation: string) {
  return await vi.waitFor(async () => {
    const page = await h.client.sessionHistoryPage('original', { limit: 100 })
    const item = page.items.find(item => item.conversation?.nativeInput?.clientCorrelation === correlation)
    expect(item?.conversation?.adoptedInput?.key).toEqual(key)
    expect(item?.turnId).toEqual(expect.any(String))
    return item!
  }, { timeout: 20_000, interval: 100 })
}
function publicInput(h: Awaited<ReturnType<typeof fixture>>, id: string, prompt: string) {
  const { authorHuman: _human, ...input } = h.input(id, prompt)
  return input
}

async function readOriginalConversation(h: Awaited<ReturnType<typeof fixture>>) {
  let cursor: string | undefined, pending: ConversationWindowAssembly | undefined
  for (let pageIndex = 0; pageIndex < 16; pageIndex++) {
    const page = await h.rpc.call('agent.conversation.inspect', { hostId: 'local', agentSessionId: h.session.agentSessionId, limit: 32, ...(cursor ? { cursor } : {}) })
    const frame = consumeConversationWindowPage(page, pending)
    if (frame.kind !== 'complete') { cursor = page.nextCursor ?? undefined; pending = frame.pending; continue }
    const opening = frame.snapshot.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
    if (opening?.continuation) { cursor = opening.continuation; pending = undefined; continue }
    return projectConversationWindow(frame.snapshot)
  }
  throw Error('The exact public reading window did not complete')
}

it.runIf(process.platform === 'darwin')('Codex 0.174 coalesces each real submission with its native message', async () => {
  const h = await fixture('managed-create', '0.174.0')
  try {
    const prompt = 'PRIVATE_QUEUE_EQUAL_MESSAGE 原正文'
    const adoptedRecords: string[] = []
    for (const operationId of ['first-equal-send', 'second-equal-send']) {
      await h.rpc.call('agent.input.submit', publicInput(h, operationId, prompt))
      const receipt = await h.receipt(operationId, 'admitted')
      const claim = receipt.admission?.admission
      expect(claim?.transport).toBe('native')
      if (claim?.transport !== 'native' || !claim.native.plan.clientCorrelation) throw Error('Expected the original native input correlation')
      const native = await adopted(h, receipt.key, claim.native.plan.clientCorrelation)
      adoptedRecords.push(native.conversation?.nativeInput?.userMessageRecordId ?? native.id)
      await vi.waitFor(async () => expect((await h.client.statusAgent('original')).session.semanticStatus?.state).toBe('done'), { timeout: 10_000 })
    }
    const input = { hostId: 'local', agentSessionId: h.session.agentSessionId, limit: 32 }
    let cursor: string | undefined, pending: ConversationWindowAssembly | undefined
    for (let chunk = 0; chunk < 16; chunk++) {
      const page = await h.rpc.call('agent.conversation.inspect', { ...input, ...(cursor ? { cursor } : {}) })
      const assembled = consumeConversationWindowPage(page, pending)
      if (assembled.kind !== 'complete') {
        pending = assembled.pending
        cursor = page.nextCursor ?? undefined
        expect(cursor).toBeTruthy()
        continue
      }
      const opening = assembled.snapshot.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
      if (opening?.continuation) {
        cursor = opening.continuation; pending = undefined
        continue
      }
      const window = projectConversationWindow(assembled.snapshot)
      const inputs = window.inputs.filter(message => message.content === prompt)
      expect(inputs).toHaveLength(2)
      expect(inputs.map(message => message.records.find(record => record.original.kind === 'native')?.reference?.source.recordId)).toEqual(adoptedRecords)
      expect(inputs.map(message => ({
        records: message.records.map(record => record.reference?.source),
        relations: message.event.relations
      }))).toEqual(adoptedRecords.map(recordId => ({
        records: expect.arrayContaining([expect.objectContaining({ kind: 'native', recordId }), expect.objectContaining({ kind: 'captured' })]),
        relations: expect.arrayContaining([expect.objectContaining({ kind: 'same-event' })])
      })))
      const [first, second] = inputs.map(message => window.records.findIndex(record => record.id === message.id))
      expect(window.records.slice(first! + 1, second!).some(record => record.kind === 'assistant-message')).toBe(true)
      expect((await h.client.statusAgent('original')).run.acceptedInputBytes).toBe(h.initial.run.acceptedInputBytes)
      return
    }
    throw Error('Expected the bounded public conversation window to complete')
  } finally { await h.close() }
})

it.runIf(process.platform === 'darwin')('Codex installed selects the executor transport independently of its release label', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-transport-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const binary = process.env.AGENTMUX_TEST_CODEX_BINARY ?? 'codex'
  const execution = { workspacePath: root, url: 'ws://127.0.0.1:1/unused' }
  const prepare = (command: string) => prepareCodexToolExecutionLaunch({ command, args: [], env: { CODEX_HOME: root } },
    execution, { launchWorkspacePath: root })
  const plan = await prepare(binary)
  expect(plan.env.CODEX_EXEC_SERVER_URL).toBe(execution.url)
  expect(plan.args).toEqual(['--no-daemon', '-C', root])
  const noTransport = join(root, 'version-only')
  await writeFile(noTransport, '#!/bin/sh\necho "codex-cli 0.165.0"\n', { mode: 0o700 })
  await expect(prepare(noTransport)).rejects.toThrow('did not confirm the native execution transport')
})

it.runIf(process.platform === 'darwin')('decides each launch from the installed protocol even for an unseen release', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-protocol-test-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const binary = process.env.AGENTMUX_TEST_CODEX_BINARY ?? 'codex'
  const filename = 'codex_app_server_protocol.v2.schemas.json'
  const schema = await readCodexLaunchProtocol(binary, {}, root) as { definitions: {
    ThreadResumeParams: { required: string[] }
    ThreadStartParams: { properties: { historyMode?: unknown } }
    TurnStartParams: { properties: { clientUserMessageId?: unknown } }
  } }
  expect(schema?.definitions).toBeDefined()
  const command = join(root, 'codex-fixture')
  const probes = join(root, 'probes')
  const install = async (variant: string, label = 'codex-cli 0.999.0') => {
    await writeFile(join(root, filename), JSON.stringify(schema))
    await writeFile(command, `#!/bin/sh
# ${variant}
case "$1" in
  --version) echo probe >> versions; echo '${label}' ;;
  --remote) exit 0 ;;
  app-server)
    for out in "$@"; do :; done
    echo "$out" >> probes
    cp "${filename}" "$out"
    ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 })
  }
  const prepare = (kind: 'create' | 'resume', prompt?: string) => {
    const args = kind === 'resume' ? ['resume', '00000000-0000-4000-8000-000000000001'] : ['--sandbox', 'read-only']
    if (prompt) args.push('--', prompt)
    return prepareCodexManagedLaunch({ command, args, env: {} }, 'original', {
      kind, workspacePath: root, invocationArgs: args, ...(prompt ? { prompt } : {})
    })
  }
  await install('compatible')
  const concurrent = await Promise.all(Array.from({ length: 6 }, () => prepare('create', 'Original prompt')))
  expect(await readFile(join(root, 'versions'), 'utf8')).toBe('probe\n')
  for (const prepared of concurrent) {
    expect(prepared).toMatchObject({ nativeActor: { lifecycleOperationId: 'original', initializationControl: true }, promptDelivery: 'post-launch' })
    expect(JSON.parse(prepared.plan.args.at(-1)!)).toEqual({ command, timing: true, serverConfig: [], frontendArgs: [], create: { sandbox: 'read-only' }, historyMode: 'legacy' })
  }
  expect((await prepare('create')).nativeActor).toBeUndefined()
  expect((await prepare('resume')).nativeActor).toBeDefined()
  const directories = (await readFile(probes, 'utf8')).trim().split('\n')
  expect(directories).toHaveLength(2)
  for (const directory of directories) await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' })

  for (const label of ['codex-cli 0.163.0', 'codex-cli 0.165.0', 'codex-cli 2.0.0-preview.1']) {
    await install('identical protocol', label)
    expect((await prepare('create')).nativeActor).toBeUndefined()
    expect((await prepare('create', 'Original prompt')).nativeActor).toBeDefined()
    expect((await prepare('resume')).nativeActor).toBeDefined()
  }

  await install('alternate label', 'codex development build')
  await rm(join(root, filename))
  expect((await prepare('resume')).nativeActor).toBeUndefined()
  await writeFile(join(root, filename), JSON.stringify(schema))
  expect(await prepare('resume')).toMatchObject({
    managedLaunchRelease: { state: 'unconfirmed', reason: 'unrecognized-output' },
    nativeActor: { lifecycleOperationId: 'original' }
  })

  schema.definitions.ThreadResumeParams.required.push('futureMandatoryField')
  await install('incompatible terminal join')
  expect((await prepare('create', 'Original prompt')).nativeActor).toBeUndefined()
  expect((await prepare('resume')).nativeActor).toBeUndefined()
  schema.definitions.ThreadResumeParams.required.pop()
  delete schema.definitions.ThreadStartParams.properties.historyMode
  await install('resume only without history selection')
  expect((await prepare('create', 'Original prompt')).nativeActor).toBeUndefined()
  expect((await prepare('resume')).nativeActor).toBeDefined()
  delete schema.definitions.TurnStartParams.properties.clientUserMessageId
  for (const label of ['codex-cli 0.163.0', 'codex-cli 0.165.0', 'codex-cli 0.999.0']) {
    await install('missing correlation', label)
    expect((await prepare('resume')).nativeActor).toBeUndefined()
  }
})

it.runIf(process.platform === 'darwin').each(['0.171.0', '0.177.1', '0.177.4', '0.179.0', 'installed'])('Codex %s adopts the original startup prompt once and joins the same live thread', async version => {
  const h = await fixture('managed-create', version)
  try {
    await h.reopen()
    const invocation = await parseAgentMuxCliInvocation(['agent', 'inspect', '--session', 'original'])
    expect(invocation.command.method).toBe('agent.inspect')
    const { status } = await h.rpc.call('agent.inspect', invocation.params as { target: { kind: 'agent-session'; agentSessionId: string } })
    expect(status?.session.terminalFrontend).toMatchObject({ run: h.session.run, initialization: { phase: 'ready',
      native: { state: 'confirmed', sessionId: h.initial.session.nativeHandle!.sessionId } } })
    expect(h.inputs.filter(text => text.includes('PRIVATE_QUEUE_INITIAL_ORIGINAL'))).toHaveLength(1)
  } finally { await h.close() }
})

const selectedImage = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'

it.runIf(process.platform === 'darwin').each([
  ['0.172.0', 'native'], ['0.174.0', 'native'], ['0.174.0', 'file-references'],
  ['0.177.1', 'native'], ['0.177.4', 'native'], ['0.179.0', 'native'], ['installed', 'native']
] as const)('Codex %s sends selected image input via %s and observes the original message', async (version, delivery) => {
  const h = await fixture('managed-create', version, undefined, true)
  try {
    if (!h.uploads) throw Error('Expected the original Host file owner')
    const first = Buffer.from(selectedImage, 'base64')
    const metadata = Buffer.from('tEXtComment\0Second image')
    const length = Buffer.alloc(4), checksum = Buffer.alloc(4)
    length.writeUInt32BE(metadata.length - 4)
    checksum.writeUInt32BE(crc32(metadata))
    const second = Buffer.concat([first.subarray(0, -12), length, metadata, checksum, first.subarray(-12)])
    const originalReferences = ['@original/first.png', '@original/second.png']
    const body = (references: readonly string[]) => `PRIVATE_QUEUE_IMAGE ${references[0]} — first\n${references[1]} — second\nKeep manual @notes.txt`
    const prompt = body(originalReferences)
    const input = publicInput(h, 'selected-image', prompt), key = h.key(input.operationId)
    const inputImages = [], paths = []
    for (const [index, bytes] of [first, second].entries()) {
      const upload = { hostId: 'local', agentSessionId: key.agentSessionId, expectedRun: key.expectedRun, operationId: `original-upload-${index}`,
        name: 'original.png', mimeType: 'image/png', byteLength: bytes.length, revision: fileUploadRevision(bytes) }
      const uploaded = await h.uploads.upload({ ...upload, dataBase64: bytes.toString('base64') })
      if (uploaded.status !== 'uploaded') throw Error('The original attachment was not saved')
      paths.push(uploaded.path)
      const reference = originalReferences[index]!, start = prompt.indexOf(reference)
      inputImages.push({ start, end: start + reference.length, bodyRevision: fileUploadRevision(Buffer.from(prompt)), upload })
    }
    const inspect = vi.spyOn(h.uploads, 'inspect'), read = vi.spyOn(h.uploads, 'read')
    if (delivery === 'file-references') read.mockResolvedValue(null)
    const notices: string[] = []
    const unsubscribe = h.client.onEvent(event => {
      if (event.type === 'agent-error' && event.agentSessionId === key.agentSessionId) notices.push(event.code)
    })
    cleanups.push(async () => unsubscribe())
    await h.rpc.call('agent.input.submit', { ...input, inputImages })
    const receipt = await h.receipt(input.operationId, 'admitted')
    expect(inspect).toHaveBeenCalledTimes(delivery === 'file-references' ? inputImages.length : 0)
    expect(read).toHaveBeenCalledTimes(delivery === 'file-references' ? 1 : inputImages.length)
    const intent = receipt.admission!.admission!.intent!
    const wire = intent.prompt
    expect(intent.message?.inputImages).toMatchObject(inputImages)
    expect(intent.imageDelivery).toBe(delivery === 'file-references' ? delivery : undefined)
    const sentBody = body(paths.map((path, index) => delivery === 'file-references' ? `[Image ${index + 1}: ${JSON.stringify(path)}]` : `[Image ${index + 1}]`))
    expect(parseAgentMuxMessagePrefix(wire)).toMatchObject({ declaredHumanMessageId: intent.messageId, body: sentBody })
    const expectedImages = delivery === 'native' ? [first, second].map(bytes => ({
      type: 'input_image', image_url: 'data:image/png;base64,' + bytes.toString('base64')
    })) : []
    await vi.waitFor(() => {
      const users = h.requests.flatMap(request => Array.isArray(request.input) ? request.input.filter(item => item.role === 'user') : [])
      const matching = users.find(item => item.content.some((part: { text?: string }) => part.text?.includes('PRIVATE_QUEUE_IMAGE')))
      expect(matching?.content.filter((part: { type: string }) => part.type === 'input_image')).toMatchObject(expectedImages)
      expect(matching?.content.find((part: { text?: string }) => part.text?.includes('PRIVATE_QUEUE_IMAGE'))?.text).toBe(wire)
    }, { timeout: 15_000, interval: 100 })
    const inspection = await h.rpc.call('agent.input.inspect', { key, ...(delivery === 'native' ? { inspectNativeAdoption: true } : {}) })
    expect(inspection.input).toMatchObject({ status: 'admitted', key, ...(delivery === 'native' ? {
      nativeAdoption: { state: 'observed', recordId: expect.any(String) }
    } : {}) })
    await vi.waitFor(async () => {
      const history = await h.client.sessionHistoryPage('original', { limit: 40 })
      const adopted = history.items.find(item => item.conversation?.adoptedInput?.key.kind === 'prompt' &&
        item.conversation.adoptedInput.key.submissionId === key.submissionId)
      expect(adopted?.contentParts[0]).toMatchObject({ kind: 'text', text: wire })
    }, { timeout: 5000, interval: 100 })
    const reading = await readOriginalConversation(h)
    const messages = reading.inputs.filter(message => message.content.includes('PRIVATE_QUEUE_IMAGE'))
    expect(messages).toHaveLength(1)
    expect(messages[0]!.records.some(record => record.original.kind === 'captured')).toBe(true)
    expect(messages[0]!.records.some(record => record.original.kind === 'native' && record.original.item.kind === 'user-message')).toBe(true)
    expect(h.inputs.filter(text => text.includes('PRIVATE_QUEUE_IMAGE'))).toHaveLength(1)
    expect(notices.filter(code => code === 'AGENT_PROMPT_IMAGES_SENT_AS_FILES')).toHaveLength(0)
    const captured = messages[0]!.records.find(record => record.original.kind === 'captured')
    expect(captured?.original.kind === 'captured' && captured.original.item.inputSubmission?.imageDelivery)
      .toBe(delivery === 'file-references' ? 'file-references' : undefined)
    await h.reopen()
    const reopened = (await readOriginalConversation(h)).inputs.find(message => message.id === messages[0]!.id)
    const retained = reopened?.records.find(record => record.original.kind === 'captured')
    expect(retained?.original.kind === 'captured' && retained.original.item.inputSubmission?.imageDelivery)
      .toBe(delivery === 'file-references' ? 'file-references' : undefined)
    expect((await h.client.statusAgent('original')).run.acceptedInputBytes).toBe(h.initial.run.acceptedInputBytes)
  } finally { await h.close() }
})

it.runIf(process.platform === 'darwin')('Codex 0.174.0 keeps selected image file references through ordinary terminal input', async () => {
  const h = await fixture('ordinary', '0.174.0', undefined, true)
  try {
    const key = h.key('terminal-image')
    const bytes = Buffer.from(selectedImage, 'base64')
    const upload = { hostId: 'local', agentSessionId: key.agentSessionId, expectedRun: key.expectedRun, operationId: 'terminal-image-upload',
      name: 'image.png', mimeType: 'image/png', byteLength: bytes.length, revision: fileUploadRevision(bytes) }
    const file = await h.uploads!.upload({ ...upload, dataBase64: selectedImage })
    if (file.status !== 'uploaded') throw Error('Expected a readable attachment on the original Host')
    const prompt = 'PRIVATE_QUEUE_TERMINAL_IMAGE [Selected image]'
    const inputImages = [{ start: prompt.indexOf('['), end: prompt.length, bodyRevision: fileUploadRevision(Buffer.from(prompt)), upload }]
    const inspect = vi.spyOn(h.uploads!, 'inspect'), read = vi.spyOn(h.uploads!, 'read')
    await h.rpc.call('agent.input.submit', { ...publicInput(h, key.submissionId, prompt),
      admissionIntent: { kind: 'manual-actor' }, inputImages })
    const receipt = await h.receipt(key.submissionId, 'terminal-confirmed')
    const wire = receipt.admission!.admission!.intent!.prompt
    expect(receipt.admission?.admission?.native).toBeUndefined()
    expect(parseAgentMuxMessagePrefix(wire)).toMatchObject({ body: `PRIVATE_QUEUE_TERMINAL_IMAGE [Image 1: ${JSON.stringify(file.path)}]` })
    expect(receipt.admission?.admission?.intent?.imageDelivery).toBe('file-references')
    expect(inspect).toHaveBeenCalledTimes(1)
    expect(read).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(h.inputs.filter(text => text === wire)).toHaveLength(1))
  } finally { await h.close() }
})

it.runIf(process.platform === 'darwin')('steers and queues image bytes on the exact running native actor', async () => {
  const h = await fixture('managed-create', '0.172.0')
  const release = h.hold()
  try {
    const start = publicInput(h, 'held-image-turn', 'PRIVATE_QUEUE_HELD_IMAGE_TURN')
    await h.rpc.call('agent.input.submit', start)
    const admission = (await h.receipt(start.operationId, 'admitted')).admission?.admission
    if (admission?.transport !== 'native' || !admission.native.turnId) throw Error('Expected a running native turn')
    await h.waitForHeldTurn()
    const stored = await h.store().readMetadata('original'), nativeHandle = stored?.nativeHandle
    if (!stored?.nativeActor || nativeHandle?.kind !== 'provider' || !h.initial.run.pid) throw Error('Expected the original private actor')
    const context = { processId: h.initial.run.pid, nativeActor: stored.nativeActor, nativeHandle,
      workspacePath: h.root, signal: new AbortController().signal }
    const source = { providerId: 'codex', nativeSessionId: nativeHandle.sessionId }
    const provider = new AgentProviderRegistry().get('codex')
    const images = [{ mimeType: 'image/png', dataBase64: selectedImage }]
    for (const operation of ['steer', 'queue-idle'] as const) {
      const prepared = await provider.prepareNativeInput!(context, operation === 'steer' ? { ...source, expectedTurnId: admission.native.turnId } : { ...source, idleOnly: true })
      try {
        expect(prepared.images).toBe(true)
        expect(prepared.plan.operation).toBe(operation)
        const result = await prepared.send('PRIVATE_QUEUE_IMAGE_' + operation, {
          ...prepared.plan, clientCorrelation: createNativeInputCorrelation(h.key(operation))
        }, images)
        expect(result).toMatchObject(operation === 'steer' ? { outcome: 'admitted', turnId: admission.native.turnId } :
          { outcome: 'admitted', queuedSubmissionId: expect.any(String) })
        fact('original-actor-image-receipt', { operation, outcome: result })
      } finally { await prepared.dispose() }
    }
    expect((await h.client.statusAgent('original')).run.acceptedInputBytes).toBe(h.initial.run.acceptedInputBytes)
  } finally { release(); await h.close() }
})

it.runIf(process.platform === 'darwin').each(['0.172.0', '0.174.0', '0.177.1', '0.177.4', '0.179.0', 'installed'])('Codex %s rejoins the original managed native thread after resume', async version => {
  const h = await fixture('managed-create', version)
  try {
    const resumed = await h.resumeOriginal()
    expect(resumed.run.runId).not.toBe(h.initial.run.runId)
    expect(resumed.session.nativeHandle?.sessionId).toBe(h.initial.session.nativeHandle?.sessionId)
    expect(h.inputs.filter(text => text.includes('PRIVATE_QUEUE_INITIAL_ORIGINAL'))).toHaveLength(1)
    expect(h.inputs.filter(text => text.includes('PRIVATE_QUEUE_RESUMED_ORIGINAL'))).toHaveLength(1)
  } finally { await h.close() }
})

it.runIf(process.platform === 'darwin')('Codex installed recovers one original human submission after losing the preflight connection', async () => {
  const h = await fixture('managed-create', 'installed')
  try {
    const input = publicInput(h, 'recover-original', 'PRIVATE_QUEUE_RECOVER_ORIGINAL')
    const key = h.key(input.operationId)
    const send = WebSocket.prototype.send
    let dropped = false
    const readers = new WeakSet<WebSocket>()
    vi.spyOn(WebSocket.prototype, 'send').mockImplementation(function (this: WebSocket, ...args: Parameters<typeof send>) {
      if (typeof args[0] === 'string') {
        const frame = JSON.parse(args[0])
        if (frame.method === 'initialize' && frame.params.clientInfo.name === 'agentmux_native_input') readers.add(this)
        if (!dropped && readers.has(this) && frame.method === 'thread/read') {
          dropped = true
          Reflect.apply(send, this, args)
          this.terminate()
          return
        }
      }
      return Reflect.apply(send, this, args)
    })
    await h.rpc.call('agent.input.submit', input)
    await vi.waitFor(() => expect(dropped).toBe(true), { timeout: 5000 })
    const receipt = await h.receipt(input.operationId, 'admitted')
    expect(receipt.key).toEqual(key)
    expect(receipt.admission?.admission).toMatchObject({ transport: 'native', native: { outcome: 'admitted' } })
    await h.rpc.call('agent.input.submit', input)
    await vi.waitFor(() => expect(h.inputs.filter(value => value.includes(input.prompt))).toHaveLength(1))
    expect((await h.client.statusAgent('original')).run.acceptedInputBytes).toBe(h.initial.run.acceptedInputBytes)
  } finally { await h.close() }
})

it.runIf(process.platform === 'darwin')('Codex 0.171 dispatches new Message Tool text to one original active turn', async () => {
  const h = await fixture('managed-create')
  const release = h.hold()
  try {
    const source = { providerId: 'codex', nativeSessionId: h.initial.session.nativeHandle!.sessionId }
    const input = (id: string, body: string) => ({ ...publicInput(h, id, body), admissionIntent: { kind: 'native-conversation' as const, source } })
    const first = input('manual-active-start', 'PRIVATE_QUEUE_START 原正文')
    const followup = input('manual-active-followup', 'PRIVATE_QUEUE_FOLLOWUP 原正文')
    await h.rpc.call('agent.input.submit', first)
    const start = await h.receipt(first.operationId, 'admitted')
    const turnId = start.admission?.admission?.native?.turnId
    expect(turnId).toEqual(expect.any(String))
    await h.waitForHeldTurn()
    await h.rpc.call('agent.input.submit', followup)
    const receipt = await vi.waitFor(async () => {
      const current = await h.client.inspectAgentInput({ key: h.key(followup.operationId) })
      expect(current?.status).toBe('admitted')
      return current!
    }, { timeout: 5000, interval: 100 })
    expect(receipt.admission?.admission).toMatchObject({ transport: 'native', acknowledged: true, native: { outcome: 'admitted', turnId } })
    expect((await h.client.statusAgent('original')).run.acceptedInputBytes).toBe(h.initial.run.acceptedInputBytes)
    await h.rpc.call('agent.input.submit', followup)
    expect(await h.client.inspectAgentPromptSubmission(receipt.key)).toEqual(receipt.admission)
    release()
    await vi.waitFor(() => expect(h.inputs.filter(body => body.includes(followup.prompt))).toHaveLength(1), { timeout: 15_000, interval: 100 })
  } finally { release(); await h.close() }
})

it.runIf(process.platform === 'darwin')('current native actor starts and steers the exact original turn, retains adoption and refuses a foreign source', async () => {
  const h = await fixture('ordinary')
  try {
    const resumed = await h.resumeOriginal()
    fact('frontend', { point: 'qualified-resume', frontend: resumed.session.terminalFrontend })
    const wire = fullQuote(), release = h.hold()
    const intake = await h.rpc.call('agent.input.submit', publicInput(h, 'current-start', wire))
    expect(intake.key).toEqual(h.key('current-start'))
    const start = await h.receipt('current-start', 'admitted'), original = await h.client.inspectAgentPromptSubmission(start.key)
    expect(original?.admission).toMatchObject({ transport: 'native', acknowledged: true, intent: { prompt: wire },
      native: { outcome: 'admitted', plan: { protocolId: 'codex-app-server-v2-0.163', operation: 'start-or-steer' } } })
    const turn = original!.admission!.native!.turnId!, source = { providerId: 'codex', nativeSessionId: h.initial.session.nativeHandle!.sessionId }
    const steer = { ...publicInput(h, 'current-steer', 'PRIVATE_QUEUE_EXACT_STEER'), admissionIntent: { kind: 'native-conversation' as const, source, expectedTurnId: turn } }
    await h.rpc.call('agent.input.submit', steer)
    const receipt = await h.receipt('current-steer', 'admitted'), record = await h.client.inspectAgentPromptSubmission(receipt.key)
    expect(record?.admission?.native).toMatchObject({ outcome: 'admitted', turnId: turn, plan: { operation: 'steer', expectedTurnId: turn } })
    release()
    await vi.waitFor(() => expect(h.inputs.filter(text => text === wire)).toHaveLength(1), { timeout: 20_000, interval: 100 })
    const native = await adopted(h, h.key('current-start'), original!.admission!.native!.plan.clientCorrelation!)
    expect(native.turnId).toBe(turn)
    await adopted(h, h.key('current-steer'), record!.admission!.native!.plan.clientCorrelation!)
    fact('frontend', { point: 'before-Core-reopen', frontend: (await h.client.statusAgent('original')).session.terminalFrontend })
    await h.reopen()
    fact('frontend', { point: 'after-Core-reopen', frontend: (await h.client.statusAgent('original')).session.terminalFrontend })
    await h.client.refreshAgentSession('original', h.currentStatus.session.run)
    fact('frontend', { point: 'after-original-refresh', frontend: (await h.client.statusAgent('original')).session.terminalFrontend })
    expect(await h.client.inspectAgentPromptSubmission(h.key('current-steer'))).toEqual(record)
    const cli = process.env.AGENTMUX_CURRENT_CODEX_CLI
    if (!cli) throw new Error('Qualified current carrier requires its compiled CLI')
    const cliResult = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, '--endpoint', 'unix://' + h.server.path, 'agent', 'input', 'inspect', '--input', '-'],
        { env: objectCliEnvironment(h.root), stdio: ['pipe', 'pipe', 'pipe'] })
      let stdout = '', stderr = ''
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
      child.stdout.on('data', text => { stdout += text }); child.stderr.on('data', text => { stderr += text })
      child.once('error', reject); child.once('close', code => resolve({ code, stdout, stderr }))
      child.stdin.end(JSON.stringify({ key: h.key('current-steer') }))
    })
    expect(cliResult.code, cliResult.stderr).toBe(0)
    expect(JSON.parse(cliResult.stdout).result.record).toMatchObject({ admission: { submissionId: 'current-steer', transport: 'native', native: { turnId: turn, outcome: 'admitted' } } })
    const foreign = { ...publicInput(h, 'foreign-source', wire), admissionIntent: { kind: 'native-conversation' as const,
      source: { ...source, nativeSessionId: '00000000-0000-4000-8000-000000000099' } } }
    await h.rpc.call('agent.input.submit', foreign)
    expect(await h.receipt('foreign-source', 'waiting')).toMatchObject({ control: { state: 'enabled' } })
    expect(await h.client.inspectAgentPromptSubmission(h.key('foreign-source'))).toBeNull()
    expect((await h.client.sessionHistoryPage('original', { limit: 100 })).items.some(item =>
      item.conversation?.adoptedInput?.key.kind === 'prompt' && item.conversation.adoptedInput.key.submissionId === 'foreign-source')).toBe(false)
    expect(h.inputs.filter(text => text === wire)).toHaveLength(1)
    expect((await h.client.statusAgent('original')).run.acceptedInputBytes).toBe(h.currentStatus.run.acceptedInputBytes)
    fact('frontend', { point: 'after-foreign-source', frontend: (await h.client.statusAgent('original')).session.terminalFrontend })
    const frontend = await vi.waitFor(async () => {
      const current = (await h.client.statusAgent('original')).session.terminalFrontend
      expect(current, JSON.stringify(current)).toMatchObject({ state: 'attached', backendState: 'running' })
      return current
    }, { timeout: 5000, interval: 100 })
    fact('managed', { frontend, run: h.currentStatus.run, source, start: original!.admission!.native, steer: record!.admission!.native, adopted: native.conversation?.adoptedInput, wireSHA256: createHash('sha256').update(wire).digest('hex'), wireBytes: Buffer.byteLength(wire), modelOccurrences: h.inputs.filter(text => text === wire).length, foreignAdmission: null, cli: JSON.parse(cliResult.stdout).result.record?.admission?.native })
  } finally { await h.close() }
})

it.runIf(process.platform === 'darwin')('AMUX message IDs join same-text sends through a real plain terminal', async () => {
  const h = await fixture('ordinary', '0.174.0')
  try {
    const prompt = 'PRIVATE_QUEUE_EQUAL_TERMINAL_MESSAGE 原正文'
    const ids = ['first-terminal-message', 'second-terminal-message']
    const messageIds = new Set<string>()
    for (const id of ids) {
      await h.rpc.call('agent.input.submit', { ...publicInput(h, id, prompt), admissionIntent: { kind: 'manual-actor' } })
      const input = await h.receipt(id, 'terminal-confirmed')
      const original = input.admission?.admission
      expect(original?.native).toBeUndefined()
      const messageId = original!.intent!.messageId!
      expect(messageId).toMatch(/^[1-9A-HJ-NP-Za-km-z]{12}$/u)
      expect(messageId).not.toBe(id)
      messageIds.add(messageId)
      expect(original!.intent!.prompt).toBe(`<amux><msg h2a id="${messageId}">\n${prompt}\n</msg></amux>`)
      await h.rpc.call('agent.input.submit', { ...publicInput(h, id, prompt), admissionIntent: { kind: 'manual-actor' } })
      await vi.waitFor(async () => {
        expect(h.inputs.filter(text => text === original!.intent!.prompt)).toHaveLength(1)
        const page = await h.client.sessionHistoryPage('original', { limit: 50 })
        expect(page.items.find(item => item.conversation?.adoptedInput?.key.kind === 'prompt' && item.conversation.adoptedInput.key.submissionId === id)?.conversation?.nativeInput).toMatchObject({ textMessage: true })
        expect((await h.client.statusAgent('original')).session.semanticStatus?.state).toBe('done')
      }, { timeout: 20_000, interval: 100 })
    }
    expect(messageIds.size).toBe(ids.length)
    const read = await readOriginalConversation(h)
    const messages = read.inputs.filter(message => message.content === prompt)
    expect(messages).toHaveLength(2)
    expect(messages.every(message => message.records.length === 2 && message.event.relations.some(relation => relation.kind === 'same-event'))).toBe(true)
    const positions = messages.map(message => read.records.findIndex(record => record.id === message.id))
    expect(read.records.slice(positions[0]! + 1, positions[1]!).some(record => record.kind === 'assistant-message')).toBe(true)
    await h.reopen()
    const reopened = await readOriginalConversation(h)
    expect(reopened.inputs.filter(message => message.content === prompt).map(message => message.id)).toEqual(messages.map(message => message.id))
    const resumed = await h.resumeOriginal()
    expect(resumed.run.runId).not.toBe(h.initial.run.runId)
    const recovered = await readOriginalConversation(h)
    expect(recovered.inputs.filter(message => message.content === prompt).map(message => [message.id, message.records.length]))
      .toEqual(messages.map(message => [message.id, 2]))
  } finally { await h.close() }
})

it.runIf(process.platform === 'darwin')('current ordinary TUI creation keeps its original Run input and legally resumes the same native thread', async () => {
  const h = await fixture('ordinary')
  try {
    expect(h.initial.run).toMatchObject({ state: 'running', pid: expect.any(Number) })
    expect((await h.store().readMetadata('original'))?.nativeActor).toBeUndefined()
    expect(h.inputs.filter(text => text === 'PRIVATE_QUEUE_INITIAL_ORIGINAL')).toHaveLength(1)
    const originalNative = h.initial.session.nativeHandle
    const prompt = 'PRIVATE_QUEUE_ORDINARY_INPUT 同一终端'
    await h.rpc.call('agent.input.submit', { ...publicInput(h, 'ordinary-input', prompt), admissionIntent: { kind: 'manual-actor' } })
    const terminal = await h.receipt('ordinary-input', 'terminal-confirmed')
    const savedInput = await h.client.inspectAgentPromptSubmission(terminal.key)
    const wire = savedInput!.admission!.intent!.prompt, messageId = savedInput!.admission!.intent!.messageId
    expect(messageId).toMatch(/^[1-9A-HJ-NP-Za-km-z]{12}$/u)
    expect(parseAgentMuxMessagePrefix(wire)).toMatchObject({ declaredHumanMessageId: messageId, body: prompt })
    await vi.waitFor(() => expect(h.inputs.filter(text => text === wire)).toHaveLength(1), { timeout: 20_000, interval: 100 })
    expect(savedInput?.admission).toMatchObject({ acknowledged: true, intent: { prompt: wire, admissionIntent: { kind: 'manual-actor' } } })
    expect(savedInput?.admission?.native).toBeUndefined()
    await h.reopen()
    expect((await h.client.statusAgent('original')).session.nativeHandle).toEqual(originalNative)
    expect(await h.client.inspectAgentPromptSubmission(terminal.key)).toEqual(savedInput)
    fact('ordinary', { run: h.initial.run, target: originalNative, nativeActor: null, receipt: terminal.status,
      inputOccurrences: h.inputs.filter(text => text === wire).length, claim: savedInput?.admission })
    const resumed = await h.resumeOriginal()
    const saved = await h.store().readMetadata('original')
    const frozen = saved!.promptCompletionAdmission!.intent!
    expect(frozen.run).toEqual(resumed.session.run)
    expect(frozen.prompt).toContain('PRIVATE_QUEUE_RESUMED_ORIGINAL')
    expect(h.inputs.filter(text => text === frozen.prompt)).toHaveLength(1)
    expect(saved?.nativeActor?.protocolId).toBe('codex-app-server-v2-0.163')
    expect(saved?.nativeHandle).toEqual(originalNative)
    fact('resume', { frontend: resumed.session.terminalFrontend, originalRun: h.initial.run, resumedRun: resumed.run, target: saved!.nativeHandle,
      native: saved!.promptCompletionAdmission!.native, wireSHA256: createHash('sha256').update(frozen.prompt).digest('hex'), modelOccurrences: h.inputs.filter(text => text === frozen.prompt).length })
  } finally { await h.close() }
})

it.runIf(process.platform === 'darwin')('ordinary Codex busy PTY preserves a draft and adopts a queued input', async () => {
  const cols = 120, rows = 40
  const h = await fixture('ordinary', '0.172.0', { cols, rows })
  const screen = new AgentTerminalScreen(cols, rows)
  try {
    const { agentSessionId, run } = h.session
    const { pid } = h.initial.run
    expect(pid).toEqual(expect.any(Number))
    // The private home belongs to one Run. This read-only witness remains
    // independent of the frontend's optional persisted native-handle projection.
    const nativeHome = join(h.root, 'native-home', 'sessions')
    const transcriptPath = await vi.waitFor(async () => {
      const logs = (await readdir(nativeHome, { recursive: true })).filter(file => /(?:^|\/)rollout-[^/]+\.jsonl$/u.test(file))
      expect(logs).toHaveLength(1)
      return await realpath(join(nativeHome, logs[0]!))
    }, { timeout: 5000 })
    expect(transcriptPath.startsWith(nativeHome + '/')).toBe(true)
    const roll = () => readFile(transcriptPath, 'utf8').then(text => text.split('\n').slice(0, -1).map(line => JSON.parse(line)))
    const [metadata] = await roll()
    expect(metadata).toMatchObject({ type: 'session_meta', payload: { id: expect.any(String), cwd: h.root } })
    const nativeHandle = { kind: 'provider' as const, providerId: 'codex', sessionId: metadata.payload.id as string, transcriptPath }
    const originalFile = await stat(transcriptPath)
    type NativeEvent = { type: string; thread_id?: string; turn_id?: string; error?: unknown;
      item?: { type?: string; content?: { text?: string }[] } }
    const records = async (): Promise<NativeEvent[]> => (await roll()).filter(record => record.type === 'event_msg').map(record => record.payload)
    const originalUserInput = (event: NativeEvent, body: string) => event.type === 'item_completed' &&
      event.thread_id === nativeHandle.sessionId && event.item?.type === 'UserMessage' &&
      event.item.content?.map(part => part.text ?? '').join('') === body
    const readEvidence = new AgentProviderRegistry().get('codex').readPromptExecutionEvidence!
    const turnEvidence = () => readEvidence({ args: [], processId: pid!, workspacePath: h.root, nativeHandle })
    const screenAtCursor = async () => {
      const replay = await h.client.readRunReplay(run, screen.throughByte)
      expect(replay.gap).toBeNull()
      for (const chunk of replay.replay) await screen.write(chunk)
      return screen
    }
    const write = async (data: string) => {
      const before = (await h.client.statusAgent(agentSessionId)).run.acceptedInputBytes!
      const ack = await h.client.writeAgent({ agentSessionId, expectedRun: run, source: 'user', data })
      expect(ack).toMatchObject({ runId: run.runId, appliedByteRange: { startByte: before, endByte: before + Buffer.byteLength(data) } })
      return ack.appliedByteRange
    }
    const paste = (body: string) => write('\x1b[200~' + body + '\x1b[201~')
    const waitEnded = (turnId: string) => vi.waitFor(async () => {
      expect((await records()).find(event => event.type === 'task_complete' && event.turn_id === turnId && event.error == null)).toBeDefined()
    }, { timeout: 8000 })
    const holdTurn = async (body: string) => {
      const release = h.hold()
      await paste(body)
      await vi.waitFor(async () => expect((await screenAtCursor()).composerText('›')).toBe(body), { timeout: 5000 })
      await write('\r')
      await h.waitForHeldTurn()
      const turn = await vi.waitFor(async () => {
        const evidence = await turnEvidence()
        expect(evidence?.state).toBe('working')
        expect(evidence?.nativeTurnId).toEqual(expect.any(String))
        return evidence!.nativeTurnId!
      }, { timeout: 5000 })
      return { turn, release }
    }
    await vi.waitFor(async () => {
      expect(await turnEvidence()).toMatchObject({ state: 'ended', endReason: 'completed' })
    }, { timeout: 5000 })
    const bodyDraft = 'PRIVATE_QUEUE_BUSY_DRAFT'
    const first = await holdTurn('PRIVATE_QUEUE_BUSY_FIRST')
    const draftBytes = await paste(bodyDraft)
    await vi.waitFor(async () => {
      expect((await screenAtCursor()).composerText('›'), 'busy native composer preserves original draft').toBe(bodyDraft)
    }, { timeout: 5000 })
    expect(h.inputs).not.toContain(bodyDraft)
    expect((await records()).filter(event => event.type === 'turn_aborted')).toEqual([])
    const draftOutputBoundary = screen.throughByte
    first.release()
    await waitEnded(first.turn)
    await vi.waitFor(async () => {
      const after = await h.client.readRunReplay(run, draftOutputBoundary)
      expect(after.replay.map(chunk => chunk.data).join('')).toContain('PRIVATE_QUEUE_COMPLETE')
      expect((await screenAtCursor()).composerText('›')).toBe(bodyDraft)
    }, { timeout: 5000 })
    expect(h.inputs).not.toContain(bodyDraft)
    expect((await records()).filter(event => originalUserInput(event, bodyDraft))).toEqual([])
    await write('\x15') // Clear only this private single-line draft before the next controlled turn.
    await vi.waitFor(async () => expect((await screenAtCursor()).composerText('›')).not.toBe(bodyDraft), { timeout: 5000 })

    const bodyQueued = 'PRIVATE_QUEUE_BUSY_QUEUED'
    const bodySecondTurn = 'PRIVATE_QUEUE_BUSY_SECOND'
    const second = await holdTurn(bodySecondTurn)
    expect(second.turn).not.toBe(first.turn)
    const queuedBytes = await paste(bodyQueued)
    await vi.waitFor(async () => expect((await screenAtCursor()).composerText('›')).toBe(bodyQueued), { timeout: 5000 })
    let submitBytes
    vi.stubEnv('AGENTMUX_CURRENT_CODEX_QUEUE_KEY', 'true')
    try { submitBytes = await write('\r') } finally { vi.stubEnv('AGENTMUX_CURRENT_CODEX_QUEUE_KEY', undefined) }
    await vi.waitFor(async () => {
      expect((await records()).filter(event => event.type === 'turn_aborted'), 'original queued input preserves the active turn').toEqual([])
      const lines = (await screenAtCursor()).snapshot().lines.map(line => line.text)
      expect(lines.some(line => line.includes('Messages to be submitted after next tool call')), 'original queued input preserves the active turn').toBe(true)
      expect(lines.some(line => line.includes(bodyQueued))).toBe(true)
    }, { timeout: 5000 })
    expect(h.inputs).not.toContain(bodyQueued)
    expect(await turnEvidence()).toMatchObject({ nativeTurnId: second.turn, state: 'working' })
    const requestBoundary = h.inputs.length
    second.release()
    const adopted = await vi.waitFor(async () => {
      expect(h.inputs.filter(text => text === bodyQueued)).toHaveLength(1)
      expect(h.inputs.indexOf(bodySecondTurn)).toBeGreaterThanOrEqual(requestBoundary)
      expect(h.inputs.indexOf(bodyQueued)).toBeGreaterThan(h.inputs.indexOf(bodySecondTurn))
      const events = await records()
      const adopted = events.filter(event => originalUserInput(event, bodyQueued))
      expect(adopted).toHaveLength(1)
      const adoptionTurn = adopted[0]!.turn_id
      expect(adoptionTurn).toEqual(expect.any(String))
      expect(events.some(event => event.type === 'task_started' && event.turn_id === adoptionTurn)).toBe(true)
      return adoptionTurn!
    }, { timeout: 8000 })
    await waitEnded(second.turn)
    if (adopted !== second.turn) await waitEnded(adopted)
    const status = await h.client.statusAgent(agentSessionId)
    expect(status.run).toMatchObject({ runId: run.runId, pid, state: 'running' })
    expect(await stat(transcriptPath)).toMatchObject({ dev: originalFile.dev, ino: originalFile.ino })
    expect((await records()).filter(event => event.type === 'turn_aborted')).toEqual([])
    expect(h.inputs.filter(text => text === bodyDraft)).toEqual([])
    fact('busy-tui-proof', { release: '0.172.0', agentSessionId, run, pid, nativeSessionId: nativeHandle.sessionId,
      originalDraftTurn: first.turn, originalQueuedTurn: second.turn, adoptedTurn: adopted, draftBytes, queuedBytes, submitBytes,
      bareEnter: 'native-pending', requestBoundary, queuedRequestIndex: h.inputs.indexOf(bodyQueued),
      draftModelOccurrences: 0, queuedModelOccurrences: 1 })
  } finally { screen.dispose(); await h.close() }
})

it.runIf(process.platform === 'darwin')('current existing native queue admits the original public message once without another writer or immediate fallback', async () => {
  const h = await fixture('queue')
  try {
    const identity = JSON.parse(await readFile(join(h.root, 'original-identity.json'), 'utf8'))
    const caller = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.server.path }, credentials: { agentSessionId: 'original', capability: identity.capability } })
    cleanups.push(() => caller.dispose())
    await caller.call('agent.send', { target: { kind: 'self' }, operationId: 'current-queue-send', messageId: 'current-original-mid', text: 'PRIVATE_QUEUE_CURRENT_BODY' })
    const record = await vi.waitFor(async () => {
      const message = await h.client.readMessage({ messageId: 'current-original-mid' })
      expect(message?.notification?.state).toBe('submitted')
      const record = await h.client.inspectAgentPromptSubmission(message!.notification!.key!)
      expect(record?.admission).toMatchObject({ transport: 'native', acknowledged: true,
        native: { outcome: 'admitted', queuedSubmissionId: expect.any(String), plan: { protocolId: 'codex-durable-queue-0.163', operation: 'queue-idle' } } })
      return record!
    }, { timeout: 20_000, interval: 100 })
    const native = await vi.waitFor(async () => {
      const item = (await h.client.sessionHistoryPage('original', { limit: 100 })).items.find(item =>
        item.conversation?.nativeInput?.clientCorrelation === record.admission!.native!.plan.clientCorrelation)
      expect(item?.conversation?.adoptedInput?.key).toEqual(record.admission!.inputKey)
      return item!
    }, { timeout: 20_000, interval: 100 })
    expect(native.turnId).toEqual(expect.any(String))
    const wire = record.admission!.intent!.prompt
    expect(h.inputs.filter(text => text === wire)).toHaveLength(1)
    expect(wire).not.toContain('PRIVATE_QUEUE_CURRENT_BODY')
    await h.reopen()
    expect(await h.client.inspectAgentPromptSubmission(record.admission!.inputKey!)).toEqual(record)
    expect((await h.store().readMetadata('original'))?.nativeActor).toBeUndefined()
    const immediate = publicInput(h, 'unmanaged-immediate', 'PRIVATE_QUEUE_EXPLICIT_NATIVE')
    await h.rpc.call('agent.input.submit', immediate)
    expect(await h.receipt('unmanaged-immediate', 'waiting')).toMatchObject({ control: { state: 'enabled' } })
    expect(await h.client.inspectAgentPromptSubmission(h.key('unmanaged-immediate'))).toBeNull()
    expect((await h.client.statusAgent('original')).run.acceptedInputBytes).toBe(h.currentStatus.run.acceptedInputBytes)
    expect(h.inputs.filter(text => text === wire)).toHaveLength(1)
    fact('queue', { run: h.initial.run, target: h.initial.session.nativeHandle, inputKey: record.admission!.inputKey, native: record.admission!.native, adopted: native.conversation?.adoptedInput, wireSHA256: createHash('sha256').update(wire).digest('hex'), modelOccurrences: h.inputs.filter(text => text === wire).length, nativeActor: null, immediateAdmission: null })
  } finally { await h.close() }
})
