import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { defineAgentProvider } from '../../src/agent-provider.js'
import { DurableAgentMuxMessageQueue } from '../../src/agent-global-message-queue.js'
import { AgentMuxFileAgentSessionStore } from '../../src/agent-session-store.js'
import { AgentMuxAgentSessionRegistry } from '../../src/agent-session-registry.js'
import { startHeadlessAgentMux } from '../../src/headless-runtime.js'
import { AgentMuxSpatialStateStore } from '../../src/spatial-state.js'
import { CtxmuxRunAdapter } from '../../src/ctxmux-run-adapter.js'
import { MoteDialogueStore } from '../../src/mote/dialogue-store.js'
import { createHostMoteDialogue } from '../../../../apps/host/src/mote-dialogue.js'

const state = process.env.AGENTMUX_STATE_DIRECTORY
const phase = process.env.MOTE_THREAD_CRASH
const root = dirname(state)
assert.equal(process.env.HOME, join(root, 'home'))
assert.equal(process.env.AGENTMUX_RUNTIME_DIRECTORY, join(root, 'r'))
assert.equal(process.env.AGENTMUX_AGENT_SESSION_STORE, join(state, 'sessions.json'))
assert.equal(process.env.AGENTMUX_MESSAGE_QUEUE_PATH, join(state, 'messages.ndjson'))
const witness = join(state, 'terminal')
const seed = join(state, 'original.json')
const output = join(state, 'effects.jsonl')
const carrier = join(import.meta.dirname, 'prompt-carrier-terminal.mjs')
const record = effect => appendFileSync(output, JSON.stringify(effect) + '\n')
async function hold(point, result) {
  if (point !== phase) return
  writeFileSync(join(state, 'barrier.json'), JSON.stringify({ point, pid: process.pid, result }))
  await new Promise(() => {})
}
const journal = DurableAgentMuxMessageQueue.prototype
const registry = AgentMuxAgentSessionRegistry.prototype
const reserve = registry.reserveExisting
registry.reserveExisting = async function (...args) {
  if (args[0] === 'resume') await hold('admission', args[3])
  return reserve.apply(this, args)
}
const claim = journal.claimMoteMainInputRoute, save = journal.savePromptInput, gate = journal.authorizeInputDispatch
journal.claimMoteMainInputRoute = async function (...args) {
  const result = await claim.apply(this, args)
  if (result.created) await hold(phase === 'live-route' ? phase : 'route', result.route)
  return result
}
journal.savePromptInput = async function (...args) {
  const saved = await save.apply(this, args)
  if (saved) await hold('saved', saved.control.ref)
  return saved
}
journal.authorizeInputDispatch = async function (...args) {
  const result = await gate.apply(this, args)
  if (result) await hold('gate', result)
  return result
}
const adapter = CtxmuxRunAdapter.prototype
const input = adapter.input, start = adapter.startPrepared
let creating = false
adapter.input = async function (run, request) {
  record({ kind: 'input', run, operationId: request.operationId })
  const result = await input.call(this, run, request)
  await hold('effect', result)
  return result
}
adapter.startPrepared = async function (request, operationKey, expected) {
  if (creating) return start.call(this, request, operationKey, expected)
  record({ kind: 'start', operationKey })
  const result = await start.call(this, request, operationKey, expected)
  await hold('start', { runId: result.runId, pid: result.pid, operationKey })
  return result
}

const provider = defineAgentProvider({
  catalog: { id: 'thread-terminal', label: 'Private Thread terminal', executable: process.execPath, expectedProcess: 'node',
    promptDelivery: 'positional-argv', readySignal: { kind: 'foreground-process', expectedProcess: 'node' },
    hookStrategy: { kind: 'none' }, resumeStrategy: { kind: 'provider-native', locator: 'session-id' }, acpStrategy: { kind: 'none' },
    capabilities: { terminal: true, timeline: 'unavailable', permission: 'none', providerResume: true, replyCorrelation: 'none',
      promptExecution: { immediate: 'terminal-submit' } } },
  buildArgs: (_prompt, args) => [...args],
  buildResumeArgs: (native, _path, prompt) => [join(import.meta.dirname, 'mote-thread-terminal.mjs'), witness, native, ...(prompt ? [prompt] : [])],
  hook: { rules: [] }
})
const store = new AgentMuxFileAgentSessionStore(process.env.AGENTMUX_AGENT_SESSION_STORE)
const spatialState = new AgentMuxSpatialStateStore(join(state, 'spatial.json'))
if (phase) await spatialState.commit({ expectedRevision: 0,
  graph: { spaces: [], zones: [], tabs: [], regions: [], bindings: [], layouts: {}, tabLayouts: {}, resources: {} } })
