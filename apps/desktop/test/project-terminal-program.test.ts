import { afterEach, expect, it, vi } from 'vitest'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { mintObjectId } from '@agentmux/core/object-id'
import { connectAgentMuxRpc, readSpaceSnapshot, type AgentMuxRun, type AgentMuxRuntimeFence } from '@agentmux/core'
import { AgentMuxSpatialStateStore } from '../../../packages/core/src/spatial-state'
import { headlessFixture, until } from '../../../packages/core/test/helpers/headless-runtime-fixture'
import { createSpaceSessionsFixture } from '../../../packages/core/test/helpers/space-session-fixture'
import { inspectReviewedProjectTerminal, openProjectTerminal, openReviewedProjectTerminal } from '../src/main/project-terminal'
import type { MemberReadingTransport } from '../src/main/space-member-conversation'
import type { ProjectTerminalIntent } from '../src/shared/project-terminal'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function registerAnchor(rpc: MemberReadingTransport['rpc'], intent: ProjectTerminalIntent) {
  const { reference, zoneId, workspaceId } = intent
  const { revision } = await readSpaceSnapshot(rpc, reference)
  const anchor = { tabId: mintObjectId(), regionId: mintObjectId(), runId: null, agentSessionId: null }
  await rpc.call('space.apply', { reference, expectedRevision: revision, changes: {
    tabs: [{ tabId: anchor.tabId, zoneId, workspaceId, name: null, regionIds: [anchor.regionId] }],
    regions: [{ ...anchor, kind: 'launcher', execution: null }]
  } })
  return anchor
}

// The Space snapshot, Hosted transport and placement use the real isolated
// owners. Only the process boundary is replaced, so no program is executed.
async function fixture() {
  const { b, reference } = await createSpaceSessionsFixture(cleanup)
  const zone = (await b.spatial.read())!.graph.zones[0]!
  const intent = { reference, hostId: 'original-device', zoneId: zone.zoneId, workspaceId: zone.workspaceId,
    workspacePath: zone.directoryPath!, operationId: mintObjectId(), tabId: mintObjectId(), regionId: mintObjectId() }
  const run: AgentMuxRun = { kind: 'terminal', runId: mintObjectId(), workspacePath: intent.workspacePath,
    state: 'running', agentSessionId: null, providerId: null, executorId: null, nativeService: null,
    pid: 1, cols: 80, rows: 24, latestOutputBytes: 0, acceptedInputBytes: 0, observedAt: 1 }
  const create = vi.spyOn(b.core, 'createTerminal').mockResolvedValue(run)
  const runtime = { runtimeId: 'native-original', instanceId: 'native-instance', buildIdentity: 'native', protocolVersion: 1 }
  const inspect = vi.spyOn(b.core, 'inspectTerminalCreation').mockResolvedValue({
    hostId: 'local', operationId: intent.operationId, known: true,
    admission: { runtime, phase: 'published', workspacePath: run.workspacePath, run,
      observation: { availability: 'retained', runtime }, diskDurability: 'confirmed' }
  })
  const fence: AgentMuxRuntimeFence = { runtimeId: reference.runtimeId, ownerInstanceId: b.owner.ownerInstanceId }
  const acquire = vi.fn(async () => fence)
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: b.server.path } })
  cleanup.push(() => rpc.dispose())
  const ports: MemberReadingTransport = {
    rpc, acquireReadingFence: acquire, readingFence: () => fence, assertCurrent() {}
  }
  const anchor = await registerAnchor(rpc, intent)
  const signal = new AbortController().signal
  const open = (program: string) => openReviewedProjectTerminal(ports, intent, program, signal, fence.ownerInstanceId, anchor)
  return { b, ports, acquire, intent, fence, signal, run, create, inspect, open, anchor }
}

