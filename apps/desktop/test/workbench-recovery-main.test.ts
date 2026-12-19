// @vitest-environment happy-dom
import { mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, connectAgentMuxRpc, type AgentMuxRpcMethod,
  type AgentMuxRpcParams, type AgentMuxRuntimeFence } from '@agentmux/core'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { startAgentMuxHost } from '../../host/src/host'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { unwrapIpcResultMethods } from '../src/shared/ipc-result'
import { WORKBENCH_RECOVERY_SELECTOR, type DesktopWorkbenchRecoveryApi } from '../src/shared/workbench-recovery'
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'

const original = JSON.stringify({ version: 1, state: {
  agentComposerDrafts: { original: 'Original unsent input' },
  agentSteerQueues: { original: [{ operationId: 'original-prompt', text: 'Original queued input', status: 'queued' }] }
} })
const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  try { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() }
  finally { vi.restoreAllMocks(); vi.unstubAllEnvs() }
})

async function fixture(storage: 'native' | 'legacy') {
  const main = await owningBridge()
  cleanups.push(main.dispose)
  const root = await mkdtemp('/tmp/amx-recovery-main-')
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', root)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', root)
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.ndjson'))
  vi.spyOn(AgentMuxClient.prototype, 'connect').mockRejectedValue(new Error('Native is independent of these storage calls'))
  const windows = join(bridge.directory, 'workbench-windows.json')
  await writeFile(windows, JSON.stringify({ schema: 'agentmux.workbench-windows.v1', mainWindowId: 'original-window', windows: [] }), { mode: 0o600 })
  const desktopSocketPath = join(root, 'desk.sock'), socketPath = join(root, 'host.sock')
  const desktop = new AgentMuxControlServer({ socketPath: desktopSocketPath, storageRecoveryExports: bridge.storageRecoveryExports! })
  await desktop.start()
  cleanups.push(() => desktop.stop())
  const startHost = () => startAgentMuxHost({ store: new AgentMuxFileAgentSessionStore(join(root, 'sessions.json')), socketPath, desktopSocketPath,
    mobileBuildDirectory: join(root, 'no-mobile-assets'), mobilePort: 0 })
  const connectHost = () => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
  let host = await startHost()
  cleanups.push(() => host.dispose())
  let rpc = await connectHost()
  cleanups.push(() => rpc.dispose())
  // This scenario needs an older, unrelated point beside the target.
  const { plan } = await rpc.call('storage.retention.preview', { ordinaryGenerations: 2 })
  await rpc.call('storage.retention.apply', { ordinaryGenerations: 2, planHash: plan.planHash })
  const unrelated = (await rpc.call('storage.backup.create', {})).generation.generationId
  const author = new WorkbenchUserStateStore(main.workbenchUserState.path)
  if (storage === 'native') await author.write(original)
  else await writeFile(author.path, original, { mode: 0o600 })
  const target = storage === 'native' ? author.databasePath : author.path
  const generation = (await rpc.call('storage.backup.create', {})).generation
  const { generations } = await rpc.call('storage.backup.list', {})
  expect(generations.find(point => point.generationId === unrelated)?.coverage).toEqual(
    expect.arrayContaining([{ sourceId: 'desktop.workbench', memberId: 'desktop.windows/document', kind: 'file' }]))
  const { owner: { runtimeId, ownerInstanceId } } = await rpc.call('runtime.owner.identity', {})
  const owner = { runtimeId, ownerInstanceId }
  await unlink(target)
  await unlink(windows)
  main.workbenchUserState.retainRecoveryGaps(['document'], 'RECOVERY_SOURCE_UNAVAILABLE')
  const failAfterApply = vi.fn<() => void>()
  const afterList = vi.fn<() => Promise<void>>()
  const forward = vi.fn(async <M extends AgentMuxRpcMethod>(method: M, input: AgentMuxRpcParams<M>, _context: unknown, expected?: AgentMuxRuntimeFence) => {
    const result = await rpc.call(method, input, expected ? { runtimeFence: expected } : {})
    if (method === 'storage.restore.apply') failAfterApply()
    if (method === 'storage.backup.list') await afterList()
    return result
  })
  Object.assign(main.client, { forwardRpc: forward })
  const recovery = unwrapIpcResultMethods<DesktopWorkbenchRecoveryApi, keyof DesktopWorkbenchRecoveryApi>(
    bridge.api!.workbenchRecovery, ['inspect', 'prepare', 'apply', 'check', 'rebuild'])
  const request = { owner, generationId: generation.generationId, manifestHash: generation.manifestHash, operationId: 'confirmed-workbench-operation' }
  const manifest = join(root, 'recovery', 'generations', generation.generationId + '.json')
  return { ...main, recovery, request, generation, failAfterApply, afterList, windows, target, forward, manifest,
    methods: () => forward.mock.calls.map(([method]) => method),
    async restartOwner() {
      await rpc.dispose()
      await host.dispose()
      host = await startHost()
      rpc = await connectHost()
      return (await rpc.call('runtime.owner.identity', {})).owner
    }
  }
}

