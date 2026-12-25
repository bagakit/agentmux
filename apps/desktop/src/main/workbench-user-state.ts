import { objectAvatarRequest, objectAvatarRequestKey, type ObjectAvatarAssetRequest, type ObjectAvatarRequestRecord } from '../shared/object-avatar-request.js'
import { avatarSeriesCanonical } from '@agentmux/core/mote-avatar-series'
import type { SpaceObjectImageTarget } from '@agentmux/core/object-avatar'
import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { parseAgentForkSource } from '@agentmux/core/agent-fork'
import { durableWriteFile, DurableWriteError } from '@agentmux/core/durable-write'
import { restoreMissingRecoveryFile, type RecoverySource, type RecoveryRestoreMember } from '@agentmux/core/storage-recovery'
import { captureWorkbenchRecoveryFiles, inspectWorkbenchRecoveryFiles } from './workbench-recovery-source.js'
import { confirmExistingWorkbenchRecoveryMember, holdRecoveredWorkbenchDocument, prepareWorkbenchRecoveryMembers, readWorkbenchRecoveryBytes, readWorkbenchRecoveryMember, recoveryUnavailable, workbenchRecoveryIssue } from './workbench-recovery-restore.js'
import { decodeWorkbenchUserState, holdRecoveredWorkbenchDatabase, isWorkbenchUserDatabase, WorkbenchUserDatabase } from './workbench-user-database.js'

import type { WorkbenchInputArchivePage, WorkbenchInputArchiveQuery, WorkbenchUserStateConfirmation, WorkbenchUserStateFailure,
  WorkbenchUserStateReceipt, WorkbenchUserStateObservation } from '../shared/workbench-user-state.js'
import type { WorkbenchUserStateWrite, WorkbenchUserStateWriteReceipt } from '../shared/workbench-user-state.js'
import type { WorkbenchRecoveryDocument } from '../shared/workbench-recovery.js'
export type { WorkbenchUserStateFailure, WorkbenchUserStateReceipt, WorkbenchUserStateObservation } from '../shared/workbench-user-state.js'
import { terminalRegionReadingRecord, type TerminalRegionReadingRecord } from '../shared/workbench-user-state.js'
import { captureFileViewReadingOwner, encodeFileViewReading, fileViewReadingOwnerKey, isFileViewReadingPosition, parseWorkbenchInputArchiveQuery,
  type FileViewReadingOwner, type FileViewReadingRecord, type FileViewReadingReceipt } from '../shared/workbench-user-state.js'
import { readSourceSetupDraft, type SavedSourceSetupDraft } from '../shared/source-setup-draft.js'
import { profileIdSchema } from '../shared/browser-profile-id.js'
import { readSurveyDeriveHistory, surveyDeriveChange, updateSurveyDeriveHistory,
  type SurveyDeriveHistoryChange, type SurveyDeriveRecord } from '../shared/survey-derive-history.js'
import type { DraftScope } from './workbench-user-database.js'
import { readKnowledgeDraft, type SavedKnowledgeDraft } from '../shared/topic-knowledge-draft.js'
import { sideQuestionDraftKey, type SavedSideQuestionDraft, type SideQuestionDraftOwner } from '../shared/side-question-draft.js'
import { attentionQuestionDraftAddress, validateAttentionQuestionAnswers,
  type AttentionQuestionDraft, type AttentionQuestionDraftOwner } from '../shared/attention-question-draft.js'
import type { AgentMuxQuestionAnswer } from '@agentmux/core'

type UserStateIo = {
  read?: (path: string, encoding: 'utf8') => Promise<string>
  write?: typeof durableWriteFile
  syncDirectory?: (path: string) => Promise<void>
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const size = (value: string) => Buffer.byteLength(value)
function readSideQuestion(value: unknown, owner: SideQuestionDraftOwner): SavedSideQuestionDraft {
  const record = value as SavedSideQuestionDraft | null
  const draft = record?.draft
  if (!record || typeof record.revision !== 'string' || !record.revision || !draft || typeof draft.operationId !== 'string' || !draft.operationId ||
    typeof draft.quote !== 'string' || !draft.quote.trim() || typeof draft.messageId !== 'string' || !draft.messageId ||
    typeof draft.question !== 'string' || typeof draft.started !== 'boolean' || draft.started && !draft.question.trim()) {
    throw new Error('The original side-question draft cannot be read. Its saved text is retained.')
  }
  const source = parseAgentForkSource(draft.source)
  if (source.agentSessionId !== owner.agentSessionId) throw new Error('The saved side question belongs to a different conversation.')
  return { revision: record.revision, draft: { operationId: draft.operationId, source, messageId: draft.messageId,
    quote: draft.quote, question: draft.question, started: draft.started } }
}
async function documentFilePresent(path: string): Promise<boolean> {
  const file = await lstat(path).catch(error => { if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null; throw error })
  if (file && !file.isFile()) throw recoveryUnavailable('DESKTOP_RECOVERY_TARGET_UNCONFIRMED')
  return file !== null
}
async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, 'r')
  try { await directory.sync() } finally { await directory.close() }
}

/**
 * One Main-owned document for the Desktop's existing persisted user projection.
 * Reads join admitted writes. No browser API, Session lifecycle or second layout owner lives here.
 */
export class WorkbenchUserStateStore {
  private readonly database: WorkbenchUserDatabase
  private tail: Promise<void> = Promise.resolve()
  private rootOpened = false
  private rootAdmission: WorkbenchRecoveryDocument['state'] = 'unconfirmed'
  private readonly openedAuxiliary = new Set<string>()
  private readonly recoveryGaps = new Map<string, string>()
  private rendererWriter: object | null = null
  private rendererRevision = 0
  private rendererValue: string | null = null
  private rendererFlight: Promise<WorkbenchUserStateWriteReceipt> | null = null
  private rendererDrain: Promise<void> | null = null
  private rendererPending: { writer: object; request: WorkbenchUserStateWrite; document: ReturnType<typeof decodeWorkbenchUserState>; current(): boolean;
    resolve(receipt: WorkbenchUserStateWriteReceipt): void; reject(error: unknown): void } | null = null
  private readonly avatarRequestTails = new Map<string, Promise<void>>()
  private readonly readingTails = new Map<string, Promise<void>>()
  private readonly readingReady = new Set<string>()
  private readonly readingFailures = new Map<string, unknown>()
  private diagnosticRead = false
  private diagnosticReading: Promise<void> | null = null
  private diagnosticWrite: Promise<void> | null = null
  private pendingDiagnostic: WorkbenchUserStateFailure | null = null
  // Undefined until the root is observed, null for observed absence. A
  // publication advances the write baseline even if its durability ACK fails.
  private confirmedDatabaseFile: string | null | undefined
  private observation: WorkbenchUserStateObservation

