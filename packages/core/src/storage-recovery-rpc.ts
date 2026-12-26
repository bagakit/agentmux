import { parseAuthorityHistory, parseAuthorityHistoryInput, type AuthorityHistoryInput, type AuthorityHistory } from './agent-authority-history.js'
import { AgentMuxError } from './errors.js'
import { archiveProbeLimit, optimizationOutcomes, type RecoveryOptimization } from './storage-optimization.js'
import { rpcRecord } from './rpc-data.js'
import { isAbsolute } from 'node:path'
import { isObjectId } from './object-id.js'
import type { AgentMuxStorageRecovery, RecoveryGeneration, RecoveryGap, RecoveryStatus, RecoverySourceMember, RecoveryRestoreMember, RecoveryPreparation,
  RecoveryRetentionPlan, RecoveryRetentionPolicy, RecoveryRetentionResult } from './storage-recovery.js'
import type { RestorePreflight, RestoreObservation } from './storage-restore.js'
import type { SigningRecoveryView, SigningReplacementRequest } from './agent-signing-recovery.js'

export const STORAGE_RECOVERY_METHODS = {
  'storage.backup.create': 'long', 'storage.backup.list': 'long',
  'storage.backup.inspect': 'long', 'storage.backup.optimize': 'long', 'storage.recovery.status': 'short',
  'storage.authority.history': 'long',
  'storage.signing.inspect': 'long', 'storage.signing.replace': 'long',
  'storage.retention.inspect': 'long', 'storage.retention.preview': 'long', 'storage.retention.apply': 'long',
  'storage.source.capture': 'long', 'storage.source.release': 'long', 'storage.source.inspect': 'short',
  'storage.source.prepare': 'long', 'storage.source.restore': 'long',
  'storage.restore.preflight': 'long', 'storage.restore.apply': 'long', 'storage.restore.inspect': 'long', 'storage.backup.import': 'long'
} as const
export type StorageRecoveryMethod = keyof typeof STORAGE_RECOVERY_METHODS
export type StorageRecoveryParamsMap = {
  'storage.backup.optimize': { cursor?: string }
  'storage.backup.create': Record<string, never>
  'storage.backup.list': { requireIdle?: true }
  'storage.backup.inspect': { generationId: string }
  'storage.recovery.status': Record<string, never>
  'storage.authority.history': AuthorityHistoryInput
  'storage.signing.inspect': { operationId?: string }
  'storage.signing.replace': SigningReplacementRequest
  'storage.retention.inspect': Record<string, never>
  'storage.retention.preview': Parameters<AgentMuxStorageRecovery['retentionPreview']>[0]
  'storage.retention.apply': Parameters<AgentMuxStorageRecovery['retentionApply']>[0]
  'storage.source.capture': { captureId: string }
  'storage.source.release': StorageRecoveryLease
  'storage.source.inspect': Record<string, never>
  'storage.source.prepare': { captureId: string; members: RecoveryRestoreMember[] }
  'storage.source.restore': { member: RecoveryRestoreMember }
  'storage.restore.preflight': RestorePreflight
  'storage.restore.apply': { operationId: string }
  'storage.restore.inspect': { operationId: string }
  'storage.backup.import': { sourcePath: string; sha256: string }
}
export type StorageRecoveryResultMap = {
  'storage.backup.optimize': RecoveryOptimization
  'storage.backup.create': { generation: RecoveryGeneration }
  'storage.backup.list': Awaited<ReturnType<AgentMuxStorageRecovery['inventory']>>
  'storage.backup.inspect': { generation: RecoveryGeneration }
  'storage.recovery.status': { status: RecoveryStatus }
  'storage.authority.history': AuthorityHistory
  'storage.signing.inspect': SigningRecoveryView
  'storage.signing.replace': SigningRecoveryView
  'storage.retention.inspect': { policy: RecoveryRetentionPolicy }
  'storage.retention.preview': { plan: RecoveryRetentionPlan }
  'storage.retention.apply': { receipt: RecoveryRetentionResult }
  'storage.source.capture': StorageRecoveryExport
  'storage.source.release': { released: boolean }
  'storage.source.inspect': { revision: string }
  'storage.source.prepare': StorageRecoveryLease & { result: RecoveryPreparation }
  'storage.source.restore': { outcome: 'restored' | 'same' | 'conflict' }
  'storage.restore.preflight': { operation: RestoreObservation }
  'storage.restore.apply': { operation: RestoreObservation }
  'storage.restore.inspect': { operation: RestoreObservation }
  'storage.backup.import': { generation: RecoveryGeneration }
}
/** Borrow the original owner; no public path, source, manifest or signing material is accepted. */
export type StorageRecoveryPort = Pick<AgentMuxStorageRecovery, 'capture' | 'inventory' | 'inspect' | 'status' | 'restorePreflight' | 'restoreApply' | 'restoreInspect' | 'importSessionBackup' |
  'optimizeNativeHistory' | 'retentionInspect' | 'retentionPreview' | 'retentionApply'>
