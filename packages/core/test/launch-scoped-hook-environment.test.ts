import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import type { RunSpec } from '@ctxmux/sdk'
import { AgentMuxError } from '../src/errors.js'
import { AgentMuxClient } from '../src/client.js'
import { agentLifecycleOperationIdentity } from '../src/agent-session-identity.js'
import * as managedRuntime from '../src/managed-hook-runtime.js'
import { CtxmuxRunAdapter, type CtxmuxAdapterRun } from '../src/ctxmux-run-adapter.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { retiredReopenFixture } from './fixtures/retired-reopen.js'
import type { AgentMuxClientEvent } from '../src/types.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function inheritedScope() {
  vi.stubEnv('AGENTMUX_HOOK_LAUNCH_SCOPED', '1')
  vi.stubEnv('AGENTMUX_HOOK_NODE', '/another-core/node')
  vi.stubEnv('AGENTMUX_HOOK_RUNNER', '/another-core/agentmux-hook.js')
}

/** Keep Core and the adapter's environment merge; replace only the frozen Runtime dispatch. */
function captureStart(adapter: CtxmuxRunAdapter, run: (id: string) => CtxmuxAdapterRun) {
  vi.spyOn(adapter, 'creationRuntimeIdentity').mockReturnValue({
    runtimeId: 'fixture-runtime', instanceId: 'fixture-runtime', buildIdentity: 'fixture', protocolVersion: 21
  })
  const starts: RunSpec[] = []
  const startPrepared = vi.spyOn(adapter, 'startPrepared').mockImplementation(async (request, operationKey) => {
    starts.push(request)
    return { ...run(`launch-scope-run-${starts.length}`), lifecycleOperationId: operationKey }
  })
  return { starts, startPrepared }
}

function failInstallation(client: AgentMuxClient) {
  return vi.spyOn((client as any).hookInstaller, 'ensure').mockRejectedValueOnce(
    new AgentMuxError('Private plugin directory cannot be written.', 'HOOK_TARGET_UNPARSEABLE'))
}

async function launchFixture(ids = ['original']) {
  const f = await rpcOwnerFixture(ids, undefined, () => ({
    providerId: 'claude', executorId: 'claude',
    nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'private-native' }
  }))
  cleanup.push(f.close)
  const client = f.client, inner = client as any
  inner.hookServer.isRunning = () => true
  inner.hookServer.createBinding = (_agent: string, _provider: string, bindingId: string) => ({ bindingId, endpoint: {
    url: 'http://127.0.0.1:0/hook', token: 'private-scope-token' }, bindRun: async () => {}, close: async () => {} })
  inner.ensureTerminalHandshakeOrDegrade = async (session: unknown) => session
  vi.spyOn(inner, 'probePreparedAgent').mockResolvedValue({ providerId: 'claude', executable: 'claude', installed: true,
    capabilities: client.providers.get('claude').catalog.capabilities })
  inner.kernel.status.mockImplementation(async (id: string) => id === 'run-original'
    ? { ...f.run(id), state: { type: 'exited', code: 0, signal: null } } : f.run(id))
  const adapter = inner.kernel as CtxmuxRunAdapter
  const { starts, startPrepared } = captureStart(adapter, f.run)
  const create = (id = 'fresh') => client.createAgent({ providerId: 'claude', executorId: 'claude', workspacePath: f.root,
    injectAgentMuxGuide: false, agentSessionId: id, createOperationId: `create-${id}` })
  const resume = () => client.resumeAgent({ agentSessionId: 'original', operationId: 'resume-original', prompt: 'continue' })
  return { client, store: f.store, run: f.run, inner, adapter, create, resume, starts, startPrepared }
}

