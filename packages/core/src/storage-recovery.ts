import { BackupScheduler, digestPacedSources, type CaptureCost } from './storage-backup-scheduler.js'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, readFile, readdir, realpath, rm, unlink } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { AgentMuxError } from './errors.js'
import { durableWriteFile } from './durable-write.js'
import { readProtectedIdentityFile } from './immutable-identity-file.js'
import { isObjectId, mintObjectId } from './object-id.js'
import { createRequire } from 'node:module'
import { StorageRestoreOperations, type RestorePreflight, type RestoreObservation } from './storage-restore.js'
import { archiveProbeLimit, type RecoveryOptimization } from './storage-optimization.js'
import { archiveSizeLimit, compactRecoveryObject, isPrivateRecoveryArchive, type NativeOriginal } from './storage-recovery-compression.js'
import { planRecoveryCoverage, coverageOrigin, validRetainedCoverage, type RetainedCoverageOrigin } from './storage-recovery-coverage.js'

import { absent, automaticCapture, dataGeneration, hashOpenFile, hashRecoveryFile, invalid, issueCode, pendingCapture, providerSource, sessionSource, recoveryDigest,
  requireRecoverySpace, snapshotRecoveryFile, stamp, syncFile, syncPath, confirmRecoveryDirectory as confirmDirectoryAncestry,
  type RecoveryCaptureIdentity, type RecoveryDigest, type RecoveryGap, type RecoveryInputCuts, type RecoveryMember,
  type RecoverySource, type RecoverySourceMember } from './storage-snapshot.js'

export type { RecoveryOptimization } from './storage-optimization.js'
export type { RecoveryGap, RecoverySourceMember, RecoveryRestoreMember, RecoveryCaptureMember, RecoverySource,
  RecoveryRestoreContext, RecoveryInputCuts, RecoveryInputSelector, RecoveryPreparation, RecoveryMember } from './storage-snapshot.js'
export { recoveryDigest, hashRecoveryFile, confirmRecoveryDirectory, snapshotRecoveryFile, requireRecoverySpace,
  verifyRecoverySqlite, backupRecoverySqlite, snapshotRecoverySqlite, recoveryFileRevision, captureRecoveryFile,
  recoverySourceCapture, recoveryDirectorySource, restoreMissingRecoveryFile } from './storage-snapshot.js'

type RecoveryObjectCheck = { stamp: string; bytes: number; published?: true; storage?: 'compressed' | 'no-gain'; prefixMiss?: string }
type CaptureCosts = Map<string, CaptureCost>
function sourceCost(costs: CaptureCosts, sourceId: string): CaptureCost {
  let cost = costs.get(sourceId)
  if (!cost) costs.set(sourceId, cost = { elapsedMs: 0, hashedBytes: 0 })
  return cost
}
type NativeWork = { bytes: number; original?: NativeOriginal; longer?: RecoveryDigest; retry?: true }
const minimumArchiveBytes = 1024 * 1024
type ArchiveCandidates = {
  currentDatabase: string | undefined
  native: Map<string, RecoveryMember> | undefined
  objects: Map<string, NativeWork>
}
function collectArchive(candidates: ArchiveCandidates, source: string, member: RecoveryMember) {
  if (member.bytes < minimumArchiveBytes) return
  const history = candidates.native && source === providerSource && member.kind === 'file'
  const olderDatabase = candidates.currentDatabase && source === sessionSource && member.kind === 'session-database' &&
    member.sha256 !== candidates.currentDatabase && member.bytes < archiveSizeLimit
  if (history || olderDatabase) {
    const work = candidates.objects.get(member.sha256) ?? { bytes: member.bytes }
    // A matching path and ID are only a lookup hint. The proposed prefix must
    // still reproduce the complete old digest before replacing a single file.
    const next = history && candidates.native?.get(member.id)
    if (next && next.target === member.target && next.kind === 'file' && next.bytes > member.bytes)
      work.longer = { sha256: next.sha256, bytes: next.bytes }
    candidates.objects.set(member.sha256, work)
  }
}
export type RecoveryManifest = {
  schema: 'agentmux.recovery-generation.v1'; generationId: string; namespace: string; createdAt: number
  sources: { id: string; revision: string; capturedAt: number; members: RecoveryMember[]; bindingDigests?: Record<string, string> }[]
  gaps: RecoveryGap[]
  retainedProviderCoverage?: RetainedCoverageOrigin
  retainedSourceCoverage?: RetainedCoverageOrigin
}
export type RecoveryGeneration = { generationId: string; namespace: string; createdAt: number; memberCount: number; gaps: RecoveryGap[]; manifestHash: string;
  verification?: 'members' | 'manifest-only'; coverage?: Array<{ sourceId: string; memberId: string; kind: RecoverySourceMember['kind'] }> }
export type RecoveryStatus = { scope?: 'summary'; state: 'idle' | 'capturing' | 'unavailable'; lastGeneration: RecoveryGeneration | null; pending: boolean; issue: string | null }
const importedCoverageGap = 'RECOVERY_IMPORTED_ORIGINAL_PARTIAL_COVERAGE'
const defaultOrdinaryGenerations = 1
// A v1 reader on rollback accepts only its own count for 'default' over RPC.
// Keep its on-disk marker. Each version applies its own default on publication.
const v1DefaultWindow = 2
const previousOrdinaryGenerations = 5
export type RecoveryRetentionPolicy = {
  ordinaryGenerations: number
  defaultOrdinaryGenerations: number
  configuration: 'default' | 'confirmed' | 'existing'
}
type RecoveryRetentionPoint = Pick<RecoveryGeneration, 'generationId' | 'createdAt'>
export type RecoveryRetentionReason = 'restore-operation' | 'latest-complete' | 'source-coverage' | 'member-coverage'
export type RecoveryRetentionSource = { sourceId: string; latestComplete: boolean; memberCount: number }
type RetainedRecoveryPoint = RecoveryRetentionPoint & { reasons: RecoveryRetentionReason[]; sources?: RecoveryRetentionSource[]; proposed?: true }
type RetentionRequest = { ordinaryGenerations: number; compactUnboundGenerations?: string[] }
export type RecoveryRetentionPlan = {
  ordinaryGenerations: number
  policy: RecoveryRetentionPolicy
  planHash: string
  removeGenerations: RecoveryRetentionPoint[]
  extraRetainedGenerations: RetainedRecoveryPoint[]
  reclaimableObjectCount: number
  /** Logical size of the selected object files. */
  reclaimableBytes: number
}
export type RecoveryRetentionResult = {
  policy: RecoveryRetentionPolicy
  removedGenerationIds: string[]
  reclaimedObjectCount: number
  /** Logical size of object files whose unlink was durably acknowledged. */
  reclaimedBytes: number
}
type RetentionObject = { sha256: string; bytes: number }
type RetentionSelection = {
  newestOrdinary: RecoveryGeneration | null
  removed: RecoveryRetentionPoint[]
  extraRetained: RetainedRecoveryPoint[]
  referenced: Set<string>
  publications: RecoveryManifest[]
  evidence: {
    manifests: Array<{ generationId: string; manifestHash: string }>
    restoreReferences: Array<{ generationId: string; manifestHash: string }>
    publications: Array<{ generationId: string; manifestHash: string }>
  }
}
type RetentionEntry = RecoveryRetentionPoint & { manifest: RecoveryManifest; hash: string; revision: string }
// Plan only from retained objects, even if the original Provider has since gone
// away. Use the longest matching donor before trying to compress that donor.
function nativeOptimizationPlan(entries: RetentionEntry[], revision: string | null) {
  const longest = new Map<string, RecoveryMember>(), excluded = new Set<string>()
  const key = (member: RecoveryMember) => JSON.stringify([member.id, member.target])
  for (const { manifest } of entries) for (const source of manifest.sources) for (const member of source.members) {
    if (source.id !== providerSource || member.kind !== 'file') excluded.add(member.sha256)
    else if (member.bytes >= minimumArchiveBytes) {
      const id = key(member)
      if ((longest.get(id)?.bytes ?? 0) < member.bytes) longest.set(id, member)
    }
  }
  const objects = new Map<string, NativeWork>()
  for (const { manifest } of entries) for (const source of manifest.sources) {
    if (source.id !== providerSource) continue
    for (const member of source.members) {
      if (member.bytes < minimumArchiveBytes || excluded.has(member.sha256)) continue
      const donor = longest.get(key(member)), work = objects.get(member.sha256) ?? { bytes: member.bytes }
      if (work.bytes !== member.bytes) invalid('Retained history sizes disagree.')
      if (donor && donor.bytes > member.bytes) work.longer = { sha256: donor.sha256, bytes: donor.bytes }
      objects.set(member.sha256, work)
    }
  }
  // Store one traversal of distinct digests, never the manifests or original paths.
  const catalog = recoveryDigest(JSON.stringify(entries.map(entry => entry.hash))), positions = new Map<string, number>()
  const items = [...objects].sort(([a, l], [b, r]) => l.bytes - r.bytes || a.localeCompare(b)).map(([sha256, work], index) => {
    const cursor = recoveryDigest(catalog + sha256)
    const fallback = work.longer && work.bytes < archiveSizeLimit ? recoveryDigest(catalog + sha256 + ':compress') : null
    positions.set(cursor, index)
    if (fallback) positions.set(fallback, index)
    return { sha256, work, cursor, fallback }
  })
  const manifests = entries.map(({ generationId, revision }) => ({ generationId, revision }))
  return { revision, manifests, positions, items }
}