it.each(['native', 'legacy'] as const)('recovers a missing %s root after the first renderer read failed through Preload, Main and the original Unix Host', async storage => {
  const f = await fixture(storage)
  await expect(bridge.api!.ui.readWorkbenchState()).rejects.toMatchObject({
    code: storage === 'native' ? 'WORKBENCH_USER_DATABASE_UNAVAILABLE' : 'DESKTOP_RECOVERY_SOURCE_UNCONFIRMED'
  })
  const diagnostic = await f.recovery.inspect()
  expect(diagnostic.document).toMatchObject({ availability: 'missing', state: 'unconfirmed', canRestore: true,
    fileName: storage === 'native' ? 'workbench-user-state.sqlite' : 'workbench-user-state.json' })
  expect(diagnostic.inventory).toEqual({ state: 'available', owner: f.request.owner, complete: true, candidates: [
    { ...WORKBENCH_RECOVERY_SELECTOR, kind: 'file', verification: 'manifest-only', generationId: f.request.generationId,
      manifestHash: f.request.manifestHash, createdAt: f.generation.createdAt }
  ] })
  expect(JSON.stringify(diagnostic)).not.toContain('Original unsent input')
  expect(JSON.stringify(diagnostic)).not.toContain(bridge.directory)
  expect(f.methods()).toEqual(['runtime.owner.identity', 'storage.backup.list'])
  expect(f.forward.mock.calls[1]?.[3]).toEqual(f.request.owner)
  await expect(f.recovery.apply(f.request)).resolves.toMatchObject({ state: 'unknown', readback: { state: 'pending' } })
  expect(f.methods()).not.toContain('storage.restore.apply')
  expect(await f.recovery.prepare(f.request)).toMatchObject({ state: 'prepared', item: { ...WORKBENCH_RECOVERY_SELECTOR, state: 'missing' } })
  await expect(readFile(f.target)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(f.forward.mock.calls.find(([method]) => method === 'storage.restore.preflight')?.[1]).toEqual({
    operationId: f.request.operationId, generationId: f.request.generationId, manifestHash: f.request.manifestHash,
    selectors: [WORKBENCH_RECOVERY_SELECTOR]
  })
  const result = await f.recovery.apply(f.request)
  expect(result).toMatchObject({ state: 'complete', operationId: f.request.operationId,
    item: { ...WORKBENCH_RECOVERY_SELECTOR, state: 'restored' }, readback: { state: 'confirmed' } })
  await expect(readFile(f.windows)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(JSON.parse((await bridge.api!.ui.readWorkbenchState())!).state).toMatchObject({
    agentComposerDrafts: { original: 'Original unsent input' },
    agentSteerQueues: { original: [{ operationId: 'original-prompt', awaitingExplicitSend: true }] }
  })
  expect((await f.recovery.inspect()).document).toMatchObject({ availability: 'present', state: 'admitted', canRestore: false })
  if (storage === 'native') {
    await writeFile(f.target, 'Now unreadable', { mode: 0o600 })
    expect((await f.recovery.inspect()).document).toMatchObject({
      availability: 'present', state: 'unconfirmed', canRestore: false, issue: 'WORKBENCH_USER_DATABASE_UNAVAILABLE'
    })
  }
}, 40_000)

it.each(['native', 'legacy'] as const)('rebuilds a missing %s document once, preserves the original owner and reads it on reopen', async storage => {
  const f = await fixture(storage)
  await rename(f.manifest, f.manifest + '.hidden')
  const witness = f.workbenchUserState.databasePath + '.identity'
  const originalIdentity = storage === 'native' ? await readFile(witness, 'utf8') : undefined
  await expect(bridge.api!.ui.readWorkbenchState()).rejects.toThrow()
  expect(await f.recovery.inspect()).toMatchObject({ document: { canRebuild: true }, inventory: { complete: true, candidates: [] } })
  const [created, repeated] = await Promise.all([f.recovery.rebuild(f.request.owner), f.recovery.rebuild(f.request.owner)])
  expect(created).toMatchObject({ state: 'created', checkedAt: expect.any(Number) })
  expect(repeated).toMatchObject({ state: 'unavailable', issue: 'DESKTOP_RECOVERY_TARGET_PRESENT' })
  if (originalIdentity) expect(await readFile(witness, 'utf8')).toBe(originalIdentity)
  expect(JSON.parse((await new WorkbenchUserStateStore(f.workbenchUserState.path).read())!)).toEqual({ state: {}, version: 1 })
  expect(await f.recovery.inspect()).toMatchObject({ document: { availability: 'present', state: 'admitted' }, inventory: { owner: f.request.owner } })
  expect(f.methods()).not.toContain('storage.restore.apply')
  await expect(readFile(f.windows)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(f.manifest + '.hidden')).resolves.toBeInstanceOf(Buffer)
}, 40_000)

it('rejects rebuilding while a matching point exists or a retained manifest is unreadable', async () => {
  const f = await fixture('legacy')
  await expect(f.recovery.rebuild(f.request.owner)).resolves.toMatchObject({ state: 'unavailable', issue: 'DESKTOP_REBUILD_RECOVERY_POINT_AVAILABLE' })
  await writeFile(f.manifest, 'unreadable manifest')
  expect(await f.recovery.inspect()).toMatchObject({ inventory: { state: 'available', complete: false, candidates: [] } })
  await expect(f.recovery.rebuild(f.request.owner)).resolves.toMatchObject({ state: 'unavailable', issue: 'DESKTOP_RECOVERY_INVENTORY_UNCONFIRMED' })
  await expect(readFile(f.workbenchUserState.databasePath)).rejects.toMatchObject({ code: 'ENOENT' })
}, 40_000)

it('rechecks the document after scanning backups and never shadows a returned original', async () => {
  const f = await fixture('legacy')
  await rename(f.manifest, f.manifest + '.hidden')
  f.afterList.mockImplementationOnce(async () => { await writeFile(f.target, original, { mode: 0o600 }) })
  await expect(f.recovery.rebuild(f.request.owner)).resolves.toMatchObject({ state: 'unavailable', issue: 'DESKTOP_RECOVERY_TARGET_PRESENT' })
  expect(await readFile(f.target, 'utf8')).toBe(original)
  await expect(readFile(f.workbenchUserState.databasePath)).rejects.toMatchObject({ code: 'ENOENT' })
}, 40_000)

it.each(['native', 'legacy'] as const)('retains the original witness if it changes during rebuilding %s state', async storage => {
  const f = await fixture(storage)
  await rename(f.manifest, f.manifest + '.hidden')
  const witness = f.workbenchUserState.databasePath + '.identity'
  const bytes = '34a28dd3-53ce-4e55-8655-71ebc6a66438\n'
  f.afterList.mockImplementationOnce(async () => { await writeFile(witness, bytes, { mode: 0o600 }) })
  await expect(f.recovery.rebuild(f.request.owner)).resolves.toMatchObject({ state: 'unavailable', issue: 'DESKTOP_REBUILD_IDENTITY_CHANGED' })
  expect(await readFile(witness, 'utf8')).toBe(bytes)
  await expect(readFile(f.workbenchUserState.databasePath)).rejects.toMatchObject({ code: 'ENOENT' })
}, 40_000)

it('withdraws only the blank candidate when the original witness wins the final publication race', async () => {
  const f = await fixture('native')
  const witness = f.target + '.identity', bytes = await readFile(witness, 'utf8')
  await unlink(witness)
  await rename(f.manifest, f.manifest + '.hidden')
  const syncDirectory = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  syncDirectory.mockImplementationOnce(async () => { await writeFile(witness, bytes, { mode: 0o600 }) })
  const storage = new WorkbenchUserStateStore(f.workbenchUserState.path, { syncDirectory })
  storage.retainRecoveryGaps(['document'], 'RECOVERY_SOURCE_UNAVAILABLE')
  await expect(storage.rebuildMissingDocument(async () => {}, () => {})).rejects.toMatchObject({
    code: 'DESKTOP_REBUILD_IDENTITY_CHANGED', phase: 'before-replace',
  })
  expect(await readFile(witness, 'utf8')).toBe(bytes)
  await expect(readFile(f.target)).rejects.toMatchObject({ code: 'ENOENT' })
  await rename(f.manifest + '.hidden', f.manifest)
  await expect(f.recovery.prepare(f.request)).resolves.toMatchObject({ state: 'prepared', item: { state: 'missing' } })
  await expect(f.recovery.apply(f.request)).resolves.toMatchObject({ state: 'complete', readback: { state: 'confirmed' } })
  expect(JSON.parse((await new WorkbenchUserStateStore(f.workbenchUserState.path).read())!).state.agentComposerDrafts.original).toBe('Original unsent input')
}, 40_000)

it('retains an original journal and refuses stale backup authority', async () => {
  const f = await fixture('native')
  await rename(f.manifest, f.manifest + '.hidden')
  const journal = f.target + '-journal'
  await writeFile(journal, 'original journal', { mode: 0o600 })
  const diagnostic = await f.recovery.inspect()
  expect(diagnostic.document.canRebuild).toBeUndefined()
  expect(diagnostic.document.issue).toBe('DESKTOP_REBUILD_JOURNAL_RETAINED')
  await expect(f.recovery.rebuild(f.request.owner)).resolves.toMatchObject({ state: 'unavailable' })
  expect(await readFile(journal, 'utf8')).toBe('original journal')
  await unlink(journal)
  const restarted = await f.restartOwner()
  expect(restarted.ownerInstanceId).not.toBe(f.request.owner.ownerInstanceId)
  await expect(f.recovery.rebuild(f.request.owner)).resolves.toMatchObject({ state: 'unavailable', issue: 'RUNTIME_OWNER_CHANGED' })
  await expect(readFile(f.target)).rejects.toMatchObject({ code: 'ENOENT' })
}, 40_000)

it('checks the original operation after a lost confirmation and restart, and keeps Main readback distinct from the Core receipt', async () => {
  const f = await fixture('native')
  await expect(bridge.api!.ui.readWorkbenchState()).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_UNAVAILABLE' })
  await expect(f.recovery.prepare(f.request)).resolves.toMatchObject({ state: 'prepared' })
  const pendingReview = { ...f.request, operationId: 'pending-at-restart' }
  await expect(f.recovery.prepare(pendingReview)).resolves.toMatchObject({ state: 'prepared' })
  f.failAfterApply.mockImplementationOnce(() => { throw Object.assign(new Error('The saved receipt response was lost'), { code: 'CONTROL_UNAVAILABLE' }) })
  const unknown = await f.recovery.apply(f.request)
  expect(unknown).toMatchObject({ operationId: f.request.operationId, state: 'unknown', issue: 'CONTROL_UNAVAILABLE' })
  const restarted = await f.restartOwner()
  expect(restarted.runtimeId).toBe(f.request.owner.runtimeId)
  expect(restarted.ownerInstanceId).not.toBe(f.request.owner.ownerInstanceId)
  await expect(f.recovery.apply(f.request)).resolves.toMatchObject({ state: 'unknown', issue: 'RUNTIME_OWNER_CHANGED' })
  vi.spyOn(f.workbenchUserState, 'confirmRecoveredDocument').mockRejectedValueOnce(Object.assign(new Error('Private readback detail'), { code: 'EIO' }))
  const checked = await f.recovery.check(f.request)
  expect(checked).toMatchObject({ operationId: f.request.operationId, state: 'complete',
    item: { state: 'restored' }, readback: { state: 'unconfirmed', issue: 'EIO' } })
  expect(JSON.stringify(checked)).not.toContain('Private readback detail')
  expect(f.forward.mock.calls.slice(-3).map(([method, input, , expected]) => [method, input, expected])).toEqual([
    ['storage.restore.inspect', { operationId: f.request.operationId }, f.request.owner],
    ['runtime.owner.identity', { expectedRuntimeId: f.request.owner.runtimeId }, undefined],
    ['storage.restore.inspect', { operationId: f.request.operationId }, { runtimeId: restarted.runtimeId, ownerInstanceId: restarted.ownerInstanceId }]
  ])
  await expect(f.recovery.check(f.request)).resolves.toMatchObject({ state: 'complete', readback: { state: 'confirmed' } })
  await expect(f.recovery.check(pendingReview)).resolves.toMatchObject({
    operationId: pendingReview.operationId, state: 'prepared', item: { state: 'missing' }, issue: 'RUNTIME_OWNER_CHANGED'
  })
  expect(f.methods().filter(method => method === 'storage.restore.apply')).toHaveLength(1)
}, 40_000)

it('keeps newer bytes that appear after preflight and rejects a substituted operation on the same owner', async () => {
  const f = await fixture('legacy')
  await expect(f.recovery.prepare(f.request)).resolves.toMatchObject({ state: 'prepared', item: { state: 'missing' } })
  await expect(f.recovery.apply({ ...f.request, owner: { ...f.request.owner, runtimeId: 'another-runtime' } })).resolves.toMatchObject({
    state: 'unknown', issue: 'RUNTIME_OWNER_MISMATCH'
  })
  await expect(f.recovery.apply({ ...f.request, manifestHash: 'f'.repeat(64) })).resolves.toMatchObject({
    state: 'unavailable', issue: 'DESKTOP_RECOVERY_OPERATION_MISMATCH'
  })
  expect(f.methods()).not.toContain('storage.restore.apply')
  const newer = JSON.stringify({ version: 1, state: { agentComposerDrafts: { original: 'Newer unsent input' } } })
  await writeFile(f.target, newer, { mode: 0o600 })
  await expect(f.recovery.apply(f.request)).resolves.toMatchObject({ state: 'complete', item: { state: 'retained-current' },
    readback: { state: 'pending' } })
  expect(await readFile(f.target, 'utf8')).toBe(newer)
  expect(JSON.parse((await bridge.api!.ui.readWorkbenchState())!).state.agentComposerDrafts.original).toBe('Newer unsent input')
}, 40_000)
