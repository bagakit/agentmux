/// <reference lib="es2024.promise" />
import { fixturePath } from './helpers/fixture-values.js'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxStorageRecovery, snapshotRecoveryFile, type RecoveryGeneration } from '../src/storage-recovery.js'
import { AgentMuxRpcService, type AgentMuxRpcCallContext } from '../src/public-rpc-service.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { isAgentMuxRpcMethod } from '../src/public-rpc.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import { parseStorageRecoveryParams, parseStorageRecoveryResult, STORAGE_RECOVERY_METHODS, type StorageRecoveryMethod } from '../src/storage-recovery-rpc.js'
import { AGENTMUX_CLI_COMMANDS, parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { agentMuxModuleSkill, agentMuxCliModuleCatalog } from '../src/agentmux-cli-module-skills.js'
import { runStorageSourceCli } from './helpers/storage-recovery-source-cli.js'

let namespace: string
beforeAll(async () => { namespace = await mkdtemp('/tmp/amux-storage-namespace-') })
beforeEach(() => {
  for (const name of Object.keys(process.env)) if (/^(AGENTMUX_|CTXMUX_)/u.test(name) && !name.startsWith('AGENTMUX_TEST_')) vi.stubEnv(name, undefined)
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(namespace, 'state')); vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', namespace)
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(namespace, 'messages.ndjson'))
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })
afterAll(async () => { await rm(namespace, { recursive: true, force: true }) })
const localUser: AgentMuxRpcCallContext = { transport: 'unix', principal: { kind: 'user', id: 'original-local-user' } }
const sample: RecoveryGeneration = { generationId: 'original-generation', namespace: 'original-namespace', createdAt: 1,
  memberCount: 1, gaps: [{ sourceId: 'an-owner', memberId: 'original\nfile', code: 'RECOVERY_SOURCE_CHANGED' }], manifestHash: 'a'.repeat(64) }
const methods = Object.keys(STORAGE_RECOVERY_METHODS) as StorageRecoveryMethod[]
const leaseId = '121212121212'
const exportLease = { captureId: 'original-capture', leaseId }
const originalMember = { id: 'original-member', file: '/private/original-export/member', target: '/private/original-source', kind: 'file' as const, capturedAt: 1, sha256: 'a'.repeat(64), operationId: 'original-operation' }
const retentionPolicy = { ordinaryGenerations: 5, defaultOrdinaryGenerations: 2, configuration: 'confirmed' as const }
const retentionPlan = { ordinaryGenerations: 3, policy: retentionPolicy, planHash: 'b'.repeat(64),
  removeGenerations: [{ generationId: sample.generationId, createdAt: sample.createdAt }], extraRetainedGenerations: [],
  reclaimableObjectCount: 1, reclaimableBytes: 128 }
const retentionReceipt = { policy: { ...retentionPolicy, ordinaryGenerations: retentionPlan.ordinaryGenerations },
  removedGenerationIds: [sample.generationId], reclaimedObjectCount: 1, reclaimedBytes: 128 }
const signingRequest = { operationId: 'signing-operation', runtimeId: 'original-runtime', expectedFingerprint: 'c'.repeat(64) }
const signingReceipt = { runtimeId: signingRequest.runtimeId, state: 'available' as const, fingerprint: 'd'.repeat(64), recoveryGenerationIds: [],
  operation: { operationId: signingRequest.operationId, state: 'complete' as const, previousFingerprint: signingRequest.expectedFingerprint, fingerprint: 'd'.repeat(64) } }
function signingPort() {
  return { inspect: vi.fn(async (operationId?: string) => operationId ? signingReceipt : { ...signingReceipt, operation: null }),
    replace: vi.fn(async () => signingReceipt) }
}
const input = (method: StorageRecoveryMethod) => method === 'storage.backup.inspect' ? { generationId: sample.generationId }
  : method === 'storage.backup.optimize' ? { cursor: 'b'.repeat(64) }
  : method === 'storage.authority.history' ? { limit: 2, before: 5 }
  : method === 'storage.signing.inspect' ? { operationId: signingRequest.operationId }
  : method === 'storage.signing.replace' ? signingRequest
  : method === 'storage.retention.preview' ? { ordinaryGenerations: retentionPlan.ordinaryGenerations }
  : method === 'storage.retention.apply' ? { ordinaryGenerations: retentionPlan.ordinaryGenerations, planHash: retentionPlan.planHash }
  : method === 'storage.source.prepare' ? { captureId: 'original-capture', members: [originalMember] }
  : method === 'storage.source.restore' ? { member: originalMember }
  : method === 'storage.source.release' ? exportLease
  : method === 'storage.source.capture' ? { captureId: 'original-capture' }
  : method === 'storage.restore.preflight' ? { operationId: 'original-operation', generationId: sample.generationId, manifestHash: sample.manifestHash }
  : method === 'storage.restore.apply' || method === 'storage.restore.inspect' ? { operationId: 'original-operation' }
  : method === 'storage.backup.import' ? { sourcePath: '/private/original.sqlite', sha256: 'a'.repeat(64) } : {}