const retentionPoint = ({ generationId, createdAt }: RecoveryRetentionPoint): RecoveryRetentionPoint => ({ generationId, createdAt })
function isOrdinaryGenerationCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}
function retentionUnconfirmed(cause: unknown): AgentMuxError {
  return Object.assign(new AgentMuxError('The recovery owner could not confirm the retention result. Inspect its current policy and retained generations, then preview again.', 'RECOVERY_RETENTION_UNCONFIRMED'), { cause })
}
const native = createRequire(import.meta.url)('fs-native-extensions') as { tryLock(fd: number): boolean }

// Observation time alone never advances coverage. Source revisions include
// owner-specific dependencies that content hashes by themselves cannot prove.
function sameSource(previous: RecoveryManifest['sources'][number], revision: string, members: RecoveryMember[]): boolean {
  return previous.revision === revision && previous.members.length === members.length && members.every((member, index) => {
    const before = previous.members[index]!
    return before.id === member.id && before.target === member.target && before.kind === member.kind &&
      before.revision === member.revision && before.sha256 === member.sha256 && before.bytes === member.bytes
  })
}

export class AgentMuxStorageRecovery {
  private readonly restoreOperations = new StorageRestoreOperations(this, id => this.sources.get(id), error => { this.restoreCleanupIssue ??= issueCode(error) })
  private readonly sources = new Map<string, RecoverySource>()
  private scheduler: BackupScheduler | undefined
  private startupMaintenance = true
  private capturing: Promise<RecoveryGeneration> | undefined
  private lastGeneration: RecoveryGeneration | null = null
  // An offline import is visible in status but cannot supply live sources to a later incremental capture.
  private captureBaseline: RecoveryGeneration | null = null
  private failure: string | null = null
  private maintenanceIssue: string | null = null
  private stagingIssue: string | null = null
  private restoreCleanupIssue: string | null = null
  private disposed = false
  private activeAllSources = false
  private readonly objectChecks = new Map<string, RecoveryObjectCheck>()
  private readonly nativeWork = new Map<string, NativeWork>()
  private optimizing: AbortController | undefined
  private maintaining: Promise<void> | undefined
  private unconfirmedObject: RecoveryDigest | undefined
  private optimizationPlan: ReturnType<typeof nativeOptimizationPlan> | undefined
  constructor(readonly directory: string, readonly namespace: string, sources: readonly RecoverySource[], private readonly defaultRetention = defaultOrdinaryGenerations,
    readonly inputCuts?: RecoveryInputCuts) {
    if (!isAbsolute(directory) || !namespace || !isOrdinaryGenerationCount(defaultRetention)) invalid('Recovery requires its original namespace and a positive ordinary generation count.')
    for (const source of sources) { if (!source.id || this.sources.has(source.id)) invalid('Recovery source identities must be unique.'); this.sources.set(source.id, source) }
  }
  /**
   * Read retained recovery points and choose the scheduling mode. Call
   * `start({ automatic: true })` to watch sources and schedule captures.
   * Unlike earlier releases, `start()` selects manual mode and stops prior
   * watches and timers. Explicit capture and restore work in either mode.
   */
  start(options?: { automatic: boolean | undefined }): void {
    if (this.disposed) return
    // A retained recovery point remains visible with the scheduler off.
    void this.scanGenerations(false, async id => {
      const { manifest, hash } = await this.readManifest(id, false, new Set())
      return { ...retentionPoint(manifest), point: coverageOrigin(manifest) ? null : this.summary(manifest, hash, 'status') }
    }).then(({ generations }) => {
      const point = generations.find(entry => entry.point)?.point
      if (!this.lastGeneration && point) {
        this.lastGeneration = point
        if (!point.gaps.some(gap => gap.code === importedCoverageGap)) this.captureBaseline = point
      }
    }).catch(error => { this.failure = issueCode(error) })
    if (options?.automatic === true) {
      if (this.scheduler) return
      this.scheduler = new BackupScheduler(this.sources, () => { void this.runCapture(true, true).catch(() => {}) })
      this.scheduler.watch()
    } else if (this.scheduler) this.stopAutomatic()
  }

  private stopAutomatic(): void {
    this.optimizing?.abort()
    this.nativeWork.clear()
    const previous = this.scheduler
    this.scheduler = undefined
    const issue = previous?.dispose()
    if (issue) this.failure = issue
  }

  /** Notify an active scheduler. Calling `changed()` no longer starts one. */
  changed(sourceId?: string): void {
    this.scheduler?.changed(sourceId)
  }

  status(): RecoveryStatus {
    const incomplete = this.lastGeneration?.gaps.some(gap => gap.code !== pendingCapture || !(this.capturing || this.scheduler?.pendingSource(gap.sourceId)))
    const issue = this.scheduler?.failedSubscriptions.values().next().value ?? this.failure ?? this.maintenanceIssue ?? this.stagingIssue ?? this.restoreCleanupIssue ??
      (this.unconfirmedObject ? 'RECOVERY_COMPACTION_UNCONFIRMED' : null) ??
      (incomplete ? 'RECOVERY_COVERAGE_INCOMPLETE' : null)
    return { state: this.capturing ? 'capturing' : issue ? 'unavailable' : 'idle',
      lastGeneration: this.lastGeneration, pending: this.scheduler?.pending ?? false, issue }
  }
  async dispose(): Promise<void> {
    this.disposed = true
    this.optimizationPlan = undefined
    this.stopAutomatic()
    await this.capturing?.catch(() => {})
    await this.maintaining
  }
  capture(options?: { changedOnly: true }): Promise<RecoveryGeneration> {
    return this.runCapture(!!options, false)
  }
  private async runCapture(changedOnly: boolean, automatic: boolean): Promise<RecoveryGeneration> {
    if (this.disposed) throw new AgentMuxError('The recovery owner has closed. Retry at the original owner.', 'STORAGE_RECOVERY_BUSY')
    if (!changedOnly) this.optimizing?.abort()
    if (this.capturing) {
      if (changedOnly || this.activeAllSources) return await this.capturing
      // A background cut can yield to the foreground reserve. Its result
      // cannot satisfy or reject a queued explicit request for all sources.
      await this.capturing.catch(() => {})
      return await this.capture()
    }
    const scheduler = this.scheduler
    const selected = scheduler?.begin(changedOnly && !!this.captureBaseline, automatic)
    this.activeAllSources = !automatic && selected === undefined
    const costs = new Map<string, CaptureCost>()
    const operation = this.withOwnerLock('write', () => automaticCapture.run(automatic, () => this.captureGeneration(selected, automatic, costs)), undefined, automatic)
    this.capturing = operation
    try {
      const result = await operation
      this.failure = null
      if (scheduler === this.scheduler) scheduler?.published(selected, result.gaps, costs)
      return result
    } catch (error) {
      this.failure = issueCode(error)
      if (scheduler === this.scheduler) scheduler?.failed(selected, costs, !!this.captureBaseline)
      throw error
    } finally {
      this.capturing = undefined
      // An explicit opt-in can install a new scheduler mid-copy.
      // Its timer may already have joined this capture. Re-arm any dirty work.
      this.scheduler?.finish(automatic && selected && scheduler === this.scheduler ? { selected, costs } : undefined)
      const nativeCost = costs.get(providerSource)
      this.scheduleNativeWork((nativeCost?.hashedBytes ?? 0) + (nativeCost?.archiveReadBytes ?? 0))
    }
  }
  private async withOwnerLock<T>(access: 'read' | 'write' | 'retention' | 'signing' | 'maintenance', action: () => Promise<T>, importSource?: string, automatic = false): Promise<T> {
    if (access !== 'read' && access !== 'maintenance') {
      // A new automatic observation must not keep cancelling the same bounded job.
      if (!automatic) this.optimizing?.abort()
      if (this.maintaining) await this.maintaining
    }
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const handle = await open(this.directory + '.owner.lock', 'a+', 0o600)
    try {
      if (!native.tryLock(handle.fd)) throw new AgentMuxError('The original recovery owner is completing maintenance. Inspect or retry the same operation.', 'STORAGE_RECOVERY_BUSY')
      if (access === 'write') {
        this.stagingIssue = null
        try { await this.reclaimAbandonedCaptures(importSource) }
        catch (error) { this.stagingIssue = issueCode(error) }
      }
      return await action()
    } finally { await handle.close() }
  }

  withSigningRecovery<T>(action: () => Promise<T>): Promise<T> {
    return this.withOwnerLock('signing', action)
  }

  async retentionInspect(): Promise<RecoveryRetentionPolicy> {
    return await this.withOwnerLock('read', async () => {
      const saved = await this.readRetentionPolicy()
      // Any retained candidate keeps the earlier window until an explicit preview verifies the archive.
      return saved ?? this.unsavedRetentionPolicy((await this.generationInventoryNames()).names.some(name => name.endsWith('.json')))
    })
  }

  async retentionPreview(input: RetentionRequest): Promise<RecoveryRetentionPlan> {
    return await this.withOwnerLock('read', async () => (await this.previewRetention(input)).plan)
  }

