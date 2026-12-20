import { constants } from 'node:fs'
import { lstat, mkdir, open, readFile, readdir, rm } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { AgentMuxError } from './errors.js'
import { sessionDatabaseRestoreFile } from './agent-session-database.js'
import { durableWriteFile } from './durable-write.js'
import { confirmRecoveryDirectory, hashRecoveryFile, recoveryDigest, sessionSource, type RecoveryCaptureIdentity } from './storage-snapshot.js'
import { type AgentMuxStorageRecovery, type RecoveryRestoreMember, type RecoverySource, type RecoveryInputSelector } from './storage-recovery.js'
import { isObjectId, mintObjectId } from './object-id.js'

export type RecoverySelector = { sourceId: string; memberId: string }
export type RestorePreflight = { operationId: string; generationId: string; manifestHash: string; selectors?: RecoverySelector[]; inputs?: RecoveryInputSelector[] }
export type RestoreObservation = {
  operationId: string; generationId: string; manifestHash: string
  state: 'prepared' | 'applying' | 'complete' | 'unavailable' | 'unknown'
  items: Array<RecoverySelector & { state: 'missing' | 'same' | 'retained-current' | 'unavailable' | 'restored' | 'unknown'; code?: string }>
}
type Item = RestoreObservation['items'][number] & { group?: string; member: RecoveryRestoreMember; baseline: string | null; input?: RecoveryInputSelector; resultHash?: string; requiresInputCut?: boolean; publicationAttempted?: true; inputCutConfirmed?: true }
type Operation = Omit<RestoreObservation, 'items'> & { schema: 'agentmux.restore-operation.v1'; namespace: string; requestHash: string; inputCutSourceSHA256: string; items: Item[] }
const operationIdPattern = /^[A-Za-z0-9_-]{1,100}$/u
const digestPattern = /^[a-f0-9]{64}$/u
function invalid(message: string): never { throw new AgentMuxError(message, 'STORAGE_RECOVERY_INVALID') }
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const code = (error: unknown) => /^[A-Z0-9_-]{1,100}$/u.test(String((error as NodeJS.ErrnoException)?.code)) ? String((error as NodeJS.ErrnoException).code) : 'RECOVERY_RESTORE_UNKNOWN'
async function inspectTarget(owner: RecoverySource | undefined, member: RecoveryCaptureIdentity) {
  if (member.kind === 'session-database') {
    // Re-resolve the enrolled alias at preflight and apply. Closing a raw FD
    // for a live SQLite file would release this process's writer locks.
    const target = owner?.id === sessionSource && member.id === 'database' && owner.ownedPaths?.includes(member.target)
      ? await sessionDatabaseRestoreFile(member.target) : member.target
    if (target !== null) {
      const info = await lstat(target).catch(error => { if (!absent(error)) throw error })
      if (!info) return { present: false, baseline: null }
      if (!info.isFile()) invalid('The Session restore target is not a regular database file.')
    }
    return { present: true, baseline: null }
  }
  try { return { present: true, baseline: (await hashRecoveryFile(member.target)).sha256 } }
  catch (error) { if (!absent(error)) throw error; return { present: false, baseline: null } }
}
const observation = (op: Operation): RestoreObservation => ({ operationId: op.operationId, generationId: op.generationId, manifestHash: op.manifestHash, state: op.state,
  items: op.items.map(({ sourceId, memberId, state, code }) => ({ sourceId, memberId, state, ...(code ? { code } : {}) })) })