  constructor(readonly path: string, private readonly io: UserStateIo = {}) {
    if (!isAbsolute(path)) throw new Error('Desktop user state requires an absolute host-owned path.')
    this.database = new WorkbenchUserDatabase(path, io.syncDirectory, stamp => { this.confirmedDatabaseFile = stamp })
    this.observation = { path, availability: 'unconfirmed', contentDigest: null, sizeBytes: null,
      diskDurability: 'unconfirmed', confirmedAt: null, lastConfirmedWrite: null, lastFailure: null }
  }

  observe(): WorkbenchUserStateObservation { return structuredClone(this.observation) }
  get databasePath(): string { return this.database.path }
  readSurveyZoneIds() {
    return this.queue(async () => {
      const stamp = this.confirmedDatabaseFile
      if (!stamp || this.observation.availability !== 'present' || stamp !== this.database.fileStamp())
        throw recoveryUnavailable('WORKBENCH_USER_DATABASE_UNAVAILABLE')
      const ids = await this.database.readSurveyZoneIds()
      if (stamp !== this.database.fileStamp()) throw recoveryUnavailable('WORKBENCH_USER_DATABASE_CHANGED')
      return ids
    })
  }
  readSavedMeshRuntimeId() { return this.database.readSavedMeshRuntimeId() }
  savedDeviceRoutes(runtimeId: string) { return this.database.savedDeviceRoutes(runtimeId) }
  meshDiagnosticSettings() { return this.database.meshDiagnosticSettings() }

  async recoveryPath(): Promise<string> {
    if (await this.database.acknowledged()) return this.databasePath
    return await this.database.presence() === 'database' ? this.databasePath : this.path
  }

  retainRecoveryGaps(memberIds: readonly string[], reason: string): void {
    for (const id of memberIds) if (id === 'document' || /^(?:object-avatar-requests|file-view-reading)\/[a-f0-9]{64}\.json$/u.test(id)) this.recoveryGaps.set(id, reason)
  }

  /** Observe only the original target and facts already admitted by its writer. */
  async inspectRecoveryDocument(): Promise<WorkbenchRecoveryDocument> {
    try {
      const target = await this.recoveryPath()
      const fileName = basename(target)
      const availability = await documentFilePresent(target) ? 'present' : 'missing'
      const canRestore = availability === 'missing' && !this.rootOpened
      const strandedJournal = canRestore && this.recoveryGaps.has('document') && await this.database.hasJournalFiles()
      const failure = this.observation.availability === 'unconfirmed' ? this.observation.lastFailure : null
      const code = failure?.code ?? (availability === 'missing' ? this.recoveryGaps.get('document') : undefined)
      const observation: Omit<WorkbenchRecoveryDocument, 'checkedAt'> = { availability, state: this.rootAdmission, canRestore,
        ...(canRestore && this.recoveryGaps.has('document') && !strandedJournal ? { canRebuild: true } : {}),
        ...(fileName === 'workbench-user-state.sqlite' || fileName === 'workbench-user-state.json' ? { fileName } : {}),
        issue: strandedJournal ? 'DESKTOP_REBUILD_JOURNAL_RETAINED' : code ? workbenchRecoveryIssue(code, 'DESKTOP_WORKBENCH_STATE_UNCONFIRMED')
          : availability === 'missing' && this.rootOpened ? 'DESKTOP_DOCUMENT_ALREADY_OPEN' : null }
      if (availability === 'present' && target === this.databasePath && observation.state === 'admitted') {
        try {
          const original = this.database.fileStamp()
          await this.database.readMetadata({ readOnly: true })
          if (original !== this.database.fileStamp()) throw recoveryUnavailable('WORKBENCH_USER_DATABASE_CHANGED')
        } catch (error) {
          return { ...observation, state: 'unconfirmed', canRestore: false,
            issue: workbenchRecoveryIssue((error as NodeJS.ErrnoException)?.code, 'DESKTOP_WORKBENCH_STATE_UNCONFIRMED'), checkedAt: Date.now() }
        }
      }
      return { ...observation, checkedAt: Date.now() }
    } catch (error) {
      return { availability: 'unconfirmed', state: 'unconfirmed', canRestore: false,
        issue: workbenchRecoveryIssue((error as NodeJS.ErrnoException)?.code, 'DESKTOP_RECOVERY_TARGET_UNCONFIRMED'), checkedAt: Date.now() }
    }
  }

  confirmRecoveredDocument(): Promise<void> {
    return this.queue(async () => {
      if (await this.readCurrent() === null || this.observation.availability !== 'present') {
        throw recoveryUnavailable('DESKTOP_RECOVERY_READBACK_UNCONFIRMED')
      }
    })
  }

  rebuildMissingDocument(checkSources: () => Promise<void>, assertCurrent: () => void): Promise<number> {
    return this.queue(async () => {
      const requireMissing = async () => {
        const document = await this.inspectRecoveryDocument()
        if (!document.canRebuild) throw recoveryUnavailable(document.availability === 'present'
          ? 'DESKTOP_RECOVERY_TARGET_PRESENT' : 'DESKTOP_REBUILD_TARGET_UNCONFIRMED')
      }
      await requireMissing()
      const value = JSON.stringify({ state: {}, version: 1 })
      const created = await this.database.create(value, decodeWorkbenchUserState(value), { rebuild: async () => {
        await checkSources()
        await requireMissing()
        assertCurrent()
      } })
      try {
        const { metadata } = await this.database.read()
        if (metadata.contentDigest !== created.contentDigest || created.fileStamp !== this.database.fileStamp()) {
          throw recoveryUnavailable('DESKTOP_RECOVERY_READBACK_UNCONFIRMED')
        }
        this.rootOpened = true
        return (await this.confirmReceipt(created)).confirmedAt
      } catch (error) {
        throw new DurableWriteError(this.databasePath, 'after-replace', error)
      }
    })
  }