  async retentionApply(input: RetentionRequest & { planHash: string }): Promise<RecoveryRetentionResult> {
    return await this.withOwnerLock('retention', async () => {
      const { plan, selection, objects } = await this.previewRetention(input)
      if (input.planHash !== plan.planHash) throw new AgentMuxError('The original retained generations or references changed. Preview the current retention plan.', 'RECOVERY_RETENTION_PLAN_STALE')
      const policy: RecoveryRetentionPolicy = { ordinaryGenerations: input.ordinaryGenerations, defaultOrdinaryGenerations: this.defaultRetention, configuration: 'confirmed' }
      try {
        if (plan.policy.configuration !== 'confirmed' || plan.policy.ordinaryGenerations !== input.ordinaryGenerations)
          await this.saveRetentionPolicy(policy.ordinaryGenerations, 'confirmed')
        const reclaimed = await this.applyRetentionSelection(selection, objects)
        this.maintenanceIssue = null
        return { policy, removedGenerationIds: plan.removeGenerations.map(value => value.generationId),
          reclaimedObjectCount: reclaimed.length, reclaimedBytes: reclaimed.reduce((sum, object) => sum + object.bytes, 0) }
      } catch (cause) {
        this.maintenanceIssue = 'RECOVERY_RETENTION_UNCONFIRMED'
        throw retentionUnconfirmed(cause)
      }
    })
  }

