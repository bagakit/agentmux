import { afterEach, expect, it, vi } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { nonSessionCreation } from './helpers/non-session-creation.js'
import { createMoteConversationStartFixture } from './helpers/mote-conversation-start-fixture.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { assertControlResultTarget, rpcControlRequest } from '../../../packages/core/src/rpc-business-codec.js'
import { AgentMuxSpatialStateStore } from '../../../packages/core/src/spatial-state.js'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client.js'
import { createHostSpatialAgentControl } from '../src/spatial-agent-control.js'

// The controlled Core client below runs from source. Match its error class at
// the Host boundary as in the packaged single Core instance.
vi.mock('@agentmux/core', async original => ({
  ...await original<typeof import('@agentmux/core')>(),
  AgentMuxError: (await import('../../../packages/core/src/errors.js')).AgentMuxError
}))

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0).reverse()) await close() })

async function fixture() {
  const f = await createMoteConversationStartFixture({ providerId: 'claude' }); cleanup.push(f.close)
  const runtime = { runtimeId: 'spatial-runtime', instanceId: 'spatial-instance', buildIdentity: 'controlled-runtime', protocolVersion: 1 }
  f.h.inner.kernel.creationRuntimeIdentity = () => runtime
  f.h.inner.kernel.startPrepared = vi.fn(async (request, operationKey) => f.h.inner.kernel.start({ ...request, operationKey }))
  f.h.inner.kernel.inspectPreparedStart = vi.fn(async () => null)
  f.h.inner.hookServer.createBinding = (_sessionId: string, _providerId: string, bindingId: string) => ({ bindingId, endpoint: { url: 'http://127.0.0.1:0', token: 't'.repeat(43) }, bindRun: async () => {}, close: async () => {} })
  return f
}

it.each(['prepared-agent-creation', 'closed-agent-creation'] as const)('public spatial inspection retains %s without settling or replaying its original creation', async kind => {
  const f = await fixture()
  const operationId = 'original-spatial-creation'
  const opened = await f.start(operationId, 'Original Query kept until binding')
  expect(opened.outcome, JSON.stringify(opened.issues)).toBe('opened')
  const session = await f.h.client.inspectAgentCreation(opened.agent!.agentSessionId)
  if (session.kind !== 'agent' || !session.creation) throw Error('The original fixture must create its exact Session')
  const before = await f.spatial.read(), starts = f.h.started.length, writes = f.h.inner.kernel.input.mock.calls.length
  const settle = vi.spyOn(f.spatial, 'settleAgentOpen')
  const pending = nonSessionCreation(kind, { ...session, createOperationId: operationId, runId: session.run.runId })
  const inspection = vi.spyOn(f.h.client, 'inspectAgentCreation').mockResolvedValue(pending)
  const result = await f.rpc.call('space.inspect', { target: { operationId } })
  expect(result.request?.report).toMatchObject({ outcome: 'unknown', agent: null,
    issues: [expect.objectContaining({ code: 'AGENT_CREATION_UNCONFIRMED' }), expect.objectContaining({
      code: kind === 'prepared-agent-creation' ? 'AGENT_OPEN_PREPARATION_RETAINED' : 'AGENT_OPEN_CLOSED_CREATION' })] })
  expect(settle).not.toHaveBeenCalled()
  expect(await f.spatial.read()).toEqual(before)
  expect(f.h.started).toHaveLength(starts); expect(f.h.inner.kernel.input).toHaveBeenCalledTimes(writes)
  expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
  inspection.mockRestore()
  const continued = await f.rpc.call('space.inspect', { target: { operationId } })
  expect(continued.request?.report).toMatchObject({ outcome: 'opened', agent: { agentSessionId: session.agentSessionId } })
  expect(settle).not.toHaveBeenCalled()
  expect(await f.spatial.read()).toEqual(before)
  expect(f.h.started).toHaveLength(starts); expect(f.h.inner.kernel.input).toHaveBeenCalledTimes(writes)
}, 45000)