  private async confirmRootRestoreTarget(target: string): Promise<void> {
    if (this.rootOpened) throw recoveryUnavailable('DESKTOP_DOCUMENT_ALREADY_OPEN')
    const selected = await this.recoveryPath()
    // A native image may recover a pre-migration missing root. A current
    // legacy document and a confirmed native identity both keep precedence.
    if (selected !== target && (target === this.path || await documentFilePresent(selected))) {
      throw recoveryUnavailable('DESKTOP_RECOVERY_MEMBER_MISMATCH')
    }
    if (this.rootOpened) throw recoveryUnavailable('DESKTOP_DOCUMENT_ALREADY_OPEN')
  }

  recoverySource(): RecoverySource & { inspect(): Promise<string> } {
    const id = 'desktop.user-state'
    const files = [{ id: 'document', target: this.path }], namespaces = [
      { id: 'object-avatar-requests', directory: this.path + '.object-avatar-requests', accepts: (name: string) => /^[a-f0-9]{64}\.json$/u.test(name) },
      { id: 'file-view-reading', directory: this.path + '.file-view-reading', accepts: (name: string) => /^[a-f0-9]{64}\.json$/u.test(name) }
    ]
    return { id, ownedPaths: [this.path, this.databasePath, ...namespaces.map(value => value.directory)],
      inspect: async () => {
        const target = await this.recoveryPath()
        const files = await inspectWorkbenchRecoveryFiles([{ id: 'document', target }], namespaces)
        if (target !== this.databasePath) return files
        // Original SQLite commits do not necessarily advance the main file stamp.
        const revision = await this.database.readMetadata({ readOnly: true }).then(
          ({ incarnation, contentDigest }) => [incarnation, contentDigest],
          error => [null, (error as NodeJS.ErrnoException).code ?? 'RECOVERY_SOURCE_UNAVAILABLE'])
        return digest(JSON.stringify([files, revision]))
      }, capture: async directory => {
      const target = await this.queue(() => this.recoveryPath())
      const root = target === this.databasePath ? await this.captureDatabase(directory) : await captureWorkbenchRecoveryFiles(id, directory, files)
      // Independent atomic members have their own cuts; a stalled auxiliary
      // request must never hold the original root document's writer queue.
      const auxiliary = await captureWorkbenchRecoveryFiles(id, directory, [], namespaces)
      return { revision: digest(root.revision + auxiliary.revision), members: [...root.members, ...auxiliary.members], gaps: [...root.gaps, ...auxiliary.gaps] }
    }, prepareRestore: (members, directory) => prepareWorkbenchRecoveryMembers(members, directory, member => this.prepareRecoveryMember(member)),
    restoreMissing: member => this.restoreRecoveryMember(member) }
  }

  private async captureDatabase(directory: string): Promise<Awaited<ReturnType<typeof captureWorkbenchRecoveryFiles>>> {
    const id = 'document', sourceId = 'desktop.user-state', target = this.databasePath, file = join(directory, digest(id))
    try {
      const revision = await this.database.capture(file)
      return { revision, members: [{ id, target, file, kind: 'file', capturedAt: Date.now(), revision }], gaps: [] }
    } catch (error) {
      return { revision: 'unavailable', members: [], gaps: [{ sourceId, memberId: id,
        code: (error as NodeJS.ErrnoException)?.code ?? 'RECOVERY_SOURCE_UNAVAILABLE' }] }
    }
  }

  private recoveryTarget(member: RecoveryRestoreMember): string {
    if (member.id === 'document') {
      if (member.target !== this.path && member.target !== this.databasePath) throw recoveryUnavailable('DESKTOP_RECOVERY_MEMBER_MISMATCH')
      return member.target
    }
    if (!/^(?:object-avatar-requests|file-view-reading)\/[a-f0-9]{64}\.json$/u.test(member.id)) throw recoveryUnavailable('DESKTOP_RECOVERY_MEMBER_MISMATCH')
    const [kind, name] = member.id.split('/')
    return join(this.path + '.' + kind, name!)
  }
  private async prepareRecoveryMember(member: RecoveryRestoreMember, protectCurrent = true): Promise<string | Buffer> {
    if (protectCurrent && member.id !== 'document' && this.openedAuxiliary.has(member.id)) throw recoveryUnavailable('DESKTOP_DOCUMENT_ALREADY_OPEN')
    const target = this.recoveryTarget(member)
    if (protectCurrent && member.id === 'document') await this.confirmRootRestoreTarget(target)
    if (member.id === 'document' && target === this.databasePath) {
      const bytes = await readWorkbenchRecoveryBytes(member, target)
      if (!isWorkbenchUserDatabase(bytes)) throw recoveryUnavailable('DESKTOP_RECOVERY_MEMBER_MISMATCH')
      const prepared = await holdRecoveredWorkbenchDatabase(bytes, await this.database.acknowledged())
      if (protectCurrent) await this.confirmRootRestoreTarget(target)
      return prepared
    }
    const raw = await readWorkbenchRecoveryMember(member, target)
    let value = raw
    if (member.id === 'document') value = holdRecoveredWorkbenchDocument(raw)
    else if (member.id.startsWith('file-view-reading/')) {
      const record = JSON.parse(raw), key = fileViewReadingOwnerKey(record?.owner)
      if (record?.schema !== 'agentmux.file-view-reading.v1' || !isFileViewReadingPosition(record.position) || member.id !== 'file-view-reading/' + digest(key) + '.json') throw recoveryUnavailable('DESKTOP_RECOVERY_MEMBER_MISMATCH')
    } else {
      const records: unknown = JSON.parse(raw)
      if (!Array.isArray(records)) throw recoveryUnavailable('DESKTOP_RECOVERY_MEMBER_MISMATCH')
      const operations = new Set<string>()
      for (const item of records) {
        const request = objectAvatarRequest(item?.request)
        if (member.id !== 'object-avatar-requests/' + digest(objectAvatarRequestKey(request.target)) + '.json' ||
          !Number.isSafeInteger(item?.createdAt) || item.createdAt < 0 || Object.keys(item).some(key => !['request', 'createdAt'].includes(key)) || operations.has(request.operationId)) throw recoveryUnavailable('DESKTOP_RECOVERY_MEMBER_MISMATCH')
        operations.add(request.operationId)
      }
    }
    if (protectCurrent && member.id === 'document') await this.confirmRootRestoreTarget(target)
    if (protectCurrent && member.id !== 'document' && this.openedAuxiliary.has(member.id)) throw recoveryUnavailable('DESKTOP_DOCUMENT_ALREADY_OPEN')
    return value
  }
  private async restoreRecoveryMember(member: RecoveryRestoreMember): Promise<'restored' | 'same' | 'conflict'> {
    // Re-check inside this original member's queue; preparation does not reserve
    // user input or grant permission to overwrite a later admitted image.
    const restore = async () => {
      const prepared = await this.prepareRecoveryMember(member, false)
      const target = this.recoveryTarget(member)
      if (!Buffer.from(prepared).equals(await readWorkbenchRecoveryBytes(member, target))) throw recoveryUnavailable('DESKTOP_RECOVERY_PREPARATION_REQUIRED')
      if (member.id === 'document' && target === this.path && await this.recoveryPath() === this.databasePath) {
        // An old-format restore ACK may be lost just before migration. Reconcile
        // only its same persisted request, without publishing to the legacy path.
        if ((await this.database.readMetadata().catch(() => null))?.contentDigest !== member.sha256) return 'conflict'
        return await confirmExistingWorkbenchRecoveryMember(member, target) ?? 'conflict'
      }
      const existing = await confirmExistingWorkbenchRecoveryMember(member, target)
      if (existing) return existing
      if (member.id === 'document') await this.confirmRootRestoreTarget(target)
      else if (this.openedAuxiliary.has(member.id)) throw recoveryUnavailable('DESKTOP_DOCUMENT_ALREADY_OPEN')
      return await restoreMissingRecoveryFile(member.file, target, member.sha256)
    }
    if (member.id === 'document') return await this.queue(restore)
    const hash = member.id.slice(member.id.indexOf('/') + 1, -'.json'.length)
    return member.id.startsWith('object-avatar-requests/') ? await this.avatarMemberQueue(hash, restore) : await this.readingMemberQueue(hash, restore)
  }