const mainInput = {
  async readCurrentMoteMain(target) {
    const sessionId = existsSync(join(state, 'switched')) ? 'replacement' : 'primary'
    return { target, identity: { hostId: 'local', moteId: target.spaceId }, status: 'ready', roleRevision: sessionId,
      documentRevision: sessionId, issue: null, resource: null, current: { hostId: 'local', sessionId,
        displayWorkspaceId: '__scratch__', groupId: 'group', tabId: 'tab-' + sessionId, regionId: 'region-' + sessionId } }
  },
  async assertCurrent(snapshot) { assert.deepEqual(await mainInput.readCurrentMoteMain(snapshot.target), snapshot) }
}
process.stderr.write(`Opening private ${phase ?? 'restart'} owner\n`)
const moteDialogue = createHostMoteDialogue({ main: mainInput, spatial: spatialState,
  store: new MoteDialogueStore(join(state, 'dialogue.sqlite')), clientForHost(hostId) {
    assert.equal(hostId, 'local')
    return owner.client
  } })
const owner = await startHeadlessAgentMux({ store, automaticBackups: false, providers: [provider],
  socketPath: join(process.env.AGENTMUX_RUNTIME_DIRECTORY, 'thread.sock'),
  service: { spatialState, moteDialogue, moteQuickPreferences: { async read({ target }) {
    const main = await mainInput.readCurrentMoteMain(target)
    return { kind: 'quick', status: 'ready', defaults: { conversation: main.current }, source: { resource: target.expectedResource,
      result: { status: 'read', document: { revision: main.documentRevision } } } }
  } } }
})
const { client } = owner, { kernel } = client
Object.defineProperty(client.hookServer, 'port', { value: 0 })
assert.equal(kernel.socketPath, join(process.env.AGENTMUX_RUNTIME_DIRECTORY, 'ctxmux.sock'))
assert.equal(client.agentMessageQueuePath(), process.env.AGENTMUX_MESSAGE_QUEUE_PATH)
process.stderr.write('Connecting private Runtime\n')
await client.connect()
process.stderr.write('Checking original Main\n')
if (phase) {
  assert(!existsSync(seed))
  const ended = phase === 'start' || phase === 'route' || phase === 'admission'
  creating = true
  const session = await client.createAgent({ agentSessionId: 'primary', createOperationId: 'seed-main',
    providerId: provider.id, executorId: provider.id, workspacePath: state, injectAgentMuxGuide: false,
    commandOverride: process.execPath, args: ended ? ['-e', 'process.exit(0)'] : [carrier], env: { AGENTMUX_TEST_INPUT_WITNESS: witness } })
  creating = false
  if (ended) while ((await kernel.status(session.run.runId)).state.type === 'running') await yieldTurn()
  const stored = await store.readMetadata(session.agentSessionId)
  await store.compareAndSwapMetadata(stored, { ...stored,
    nativeHandle: { kind: 'provider', providerId: provider.id, sessionId: 'original-native' } })
  await client.registry.load('local')
  writeFileSync(seed, JSON.stringify({ agentSessionId: session.agentSessionId, run: session.run }))
} else {
  const original = JSON.parse(readFileSync(seed, 'utf8'))
  assert(await store.readMetadata(original.agentSessionId))
}
process.stdout.write(JSON.stringify({ owner: owner.ownerIdentity(), socketPath: owner.socketPath }) + '\n')
process.once('SIGTERM', () => { void owner.stop() })