  private async previewRetention({ ordinaryGenerations, compactUnboundGenerations }: RetentionRequest) {
    const unbound = new Set(compactUnboundGenerations)
    if (compactUnboundGenerations !== undefined && (!Array.isArray(compactUnboundGenerations) ||
        !unbound.size || unbound.size !== compactUnboundGenerations.length ||
        compactUnboundGenerations.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/u.test(id))))
      invalid('Select distinct original generations to compact unbound history.')
    if (!isOrdinaryGenerationCount(ordinaryGenerations)) invalid('Enter a positive whole number of ordinary recovery generations.')
    const generations = await this.retentionEntries()
    const policy = await this.readRetentionPolicy() ?? this.unsavedRetentionPolicy(generations.length > 0)
    const selection = await this.planRetention(generations, ordinaryGenerations, true, undefined, undefined, unbound)
    const objects = await this.unreferencedObjects(selection.referenced)
    const plan: RecoveryRetentionPlan = {
      ordinaryGenerations, policy, removeGenerations: selection.removed, extraRetainedGenerations: selection.extraRetained,
      reclaimableObjectCount: objects.length, reclaimableBytes: objects.reduce((sum, object) => sum + object.bytes, 0),
      planHash: recoveryDigest(JSON.stringify({ namespace: this.namespace, policy, ordinaryGenerations, ...(unbound.size && { compactUnboundGenerations: [...unbound].sort() }), ...selection.evidence,
        removed: selection.removed, extraRetained: selection.extraRetained, objects }))
    }
    return { plan, selection, objects }
  }

  private unsavedRetentionPolicy(hasHistory: boolean): RecoveryRetentionPolicy {
    return { ordinaryGenerations: hasHistory ? previousOrdinaryGenerations : this.defaultRetention,
      defaultOrdinaryGenerations: this.defaultRetention, configuration: hasHistory ? 'existing' : 'default' }
  }

  private async readRetentionPolicy(): Promise<RecoveryRetentionPolicy | null> {
    const path = join(this.directory, 'retention.json')
    try {
      const bytes = await readProtectedIdentityFile(path, 4096)
      if (bytes === null) return null
      const { schema, namespace, ordinaryGenerations, configuration } = JSON.parse(bytes) as Record<string, unknown>
      if (schema !== 'agentmux.recovery-retention.v1' || namespace !== this.namespace ||
        !isOrdinaryGenerationCount(ordinaryGenerations) || configuration !== 'default' && configuration !== 'confirmed')
        invalid('The original backup retention policy is unreadable.')
      // A previous replacement may be visible after its writer lost the directory ACK.
      await syncFile(path)
      if (configuration === 'default' && ordinaryGenerations === v1DefaultWindow && this.defaultRetention === defaultOrdinaryGenerations)
        return this.unsavedRetentionPolicy(false)
      return { ordinaryGenerations, defaultOrdinaryGenerations: configuration === 'default' ? ordinaryGenerations : this.defaultRetention, configuration }
    } catch (cause) { throw retentionUnconfirmed(cause) }
  }

  private async saveRetentionPolicy(ordinaryGenerations: number, configuration: 'default' | 'confirmed'): Promise<void> {
    await confirmDirectoryAncestry(this.directory)
    await durableWriteFile(join(this.directory, 'retention.json'), JSON.stringify({
      schema: 'agentmux.recovery-retention.v1', namespace: this.namespace, ordinaryGenerations, configuration
    }) + '\n', { mode: 0o600, requireDirectorySync: true })
  }

  private async retentionPolicyAfterPublication(generationId: string, generations?: readonly RecoveryRetentionPoint[]): Promise<RecoveryRetentionPolicy> {
    const saved = await this.readRetentionPolicy()
    if (saved) return saved
    const observed = generations ?? await this.retentionEntries()
    const policy = this.unsavedRetentionPolicy(observed.some(value => value.generationId !== generationId))
    if (policy.configuration === 'default') {
      const count = this.defaultRetention === defaultOrdinaryGenerations ? v1DefaultWindow : this.defaultRetention
      try { await this.saveRetentionPolicy(count, 'default') }
      catch (cause) { throw retentionUnconfirmed(cause) }
    }
    return policy
  }

  private async captureStagingDirectory(): Promise<string> {
    const directory = join(this.directory, 'pending')
    const root = await lstat(directory).catch(error => { if (absent(error)) return null; throw error })
    if (root && (!root.isDirectory() || (root.mode & 0o077) !== 0))
      throw new AgentMuxError('The recovery staging directory could not be confirmed.', 'RECOVERY_STAGING_UNCONFIRMED')
    return directory
  }

  private async reclaimAbandonedCaptures(importSource?: string): Promise<void> {
    // Capture and import hold this same kernel lock throughout staging.
    // Published recovery and admitted restores read objects or their own prepared paths.
    const staging = await this.captureStagingDirectory()
    const entries = await readdir(staging, { withFileTypes: true }).catch(error => { if (absent(error)) return []; throw error })
    const selected = new Set<string>()
    if (importSource && entries.length) {
      selected.add(relative(staging, importSource).split(sep)[0]!)
      const original = await realpath(importSource).catch(error => { if (absent(error)) return null; throw error })
      if (original) selected.add(relative(await realpath(staging), original).split(sep)[0]!)
    }
    let interrupted = false
    for (const entry of entries) {
      if (!entry.isDirectory() || !isObjectId(entry.name) || selected.has(entry.name)) continue
      const path = join(staging, entry.name)
      const attributes = await lstat(path).catch(error => { if (absent(error)) return null; throw error })
      if (attributes?.isDirectory() && (attributes.mode & 0o077) === 0 && await this.releaseCaptureStage(path)) interrupted = true
    }
    // A completed source may already have linked objects. The next writer
    // can be a short-lived restore owner, so finish this sweep under its lock.
    if (interrupted) await this.reclaimUnusedStorage('check', importSource)
  }

  private async releaseCaptureStage(path: string): Promise<boolean> {
    try { await rm(path, { recursive: true, force: true }); return true }
    catch (error) { this.stagingIssue ??= issueCode(error); return false }
  }
  private async requireCaptureSpace({ selected, importSource }: { selected?: ReadonlySet<string> | undefined; importSource?: string }): Promise<void> {
    // A snapshot can exceed the available space even above the reserve.
    // Only a capacity check or SQLITE_FULL proves this. A watch can also report ENOSPC.
    const retry = !importSource && this.captureBaseline?.gaps.some(({ sourceId, code }) =>
      code === 'RECOVERY_SPACE_UNAVAILABLE' && (!selected || selected.has(sourceId)))
    if (!retry) {
      try { await requireRecoverySpace(this.directory, 0n); return }
      catch (error) { if (issueCode(error) !== 'RECOVERY_SPACE_UNAVAILABLE') throw error }
    }
    await this.reclaimUnusedStorage('check', importSource)
    await requireRecoverySpace(this.directory, 0n)
  }
  private async reclaimUnusedStorage(objects: 'check' | 'prune-on-publication', importSource?: string, archives?: ArchiveCandidates): Promise<void> {
    if (objects === 'check') {
      try { await this.reclaimUnpublishedObjects(importSource, archives) }
      catch (error) { this.maintenanceIssue ??= issueCode(error) }
    }
    if (!importSource) {
      this.restoreCleanupIssue = null
      try { await this.restoreOperations.reclaimUnusedPreparations() }
      catch (error) { this.restoreCleanupIssue ??= issueCode(error) }
    }
  }
  private manifestPath(id: string): string { if (!/^[A-Za-z0-9_-]{1,100}$/u.test(id)) invalid('An exact recovery generation is required.'); return join(this.directory, 'generations', id + '.json') }
  blobPath(hash: string): string { if (!/^[a-f0-9]{64}$/u.test(hash)) invalid('Invalid recovery digest.'); return join(this.directory, 'objects', hash) }
  private async publishObject(path: string, cost: CaptureCost, publication: { linked: boolean }): Promise<RecoveryDigest> {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const generation = dataGeneration(file)
      const hashed = await hashOpenFile(file)
      cost.hashedBytes += hashed.bytes
      const blob = this.blobPath(hashed.sha256)
      // A collision must be verified independently, even on a clone-capable volume.
      try { await link(path, blob) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        return hashed
      }
      publication.linked = true
      if (generation !== undefined) {
        // The link and unlink change ctime. Only the same held inode with
        // unchanged native data generation can carry its digest across them.
        await unlink(path)
        const linked = await lstat(blob, { bigint: true })
        if (linked.isFile() && linked.size === BigInt(hashed.bytes) &&
            stamp(linked) === stamp(await file.stat({ bigint: true })) && dataGeneration(file) === generation)
          this.objectChecks.set(hashed.sha256, { bytes: hashed.bytes, stamp: stamp(linked) })
      }
      return hashed
    } finally { await file.close() }
  }
  private async objectAttributes(member: RecoveryDigest) {
    const before = await lstat(this.blobPath(member.sha256), { bigint: true })
    if (!before.isFile() || (before.mode & 0o077n) !== 0n) invalid('A recovery object is not a protected regular file.')
    if (!Number.isSafeInteger(member.bytes) || before.size !== BigInt(member.bytes)) invalid('A retained recovery member is corrupt or incomplete.')
    return before
  }
  private async verifyObject(member: RecoveryDigest, force = false, cost?: CaptureCost, retry = true): Promise<RecoveryObjectCheck> {
    const path = this.blobPath(member.sha256), before = await this.objectAttributes(member), checked = this.objectChecks.get(member.sha256)
    const observed = stamp(before), unchanged = checked?.stamp === observed && checked.bytes === member.bytes
    if (!force && unchanged) return checked
    const actual = await hashRecoveryFile(path)
    if (cost) cost.hashedBytes += actual.bytes
    const after = await lstat(path, { bigint: true })
    if (observed !== stamp(after)) {
      if (retry && before.ino !== after.ino) return this.verifyObject(member, true, cost, false)
      throw new AgentMuxError('A retained recovery member changed during inspection. Retry the same generation.', 'STORAGE_RECOVERY_BUSY')
    }
    if (actual.sha256 !== member.sha256 || actual.bytes !== member.bytes) invalid('A retained recovery member is corrupt or incomplete.')
    if (unchanged) return checked
    const verified = { stamp: observed, bytes: actual.bytes }
    this.objectChecks.set(member.sha256, verified)
    return verified
  }
  private async captureGeneration(selected: Set<string> | undefined, automatic: boolean, costs: CaptureCosts): Promise<RecoveryGeneration> {
    // Only this automatic operation pays for verification of retained history.
    // Concurrent inspections and manual operations keep their original scope.
    const automaticCosts = automatic ? costs : undefined
    await this.requireCaptureSpace({ selected })
    const generationId = mintObjectId(), output = join(await this.captureStagingDirectory(), generationId)
    await mkdir(output, { recursive: true, mode: 0o700 })
    const manifest: RecoveryManifest = { schema: 'agentmux.recovery-generation.v1', generationId, namespace: this.namespace, createdAt: Date.now(), sources: [], gaps: [] }
    const failedSubscriptions = new Map(this.scheduler?.failedSubscriptions)
    for (const [sourceId, code] of failedSubscriptions) manifest.gaps.push({ sourceId, code })
    const targets = new Set<string>()
    const acknowledged = new Map<string, RecoveryObjectCheck>()
    let failedSourceLinked = false
    let nativeOriginals = automatic && process.platform === 'darwin' && this.sources.has(providerSource) && (!selected || selected.has(providerSource))
      ? new Map<string, NativeOriginal>() : undefined
    const objectDirectory = join(this.directory, 'objects')
    try {
      let previous: RecoveryManifest | undefined
      if (this.captureBaseline) {
        try {
          const retained = await this.readManifest(this.captureBaseline.generationId, false, new Set())
          if (retained.hash !== this.captureBaseline.manifestHash) invalid('The original recovery manifest changed after publication.')
          previous = retained.manifest
        }
        catch (error) { this.maintenanceIssue = issueCode(error) /* The current live owners can still produce a new cut. */ }
      }
      await mkdir(objectDirectory, { recursive: true, mode: 0o700 })
      for (const source of this.sources.values()) {
        const retainedSource = previous?.sources.find(value => value.id === source.id)
        if (selected && !selected.has(source.id) && previous && (retainedSource || this.scheduler?.deferred(source.id))) {
          try {
            if (retainedSource) {
              const carried = automaticCosts && sourceCost(automaticCosts, source.id)
              for (const member of retainedSource.members) await this.verifyObject(member, false, carried)
              manifest.sources.push(retainedSource)
              for (const member of retainedSource.members) targets.add(member.target)
            }
            // The current subscription fault is already recorded. A member
            // can independently have the same error and still needs coverage.
            const watchIssue = failedSubscriptions.get(source.id)
            manifest.gaps.push(...previous.gaps.filter(gap => gap.sourceId === source.id &&
              (gap.memberId !== undefined || gap.code !== watchIssue)))
            continue
          } catch (error) { this.maintenanceIssue = issueCode(error) }
        }
        // A failed carry or missing cut can send a partial batch back to
        // another owner. Retry its resource gaps without moving an existing
        // pending change or retry to a new deadline.
        if (automatic && selected && !this.scheduler?.pendingSource(source.id)) selected.add(source.id)
        const started = performance.now()
        const cost = sourceCost(costs, source.id)
        const sourceOutput = join(output, recoveryDigest(source.id))
        const publication = { linked: false }
        try {
          await requireRecoverySpace(output, 0n)
          await mkdir(sourceOutput, { mode: 0o700 })
          let revision: string, bindingDigests: Record<string, string> | undefined
          const members: RecoveryMember[] = []
          const priorMembers = new Map(retainedSource?.members.map(member => [member.id, member]))
          const reused = nativeOriginals && source.id === providerSource ? new Set<RecoveryMember>() : undefined
          const priorVersion = (member: RecoveryCaptureIdentity, revision: string | undefined) => {
            const prior = priorMembers.get(member.id)
            return revision && prior?.revision === revision && prior.target === member.target && prior.kind === member.kind ? prior : undefined
          }
          try {
            const capture = priorMembers.size && source.captureIncremental ? await source.captureIncremental(sourceOutput, async (member, revision) => {
              const prior = priorVersion(member, revision)
              if (!prior) return
              try {
                await this.verifyObject(prior, false, cost)
                if (prior.kind === 'file' && prior.bytes >= minimumArchiveBytes) reused?.add(prior)
                return { sha256: prior.sha256, bytes: prior.bytes, capturedAt: prior.capturedAt }
              } catch (error) { if (!absent(error)) throw error }
            }, automatic) : await source.capture(sourceOutput, automatic)
            if (capture.recapture) this.scheduler?.changed(source.id)
            revision = capture.revision
            bindingDigests = capture.bindingDigests
            manifest.gaps.push(...capture.gaps)
            // A single staged image can cover several recovery targets, e.g.
            // the last readable topology when the primary file is absent.
            const staged = new Map<string, RecoveryDigest>()
            for (const member of capture.members) {
              if (!isAbsolute(member.target)) invalid('A recovery source target is not absolute.')
              if (targets.has(member.target)) { manifest.gaps.push({ sourceId: source.id, memberId: member.id, code: 'RECOVERY_OWNER_OVERLAP' }); continue }
              targets.add(member.target)
              const prior = priorVersion(member, member.revision)
              if (!('file' in member)) {
                if (prior?.sha256 !== member.sha256 || prior.bytes !== member.bytes) invalid('A source did not capture or reuse its original member.')
                if (reused?.has(prior) && member.revision)
                  nativeOriginals?.set(member.sha256, { target: member.target, revision: member.revision })
                members.push(member)
                continue
              }
              if (relative(sourceOutput, member.file).startsWith('..') || !isAbsolute(member.file)) invalid('A source export escaped its private snapshot.')
              let hashed = staged.get(member.file)
              if (!hashed) {
                hashed = await this.publishObject(member.file, cost, publication)
                staged.set(member.file, hashed)
              }
              if (source.id === providerSource && member.kind === 'file' && member.revision && hashed.bytes >= minimumArchiveBytes)
                nativeOriginals?.set(hashed.sha256, { target: member.target, revision: member.revision })
              const { file: _file, ...retained } = member
              members.push({ ...retained, ...hashed })
            }
          } finally {
            // The content objects own these bytes now. Release this cut before
            // opening the next source, and verify objects after the link count changes.
            await this.releaseCaptureStage(sourceOutput)
          }
          const sourceObjects = new Map<string, RecoveryObjectCheck>()
          for (const member of members) {
            const checked = await this.verifyObject(member, false, cost)
            // Valid bytes alone cannot prove that this object version was durably published.
            if (checked.published || acknowledged.get(member.sha256) === checked || sourceObjects.get(member.sha256) === checked) continue
            await syncPath(this.blobPath(member.sha256))
            if (await this.verifyObject(member, false, cost) !== checked) invalid('A recovery object changed during publication.')
            sourceObjects.set(member.sha256, checked)
          }
          if (sourceObjects.size) {
            await syncPath(objectDirectory)
            for (const [digest, checked] of sourceObjects) acknowledged.set(digest, checked)
          }
          manifest.sources.push(automatic && retainedSource && sameSource(retainedSource, revision, members) && isDeepStrictEqual(retainedSource.bindingDigests, bindingDigests)
            ? retainedSource : { id: source.id, revision, capturedAt: Date.now(), members, ...(bindingDigests && { bindingDigests }) })
        } catch (error) {
          failedSourceLinked ||= publication.linked
          if (source.id === providerSource) nativeOriginals = undefined
          manifest.gaps.push({ sourceId: source.id, code: issueCode(error) })
        }
        finally {
          cost.elapsedMs = performance.now() - started
        }
      }
      // Do not advance time or prune history on a notification alone.
      // A cold inventory entry still needs its original durability receipt.
      const same = automatic && previous && this.captureBaseline &&
        previous.sources.length === manifest.sources.length && previous.sources.every((source, i) => source === manifest.sources[i]) &&
        isDeepStrictEqual(previous.gaps, manifest.gaps)
      let verified: RecoveryGeneration
      if (same && this.captureBaseline) {
        verified = this.captureBaseline
        if (verified.verification !== 'members') {
          const path = this.manifestPath(verified.generationId)
          await syncPath(path)
          await confirmDirectoryAncestry(dirname(path))
          verified = await this.describe(verified.generationId, 'published', automaticCosts)
          if (verified.manifestHash !== this.captureBaseline.manifestHash) invalid('The original recovery manifest changed during confirmation.')
        }
      } else {
        // A carried-forward cut cannot attest later writes. Keep the last
        // confirmed coverage for each pending source until it catches up.
        if (selected) for (const sourceId of digestPacedSources) {
          if (selected.has(sourceId) || !this.scheduler?.pendingSource(sourceId)) continue
          if (!manifest.gaps.some(gap => gap.sourceId === sourceId && gap.code === pendingCapture))
            manifest.gaps.push({ sourceId, code: pendingCapture })
        }
        // Every member is durable before this immutable generation becomes discoverable.
        await mkdir(dirname(this.manifestPath(generationId)), { recursive: true, mode: 0o700 })
        await confirmDirectoryAncestry(this.directory)
        await durableWriteFile(this.manifestPath(generationId), JSON.stringify(manifest) + '\n', { mode: 0o600, requireDirectorySync: true })
        verified = await this.describe(generationId, 'published', automaticCosts)
      }
      for (const [digest, checked] of acknowledged) if (this.objectChecks.get(digest) === checked) checked.published = true
      // Publication already collects unreferenced objects. An unchanged first
      // observation has no publication, but may inherit a crashed writer's files.
      const firstObservation = automatic && this.startupMaintenance
      const database = manifest.sources.find(source => source.id === sessionSource)?.members.find(member => member.kind === 'session-database')?.sha256
      if (database) this.nativeWork.delete(database)
      const currentDatabase = automatic && process.platform === 'darwin' && (!selected || selected.has(sessionSource)) &&
        !manifest.gaps.some(gap => gap.sourceId === sessionSource)
        ? database
        : undefined
      const archives: ArchiveCandidates | undefined = nativeOriginals || currentDatabase
        ? { currentDatabase, objects: new Map(), native: nativeOriginals
          ? new Map(manifest.sources.find(s => s.id === providerSource)?.members.map(member => [member.id, member])) : undefined } : undefined
      if (firstObservation) this.startupMaintenance = false
      if (firstObservation || (!same && this.restoreCleanupIssue))
        await this.reclaimUnusedStorage(same ? 'check' : 'prune-on-publication', undefined, same ? archives : undefined)
      this.captureBaseline = verified
      if (!same || this.lastGeneration?.generationId === verified.generationId) this.lastGeneration = verified
      if (same) {
        // A repeated gap can hide new links from a partially published source.
        // Some may repair older manifests. Recheck all references before unlinking.
        if (failedSourceLinked && !firstObservation) {
          try { await this.reclaimUnpublishedObjects() }
          catch (error) { this.maintenanceIssue ??= issueCode(error) }
        }
        if (firstObservation && archives && !this.maintenanceIssue && this.scheduler)
          this.queueArchives(archives, nativeOriginals)
        return verified
      }
      this.maintenanceIssue = null
      const retained = await this.prune(generationId, archives, automaticCosts).catch(error => { this.maintenanceIssue = issueCode(error) })
      const cost = costs.get(providerSource)
      if (retained && archives && this.scheduler) {
        this.queueArchives(archives, nativeOriginals)
        if (nativeOriginals && cost) await this.compactNativeHistory(output, cost)
      }
      return verified
    } finally { await this.releaseCaptureStage(output) }
  }
  async readManifest(generationId: string, force = false, selected?: ReadonlySet<string>): Promise<{ manifest: RecoveryManifest; hash: string }> {
    const { manifest, hash } = await this.readManifestFile(generationId, force, selected)
    return { manifest, hash }
  }
  private async readManifestFile(generationId: string, force: boolean, selected?: ReadonlySet<string>, costs?: CaptureCosts) {
    const path = this.manifestPath(generationId), before = await lstat(path, { bigint: true })
    if (!before.isFile() || (before.mode & 0o077n) !== 0n) invalid('The original recovery manifest is not protected.')
    const bytes = await readFile(path, 'utf8'), manifest = JSON.parse(bytes) as RecoveryManifest
    if (stamp(before) !== stamp(await lstat(path, { bigint: true }))) invalid('The original recovery manifest changed during inspection.')
    if (manifest.schema !== 'agentmux.recovery-generation.v1' || manifest.namespace !== this.namespace || manifest.generationId !== generationId || !Array.isArray(manifest.sources) || !Array.isArray(manifest.gaps)) invalid('The recovery generation belongs to another namespace or is unreadable.')
    if (!validRetainedCoverage(manifest)) invalid('Retained coverage does not identify its original cut.')
    const keys = new Set<string>()
    const forced = force ? new Set<string>() : undefined
    for (const source of manifest.sources) for (const member of source.members) {
      const key = JSON.stringify([source.id, member.id]); if (keys.has(key)) invalid('An original recovery source is ambiguous.'); keys.add(key)
      if (!isAbsolute(member.target) || !['file', 'session-database'].includes(member.kind)) invalid('Invalid recovery member.')
      if (selected === undefined || selected.has(key)) {
        // Force one fresh digest per selected object. Each reference still checks its size and physical version.
        await this.verifyObject(member, forced !== undefined && !forced.has(member.sha256), costs && sourceCost(costs, source.id))
        forced?.add(member.sha256)
      }
    }
    return { manifest, hash: recoveryDigest(bytes), revision: stamp(before) }
  }
  async inspect(generationId: string): Promise<RecoveryGeneration> {
    return await this.describe(generationId, 'inspect')
  }
  async restorePreflight(request: RestorePreflight): Promise<RestoreObservation> { return await this.withOwnerLock('write', () => this.restoreOperations.preflight(request)) }
  async restoreApply(operationId: string): Promise<RestoreObservation> { return await this.withOwnerLock('write', () => this.restoreOperations.apply(operationId)) }
  async restoreInspect(operationId: string): Promise<RestoreObservation> { return await this.withOwnerLock('read', () => this.restoreOperations.inspect(operationId)) }
  /** Explicit local-user enrollment of an offline original; never caller-authored record JSON. */
  async importSessionBackup(request: { sourcePath: string; sha256: string }): Promise<RecoveryGeneration> {
    return await this.withOwnerLock('write', async () => {
      const actor = this.sources.get(sessionSource), target = actor?.ownedPaths?.[0]
      if (!target || !isAbsolute(request.sourcePath) || request.sourcePath === target || !/^[a-f0-9]{64}$/u.test(request.sha256)) invalid('Select an exact offline original Session backup and digest.')
      const attrs = await lstat(request.sourcePath)
      if (!attrs.isFile() || (attrs.mode & 0o077) !== 0) invalid('The imported original must be a protected regular file.')
      for (const suffix of ['-wal', '-journal']) {
        try { if ((await lstat(request.sourcePath + suffix)).size > 0) invalid('The original has a live SQLite companion. Capture through its original owner instead.') } catch (error) { if (!absent(error)) throw error }
      }
      await this.requireCaptureSpace({ importSource: request.sourcePath })
      const generationId = mintObjectId(), output = join(await this.captureStagingDirectory(), generationId)
      await mkdir(output, { recursive: true, mode: 0o700 })
      try {
        const file = join(output, 'original.sqlite'); await snapshotRecoveryFile(request.sourcePath, file)
        const hashed = await hashRecoveryFile(file)
        if (hashed.sha256 !== request.sha256) invalid('The original source digest changed before admission.')
        const { DatabaseSync } = await import('node:sqlite'), db = new DatabaseSync(file, { readOnly: true })
        let incarnation: string
        try {
          if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') invalid('The original SQLite source is incomplete.')
          incarnation = String(db.prepare('SELECT incarnation FROM identity').get()?.incarnation ?? '')
          if (!incarnation) invalid('The original SQLite source has no retained incarnation.')
        } finally { db.close() }
        const blob = this.blobPath(hashed.sha256); await mkdir(dirname(blob), { recursive: true, mode: 0o700 })
        try { await link(file, blob) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
        await this.verifyObject(hashed, true); await syncFile(blob)
        const manifest: RecoveryManifest = { schema: 'agentmux.recovery-generation.v1', generationId, namespace: this.namespace, createdAt: Date.now(),
          sources: [{ id: sessionSource, revision: incarnation, capturedAt: Date.now(), members: [{ id: 'database', target, kind: 'session-database', capturedAt: Date.now(), ...hashed }] }],
          gaps: [{ sourceId: sessionSource, code: importedCoverageGap }] }
        await mkdir(dirname(this.manifestPath(generationId)), { recursive: true, mode: 0o700 }); await confirmDirectoryAncestry(this.directory)
        await durableWriteFile(this.manifestPath(generationId), JSON.stringify(manifest) + '\n', { mode: 0o600, requireDirectorySync: true })
        const stored = await this.readManifestFile(generationId, true)
        this.lastGeneration = this.summary(stored.manifest, stored.hash, 'published')
        const verified = this.summary(stored.manifest, stored.hash, 'inspect')
        await this.retentionPolicyAfterPublication(generationId).catch(error => { this.maintenanceIssue = issueCode(error) })
        return verified
      } finally { await this.releaseCaptureStage(output) }
    }, request.sourcePath)
  }
  private async describe(generationId: string, purpose: 'published' | 'inspect' | 'inventory', costs?: CaptureCosts): Promise<RecoveryGeneration> {
    const { manifest, hash } = await this.readManifestFile(generationId, purpose === 'inspect', purpose === 'inventory' ? new Set() : undefined, costs)
    return this.summary(manifest, hash, purpose)
  }
  private summary(manifest: RecoveryManifest, hash: string, purpose: 'published' | 'inspect' | 'inventory' | 'status'): RecoveryGeneration {
    const { generationId } = manifest
    const force = purpose === 'inspect'
    const verification = purpose === 'inventory' || purpose === 'status' ? 'manifest-only' : 'members'
    return { generationId, namespace: manifest.namespace, createdAt: manifest.createdAt, memberCount: manifest.sources.reduce((sum, source) => sum + source.members.length, 0), gaps: manifest.gaps, manifestHash: hash,
      verification, ...(force || purpose === 'inventory' ? { coverage: manifest.sources.flatMap(source => source.members.map(member => ({ sourceId: source.id, memberId: member.id, kind: member.kind }))) } : {}) }
  }
  async list(): Promise<RecoveryGeneration[]> { return (await this.inventory()).generations }
  async inventory(options?: { requireIdle?: true }): Promise<{ generations: RecoveryGeneration[]; complete: boolean }> {
    const read = () => this.scanGenerations(false, id => this.describe(id, 'inventory'))
    const { generations, complete } = await (options?.requireIdle ? this.withOwnerLock('read', read) : read())
    return { generations, complete }
  }
  private async generationDirectoryStamp(path: string): Promise<string | null> {
    const directory = await lstat(path, { bigint: true }).catch(error => { if (absent(error)) return null; throw error })
    if (!directory) return null
    if (!directory.isDirectory() || (directory.mode & 0o077n) !== 0n) invalid('The recovery generation directory is not protected.')
    return stamp(directory)
  }
  private async generationInventoryNames() {
    const path = join(this.directory, 'generations')
    const revision = await this.generationDirectoryStamp(path)
    return { path, revision, names: revision === null ? [] : await readdir(path) }
  }
  private async retentionEntries(): Promise<RetentionEntry[]> {
    // Retention consumes original manifests. Do not also construct the
    // member-by-member public inventory or decode the same bytes twice.
    return (await this.scanGenerations(true, async id => {
      const file = await this.readManifestFile(id, false, new Set())
      return { ...retentionPoint(file.manifest), ...file }
    })).generations
  }
  private async scanGenerations<T extends RecoveryRetentionPoint>(strict: boolean, read: (id: string) => Promise<T>) {
    const { path, revision, names } = await this.generationInventoryNames()
    const generations: T[] = []
    let complete = true
    for (const name of names.filter(name => name.endsWith('.json'))) {
      try { generations.push(await read(basename(name, '.json'))) }
      catch (cause) {
        complete = false
        this.maintenanceIssue = 'RECOVERY_RETAINED_GENERATION_UNAVAILABLE'
        if (strict) throw Object.assign(new AgentMuxError('A retained generation is unconfirmed. Verified generations remain readable; original evidence was retained.', this.maintenanceIssue), { cause })
      }
    }
    if (revision !== await this.generationDirectoryStamp(path)) {
      if (strict) throw new AgentMuxError('The retained recovery inventory changed during inspection.', 'RECOVERY_INVENTORY_CHANGED')
      complete = false
    }
    return { generations: generations.sort((a, b) => b.createdAt - a.createdAt || b.generationId.localeCompare(a.generationId)), complete, revision }
  }
  private async reclaimUnpublishedObjects(importSource?: string, archives?: ArchiveCandidates): Promise<void> {
    const manifests = new Map<string, string>(), referenced = new Set<string>()
    // Keep only references and revisions. Unpublished objects never need a
    // full content check of the retained history.
    const { generations, revision } = await this.scanGenerations(true, async id => {
      const { manifest, hash, revision } = await this.readManifestFile(id, false, new Set())
      manifests.set(id, hash)
      for (const source of manifest.sources) for (const member of source.members) {
        this.blobPath(member.sha256)
        referenced.add(member.sha256)
        if (archives) collectArchive(archives, source.id, member)
      }
      return { ...retentionPoint(manifest), revision }
    })
    for (const { generationId, manifestHash } of await this.restoreOperations.generationReferences()) {
      if (manifests.get(generationId) !== manifestHash) invalid('A retained restore reference could not be confirmed.')
    }
    if (importSource) {
      const original = await realpath(importSource)
      const objects = await realpath(join(this.directory, 'objects')).catch(error => { if (absent(error)) return null; throw error })
      if (dirname(original) === objects) referenced.add(basename(original))
    }
    const candidates = await this.unreferencedObjects(referenced)
    if (!candidates.length && !archives?.objects.size) return
    await this.confirmManifestRevisions(generations)
    const directory = join(this.directory, 'generations')
    if (revision !== await this.generationDirectoryStamp(directory)) invalid('The recovery inventory changed during reclamation.')
    await this.pruneUnreferencedObjects(candidates, revision === null ? this.directory : directory)
  }
  private async unreferencedObjects(referenced: ReadonlySet<string>): Promise<RetentionObject[]> {
    const objects = join(this.directory, 'objects')
    const directory = await lstat(objects).catch(error => { if (absent(error)) return null; throw error })
    if (!directory) return []
    if (!directory.isDirectory() || (directory.mode & 0o077) !== 0) invalid('The recovery object directory is not protected.')
    const candidates: RetentionObject[] = []
    for (const sha256 of (await readdir(objects)).sort()) {
      if (!/^[a-f0-9]{64}$/u.test(sha256) || referenced.has(sha256)) continue
      const attributes = await lstat(this.blobPath(sha256))
      if (!attributes.isFile() || (attributes.mode & 0o077) !== 0) continue
      candidates.push({ sha256, bytes: attributes.size })
    }
    return candidates
  }
  private async pruneUnreferencedObjects(reclaim: readonly RetentionObject[], manifestDirectory: string): Promise<void> {
    let removed = false
    for (const { sha256 } of reclaim) {
      // Confirm earlier manifest removals before their objects can disappear.
      if (!removed) await syncPath(manifestDirectory)
      await unlink(this.blobPath(sha256))
      this.objectChecks.delete(sha256)
      this.nativeWork.delete(sha256)
      if (this.unconfirmedObject?.sha256 === sha256) this.unconfirmedObject = undefined
      removed = true
    }
    if (removed) await syncPath(join(this.directory, 'objects'))
  }
  private async planRetention(entries: readonly RetentionEntry[], ordinaryGenerations: number, compactProviderCoverage: boolean,
    publishedId?: string, archives?: ArchiveCandidates, unbound?: ReadonlySet<string>, costs?: CaptureCosts): Promise<RetentionSelection> {
    // Cleanup after either manual or scheduled publication is automatic.
    // Explicit retention preview and apply have no publication and verify all history.
    const automatic = publishedId !== undefined
    const sizes = new Map<string, number>(), checked = new Set<string>()
    const verify = async (sourceId: string, member: RecoveryMember) => {
      if (checked.has(member.sha256)) return
      await this.verifyObject(member, false, costs && sourceCost(costs, sourceId))
      checked.add(member.sha256)
    }
    for (const { manifest } of entries) {
      for (const source of manifest.sources) for (const member of source.members) {
        if (!sizes.has(member.sha256)) {
          if (automatic && !this.objectChecks.has(member.sha256)) await this.objectAttributes(member)
          else await verify(source.id, member)
          sizes.set(member.sha256, member.bytes)
        }
        if (sizes.get(member.sha256) !== member.bytes) invalid('Retained references disagree on the original object size.')
      }
    }
    // Coverage gaps cannot evict the last fully covered generation.
    const fullCuts = entries.filter(entry => !coverageOrigin(entry.manifest))
    const ordinary = new Set(fullCuts.slice(0, ordinaryGenerations).map(entry => entry.generationId))
    // A clock step or a tie can sort this publication behind an older cut.
    // Its receipt must survive this sweep. Later plans use normal retention.
    if (publishedId) ordinary.add(publishedId)
    const retained = new Set(ordinary)
    // An admitted recovery operation pins its immutable evidence across captures
    // and owner restarts, including an operation with an unknown apply reply.
    const manifests = entries.map(({ generationId, hash }) => ({ generationId, manifestHash: hash }))
    const manifestHashes = new Map(manifests.map(value => [value.generationId, value.manifestHash]))
    const restoreReferences = (await this.restoreOperations.generationReferences()).sort((a, b) =>
      a.generationId.localeCompare(b.generationId) || a.manifestHash.localeCompare(b.manifestHash))
    for (const { generationId, manifestHash } of restoreReferences) {
      if (manifestHashes.get(generationId) !== manifestHash) invalid('A retained restore reference could not be confirmed.')
      retained.add(generationId)
    }
    const complete = fullCuts.find(entry => entry.manifest.gaps.length === 0)
    if (complete) retained.add(complete.generationId)
    const session = this.sources.get(sessionSource), confirm = session?.confirmProviderCoverage
    const { publications, reasonsByGeneration, sourcesByGeneration, replacementGroups, incompleteSources } = await planRecoveryCoverage(entries, retained, compactProviderCoverage && confirm ? async (original, newer, sessionIds) => {
      if (newer.target !== session.ownedPaths?.[0]) return false
      const { database, bindingDigests } = original
      if (database) await verify(sessionSource, database)
      await verify(sessionSource, newer)
      const evidence = { ...(database && { database: this.blobPath(database.sha256) }), ...(bindingDigests !== undefined && { bindingDigests }) }
      return confirm(evidence, this.blobPath(newer.sha256), sessionIds)
    } : undefined, compactProviderCoverage
      ? new Set([...this.sources.values()].filter(source => source.independentCoverage).map(source => source.id)) : undefined, unbound)
    for (const { generationId } of restoreReferences) {
      const reasons = reasonsByGeneration.get(generationId) ?? new Set<RecoveryRetentionReason>()
      reasons.add('restore-operation'); reasonsByGeneration.set(generationId, reasons)
    }
    if (complete) {
      const generationId = complete.generationId
      const reasons = reasonsByGeneration.get(generationId) ?? new Set<RecoveryRetentionReason>()
      reasons.add('latest-complete'); reasonsByGeneration.set(generationId, reasons)
    }
    if (automatic) {
      // Per-source witnesses can come from different cuts. They cannot
      // substitute for the last jointly complete point.
      if (complete && fullCuts.some(cut => !retained.has(cut.generationId) && !cut.manifest.gaps.length))
        for (const source of complete.manifest.sources) for (const member of source.members) await verify(source.id, member)
      // One newer cut must cover the entire retired Provider group. Other
      // groups from that source may be unrelated cold history.
      for (const [members, sourceId] of replacementGroups) for (const member of members) await verify(sourceId, member)
      // A partial source with a still-open gap relies only on its actual
      // replacement cohorts. An unrelated earlier complete cut cannot cover it.
      const retiring = new Set<string>()
      for (const { manifest } of entries) if (!retained.has(manifest.generationId)) {
        for (const source of manifest.sources) {
          if (!source.members.length) continue
          if (incompleteSources.has(source.id) && manifest.gaps.some(gap => gap.sourceId === source.id)) continue
          retiring.add(source.id)
        }
      }
      for (const { manifest } of entries) if (retained.has(manifest.generationId)) {
        const contributions = sourcesByGeneration.get(manifest.generationId)
        for (const source of manifest.sources) {
          if (!retiring.has(source.id)) continue
          const contribution = contributions?.find(value => value.sourceId === source.id)
          if (!contribution?.latestComplete) continue
          for (const member of source.members) await verify(source.id, member)
        }
      }
      for (const manifest of publications) for (const source of manifest.sources)
        for (const member of source.members) await verify(source.id, member)
    }
    const referenced = new Set<string>()
    const reference = (manifest: RecoveryManifest) => {
      for (const source of manifest.sources) for (const member of source.members) {
        referenced.add(member.sha256)
        if (archives && manifest.generationId !== publishedId) collectArchive(archives, source.id, member)
      }
    }
    for (const { generationId, manifest } of entries) if (retained.has(generationId)) reference(manifest)
    for (const manifest of publications) reference(manifest)
    const extraRetained = [...entries.filter(value => retained.has(value.generationId) && !ordinary.has(value.generationId)),
      ...publications.filter(manifest => !manifestHashes.has(manifest.generationId))].map(point => ({ ...retentionPoint(point),
      reasons: [...reasonsByGeneration.get(point.generationId)!].sort(),
      ...(sourcesByGeneration.has(point.generationId) ? { sources: sourcesByGeneration.get(point.generationId)! } : {}),
      ...(!manifestHashes.has(point.generationId) ? { proposed: true as const } : {}) }))
    await this.confirmManifestRevisions(entries)
    const newest = fullCuts[0]
    return { newestOrdinary: newest ? this.summary(newest.manifest, newest.hash, 'status') : null,
      removed: entries.filter(value => !retained.has(value.generationId)).map(retentionPoint), extraRetained,
      referenced, publications, evidence: { manifests, restoreReferences, publications: publications.map(manifest => ({
        generationId: manifest.generationId, manifestHash: recoveryDigest(JSON.stringify(manifest) + '\n') })) } }
  }
  private async confirmManifestRevisions(entries: readonly Pick<RetentionEntry, 'generationId' | 'revision'>[]): Promise<void> {
    // Keep the second observation even though parsing is single-pass.
    // The directory stamp alone cannot detect in-place manifest edits.
    for (const { generationId, revision } of entries) {
      if (stamp(await lstat(this.manifestPath(generationId), { bigint: true })) !== revision)
        invalid('The original recovery manifest changed during retention planning.')
    }
  }
  private async applyRetentionSelection(selection: RetentionSelection, objects?: RetentionObject[], costs?: CaptureCosts): Promise<RetentionObject[]> {
    const manifestDirectory = join(this.directory, 'generations')
    const candidates = objects ?? await this.unreferencedObjects(selection.referenced)
    for (const manifest of selection.publications) {
      const path = this.manifestPath(manifest.generationId), bytes = JSON.stringify(manifest) + '\n', expectedHash = recoveryDigest(bytes)
      const read = () => this.readManifestFile(manifest.generationId, false, undefined, costs)
      const existing = await read().catch(error => { if (absent(error)) return null; throw error })
      if (!existing) await durableWriteFile(path, bytes, { mode: 0o600, requireDirectorySync: true })
      if ((existing ?? await read()).hash !== expectedHash) invalid('The retained Provider coverage changed before publication.')
      await syncFile(path)
    }
    for (const point of selection.removed) {
      await unlink(this.manifestPath(point.generationId))
      if (this.captureBaseline?.generationId === point.generationId) this.captureBaseline = null
      if (this.lastGeneration?.generationId === point.generationId) this.lastGeneration = selection.newestOrdinary
    }
    this.lastGeneration ??= selection.newestOrdinary
    await this.pruneUnreferencedObjects(candidates, selection.evidence.manifests.length ? manifestDirectory : this.directory)
    if (selection.removed.length && !candidates.length) await syncPath(manifestDirectory)
    return candidates
  }
  private async prune(generationId: string, archives?: ArchiveCandidates, costs?: CaptureCosts) {
    const generations = await this.retentionEntries()
    const policy = await this.retentionPolicyAfterPublication(generationId, generations)
    const selection = await this.planRetention(generations, policy.ordinaryGenerations, policy.configuration !== 'existing', generationId, archives, undefined, costs)
    await this.applyRetentionSelection(selection, undefined, costs)
    return true
  }
  private queueArchives(archives: ArchiveCandidates, originals?: ReadonlyMap<string, NativeOriginal>) {
    for (const [hash, work] of archives.objects) {
      const check = this.objectChecks.get(hash), original = originals?.get(hash)
      if ((check && check.bytes !== work.bytes) || hash === archives.currentDatabase || check?.storage === 'compressed') continue
      if (original || (work.longer && check?.prefixMiss === work.longer.sha256)) delete work.longer
      if (check?.storage === 'no-gain' && !original && !work.longer) continue
      // Sharing can end when a sibling is retired. Recheck the allocation
      // lazily on a later publication without treating shared as compressed.
      if (original) work.original = original
      this.nativeWork.set(hash, work)
    }
  }
  private scheduleNativeWork(bytes: number) {
    if (!this.nativeWork.size && !this.unconfirmedObject) return
    this.scheduler?.scheduleMaintenance(() => {
      if (this.maintaining) return this.scheduleNativeWork(bytes)
      const cost: CaptureCost = { hashedBytes: 0, elapsedMs: 0 }
      this.maintaining = this.withOwnerLock('maintenance', () => automaticCapture.run(true, async () => {
        if (!this.scheduler) return
        const output = join(await this.captureStagingDirectory(), mintObjectId())
        await mkdir(output, { recursive: true, mode: 0o700 })
        try { await this.compactNativeHistory(output, cost) }
        finally { await this.releaseCaptureStage(output) }
      })).catch(error => {
        if (issueCode(error) !== 'STORAGE_RECOVERY_BUSY') this.maintenanceIssue = issueCode(error)
      }).finally(() => {
        this.maintaining = undefined
        this.scheduleNativeWork(cost.hashedBytes + (cost.archiveReadBytes ?? 0))
      })
    }, bytes)
  }
  /** One explicit, interruptible pass. No capture, subscription or background continuation. */
  async optimizeNativeHistory(input: { cursor?: string } = {}, signal?: AbortSignal): Promise<RecoveryOptimization> {
    signal?.throwIfAborted()
    if (this.disposed || this.capturing || this.maintaining)
      throw new AgentMuxError('Retry at the idle original recovery owner.', 'STORAGE_RECOVERY_BUSY')
    if (process.platform !== 'darwin') return { outcome: 'unsupported', probed: 0, hashedBytes: 0, archiveReadBytes: 0, nextCursor: null }
    const controller = this.optimizing = new AbortController()
    const cancellation = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
    const operation = this.withOwnerLock('maintenance', () => automaticCapture.run(true, () =>
      this.optimizeRetainedArchives(input.cursor, cancellation)))
    // Foreground writes abort and join maintenance. Its errors belong only to
    // the explicit request and must never reject the waiting writer.
    this.maintaining = operation.then(() => {}, () => {})
    try { return await operation }
    finally { this.optimizing = undefined; this.maintaining = undefined }
  }
  private async optimizeRetainedArchives(cursor: string | undefined, signal: AbortSignal): Promise<RecoveryOptimization> {
    signal.throwIfAborted()
    const directory = join(this.directory, 'generations')
    const revision = await this.generationDirectoryStamp(directory)
    const cached = cursor === undefined ? undefined : this.optimizationPlan
    this.optimizationPlan = undefined
    const traversal = cached ?? nativeOptimizationPlan(await this.retentionEntries(), revision)
    const plan = traversal.items
    let index = cursor === undefined ? 0 : traversal.positions.get(cursor) ?? -1
    const stale = () => new AgentMuxError('The retained history changed. Restart without a cursor.', 'RECOVERY_OPTIMIZATION_CURSOR_STALE')
    if (index < 0 || revision !== traversal.revision) throw stale()
    try { await this.confirmManifestRevisions(traversal.manifests) }
    catch (error) { if (cached) throw stale(); throw error }
    if (revision !== await this.generationDirectoryStamp(directory)) throw stale()
    signal.throwIfAborted()
    const cost: CaptureCost = { elapsedMs: 0, hashedBytes: 0 }
    let probed = 0
    const receipt = (outcome: RecoveryOptimization['outcome'], nextCursor = plan[index]?.cursor ?? null) => {
      if (nextCursor && !this.disposed) this.optimizationPlan = traversal
      return { outcome, probed, hashedBytes: cost.hashedBytes, archiveReadBytes: cost.archiveReadBytes ?? 0, nextCursor }
    }
    if (this.unconfirmedObject) {
      const member = this.unconfirmedObject
      if (!plan.some(item => item.sha256 === member.sha256))
        throw new AgentMuxError('Another replacement still needs confirmation.', 'RECOVERY_COMPACTION_UNCONFIRMED')
      probed++
      await this.confirmReplacement(member, cost)
      if (this.unconfirmedObject)
        throw new AgentMuxError('The replaced history changed during confirmation.', 'RECOVERY_COMPACTION_UNCONFIRMED')
      return receipt('confirmed', cursor ?? plan[index]?.cursor ?? null)
    }
    while (index < plan.length && probed < archiveProbeLimit) {
      signal.throwIfAborted()
      const { sha256, work, fallback } = plan[index++]!
      const attempt = cursor === fallback ? { bytes: work.bytes } : { ...work }
      probed++
      let result: RecoveryOptimization['outcome']
      try { result = await this.compactArchive(sha256, attempt, cost, signal) }
      catch (error) {
        // Space can run out at admission or during a fallback to compression.
        // Failures after replacement have their own mandatory confirmation.
        if (issueCode(error) !== 'RECOVERY_SPACE_UNAVAILABLE') throw error
        signal.throwIfAborted()
        return receipt('insufficient-space')
      }
      if (result === 'prefix-miss' && fallback) return receipt(result, fallback)
      if (result !== 'skipped' || cost.hashedBytes || cost.archiveReadBytes) return receipt(result)
    }
    return receipt('skipped')
  }
  private async confirmReplacement(member: RecoveryDigest, cost: CaptureCost) {
    const confirmed = await this.verifyObject(member, true, cost)
    await syncFile(this.blobPath(member.sha256))
    if (await this.verifyObject(member, false, cost) === confirmed) {
      confirmed.published = true
      this.unconfirmedObject = undefined
    }
  }
  private async compactArchive(sha256: string, work: NativeWork, cost: CaptureCost, signal: AbortSignal,
    stage?: string): Promise<RecoveryOptimization['outcome']> {
    const { bytes } = work
    // Cold discovery only reads manifests. Probe allocation before hashing,
    // including on explicit requests where cached physical versions can be old.
    let checked = this.objectChecks.get(sha256)
    if (!stage || !checked) {
      if (!work.longer && !work.original && bytes >= archiveSizeLimit) return 'skipped'
      // Only classify missing or corrupt input before staging any replacement.
      try {
        if (!await isPrivateRecoveryArchive(this.blobPath(sha256), bytes, !!work.longer)) return 'skipped'
        await requireRecoverySpace(stage ?? this.directory, work.longer || work.original ? 0n : BigInt(bytes))
        signal.throwIfAborted()
        checked = await this.verifyObject({ sha256, bytes }, false, cost)
      } catch (error) {
        signal.throwIfAborted()
        if (!stage && (absent(error) || issueCode(error) === 'STORAGE_RECOVERY_INVALID')) return 'unavailable'
        throw error
      }
      signal.throwIfAborted()
    }
    if (work.longer && checked.prefixMiss === work.longer.sha256) delete work.longer
    if (checked.storage === 'no-gain' && !work.longer && !work.original) return 'skipped'
    const output = stage ?? join(await this.captureStagingDirectory(), mintObjectId())
    if (!stage) await mkdir(output, { recursive: true, mode: 0o700 })
    try {
      const result = await compactRecoveryObject(this.blobPath(sha256), output, { sha256, bytes, stamp: checked.stamp },
        work.original, cost, signal, work.longer && { path: this.blobPath(work.longer.sha256), bytes: work.longer.bytes },
        checked.storage === 'no-gain')
      if (typeof result === 'object') {
        this.objectChecks.set(sha256, { bytes, stamp: result.stamp, published: true, ...(result.compressed ? { storage: 'compressed' as const } : {}) })
        return result.compressed ? 'compressed' : 'shared'
      }
      if (result === 'prefix-miss' && work.longer) checked.prefixMiss = work.longer.sha256
      if (result === 'compressed' || result === 'no-gain') checked.storage = result
      return result === 'skip' || result === 'compressed' ? 'skipped' : result
    } catch (error) {
      if (issueCode(error) === 'RECOVERY_COMPACTION_UNCONFIRMED') {
        this.objectChecks.delete(sha256)
        this.unconfirmedObject = { sha256, bytes }
      }
      throw error
    } finally { if (!stage) await this.releaseCaptureStage(output) }
  }
  private async compactNativeHistory(stage: string, cost: CaptureCost) {
    if (!this.scheduler) return
    const controller = this.optimizing = new AbortController(), start = performance.now()
    try {
      if (this.unconfirmedObject) return await this.confirmReplacement(this.unconfirmedObject, cost)
      // A skipped object may already have consumed a full verification read.
      // Only metadata probes can share this maintenance turn.
      const initialHashed = cost.hashedBytes
      let probes = 0
      for (const [sha256, work] of this.nativeWork) {
        if (controller.signal.aborted || cost.hashedBytes !== initialHashed || ++probes > archiveProbeLimit) return
        this.nativeWork.delete(sha256)
        try {
          const result = await this.compactArchive(sha256, work, cost, controller.signal, stage)
          if (result === 'skipped') continue
          if (result === 'prefix-miss' && this.objectChecks.get(sha256)?.storage !== 'no-gain')
            this.nativeWork.set(sha256, { bytes: work.bytes })
          if (result === 'retry' && !work.retry && !controller.signal.aborted) this.nativeWork.set(sha256, { ...work, retry: true })
        } catch (error) {
          if (issueCode(error) !== 'RECOVERY_COMPACTION_UNCONFIRMED' && this.scheduler) {
            if (controller.signal.aborted) this.nativeWork.set(sha256, work)
            else if (!work.retry) this.nativeWork.set(sha256, { ...work, retry: true })
          }
          if (!controller.signal.aborted) process.emitWarning(`History maintenance failed (${issueCode(error)}).`, { code: 'RECOVERY_COMPACTION_FAILED' })
        }
        return
      }
    } catch (error) { this.maintenanceIssue = issueCode(error) }
    finally { this.optimizing = undefined; cost.elapsedMs += performance.now() - start }
  }
}