it('opens and inspects a local spatial Agent while the signing key is unavailable', async () => {
  const f = await fixture()
  const signer = vi.spyOn(f.h.client, 'agentCreationAuthority').mockRejectedValue(Error('The signing key is unavailable'))
  const operationId = 'local-without-signing'
  const opened = await f.start(operationId, 'Original local input')
  expect(opened.outcome, JSON.stringify(opened.issues)).toBe('opened')
  const starts = f.h.started.length, writes = f.h.inner.kernel.input.mock.calls.length
  const inspected = await f.rpc.call('space.inspect', { target: { operationId } })
  expect(inspected.request?.report).toMatchObject({ outcome: 'opened', agent: { agentSessionId: opened.agent!.agentSessionId } })
  expect(f.h.started).toHaveLength(starts)
  expect(f.h.inner.kernel.input).toHaveBeenCalledTimes(writes)
  expect(signer).not.toHaveBeenCalled()
}, 45000)

it.each(['new-tab', 'split'] as const)('the public Source owns an exact Fork into a %s', async mode => {
  const f = await fixture()
  const opened = await f.start('fork-original-main')
  const source = await f.rpc.call('agent.inspect', { target: { kind: 'agent-session', agentSessionId: opened.agent!.agentSessionId } })
  const native = source.session.nativeHandle
  if (!opened.to || native?.kind !== 'provider') throw Error('Expected an actual source location and native witness')
  const { spaceId, zoneId, tabId, regionId, displayWorkspaceId, groupId } = opened.to
  const sourceRegion = { tabId, regionId, displayWorkspaceId, groupId }
  const destination = { spaceId: spaceId!, zoneId: zoneId!, displayWorkspaceId, groupId,
    ...(mode === 'split' ? { tabId, regionId, split: 'right' as const } : { newTab: true }) }
  const operationId = 'fork-the-original-parent'
  const request = { operationId, destination, focus: false, content: { kind: 'fork-agent' as const, ...(mode === 'split' ? { sourceRegion } : {}),
    source: { agentSessionId: source.session.agentSessionId, expectedRun: source.session.run, expectedNativeHandle: native } } }
  const stale = { ...request, operationId: 'fork-stale-parent', content: { ...request.content,
    source: { ...request.content.source, expectedRun: { runId: 'not-the-original-run' } } } }
  const starts = f.h.started.length
  await expect(f.rpc.call('agent.open', stale)).rejects.toMatchObject({ code: 'AGENT_FORK_SOURCE_CHANGED' })
  if (mode === 'split') await expect(f.rpc.call('agent.open', { ...request, operationId: 'fork-wrong-occurrence',
    content: { ...request.content, sourceRegion: { ...sourceRegion, regionId: 'old-region' } } })).rejects.toMatchObject({ code: 'AGENT_FORK_SOURCE_CHANGED' })
  expect(f.h.started).toHaveLength(starts)
  const result = mode === 'split' ? await f.rpc.call('agent.open', request) : await (async () => {
    const cli = await runCompiledObjectCli(['--endpoint', 'unix:' + f.server.path, 'agent', 'open',
      '--fork-from', source.session.agentSessionId, '--fork-source', '-', '--space', spaceId!, '--zone', zoneId!,
      '--new-tab', '--display-workspace', displayWorkspaceId, '--group', groupId, '--operation-id', operationId],
    objectCliEnvironment(f.h.root), JSON.stringify(request.content.source))
    const result = JSON.parse(cli.stdout).result as import('@agentmux/core').AgentMuxRpcResult<'agent.open'>
    expect(cli.code, cli.stderr + cli.stdout).toBe(result.outcome === 'partial' ? 1 : 0)
    expect(result.issues.every(issue => issue.code === 'AGENTMUX_CONTEXT_UNCONFIRMED')).toBe(true)
    return result
  })()
  const parent = { kind: 'fork', agentSessionId: source.session.agentSessionId, run: source.session.run, owner: { kind: 'local' }, createOperationId: operationId }
  expect(result.agent, JSON.stringify(result.issues)).toMatchObject({ parent, forkedFrom: request.content.source, cwd: source.session.workspacePath })
  expect(result.to?.regionId).toBeTruthy()
  expect(result.to?.regionId).not.toBe(regionId)
  if (mode === 'split') expect(result.to?.tabId).toBe(tabId)
  else expect(result.to?.tabId).not.toBe(tabId)
  expect(f.h.started.at(-1)?.args).toContain(native.sessionId)
  expect(f.h.started).toHaveLength(starts + 1)
  const reader = await f.rpc.call('space.inspect', { target: { operationId } })
  expect(reader.request?.report).toMatchObject({ agent: { agentSessionId: result.agent!.agentSessionId, parent }, to: result.to })
  const child = await f.rpc.call('agent.inspect', { target: { kind: 'agent-session', agentSessionId: result.agent!.agentSessionId } })
  expect(child.parent).toEqual(parent)
  expect(child.session.creation?.createdBy).toBeUndefined()
  await expect(f.rpc.call('agent.open', request)).resolves.toMatchObject({ agent: { agentSessionId: result.agent!.agentSessionId, parent } })
  expect(f.h.started).toHaveLength(starts + 1)
  if (mode === 'split') {
    const spatial = new AgentMuxSpatialStateStore(join(f.h.root, 'spatial.json'))
    const spatialAgentControl = createHostSpatialAgentControl({ spatial, configurationPath: join(f.h.root, 'configuration.json'),
      runtime: () => ({ client: f.h.client }) as never })
    const server = new AgentMuxControlServer({ ...f.options, spatialState: spatial, spatialAgentControl, socketPath: join(f.h.root, 'reopened.sock') })
    await server.start(); cleanup.push(() => server.stop())
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    cleanup.push(() => rpc.dispose())
    await expect(rpc.call('space.inspect', { target: { operationId } })).resolves.toMatchObject({
      request: { known: true, report: { to: result.to, agent: { agentSessionId: result.agent!.agentSessionId, parent } } } })
    expect(f.h.started).toHaveLength(starts + 1)
  }
}, 45000)

