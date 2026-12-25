import { fixturePath } from './helpers/fixture-values.js'
import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { activateRuntime, type CtxmuxClient, type RuntimeActivation, type RunId } from '@ctxmux/sdk'
import { AgentMuxError } from '../src/errors.js'
import type { CtxmuxRunAdapter } from '../src/ctxmux-run-adapter.js'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import { hostedTestOwner } from './helpers/hosted-runtime-port.js'
import { AgentMuxFileAgentSessionStore, AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import type { AgentMuxClientEvent, AgentMuxStoredAgentSession } from '../src/types.js'

it('cold public terminal removal preserves both current and retired Agent bindings from an exited Core owner',async()=>{
  const directory = await mkdtemp(fixturePath('tmp/amx-cold-remove-'))
  const storePath = join(directory, 'sessions')
  const session:AgentMuxStoredAgentSession={kind:'agent',agentSessionId:'semantic-guard',providerId:'codex',executorId:'codex',hostId:'local',
    workspacePath:fixturePath("private/toolkit-remove"),run:{runId:'current-agent'},retiredRuns:[{runId:'retired-agent'}],
    hookBindingId:'binding',hookToken:'token',createdAt:1,updatedAt:1}
  const store = new AgentMuxFileAgentSessionStore(storePath)
  const client = new AgentMuxClient({ store }), inner = client as unknown as {
    connected: boolean; kernel: { remove(id: string): Promise<void>; isConnected(): boolean }
  }
  inner.connected = true
  const remove=vi.spyOn(inner.kernel,'remove').mockResolvedValue(undefined)
  const connected=vi.spyOn(inner.kernel,'isConnected').mockReturnValue(true)
  try {
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
      const { AgentMuxFileAgentSessionStore } = await import(process.argv[1])
      await new AgentMuxFileAgentSessionStore(process.argv[2]).compareAndSwap(null, JSON.parse(process.argv[3]))
    `, new URL('../dist/agent-session-store.js', import.meta.url).href, storePath, JSON.stringify(session)])
    const codes=[]
    for(const runId of ['current-agent','retired-agent']) {
      codes.push(await client.removeTerminal({runId}).then(()=>null,error=>error.code))
    }
    expect(codes).toEqual(['RUN_KIND_MISMATCH','RUN_KIND_MISMATCH'])
    expect(remove).not.toHaveBeenCalled();expect(await store.load()).toEqual([session])
    await expect(client.removeTerminal({runId:'actual-terminal'})).resolves.toBeUndefined()
    expect(remove.mock.calls).toEqual([['actual-terminal']])
  } finally {remove.mockRestore();connected.mockRestore();await client.dispose();await rm(directory,{recursive:true,force:true})}
})

it('successful terminal retirement releases only its exact metadata while failed removal preserves authoritative facts',async()=>{
  const client=new AgentMuxClient({store:new AgentMuxMemoryAgentSessionStore()})
  const inner=client as unknown as {connected:boolean;kernel:{remove(id:string):Promise<void>;isConnected():boolean};
    runPids:Map<string,number>;endedRuns:Map<string,unknown>;stopRequestedRuns:Set<string>}
  inner.connected=true
  const connected=vi.spyOn(inner.kernel,'isConnected').mockReturnValue(true)
  const remove=vi.spyOn(inner.kernel,'remove').mockResolvedValue(undefined)
  inner.runPids.set('healthy-agent',7);inner.endedRuns.set('retired-agent',{kind:'completed'})
  inner.stopRequestedRuns.add('healthy-agent')
  try {
    for(let n=0;n<10;n++) {
      const id='terminal-'+n
      inner.runPids.set(id,100+n);inner.endedRuns.set(id,{kind:'user-stopped'});inner.stopRequestedRuns.add(id)
      await expect(client.removeTerminal({runId:id})).resolves.toBeUndefined()
      expect([...inner.runPids]).toEqual([['healthy-agent',7]])
      expect([...inner.endedRuns]).toEqual([['retired-agent',{kind:'completed'}]])
      expect([...inner.stopRequestedRuns]).toEqual(['healthy-agent'])
    }
    inner.runPids.set('pinned',20);inner.endedRuns.set('pinned',{kind:'user-stopped'});inner.stopRequestedRuns.add('pinned')
    remove.mockRejectedValueOnce(Object.assign(new Error('Run pinned'),{code:'CTXMUX_backend_unavailable'}))
    await expect(client.removeTerminal({runId:'pinned'})).rejects.toMatchObject({code:'CTXMUX_backend_unavailable'})
    expect([...inner.runPids]).toEqual([['healthy-agent',7],['pinned',20]])
    expect([...inner.endedRuns]).toEqual([['retired-agent',{kind:'completed'}],['pinned',{kind:'user-stopped'}]])
    expect([...inner.stopRequestedRuns]).toEqual(['healthy-agent','pinned'])
    expect(remove.mock.calls).toHaveLength(11)
  } finally {remove.mockRestore();connected.mockRestore();await client.dispose()}
})

// Actual SDK snapshots are only held after the original owner has produced them.
// The fence must not replace Runtime facts or retain a second removed-Run registry.
async function terminalRuntime(run: (client: AgentMuxClient, sdk: CtxmuxClient, directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(fixturePath("tmp/amx-terminal-remove-"))
  let activation: RuntimeActivation | undefined, client: AgentMuxClient | undefined
  try {
    const runtime = join(directory, 'runtime'), state = join(directory, 'state')
    await mkdir(runtime, { mode: 0o700 }); await mkdir(join(state, 'ctxmux'), { recursive: true, mode: 0o700 })
    for (const key of Object.keys(process.env).filter(key => key.startsWith('AGENTMUX_'))) vi.stubEnv(key, undefined)
    for (const [key, value] of Object.entries({ AGENTMUX_RUNTIME_DIRECTORY: runtime, AGENTMUX_STATE_DIRECTORY: state,
      AGENTMUX_AGENT_SESSION_STORE: join(directory, 'sessions.json'), AGENTMUX_MESSAGE_QUEUE_PATH: join(directory, 'queue.ndjson') })) vi.stubEnv(key, value)
    activation = await activateRuntime({ executable: fileURLToPath(new URL('../vendor/ctxmux/darwin-arm64/bin/ctxmuxd', import.meta.url)),
      socketPath: join(runtime, 'ctxmux.sock'), stateDir: join(state, 'ctxmux'), timeoutMs: 5000,
      childDisposition: { mode: 'detached', stdout: 'ignore', stderr: 'pipe' } })
    expect(activation.spawned).toBe(true)
    client = new AgentMuxClient({ store: new AgentMuxMemoryAgentSessionStore() }); await client.connect()
    await run(client, activation.client, directory)
  } finally {
    await client?.dispose()
    if (activation) {
      for (const native of await activation.client.list()) {
        if (native.state.type === 'running') {
          await activation.client.stop(await activation.client.prepareStop(native.id))
          await vi.waitFor(async () => expect((await activation!.client.status(native.id)).state.type).not.toBe('running'))
        }
        await activation.client.remove(native.id)
      }
      await activation.dispose({ shutdown: true })
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); vi.unstubAllEnvs()
  }
}
type TerminalClient = {
  kernel: CtxmuxRunAdapter; runPids: Map<string, number | null>; endedRuns: Map<string, unknown>; stopRequestedRuns: Set<string>
  pendingRunSnapshots: Map<string | null, Set<Set<string>>>; republishLiveRunState(): Promise<void>
}
const metadata = (client: AgentMuxClient) => {
  const inner = client as unknown as TerminalClient
  return { runPids: [...inner.runPids], endedRuns: [...inner.endedRuns], stopRequestedRuns: [...inner.stopRequestedRuns] }
}
async function healthyTerminal(client: AgentMuxClient, directory: string) {
  return await client.createTerminal({ workspacePath: directory, command: process.execPath,
    args: ['-e', "process.stdout.write('READY\\n');process.stdin.on('data',data=>process.stdout.write('ACK:'+data))"] })
}
it.runIf(process.platform === 'darwin' && process.arch === 'arm64')('keeps cold Hosted terminal actions on raw Runs and reattaches the exact current Agent by Run', async () => {
  await terminalRuntime(async (creator, native, directory) => {
    const [active, prior, raw] = await Promise.all([healthyTerminal(creator, directory), healthyTerminal(creator, directory), healthyTerminal(creator, directory)])
    const path = join(directory, 'owned-sessions'), sid = 'private-current-agent'
    const session: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: sid, providerId: 'codex', executorId: 'codex',
      hostId: 'local', workspacePath: directory, run: { runId: active.runId }, retiredRuns: [{ runId: prior.runId }],
      hookBindingId: 'original-binding', hookToken: 'original-token', createdAt: 1, updatedAt: 1 }
    const pristine = new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(path) })
    try {
      await pristine.connectRuntime()
      expect(await pristine.writeTerminalBytes({ runId: raw.runId }, 'first-raw-key')).toMatchObject({ runId: raw.runId })
    } finally { await pristine.dispose() }
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
      const { AgentMuxFileAgentSessionStore } = await import(process.argv[1])
      await new AgentMuxFileAgentSessionStore(process.argv[2]).compareAndSwap(null, JSON.parse(process.argv[3]))
    `, new URL('../dist/agent-session-store.js', import.meta.url).href, path, JSON.stringify(session)])
    const store = new AgentMuxFileAgentSessionStore(path), cold = new AgentMuxClient({ store })
    const service = new AgentMuxHostedRuntimeService(cold, path, () => hostedTestOwner(cold))
    const server = new AgentMuxControlServer({ socketPath: join(directory, 'hosted.sock'), hostedRuntime: () => service })
    let peer: Awaited<ReturnType<typeof connectHostedAgentMux>> | undefined, rpc: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
    try {
      await cold.connectRuntime()
      expect(() => cold.agentSession(sid)).toThrow()
      await server.start()
      rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
      peer = await connectHostedAgentMux({ rpc, waitForReady: false })
      const owner = cold.runtimeIdentity().instanceId
      const wholeStore = vi.spyOn(store, 'load')
      const initial = await Promise.all([active, prior].map(run => native.status(run.runId as RunId)))
      for (const [index, run] of [active, prior].entries()) {
        const ref = { runId: run.runId }
        const expectedByte = initial[index]!.native_service!.input.completed_input_bytes
        await expect(peer.attachTerminal(run.runId), 'raw attach must retain the original Agent owner').rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
        const rawKey = await peer.writeTerminalBytes(ref, 'raw-key').then(() => 'accepted', error => error.code)
        expect(rawKey, 'a raw input channel cannot write an Agent Run').toBe('RUN_KIND_MISMATCH')
        await expect(peer.writeTerminal(ref, { ownerInstanceId: owner, expectedByte, operationId: 'private-durable-input', data: 'raw-operation' })).rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
        await expect(peer.resizeTerminal(ref, 120, 32)).rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
        await expect(peer.signalTerminal(ref, 'SIGINT')).rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
        await expect(peer.stopTerminal(ref)).rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
        expect(await native.status(run.runId as RunId)).toMatchObject({ state: { type: 'running' },
          native_service: { input: { completed_input_bytes: expectedByte, current_size: initial[index]!.native_service!.input.current_size } } })
      }
      const oldReplay = await peer.readRunReplay({ runId: prior.runId }).then(result => result.run.kind, error => error.code)
      expect(oldReplay, 'retired Run replay cannot be projected as an unowned terminal').toBe('STALE_AGENT_SESSION_BINDING')
      await expect(peer.refreshRunAttachment({ runId: prior.runId })).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION_BINDING' })
      expect((await peer.readRunReplay({ runId: active.runId })).run).toMatchObject({ runId: active.runId, kind: 'agent', agentSessionId: sid })
      expect((await peer.refreshRunAttachment({ runId: active.runId })).run).toMatchObject({ runId: active.runId, kind: 'agent', agentSessionId: sid })
      expect((await peer.reattachAgent(sid)).session.run.runId).toBe(active.runId)
      expect(await peer.resizeAgent(sid, { runId: active.runId }, 91, 27)).toMatchObject({ runId: active.runId, cols: 91, rows: 27 })
      expect(await peer.writeAgent({ agentSessionId: sid, expectedRun: { runId: active.runId }, data: 'agent-key', source: 'user' })).toMatchObject({ runId: active.runId })
      expect((await peer.attachTerminal(raw.runId)).run.kind).toBe('terminal')
      expect((await peer.readRunReplay({ runId: raw.runId })).run.kind).toBe('terminal')
      // Observe the real query without replacing the Store's ownership method.
      const prepared = vi.spyOn(DatabaseSync.prototype, 'prepare')
      try {
        await peer.writeTerminalBytes({ runId: raw.runId }, 'a')
        await peer.writeTerminalBytes({ runId: raw.runId }, 'b')
        expect(prepared.mock.calls.filter(([sql]) => sql.includes('FROM run_bindings WHERE run_id='))).toHaveLength(1)
      } finally { prepared.mockRestore() }
      expect(await peer.writeTerminalBytes({ runId: raw.runId }, 'raw-key')).toMatchObject({ runId: raw.runId })
      expect((await peer.resizeTerminal({ runId: raw.runId }, 88, 25)).cols).toBe(88)
      let live = ''
      const off = peer.onRunEvent(active.runId, event => {
        if (event.type === 'terminal-output') live += event.data
      }, { observeMessages: false })
      const lookup = vi.spyOn(store, 'readAgentRunOwner')
      lookup.mockRejectedValueOnce(new AgentMuxError('Temporary indexed read failure', 'AGENT_SESSION_STORE_READ_UNCONFIRMED'))
      expect((await peer.readRunReplay({ runId: active.runId })).run.agentSessionId).toBe(sid)
      lookup.mockRejectedValueOnce(new AgentMuxError('Temporary indexed read failure', 'AGENT_SESSION_STORE_READ_UNCONFIRMED'))
      vi.spyOn(store, 'readMetadata').mockRejectedValueOnce(new AgentMuxError('Temporary exact Session read failure', 'AGENT_SESSION_STORE_READ_UNCONFIRMED'))
      await expect(peer.readRunReplay({ runId: active.runId })).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_READ_UNCONFIRMED' })
      expect(await peer.writeAgent({ agentSessionId: sid, expectedRun: { runId: active.runId }, data: '\nhealthy-after-query\n', source: 'user' })).toMatchObject({ runId: active.runId })
      await vi.waitFor(() => expect(live).toContain('ACK:healthy-after-query'))
      off()
      expect((await peer.readRunReplay({ runId: active.runId })).run.agentSessionId).toBe(sid)
      const extension = Object.getOwnPropertyDescriptor(store, 'readAgentRunOwner')
      Object.defineProperty(store, 'readAgentRunOwner', { value: undefined, configurable: true, writable: true })
      const custom = new AgentMuxClient({ store })
      try {
        await custom.connectRuntime()
        await expect(custom.readRunReplay({ runId: active.runId })).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_READ_UNCONFIRMED' })
        expect((await custom.reattachAgent(sid)).session.run.runId).toBe(active.runId)
        expect((await custom.readRunReplay({ runId: active.runId })).run.agentSessionId).toBe(sid)
      } finally {
        await custom.dispose()
        if (extension) Object.defineProperty(store, 'readAgentRunOwner', extension)
        else Reflect.deleteProperty(store, 'readAgentRunOwner')
      }
      await peer.stopTerminal({ runId: raw.runId })
      expect((await native.status(raw.runId as RunId)).state.type).not.toBe('running')
      expect(wholeStore).not.toHaveBeenCalled()
    } finally { await peer?.dispose(); await rpc?.dispose(); await server.stop(); await service.dispose(); await cold.dispose() }
  })
})