function exportPort() { return { inspect: vi.fn(async () => ({ revision: 'original-revision' })), capture: vi.fn(async (captureId: string) => ({ captureId, leaseId, revision: 'original-revision',
  members: [{ id: 'original-member', file: '/private/original-export/member', target: '/private/original-source', kind: 'file' as const, capturedAt: 1 }], gaps: [] })), release: vi.fn(async () => ({ released: true })), prepare: vi.fn(async (captureId: string, members: typeof originalMember[]) => ({ captureId, leaseId, result: { state: 'prepared' as const, members } })), restore: vi.fn(async () => 'restored' as const) } }
const operation = { operationId: 'original-operation', generationId: sample.generationId, manifestHash: sample.manifestHash, state: 'prepared' as const, items: [] }
const optimization = { outcome: 'shared' as const, probed: 1, hashedBytes: 4096, archiveReadBytes: 0, nextCursor: 'e'.repeat(64) }
function historyPort() {
  return { authorityHistory: vi.fn(async () => ({ runtimeId: 'original-runtime', history: 'absent' as const,
    observations: { signer: 'confirmed', meshPeer: 'confirmed', creation: 'confirmed', messages: 'confirmed' } as const,
    comparison: null, events: [], nextBefore: null })) }
}
function port() { return { optimizeNativeHistory: vi.fn(async () => optimization),
  restorePreflight: vi.fn(async () => operation), restoreApply: vi.fn(async () => operation), restoreInspect: vi.fn(async () => operation), importSessionBackup: vi.fn(async () => sample), capture: vi.fn(async () => sample), inventory: vi.fn(async () => ({ complete: true, generations: [{ ...sample, coverage: [{ sourceId: 'an-owner', memberId: 'original-file', kind: 'file' as const }] }] })), inspect: vi.fn(async () => sample),
  retentionInspect: vi.fn(async () => retentionPolicy), retentionPreview: vi.fn(async () => retentionPlan), retentionApply: vi.fn(async () => retentionReceipt),
  status: vi.fn(() => ({ state: 'idle' as const, lastGeneration: sample, pending: false, issue: null })) } }

it.each(methods)('registers %s once with typed params, source CLI discovery and owned guidance', async method => {
  expect(isAgentMuxRpcMethod(method)).toBe(true)
  expect(AGENTMUX_CLI_COMMANDS.filter(value => value.method === method)).toHaveLength(1)
  const data = join(namespace, 'maintenance.json'); await writeFile(data, JSON.stringify(input(method)), { mode: 0o600 })
  const retentionArgs = method === 'storage.retention.preview' || method === 'storage.retention.apply' ? ['--keep', String(retentionPlan.ordinaryGenerations)] : []
  if (method === 'storage.retention.apply') retentionArgs.push('--confirm-plan', retentionPlan.planHash)
  const args = method === 'storage.authority.history' ? ['--limit', '2', '--before', '5']
    : method === 'storage.signing.inspect' ? ['--operation-id', signingRequest.operationId]
    : method === 'storage.source.prepare' || method === 'storage.source.restore' ? ['--input', data]
    : method === 'storage.restore.preflight' || method === 'storage.backup.import' || method === 'storage.signing.replace' ? ['--data', data]
    : method === 'storage.restore.apply' || method === 'storage.restore.inspect' ? ['--operation', 'original-operation']
    : method === 'storage.backup.optimize' ? ['--cursor', 'b'.repeat(64)]
    : method === 'storage.backup.inspect' ? ['--generation', sample.generationId]
    : method === 'storage.source.capture' || method === 'storage.source.release' ? ['--capture', 'original-capture'] : retentionArgs
  if (method === 'storage.source.release') args.push('--lease', leaseId)
  const invocation = await parseAgentMuxCliInvocation([...method.split('.'), ...args])
  expect(invocation.params).toEqual(input(method))
  expect(agentMuxCommandHelp(method)).toContain('amux storage --skill')
  expect(agentMuxCliModuleCatalog().find(value => value.root === 'storage')?.summary).not.toContain('unavailable')
  expect(agentMuxModuleSkill('storage')).toContain('not an\natomic checkpoint across owners')
})

