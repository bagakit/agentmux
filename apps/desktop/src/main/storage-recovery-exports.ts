import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxError, confirmRecoveryDirectory, durableWriteFile, isObjectId, mintObjectId, type RecoveryGap, type RecoverySource, type RecoverySourceMember,
  type RecoveryRestoreMember, type RecoveryPreparation, type StorageRecoveryExport, type StorageRecoveryExportsPort, type StorageRecoveryLease } from '@agentmux/core'

type Source = RecoverySource & { inspect(): Promise<string> }
type Capture = StorageRecoveryExport
type Prepared = StorageRecoveryLease & { result: RecoveryPreparation }
type Export<T> = { leaseId: string; directory: string | undefined; promise: Promise<T>; ready: boolean; timer: ReturnType<typeof setTimeout> | undefined; fingerprint: string | undefined }
const leaseDuration = 5 * 60_000
const leaseSchema = 'agentmux.desktop-storage-export-lease.v1'
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const validId = (value: string) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/u.test(value)
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const unavailable = () => new AgentMuxError('The original local Desktop source export is unavailable.', 'STORAGE_RECOVERY_UNAVAILABLE')
const unsafe = () => new AgentMuxError('The private Desktop source export directory is unconfirmed.', 'STORAGE_RECOVERY_EXPORT_UNSAFE')
async function privateDirectory(path: string): Promise<boolean> {
  const attributes = await lstat(path).catch(error => { if (absent(error)) return null; throw error })
  if (!attributes) return false
  if (!attributes.isDirectory() || (attributes.mode & 0o077) !== 0) throw unsafe()
  return true
}

/** Ephemeral exact-owner exports; restoration always returns to the original data owner. */
export class DesktopStorageRecoveryExports implements StorageRecoveryExportsPort {
  private readonly exports = new Map<string, Export<Capture>>()
  private readonly preparations = new Map<string, Export<Prepared>>()
  private restartTimer?: ReturnType<typeof setTimeout>
  private disposed = false
  constructor(private readonly directory: string, private readonly sources: () => readonly Source[],
    private readonly options: { exclusiveRecoveryOwner?: true } = {}) {}
  async start(): Promise<void> {
    // The primary Main already holds Electron's single-instance lock for this userData.
    if (!this.options.exclusiveRecoveryOwner || !await this.reclaimAbandoned(false) || this.disposed) return
    // A previous Main could have just issued a lease. A fresh elapsed
    // interval bounds every such lease without trusting wall-clock changes.
    this.restartTimer = setTimeout(() => { void this.reclaimAbandoned(true).catch(() => {}) }, leaseDuration)
    this.restartTimer.unref()
  }
  private get pending(): string { return join(this.directory, this.options.exclusiveRecoveryOwner ? 'pending' : 'local-exports') }

  private async readLease(directory: string, leaseId: string): Promise<StorageRecoveryLease | null> {
    const path = join(directory, 'lease.json')
    const attributes = await lstat(path).catch(error => { if (absent(error)) return null; throw error })
    if (!attributes) return null
    if (!attributes.isFile() || (attributes.mode & 0o077) !== 0) throw unsafe()
    const value = JSON.parse(await readFile(path, 'utf8')) as Partial<StorageRecoveryLease> & { schema?: string }
    if (value?.schema !== leaseSchema || value.leaseId !== leaseId || !value.captureId || !validId(value.captureId)) throw unsafe()
    return { captureId: value.captureId, leaseId }
  }

  private async reclaimAbandoned(expirePublished: boolean): Promise<boolean> {
    if (!await privateDirectory(this.directory) || !await privateDirectory(this.pending)) return false
    let hasReaders = false
    for (const leaseId of await readdir(this.pending)) {
      if (!isObjectId(leaseId) || this.disposed || [...this.exports.values(), ...this.preparations.values()].some(entry => entry.leaseId === leaseId)) continue
      const directory = join(this.pending, leaseId)
      try {
        if (!await privateDirectory(directory)) continue
        const lease = await this.readLease(directory, leaseId)
        if (lease && !expirePublished) { hasReaders = true; continue }
        await rm(directory, { recursive: true, force: true })
      } catch { /* Unconfirmed ownership or lease: retain the exact path. */ }
    }
    return hasReaders
  }

