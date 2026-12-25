import { createHash } from 'node:crypto'
import { mkdir, open, opendir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { AgentMuxError, durableWriteFile, restoreMissingRecoveryFile, mintObjectId, parseSpaceCloseParams, parseSpaceClosePlan, parseSpaceCloseProjection,
  parseSpaceCloseReceipt, parseSpaceCloseActor, parseSpaceCloseListParams, parseSpaceCloseCommitResult, parseTerminalControlResult, spaceCloseDecisions, spaceCloseDigest,
  type SpaceCloseApply, type SpaceCloseContext, type SpaceCloseMethod, type SpaceCloseParams, type SpaceClosePort,
  type SpaceClosePrepare, type SpaceCloseListParams, type SpaceCloseList, type SpaceCloseSummary, type SpaceCloseResults, type SpaceCloseProjection, type SpaceCloseReceipt, type SpaceCloseResource,
  type SpaceCloseResourceResult, type SpaceClosePlan, type SpaceCloseCommitResult } from '@agentmux/core'
import type { WorkbenchUserStateStore } from './workbench-user-state.js'
import type { RecoverySource, RecoveryRestoreMember } from '@agentmux/core'
import { captureWorkbenchRecoveryFiles, inspectWorkbenchRecoveryFiles } from './workbench-recovery-source.js'
import { confirmExistingWorkbenchRecoveryMember, prepareWorkbenchRecoveryMembers, readWorkbenchRecoveryMember, recoveryUnavailable } from './workbench-recovery-restore.js'

export type WorkbenchClosePorts = {
  authority(): SpaceClosePlan['authority']
  capture(input: SpaceClosePrepare): Promise<SpaceCloseProjection>
  prepareTerminal(resource: Extract<SpaceCloseResource, { kind: 'session' }>, operationId: string): Promise<NonNullable<SpaceClosePlan['children'][number]['terminal']>>
  reserve(record: SpaceCloseReceipt): Promise<void>
  validate(record: SpaceCloseReceipt, key: string): Promise<void>
  effect(resource: SpaceCloseResource, child: SpaceClosePlan['children'][number], context: SpaceCloseContext): Promise<SpaceCloseResourceResult>
  inspect(resource: SpaceCloseResource, child: SpaceClosePlan['children'][number], context: SpaceCloseContext): Promise<Pick<SpaceCloseResourceResult, 'receipt' | 'inspection'> | null>
  commit(record: SpaceCloseReceipt): Promise<SpaceCloseCommitResult>
  release(record: SpaceCloseReceipt): Promise<void>
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const same = (left: unknown, right: unknown) => spaceCloseDigest(left) === spaceCloseDigest(right)
const unavailable = (message: string) => new AgentMuxError(message + ' Keep the original operation and workface; no replacement close was authorized.', 'WORKBENCH_CLOSE_UNCONFIRMED')
async function syncDirectory(path: string): Promise<void> { const handle = await open(path, 'r'); try { await handle.sync() } finally { await handle.close() } }

/** Thin independent members under the original Main user-state owner. No layout/draft copy or hot-write history. */
export class WorkbenchCloseOwner implements SpaceClosePort {
  private readonly observed = new Map<string, SpaceCloseReceipt>()
  private readonly acknowledgedImages = new Map<string, string>()
  private readonly writes = new Map<string, Promise<void>>()
  /** One Renderer reservation per Tab, shared by all close entry points. */
  private readonly tabCloses = new Map<string, Promise<void>>()
  private readonly observationVersions = new Map<string, number>()
  /** Observed existence is separate from any writer/directory-sync acknowledgement. */
  private readonly knownMembers = new Set<string>()
  private namespaceObserved = false
  /** Only admitted work/reads retain a shared image, never the historical namespace. */
  private readonly live = new Map<string, { record: SpaceCloseReceipt; references: number; applying: boolean }>()
  private readonly directory: string
  private readonly ownerId: string
  private boundPorts: WorkbenchClosePorts | undefined
  private restoration: Promise<void> = Promise.resolve()
  constructor(store: Pick<WorkbenchUserStateStore, 'path'>, ports?: WorkbenchClosePorts) { this.directory = store.path + '.close-operations'; this.ownerId = spaceCloseDigest(store.path); this.boundPorts = ports }
  private get ports(): WorkbenchClosePorts { if (!this.boundPorts) throw unavailable('The original workface owner is not bound.'); return this.boundPorts }
  bindPorts(ports: WorkbenchClosePorts): () => void {
    this.boundPorts = ports
    return () => { if (this.boundPorts === ports) this.boundPorts = undefined }
  }
  retainRecoveryGaps(memberIds: readonly string[]): void {
    for (const id of memberIds) { const match = /^operations\/([a-f0-9]{64})\.json(?:\.(?:prepare|apply))?$/u.exec(id); if (match) { this.knownMembers.add(match[1]!); this.namespaceObserved = true } }
  }
  recoverySource(): RecoverySource & { inspect(): Promise<string> } {
    const id = 'desktop.close-operations'
    const namespaces = [{ id: 'operations', directory: this.directory,
      accepts: (name: string) => /^[a-f0-9]{64}\.json(?:\.(?:prepare|apply))?$/u.test(name) }]
    return { id, ownedPaths: [this.directory], inspect: () => inspectWorkbenchRecoveryFiles([], namespaces), capture: async directory => {
      await Promise.allSettled([...this.writes.values()])
      const result = await captureWorkbenchRecoveryFiles(id, directory, [], namespaces)
      if (this.namespaceObserved && result.members.length === 0 && result.gaps.length === 0)
        result.gaps.push({ sourceId: id, memberId: 'operations', code: 'RECOVERY_KNOWN_NAMESPACE_EMPTY' })
      return result
    }, prepareRestore: (members, directory) => this.prepareRecoveryMembers(members, directory), restoreMissing: member => {
      const operation = this.restoration.then(async () => {
        const target = this.recoveryTarget(member), raw = await readWorkbenchRecoveryMember(member, target)
        if (member.id.endsWith('.json')) {
          const record = parseSpaceCloseReceipt(JSON.parse(raw))
          if (record.phase === 'prepared' && record.outcome !== 'unknown') throw recoveryUnavailable('DESKTOP_RECOVERY_PREPARATION_REQUIRED')
          if (target !== this.path(record.operationId)) throw recoveryUnavailable('DESKTOP_RECOVERY_MEMBER_MISMATCH')
        } else await this.validateRecoveryMarker(member, raw)
        const existing = await confirmExistingWorkbenchRecoveryMember(member, target)
        if (existing) return existing
        if (this.boundPorts) throw recoveryUnavailable('DESKTOP_CLOSE_OWNER_ACTIVE')
        return await restoreMissingRecoveryFile(member.file, target, member.sha256)
      })
      this.restoration = operation.then(() => {}, () => {})
      return operation
    } }
  }
  private recoveryTarget(member: RecoveryRestoreMember): string {
    if (!/^operations\/[a-f0-9]{64}\.json(?:\.(?:prepare|apply))?$/u.test(member.id)) throw recoveryUnavailable('DESKTOP_RECOVERY_MEMBER_MISMATCH')
    return join(this.directory, member.id.slice('operations/'.length))
  }
  private async validateRecoveryMarker(member: RecoveryRestoreMember, raw: string, records?: Map<string, SpaceCloseReceipt>): Promise<void> {
    const target = this.recoveryTarget(member), base = target.replace(/\.(?:prepare|apply)$/u, '')
    let record = records?.get(base)
    if (!record) {
      try { record = parseSpaceCloseReceipt(JSON.parse(await readFile(base, 'utf8'))) }
      catch { throw recoveryUnavailable('DESKTOP_RECOVERY_CLOSE_COHORT_REQUIRED') }
    }
    const value = JSON.parse(raw)
    if (this.path(record.operationId) !== base || value?.planDigest !== record.planDigest) throw recoveryUnavailable('DESKTOP_RECOVERY_MEMBER_MISMATCH')
    if (member.id.endsWith('.prepare')) {
      if (!same(value.request, record.request) || !same(value.preparedBy, record.preparedBy) || value.preparedAt !== record.preparedAt) throw recoveryUnavailable('DESKTOP_RECOVERY_MEMBER_MISMATCH')
    } else {
      const approvedBy = parseSpaceCloseActor(value.approvedBy)
      if (approvedBy.kind === 'agent' || !Array.isArray(value.decisions) || spaceCloseDigest(value.decisions.map(spaceCloseDigest).sort()) !== spaceCloseDigest(spaceCloseDecisions(record.plan).map(spaceCloseDigest).sort()) ||
          record.approvedBy && !same(record.approvedBy, approvedBy)) throw recoveryUnavailable('DESKTOP_RECOVERY_MEMBER_MISMATCH')
    }
  }
  private async prepareRecoveryMembers(members: RecoveryRestoreMember[], directory: string) {
    const records = new Map<string, SpaceCloseReceipt>()
    const raw = new Map<string, string>()
    const ordered = [...members].sort((a, b) => Number(!a.id.endsWith('.json')) - Number(!b.id.endsWith('.json')) || a.id.localeCompare(b.id))
    return await prepareWorkbenchRecoveryMembers(ordered, directory, async member => {
      if (this.boundPorts) throw recoveryUnavailable('DESKTOP_CLOSE_OWNER_ACTIVE')
      // A marker may precede its ledger in the selected list. Validate the whole
      // selected cohort before preparing any restored record as an operation.
      if (!raw.size) for (const value of members) raw.set(value.id, await readWorkbenchRecoveryMember(value, this.recoveryTarget(value)))
      if (!records.size) for (const value of members.filter(value => value.id.endsWith('.json'))) {
        const record = parseSpaceCloseReceipt(JSON.parse(raw.get(value.id)!)), target = this.recoveryTarget(value)
        if (target !== this.path(record.operationId) || this.observed.has(record.operationId) || this.live.has(record.operationId) || this.writes.has(record.operationId)) throw recoveryUnavailable('DESKTOP_CLOSE_OWNER_ACTIVE')
        records.set(target, record)
      }
      for (const [target, record] of records) {
        const prepareId = 'operations/' + hash(record.operationId) + '.json.prepare'
        let marker = raw.get(prepareId)
        if (marker === undefined) {
          try { marker = await readFile(target + '.prepare', 'utf8') }
          catch { throw recoveryUnavailable('DESKTOP_RECOVERY_CLOSE_COHORT_REQUIRED') }
        }
        const admitted = JSON.parse(marker)
        if (admitted?.planDigest !== record.planDigest || !same(admitted.request, record.request) || !same(admitted.preparedBy, record.preparedBy) || admitted.preparedAt !== record.preparedAt) throw recoveryUnavailable('DESKTOP_RECOVERY_MEMBER_MISMATCH')
      }
      let value = raw.get(member.id)!
      if (member.id.endsWith('.json')) {
        const record = records.get(this.recoveryTarget(member))!
        // Historical preparation cannot refute a later missing apply claim.
        // This original intent remains inspectable, never dispatchable again.
        if (record.phase === 'prepared') value = JSON.stringify(parseSpaceCloseReceipt({ ...record, outcome: 'unknown', diskDurability: 'unconfirmed',
          issue: 'Restored historical close preparation; later apply facts are unconfirmed. Inspect this original operation without applying again.' })) + '\n'
      } else await this.validateRecoveryMarker(member, value, records)
      if (this.boundPorts) throw recoveryUnavailable('DESKTOP_CLOSE_OWNER_ACTIVE')
      return value
    })
  }
  private path(id: string): string { return join(this.directory, hash(id) + '.json') }
  private retain(record: SpaceCloseReceipt) {
    let entry = this.live.get(record.operationId)
    if (!entry) { entry = { record, references: 0, applying: false }; this.live.set(record.operationId, entry) }
    entry.references++
    return { entry, release: () => { if (--entry!.references === 0) this.live.delete(record.operationId) } }
  }
  private async marker(path: string, value: unknown): Promise<boolean> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 }); this.namespaceObserved = true; await syncDirectory(dirname(this.directory))
    const handle = await open(path, 'wx', 0o600).catch(error => { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null; throw error })
    if (!handle) return false
    try { await handle.writeFile(JSON.stringify(value) + '\n'); await handle.sync() } finally { await handle.close() }
    await syncDirectory(this.directory)
    return true
  }
  private async exists(path: string): Promise<boolean> {
    try { const handle = await open(path, 'r'); await handle.close(); return true }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
  }
  private async read(id: string, diskOnly = false): Promise<SpaceCloseReceipt | null> {
    if (!diskOnly && this.live.has(id)) return structuredClone(this.live.get(id)!.record)
    if (!diskOnly && this.observed.has(id)) return structuredClone(this.observed.get(id)!)
    let image: string
    try { image = await readFile(this.path(id), 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      if (this.knownMembers.has(hash(id)) || this.acknowledgedImages.has(id) || await this.exists(this.path(id) + '.prepare') || await this.exists(this.path(id) + '.apply')) {
        this.knownMembers.add(hash(id)); this.namespaceObserved = true
        throw unavailable('The admitted close record is missing.')
      }
      return null
    }
    this.knownMembers.add(hash(id)); this.namespaceObserved = true
    let record: SpaceCloseReceipt
    try { record = parseSpaceCloseReceipt(JSON.parse(image)) } catch (error) { throw unavailable('Reading original close ' + id + ' is unconfirmed: ' + String(error)) }
    if (record.operationId !== id) throw unavailable('The original close record answers another operation.')
    record.diskDurability = this.acknowledgedImages.get(id) === hash(image) ? 'confirmed' : 'unconfirmed'
    // A readable prepared image cannot refute an original apply claim whose later write was lost.
    if (record.phase === 'prepared' && await this.exists(this.path(id) + '.apply')) {
      record.outcome = 'unknown'; record.issue = 'An original apply claim exists; its dispatch or result is unconfirmed. Inspect this operation, without applying again.'
    }
    return record
  }
  /** An explicit inspection can confirm the exact current ledger without writing it or applying its plan. */
  private async confirmStoredReceipt(record: SpaceCloseReceipt, context: SpaceCloseContext): Promise<void> {
    const id = record.operationId
    if (record.diskDurability === 'confirmed' || this.observed.has(id) || this.writes.has(id) ||
        (record.phase !== 'settled' && !(record.phase === 'prepared' && record.outcome === 'prepared' &&
          this.boundPorts && same(record.plan.authority, this.boundPorts.authority())))) return
    const path = this.path(id), version = this.observationVersions.get(id)
    try {
      await context.assertCurrent?.()
      context.signal?.throwIfAborted()
      const handle = await open(path, 'r')
      let image: string
      try {
        image = await handle.readFile('utf8')
        const stored = parseSpaceCloseReceipt(JSON.parse(image))
        if (!same({ ...stored, diskDurability: 'unconfirmed' }, record)) return
        if (record.phase === 'prepared' && await this.exists(path + '.apply')) return
        await handle.sync()
      } finally { await handle.close() }
      await syncDirectory(this.directory)
      const current = await readFile(path, 'utf8')
      if (current !== image || this.observationVersions.get(id) !== version ||
          (record.phase === 'prepared' && await this.exists(path + '.apply'))) return
      this.acknowledgedImages.set(id, hash(image))
      record.diskDurability = 'confirmed'
    } catch (error) {
      record.issue ??= 'The original close was read; confirming its current saved receipt failed: ' + String(error)
    }
  }
  private save(record: SpaceCloseReceipt, initial = false): Promise<void> {
    const id = record.operationId, version = (this.observationVersions.get(id) ?? 0) + 1
    this.observationVersions.set(id, version); record.updatedAt = Math.max(record.updatedAt, Date.now()); record.diskDurability = 'unconfirmed'; this.observed.set(id, structuredClone(record))
    const writing = (this.writes.get(id) ?? Promise.resolve()).then(() => this.saveCurrent(record, initial, version))
    const tail = writing.finally(() => { if (this.writes.get(id) === tail) this.writes.delete(id) })
    this.writes.set(id, tail); return writing
  }
  private async saveCurrent(record: SpaceCloseReceipt, initial: boolean, version: number): Promise<void> {
    const id = record.operationId
    this.acknowledgedImages.delete(id)
    try {
      if (!initial) {
        const previous = await this.read(id, true)
        if (!previous || previous.planDigest !== record.planDigest || !same(previous.request, record.request) || !same(previous.preparedBy, record.preparedBy)) throw unavailable('The original close member changed or disappeared.')
      }
      const image = JSON.stringify({ ...record, diskDurability: 'confirmed' }) + '\n'
      await durableWriteFile(this.path(id), image, { mode: 0o600, requireDirectorySync: true })
      this.acknowledgedImages.set(id, hash(image))
      if (this.observationVersions.get(id) === version) { record.diskDurability = 'confirmed'; this.observed.delete(id) }
    } catch (error) {
      record.issue = 'Original close facts are retained in this owner; receipt persistence is unconfirmed. ' + String(error)
      this.observed.set(id, structuredClone(record))
    }
  }
  private authorizeRead(record: SpaceCloseReceipt, context: SpaceCloseContext): void {
    if (context.actor.kind === 'agent' && !same(context.actor, record.preparedBy)) throw new AgentMuxError('A managed Agent can read only its own redacted close plan.', 'CONTROL_PERMISSION_DENIED')
  }
  private samePrepare(record: SpaceCloseReceipt, request: SpaceClosePrepare, context: SpaceCloseContext): void {
    this.authorizeRead(record, context)
    if (!same(record.request, request) || !same(record.preparedBy, context.actor)) throw new AgentMuxError('This original close operation belongs to another preparation. Inspect it; do not replace its plan.', 'WORKBENCH_CLOSE_CONFLICT')
  }
  private async prepare(input: SpaceClosePrepare, context: SpaceCloseContext): Promise<SpaceCloseReceipt> {
    const prior = await this.read(input.operationId)
    if (prior) { this.samePrepare(prior, input, context); return prior }
    await context.assertCurrent?.(); context.signal?.throwIfAborted()
    const authority = this.ports.authority(), projection = parseSpaceCloseProjection(await this.ports.capture(input))
    const children: SpaceClosePlan['children'] = []
    for (const resource of projection.resources) {
      const operationId = mintObjectId()
      let terminal: SpaceClosePlan['children'][number]['terminal'] = null, issue: SpaceClosePlan['children'][number]['issue'] = null
      if (resource.kind === 'session' && resource.control.kind === 'terminal') {
        try { terminal = await this.ports.prepareTerminal(resource, operationId) }
        catch { issue = 'native-unconfirmed' }
      }
      children.push({ key: resource.key, operationId, terminal, issue })
    }
    if (!same(authority, this.ports.authority())) throw unavailable('The original workface document changed while preparing.')
    const plan = parseSpaceClosePlan({ authority, target: input.target, keepAgentSessions: input.keepAgentSessions, projection, children })
    const preparedAt = Date.now()
    const record: SpaceCloseReceipt = { operationId: input.operationId, request: input, plan, planDigest: spaceCloseDigest(plan), preparedBy: context.actor,
      approvedBy: null, decisions: [], preparedAt, updatedAt: preparedAt, phase: 'prepared', outcome: 'prepared',
      resources: children.map(c => ({ key: c.key, operationId: c.operationId, outcome: 'pending', receipt: null })),
      clientProjection: { applied: false, removedRegions: [], retainedRegions: projection.surfaces.map(s => s.owner.regionId), save: null }, spatialContribution: { save: null }, diskDurability: 'unconfirmed' }
    await context.assertCurrent?.(); context.signal?.throwIfAborted()
    // Permanent atomic admission; an absent result after this marker is unknown, never new.
    if (!await this.marker(this.path(input.operationId) + '.prepare', { planDigest: record.planDigest, request: input, preparedBy: context.actor, preparedAt: record.preparedAt })) {
      const original = await this.read(input.operationId)
      if (!original) throw unavailable('The original close preparation is still unconfirmed.')
      this.samePrepare(original, input, context); return original
    }
    this.knownMembers.add(hash(input.operationId))
    await this.save(record, true)
    return structuredClone(record)
  }
  private async observeEffect(record: SpaceCloseReceipt, index: number, resource: SpaceCloseResource, child: SpaceClosePlan['children'][number], context: SpaceCloseContext): Promise<SpaceCloseResourceResult> {
    const lease = this.retain(record), pending = Promise.resolve().then(() => this.ports.effect(resource, child, context))
    let timer: NodeJS.Timeout | undefined, expired = false
    try { return await Promise.race([pending, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { expired = true; reject(unavailable('This child result is unconfirmed after five seconds; its original effect was not cancelled.')) }, 5_000)
    })]) }
    finally {
      if (timer) clearTimeout(timer)
      if (!expired) lease.release()
      else void pending.then(async result => {
        // A late original ACK updates only its retained facts, never the projection a second time.
        const resources = [...record.resources]; resources[index] = result
        parseSpaceCloseReceipt({ ...record, resources }); record.resources = resources
        await this.save(record)
      }).catch(error => { record.issue = [record.issue, 'The original late child result remains unconfirmed: ' + String(error)].filter(Boolean).join('\n') }).finally(lease.release)
    }
  }
  private async apply(input: SpaceCloseApply, context: SpaceCloseContext): Promise<SpaceCloseReceipt> {
    if (context.actor.kind === 'agent') throw new AgentMuxError('A managed Agent cannot approve discard, Stop or Browser close.', 'CONTROL_PERMISSION_DENIED')
    const record = await this.read(input.operationId)
    if (!record || record.planDigest !== input.expectedPlanDigest) throw unavailable('The exact original prepared plan is unavailable or has another digest.')
    const sorted = (values: unknown[]) => values.map(spaceCloseDigest).sort()
    if (!same(sorted(input.decisions), sorted(spaceCloseDecisions(record.plan)))) throw new AgentMuxError('Confirm every exact original draft and resource decision, without duplicates or substitutions.', 'WORKBENCH_CLOSE_DECISIONS_REQUIRED')
    if (record.phase !== 'prepared' || record.outcome !== 'prepared') {
      if (record.approvedBy && (!same(record.approvedBy, context.actor) || !same(sorted(record.decisions), sorted(input.decisions)))) throw new AgentMuxError('The original apply belongs to another actor or decision. Read its original receipt.', 'WORKBENCH_CLOSE_CONFLICT')
      return record
    }
    // Wait before the durable claim. The previous close may have changed the
    // document, target or last View. Never renew the plan on the caller's behalf.
    const tabId = record.plan.target.tabId
    const previous = this.tabCloses.get(tabId) ?? Promise.resolve()
    const operation = previous.then(() => this.applyPrepared(record, input, context))
    const tail = operation.then(() => {}, () => {})
    this.tabCloses.set(tabId, tail)
    try { return await operation }
    finally { if (this.tabCloses.get(tabId) === tail) this.tabCloses.delete(tabId) }
  }
  private async applyPrepared(record: SpaceCloseReceipt, input: SpaceCloseApply, context: SpaceCloseContext): Promise<SpaceCloseReceipt> {
    await context.assertCurrent?.(); context.signal?.throwIfAborted()
    if (!same(record.plan.authority, this.ports.authority())) throw new AgentMuxError(
      'The workface document changed. The current document cannot apply this plan. Review its current position.', 'WORKBENCH_CLOSE_DOCUMENT_CHANGED')
    // wx is the exact durable at-most-once apply claim, never an expiring lease.
    if (!await this.marker(this.path(input.operationId) + '.apply', { planDigest: record.planDigest, approvedBy: context.actor, decisions: input.decisions })) {
      const original = await this.read(input.operationId)
      if (!original) throw unavailable('The original apply result is unavailable.')
      return original
    }
    const lease = this.retain(record); record = lease.entry.record; lease.entry.applying = true
    try {
      record.approvedBy = context.actor; record.decisions = input.decisions; record.phase = 'applying'; record.outcome = 'unknown'
      await this.save(record)
      if (record.diskDurability !== 'confirmed') return structuredClone(record)
      try {
        await this.ports.reserve(record)
        await Promise.all(record.plan.children.map(async child => {
          const index = record.resources.findIndex(r => r.key === child.key), resource = record.plan.projection.resources.find(r => r.key === child.key)!
          try {
            await context.assertCurrent?.(); context.signal?.throwIfAborted()
            if (!same(record.plan.authority, this.ports.authority())) throw unavailable('The original workface document changed before this child effect.')
            await this.ports.validate(record, child.key)
            if (child.issue) throw unavailable('The original raw Native fence was unconfirmed at preparation.')
            record.resources[index] = await this.observeEffect(record, index, resource, child, context)
            // Validate the real child receipt against its frozen original before consuming it.
            parseSpaceCloseReceipt(record)
          } catch (error) {
            record.resources[index] = { key: child.key, operationId: child.operationId, outcome: 'unknown', receipt: null, issue: String(error) }
          }
          await this.save(record)
        }))
        while (this.writes.has(record.operationId)) await this.writes.get(record.operationId)
        if (record.diskDurability !== 'confirmed') return structuredClone(record)
        const committed = parseSpaceCloseCommitResult(await this.ports.commit(record))
        // Keeping the workface visible while a spatial write is unconfirmed
        // is not proof that a partial close reached the original document.
        const outcome = !committed.clientProjection.applied && committed.spatialContribution.save?.diskDurability === 'unconfirmed' ? 'unknown'
          : committed.clientProjection.retainedRegions.length || record.resources.some(r => r.outcome !== 'acknowledged') ? 'partial'
          : committed.clientProjection.applied && committed.clientProjection.save?.diskDurability === 'confirmed' && committed.spatialContribution.save?.diskDurability === 'confirmed' ? 'applied' : 'unknown'
        // A malformed/partial source envelope cannot erase already-held ACKs or
        // certify missing projection rows as a completed close.
        const confirmed = parseSpaceCloseReceipt({ ...record, ...committed, phase: 'settled', outcome })
        Object.assign(record, confirmed)
      } catch (error) {
        record.phase = 'settled'; record.outcome = 'unknown'; record.issue = String(error)
      } finally { await this.ports.release(record).catch(error => { record.issue = [record.issue, 'Releasing original close reservation is unconfirmed: ' + String(error)].filter(Boolean).join('\n') }) }
      await this.save(record)
      return structuredClone(record)
    } finally { lease.entry.applying = false; lease.release() }
  }
  private async list(value: SpaceCloseListParams, context: SpaceCloseContext): Promise<SpaceCloseList> {
    const input = parseSpaceCloseListParams(value), actorScope = spaceCloseDigest(context.actor), cursor = input.cursor
    if (cursor && (cursor.ownerId !== this.ownerId || cursor.actorScope !== actorScope)) throw new AgentMuxError('This close cursor belongs to another owner or actor. Begin a new live-page read.', 'WORKBENCH_CLOSE_CURSOR_EXPIRED')
    const limit = input.limit ?? 25, selected: string[] = []
    const choose = (member: string) => {
      if (cursor && member <= cursor.afterMember || selected.includes(member)) return
      selected.push(member); selected.sort(); if (selected.length > limit + 1) selected.pop()
    }
    let namespaceMissing = false
    try {
      const directory = await opendir(this.directory)
      this.namespaceObserved = true
      for await (const entry of directory) {
        const match = /^([a-f0-9]{64})\.json(?:\.(?:prepare|apply))?$/u.exec(entry.name)
        if (match) choose(match[1]!)
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') namespaceMissing = true; else throw unavailable('Reading the original close namespace failed: ' + String(error)) }
    // Exceptional live ACK custody remains discoverable even when its disk member vanished.
    const heldRecords = new Map([...this.observed, ...[...this.live].map(([id, entry]) => [id, entry.record] as const)])
    for (const id of heldRecords.keys()) choose(hash(id))
    for (const member of this.knownMembers) choose(member)
    if (namespaceMissing && !heldRecords.size && this.namespaceObserved) throw unavailable('The original close namespace disappeared after this owner observed it.')
    const more = selected.length > limit, members = selected.slice(0, limit), items: SpaceCloseSummary[] = [], issues: SpaceCloseList['issues'] = []
    const belongs = (actor: SpaceCloseReceipt['preparedBy']) => context.actor.kind !== 'agent' || same(actor, context.actor)
    for (const member of members) {
      await context.assertCurrent?.(); context.signal?.throwIfAborted()
      try {
        const held = [...heldRecords.values()].find(r => hash(r.operationId) === member)
        const raw = held ?? parseSpaceCloseReceipt(JSON.parse(await readFile(join(this.directory, member + '.json'), 'utf8')))
        this.knownMembers.add(member)
        if (hash(raw.operationId) !== member) throw unavailable('The original close member answers another operation.')
        if (!belongs(raw.preparedBy)) continue
        const record = held ?? await this.read(raw.operationId)
        if (!record) throw unavailable('The original close record disappeared during this read.')
        this.authorizeRead(record, context)
        items.push({ operationId: record.operationId, target: record.request.target, preparedBy: record.preparedBy, phase: record.phase, outcome: record.outcome,
          preparedAt: record.preparedAt, updatedAt: record.updatedAt, planDigest: record.planDigest, diskDurability: record.diskDurability })
        if (held && namespaceMissing) issues.push({ code: 'member-unconfirmed', member: context.actor.kind === 'agent' ? null : member })
      } catch {
        // A confirmed admission marker can name an unknown result; it never grants another apply.
        try {
          const marker = JSON.parse(await readFile(join(this.directory, member + '.json.prepare'), 'utf8')) as Record<string, unknown>
          const request = parseSpaceCloseParams('space.close.prepare', marker.request), preparedBy = parseSpaceCloseActor(marker.preparedBy)
          if (hash(request.operationId) !== member || typeof marker.planDigest !== 'string' || !Number.isSafeInteger(marker.preparedAt) || Number(marker.preparedAt) < 0) throw unavailable('The original close admission marker is malformed.')
          if (!belongs(preparedBy)) continue
          items.push({ operationId: request.operationId, target: request.target, preparedBy, phase: 'unconfirmed', outcome: 'unknown', preparedAt: marker.preparedAt as number,
            updatedAt: marker.preparedAt as number, planDigest: marker.planDigest, diskDurability: 'unconfirmed' })
        } catch { /* Source membership is unknown, not an empty successful page. */ }
        issues.push({ code: 'member-unconfirmed', member: context.actor.kind === 'agent' ? null : member })
      }
    }
    if (namespaceMissing && this.namespaceObserved && !issues.length) issues.push({ code: 'member-unconfirmed', member: null })
    return { ownerId: this.ownerId, observedAt: Date.now(), coverage: 'live-page', availability: issues.length ? 'partial' : 'complete', items,
      nextCursor: more ? { ownerId: this.ownerId, actorScope, afterMember: members.at(-1)! } : null, issues }
  }
  async call<M extends SpaceCloseMethod>(method: M, value: SpaceCloseParams[M], context: SpaceCloseContext): Promise<SpaceCloseResults[M]> {
    const input = parseSpaceCloseParams(method, value)
    if (method === 'space.close.ls') return await this.list(input as SpaceCloseListParams, context) as SpaceCloseResults[M]
    if (method === 'space.close.prepare') return { operation: await this.prepare(input as SpaceClosePrepare, context) } as SpaceCloseResults[M]
    if (method === 'space.close.apply') return { operation: await this.apply(input as SpaceCloseApply, context) } as SpaceCloseResults[M]
    let operation = await this.read((input as { operationId: string }).operationId)
    if (operation) {
      this.authorizeRead(operation, context)
      if (operation.phase !== 'prepared' && context.actor.kind !== 'agent') {
        const lease = this.retain(operation), querying = lease.entry.record; operation = querying
        try {
          if (lease.entry.applying) return { operation: structuredClone(querying) } as SpaceCloseResults[M]
          let changed = false
          await Promise.all(querying.resources.map(async (original, index) => {
            if (original.outcome !== 'unknown' && original.outcome !== 'pending') return
            const child = querying.plan.children.find(c => c.key === original.key)!, resource = querying.plan.projection.resources.find(r => r.key === child.key)!
            try {
              await context.assertCurrent?.(); context.signal?.throwIfAborted()
              const facts = await this.ports.inspect(resource, child, context)
              if (!facts) return
              const current = querying.resources[index]!
              if (current.outcome !== 'unknown' && current.outcome !== 'pending') return
              const { inspectionIssue: _previousRead, ...retained } = current
              const candidate = { ...retained, ...facts, outcome: facts.receipt && 'action' in facts.receipt && ['applied', 'no-op'].includes(facts.receipt.outcome) ? 'acknowledged' as const : current.outcome }
              const resources = [...querying.resources]; resources[index] = candidate
              parseSpaceCloseReceipt({ ...querying, resources })
              if (!same(current, candidate)) { querying.resources[index] = candidate; changed = true }
            } catch (error) {
              const current = querying.resources[index]!, inspectionIssue = 'Reading this original child is unconfirmed: ' + String(error)
              if ((current.outcome === 'unknown' || current.outcome === 'pending') && current.inspectionIssue !== inspectionIssue) { querying.resources[index] = { ...current, inspectionIssue }; changed = true }
            }
          }))
          // Only facts change. In particular a recovered child ACK never repeats
          // the final projection transaction or consumes another draft witness.
          if (changed) await this.save(querying)
        } finally { lease.release() }
      }
      if (context.actor.kind !== 'agent') await this.confirmStoredReceipt(operation, context)
    }
    return { operation } as SpaceCloseResults[M]
  }
}

/** Business composition for callers that already have the original live ports. */
export function createDesktopWorkbenchCloseOwner(input: Parameters<typeof createDesktopWorkbenchClosePorts>[0] & { store: Pick<WorkbenchUserStateStore, 'path'> }): WorkbenchCloseOwner {
  return new WorkbenchCloseOwner(input.store, createDesktopWorkbenchClosePorts(input))
}

/** Production composition: the Renderer owns topology/drafts, each original resource owns its effect. */
export function createDesktopWorkbenchClosePorts(input: {
  bridge: import('./control-ipc-bridge.js').DesktopControlIpcBridge
  authority(): SpaceClosePlan['authority']
  runtime: Pick<import('./runtime-controller.js').RuntimeController, 'prepareWorkbenchCloseTerminal' | 'callOriginalCore'>
  closeBrowser(browserId: string): Promise<void>
}): WorkbenchClosePorts {
  const renderer = async (request: import('../shared/workbench-close-control.js').WorkbenchCloseRendererRequest) => {
    const result = await input.bridge.execute(request)
    if (result.operation !== request.operation || result.requestId !== request.requestId) throw unavailable('The original workface returned another close reply.')
    return result
  }
  return {
    authority: input.authority,
    capture: async request => {
      const result = await renderer({ operation: 'workbench.close.capture', requestId: mintObjectId(), input: request })
      if (result.operation !== 'workbench.close.capture') throw unavailable('The original close plan was not returned.')
      return parseSpaceCloseProjection(result.projection)
    },
    prepareTerminal: async (resource, operationId) => {
      if (resource.control.kind !== 'terminal') throw unavailable('The original resource is not a raw Terminal.')
      return await input.runtime.prepareWorkbenchCloseTerminal(resource.control, operationId)
    },
    reserve: async record => { await renderer({ operation: 'workbench.close.reserve', requestId: mintObjectId(), record }) },
    validate: async (record, key) => { await renderer({ operation: 'workbench.close.validate', requestId: mintObjectId(), record, key }) },
    release: async record => { await renderer({ operation: 'workbench.close.release', requestId: mintObjectId(), record }) },
    commit: async record => {
      const result = await renderer({ operation: 'workbench.close.commit', requestId: mintObjectId(), record })
      if (result.operation !== 'workbench.close.commit') throw unavailable('The original projection commit result was not returned.')
      return parseSpaceCloseCommitResult(result.result)
    },
    effect: async (resource, child, context) => {
      let receipt: SpaceCloseResourceResult['receipt']
      if (resource.kind === 'browser') {
        await input.closeBrowser(resource.browserId)
        receipt = { kind: 'browser-closed', browserId: resource.browserId }
      } else if (resource.control.kind === 'terminal') {
        if (!child.terminal) throw unavailable('The original raw Native target was unconfirmed at preparation.')
        const original = { ...child.terminal, target: { ...child.terminal.target, hostId: 'local' } }, { action: _action, ...wire } = original
        const ack = await input.runtime.callOriginalCore(resource.control.hostId, 'terminal.stop', wire, context.originalContext)
        const parsed = parseTerminalControlResult(ack, original)
        if (context.actor.kind === 'device' && !same(parsed.actor, context.actor)) throw unavailable('The original device was not preserved by the raw child transport.')
        receipt = { ...parsed, target: { ...parsed.target, hostId: resource.control.hostId } }
      } else {
        const result = await input.runtime.callOriginalCore(resource.control.hostId, 'agent.stop', {
          target: { kind: 'agent-run', agentSessionId: resource.control.agentSessionId }, expectedRun: resource.control.run, operationId: child.operationId
        }, context.originalContext)
        if (!result.receipt) throw unavailable('The original exact-Run Agent Stop receipt was not returned.')
        receipt = result.receipt
        if (receipt.expectedRun.runId !== resource.control.run.runId) throw unavailable('The original Agent Stop returned another Run.')
      }
      return { key: child.key, operationId: child.operationId, outcome: 'action' in receipt && !['applied', 'no-op'].includes(receipt.outcome) ? 'unknown' : 'acknowledged', receipt }
    },
    inspect: async (resource, child, context) => {
      if (resource.kind === 'browser') return null // No original queryable Browser close ACK exists.
      if (resource.control.kind === 'agent') {
        const inspection = await input.runtime.callOriginalCore(resource.control.hostId, 'agent.stop.inspect', {
          agentSessionId: resource.control.agentSessionId, expectedRun: resource.control.run, operationId: child.operationId
        }, context.originalContext)
        return { receipt: null, inspection }
      }
      if (!child.terminal) return null
      const result = await input.runtime.callOriginalCore(resource.control.hostId, 'terminal.operation.inspect', {
        hostId: 'local', run: resource.control.run, runtimeId: child.terminal.target.runtimeId, operationId: child.operationId
      }, context.originalContext)
      if (!result.operation) return null
      const original = { ...child.terminal, target: { ...child.terminal.target, hostId: 'local' } }
      const receipt = parseTerminalControlResult(result.operation, original)
      if (context.actor.kind === 'device' && !same(receipt.actor, context.actor)) throw unavailable('The original device was not preserved by the child observation.')
      return { receipt: { ...receipt, target: { ...receipt.target, hostId: resource.control.hostId } } }
    }
  }
}