/** One durable maintenance operation, composed with original owners. No Runtime connection or input dispatch. */
export class StorageRestoreOperations {
  constructor(private readonly recovery: AgentMuxStorageRecovery, private readonly source: (id: string) => RecoverySource | undefined,
    private readonly reportCleanupFailure: (error: unknown) => void) {}
  private get directory(): string { return join(this.recovery.directory, 'restore-operations') }
  private path(id: string): string {
    if (!operationIdPattern.test(id)) invalid('An exact original recovery operation is required.')
    return join(this.directory, id, 'operation.json')
  }
  private async read(id: string): Promise<Operation> {
    const path = this.path(id), attrs = await lstat(path)
    if (!attrs.isFile() || (attrs.mode & 0o077) !== 0) invalid('The recovery operation is not a protected original file.')
    const op = JSON.parse(await readFile(path, 'utf8')) as Operation
    if (op.schema !== 'agentmux.restore-operation.v1' || op.namespace !== this.recovery.namespace || op.operationId !== id ||
        !Array.isArray(op.items) || typeof op.generationId !== 'string' || !operationIdPattern.test(op.generationId) ||
        typeof op.manifestHash !== 'string' || !digestPattern.test(op.manifestHash))
      invalid('The recovery operation belongs to another owner.')
    return op
  }
  private async load(id: string): Promise<Operation> {
    const op = await this.read(id)
    await this.confirmReceipt(this.path(id))
    return op
  }
  private async confirmReceipt(path: string): Promise<void> {
    // An earlier durable write may have applied but lost its file/directory ACK.
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try { await file.sync() } finally { await file.close() }
    await confirmRecoveryDirectory(dirname(path))
  }
  private async privateDirectory(path: string): Promise<boolean> {
    const attributes = await lstat(path).catch(error => { if (absent(error)) return null; throw error })
    if (!attributes) return false
    if (!attributes.isDirectory() || (attributes.mode & 0o077) !== 0) invalid('The recovery preparation directory is not protected.')
    return true
  }
  private async operationIds(): Promise<string[]> {
    if (!await this.privateDirectory(this.directory)) return []
    return (await readdir(this.directory)).filter(id => operationIdPattern.test(id))
  }
  /** The caller holds the original recovery owner lock. */
  async generationReferences(): Promise<Array<Pick<Operation, 'generationId' | 'manifestHash'>>> {
    const references = []
    for (const id of await this.operationIds()) {
      const op = await this.read(id).catch(error => { if (absent(error)) return null; throw error })
      if (op) references.push({ generationId: op.generationId, manifestHash: op.manifestHash })
    }
    return references
  }
  /** The caller holds the original recovery owner lock. */
  async reclaimUnusedPreparations(): Promise<void> {
    for (const id of await this.operationIds()) await this.reclaimUnusedPreparation(id).catch(this.reportCleanupFailure)
  }
  private async reclaimUnusedPreparation(id: string, confirmed?: Operation): Promise<void> {
    const path = this.path(id), operation = dirname(path), prepared = join(operation, 'prepared')
    if (!await this.privateDirectory(this.directory) || !await this.privateDirectory(operation) || !await this.privateDirectory(prepared)) return
    let cuts = (await readdir(prepared)).filter(name => digestPattern.test(name.slice(0, 64)) && name[64] === '-' && isObjectId(name.slice(65)))
    if (!cuts.length) return
    if (confirmed || await lstat(path).catch(error => { if (absent(error)) return null; throw error })) {
      // Only a durable final receipt ends retry access to these exact private files.
      // The receipt itself continues to pin its original manifest and objects.
      const op = confirmed ?? await this.read(id)
      if (op.state !== 'complete' || !op.items.length || !digestPattern.test(op.requestHash)) return
      const released = new Set<string>()
      for (const { state, sourceId, member } of op.items) {
        if (!['restored', 'same', 'retained-current'].includes(state) || member.operationId !== id) return
        const name = relative(prepared, member.file).split(sep)[0]!
        if (name.startsWith(recoveryDigest(sourceId) + '-')) released.add(name)
      }
      cuts = cuts.filter(name => released.has(name))
      if (!cuts.length) return
      if (!confirmed) await this.confirmReceipt(path)
    }
    for (const name of cuts) {
      const cut = join(prepared, name), attributes = await lstat(cut)
      if (attributes.isDirectory() && (attributes.mode & 0o077) === 0) await rm(cut, { recursive: true, force: true })
    }
  }
  private async save(op: Operation): Promise<void> {
    const path = this.path(op.operationId)
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await confirmRecoveryDirectory(dirname(path))
    await durableWriteFile(path, JSON.stringify(op) + '\n', { mode: 0o600, requireDirectorySync: true })
  }
  async inspect(operationId: string): Promise<RestoreObservation> { return observation(await this.load(operationId)) }
  async preflight(request: RestorePreflight): Promise<RestoreObservation> {
    this.path(request.operationId)
    const requestHash = recoveryDigest(JSON.stringify(request))
    try { const old = await this.load(request.operationId); if (old.requestHash !== requestHash) invalid('This operation ID already selects a different recovery source.'); return observation(old) }
    catch (error) { if (!absent(error)) throw error }
    await this.reclaimUnusedPreparation(request.operationId)
    try { return await this.prepare(request, requestHash) }
    catch (error) {
      await this.reclaimUnusedPreparation(request.operationId).catch(() => {})
      throw error
    }
  }
  private async prepare(request: RestorePreflight, requestHash: string): Promise<RestoreObservation> {
    const selected = request.selectors || request.inputs ? new Set([...(request.selectors ?? []).map(item => JSON.stringify([item.sourceId, item.memberId])), ...(request.inputs ? [JSON.stringify(['core.sessions', 'database'])] : [])]) : undefined
    const { manifest, hash } = await this.recovery.readManifest(request.generationId, true, selected)
    if (hash !== request.manifestHash) invalid('The selected recovery generation changed.')
    const keys = request.selectors && new Set(request.selectors.map(item => JSON.stringify([item.sourceId, item.memberId])))
    if (keys && (keys.size !== request.selectors!.length || !keys.size)) invalid('Recovery selectors must be exact and unique.')
    const items: Item[] = []
    for (const source of manifest.sources) for (const member of source.members) {
      if (request.inputs && !request.selectors) continue
      const key = JSON.stringify([source.id, member.id]); if (keys && !keys.delete(key)) continue
      const actor = this.source(source.id), { present, baseline } = await inspectTarget(actor, member)
      const { bytes: _bytes, ...sourceMember } = member
      items.push({ sourceId: source.id, memberId: member.id, baseline, state: baseline === member.sha256 ? 'same' : present ? 'retained-current' : actor?.restoreMissing ? 'missing' : 'unavailable',
        ...(!actor?.restoreMissing && !present ? { code: 'RECOVERY_ORIGINAL_OWNER_UNAVAILABLE' } : {}),
        member: { ...sourceMember, file: this.recovery.blobPath(member.sha256), operationId: request.operationId, originalSHA256: member.sha256 } })
    }
    if (keys?.size) invalid('A selected original recovery member is unavailable.')
    if (request.inputs) {
      const actor = this.source('core.sessions'), member = manifest.sources.find(source => source.id === 'core.sessions')?.members.find(member => member.id === 'database')
      if (!actor?.previewInput || !member || member.kind !== 'session-database' || !request.inputs.length) invalid('The original input evidence owner is unavailable.')
      const unique = new Set<string>()
      for (const input of request.inputs) {
        const memberId = JSON.stringify(['input', input.agentSessionId, input.runId, input.submissionId])
        if (unique.has(memberId)) invalid('Original input selectors must be unique.'); unique.add(memberId)
        const file = this.recovery.blobPath(member.sha256), preview = await actor.previewInput(file, input)
        const { bytes: _bytes, ...sourceMember } = member
        items.push({ sourceId: 'core.sessions', memberId, input, baseline: preview.baselineHash, resultHash: preview.resultHash, state: 'missing',
          member: { ...sourceMember, file, operationId: request.operationId } })
      }
    }
    if (!items.length) invalid('A selected original recovery member is unavailable.')
    const op: Operation = { schema: 'agentmux.restore-operation.v1', namespace: this.recovery.namespace, requestHash, operationId: request.operationId,
      generationId: request.generationId, manifestHash: hash, inputCutSourceSHA256: manifest.sources.find(source => source.id === 'core.sessions')?.members.find(member => member.id === 'database')?.sha256 ?? hash, state: 'prepared', items }
    for (const selected of this.preparationGroups(items)) {
      const sourceId = selected[0]!.sourceId
      const actor = this.source(sourceId)!
      if (!actor.prepareRestore) {
        // Opaque files are inert only when their original owner explicitly offers restoreMissing.
        if (actor.requiresInputCut) for (const item of selected) { item.state = 'unavailable'; item.code = 'RECOVERY_ORIGINAL_PREPARATION_UNAVAILABLE' }
        continue
      }
      const directory = join(dirname(this.path(request.operationId)), 'prepared', recoveryDigest(sourceId) + '-' + mintObjectId())
      await mkdir(dirname(directory), { recursive: true, mode: 0o700 })
      const result = await actor.prepareRestore(selected.map(item => item.member), directory, {
        inputCutSourceSHA256: op.inputCutSourceSHA256,
        original: async id => {
          const member = manifest.sources.find(source => source.id === sourceId)?.members.find(member => member.id === id)
          if (!member) return null
          if ((await this.recovery.readManifest(request.generationId, true, new Set([JSON.stringify([sourceId, id])]))).hash !== hash) invalid('The original source changed during preparation.')
          const { bytes: _bytes, ...base } = member
          return { ...base, file: this.recovery.blobPath(member.sha256), operationId: request.operationId, originalSHA256: member.sha256 }
        }
      })
      if (result.state === 'unavailable') {
        await rm(directory, { recursive: true, force: true }).catch(() => {})
        for (const item of selected) {
          const reasons = result.selectors.filter(value => value.memberId === undefined || value.memberId === item.member.id).map(value => value.reason)
          item.state = 'unavailable'; item.code = [...new Set(reasons)].join(',') || (result.selectors.length ? 'RECOVERY_SOURCE_COHORT_UNAVAILABLE' : 'RECOVERY_RESTORE_UNAVAILABLE')
        }
        continue
      }
      if (result.members.length !== selected.length) invalid('The original owner prepared a different recovery selection.')
      for (const item of selected) {
        const member = result.members.find(value => value.id === item.member.id)
        if (!member || member.target !== item.member.target || member.kind !== item.member.kind || member.operationId !== request.operationId || relative(directory, member.file).startsWith('..')) invalid('The original owner prepared another target.')
        if ((await hashRecoveryFile(member.file)).sha256 !== member.sha256) invalid('The prepared original owner material changed.')
        item.member = { ...member, originalSHA256: item.member.originalSHA256 ?? item.member.sha256 }
        if (actor.requiresInputCut && result.metadata?.inertArchives !== true) {
          item.requiresInputCut = true
          if (!this.recovery.inputCuts) { item.state = 'unavailable'; item.code = 'RECOVERY_INPUT_CUT_OWNER_UNAVAILABLE' }
        }
      }
      // The original owner orders its own cohort (for example a ledger before
      // its confirmation member); Core does not infer protocols from filenames.
      const ordered = result.members.map(member => selected.find(item => item.member.id === member.id)!)
      const at = items.indexOf(selected[0]!)
      for (const item of selected) items.splice(items.indexOf(item), 1)
      items.splice(at, 0, ...ordered)
    }
    if (items.some(item => item.state === 'unavailable')) op.state = 'unavailable'
    await this.save(op)
    return observation(op)
  }

