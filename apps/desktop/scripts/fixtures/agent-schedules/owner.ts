import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { AgentMuxError, AgentMuxFileAgentSessionStore, defineAgentProvider, startHeadlessAgentMux, connectAgentMuxRpc, connectHostedAgentMux, type AgentMuxHostedRpcPort, type AgentMuxHostedRuntimeParameterMap } from '@agentmux/core'
import { AgentMuxControlServer } from '../../../../../packages/core/src/public-rpc-server.js'
import { ContinuousProgressLoopManager } from '../../../../host/src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../../../../host/src/continuous-progress-loop-store.js'
import { deliverContinuousProgress } from '../../../../host/src/continuous-progress-delivery.js'
import { createGoalRuntime } from '../../../../host/src/goal-runtime.js'
import { createMoteScheduleThreads } from '../../../../host/src/mote-schedule-threads.js'
import { readSchedulePlugins } from '../../../../host/src/schedule-plugins.js'
const state = process.env.AGENTMUX_STATE_DIRECTORY!, workspace = process.env.SCHEDULE_PROBE_WORKSPACE!
// This private process owns a small authenticated begin/finish protocol, not Codex's vetoable Stop callback.
const provider = defineAgentProvider({ catalog: { id: 'schedule-test', label: 'Schedule private test', executable: process.execPath,
  expectedProcess: 'node', promptDelivery: 'positional-argv', readySignal: { kind: 'foreground-process', expectedProcess: 'node' },
  hookStrategy: { kind: 'native', installation: 'unmanaged' }, resumeStrategy: { kind: 'none' }, acpStrategy: { kind: 'none' },
  capabilities: { terminal: true, timeline: 'complete-events', permission: 'none', providerResume: false, replyCorrelation: 'none' } },
  hook: { nativeHandle: { sessionIdKeys: ['session_id'] }, rules: [
    { events: ['begin'], state: 'working', lifecycleEvent: 'turn-start' },
    { events: ['finish'], state: 'done', lifecycleEvent: 'turn-end' }
  ] }, buildArgs: () => [process.env.SCHEDULE_PROBE_AGENT!] })
const store = new AgentMuxFileAgentSessionStore(join(state, 'sessions.json'))
// The same production semantic Host and finite borrowed SDK used by Desktop.
// Only one Core owns this Store/Run; Main is its ordinary transport consumer.
const host = await startHeadlessAgentMux({ providers: [provider], store, stateDirectory: state, socketPath: join(process.env.AGENTMUX_RUNTIME_DIRECTORY!, 'host.sock') })
const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: host.socketPath } })
const transport = rpc as unknown as AgentMuxHostedRpcPort
const port: AgentMuxHostedRpcPort = {
  call: async (method, params, options) => {
    if (method === 'runtime.invoke') {
      const { invocation } = params as AgentMuxHostedRuntimeParameterMap['runtime.invoke']
      await appendFile(join(state, 'hosted-invocations.ndjson'), JSON.stringify({ method: invocation.method, args: invocation.args.map(arg => arg && typeof arg === 'object' && 'caller' in arg ? { ...arg, caller: { ...(arg.caller as object), capability: '[redacted]' } } : arg) }) + '\n')
    }
    return await transport.call(method, params, options)
  },
  subscribe: transport.subscribe.bind(transport)
}
const client = await connectHostedAgentMux({ rpc: port, expectedStorePath: store.path })
let target: { hostId: string; agentSessionId: string; providerId: string; workspacePath: string }
try { target = JSON.parse(await readFile(join(state, 'target.json'), 'utf8')) }
catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  const session = await client.createAgent({ providerId: provider.id, executorId: provider.id, workspacePath: workspace, env: { SCHEDULE_PROBE_LOG: join(state, 'native-input.ndjson'),
    SCHEDULE_PROBE_COMMAND_DIR: join(state, 'actions'), SCHEDULE_PROBE_CLI: process.env.SCHEDULE_PROBE_CLI!, SCHEDULE_PROBE_ENDPOINT: 'unix:' + join(process.env.AGENTMUX_RUNTIME_DIRECTORY!, 'schedule.sock') }, createOperationId: 'private-create-agent', injectAgentMuxGuide: false })
  const deadline = Date.now() + 10000
  while ((await client.statusAgent(session.agentSessionId)).session.semanticStatus?.state !== 'done') { if (Date.now() > deadline) throw new Error('Private native Stop unavailable'); await new Promise(r => setTimeout(r, 20)) }
  target = { hostId: 'local', agentSessionId: session.agentSessionId, providerId: provider.id, workspacePath: workspace }
  await writeFile(join(state, 'target.json'), JSON.stringify(target))
}
// Use the same Host-owned runtime adapter as the production scheduler.
const runtime = createGoalRuntime({ clients: () => [{ hostId: 'local', client }], inputOccupied: async () => false,
  checkIn: async () => ({ known: false, reason: 'Private schedule fixture does not exercise quiet follow-up.' }) })