async function hookReferenceFixture() {
  const { client, store, inner, adapter, create, startPrepared } = await launchFixture([])
  vi.spyOn(adapter, 'prepareStop').mockImplementation(async (runId, operationKey = randomUUID()) =>
    ({ runId, operationKey, daemonInstance: adapter.creationRuntimeIdentity().instanceId }))
  const launch = async (id: string) => {
    const session = await create(id)
    const [request, key, runtime] = startPrepared.mock.calls.at(-1)!
    const node = request.env.AGENTMUX_HOOK_NODE!
    expect(node).toContain('/hook-runtime/interpreters/managed-')
    const transport = new CtxmuxRunAdapter()
    Object.assign(transport, { client: { status: async (id: string) => ({
      id, spec: request, current_size: request.initial_size, pid: null, backend: { type: 'native' },
      state: { type: 'exited', code: 0, signal: null }, latest_output_bytes: 0, first_available_byte: 0,
      applied_input_bytes: 0, native_service: null
    }) } })
    const exited = await transport.status(session.run.runId)
    expect(exited).toMatchObject({ lifecycleOperationId: key, managedHookNode: node })
    const retained = (env: Record<string, string> = {}) => {
      const createOperationId = env.AGENTMUX_LIFECYCLE_OPERATION_ID ?? key
      return { runtime: runtime!, run: exited, prepared: { createOperationId, workspacePath: session.workspacePath,
        launch: JSON.stringify({ createOperationId, request: { ...request, env: { ...request.env, ...env } } }) } }
    }
    const stop = () => client.stopAgent(id, session.run, { operationId: `stop-${id}` })
    return { key, node, references: join(dirname(node), 'references'), exited, retained, stop }
  }
  const retire = async (id: string) => {
    const original = await launch(id)
    vi.mocked(adapter.status).mockRejectedValueOnce(new AgentMuxError('Run unavailable', 'CTXMUX_run_not_found'))
    expect((await original.stop()).runtime.observed).toBe('not-found')
    expect((await store.readRetiredAgentSession(id))?.nativeCreationKeys?.keys).toContain(original.key)
    return original
  }
  const inspect = vi.spyOn(adapter, 'inspectRetainedStart').mockResolvedValue(null)
  const list = vi.spyOn(adapter, 'list').mockResolvedValue([])
  const reclaim = vi.spyOn(managedRuntime, 'reclaimManagedHookInterpreters')
  const reconnect = async () => {
    inspect.mockClear()
    list.mockClear()
    reclaim.mockClear()
    client.disconnect()
    await client.connect()
    for (const [, scope] of list.mock.calls) expect((await scope?.targets)?.runIds).toEqual(new Set())
    expect(reclaim).toHaveBeenCalledOnce()
    await reclaim.mock.results[0]!.value
    return inspect.mock.calls.map(([key]) => key).sort()
  }
  return { launch, retire, reconnect, inspect, adapter, inner }
}