  private *preparationGroups(items: Item[]) {
    const missing = items.filter(item => item.state === 'missing' && !item.input)
    for (const sourceId of new Set(missing.map(item => item.sourceId))) {
      const actor = this.source(sourceId)!
      const selected = missing.filter(item => item.sourceId === sourceId)
      if (!actor.restoreGroup) { yield selected; continue }
      const groups = new Map<number, typeof selected>()
      for (const item of selected) {
        const key = actor.restoreGroup(item.memberId)
        item.group = JSON.stringify([sourceId, key])
        const group = groups.get(key)
        if (group) group.push(item)
        else groups.set(key, [item])
      }
      // A saved operation keeps this order on retries, including old manifests.
      const ordered = [...groups].sort(([a], [b]) => a - b).map(([, group]) => group)
      const positions = selected.map(item => items.indexOf(item))
      ordered.flat().forEach((item, index) => { items[positions[index]!] = item })
      yield* ordered
    }
  }

  private async completed(op: Operation): Promise<RestoreObservation> {
    await this.reclaimUnusedPreparation(op.operationId, op).catch(this.reportCleanupFailure)
    return observation(op)
  }
  async apply(operationId: string): Promise<RestoreObservation> {
    const op = await this.load(operationId)
    // The durable receipt is an original outcome, not a new request to publish
    // an old snapshot again after later edits, retirement or deletion.
    if (op.state === 'complete') return this.completed(op)
    // A finished independent group has its own durable outcome. Its files
    // can legitimately change while another group still needs recovery.
    const pending = new Set(op.items.filter(item => item.state === 'missing' || item.state === 'unknown').map(item => item.group))
    const actionable = op.items.filter(item =>
      (item.group === undefined || pending.has(item.group)) && item.state !== 'retained-current' &&
      item.state !== 'unavailable' && !(item.state === 'same' && item.baseline !== null))
    if (op.state === 'unavailable' && !actionable.length) return observation(op)
    if ((await this.recovery.readManifest(op.generationId, true, new Set(actionable.map(item => JSON.stringify([item.sourceId, item.member.id]))))).hash !== op.manifestHash) invalid('The admitted original generation changed after preflight.')
    op.state = 'applying'; await this.save(op)
    let failed: Item | undefined
    for (const item of actionable) {
      if (failed) {
        // Only the owner can declare the next group independent.
        if (item.sourceId !== failed.sourceId || item.group === undefined) break
        if (item.group === failed.group) continue
      }
      const actor = this.source(item.sourceId)
      if (!actor || (item.input ? !actor.restoreInput : !actor.restoreMissing)) { item.state = 'unavailable'; item.code = 'RECOVERY_ORIGINAL_OWNER_UNAVAILABLE'; continue }
      try {
        // Verify the prepared source on every retry; old pending intent holds are part of these bytes.
        if ((await hashRecoveryFile(item.member.file)).sha256 !== item.member.sha256) invalid('The prepared restore source changed.')
        if (item.input) {
          item.state = 'unknown'; await this.save(op)
          await actor!.restoreInput!(item.member.file, item.input, item.baseline!, item.resultHash!)
          item.state = 'restored'; delete item.code; await this.save(op); continue
        }
        const current = await inspectTarget(actor, item.member)
        if (item.publicationAttempted && !current.present) {
          throw new AgentMuxError('The original publication is unconfirmed.', 'RECOVERY_PUBLICATION_UNCONFIRMED')
        }
        if (current.present && current.baseline !== item.member.sha256) {
          if (item.publicationAttempted) {
            // Only the original owner may recognize a legitimately extended
            // journal. A different object alone cannot settle a lost ACK.
            const result = await actor!.restoreMissing!(item.member)
            if (result !== 'conflict') { item.state = 'restored'; delete item.code; await this.save(op); continue }
            throw new AgentMuxError('The published recovery target changed.', 'RECOVERY_TARGET_CHANGED')
          }
          item.state = 'retained-current'; item.code = 'RECOVERY_TARGET_CHANGED'; continue
        }
        if (item.requiresInputCut && !item.inputCutConfirmed) {
          if (!this.recovery.inputCuts || !/^[a-f0-9]{64}$/u.test(op.inputCutSourceSHA256)) throw new AgentMuxError('The original input cut owner is unavailable. No file was published.', 'RECOVERY_INPUT_CUT_OWNER_UNAVAILABLE')
          const cut = await this.recovery.inputCuts.admit({ operationId, sourceSHA256: op.inputCutSourceSHA256 })
          if (cut.state !== 'admitted') throw new AgentMuxError('The original input cut has unresolved owners. Inspect this same recovery operation.', 'RECOVERY_INPUT_CUT_UNAVAILABLE')
          item.inputCutConfirmed = true
        }
        item.state = 'unknown'; item.publicationAttempted = true; await this.save(op)
        const result = await actor!.restoreMissing!(item.member)
        item.state = result === 'conflict' ? 'retained-current' : result === 'same' ? 'same' : 'restored'
        delete item.code
        await this.save(op)
      } catch (error) {
        item.state = 'unknown'; item.code = code(error); op.state = 'unknown'
        try { await this.save(op) } catch { return observation(op) }
        if (item.group === undefined) return observation(op)
        failed = item
      }
    }
    if (failed) return observation(op)
    op.state = op.items.some(item => item.state === 'unavailable') ? 'unavailable' : 'complete'
    await this.save(op)
    return op.state === 'complete' ? this.completed(op) : observation(op)
  }
}