  private avatarRequestQueue<T>(key: string, action: () => Promise<T>): Promise<T> {
    return this.avatarMemberQueue(digest(key), action)
  }
  private avatarMemberQueue<T>(key: string, action: () => Promise<T>): Promise<T> {
    const result = (this.avatarRequestTails.get(key) ?? Promise.resolve()).then(action)
    const settled = result.then(() => {}, () => {})
    this.avatarRequestTails.set(key, settled)
    void settled.then(() => { if (this.avatarRequestTails.get(key) === settled) this.avatarRequestTails.delete(key) })
    return result
  }
  private avatarRequestsPath(key: string): string { return join(this.path + '.object-avatar-requests', digest(key) + '.json') }
  private async readAvatarRequests(key: string): Promise<ObjectAvatarRequestRecord[]> {
    let raw: string
    try { raw = await (this.io.read ?? readFile)(this.avatarRequestsPath(key), 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') { if (this.recoveryGaps.has('object-avatar-requests/' + digest(key) + '.json')) throw recoveryUnavailable('DESKTOP_RECOVERY_SOURCE_UNCONFIRMED'); return [] }; throw error }
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) throw new Error('The original avatar save requests are unreadable. Their bytes and current draft are retained.')
    const records = value.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => !['request', 'createdAt'].includes(key))) throw new Error('An original avatar request record is invalid.')
      const request = objectAvatarRequest(item.request)
      if (objectAvatarRequestKey(request.target) !== key || !Number.isSafeInteger(item.createdAt) || item.createdAt < 0) throw new Error('An original avatar request belongs to another object.')
      return { request, createdAt: item.createdAt as number }
    })
    if (new Set(records.map(value => value.request.operationId)).size !== records.length) throw new Error('An original avatar request operation is ambiguous.')
    return records
  }
  /** Exact avatar request member; ordinary root/draft writes never encode PNG bodies. */
  async readObjectAvatarRequests(target: SpaceObjectImageTarget): Promise<ObjectAvatarRequestRecord[]> {
    const key = objectAvatarRequestKey(target)
    this.openedAuxiliary.add('object-avatar-requests/' + digest(key) + '.json')
    return this.avatarRequestQueue(key, () => this.readAvatarRequests(key))
  }
  private async writeAvatarRequests(key: string, records: ObjectAvatarRequestRecord[]) {
    const path = this.avatarRequestsPath(key)
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await (this.io.syncDirectory ?? syncDirectory)(dirname(dirname(path)))
    await (this.io.write ?? durableWriteFile)(path, JSON.stringify(records) + '\n', { requireDirectorySync: true })
  }
  async keepObjectAvatarRequest(raw: ObjectAvatarAssetRequest): Promise<void> {
    const request = objectAvatarRequest(raw), key = objectAvatarRequestKey(request.target)
    this.openedAuxiliary.add('object-avatar-requests/' + digest(key) + '.json')
    await this.avatarRequestQueue(key, async () => {
      const records = await this.readAvatarRequests(key), original = records.find(value => value.request.operationId === request.operationId)
      if (original) {
        if (avatarSeriesCanonical(original.request) !== avatarSeriesCanonical(request)) throw new Error('This saved avatar operation belongs to another original request. Its bytes are retained.')
        return
      }
      await this.writeAvatarRequests(key, [...records, { request, createdAt: Date.now() }])
    })
  }
  async retireObjectAvatarRequest(raw: ObjectAvatarAssetRequest): Promise<void> {
    const request = objectAvatarRequest(raw), key = objectAvatarRequestKey(request.target)
    this.openedAuxiliary.add('object-avatar-requests/' + digest(key) + '.json')
    await this.avatarRequestQueue(key, async () => {
      const records = await this.readAvatarRequests(key), original = records.find(value => value.request.operationId === request.operationId)
      if (!original) return
      if (avatarSeriesCanonical(original.request) !== avatarSeriesCanonical(request)) throw new Error('The original avatar request differs. Its bytes are retained.')
      await this.writeAvatarRequests(key, records.filter(value => value !== original))
    })
  }

  async readTerminalRegionReading(regionId: string): Promise<TerminalRegionReadingRecord | null> {
    if (typeof regionId !== 'string' || !regionId || regionId.length > 512) throw new Error('An exact terminal Region is required.')
    const value = await this.database.readRegionReading(regionId)
    return value === null ? null : terminalRegionReadingRecord(value)
  }

  writeTerminalRegionReading(regionId: string, value: TerminalRegionReadingRecord | null): Promise<void> {
    return this.queue(async () => {
      if (typeof regionId !== 'string' || !regionId || regionId.length > 512) throw new Error('An exact terminal Region is required.')
      const stamp = await this.database.writeRegionReading(
        regionId, value === null ? null : JSON.stringify(terminalRegionReadingRecord(value)), this.confirmedDatabaseFile ?? undefined)
      if (this.confirmedDatabaseFile !== null) this.confirmedDatabaseFile = stamp
    })
  }

  // Settings is served by the primary app document and always uses the local
  // Host. No renderer-chosen window, path or foreign Host can retarget this row.
  readSourceSetupDraft(): Promise<SavedSourceSetupDraft | null> {
    return this.readDraft('sourceSetupDraft', 'local-main', readSourceSetupDraft)
  }

  writeSourceSetupDraft(expected: string | null, value: SavedSourceSetupDraft | null): Promise<string | null> {
    return this.writeDraft('sourceSetupDraft', 'local-main', expected, value === null ? null : readSourceSetupDraft(value))
  }

  readSideQuestionDraft(owner: SideQuestionDraftOwner): Promise<SavedSideQuestionDraft | null> {
    return this.readDraft('sideQuestionDraft', sideQuestionDraftKey(owner), value => readSideQuestion(value, owner))
  }

  readKnowledgeDraft(key: string): Promise<SavedKnowledgeDraft | null> {
    return this.readDraft('topicKnowledgeDraft', digest(key), value => readKnowledgeDraft(value, key))
  }

  private readDraft<T>(scope: DraftScope, key: string, decode: (value: unknown) => T): Promise<T | null> {
    return this.queue(async () => {
      if (!await this.openRoot()) return null
      const original = await this.database.readPrivateRow(scope, key)
      return original == null ? null : decode(original)
    })
  }

  writeSideQuestionDraft(owner: SideQuestionDraftOwner, expected: string | null, value: SavedSideQuestionDraft | null): Promise<string | null> {
    return this.writeDraft('sideQuestionDraft', sideQuestionDraftKey(owner), expected, value === null ? null : readSideQuestion(value, owner))
  }

  writeKnowledgeDraft(key: string, expected: string | null, value: SavedKnowledgeDraft | null): Promise<string | null> {
    return this.writeDraft('topicKnowledgeDraft', digest(key), expected, value === null ? null : readKnowledgeDraft(value, key))
  }

  private writeDraft(scope: DraftScope, key: string, expected: string | null,
    record: SavedSideQuestionDraft | SavedKnowledgeDraft | SavedSourceSetupDraft | null): Promise<string | null> {
    if (expected !== null && (typeof expected !== 'string' || !expected || scope !== 'sideQuestionDraft' && expected === record?.revision)) {
      throw new Error('A valid original draft revision and a distinct new revision are required.')
    }
    return this.queue(async () => {
      if (!await this.openRoot()) {
        if (expected !== null) throw recoveryUnavailable('WORKBENCH_USER_DATABASE_UNAVAILABLE')
        if (record === null) return null
        const empty = JSON.stringify({ version: 1, state: {} })
        await this.confirmReceipt(await this.database.create(empty, decodeWorkbenchUserState(empty)))
      }
      const stamp = await this.database.writeDraft(scope, key, expected, record === null ? null : JSON.stringify(record))
      // Preserve the root writer's separate view of a competing root write.
      if (this.confirmedDatabaseFile === stamp.before) this.confirmedDatabaseFile = stamp.after
      return record?.revision ?? null
    })
  }

  async surveyDeriveHistory(profileId: string, change?: SurveyDeriveHistoryChange): Promise<SurveyDeriveRecord[]> {
    if (!profileIdSchema.safeParse(profileId).success) throw new Error('Choose the original Browser Profile to review Derive tasks.')
    const key = digest(profileId), edit = change === undefined ? undefined : surveyDeriveChange(change)
    return this.queue(async () => {
      if (!await this.openRoot()) {
        if (edit?.kind !== 'add') return []
        const empty = JSON.stringify({ version: 1, state: {} })
        await this.confirmReceipt(await this.database.create(empty, decodeWorkbenchUserState(empty)))
      }
      if (!edit) return readSurveyDeriveHistory(profileId, await this.database.readPrivateRow('surveyDeriveHistory', key))
      const { value, before, after } = await this.database.editPrivateRow('surveyDeriveHistory', key, original => {
        const records = updateSurveyDeriveHistory(readSurveyDeriveHistory(profileId, original), edit)
        return records.length ? { profileId, records } : undefined
      })
      if (this.confirmedDatabaseFile === before) this.confirmedDatabaseFile = after
      return value?.records ?? []
    })
  }

  readAttentionQuestionDraft(owner: AttentionQuestionDraftOwner): Promise<AttentionQuestionDraft> {
    const { original, version } = attentionQuestionDraftAddress(owner)
    const prefix = digest(original)
    return this.queue(async () => {
      if (!await this.openRoot()) return { answers: [], changedVersion: false }
      const { draft, changedVersion } = await this.database.readAttentionQuestionDraft(prefix, prefix + ':' + digest(version))
      return { answers: draft === undefined ? [] : validateAttentionQuestionAnswers(owner, draft), changedVersion }
    })
  }

  editAttentionQuestionDraft(owner: AttentionQuestionDraftOwner, delta: AgentMuxQuestionAnswer[]): Promise<AgentMuxQuestionAnswer[]> {
    const { original, version } = attentionQuestionDraftAddress(owner)
    const name = digest(original) + ':' + digest(version)
    const edits = validateAttentionQuestionAnswers(owner, delta)
    return this.queue(async () => {
      if (!await this.openRoot()) {
        const empty = JSON.stringify({ version: 1, state: {} })
        await this.confirmReceipt(await this.database.create(empty, decodeWorkbenchUserState(empty)))
      }
      const { value: draft, before, after } = await this.database.editPrivateRow('attentionQuestionDraft', name, original => {
        const answers = new Map((original === undefined ? [] : validateAttentionQuestionAnswers(owner, original)).map(answer => [answer.questionId, answer]))
        for (const edit of edits) answers.set(edit.questionId, edit)
        return [...answers.values()]
      })
      if (this.confirmedDatabaseFile === before) this.confirmedDatabaseFile = after
      return draft
    })
  }

  private readingPath(owner: FileViewReadingOwner): string {
    return join(this.path + '.file-view-reading', digest(fileViewReadingOwnerKey(owner)) + '.json')
  }

  private async readReadingCurrent(captured: FileViewReadingOwner): Promise<FileViewReadingRecord | null> {
    const key = fileViewReadingOwnerKey(captured)
    try {
      let raw: string
      try { raw = await (this.io.read ?? readFile)(this.readingPath(captured), 'utf8') }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') { if (this.recoveryGaps.has('file-view-reading/' + digest(key) + '.json')) throw recoveryUnavailable('DESKTOP_RECOVERY_SOURCE_UNCONFIRMED'); this.readingReady.add(key); return null }; throw error }
      const value = JSON.parse(raw)
      if (value?.schema !== 'agentmux.file-view-reading.v1' || fileViewReadingOwnerKey(value.owner) !== key || !isFileViewReadingPosition(value.position)) throw new Error('The saved reading preference could not be confirmed. Its original bytes are retained.')
      this.readingReady.add(key)
      return { owner: captured, position: { ...value.position } }
    } catch (error) { this.readingReady.delete(key); throw error }
  }

  /** One physical member: neither the root document nor unrelated drafts are read or encoded. */
  async readFileViewReading(owner: FileViewReadingOwner): Promise<FileViewReadingRecord | null> {
    const captured = captureFileViewReadingOwner(owner)
    this.openedAuxiliary.add('file-view-reading/' + digest(fileViewReadingOwnerKey(captured)) + '.json')
    return this.readingQueue(fileViewReadingOwnerKey(captured), () => this.readReadingCurrent(captured))
  }

  /** Same native owner/ordered queue and durable receipt, with an exact-member write boundary. */
  async writeFileViewReading(record: FileViewReadingRecord): Promise<FileViewReadingReceipt> {
    const encoded = encodeFileViewReading(record), owner = captureFileViewReadingOwner(record.owner)
    this.openedAuxiliary.add('file-view-reading/' + digest(fileViewReadingOwnerKey(owner)) + '.json')
    return this.readingQueue(fileViewReadingOwnerKey(owner), async () => {
      const path = this.readingPath(owner)
      try {
        if (!this.readingReady.has(fileViewReadingOwnerKey(owner))) throw Object.assign(new Error('The original reading preference has not been read. Its bytes and current position are retained; retry reading it first.'), { code: 'FILE_VIEW_READING_READ_UNCONFIRMED' })
        await this.readReadingCurrent(owner)
        // The App user-state root already exists. Confirm the namespace's directory entry too;
        // syncing only the new member's immediate parent does not make that entry durable.
        await mkdir(dirname(path), { mode: 0o700 }).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error })
        await (this.io.syncDirectory ?? syncDirectory)(dirname(dirname(path)))
        await (this.io.write ?? durableWriteFile)(path, encoded, { requireDirectorySync: true })
        this.readingFailures.delete(fileViewReadingOwnerKey(owner))
        return { owner, path, contentDigest: digest(encoded), sizeBytes: size(encoded), diskDurability: 'confirmed', confirmedAt: Date.now() }
      } catch (error) { this.readingFailures.set(fileViewReadingOwnerKey(owner), error); throw error }
    })
  }


  /** Only an explicit reading checkpoint consumes this frontier; root-message fences stay independent. */
  async flushFileViewReadings(): Promise<void> {
    await Promise.all(this.readingTails.values())
    if (this.readingFailures.size) throw Object.assign(new Error('A reading position has no confirmed writer acknowledgement. Its current position and original bytes are retained; retry saving that position.'), { code: 'FILE_VIEW_READING_SAVE_UNCONFIRMED' })
  }

  private readingQueue<T>(key: string, action: () => Promise<T>): Promise<T> {
    return this.readingMemberQueue(digest(key), action)
  }
  private readingMemberQueue<T>(key: string, action: () => Promise<T>): Promise<T> {
    const result = (this.readingTails.get(key) ?? Promise.resolve()).then(action)
    const tail = result.then(() => {}, () => {}).finally(() => { if (this.readingTails.get(key) === tail) this.readingTails.delete(key) })
    this.readingTails.set(key, tail)
    return result
  }

  private queue<T>(action: () => Promise<T>): Promise<T> {
    const result = this.tail.then(action)
    // An unsuccessful request must not poison later explicit saves or reads.
    this.tail = result.then(() => {}, () => {})
    return result
  }

  private async readDiagnostic(): Promise<void> {
    if (this.diagnosticRead) return
    this.diagnosticRead = true
    if (this.observation.lastFailure) return
    try {
      const value = JSON.parse(await (this.io.read ?? readFile)(this.path + '.failure.json', 'utf8'))
      const failure = value?.schema === 'agentmux.workbench-user-state-failure.v1' ? value.failure : null
      if (!this.observation.lastFailure && failure && ['read', 'write'].includes(failure.operation) &&
        [null, 'request', 'before-replace', 'after-replace'].includes(failure.phase) &&
        (failure.code === null || typeof failure.code === 'string' && failure.code.length <= 128) &&
        typeof failure.observedAt === 'number' && Number.isFinite(failure.observedAt)) {
        this.observation.lastFailure = { operation: failure.operation, phase: failure.phase,
          code: failure.code, observedAt: failure.observedAt }
      }
    } catch { /* Diagnostic availability never gates the original user data. */ }
  }

  private failed(operation: WorkbenchUserStateFailure['operation'], error: unknown, request = false): void {
    const rawCode = error && typeof error === 'object' && 'code' in error ? error.code : null
    const failure: WorkbenchUserStateFailure = { operation,
      phase: request ? 'request' : error instanceof DurableWriteError ? error.phase : null,
      code: typeof rawCode === 'string' ? rawCode.slice(0, 128) : null, observedAt: Date.now() }
    if (!request) {
      Object.assign(this.observation, { availability: 'unconfirmed', contentDigest: null, sizeBytes: null,
        diskDurability: 'unconfirmed', confirmedAt: null })
    }
    this.observation.lastFailure = failure
    this.pendingDiagnostic = failure
    this.publishDiagnostic()
  }

  private publishDiagnostic(): void {
    if (this.diagnosticWrite || !this.pendingDiagnostic) return
    const failure = this.pendingDiagnostic
    this.pendingDiagnostic = null
    // Keep at most one auxiliary write and the latest pending metadata. This
    // observation is deliberately outside the user-data request queue.
    this.diagnosticWrite = Promise.resolve().then(async () => {
      try {
        await (this.io.write ?? durableWriteFile)(this.path + '.failure.json',
          JSON.stringify({ schema: 'agentmux.workbench-user-state-failure.v1', failure }) + '\n', { requireDirectorySync: true })
      } catch { /* Diagnostic persistence never masks or delays the original business request. */ }
    }).finally(() => { this.diagnosticWrite = null; this.publishDiagnostic() })
  }

  /** Diagnostic observers may await this; user saving and ordinary exit must not depend on it. */
  async flushDiagnostics(): Promise<void> {
    await this.diagnosticReading
    while (this.diagnosticWrite) await this.diagnosticWrite
  }

  private async readCurrent(intent?: 'import' | (() => void)): Promise<string | null> {
    // Historical diagnostics must never delay the original user document.
    if (!this.diagnosticRead) this.diagnosticReading = this.readDiagnostic()
    if (!await this.openRoot()) {
      if (typeof intent === 'function') this.adoptRendererRoot(intent, null)
      else if (this.confirmedDatabaseFile === undefined) this.confirmedDatabaseFile = null
      this.rootAdmission = 'empty'
      Object.assign(this.observation, { availability: 'missing', contentDigest: null, sizeBytes: null,
        diskDurability: 'unconfirmed', confirmedAt: null })
      return null
    }
    const { value, metadata: { contentDigest, sizeBytes }, fileStamp } = await this.database.read()
    const current = this.database.fileStamp()
    // A later diagnostic read must not rebase a Renderer that still owns
    // the earlier projection. Import explicitly adopts a concurrent winner.
    if (typeof intent === 'function') this.adoptRendererRoot(intent, fileStamp)
    else if (this.confirmedDatabaseFile === undefined || intent === 'import' && this.confirmedDatabaseFile === null) this.confirmedDatabaseFile = fileStamp
    const matches = fileStamp === current && this.confirmedDatabaseFile === current
    if (matches) this.rootAdmission = 'admitted'
    Object.assign(this.observation, { availability: matches ? 'present' : 'unconfirmed',
      contentDigest: matches ? contentDigest : null, sizeBytes: matches ? sizeBytes : null,
      diskDurability: 'unconfirmed', confirmedAt: null })
    return value
  }

  private adoptRendererRoot(accept: () => void, stamp: string | null): void {
    // Retire old requests in the same queue turn that installs the new baseline.
    accept()
    if (this.confirmedDatabaseFile !== stamp) this.observation.lastConfirmedWrite = null
    this.confirmedDatabaseFile = stamp
  }

  private async openDatabase(): Promise<boolean> {
    const presence = await this.database.presence()
    if (presence === 'database') return true
    if (presence === 'legacy') {
      let value: string
      if (this.io.read) value = await this.io.read(this.path, 'utf8')
      else {
        const bytes = await readFile(this.path)
        try { value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
        catch { throw recoveryUnavailable('WORKBENCH_USER_STATE_INVALID') }
      }
      const document = decodeWorkbenchUserState(value)
      if (document.inputQueueDelta !== undefined) throw recoveryUnavailable('WORKBENCH_USER_STATE_INVALID')
      await this.database.create(value, document, { legacy: value })
      return true
    }
    if (this.recoveryGaps.has('document')) throw recoveryUnavailable('DESKTOP_RECOVERY_SOURCE_UNCONFIRMED')
    return false
  }

  private async openRoot(): Promise<boolean> {
    try {
      const exists = await this.openDatabase()
      this.rootOpened = true
      return exists
    } catch (error) {
      // An initial read or write cannot claim an original root that startup
      // has already identified as missing. Other failed opens retain their
      // protection, including unreadable targets and unverified absence.
      if (!this.rootOpened) {
        const code = (error as NodeJS.ErrnoException)?.code
        const knownGap = this.recoveryGaps.has('document') && (code === 'DESKTOP_RECOVERY_SOURCE_UNCONFIRMED' || code === 'WORKBENCH_USER_DATABASE_UNAVAILABLE')
        if (!knownGap || (await this.inspectRecoveryDocument()).availability !== 'missing') this.rootOpened = true
      }
      throw error
    }
  }

  read(acceptHydration?: () => void): Promise<string | null> {
    return this.queue(async () => {
      try { return await this.readCurrent(acceptHydration) }
      catch (error) { await this.failed('read', error); throw error }
    })
  }

  readInputArchive(query: WorkbenchInputArchiveQuery): Promise<WorkbenchInputArchivePage> {
    return this.queue(async () => {
      const selected = parseWorkbenchInputArchiveQuery(query)
      if (!await this.openRoot()) {
        this.rootAdmission = 'empty'
        return { entries: [], nextCursor: null }
      }
      return this.database.readInputArchive(selected)
    })
  }

  private async confirmReceipt(metadata: Awaited<ReturnType<WorkbenchUserDatabase['write']>>): Promise<WorkbenchUserStateReceipt> {
    if (this.database.fileStamp() !== metadata.fileStamp) throw recoveryUnavailable('WORKBENCH_USER_DATABASE_CHANGED')
    this.confirmedDatabaseFile = metadata.fileStamp
    const { contentDigest, sizeBytes, inputQueueArchiveOwners, inputQueueArchived } = metadata
    const confirmation: WorkbenchUserStateConfirmation = { path: this.path, contentDigest, sizeBytes, diskDurability: 'confirmed', confirmedAt: Date.now() }
    const receipt: WorkbenchUserStateReceipt = { ...confirmation,
      ...(inputQueueArchiveOwners === undefined ? {} : { inputQueueArchiveOwners }),
      ...(inputQueueArchived === undefined ? {} : { inputQueueArchived }) }
    this.rootAdmission = 'admitted'
    Object.assign(this.observation, { availability: 'present', ...confirmation })
    this.observation.lastConfirmedWrite = confirmation
    return structuredClone(receipt)
  }

  private async writeCurrent(value: string, document: ReturnType<typeof decodeWorkbenchUserState>): Promise<WorkbenchUserStateReceipt> {
    if (!this.diagnosticRead) this.diagnosticReading = this.readDiagnostic()
    let existed: boolean
    try {
      existed = await this.openRoot()
    }
    catch (error) { this.failed('read', error); throw error }
    try {
      if (!existed) {
        if (this.confirmedDatabaseFile === undefined) this.confirmedDatabaseFile = null
        return await this.confirmReceipt(await this.database.create(value, document))
      }
      if (this.confirmedDatabaseFile === null) throw recoveryUnavailable('WORKBENCH_USER_DATABASE_CHANGED')
      return await this.confirmReceipt(await this.database.write(value, document, this.confirmedDatabaseFile))
    } catch (error) {
      this.failed('write', error)
      throw error
    }
  }

  /** The native absence check and first import are one owner-serialized operation. */
  importIfAbsent(value: string): Promise<string> {
    return this.queue(async () => {
      let current: string | null
      try { current = await this.readCurrent('import') }
      catch (error) { this.failed('read', error); throw error }
      if (current !== null) {
        // Confirm a concurrent winner without writing the active projection
        // back over its separately retained archive.
        const stamp = this.confirmedDatabaseFile
        if (!stamp || stamp !== this.database.fileStamp()) throw recoveryUnavailable('WORKBENCH_USER_DATABASE_CHANGED')
        const receipt = await this.confirmReceipt(await this.database.confirmCurrent(stamp))
        if (receipt.contentDigest === digest(value) && receipt.sizeBytes === size(value)) return value
        return current
      }
      let document
      try { document = decodeWorkbenchUserState(value) }
      catch (error) { this.failed('write', error, true); throw error }
      if (document.inputQueueDelta !== undefined) throw recoveryUnavailable('WORKBENCH_USER_STATE_INVALID')
      await this.writeCurrent(value, document)
      return value
    })
  }

  write(value: string): Promise<WorkbenchUserStateReceipt> {
    return this.queue(async () => {
      let document
      try { document = decodeWorkbenchUserState(value) }
      catch (error) { await this.failed('write', error, true); throw error }
      return this.writeCurrent(value, document)
    })
  }

  /** Admit before joining IO. A delayed old IPC cannot overwrite a newer admitted document.
   * One physical writer and one latest pending image remain bounded even when IO is stuck. */
  writeFromRenderer(writer: object, request: WorkbenchUserStateWrite, current: () => boolean): Promise<WorkbenchUserStateWriteReceipt> {
    const superseded = () => Object.assign(new Error('A newer original Desktop input replaced this save request. Current input is retained.'),
      { code: 'WORKBENCH_USER_STATE_SUPERSEDED' })
    if (!current() || !request || !Number.isSafeInteger(request.writeRevision) || request.writeRevision < 1) return Promise.reject(superseded())
    let document
    try {
      document = decodeWorkbenchUserState(request.value)
      if (document.inputQueueDelta === undefined) throw recoveryUnavailable('WORKBENCH_USER_STATE_INVALID')
    } catch (error) { return Promise.reject(error) }
    if (this.rendererWriter !== writer) {
      this.rendererWriter = writer; this.rendererRevision = 0; this.rendererValue = null; this.rendererFlight = null
    }
    if (request.writeRevision < this.rendererRevision) return Promise.reject(superseded())
    if (request.writeRevision === this.rendererRevision) {
      if (request.value !== this.rendererValue) return Promise.reject(superseded())
      if (this.rendererFlight) return this.rendererFlight
    }
    const captured = { value: request.value, writeRevision: request.writeRevision, ...(request.discoverDraftRows === true ? { discoverDraftRows: true as const } : {}) }
    this.rendererRevision = captured.writeRevision; this.rendererValue = captured.value
    this.rendererPending?.reject(superseded())
    const flight = new Promise<WorkbenchUserStateWriteReceipt>((resolve, reject) => {
      this.rendererPending = { writer, request: captured, document, current, resolve, reject }
    })
    // The IPC consumer observes its own rejection; retaining custody must not create an unhandled promise.
    void flight.catch(() => {})
    this.rendererFlight = flight
    this.drainRendererWrites()
    return flight
  }

  private drainRendererWrites(): void {
    if (this.rendererDrain) return
    this.rendererDrain = this.queue(async () => {
      while (this.rendererPending) {
        const input = this.rendererPending; this.rendererPending = null
        try {
          if (input.writer !== this.rendererWriter || !input.current()) throw new Error('The original Desktop writer changed. Its newer input is retained.')
          // Never cancel an admitted durability effect or let another write pass it.
          const receipt = await this.writeCurrent(input.request.value, input.document)
          const storedFocus = Object.hasOwn(input.document.state, 'agentFocus') || input.document.inputQueueDelta?.agentFocusBase !== undefined
          input.resolve({ ...receipt, writeRevision: input.request.writeRevision,
            ...(storedFocus ? { agentFocusStored: true } : {}),
            ...(input.request.discoverDraftRows ? { supportsDraftDelta: true } : {}) })
        } catch (error) {
          if (input.writer === this.rendererWriter && input.request.writeRevision === this.rendererRevision) this.rendererFlight = null
          input.reject(error)
        }
      }
    }).finally(() => {
      this.rendererDrain = null
      if (this.rendererPending) this.drainRendererWrites()
    })
  }
}