  private createExport<T extends StorageRecoveryLease>(entries: Map<string, Export<T>>, captureId: string,
    produce: (directory: string, lease: StorageRecoveryLease) => Promise<T>, fingerprint?: string): Promise<T> {
    const leaseId = mintObjectId()
    const entry: Export<T> = { leaseId, directory: undefined, ready: false, timer: undefined, promise: undefined!, fingerprint }
    entry.promise = (async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      if (!await privateDirectory(this.directory)) throw unsafe()
      await mkdir(this.pending, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
      if (!await privateDirectory(this.pending)) throw unsafe()
      const directory = join(this.pending, leaseId)
      await mkdir(directory, { mode: 0o700 })
      entry.directory = directory
      const lease = { captureId, leaseId }
      const result = await produce(directory, lease)
      if (this.disposed) throw unavailable()
      await confirmRecoveryDirectory(directory)
      await durableWriteFile(join(directory, 'lease.json'), JSON.stringify({ schema: leaseSchema, ...lease }) + '\n',
        { requireDirectorySync: true })
      entry.ready = true
      return result
    })()
    entries.set(captureId, entry)
    void entry.promise.then(() => {
      entry.timer = setTimeout(() => { void this.release({ captureId, leaseId }).catch(() => {}) }, leaseDuration)
      entry.timer.unref()
    }, () => { void this.removeExport(entries, captureId, entry).catch(() => {}) })
    return entry.promise
  }

  private async removeExport<T>(entries: Map<string, Export<T>>, captureId: string, entry: Export<T>): Promise<void> {
    clearTimeout(entry.timer)
    // Stop returning the retiring path before asynchronous deletion can yield.
    if (entries.get(captureId) === entry) entries.delete(captureId)
    if (entry.directory) await rm(entry.directory, { recursive: true, force: true })
  }

  async inspect(): Promise<{ revision: string }> {
    const values = await Promise.all(this.sources().map(async source => [source.id, await source.inspect()]))
    return { revision: digest(JSON.stringify(values)) }
  }

  capture(captureId: string): Promise<Capture> {
    if (!validId(captureId) || this.disposed) return Promise.reject(unavailable())
    const previous = this.exports.get(captureId)
    if (previous) return previous.promise
    if (this.preparations.has(captureId) || this.exports.size + this.preparations.size >= 4) return Promise.reject(new AgentMuxError('Original Desktop source exports still await release. Keep their capture IDs and retry.', 'STORAGE_RECOVERY_EXPORT_BUSY'))
    return this.createExport(this.exports, captureId, async (directory, lease) => ({ ...lease, ...await this.captureSources(directory) }))
  }

  private async captureSources(directory: string) {
    const before = await this.inspect()
      const members: RecoverySourceMember[] = [], gaps: RecoveryGap[] = []
      await Promise.all(this.sources().map(async source => {
        const output = join(directory, digest(source.id))
        await mkdir(output, { mode: 0o700 })
        try {
          const cut = await source.capture(output)
          members.push(...cut.members.map(member => ({ ...member, id: source.id + '/' + member.id })))
          gaps.push(...cut.gaps)
        } catch (error) {
          const code = (error as NodeJS.ErrnoException)?.code
          gaps.push({ sourceId: source.id, code: typeof code === 'string' && /^[A-Z_0-9-]{1,100}$/u.test(code) ? code : 'RECOVERY_SOURCE_UNAVAILABLE' })
        }
      }))
      if ((await this.inspect()).revision !== before.revision) gaps.push({ sourceId: 'desktop.workbench', code: 'RECOVERY_SOURCE_CHANGED' })
      // The pre-cut revision ensures a concurrent later edit is still detected
      // by inspect; it must never be marked as covered by this older export.
      return { revision: before.revision, members: members.sort((a, b) => a.id.localeCompare(b.id)), gaps }
  }

  /** The same three original data owners, usable before UI/default initialization. */
  recoverySource(): RecoverySource {
    return { id: 'desktop.workbench', independentCoverage: true, ownedPaths: this.sources().flatMap(source => source.ownedPaths ?? []),
      capture: async directory => {
        const cut = await this.captureSources(directory)
        return { ...cut, gaps: cut.gaps.map(gap => gap.sourceId === 'desktop.workbench' ? gap : {
          sourceId: 'desktop.workbench', memberId: gap.sourceId + '/' + (gap.memberId ?? ''), code: gap.code }) }
      },
      prepareRestore: (members, directory) => this.prepareSources(members, directory), restoreMissing: member => this.restore(member) }
  }