/** Private local source bridge only; these paths never enter public backup metadata. */
export type StorageRecoveryLease = { captureId: string; leaseId: string }
export type StorageRecoveryExport = StorageRecoveryLease & { revision: string; members: RecoverySourceMember[]; gaps: RecoveryGap[] }
export type StorageRecoveryExportsPort = {
  inspect(): Promise<{ revision: string }>
  capture(captureId: string): Promise<StorageRecoveryExport>
  release(lease: StorageRecoveryLease): Promise<{ released: boolean }>
  prepare(captureId: string, members: RecoveryRestoreMember[]): Promise<StorageRecoveryResultMap['storage.source.prepare']>
  restore(member: RecoveryRestoreMember): Promise<'restored' | 'same' | 'conflict'>
}
export function isStorageRecoveryMethod(method: string): method is StorageRecoveryMethod { return Object.hasOwn(STORAGE_RECOVERY_METHODS, method) }
function invalid(): never { throw new AgentMuxError('The original storage recovery owner returned invalid facts.', 'CONTROL_PROTOCOL_ERROR') }
function identifier(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/u.test(value)) throw new AgentMuxError('An exact recovery generation ID is required.', code)
  return value
}
function lease(value: Record<string, unknown>, code = 'CONTROL_PROTOCOL_ERROR'): StorageRecoveryLease {
  if (!isObjectId(value.leaseId)) throw new AgentMuxError('An exact Desktop storage export lease is required.', code)
  return { captureId: identifier(value.captureId, code), leaseId: value.leaseId }
}
function string(value: unknown): string { if (typeof value !== 'string' || !value || value.includes('\0')) return invalid(); return value }
function count(value: unknown): number { if (!Number.isSafeInteger(value) || (value as number) < 0) return invalid(); return value as number }
function retentionCount(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new AgentMuxError('The recovery point window must be a positive whole number.', code)
  return value
}
function retentionHash(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) throw new AgentMuxError('An exact recovery retention preview digest is required.', code)
  return value
}
function optimizationCursor(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) throw new AgentMuxError('An exact history optimization cursor is required.', code)
  return value
}
const isSigningFingerprint = (value: unknown): value is string | null =>
  value === null || typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)