it.each(methods)('dispatches %s to the exact composed owner and decodes its original result', async method => {
  const owner = port(), exports = exportPort(), signingRecovery = signingPort(), authorityHistory = historyPort(), current = vi.fn(), service = new AgentMuxRpcService({ storageRecovery: owner, storageRecoveryExports: exports, authorityHistory, signingRecovery })
  const result = await service.call(method, input(method), { ...localUser, assertCurrent: current })
  expect(current).toHaveBeenCalledOnce()
  expect(parseRpcNativeResult(method, result, input(method))).toEqual(result)
  expect([...Object.values(owner), ...Object.values(exports), ...Object.values(signingRecovery), ...Object.values(authorityHistory)].reduce((count, method) => count + method.mock.calls.length, 0)).toBe(1)
  if (method === 'storage.signing.inspect') expect(signingRecovery.inspect).toHaveBeenCalledExactlyOnceWith(signingRequest.operationId)
  if (method === 'storage.signing.replace') expect(signingRecovery.replace).toHaveBeenCalledExactlyOnceWith(signingRequest)
  if (method === 'storage.backup.inspect') expect(owner.inspect).toHaveBeenCalledWith(sample.generationId)
  if (method === 'storage.retention.apply') expect(owner.retentionApply).toHaveBeenCalledExactlyOnceWith(input(method))
})