it('projects the same direct parent on authenticated CUI creation and a person’s custom Derive', async () => {
  const f = await fixture()
  const opened = await f.start('original-creator')
  const source = await f.rpc.call('agent.inspect', { target: { kind: 'agent-session', agentSessionId: opened.agent!.agentSessionId } })
  const sid = source.session.agentSessionId
  const capability = f.h.started[0]?.env.AGENTMUX_AGENT_CAPABILITY
  const { spaceId, zoneId, displayWorkspaceId, groupId } = opened.to!
  expect(capability).toBeTruthy()
  const cui = await runCompiledObjectCli(['--endpoint', 'unix:' + f.server.path, 'agent', 'open', '--executor', 'saved',
    '--space', spaceId!, '--zone', zoneId!, '--new-tab', '--operation-id', 'cui-child'],
  objectCliEnvironment(f.h.root, { AGENTMUX_AGENT_SESSION_ID: sid, AGENTMUX_AGENT_CAPABILITY: capability }))
  const spawned = JSON.parse(cui.stdout).result
  expect(spawned?.agent, cui.stderr + cui.stdout).toMatchObject({ parent: { kind: 'spawn', agentSessionId: sid }, createdBy: { agentSessionId: sid } })
  const derived = await f.rpc.call('agent.open', { operationId: 'custom-child', content: { kind: 'new-agent', executorId: 'saved',
    derivedFrom: { agentSessionId: sid, expectedRun: source.session.run }, prompt: 'Read the original investigation.' },
  destination: { spaceId: spaceId!, zoneId: zoneId!, displayWorkspaceId, groupId, newTab: true }, focus: false })
  expect(derived.agent).toMatchObject({ parent: { kind: 'custom', createOperationId: 'custom-child', agentSessionId: sid, run: source.session.run } })
  expect(derived.agent?.createdBy).toBeUndefined()
  await expect(f.rpc.call('agent.inspect', { target: { kind: 'agent-session', agentSessionId: derived.agent!.agentSessionId } })).resolves.toMatchObject({
    parent: derived.agent!.parent })
}, 45000)