  private async prepareSources(members: RecoveryRestoreMember[], directory: string): Promise<RecoveryPreparation> {
    const result: RecoveryRestoreMember[] = [], selectors: Extract<RecoveryPreparation, { state: 'unavailable' }>['selectors'] = []
    const sources = this.sources(), claimed = new Set<string>()
    for (const source of sources) {
      const selected = members.filter(member => member.id.startsWith(source.id + '/'))
      if (!selected.length) continue
      for (const member of selected) claimed.add(member.id)
      if (!source.prepareRestore) { selectors.push(...selected.map(member => ({ memberId: member.id, reason: 'DESKTOP_RECOVERY_OWNER_UNAVAILABLE' }))); continue }
      const output = join(directory, digest(source.id)); await mkdir(output, { recursive: true, mode: 0o700 })
      const prepared = await source.prepareRestore(selected.map(member => ({ ...member, id: member.id.slice(source.id.length + 1) })), output)
      if (prepared.state === 'unavailable') selectors.push(...prepared.selectors.map(selector => ({ ...selector, ...(selector.memberId === undefined ? {} : { memberId: source.id + '/' + selector.memberId }) })))
      else result.push(...prepared.members.map(member => ({ ...member, id: source.id + '/' + member.id })))
    }
    selectors.push(...members.filter(member => !claimed.has(member.id)).map(member => ({ memberId: member.id, reason: 'DESKTOP_RECOVERY_MEMBER_MISMATCH' })))
    return selectors.length ? { state: 'unavailable', selectors } : { state: 'prepared', members: result }
  }

  prepare(captureId: string, original: RecoveryRestoreMember[]): Promise<Prepared> {
    if (!validId(captureId) || this.disposed) return Promise.reject(new AgentMuxError('The original local Desktop preparation is unavailable.', 'STORAGE_RECOVERY_UNAVAILABLE'))
    const members = structuredClone(original), fingerprint = digest(JSON.stringify(members)), previous = this.preparations.get(captureId)
    if (previous) return previous.fingerprint === fingerprint ? previous.promise : Promise.reject(new AgentMuxError('Keep the original source preparation members and capture ID.', 'STORAGE_RECOVERY_CONFLICT'))
    if (this.exports.has(captureId) || this.exports.size + this.preparations.size >= 4) return Promise.reject(new AgentMuxError('Original Desktop exports still await release.', 'STORAGE_RECOVERY_EXPORT_BUSY'))
    return this.createExport(this.preparations, captureId, async (directory, lease) => ({
      ...lease, result: await this.prepareSources(members, directory)
    }), fingerprint)
  }

  async restore(original: RecoveryRestoreMember): Promise<'restored' | 'same' | 'conflict'> {
    const member = structuredClone(original), source = this.sources().find(source => member.id.startsWith(source.id + '/'))
    if (this.disposed || !source?.restoreMissing) throw new AgentMuxError('The exact original Desktop data owner is unavailable.', 'STORAGE_RECOVERY_UNAVAILABLE')
    return await source.restoreMissing({ ...member, id: member.id.slice(source.id.length + 1) })
  }

  async release({ captureId, leaseId }: StorageRecoveryLease): Promise<{ released: boolean }> {
    if (!validId(captureId) || !isObjectId(leaseId)) return { released: false }
    const capture = this.exports.get(captureId), preparation = this.preparations.get(captureId)
    if (capture?.leaseId === leaseId && capture.ready) {
      await this.removeExport(this.exports, captureId, capture)
      return { released: true }
    }
    if (preparation?.leaseId === leaseId && preparation.ready) {
      await this.removeExport(this.preparations, captureId, preparation)
      return { released: true }
    }
    if (!await privateDirectory(this.directory) || !await privateDirectory(this.pending)) return { released: false }
    const directory = join(this.pending, leaseId)
    if (!await privateDirectory(directory) || (await this.readLease(directory, leaseId))?.captureId !== captureId) return { released: false }
    await rm(directory, { recursive: true, force: true })
    return { released: true }
  }

  dispose(): void {
    this.disposed = true
    clearTimeout(this.restartTimer)
    // Issued paths remain available to readers through their lease during Quit.
  }
}