it('launches only a bare program in the original project and checks the same Run on reentry', async () => {
  const { intent, run, create, inspect, open, ports, fence, signal, anchor } = await fixture()
  const receipt = { operationId: intent.operationId, runId: run.runId }
  expect(await open('Editor_2.0+-preview')).toEqual(receipt)
  expect(create).toHaveBeenCalledExactlyOnceWith({
    createOperationId: intent.operationId, workspacePath: intent.workspacePath, command: 'Editor_2.0+-preview'
  })
  expect(await open('Editor_2.0+-preview')).toEqual(receipt)
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', operationId: intent.operationId })
  for (const changed of [{ tabId: mintObjectId(), regionId: mintObjectId() }, { operationId: mintObjectId() }])
    await expect(openReviewedProjectTerminal(ports, { ...intent, ...changed }, 'Editor_2.0+-preview', signal,
      fence.ownerInstanceId, anchor)).rejects.toMatchObject({ code: 'SPACE_MEMBER_TARGET_MISMATCH' })
  inspect.mockResolvedValueOnce({ hostId: 'local', operationId: intent.operationId, known: false, admission: null })
  await expect(open('Editor_2.0+-preview')).rejects.toMatchObject({ code: 'LAUNCH_RESULT_MISMATCH' })
  expect(create).toHaveBeenCalledTimes(1)
})

it('recovers a published Run after the anchor closes without ever reopening a Terminal', async () => {
  const { intent, open, create, inspect, ports, fence, signal, anchor } = await fixture()
  const read = () => inspectReviewedProjectTerminal(ports, intent, signal, fence.ownerInstanceId)
  expect(await read()).toBeUndefined()
  expect(create).not.toHaveBeenCalled()
  const receipt = await open('tool')
  const { reference } = intent
  const before = await readSpaceSnapshot(ports.rpc, reference)
  await ports.rpc.call('space.apply', { reference, expectedRevision: before.revision, changes: {
    remove: { tabs: [anchor.tabId], regions: [anchor.regionId] }
  } })
  const closed = await readSpaceSnapshot(ports.rpc, reference)
  expect(await read()).toEqual(receipt)
  await expect(inspectReviewedProjectTerminal(ports, intent, signal, 'other-owner'))
    .rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  inspect.mockResolvedValueOnce({ hostId: 'local', operationId: intent.operationId, known: false, admission: null })
  expect(await read()).toBeUndefined()
  expect((await readSpaceSnapshot(ports.rpc, reference)).revision).toBe(closed.revision)
  expect(create).toHaveBeenCalledTimes(1)
})