it.each(['project', 'selected'] as const)('checks the %s Executor revision before reserving the workface, preserving admitted retries', async kind => {
  const f = await fixture()
  const { client, root } = f.h
  const configurationPath = join(root, 'configuration.json')
  const inventory = await client.listHostExecutors({ executorId: 'saved' })
  const { runtimeId } = inventory
  const executorRevision = inventory.executors[0]!.configRevision
  const spatialAgentControl = createHostSpatialAgentControl({ spatial: f.spatial, configurationPath,
    runtime: () => ({ client, ownerIdentity: () => ({ runtimeId }), executionHost: async () => ({ client, runtimeId }) }) as never })
  const server = new AgentMuxControlServer({ ...f.options, spatialAgentControl, socketPath: join(root, 'chosen.sock') })
  await server.start()
  cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanup.push(() => rpc.dispose())
  const { spaceId, zoneId } = f.target
  const target = kind === 'selected' ? { agentTarget: { hostId: 'local', runtimeId } } : {}
  const operationId = 'original-open'
  const request = { operationId, content: { kind: 'new-agent' as const, executorId: 'saved', executorRevision, ...target },
    destination: { spaceId, zoneId, newTab: true as const }, focus: false }
  const cli = await runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'agent', 'open', '--executor', 'saved',
    '--executor-revision', executorRevision, ...(kind === 'selected' ? ['--agent-host', 'local', '--agent-runtime', runtimeId] : []),
    '--space', spaceId, '--zone', zoneId, '--new-tab', '--operation-id', operationId], objectCliEnvironment(root))
  expect(cli.stdout, cli.stderr).toBeTruthy()
  const opened = JSON.parse(cli.stdout).result as import('@agentmux/core').AgentMuxRpcResult<'agent.open'>
  expect(opened?.agent, cli.stderr + cli.stdout).toMatchObject({ executorId: 'saved', executorRevision })
  expect(f.h.started).toHaveLength(1)

  const original = rpcControlRequest('agent.open', request)
  const report = { ...opened, operation: 'agent.open' as const, requestId: operationId }
  assertControlResultTarget(original, report)
  expect(() => assertControlResultTarget(original, { ...report, agent: { ...opened.agent!, executorRevision: 'replacement' } }))
    .toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))

  const config = JSON.parse(await readFile(configurationPath, 'utf8'))
  config.executors.saved.args = ['--changed']
  await writeFile(configurationPath, JSON.stringify(config))
  const changed = (await client.listHostExecutors({ executorId: 'saved' })).executors[0]!.configRevision
  expect(changed).not.toBe(executorRevision)
  const before = (await f.spatial.read())!.graph.tabs
  const list = vi.spyOn(client, 'listHostExecutors')
  await expect(rpc.call('agent.open', request)).resolves.toMatchObject({ agent: { agentSessionId: opened.agent!.agentSessionId, executorRevision } })
  expect(list).not.toHaveBeenCalled()
  await expect(rpc.call('agent.open', { ...request, content: { ...request.content, executorRevision: changed } }))
    .rejects.toMatchObject({ code: 'SPACE_REQUEST_CONFLICT' })
  await expect(rpc.call('agent.open', { ...request, operationId: 'stale-open' }))
    .rejects.toMatchObject({ code: 'EXECUTOR_REVISION_CONFLICT' })
  expect(list).toHaveBeenCalledExactlyOnceWith({ executorId: 'saved', refresh: false })
  expect((await f.spatial.read())!.graph.tabs).toEqual(before)
  expect(f.h.started).toHaveLength(1)
})