export function parseStorageRecoveryParams<M extends StorageRecoveryMethod>(method: M, value: unknown): StorageRecoveryParamsMap[M] {
  if (method === 'storage.authority.history') return parseAuthorityHistoryInput(value) as StorageRecoveryParamsMap[M]
  if (method === 'storage.signing.inspect' || method === 'storage.signing.replace') {
    const p = rpcRecord(value, method === 'storage.signing.inspect' ? ['operationId'] : ['operationId', 'runtimeId', 'expectedFingerprint'])
    if (method === 'storage.signing.inspect') return (p.operationId === undefined ? {} : {
      operationId: identifier(p.operationId, 'INVALID_CONTROL_REQUEST')
    }) as StorageRecoveryParamsMap[M]
    if (typeof p.runtimeId !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/u.test(p.runtimeId) || !isSigningFingerprint(p.expectedFingerprint))
      throw new AgentMuxError('Confirm the exact original Runtime and signing fingerprint before replacing its key.', 'INVALID_CONTROL_REQUEST')
    return { operationId: identifier(p.operationId, 'INVALID_CONTROL_REQUEST'), runtimeId: p.runtimeId,
      expectedFingerprint: p.expectedFingerprint } as StorageRecoveryParamsMap[M]
  }
  if (method === 'storage.backup.optimize') {
    const p = rpcRecord(value, ['cursor'])
    return (p.cursor === undefined ? {} : { cursor: optimizationCursor(p.cursor, 'INVALID_CONTROL_REQUEST') }) as StorageRecoveryParamsMap[M]
  }
  if (method === 'storage.backup.list') {
    const p = rpcRecord(value, ['requireIdle'])
    if (p.requireIdle !== undefined && p.requireIdle !== true) throw new AgentMuxError('Require an idle recovery owner using true.', 'INVALID_CONTROL_REQUEST')
    return (p.requireIdle ? { requireIdle: true } : {}) as StorageRecoveryParamsMap[M]
  }
  if (method === 'storage.retention.preview' || method === 'storage.retention.apply') {
    const fields = ['ordinaryGenerations', 'compactUnboundGenerations']
    const p = rpcRecord(value, method === 'storage.retention.apply' ? [...fields, 'planHash'] : fields)
    const input: StorageRecoveryParamsMap['storage.retention.preview'] = {
      ordinaryGenerations: retentionCount(p.ordinaryGenerations, 'INVALID_CONTROL_REQUEST')
    }
    if (Object.hasOwn(p, 'compactUnboundGenerations')) {
      const ids = p.compactUnboundGenerations
      if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length)
        throw new AgentMuxError('Select one or more distinct original recovery generation IDs.', 'INVALID_CONTROL_REQUEST')
      input.compactUnboundGenerations = Array.from(ids, id => identifier(id, 'INVALID_CONTROL_REQUEST'))
    }
    return (method === 'storage.retention.apply' ? { ...input, planHash: retentionHash(p.planHash, 'INVALID_CONTROL_REQUEST') } : input) as StorageRecoveryParamsMap[M]
  }
  if (method === 'storage.source.release') return lease(rpcRecord(value, ['captureId', 'leaseId']), 'INVALID_CONTROL_REQUEST') as StorageRecoveryParamsMap[M]
  if (method === 'storage.source.prepare') {
    const p = rpcRecord(value, ['captureId', 'members'])
    if (!Array.isArray(p.members)) throw new AgentMuxError('Select the exact frozen original source members.', 'INVALID_CONTROL_REQUEST')
    const members = p.members.map(value => restoreMember(value, 'INVALID_CONTROL_REQUEST'))
    if (new Set(members.map(member => member.id)).size !== members.length || new Set(members.map(member => member.operationId)).size > 1) throw new AgentMuxError('One original operation must name each source member once.', 'INVALID_CONTROL_REQUEST')
    return { captureId: identifier(p.captureId, 'INVALID_CONTROL_REQUEST'), members } as StorageRecoveryParamsMap[M]
  }
  if (method === 'storage.source.restore') {
    const p = rpcRecord(value, ['member'])
    return { member: restoreMember(p.member, 'INVALID_CONTROL_REQUEST') } as StorageRecoveryParamsMap[M]
  }

  if (method === 'storage.backup.import') {
    const p = rpcRecord(value, ['sourcePath', 'sha256'])
    if (typeof p.sourcePath !== 'string' || !isAbsolute(p.sourcePath) || p.sourcePath.includes('\0') || !/^[a-f0-9]{64}$/u.test(String(p.sha256))) throw new AgentMuxError('Select the exact original local SQLite file and SHA256.', 'INVALID_CONTROL_REQUEST')
    return { sourcePath: p.sourcePath, sha256: String(p.sha256) } as StorageRecoveryParamsMap[M]
  }
  if (method === 'storage.restore.apply' || method === 'storage.restore.inspect') {
    const p = rpcRecord(value, ['operationId']); return { operationId: identifier(p.operationId, 'INVALID_CONTROL_REQUEST') } as StorageRecoveryParamsMap[M]
  }
  if (method === 'storage.restore.preflight') {
    const p = rpcRecord(value, ['operationId', 'generationId', 'manifestHash', 'selectors', 'inputs'])
    if (typeof p.manifestHash !== 'string' || !/^[a-f0-9]{64}$/u.test(p.manifestHash) || p.selectors !== undefined && !Array.isArray(p.selectors)) throw new AgentMuxError('An exact original manifest digest and selectors are required.', 'INVALID_CONTROL_REQUEST')
    return { operationId: identifier(p.operationId, 'INVALID_CONTROL_REQUEST'), generationId: identifier(p.generationId, 'INVALID_CONTROL_REQUEST'), manifestHash: p.manifestHash,
      ...(p.selectors === undefined ? {} : { selectors: (p.selectors as unknown[]).map(item => { const s = rpcRecord(item, ['sourceId', 'memberId']); return { sourceId: string(s.sourceId), memberId: string(s.memberId) } }) }),
      ...(p.inputs === undefined ? {} : { inputs: (() => { if (!Array.isArray(p.inputs)) throw new AgentMuxError('Original input selectors must be an array.', 'INVALID_CONTROL_REQUEST'); return p.inputs.map(item => { const s = rpcRecord(item, ['agentSessionId', 'runId', 'submissionId']); return { agentSessionId: string(s.agentSessionId), runId: string(s.runId), submissionId: string(s.submissionId) } }) })() }) } as StorageRecoveryParamsMap[M]
  }
  const source = method === 'storage.source.capture'
  const p = rpcRecord(value, method === 'storage.backup.inspect' ? ['generationId'] : source ? ['captureId'] : [])
  return (method === 'storage.backup.inspect' ? { generationId: identifier(p.generationId, 'INVALID_CONTROL_REQUEST') }
    : source ? { captureId: identifier(p.captureId, 'INVALID_CONTROL_REQUEST') } : {}) as StorageRecoveryParamsMap[M]
}
function sourceMember(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): RecoverySourceMember {
  const member = rpcRecord(value, ['id', 'file', 'target', 'kind', 'capturedAt', 'revision'], code)
  const text = (value: unknown): string => { if (typeof value !== 'string' || !value || value.includes('\0')) throw new AgentMuxError('The exact original source member is unconfirmed.', code); return value }
  const file = text(member.file), target = text(member.target)
  if (!isAbsolute(file) || !isAbsolute(target) || !['file', 'session-database'].includes(member.kind as string) || !Number.isSafeInteger(member.capturedAt) || Number(member.capturedAt) < 0) throw new AgentMuxError('The original source member requires exact local paths and kind.', code)
  return { id: text(member.id), file, target, kind: member.kind as RecoverySourceMember['kind'], capturedAt: member.capturedAt as number,
    ...(member.revision === undefined ? {} : { revision: text(member.revision) }) }
}
function restoreMember(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): RecoveryRestoreMember {
  const member = rpcRecord(value, ['id', 'file', 'target', 'kind', 'capturedAt', 'revision', 'sha256', 'operationId', 'originalSHA256'], code)
  if (typeof member.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(member.sha256)) throw new AgentMuxError('The exact original source digest is required.', code)
  if (member.originalSHA256 !== undefined && !/^[a-f0-9]{64}$/u.test(String(member.originalSHA256))) throw new AgentMuxError('The admitted original source digest is invalid.', code)
  const { sha256: _sha256, operationId: _operationId, originalSHA256, ...base } = member
  return { ...sourceMember(base, code), sha256: member.sha256, operationId: identifier(member.operationId, code), ...(originalSHA256 === undefined ? {} : { originalSHA256: String(originalSHA256) }) }
}
function preparation(value: unknown, original: RecoveryRestoreMember[]): RecoveryPreparation {
  const p = rpcRecord(value, ['state', 'members', 'metadata', 'selectors'], 'CONTROL_PROTOCOL_ERROR')
  if (p.state === 'unavailable') {
    if (p.members !== undefined || p.metadata !== undefined || !Array.isArray(p.selectors) || p.selectors.length === 0) return invalid()
    return { state: 'unavailable', selectors: p.selectors.map(value => {
      const s = rpcRecord(value, ['memberId', 'agentSessionId', 'reason'], 'CONTROL_PROTOCOL_ERROR')
      if (s.memberId !== undefined && !original.some(member => member.id === s.memberId)) return invalid()
      return { ...(s.memberId === undefined ? {} : { memberId: string(s.memberId) }), ...(s.agentSessionId === undefined ? {} : { agentSessionId: string(s.agentSessionId) }), reason: string(s.reason) }
    }) }
  }
  if (p.state !== 'prepared' || p.selectors !== undefined || !Array.isArray(p.members) || p.members.length !== original.length) return invalid()
  const members = p.members.map(value => restoreMember(value))
  if (new Set(members.map(member => member.id)).size !== members.length || members.some(member => {
    const before = original.find(value => value.id === member.id)
    return !before || member.target !== before.target || member.kind !== before.kind || member.operationId !== before.operationId || member.capturedAt !== before.capturedAt || member.originalSHA256 !== before.originalSHA256
  })) return invalid()
  let metadata: Record<string, string | number | boolean> | undefined
  if (p.metadata !== undefined) {
    if (!p.metadata || typeof p.metadata !== 'object' || Array.isArray(p.metadata) || Object.values(p.metadata).some(value => !['string', 'number', 'boolean'].includes(typeof value) || typeof value === 'number' && !Number.isFinite(value))) return invalid()
    metadata = { ...p.metadata as Record<string, string | number | boolean> }
  }
  return { state: 'prepared', members, ...(metadata ? { metadata } : {}) }
}
function gap(value: unknown): RecoveryGap {
  const p = rpcRecord(value, ['sourceId', 'memberId', 'code'], 'CONTROL_PROTOCOL_ERROR')
  return { sourceId: string(p.sourceId), ...(p.memberId === undefined ? {} : { memberId: string(p.memberId) }), code: string(p.code) }
}
function generation(value: unknown): RecoveryGeneration {
  const p = rpcRecord(value, ['generationId', 'namespace', 'createdAt', 'memberCount', 'gaps', 'manifestHash', 'coverage', 'verification'], 'CONTROL_PROTOCOL_ERROR')
  if (!Array.isArray(p.gaps) || typeof p.manifestHash !== 'string' || !/^[a-f0-9]{64}$/u.test(p.manifestHash)) return invalid()
  if (p.verification !== undefined && !['members', 'manifest-only'].includes(String(p.verification))) return invalid()
  return { generationId: identifier(p.generationId), namespace: string(p.namespace), createdAt: count(p.createdAt), memberCount: count(p.memberCount), ...(p.verification === undefined ? {} : { verification: p.verification as 'members' | 'manifest-only' }),
    gaps: p.gaps.map(gap), manifestHash: p.manifestHash, ...(p.coverage === undefined ? {} : { coverage: (() => {
      if (!Array.isArray(p.coverage)) return invalid()
      return p.coverage.map(value => { const m = rpcRecord(value, ['sourceId', 'memberId', 'kind'], 'CONTROL_PROTOCOL_ERROR')
        if (!['file', 'session-database'].includes(String(m.kind))) return invalid()
        return { sourceId: string(m.sourceId), memberId: string(m.memberId), kind: m.kind as RecoverySourceMember['kind'] }
      }) })() }) }
}
function status(value: unknown): RecoveryStatus {
  const p = rpcRecord(value, ['state', 'lastGeneration', 'pending', 'issue', 'scope'], 'CONTROL_PROTOCOL_ERROR')
  if (!['idle', 'capturing', 'unavailable'].includes(p.state as string) || typeof p.pending !== 'boolean' || p.issue !== null && typeof p.issue !== 'string') return invalid()
  if (p.scope !== undefined && (p.scope !== 'summary' || p.lastGeneration !== null ||
      p.issue !== null && p.issue !== 'Review storage recovery as the local user.')) return invalid()
  return { ...(p.scope === 'summary' ? { scope: 'summary' as const } : {}), state: p.state as RecoveryStatus['state'], lastGeneration: p.lastGeneration === null ? null : generation(p.lastGeneration), pending: p.pending, issue: p.issue as string | null }
}
function retentionPolicy(value: unknown): RecoveryRetentionPolicy {
  const policy = rpcRecord(value, ['ordinaryGenerations', 'defaultOrdinaryGenerations', 'configuration'], 'CONTROL_PROTOCOL_ERROR')
  const { configuration } = policy
  if (configuration !== 'default' && configuration !== 'confirmed' && configuration !== 'existing') return invalid()
  const ordinaryGenerations = retentionCount(policy.ordinaryGenerations)
  const defaultOrdinaryGenerations = retentionCount(policy.defaultOrdinaryGenerations)
  if (configuration === 'default' && ordinaryGenerations !== defaultOrdinaryGenerations) return invalid()
  return { ordinaryGenerations, defaultOrdinaryGenerations, configuration }
}
function retentionPoint(point: Record<string, unknown>) {
  return { generationId: identifier(point.generationId), createdAt: count(point.createdAt) }
}
export function parseStorageRecoveryResult<M extends StorageRecoveryMethod>(method: M, value: unknown, params: StorageRecoveryParamsMap[M]): StorageRecoveryResultMap[M] {
  if (method === 'storage.authority.history') {
    const page = parseAuthorityHistory(value)
    const { before, limit = 50 } = params as AuthorityHistoryInput
    if (page.events.length > limit || before !== undefined && page.events.some(event => event.sequence >= before)) return invalid()
    return page as StorageRecoveryResultMap[M]
  }
  if (method === 'storage.backup.optimize') {
    const p = rpcRecord(value, ['outcome', 'probed', 'hashedBytes', 'archiveReadBytes', 'nextCursor'], 'CONTROL_PROTOCOL_ERROR')
    const outcome = optimizationOutcomes.find(item => item === p.outcome)
    const probed = count(p.probed), hashedBytes = count(p.hashedBytes), archiveReadBytes = count(p.archiveReadBytes)
    const nextCursor = p.nextCursor === null ? null : optimizationCursor(p.nextCursor)
    const cursor = (params as StorageRecoveryParamsMap['storage.backup.optimize']).cursor
    if (!outcome || probed > archiveProbeLimit || (outcome === 'unsupported' && probed)) return invalid()
    if (!probed && (hashedBytes || archiveReadBytes || nextCursor || (outcome !== 'unsupported' && outcome !== 'skipped'))) return invalid()
    if (outcome === 'confirmed' ? !nextCursor : nextCursor === cursor) return invalid()
    return { outcome, probed, hashedBytes, archiveReadBytes, nextCursor } as StorageRecoveryResultMap[M]
  }
  if (method === 'storage.signing.inspect' || method === 'storage.signing.replace') {
    const p = rpcRecord(value, ['runtimeId', 'state', 'fingerprint', 'recoveryGenerationIds', 'operation'], 'CONTROL_PROTOCOL_ERROR')
    if (!['available', 'missing', 'recoverable', 'unconfirmed', 'replacing'].includes(String(p.state)) ||
      !isSigningFingerprint(p.fingerprint) || !Array.isArray(p.recoveryGenerationIds) ||
      typeof p.runtimeId !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/u.test(p.runtimeId)) return invalid()
    const input = params as Partial<SigningReplacementRequest>
    if (input.runtimeId !== undefined && input.runtimeId !== p.runtimeId) return invalid()
    let operation: SigningRecoveryView['operation'] = null
    if (p.operation !== null) {
      const o = rpcRecord(p.operation, ['operationId', 'state', 'previousFingerprint', 'fingerprint'], 'CONTROL_PROTOCOL_ERROR')
      const operationId = identifier(o.operationId)
      if (!isSigningFingerprint(o.previousFingerprint) || !isSigningFingerprint(o.fingerprint) ||
        (o.state !== 'pending' && o.state !== 'complete') || (o.state === 'complete') !== (o.fingerprint !== null) ||
        (input.operationId !== undefined && input.operationId !== operationId)) return invalid()
      operation = { operationId, state: o.state, previousFingerprint: o.previousFingerprint, fingerprint: o.fingerprint }
    }
    return { runtimeId: p.runtimeId, state: p.state as SigningRecoveryView['state'], fingerprint: p.fingerprint,
      recoveryGenerationIds: p.recoveryGenerationIds.map(item => identifier(item)), operation } as StorageRecoveryResultMap[M]
  }
  if (method === 'storage.retention.inspect') {
    const result = rpcRecord(value, ['policy'], 'CONTROL_PROTOCOL_ERROR')
    return { policy: retentionPolicy(result.policy) } as StorageRecoveryResultMap[M]
  }
  if (method === 'storage.retention.preview') {
    const result = rpcRecord(value, ['plan'], 'CONTROL_PROTOCOL_ERROR')
    const p = rpcRecord(result.plan, ['ordinaryGenerations', 'planHash', 'policy', 'removeGenerations', 'extraRetainedGenerations', 'reclaimableObjectCount', 'reclaimableBytes'], 'CONTROL_PROTOCOL_ERROR')
    const { ordinaryGenerations } = params as StorageRecoveryParamsMap['storage.retention.preview']
    if (p.ordinaryGenerations !== ordinaryGenerations) return invalid()
    if (!Array.isArray(p.removeGenerations) || !Array.isArray(p.extraRetainedGenerations)) return invalid()
    const removeGenerations = p.removeGenerations.map(raw => retentionPoint(rpcRecord(raw, ['generationId', 'createdAt'], 'CONTROL_PROTOCOL_ERROR')))
    const extraRetainedGenerations = p.extraRetainedGenerations.map(raw => {
      const point = rpcRecord(raw, ['generationId', 'createdAt', 'reasons', 'sources', 'proposed'], 'CONTROL_PROTOCOL_ERROR')
      if (!Array.isArray(point.reasons) || !point.reasons.length || new Set(point.reasons).size !== point.reasons.length) return invalid()
      const reasons = point.reasons.map(reason => {
        if (reason === 'restore-operation' || reason === 'latest-complete' || reason === 'source-coverage' || reason === 'member-coverage') return reason
        return invalid()
      })
      if (point.proposed !== undefined && point.proposed !== true || point.sources !== undefined && !Array.isArray(point.sources)) return invalid()
      const sources = point.sources?.map(raw => {
        const item = rpcRecord(raw, ['sourceId', 'latestComplete', 'memberCount'], 'CONTROL_PROTOCOL_ERROR')
        const memberCount = count(item.memberCount)
        if (typeof item.latestComplete !== 'boolean' || !item.latestComplete && !memberCount ||
            item.latestComplete && !reasons.includes('source-coverage') || memberCount && !reasons.includes('member-coverage')) return invalid()
        return { sourceId: string(item.sourceId), latestComplete: item.latestComplete, memberCount }
      })
      if (sources && new Set(sources.map(source => source.sourceId)).size !== sources.length) return invalid()
      return { ...retentionPoint(point), reasons, ...(sources ? { sources } : {}), ...(point.proposed ? { proposed: true as const } : {}) }
    })
    const ids = [...removeGenerations, ...extraRetainedGenerations].map(point => point.generationId)
    if (new Set(ids).size !== ids.length) return invalid()
    return { plan: { ordinaryGenerations, planHash: retentionHash(p.planHash), policy: retentionPolicy(p.policy),
      removeGenerations, extraRetainedGenerations, reclaimableObjectCount: count(p.reclaimableObjectCount),
      reclaimableBytes: count(p.reclaimableBytes) } } as StorageRecoveryResultMap[M]
  }
  if (method === 'storage.retention.apply') {
    const result = rpcRecord(value, ['receipt'], 'CONTROL_PROTOCOL_ERROR')
    const r = rpcRecord(result.receipt, ['policy', 'removedGenerationIds', 'reclaimedObjectCount', 'reclaimedBytes'], 'CONTROL_PROTOCOL_ERROR')
    const policy = retentionPolicy(r.policy)
    if (policy.ordinaryGenerations !== (params as StorageRecoveryParamsMap['storage.retention.apply']).ordinaryGenerations || !Array.isArray(r.removedGenerationIds)) return invalid()
    const removedGenerationIds = r.removedGenerationIds.map(id => identifier(id))
    if (new Set(removedGenerationIds).size !== removedGenerationIds.length) return invalid()
    return { receipt: { policy, removedGenerationIds, reclaimedObjectCount: count(r.reclaimedObjectCount), reclaimedBytes: count(r.reclaimedBytes) } } as StorageRecoveryResultMap[M]
  }
  if (method === 'storage.source.prepare') {
    const p = rpcRecord(value, ['captureId', 'leaseId', 'result'], 'CONTROL_PROTOCOL_ERROR'), input = params as StorageRecoveryParamsMap['storage.source.prepare']
    if (p.captureId !== input.captureId) return invalid()
    return { ...lease(p), result: preparation(p.result, input.members) } as StorageRecoveryResultMap[M]
  }
  if (method === 'storage.source.restore') {
    const p = rpcRecord(value, ['outcome'], 'CONTROL_PROTOCOL_ERROR')
    if (!['restored', 'same', 'conflict'].includes(p.outcome as string)) return invalid()
    return { outcome: p.outcome } as StorageRecoveryResultMap[M]
  }

  if (method.startsWith('storage.restore.')) {
    const p = rpcRecord(value, ['operation'], 'CONTROL_PROTOCOL_ERROR'), o = rpcRecord(p.operation, ['operationId', 'generationId', 'manifestHash', 'state', 'items'], 'CONTROL_PROTOCOL_ERROR')
    if (o.operationId !== (params as { operationId: string }).operationId || !['prepared', 'applying', 'complete', 'unavailable', 'unknown'].includes(String(o.state)) || !Array.isArray(o.items) || !/^[a-f0-9]{64}$/u.test(String(o.manifestHash))) return invalid()
    const operation: RestoreObservation = { operationId: identifier(o.operationId), generationId: identifier(o.generationId), manifestHash: String(o.manifestHash), state: o.state as RestoreObservation['state'], items: o.items.map(value => {
      const i = rpcRecord(value, ['sourceId', 'memberId', 'state', 'code'], 'CONTROL_PROTOCOL_ERROR')
      if (!['missing', 'same', 'retained-current', 'unavailable', 'restored', 'unknown'].includes(String(i.state))) return invalid()
      return { sourceId: string(i.sourceId), memberId: string(i.memberId), state: i.state as RestoreObservation['items'][number]['state'], ...(i.code === undefined ? {} : { code: string(i.code) }) }
    }) }
    return { operation } as StorageRecoveryResultMap[M]
  }
  if (method === 'storage.source.inspect') {
    const p = rpcRecord(value, ['revision'], 'CONTROL_PROTOCOL_ERROR')
    return { revision: string(p.revision) } as StorageRecoveryResultMap[M]
  }
  if (method === 'storage.source.capture') {
    const p = rpcRecord(value, ['captureId', 'leaseId', 'revision', 'members', 'gaps'], 'CONTROL_PROTOCOL_ERROR')
    if (p.captureId !== (params as StorageRecoveryParamsMap['storage.source.capture']).captureId || !Array.isArray(p.members) || !Array.isArray(p.gaps)) return invalid()
    const members = p.members.map(value => sourceMember(value))
    if (new Set(members.map(member => member.id)).size !== members.length) return invalid()
    return { ...lease(p), revision: string(p.revision), members, gaps: p.gaps.map(gap) } as StorageRecoveryResultMap[M]
  }
  if (method === 'storage.source.release') {
    const p = rpcRecord(value, ['released'], 'CONTROL_PROTOCOL_ERROR')
    if (typeof p.released !== 'boolean') return invalid()
    return { released: p.released } as StorageRecoveryResultMap[M]
  }
  const p = rpcRecord(value, method === 'storage.backup.list' ? ['generations', 'complete'] :
    [method === 'storage.recovery.status' ? 'status' : 'generation'], 'CONTROL_PROTOCOL_ERROR')
  if (method === 'storage.recovery.status') return { status: status(p.status) } as StorageRecoveryResultMap[M]
  if (method === 'storage.backup.list') {
    if (!Array.isArray(p.generations) || typeof p.complete !== 'boolean') return invalid()
    const generations = p.generations.map(generation)
    if (new Set(generations.map(value => value.generationId)).size !== generations.length ||
        generations.some(value => value.coverage?.length !== value.memberCount)) return invalid()
    return { generations, complete: p.complete } as StorageRecoveryResultMap[M]
  }
  const result = generation(p.generation)
  if (method === 'storage.backup.inspect' && result.generationId !== (params as StorageRecoveryParamsMap['storage.backup.inspect']).generationId) return invalid()
  return { generation: result } as StorageRecoveryResultMap[M]
}