it('rejects paths, flags, shell syntax and invalid names before borrowing the original device', async () => {
  const { acquire, create, open } = await fixture()
  for (const name of ['', '/usr/bin/tool', './tool', '..', '-v', 'tool --help', 'a;b', 'a|b', 'a\nb', 'tool\n',
    'a=b', '${HOME}', 'Éditor', 'A'.repeat(129)]) {
    await expect(open(name)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  }
  expect(acquire).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it('requires the reviewed owner at the lease, snapshot and dispatch', async () => {
  const { ports, acquire, fence, signal, intent, open, create, anchor } = await fixture()
  const other = { ...fence, ownerInstanceId: 'other-owner' }
  acquire.mockResolvedValueOnce(other)
  await expect(open('tool')).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  acquire.mockResolvedValueOnce(other)
  ports.readingFence = () => other
  await expect(openReviewedProjectTerminal(ports, intent, 'tool', signal, other.ownerInstanceId, anchor))
    .rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  ports.readingFence = vi.fn(() => other).mockReturnValueOnce(fence)
  await expect(open('tool')).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  expect(create).not.toHaveBeenCalled()
})

it('rejects a replaced anchor at the launch snapshot before creating any Run', async () => {
  const { ports, intent, fence, signal, anchor, create } = await fixture()
  for (const key of ['tabId', 'regionId', 'runId', 'agentSessionId'] as const)
    await expect(openReviewedProjectTerminal(ports, intent, 'tool', signal, fence.ownerInstanceId,
      { ...anchor, [key]: mintObjectId() })).rejects.toMatchObject({ code: 'SPACE_MEMBER_TARGET_MISMATCH' })
  expect(create).not.toHaveBeenCalled()
})

it('rejects a changed project and never places an unrelated Run or retries with a shell', async () => {
  const { ports, intent, fence, signal, open, run, create, b, anchor } = await fixture()
  await expect(openReviewedProjectTerminal(ports, { ...intent, workspacePath: intent.workspacePath + '-other' },
    'tool', signal, fence.ownerInstanceId, anchor)).rejects.toMatchObject({ code: 'SPACE_PARENT_MISMATCH' })
  expect(create).not.toHaveBeenCalled()
  create.mockResolvedValueOnce({ ...run, kind: 'agent', agentSessionId: 'other' })
  await expect(open('tool')).rejects.toMatchObject({ code: 'LAUNCH_RESULT_MISMATCH' })
  expect(create).toHaveBeenCalledTimes(1)
  expect((await b.spatial.read())!.graph.regions).toMatchObject([anchor])
})

it('keeps ordinary UI Shell opening independent of program reviews', async () => {
  const { ports, intent, signal, create, inspect, run } = await fixture()
  const ordinary = { rpc: ports.rpc, assertCurrent() {} }
  for (let attempt = 0; attempt < 2; attempt++)
    expect(await openProjectTerminal(ordinary, intent, signal)).toEqual({ operationId: intent.operationId, runId: run.runId })
  expect(create).toHaveBeenCalledExactlyOnceWith({ createOperationId: intent.operationId, workspacePath: intent.workspacePath })
  expect(inspect).not.toHaveBeenCalled()
})

it('does not retry with a shell when the original device rejects the program', async () => {
  const { b, open, create, anchor } = await fixture()
  create.mockRejectedValueOnce(new Error('Program unavailable'))
  await expect(open('tool')).rejects.toThrow('Program unavailable')
  expect(create).toHaveBeenCalledTimes(1)
  expect((await b.spatial.read())!.graph.regions).toMatchObject([anchor])
})

it('runs pwd in the approved private project without any terminal input', async () => {
  vi.stubEnv('AGENTMUX_TEST_HEADLESS_SOURCE', '1')
  const scope = await headlessFixture({ ownerEntry: join(import.meta.dirname, 'helpers/project-terminal-owner.mjs') })
  cleanup.push(() => scope.cleanup())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
  cleanup.push(() => rpc.dispose())
  const { runtimeId, ownerInstanceId } = scope.owner
  const fence = { runtimeId, ownerInstanceId }
  const ports = { rpc, assertCurrent() {}, acquireReadingFence: async () => fence, readingFence: () => fence }
  const spatial = new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'project.json'))
  const graph = (await spatial.read())!.graph
  const zone = graph.zones[0]!
  const intent = { reference: { runtimeId, spaceId: graph.spaces[0]!.spaceId }, hostId: 'original-device',
    zoneId: zone.zoneId, workspaceId: zone.workspaceId, workspacePath: zone.directoryPath!,
    tabId: mintObjectId(), regionId: mintObjectId(), operationId: mintObjectId() }
  const anchor = await registerAnchor(rpc, intent)
  const open = () => openReviewedProjectTerminal(ports, intent, 'pwd', new AbortController().signal, ownerInstanceId, anchor)
  const receipt = await open()
  const client = await scope.client()
  const output = await until(async () => (await client.readRunReplay({ runId: receipt.runId }, 0, 'raw'))
    .replay.map(chunk => chunk.data).join('').trim(), text => !!text, 'private project directory')
  expect(output).toBe(await realpath(scope.env.HOME!))
  expect(await inspectReviewedProjectTerminal(ports, intent, new AbortController().signal, ownerInstanceId)).toEqual(receipt)
  expect(await open()).toEqual(receipt)
}, 60_000)