async function assertHealthy(client: AgentMuxClient, sdk: CtxmuxClient, run: Awaited<ReturnType<typeof healthyTerminal>>) {
  const before = await sdk.status(run.runId as RunId)
  await client.writeTerminal({ runId: run.runId }, { ownerInstanceId: (await sdk.runtimeInfo()).daemonInstanceId,
    operationId: crypto.randomUUID(), expectedByte: before.applied_input_bytes!, data: 'after-remove\n' })
  await vi.waitFor(async () => expect((await client.readRunReplay({ runId: run.runId })).replay
    .map(chunk => Buffer.from(chunk.dataBytes).toString()).join('')).toContain('ACK:after-remove'))
  const after = await sdk.status(run.runId as RunId)
  expect({ runId: after.id, pid: after.pid, state: after.state }).toEqual({ runId: before.id, pid: before.pid, state: before.state })
}

describe.runIf(process.platform === 'darwin' && process.arch === 'arm64')('pending terminal snapshots across actual Runtime removal', () => {
  it('restores healthy Sessions while an original Run status is unavailable and retries only that Run', async () => {
    await terminalRuntime(async (writer, _sdk, directory) => {
      const store = new AgentMuxMemoryAgentSessionStore()
      const [healthy, uncertain] = await Promise.all([healthyTerminal(writer, directory), healthyTerminal(writer, directory)])
      for (const [id, run] of [['healthy', healthy!], ['uncertain', uncertain!]] as const) {
        await store.compareAndSwap(null, { kind: 'agent', agentSessionId: id, hostId: 'local', executorId: 'original',
          providerId: 'codex', workspacePath: directory, run: { runId: run.runId }, retiredRuns: [],
          hookBindingId: id + '-binding', hookToken: id + '-token', createdAt: 1, updatedAt: 1 })
      }
      const reader = new AgentMuxClient({ store })
      const inner = reader as unknown as { kernel: {client: CtxmuxClient}; recovery: { restore(sessions: AgentMuxStoredAgentSession[]): void };
        ensureTerminalHandshakeOrDegrade(): Promise<void> }
      const observations: AgentMuxClientEvent[] = []
      reader.onEvent(event => observations.push(event))
      try {
        Object.defineProperty((reader as any).hookServer, 'port', { value: 0 })
        await reader.connectRuntime()
        const client = inner.kernel.client, status = client.status.bind(client)
        let available = false
        const pointReads = vi.spyOn(client, 'status').mockImplementation(async (id, options) => {
          if (id === uncertain!.runId && !available) throw new Error('Original status unavailable')
          return await status(id, options)
        })
        // Generic fixture processes do not implement a Provider terminal handshake.
        vi.spyOn(inner, 'ensureTerminalHandshakeOrDegrade').mockResolvedValue(undefined)
        const restore = vi.spyOn(inner.recovery, 'restore')
        await reader.connect()
        expect(restore.mock.calls.flatMap(([members]) => members.map(member => member.agentSessionId))).toEqual(['healthy'])
        expect(reader.agentSession('uncertain').run.runId).toBe(uncertain!.runId)
        expect(observations).toContainEqual(expect.objectContaining({ type: 'agent-error', agentSessionId: 'uncertain',
          code: 'AGENT_RUN_OBSERVATION_UNCONFIRMED' }))
        expect((await reader.statusAgent('healthy')).run.runId).toBe(healthy!.runId)
        pointReads.mockClear()
        available = true
        await reader.refreshAgentSession('uncertain', { runId: uncertain!.runId })
        expect(pointReads.mock.calls.some(([id]) => id === healthy!.runId)).toBe(false)
        expect(restore.mock.calls.at(-1)?.[0].map(member => member.agentSessionId)).toEqual(['uncertain'])
      } finally { await reader.dispose() }
    })
  })

  it('lists raw terminal pages without reading unrelated Agent history', async () => {
    await terminalRuntime(async (client, _sdk, directory) => {
      const { store } = client as unknown as { store: AgentMuxMemoryAgentSessionStore }
      const ids = [(await healthyTerminal(client, directory)).runId, (await healthyTerminal(client, directory)).runId].sort()
      await store.compareAndSwap(null, { kind: 'agent', agentSessionId: 'original-agent', providerId: 'codex', executorId: 'codex',
        hostId: 'local', workspacePath: directory, run: { runId: ids[0]! }, retiredRuns: [], hookBindingId: 'binding', hookToken: 'token',
        createdAt: 1, updatedAt: 1 })
      const read = vi.spyOn(store, 'hasAgentRun')
      const directoryRead = vi.spyOn(store, 'loadRetiredAgentSessions').mockRejectedValue(new Error('Unrelated archive is unreadable'))
      const rpc = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client }] })
      const context = { transport: 'unix' as const, principal: { kind: 'user' as const, id: 'original-user' } }
      try {
        const first = await rpc.call('terminal.ls', { hostId: 'local', limit: 1 }, context)
        expect(first.items).toEqual([])
        expect(first.nextCursor?.afterRunId).toBe(ids[0])
        const second = await rpc.call('terminal.ls', { hostId: 'local', limit: 1, cursor: first.nextCursor! }, context)
        expect(second.items.map(item => item.run.runId)).toEqual([ids[1]])
        expect(read.mock.calls.map(([run]) => run.runId)).toEqual(ids)
        expect(directoryRead).not.toHaveBeenCalled()
      } finally { await rpc.dispose(); directoryRead.mockRestore() }
    })
  })
  it.each(['list', 'reconnect', 'replay', 'attach'] as const)('does not republish a removed Run from an earlier actual %s snapshot', async method => {
    await terminalRuntime(async (client, sdk, directory) => {
      const healthy = await healthyTerminal(client, directory), baseline = metadata(client)
      const ended = await client.createTerminal({ workspacePath: directory, command: process.execPath,
        args: ['-e', "process.stdout.write('ENDED')"] })
      await vi.waitFor(async () => expect((await sdk.status(ended.runId as RunId)).state.type).toBe('exited'))
      const inner = client as unknown as TerminalClient, kernel = inner.kernel
      let release!: () => void, entered!: () => void
      const held = new Promise<void>(resolve => { release = resolve }), captured = new Promise<void>(resolve => { entered = resolve })
      const hold = async <T>(read: () => Promise<T>): Promise<T> => { const actual = await read(); entered(); await held; return actual }
      const events: AgentMuxClientEvent[] = [], unsubscribe = client.onEvent(event => events.push(event))
      const originalList = kernel.list.bind(kernel), originalReplay = kernel.replay.bind(kernel), originalAttach = kernel.attach.bind(kernel)
      const spy = method === 'list' || method === 'reconnect' ? vi.spyOn(kernel, 'list').mockImplementation(() => hold(originalList)) :
        method === 'replay' ? vi.spyOn(kernel, 'replay').mockImplementation((...args) => hold(() => originalReplay(...args))) :
          vi.spyOn(kernel, 'attach').mockImplementation((...args) => hold(() => originalAttach(...args)))
      const pending = method === 'list' ? client.listRuns() : method === 'reconnect' ? inner.republishLiveRunState() :
        method === 'replay' ? client.readRunReplay({ runId: ended.runId }) : client.attachTerminal(ended.runId)
      void pending.catch(() => {})
      try {
        await captured; spy.mockRestore()
        await client.removeTerminal({ runId: ended.runId })
        expect((await sdk.list()).map(run => run.id)).not.toContain(ended.runId)
        expect(metadata(client)).toEqual(baseline)
        release()
        if (method === 'replay' || method === 'attach') await expect(pending).rejects.toMatchObject({ code: 'CTXMUX_run_not_found' })
        else {
          const projected = await pending
          if (method === 'list') expect(projected).toEqual([expect.objectContaining({ runId: healthy.runId, pid: healthy.pid })])
          else expect(events.filter(event => event.type === 'process-state').map(event => event.run.runId)).toEqual([healthy.runId])
        }
        expect(metadata(client)).toEqual(baseline)
        expect(inner.pendingRunSnapshots.size).toBe(0)
        await assertHealthy(client, sdk, healthy)
        expect((await client.listRuns()).map(run => run.runId)).toEqual([healthy.runId])
        expect(inner.pendingRunSnapshots.size).toBe(0)
      } finally { spy.mockRestore(); unsubscribe(); release(); await pending.catch(() => {}) }
    })
  }, 20000)

  it.each(['running', 'unknown'] as const)('preserves an actual healthy Run and pending reader when remove is %s', async failure => {
    await terminalRuntime(async (client, sdk, directory) => {
      const healthy = await healthyTerminal(client, directory), sibling = await healthyTerminal(client, directory)
      const baseline = metadata(client), inner = client as unknown as TerminalClient, original = inner.kernel.list.bind(inner.kernel)
      let release!: () => void, entered!: () => void
      const held = new Promise<void>(resolve => { release = resolve }), captured = new Promise<void>(resolve => { entered = resolve })
      const list = vi.spyOn(inner.kernel, 'list').mockImplementation(async () => { const actual = await original(); entered(); await held; return actual })
      const pending = client.listRuns(); void pending.catch(() => {})
      let restoreRemove: (() => void) | undefined
      try {
        await captured; list.mockRestore()
        if (failure === 'unknown') restoreRemove = vi.spyOn(inner.kernel, 'remove').mockRejectedValueOnce(new AgentMuxError('Removal receipt unavailable.', 'CTXMUX_DISCONNECTED')).mockRestore
        await expect(client.removeTerminal({ runId: healthy.runId })).rejects.toMatchObject({ code: failure === 'running' ? 'CTXMUX_invalid_run_state' : 'CTXMUX_DISCONNECTED' })
        expect(metadata(client)).toEqual(baseline)
        release()
        expect((await pending).map(run => run.runId).sort()).toEqual([healthy.runId, sibling.runId].sort())
        expect(metadata(client)).toEqual(baseline)
        expect(inner.pendingRunSnapshots.size).toBe(0)
        await assertHealthy(client, sdk, healthy); await assertHealthy(client, sdk, sibling)
        expect(inner.pendingRunSnapshots.size).toBe(0)
      } finally { restoreRemove?.(); list.mockRestore(); release(); await pending.catch(() => {}) }
    })
  }, 20000)
})