it('allows a status-only signing read and rejects mismatched Runtime, operation and fingerprint identities', async () => {
  const signingRecovery = signingPort(), service = new AgentMuxRpcService({ signingRecovery })
  const inspect = await parseAgentMuxCliInvocation(['storage', 'signing', 'inspect'])
  expect(inspect.params).toEqual({})
  expect(await service.call('storage.signing.inspect', inspect.params, localUser)).toEqual({ ...signingReceipt, operation: null })
  expect(signingRecovery.inspect).toHaveBeenCalledExactlyOnceWith(undefined)
  await expect(service.call('storage.signing.inspect', { operationId: 'other-operation' }, localUser)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  expect(() => parseRpcNativeResult('storage.signing.replace', { ...signingReceipt, runtimeId: 'other-runtime' }, signingRequest)).toThrow()
  expect(() => parseRpcNativeResult('storage.signing.replace', { ...signingReceipt, operation: { ...signingReceipt.operation, operationId: 'other-operation' } }, signingRequest)).toThrow()
  await expect(service.call('storage.signing.replace', { ...signingRequest, expectedFingerprint: 'bad' }, localUser)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  await expect(service.call('storage.signing.inspect', { operationId: '../other' }, localUser)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(signingRecovery.inspect).toHaveBeenCalledTimes(2)
  expect(signingRecovery.replace).not.toHaveBeenCalled()
})

it.each(methods)('rejects additional authority, paths and body fields for %s before touching the owner', async method => {
  const owner = port(), exports = exportPort(), signingRecovery = signingPort(), authorityHistory = historyPort(), service = new AgentMuxRpcService({ storageRecovery: owner, storageRecoveryExports: exports, authorityHistory, signingRecovery })
  for (const field of ['path', 'source', 'target', 'manifest', 'record', 'namespace', 'principal', 'operationId'].filter(field => !Object.hasOwn(input(method), field))) {
    await expect(service.call(method, { ...input(method), [field]: 'untrusted' } as never, localUser)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  }
  for (const fn of [...Object.values(owner), ...Object.values(exports), ...Object.values(signingRecovery), ...Object.values(authorityHistory)]) expect(fn).not.toHaveBeenCalled()
})

it.each(['http-user', 'relay-user', 'unix-device', 'no-principal', 'agent-caller', 'delegated-route'] as const)('refuses %s without consulting or forwarding storage', async invalid => {
  const owner = port(), exports = exportPort(), signingRecovery = signingPort(), authorityHistory = historyPort(), forwardControl = vi.fn(), service = new AgentMuxRpcService({ storageRecovery: owner, storageRecoveryExports: exports, authorityHistory, signingRecovery, forwardControl })
  const context: AgentMuxRpcCallContext = { ...localUser }
  if (invalid === 'http-user') context.transport = 'http'
  if (invalid === 'relay-user') context.transport = 'relay'
  if (invalid === 'unix-device') context.principal = { kind: 'device', id: 'original-device' }
  if (invalid === 'no-principal') delete context.principal
  if (invalid === 'agent-caller') context.caller = { agentSessionId: 'original-agent', capability: 'synthetic-only' }
  if (invalid === 'delegated-route') context.routeDelegation = {} as never
  for (const method of methods) await expect(service.call(method, input(method), context)).rejects.toBeInstanceOf(Error)
  for (const fn of [...Object.values(owner), ...Object.values(exports), ...Object.values(signingRecovery), ...Object.values(authorityHistory)]) expect(fn).not.toHaveBeenCalled()
  expect(forwardControl).not.toHaveBeenCalled()
})

it('keeps an absent original owner unavailable and respects current authority cancellation', async () => {
  const forwardControl = vi.fn(), missing = new AgentMuxRpcService({ forwardControl })
  await expect(missing.call('storage.authority.history', {}, localUser)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  await expect(missing.call('storage.signing.inspect', {}, localUser)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  await expect(missing.call('storage.signing.replace', signingRequest, localUser)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  await expect(missing.call('storage.backup.create', {}, localUser)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  await expect(missing.call('storage.source.capture', { captureId: 'original-capture' }, localUser)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  await expect(missing.call('storage.source.release', exportLease, localUser)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(forwardControl).not.toHaveBeenCalled()
  const owner = port(), service = new AgentMuxRpcService({ storageRecovery: owner }), controller = new AbortController()
  const revoked = Object.assign(new Error('original user revoked'), { code: 'CONTROL_PERMISSION_DENIED' })
  await expect(service.call('storage.backup.create', {}, { ...localUser, assertCurrent: () => { throw revoked } })).rejects.toBe(revoked)
  controller.abort(revoked)
  await expect(service.call('storage.backup.create', {}, { ...localUser, signal: controller.signal })).rejects.toBe(revoked)
  expect(owner.capture).not.toHaveBeenCalled()
})

it('rejects a traversal generation, malformed owner data and a receipt for another original generation', () => {
  for (const generationId of ['../other', '/private/snapshot', '', 'bad\nvalue']) expect(() => parseStorageRecoveryParams('storage.backup.inspect', { generationId })).toThrow()
  const malformed = { generation: { ...sample, memberCount: -1 } }
  expect(() => parseStorageRecoveryResult('storage.backup.create', malformed, {})).toThrow()
  expect(() => parseStorageRecoveryResult('storage.backup.create', { generation: { ...sample, target: '/unapproved' } }, {})).toThrow()
  expect(() => parseStorageRecoveryResult('storage.backup.inspect', { generation: sample }, { generationId: 'another-generation' })).toThrow()
  const exported = { ...exportLease, revision: 'original-revision', members: [{ id: 'one', file: '/private/export', target: '/private/source', kind: 'file', capturedAt: 1 }], gaps: [] }
  expect(() => parseStorageRecoveryResult('storage.source.capture', exported, { captureId: 'another-capture' })).toThrow()
  expect(() => parseStorageRecoveryResult('storage.source.capture', { ...exported, members: [{ ...exported.members[0], file: '../unapproved' }] }, { captureId: 'original-capture' })).toThrow()
  expect(() => parseStorageRecoveryParams('storage.source.release', { captureId: exportLease.captureId })).toThrow()
  expect(() => parseStorageRecoveryParams('storage.source.release', { ...exportLease, leaseId: '../export' })).toThrow()
})

it('preserves an optional original file revision without manufacturing it or accepting digest/ACK authority', () => {
  const member = { id: 'original', file: '/private/export', target: '/private/source', kind: 'file', capturedAt: 1 }
  const plain = { ...exportLease, revision: 'original-source', members: [member], gaps: [] }, key = { captureId: 'original-capture' }
  expect(parseStorageRecoveryResult('storage.source.capture', plain, key)).toEqual(plain)
  const original = { ...plain, members: [{ ...member, revision: 'device:inode:size:mtime:ctime' }] }
  expect(parseRpcNativeResult('storage.source.capture', original, key)).toEqual(original)
  for (const field of ['sha256', 'acknowledged', 'inputByteRange']) expect(() => parseStorageRecoveryResult('storage.source.capture',
    { ...plain, members: [{ ...member, [field]: 'untrusted-self-claim' }] }, key)).toThrow()
})

it('rejects a malformed retention confirmation, alternate count or contradictory preview', async () => {
  const request = { ordinaryGenerations: retentionPlan.ordinaryGenerations, planHash: retentionPlan.planHash }
  const owner = port(), service = new AgentMuxRpcService({ storageRecovery: owner })
  for (const method of ['storage.retention.preview', 'storage.retention.apply'] as const) {
    const applying = method === 'storage.retention.apply'
    const args = [...method.split('.'), '--keep', '3', ...(applying ? ['--confirm-plan', request.planHash] : []), '--compact-unbound-generations']
    const target = applying ? owner.retentionApply : owner.retentionPreview
    const base = applying ? request : { ordinaryGenerations: request.ordinaryGenerations }
    for (const ids of ['', 'first,', ',second', 'a,,b', 'a,a', 'a, b', '../x', '*'])
      await expect(parseAgentMuxCliInvocation([...args, ids])).rejects.toThrow()
    for (const ids of [[], null, 'first', [1], ['a', 'a'], ['a', '../b'], ['a', ''], ['a'.repeat(101)]])
      await expect(service.call(method, { ...base, compactUnboundGenerations: ids } as never, localUser))
        .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
    expect(target).not.toHaveBeenCalled()
    const selected = ['first-ID', 'second_ID']
    const invocation = await parseAgentMuxCliInvocation([...args, selected.join(',')])
    const parsed = parseStorageRecoveryParams(method, invocation.params)
    expect(parsed).toEqual({ ...base, compactUnboundGenerations: selected })
    await expect(service.call(method, parsed, { ...localUser, caller: { agentSessionId: 'other', capability: 'synthetic-only' } }))
      .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    await service.call(method, parsed, localUser)
    expect(target).toHaveBeenCalledExactlyOnceWith({ ...base, compactUnboundGenerations: selected })
    expect(agentMuxCommandHelp(method)).toContain('--compact-unbound-generations')
  }
  for (const ordinaryGenerations of [0, -5, 1.5, '3', Number.MAX_SAFE_INTEGER + 1])
    expect(() => parseStorageRecoveryParams('storage.retention.apply', { ...request, ordinaryGenerations })).toThrow()
  expect(() => parseStorageRecoveryParams('storage.retention.apply', { ordinaryGenerations: 3 })).toThrow()
  expect(() => parseStorageRecoveryResult('storage.retention.preview', { plan: retentionPlan }, { ordinaryGenerations: 4 })).toThrow()
  expect(() => parseStorageRecoveryResult('storage.retention.preview', {
    plan: { ...retentionPlan, extraRetainedGenerations: retentionPlan.removeGenerations.map(point => ({ ...point, reasons: ['latest-complete'] })) }
  }, { ordinaryGenerations: 3 })).toThrow()
  for (const reasons of [[], ['invented'], ['source-coverage', 'source-coverage']])
    expect(() => parseStorageRecoveryResult('storage.retention.preview', {
      plan: { ...retentionPlan, extraRetainedGenerations: [{ generationId: 'protected-point', createdAt: 1, reasons }] }
    }, { ordinaryGenerations: 3 })).toThrow()
})

it('binds the optimization cursor and cancellation to the original owner and rejects malformed work receipts', async () => {
  const owner = port(), service = new AgentMuxRpcService({ storageRecovery: owner }), signal = new AbortController().signal
  const method = 'storage.backup.optimize', cursor = 'b'.repeat(64)
  for (const invalid of ['', '../outside', cursor.toUpperCase(), cursor.slice(1), null, [cursor]]) {
    await expect(service.call(method, { cursor: invalid } as never, localUser)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  }
  expect(owner.optimizeNativeHistory).not.toHaveBeenCalled()
  await expect(service.call(method, { cursor }, { ...localUser, signal })).resolves.toEqual(optimization)
  expect(owner.optimizeNativeHistory).toHaveBeenCalledWith({ cursor }, signal)
  for (const malformed of [{ outcome: 'deleted' }, { outcome: 'unsupported' }, { probed: 0 }, { probed: 17 },
    { outcome: 'confirmed', nextCursor: null }, { nextCursor: cursor }, { hashedBytes: -1 },
    { archiveReadBytes: 0.5 }, { nextCursor: undefined }, { nextCursor: '../outside' }, { target: fixturePath('private/source') }]) {
    expect(() => parseStorageRecoveryResult(method, { ...optimization, ...malformed }, { cursor })).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  }
})

it('runs explicit optimization through the source CLI and Unix owner without taking a new backup', async () => {
  const root = await mkdtemp(fixturePath('tmp/amux-optimize-')), socket = join(root, 'control.sock')
  const owner = new AgentMuxStorageRecovery(join(root, 'backups'), 'original-namespace', [])
  const server = new AgentMuxControlServer({ socketPath: socket, storageRecovery: owner })
  try {
    await server.start()
    const cli = await runStorageSourceCli(root, socket, ['storage', 'backup', 'optimize'])
    expect(cli.code, cli.stderr).toBe(0)
    expect(JSON.parse(cli.stdout).result).toEqual({ outcome: process.platform === 'darwin' ? 'skipped' : 'unsupported',
      probed: 0, hashedBytes: 0, archiveReadBytes: 0, nextCursor: null })
    expect(await owner.inventory()).toEqual({ complete: true, generations: [] })
  } finally { await server.stop(); await owner.dispose(); await rm(root, { recursive: true, force: true }) }
})

it('reviews and applies recoverable history through the real source CLI and Unix owner', async () => {
  const root = await mkdtemp('/tmp/amux-retention-rpc-'), source = join(root, 'original'), socket = join(root, 'control.sock')
  const owner = new AgentMuxStorageRecovery(join(root, 'backups'), 'original-namespace', [{ id: 'original-owner',
    async capture(output) {
      const file = join(output, 'snapshot'); await snapshotRecoveryFile(source, file)
      return { revision: 'revision', gaps: [], members: [{ id: 'original', file, target: source, kind: 'file', capturedAt: Date.now() }] }
    }
  }])
  const server = new AgentMuxControlServer({ socketPath: socket, storageRecovery: owner })
  let client: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    await server.start()
    client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socket } })
    const initial = (await client.call('storage.retention.inspect', {})).policy
    expect(initial).toEqual({ ordinaryGenerations: 1, defaultOrdinaryGenerations: 1, configuration: 'default' })
    const { plan: increase } = await client.call('storage.retention.preview', { ordinaryGenerations: 2 })
    const { receipt } = await client.call('storage.retention.apply', { ordinaryGenerations: 2, planHash: increase.planHash })
    expect(receipt.policy).toEqual({ ordinaryGenerations: 2, defaultOrdinaryGenerations: 1, configuration: 'confirmed' })
    const cli = (action: string, ...args: string[]) => runStorageSourceCli(root, socket, ['storage', 'retention', action, ...args])
    const helpCases = [[['--help'], 'storage'], [['storage', '--help'], 'storage retention'],
      [['storage', 'retention', 'apply', '--help'], '--keep N --confirm-plan SHA256'], [['storage', '--skill'], 'reclamation and a planHash']] as const
    await Promise.all(helpCases.map(async ([args, text]) => {
      const help = await runStorageSourceCli(root, socket, args)
      expect(help.code, help.stderr).toBe(0)
      expect(help.stdout).toContain(text)
    }))
    await writeFile(source, 'first recoverable point', { mode: 0o600 })
    const first = await owner.capture()
    await writeFile(source, 'second recoverable point', { mode: 0o600 })
    const latest = await owner.capture()
    const previewed = await cli('preview', '--keep', '1')
    expect(previewed.code, previewed.stderr + previewed.stdout).toBe(0)
    const { plan } = JSON.parse(previewed.stdout).result
    expect(plan).toMatchObject({ ordinaryGenerations: 1, removeGenerations: [{ generationId: first.generationId, createdAt: first.createdAt }],
      reclaimableObjectCount: 1, reclaimableBytes: Buffer.byteLength('first recoverable point') })
    expect((await client.call('storage.backup.list', {})).generations.map(point => point.generationId)).toEqual([latest.generationId, first.generationId])
    const stale = await cli('apply', '--keep', '1', '--confirm-plan', 'a'.repeat(64))
    expect(stale.code).not.toBe(0)
    expect(stale.stdout + stale.stderr).toContain('RECOVERY_RETENTION_PLAN_STALE')
    const applied = await cli('apply', '--keep', '1', '--confirm-plan', plan.planHash)
    expect(applied.code, applied.stderr + applied.stdout).toBe(0)
    expect(JSON.parse(applied.stdout).result.receipt).toMatchObject({ policy: { ordinaryGenerations: 1 }, removedGenerationIds: [first.generationId] })
    expect((await client.call('storage.backup.list', {})).generations.map(point => point.generationId)).toEqual([latest.generationId])
    expect(await readFile(source, 'utf8')).toBe('second recoverable point')
  } finally { await client?.dispose(); await server.stop(); await owner.dispose(); await rm(root, { recursive: true, force: true }) }
}, 40_000)

it('previews which original source or missing files each extra point protects through the CLI', async () => {
  const root = await mkdtemp('/tmp/amux-extra-source-'), socket = join(root, 'control.sock')
  let cut = 0
  const sources = ['notes', 'drafts'].map(id => ({ id, async capture(output: string) {
    const complete = id === 'notes' ? cut === 0 : cut === 1
    const names = complete ? ['current', 'previous'] : ['current']
    const members = await Promise.all(names.map(async name => {
      const file = join(output, name)
      await writeFile(file, id + name, { mode: 0o600 })
      return { id: name, target: join(root, id, name), file, kind: 'file' as const, capturedAt: Date.now() }
    }))
    return { revision: String(cut), members, gaps: complete ? [] : [{ sourceId: id, code: 'RECOVERY_SOURCE_UNAVAILABLE' }] }
  }}))
  const owner = new AgentMuxStorageRecovery(join(root, 'backups'), 'original-namespace', sources, 2)
  const server = new AgentMuxControlServer({ socketPath: socket, storageRecovery: owner })
  try {
    await server.start()
    const generations = []
    for (; cut < 4; cut++) generations.push(await owner.capture())
    const before = await owner.list()
    const cli = await runStorageSourceCli(root, socket, ['storage', 'retention', 'preview', '--keep', '2'])
    expect(cli.code, cli.stderr).toBe(0)
    const extras = JSON.parse(cli.stdout).result.plan.extraRetainedGenerations
    expect(extras).toHaveLength(2)
    for (const [index, sourceId] of ['notes', 'drafts'].entries()) {
      expect(extras).toContainEqual(expect.objectContaining({ generationId: generations[index]!.generationId,
        sources: [{ sourceId, latestComplete: true, memberCount: 1 }] }))
    }
    expect(await owner.list()).toEqual(before)
  } finally { await server.stop(); await owner.dispose(); await rm(root, { recursive: true, force: true }) }
}, 40_000)

it('captures real admitted files through Unix RPC and the source CLI with explicit gaps and no private bytes', async () => {
  const root = await mkdtemp('/tmp/amux-storage-rpc-'), source = join(root, 'original-private.txt'), socket = join(root, 'control.sock')
  for (const name of Object.keys(process.env)) if (/^(AGENTMUX_|CTXMUX_)/u.test(name) && !name.startsWith('AGENTMUX_TEST_')) vi.stubEnv(name, undefined)
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'state')); vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', root)
  const body = 'synthetic original body; never a public backup payload'
  const captured = Promise.withResolvers<void>(), releaseCapture = Promise.withResolvers<void>()
  let pauseCapture = false
  await writeFile(source, body, { mode: 0o600 })
  const owner = new AgentMuxStorageRecovery(join(root, 'backups'), 'original-namespace', [{ id: 'original-owner',
    async capture(output) { const file = join(output, 'snapshot'); await snapshotRecoveryFile(source, file)
      if (pauseCapture) { captured.resolve(); await releaseCapture.promise }
      return { revision: 'original-revision', members: [{ id: 'original-private', file, target: source, kind: 'file', capturedAt: Date.now() }],
        gaps: [{ sourceId: 'original-owner', memberId: 'explicit-unavailable-member', code: 'RECOVERY_SOURCE_UNAVAILABLE' }] } }
  }])
  const server = new AgentMuxControlServer({ socketPath: socket, storageRecovery: owner })
  let client: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    await server.start(); client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socket } })
    const created = await runStorageSourceCli(root, socket, ['storage', 'backup', 'create'])
    expect(created.code, created.stderr + created.stdout).toBe(0)
    const generation = JSON.parse(created.stdout).result.generation as RecoveryGeneration
    expect(generation).toMatchObject({ memberCount: 1, gaps: [{ sourceId: 'original-owner', code: 'RECOVERY_SOURCE_UNAVAILABLE' }] })
    expect(await client.call('storage.backup.list', {})).toEqual({ complete: true,
      generations: [{ ...await owner.inspect(generation.generationId), verification: 'manifest-only' }] })
    const inspect = await runStorageSourceCli(root, socket, ['storage', 'backup', 'inspect', '--generation', generation.generationId])
    expect(inspect.code, inspect.stderr + inspect.stdout).toBe(0)
    expect(JSON.parse(inspect.stdout).result.generation).toEqual(await owner.inspect(generation.generationId))
    expect((await client.call('storage.recovery.status', {})).status).toMatchObject({ state: 'unavailable', lastGeneration: generation, issue: 'RECOVERY_COVERAGE_INCOMPLETE' })
    for (const output of [created.stdout, inspect.stdout]) { expect(output).not.toContain(body); expect(output).not.toContain(source); expect(output).not.toContain('privateKey') }
    expect(await readFile(source, 'utf8')).toBe(body)
    pauseCapture = true
    const capturing = client.call('storage.backup.create', {})
    try {
      await captured.promise
      expect((await client.call('storage.backup.list', {})).generations).toHaveLength(1)
      await expect(client.call('storage.backup.list', { requireIdle: true })).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_BUSY' })
    } finally { releaseCapture.resolve(); await capturing }
    const { generation: latest } = await capturing
    expect(latest.generationId).not.toBe(generation.generationId)
    const listed = await runStorageSourceCli(root, socket, ['storage', 'backup', 'list', '--require-idle'])
    expect(listed.code, listed.stderr + listed.stdout).toBe(0)
    expect(JSON.parse(listed.stdout).result).toMatchObject({ complete: true, generations: [{ generationId: latest.generationId }] })
  } finally { await client?.dispose(); await server.stop(); await owner.dispose(); await rm(root, { recursive: true, force: true }) }
}, 40_000)

it('exports and releases only the exact private local source capture over the real source CLI', async () => {
  const root = await mkdtemp('/tmp/amux-storage-export-'), socket = join(root, 'control.sock'), source = join(root, 'original-source'), file = join(root, 'private-export')
  const body = 'synthetic source body retained across export release'
  await writeFile(source, body, { mode: 0o600 })
  const inspect = vi.fn(async () => { const stat = await lstat(source); return { revision: JSON.stringify([stat.ino, stat.size, stat.mtimeMs]) } })
  const capture = vi.fn(async (captureId: string) => {
    await writeFile(file, await readFile(source), { mode: 0o600 })
    return { captureId, leaseId, revision: 'original-source-revision', members: [{ id: 'original-member', file, target: source, kind: 'file' as const, capturedAt: 1, revision: 'original-file-stamp' }], gaps: [] }
  })
  const release = vi.fn(async (lease: typeof exportLease) => { expect(lease).toEqual(exportLease); await rm(file); return { released: true } })
  const server = new AgentMuxControlServer({ socketPath: socket, storageRecoveryExports: { inspect, capture, release,
    prepare: exportPort().prepare, restore: exportPort().restore } })
  try {
    await server.start()
    const observed = await runStorageSourceCli(root, socket, ['storage', 'source', 'inspect'])
    expect(observed.code, observed.stderr + observed.stdout).toBe(0)
    expect(JSON.parse(observed.stdout).result).toHaveProperty('revision')
    expect(inspect).toHaveBeenCalledOnce(); expect(capture).not.toHaveBeenCalled()
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
    const exported = await runStorageSourceCli(root, socket, ['storage', 'source', 'capture', '--capture', 'original-capture'])
    expect(exported.code, exported.stderr + exported.stdout).toBe(0)
    const receipt = JSON.parse(exported.stdout).result
    expect(receipt).toMatchObject({ ...exportLease, members: [{ file, target: source, revision: 'original-file-stamp' }] })
    expect(exported.stdout).not.toContain(body)
    expect(await readFile(file, 'utf8')).toBe(body)
    const released = await runStorageSourceCli(root, socket, ['storage', 'source', 'release', '--capture', receipt.captureId, '--lease', receipt.leaseId])
    expect(released.code, released.stderr + released.stdout).toBe(0)
    expect(JSON.parse(released.stdout).result).toEqual({ released: true })
    expect(await readFile(source, 'utf8')).toBe(body)
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(capture).toHaveBeenCalledWith('original-capture'); expect(release).toHaveBeenCalledOnce()
  } finally { await server.stop(); await rm(root, { recursive: true, force: true }) }
}, 40_000)

it('prepares and restores exact original source members through real Unix CLI with same-operation receipts', async () => {
  const root = await mkdtemp('/tmp/amux-source-restore-cli-'), socket = join(root, 'control.sock'), owner = exportPort()
  const server = new AgentMuxControlServer({ socketPath: socket, storageRecoveryExports: owner })
  try {
    await server.start()
    const preparing = join(root, 'prepare.json'), restoring = join(root, 'restore.json')
    await writeFile(preparing, JSON.stringify(input('storage.source.prepare')), { mode: 0o600 })
    await writeFile(restoring, JSON.stringify(input('storage.source.restore')), { mode: 0o600 })
    const prepared = await runStorageSourceCli(root, socket, ['storage', 'source', 'prepare', '--input', preparing])
    expect(prepared.code, prepared.stderr).toBe(0)
    expect(JSON.parse(prepared.stdout).result).toEqual({ ...exportLease, result: { state: 'prepared', members: [originalMember] } })
    expect(owner.prepare).toHaveBeenCalledExactlyOnceWith('original-capture', [originalMember])
    const restored = await runStorageSourceCli(root, socket, ['storage', 'source', 'restore', '--input', restoring])
    expect(restored.code, restored.stderr).toBe(0)
    expect(JSON.parse(restored.stdout).result).toEqual({ outcome: 'restored' })
    expect(owner.restore).toHaveBeenCalledExactlyOnceWith(originalMember)
    expect(owner.capture).not.toHaveBeenCalled()
  } finally { await server.stop(); await rm(root, { recursive: true, force: true }) }
}, 40_000)

it('rejects a preparation that changes the frozen target, operation or member selection and preserves exact unavailable selectors', () => {
  const params = { captureId: 'original-capture', members: [originalMember] }
  for (const changed of [{ target: '/another/original' }, { operationId: 'another-operation' }, { id: 'another-member' }])
    expect(() => parseRpcNativeResult('storage.source.prepare', { ...exportLease, result: { state: 'prepared', members: [{ ...originalMember, ...changed }] } }, params)).toThrow()
  for (const members of [[], [originalMember, originalMember]])
    expect(() => parseRpcNativeResult('storage.source.prepare', { ...exportLease, result: { state: 'prepared', members } }, params)).toThrow()
  expect(parseRpcNativeResult('storage.source.prepare', { ...exportLease, result: { state: 'unavailable', selectors: [{ memberId: originalMember.id, agentSessionId: 'original-session', reason: 'DESKTOP_DOCUMENT_ALREADY_OPEN' }] } }, params)).toMatchObject({ result: { state: 'unavailable', selectors: [{ memberId: originalMember.id, agentSessionId: 'original-session' }] } })
  expect(() => parseRpcNativeResult('storage.source.restore', true, { member: originalMember })).toThrow()
})