const readHistory = runtime.readHistory
const loops = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(state, 'loops.json')), async (...args) => {
  const outcome = await deliverContinuousProgress(runtime, ...args)
  if (process.env.SCHEDULE_PROBE_DROP_RECEIPT === '1') return 'unknown'
  return outcome
}, () => Number(process.env.SCHEDULE_PROBE_NOW), (loop, tickId, now, signal) => runtime.observeContinuousProgress(loop, tickId, now, signal), {
  saveFutureIntent: (loop, active, context) => runtime.saveFutureIntent(loop, active, context),
  authorizeFutureIntent: (target, context) => runtime.authorizeFutureIntent(target, context),
  ...(readHistory ? { readHistory: (...args: Parameters<typeof readHistory>) => {
    if (existsSync(join(state, 'history-unavailable')))
      throw new AgentMuxError('The original input history is temporarily unavailable.', 'CONTROL_UNAVAILABLE')
    return readHistory(...args)
  } } : {})
}, undefined, () => readSchedulePlugins(state))
if (process.env.SCHEDULE_PROBE_MOTE_THREADS === '1') {
  loops.setMoteWorkOwner({
    withRole: (_mote, commit) => commit(),
    owns: async (mote, caller) => mote.spaceId === 'private-mote' &&
      mote.expectedResource.workspacePath === workspace && caller.agentSessionId === target.agentSessionId,
    dispatch: async () => { throw new Error('This private fixture only routes internal Mote work.') },
    readHistory: async () => { throw new Error('This private fixture only reads internal Mote work.') }
  })
  loops.setMoteScheduleThreads(createMoteScheduleThreads({
    path: join(state, 'mote-schedule-threads.sqlite'),
    client: () => host.client,
    resource: async () => ({ path: workspace, executors: () => [provider.id] }),
    async launch(_work, operationId, executorId) {
      const agentSessionId = await client.resolveAgentCreationSessionId(operationId)
      const actions = join(state, 'actions', agentSessionId)
      await mkdir(actions, { recursive: true })
      const session = await client.createAgent({ agentSessionId, providerId: provider.id, executorId, workspacePath: workspace,
        createOperationId: operationId, injectAgentMuxGuide: false, env: { SCHEDULE_PROBE_LOG: join(state, 'native-input.ndjson'),
          SCHEDULE_PROBE_COMMAND_DIR: actions, SCHEDULE_PROBE_ISOLATED_AGENT: '1', SCHEDULE_PROBE_CLI: process.env.SCHEDULE_PROBE_CLI!,
          SCHEDULE_PROBE_ENDPOINT: 'unix:' + join(process.env.AGENTMUX_RUNTIME_DIRECTORY!, 'schedule.sock') } })
      return session.agentSessionId
    }
  }))
}
await loops.start()
const server = new AgentMuxControlServer({ socketPath: join(process.env.AGENTMUX_RUNTIME_DIRECTORY!, 'schedule.sock'), schedules: loops, coreClients: () => [{ hostId: 'local', client }] })
await server.start()
process.stdout.write(JSON.stringify({ pid: process.pid, target, socketPath: server.path, hostedOwner: client.runtimeOwnerIdentity(), borrowed: (client as object) !== host.client }) + '\n')
const shutdown = async () => { await loops.stop(); await server.stop(); await client.dispose(); await rpc.dispose(); await host.stop(); process.exit(0) }
process.once('SIGTERM', () => { void shutdown() }); process.once('SIGINT', () => { void shutdown() })
process.on('message', async message => {
  if (message && typeof message === 'object' && 'retire' in message && typeof message.retire === 'string') {
    const original = await client.inspectAgentCreation(message.retire)
    if (original.kind !== 'agent') throw new Error('Original private Thread not found')
    process.send?.({ stopped: await client.stopAgent(original.agentSessionId, original.run) })
  }
  if (message === 'check' || message && typeof message === 'object' && 'checkAt' in message && Number.isSafeInteger(message.checkAt)) {
    if (typeof message === 'object') process.env.SCHEDULE_PROBE_NOW = String(message.checkAt)
    await loops.check(Number(process.env.SCHEDULE_PROBE_NOW)); process.send?.({ checked: true, schedules: loops.list() })
  }
})