describe('public Agent lifecycle carries launch-scoped Hook environment to Runtime', () => {
  it.each(['create', 'resume'] as const)('%s releases only its new Hook reference when prepareStart fails', async operation => {
    const f = await launchFixture()
    await f.create('peer')
    const nodePath = f.starts[0]!.env.AGENTMUX_HOOK_NODE!
    const references = join(dirname(nodePath), 'references')
    const peer = await readdir(references)
    expect(peer).toHaveLength(1)
    const prepare = vi.spyOn(f.adapter, 'prepareStart').mockImplementationOnce(() => { throw new Error('invalid launch') })
    await expect(f[operation]()).rejects.toThrow('invalid launch')
    expect(prepare).toHaveBeenCalledOnce()
    expect(prepare.mock.calls[0]![0].env?.AGENTMUX_HOOK_NODE).toBe(nodePath)
    expect(f.startPrepared).toHaveBeenCalledTimes(1)
    expect(await readdir(references)).toEqual(peer)
    await expect(lstat(nodePath)).resolves.toBeDefined()
  })

  it.each(['create', 'resume'] as const)('%s keeps a prior admission of the same operation after a preparation failure', async operation => {
    const f = await launchFixture()
    const operationId = operation === 'create' ? agentLifecycleOperationIdentity('create', 'fresh', 'create-fresh')
      : agentLifecycleOperationIdentity('resume', 'original', 'resume-original')
    const prior = await managedRuntime.prepareManagedHookRuntime(f.inner.hookInstaller.stateDirectory, undefined,
      { runtimeId: 'fixture-runtime', operationId })
    const references = join(dirname(prior.nodePath), 'references')
    const markers = await readdir(references)
    expect(markers).toHaveLength(1)
    const prepare = vi.spyOn(f.adapter, 'prepareStart').mockImplementationOnce(() => { throw new Error('invalid launch') })
    await expect(f[operation]()).rejects.toThrow('invalid launch')
    expect(prepare.mock.calls[0]![0].env?.AGENTMUX_HOOK_NODE).toBe(prior.nodePath)
    expect(f.startPrepared).not.toHaveBeenCalled()
    expect(await readdir(references)).toEqual(markers)
  })

  it.each(['create', 'resume'] as const)('%s keeps its carrier if the Store loses the frozen launch acknowledgement', async operation => {
    const f = await launchFixture()
    const method = operation === 'create' ? 'prepareCreate' : 'prepareResume'
    const save = f.inner.registry[method].bind(f.inner.registry)
    const prepare = vi.spyOn(f.adapter, 'prepareStart')
    vi.spyOn(f.inner.registry, method).mockImplementationOnce(async (...args: unknown[]) => {
      await save(...args)
      throw new Error('lost launch acknowledgement')
    })
    await expect(f[operation]()).rejects.toThrow('lost launch acknowledgement')
    expect(f.startPrepared).not.toHaveBeenCalled()
    const nodePath = prepare.mock.calls[0]![0].env!.AGENTMUX_HOOK_NODE!
    expect(await readdir(join(dirname(nodePath), 'references'))).toHaveLength(1)
    await expect(lstat(nodePath)).resolves.toBeDefined()
  })

  it('drops the new generation on a pure construction failure without retiring an older same-operation reference', async () => {
    const f = await launchFixture()
    const operationId = agentLifecycleOperationIdentity('create', 'fresh', 'create-fresh')
    const marker = createHash('sha256').update(JSON.stringify(['fixture-runtime', operationId])).digest('hex')
    const older = join(f.inner.hookInstaller.stateDirectory, 'hook-runtime', 'interpreters',
      `managed-${'0'.repeat(64)}-${randomUUID()}`, 'references', marker)
    await mkdir(older, { recursive: true })
    const original = f.adapter.prepareStart.bind(f.adapter)
    const prepare = vi.spyOn(f.adapter, 'prepareStart').mockImplementationOnce(input => {
      const request = original(input)
      vi.mocked(f.adapter.creationRuntimeIdentity).mockImplementationOnce(() => { throw new Error('identity unavailable') })
      return request
    })
    await expect(f.create()).rejects.toThrow('identity unavailable')
    expect(f.startPrepared).not.toHaveBeenCalled()
    const nodePath = prepare.mock.calls[0]![0].env!.AGENTMUX_HOOK_NODE!
    expect(nodePath).toContain('/hook-runtime/interpreters/managed-')
    await expect(lstat(dirname(nodePath))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(older)).resolves.toBeDefined()
  })

  it.each(['create', 'resume'] as const)('%s retains the exact carrier after an unacknowledged Start', async operation => {
    const f = await launchFixture()
    f.startPrepared.mockRejectedValueOnce(new Error('lost Start acknowledgement'))
    await expect(f[operation]()).rejects.toMatchObject({
      code: operation === 'create' ? 'AGENT_CREATION_UNCONFIRMED' : 'AGENT_RESUME_UNCONFIRMED'
    })
    expect(f.startPrepared).toHaveBeenCalledOnce()
    const nodePath = f.startPrepared.mock.calls[0]![0].env.AGENTMUX_HOOK_NODE!
    expect(await readdir(join(dirname(nodePath), 'references'))).toHaveLength(1)
    await expect(lstat(nodePath)).resolves.toBeDefined()
  })

  it('delivers a confirmed Hook after a staging cleanup warning even when a listener throws', async () => {
    const f = await launchFixture([])
    const events: AgentMuxClientEvent[] = []
    f.client.onEvent(event => { if (event.type === 'agent-error') throw new Error('Unrelated listener failed') })
    f.client.onEvent(event => events.push(event))
    const prepare = managedRuntime.prepareManagedHookRuntime
    const cleanupIssue = 'Unused private Hook staging directory could not be removed.'
    vi.spyOn(managedRuntime, 'prepareManagedHookRuntime').mockImplementationOnce(async (...args) =>
      ({ ...await prepare(...args), cleanupIssue }))
    await f.create()
    expect(events).toContainEqual(expect.objectContaining({ type: 'agent-error', agentSessionId: 'fresh',
      code: 'HOOK_RUNTIME_RECLAIM_UNCONFIRMED', message: cleanupIssue }))
    expect(f.starts[0]!.env.AGENTMUX_HOOK_LAUNCH_SCOPED).toBe('1')
    await expect(lstat(f.starts[0]!.env.AGENTMUX_HOOK_NODE!)).resolves.toBeDefined()
  })

  it('keeps a native Run available after runtime preparation fails, and retries preparation for the next Run', async () => {
    const f = await rpcOwnerFixture([]); cleanup.push(f.close)
    const client = f.client, inner = client as any
    inheritedScope()
    const events: AgentMuxClientEvent[] = []
    client.onEvent(event => events.push(event))
    inner.hookServer.isRunning = () => true
    inner.hookServer.createBinding = (_agent: string, _provider: string, bindingId: string) => ({ bindingId, endpoint: {
      url: 'http://127.0.0.1:0/hook', token: 'private-scope-token' }, bindRun: async () => {}, close: async () => {} })
    inner.ensureTerminalHandshakeOrDegrade = async (session: unknown) => session
    vi.spyOn(inner, 'probePreparedAgent').mockResolvedValue({ providerId: 'claude', executable: 'claude', installed: true,
      capabilities: client.providers.get('claude').catalog.capabilities })
    const prepare = vi.spyOn(managedRuntime, 'prepareManagedHookRuntime').mockRejectedValueOnce(
      new Error('The private Hook interpreter could not be published.'))
    const installation = vi.spyOn(inner.hookInstaller, 'ensure')
    const { starts } = captureStart(inner.kernel, f.run)
    const input = { providerId: 'claude', executorId: 'claude', workspacePath: f.root, injectAgentMuxGuide: false }
    const first = await client.createAgent({ ...input, agentSessionId: 'private-runtime-failed', createOperationId: 'private-runtime-failed-create' })
    expect(first.run).toEqual({ runId: 'launch-scope-run-1' })
    expect(installation).toHaveBeenCalledTimes(1)
    expect(starts[0]!.env).toMatchObject({ AGENTMUX_HOOK_LAUNCH_SCOPED: '0', AGENTMUX_HOOK_NODE: '', AGENTMUX_HOOK_RUNNER: '' })
    expect(events).toContainEqual(expect.objectContaining({ type: 'agent-error', code: 'HOOK_INSTALL_FAILED',
      message: expect.stringContaining('The Agent continues; status Hook delivery is unconfirmed.') }))
    const second = await client.createAgent({ ...input, agentSessionId: 'private-runtime-retry', createOperationId: 'private-runtime-retry-create' })
    expect(second.run).toEqual({ runId: 'launch-scope-run-2' })
    expect(prepare).toHaveBeenCalledTimes(2)
    expect(events.filter(event => event.type === 'agent-error' && event.code === 'HOOK_INSTALL_FAILED')).toHaveLength(1)
    expect(installation).toHaveBeenCalledTimes(2)
    expect(starts[1]!.env.AGENTMUX_HOOK_LAUNCH_SCOPED).toBe('1')
    expect(starts[1]!.env.AGENTMUX_HOOK_RUNNER).toContain('/hook-runtime/workers/')
  })

  it.each([
    { providerId: 'claude', failed: false, scope: '1' },
    { providerId: 'claude', failed: true, scope: '0' },
    { providerId: 'traex', failed: false, scope: '0' },
    { providerId: 'codex', failed: false, scope: '1' },
    { providerId: 'codex', failed: false, scope: '0', args: ['-c', 'hooks.Stop=42'] }
  ])('create $providerId with install failure=$failed reaches the adapter with scope=$scope', async ({ providerId, failed, scope, ...testCase }) => {
    const f = await rpcOwnerFixture([]); cleanup.push(f.close)
    const client = f.client, inner = client as any
    inheritedScope()
    const events: AgentMuxClientEvent[] = []
    client.onEvent(event => events.push(event))
    inner.hookServer.isRunning = () => true
    inner.hookServer.createBinding = (_agent: string, _provider: string, bindingId: string) => ({ bindingId, endpoint: {
      url: 'http://127.0.0.1:0/hook', token: 'private-scope-token' }, bindRun: async () => {}, close: async () => {} })
    inner.ensureTerminalHandshakeOrDegrade = async (session: unknown) => session
    vi.spyOn(inner, 'probePreparedAgent').mockResolvedValue({ providerId, executable: providerId, installed: true,
      capabilities: client.providers.get(providerId).catalog.capabilities })
    if (failed) failInstallation(client)
    const { starts } = captureStart(inner.kernel, f.run)
    const created = await client.createAgent({ agentSessionId: 'private-scope-agent', createOperationId: 'private-scope-create',
      providerId, executorId: providerId, workspacePath: f.root, injectAgentMuxGuide: false, ...('args' in testCase ? { args: testCase.args } : {}) })
    expect(created.run).toEqual({ runId: 'launch-scope-run-1' })
    expect(starts).toHaveLength(1)
    if (scope === '1') expect(events.filter(event => event.type === 'agent-error' && event.code === 'HOOK_INSTALL_FAILED')).toEqual([])
    expect(starts[0]!.env.AGENTMUX_HOOK_LAUNCH_SCOPED).toBe(scope)
    if (scope === '1') {
      expect(starts[0]!.env.AGENTMUX_HOOK_NODE).toContain('/hook-runtime/interpreters/')
      expect(starts[0]!.env.AGENTMUX_HOOK_RUNNER).toContain('/hook-runtime/workers/')
      expect(starts[0]!.env.AGENTMUX_HOOK_RUNNER).not.toBe('/another-core/agentmux-hook.js')
    }
    if (scope === '0') expect(starts[0]!.env).toMatchObject({ AGENTMUX_HOOK_NODE: '', AGENTMUX_HOOK_RUNNER: '' })
    if ('args' in testCase) expect(events).toContainEqual(expect.objectContaining({ type: 'agent-error', code: 'HOOK_LAUNCH_CONFIGURATION_UNCONFIRMED' }))
    if (failed) expect(events).toContainEqual(expect.objectContaining({ type: 'agent-error',
      code: 'HOOK_TARGET_UNPARSEABLE', message: expect.stringContaining('The Agent continues') }))
    else expect(events.filter(event => event.type === 'agent-error' && event.code === 'HOOK_TARGET_UNPARSEABLE')).toEqual([])
  })

  it('retains the launch carrier until Core observes both original Run exits', async () => {
    const f = await rpcOwnerFixture([]); cleanup.push(f.close)
    const client = f.client, inner = client as any
    inner.hookServer.isRunning = () => true
    inner.hookServer.createBinding = (_agent: string, _provider: string, bindingId: string) => ({ bindingId, endpoint: {
      url: 'http://127.0.0.1:0/hook', token: 'private-scope-token' }, bindRun: async () => {}, close: async () => {} })
    inner.ensureTerminalHandshakeOrDegrade = async (session: unknown) => session
    vi.spyOn(inner, 'probePreparedAgent').mockResolvedValue({ providerId: 'claude', executable: 'claude', installed: true,
      capabilities: client.providers.get('claude').catalog.capabilities })
    const { starts } = captureStart(inner.kernel, f.run)
    const input = { providerId: 'claude', executorId: 'claude', workspacePath: f.root, injectAgentMuxGuide: false }
    const a = await client.createAgent({ ...input, agentSessionId: 'carrier-a', createOperationId: 'carrier-create-a' })
    const b = await client.createAgent({ ...input, agentSessionId: 'carrier-b', createOperationId: 'carrier-create-b' })
    const path = starts[0]!.env.AGENTMUX_HOOK_NODE!
    expect(path).toContain('/hook-runtime/interpreters/managed-')
    expect(starts[1]!.env.AGENTMUX_HOOK_NODE).toEqual(path)
    const terminal = (id: string, index: number): CtxmuxAdapterRun => ({
      ...f.run(id), lifecycleOperationId: starts[index]!.env.AGENTMUX_LIFECYCLE_OPERATION_ID!, managedHookNode: path,
      state: { type: 'exited', code: 0, signal: null }
    })
    const reclaim = vi.spyOn(managedRuntime, 'reclaimManagedHookInterpreters')
    const first = terminal(a.run.runId, 0), second = terminal(b.run.runId, 1)
    inner.kernel.status.mockImplementation(async (id: string) => id === first.runId ? first : f.run(id))
    inner.acceptKernelEvent({ type: 'exit', runId: first.runId, state: first.state, observedAt: Date.now() })
    await vi.waitFor(() => expect(reclaim.mock.calls.some(([, uses]) => uses.some(use => use.operationId === first.lifecycleOperationId))).toBe(true))
    await expect(lstat(path)).resolves.toBeDefined()
    inner.backfillEndedRuns([second])
    await vi.waitFor(async () => { await expect(lstat(path)).rejects.toMatchObject({ code: 'ENOENT' }) })
    expect(client.agentSession(a.agentSessionId).run).toEqual(a.run)
    expect(client.agentSession(b.agentSessionId).run).toEqual(b.run)
  })

  it('reclaims a retired launch on reconnect only with its exact exited Start and interpreter generation', async () => {
    const { retire, reconnect, inspect, inner } = await hookReferenceFixture()
    const original = await retire('offline')
    const markers = await readdir(original.references)
    expect(markers).toHaveLength(1)
    const parent = dirname(dirname(original.node))
    const other = join(parent, `managed-${'0'.repeat(64)}-${randomUUID()}`, 'references', markers[0]!)
    await mkdir(other, { recursive: true })
    const proof = original.retained()
    for (const result of [null, { ...proof, runtime: { ...proof.runtime, runtimeId: 'other-runtime' } },
      { ...proof, run: { ...proof.run, lifecycleOperationId: 'other-operation' } },
      original.retained({ AGENTMUX_LIFECYCLE_OPERATION_ID: 'other-operation' }),
      original.retained({ AGENTMUX_AGENT_SESSION_ID: 'other-session' }),
      original.retained({ AGENTMUX_HOOK_NODE: join(parent, 'other-generation', 'node') }),
      { ...proof, run: { ...proof.run, state: { type: 'running' as const } } },
      { ...proof, run: { ...proof.run, state: { type: 'interrupted' as const, reason: 'daemon_restart' } } }]) {
      inspect.mockResolvedValue(result)
      expect(await reconnect()).toEqual([original.key])
      expect(existsSync(join(original.references, markers[0]!))).toBe(true)
    }
    inspect.mockResolvedValue(proof)
    inner.hookRestorations.set(proof.run.runId, { pending: Promise.resolve() })
    expect(await reconnect()).toEqual([original.key])
    expect(existsSync(join(original.references, markers[0]!))).toBe(true)
    inner.hookRestorations.delete(proof.run.runId)
    expect(await reconnect()).toEqual([original.key])
    await expect(lstat(dirname(original.node))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(existsSync(other)).toBe(true)
  })

  it('retains an unknown creation until the original Start fence is committed', async () => {
    const { client, store, adapter, startPrepared, create } = await launchFixture([])
    startPrepared.mockRejectedValueOnce(new AgentMuxError('Start is unknown', 'CONTROL_UNAVAILABLE', undefined,
      { disposition: 'unknown', confirmedInputBytes: null }))
    vi.spyOn(adapter, 'inspectPreparedStart').mockResolvedValue(null)
    await expect(create('fenced')).rejects.toMatchObject({ code: 'AGENT_CREATION_UNCONFIRMED' })
    const [request, key, runtime] = startPrepared.mock.calls[0]!
    const node = request.env.AGENTMUX_HOOK_NODE!
    const control = { createOperationId: 'create-fenced', agentSessionId: 'fenced', operationId: 'seal-original' }
    const observe = vi.spyOn(adapter, 'observePreparedStartRetirement').mockRejectedValueOnce(new Error('missing fence'))
    await expect(client.resolveAgentCreation(control)).rejects.toThrow('missing fence')
    await expect(lstat(node)).resolves.toBeDefined()
    observe.mockResolvedValue({ runtime: runtime!, outcome: 'retired' })
    await client.resolveAgentCreation(control)
    expect((await store.loadClosedCreation('fenced'))?.creationResolution?.receipt).toMatchObject({
      outcome: 'fenced', originalCreationKey: key, runtimeId: runtime!.runtimeId
    })
    await vi.waitFor(() => expect(existsSync(node)).toBe(false))
    expect(startPrepared).toHaveBeenCalledOnce()
  })

  it('rechecks only unresolved launch keys when retired Runs shared an interpreter', async () => {
    const { retire, reconnect, inspect } = await hookReferenceFixture()
    const first = await retire('first'), second = await retire('second')
    expect(second.node).toBe(first.node)
    expect(await readdir(first.references)).toHaveLength(2)
    inspect.mockImplementation(async key => key === first.key ? first.retained() : null)
    expect(await reconnect()).toEqual([first.key, second.key].sort())
    expect(await readdir(second.references)).toHaveLength(1)
    await expect(lstat(second.node)).resolves.toBeDefined()
    inspect.mockResolvedValue(second.retained())
    expect(await reconnect()).toEqual([second.key])
    await expect(lstat(second.node)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await reconnect()).toEqual([])
  })

  it('drains a live Stop before releasing its reference and preserves a concurrent launch in the same generation', async () => {
    const { launch, adapter, inner } = await hookReferenceFixture()
    const first = await launch('stopping')
    const markers = await readdir(first.references)
    expect(markers).toHaveLength(1)
    let release!: () => void
    const drain = new Promise<void>(resolve => { release = resolve })
    const close = vi.spyOn(inner.hookBindings.get(first.exited.runId), 'close').mockReturnValue(drain)
    vi.mocked(adapter.status).mockResolvedValueOnce({ ...first.exited, state: { type: 'running' } })
    vi.mocked(adapter.stop).mockResolvedValueOnce({ disposition: 'graceful', run: first.exited })
    const stopping = first.stop()
    let receipt
    try {
      await vi.waitFor(() => expect(close).toHaveBeenCalled())
      const peer = await launch('concurrent')
      expect(peer.node).toBe(first.node)
      expect(await readdir(first.references)).toHaveLength(2)
    } finally { release(); receipt = await stopping }
    expect(receipt.runtime).toEqual({ observed: 'running', stop: 'graceful' })
    await vi.waitFor(async () => {
      const remaining = await readdir(first.references)
      expect(remaining).toHaveLength(1)
      expect(remaining).not.toContain(markers[0])
    })
    await expect(lstat(first.node)).resolves.toBeDefined()
  })

  it.each([false, true])('reopen preserves the original Claude identity and starts with installation failed=%s', async failed => {
    const f = await retiredReopenFixture('claude'); cleanup.push(f.close)
    inheritedScope()
    // The shared fixture skips Hook setup for unrelated reopen cases; this case exercises the owner.
    ;(f.client as any).ensureManagedHooks.mockRestore()
    if (failed) failInstallation(f.client)
    // Its ordinary fixtures replace start itself. Restore production start/prepareStart and capture
    // only the frozen dispatch, so inherited environment and explicit Run values meet at the adapter.
    f.inner.kernel.start = CtxmuxRunAdapter.prototype.start.bind(f.inner.kernel as unknown as CtxmuxRunAdapter)
    const { starts } = captureStart(f.inner.kernel as unknown as CtxmuxRunAdapter, id => f.run(id))
    const reopened = await f.client.reopenAgent(f.input)
    expect(reopened.agentSessionId).toBe(f.old.agentSessionId)
    expect(reopened.nativeHandle).toEqual(f.old.nativeHandle)
    expect(reopened.run).toEqual({ runId: 'launch-scope-run-1' })
    expect(starts).toHaveLength(1)
    expect(starts[0]!.env.AGENTMUX_HOOK_LAUNCH_SCOPED).toBe(failed ? '0' : '1')
    if (failed) expect(starts[0]!.env).toMatchObject({ AGENTMUX_HOOK_NODE: '', AGENTMUX_HOOK_RUNNER: '' })
    else {
      expect(starts[0]!.env.AGENTMUX_HOOK_RUNNER).toContain('/hook-runtime/workers/')
      expect(starts[0]!.env.AGENTMUX_HOOK_NODE).toContain('/hook-runtime/interpreters/')
    }
    expect(starts[0]!.env.AGENTMUX_AGENT_SESSION_ID).toBe(f.old.agentSessionId)
    expect(starts[0]!.args).toContain('--plugin-dir')
    expect(f.stops).toEqual([])
    if (failed) expect(f.events).toContainEqual(expect.objectContaining({ type: 'agent-error', code: 'HOOK_TARGET_UNPARSEABLE' }))
  })
})
