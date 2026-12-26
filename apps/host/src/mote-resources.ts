import { KNOWLEDGE_FILE_MAX_BYTES, parseAgentExecutorConfig, memoryIndexForLaunch } from '@agentmux/core'
import { getAmuxProtocolTemplate, renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { migrateTopicDirectories } from './mote-directory-maintenance.mjs'
import { isObjectId, mintObjectId } from '@agentmux/core/object-id'
import { topicPublicCopy } from './mote-topic-model.js'
import { MOTE_QUICK_MODE_PATH, parseMoteQuickMode, type MoteQuickMode } from './mote-quick-mode.js'
import { directoryIdentity, homeZoneId } from './mote-model.js'
import { constants, lstat, mkdir, open, readFile, readdir, realpath, stat, unlink } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { ensureScratchStorageRoot, resolveScratchTopicDirectory, scratchDirectoryAddress, scratchDirectoryIdentity, scratchStorageTopicIds, scratchIdentityContext, scratchConfirmedDirectoryPaths, type ScratchStorageIds } from './mote-directories.js'
import { DirectoryIdentityUpgradeRequiredError, normalizeDirectoryIdentity, retainDirectoryIdentity, inspectDirectoryIdentity, moteDirectoryName, type DirectoryIdentityWriteOptions } from './mote-directory-identity.mjs'
import { AgentMuxError } from '@agentmux/core/control'
import type { AgentProviderId, AgentExecutorConfig } from '@agentmux/core'
import { WORKSPACE_FILE_MAX_BYTES } from './workspace-file-bytes.js'
import { OrdinaryWorkspaceFiles, revisionFor } from './ordinary-files.js'
export type ScratchWorkspace = { id: string; hostId: string; path: string }
type WorkspaceRecord = ScratchWorkspace
export interface ScratchNameAudit { run<T>(changes: readonly { target: import('@agentmux/core/control').AgentMuxNameTarget; before: string | null; requested: string | null; ownerRevision?: string | number | null; location?: Record<string, string | null> }[], apply: () => Promise<T>, observe?: (result: T) => { actual: string | null; ownerRevision?: string | number | null }): Promise<T> }
type NameChangeAudit = ScratchNameAudit
import { MOTE_BEHAVIOR_PATH, DEFAULT_MOTE_BEHAVIOR, parseMoteBehaviorDocument, moteBehaviorIntroduction } from './mote-behavior.js'
import { moteSoulForBehaviorContext } from './mote-behavior-legacy.js'
import type { AgentMuxOptionalContext } from '@agentmux/core/agent-outbound-message'
import { AGENT_LAUNCH_CONTEXT_BUDGET_BYTES } from '@agentmux/core/agent-prompt-budget'
import { TOPIC_AGENT_INSTRUCTIONS_PATH, DEFAULT_TOPIC_AGENT_INSTRUCTIONS, DEFAULT_MOTE_AGENT_INSTRUCTIONS, MOTE_MEMORY_PATH, DEFAULT_MOTE_MEMORY } from './mote-agent-instructions.js'
import {
  SCRATCH_WORKSPACE_ID,
  MOTE_SOUL_PATH,
  MOTE_STATE_PATH,
  type MoteArchiveState,
  DEFAULT_MOTE_SOUL,
  SCRATCH_TOPIC_TITLE_MAX_LENGTH,
  SCRATCH_TOPIC_WIKI_PATH,
  SCRATCH_TOPIC_WIKI_STATE_PATH,
  DEFAULT_TOPIC_WIKI,
  DEFAULT_PMO_TEAMS_TOPIC_WIKI,
  MOTE_COORDINATION_ROLE,
  TOPIC_KNOWLEDGE_GUIDANCE,
  PMO_TEAMS_TOPIC_ID,
  scratchTopicDirectoryName, scratchTopicIdFromDirectoryName,
  scratchTopicStorageRoots,
  type ScratchTopicSnapshot, type ScratchTopicList, type ScratchDirectoryFact
} from './mote-topic-model.js'

const TOPIC_TEMPLATE = `# Untitled Topic

Describe the shared goal and the outcome this Topic should produce.

## Context

Add the facts and constraints every collaborator should know.

## Working notes

Keep a short current summary of confirmed decisions, open questions and links to useful knowledge here. Put deliverables in \`outcome/\` and source material in \`refs/\`.
`

function topicPrompt(directoryPath: string, kind: ScratchTopicSnapshot['kind']): string {
  return renderAmuxProtocol('topic-context', 'workspace', {
    directory: directoryPath,
    instructions: kind === undefined ? '' : getAmuxProtocolTemplate('topic-context', kind === 'mote' ? 'mote-resource' : 'topic-resource')
  })
}

function identityContent(input: {
  providerId: AgentProviderId
  sessionId: string
  directoryPath: string
}): string {
  return `# Agent identity

- Provider: ${input.providerId}
- Session: ${input.sessionId}
- Topic: ${input.directoryPath}

Read the other files in this directory to discover collaborators before duplicating work.
Update this file when your role, current focus, or durable handoff context changes.
Keep it concise. This is shared short memory, not a process-status or Run-state record.
`
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code
}

async function ensureDirectory(path: string): Promise<void> {
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error
    const info = await lstat(path)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error(`Scratch Topic path is not a directory: ${path}`)
    }
  }
}

async function ensureRegularFile(path: string, content: string): Promise<boolean> {
  try {
    const handle = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600
    )
    try {
      await handle.writeFile(content, 'utf8')
    } finally {
      await handle.close()
    }
    return true
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error
    // Existing files need no second open. The reader checks its own handle.
    if (!(await lstat(path)).isFile()) throw new Error(`Scratch Topic path is not a file: ${path}`)
    return false
  }
}

// Choosing a missing instruction template needs the original kind, not a
// second copy of topic.md, SOUL, Wiki, collaborators and settings.
async function soulKind(directory: string) {
  try { return (await lstat(join(directory, MOTE_SOUL_PATH))).isFile() ? 'mote' : undefined }
  catch (error) { return errorCode(error) === 'ENOENT' ? 'topic' : undefined }
}

async function readRegularFile(path: string, maxBytes = KNOWLEDGE_FILE_MAX_BYTES): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size > maxBytes)
      throw new Error(`Expected a regular context file of at most ${maxBytes / 1024} KiB; open the original file to inspect it.`)
    const bytes = Buffer.alloc(before.size + 1)
    let length = 0
    while (length < bytes.length) {
      const read = await handle.read(bytes, length, bytes.length - length, length)
      if (!read.bytesRead) break
      length += read.bytesRead
    }
    const after = await handle.stat()
    if (length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs)
      throw new Error('The original context file changed during reading; read it again before relying on it.')
    // Keep a leading BOM so revisions and title-only edits describe the original bytes.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, length))
  } finally { await handle.close() }
}

/** Optional initial context is bounded and observational; failure never replaces user input. */
function optionalFileContext(directory: string, fileName: string, text: string): AgentMuxOptionalContext {
  return { text, omittedText: renderAmuxProtocol('topic-context', 'omitted-file', {
    file: fileName, path: join(directory, fileName)
  }) }
}

async function initialFileContext(directory: string, fileName: string): Promise<AgentMuxOptionalContext> {
  const memory = fileName === MOTE_MEMORY_PATH
  const maxBytes = memory ? KNOWLEDGE_FILE_MAX_BYTES : AGENT_LAUNCH_CONTEXT_BUDGET_BYTES
  try {
    const content = await readRegularFile(join(directory, fileName), maxBytes)
    const version = wikiVersion(content)
    const text = memory
      ? renderAmuxProtocol('topic-context', 'memory-overview', {
          version, path: join(directory, fileName), content: memoryIndexForLaunch(content)
        })
      : renderAmuxProtocol('topic-context', 'original-file', { file: fileName, version, content })
    return optionalFileContext(directory, fileName, text)
  } catch (error) {
    const text = renderAmuxProtocol('topic-context', 'unavailable-file', {
      file: fileName, path: join(directory, fileName), diagnostic: error instanceof Error ? error.message : String(error)
    })
    return { text, omittedText: text }
  }
}

async function readWikiSetting(path: string): Promise<{ enabled: boolean; issue?: string }> {
  try {
    const state: { enabled?: unknown } = JSON.parse(await readRegularFile(path))
    if (typeof state?.enabled !== 'boolean') throw new Error('Expected a boolean enabled setting.')
    return { enabled: state.enabled }
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { enabled: true }
    const reason = error instanceof SyntaxError ? 'Invalid JSON.' : error instanceof Error ? error.message : String(error)
    return { enabled: false, issue: `Check ${path}: ${reason}` }
  }
}

async function readOptionalWiki(path: string, statePath: string, defaultContent: string) {
  const setting = await readWikiSetting(statePath)
  try {
    const [content, info] = await Promise.all([readRegularFile(path), stat(path)])
    return { content, updatedAt: info.mtimeMs, source: content === defaultContent ? 'default' as const : 'user' as const, ...setting }
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
    return { content: defaultContent, updatedAt: null, source: 'default' as const, ...setting }
  }
}

function wikiVersion(content: string): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 16)
}

function renamedTopicContent(content: string, title: string): string {
  const normalized = title.trim()
  if (!normalized) throw new Error('Scratch Topic title cannot be empty')
  if (/[\r\n]/.test(normalized)) throw new Error('Scratch Topic title must be one line')
  if (normalized.length > SCRATCH_TOPIC_TITLE_MAX_LENGTH) {
    throw new Error(`Scratch Topic title cannot exceed ${SCRATCH_TOPIC_TITLE_MAX_LENGTH} characters`)
  }
  const heading = /^#[^\S\r\n]+[^\r\n]*(?=\r?$)/m
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : ''
  const body = content.slice(bom.length)
  if (heading.test(body)) return bom + body.replace(heading, () => `# ${normalized}`)
  const newline = content.includes('\r\n') ? '\r\n' : '\n'
  return `${bom}# ${normalized}${newline}${newline}${body}`
}

function topicCopy(content: string): { title: string; summary: string } {
  const copy = topicPublicCopy(content)
  return { title: copy.title ?? 'Untitled Topic', summary: copy.summary }
}

function collaborator(fileName: string) {
  const match = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.identity\.md$/.exec(fileName)
  return match ? { fileName, providerId: match[1]!, sessionId: match[2]! } : null
}

function requireScratchWorkspace(workspace: WorkspaceRecord): void {
  if (workspace.id !== SCRATCH_WORKSPACE_ID || workspace.hostId !== 'local') {
    throw new Error('Scratch Topics are available only in the local Scratch workspace')
  }
}

export type PreparedScratchAgentTopic = {
  snapshot: ScratchTopicSnapshot
  absolutePath: string
  prompt: string
  optionalContext: readonly AgentMuxOptionalContext[]
  identityPath: string
  identityCreated: boolean
}

// Desktop and Headless Host reach the same Scratch files in separate processes.
async function withMoteArchiveLock<T>(directory: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const metadata = join(directory, '.agentmux')
  await ensureDirectory(metadata)
  const handle = await open(join(metadata, 'mote-state.lock'), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
  try {
    if (!(await handle.stat()).isFile()) throw new AgentMuxError('The original Mote archive lock is unavailable.', 'MOTE_ARCHIVE_ORDER_UNCONFIRMED')
    const native = createRequire(import.meta.url)('fs-native-extensions') as { tryLock(fd: number): boolean }
    while (!native.tryLock(handle.fd)) {
      await delay(10, undefined, { signal })
    }
    signal?.throwIfAborted()
    return await work()
  } finally { await handle.close() }
}
// Several owners in one process reach the same Scratch files, so these queues are process-wide.
const titleWrites = new Map<string, Promise<unknown>>()
const pendingEnsures = new Map<string, Promise<ScratchTopicSnapshot>>()
const pendingBehaviorScaffolds = new Set<string>()

export class ScratchTopics {
  private readonly files: Pick<OrdinaryWorkspaceFiles, 'writeContent'>
  constructor(private readonly options: {
    directoryIdentityHelper?: string
    files?: Pick<OrdinaryWorkspaceFiles, 'writeContent'>
  } = {}) {
    this.files = options.files ?? new OrdinaryWorkspaceFiles(options.directoryIdentityHelper === undefined
      ? {} : { helperPath: options.directoryIdentityHelper })
  }
  private nameAudit: NameChangeAudit | undefined
  setNameAudit(audit: NameChangeAudit): void { this.nameAudit = audit }

  protected directoryMaintenanceObservation(): { directory: string; message: string; shortenMotes: boolean } | undefined { return undefined }

  private async identityFact(workspace: WorkspaceRecord, topicId: string, directory: string): Promise<{ identityDirectoryPath?: string; readError?: string }> {
    try { return { identityDirectoryPath: await scratchDirectoryIdentity(workspace.path, topicId, directory) } }
    catch (error) {
      return {
        ...(error instanceof DirectoryIdentityUpgradeRequiredError ? { identityDirectoryPath: error.identityDirectoryPath } : {}),
        readError: error instanceof Error ? error.message : String(error)
      }
    }
  }

  private async requireMoteDirectory(directory: string, topicId: string): Promise<void> {
    if (topicId !== PMO_TEAMS_TOPIC_ID) {
      const soul = await lstat(join(directory, MOTE_SOUL_PATH))
      if (!soul.isFile() || soul.isSymbolicLink()) throw new Error('Choose an existing Mote.')
    }
  }

  private async originalObjectDirectory(workspace: WorkspaceRecord, topicId: string, objectKey: string): Promise<string> {
    requireScratchWorkspace(workspace)
    const directory = await resolveScratchTopicDirectory(workspace.path, topicId)
    const identity = directory ? await this.identityFact(workspace, topicId, directory) : {}
    if (identity.readError && !identity.identityDirectoryPath) throw new Error(identity.readError)
    if (!directory || !identity.identityDirectoryPath || directoryIdentity(workspace.hostId, identity.identityDirectoryPath) !== objectKey) {
      throw new Error('This original object directory changed. Refresh the same object before retrying.')
    }
    return directory
  }

  /** Bounded original Mote proof shared by native appearance and the original image owner. */
  async avatarTargetDirectory(workspace: WorkspaceRecord, topicId: string, objectKey: string): Promise<string> {
    const directory = await this.originalObjectDirectory(workspace, topicId, objectKey)
    await this.requireMoteDirectory(directory, topicId)
    return directory
  }

  /** Exact appearance reads need neither the Wiki nor a full library/collaborator snapshot. */
  async topicAppearanceIdentity(workspace: WorkspaceRecord, topicId: string, objectKey: string): Promise<
    Pick<ScratchTopicSnapshot, 'id' | 'directoryPath' | 'identityDirectoryPath'> & { physicalDirectoryPath: string }> {
    const directory = await this.originalObjectDirectory(workspace, topicId, objectKey)
    if (topicId === PMO_TEAMS_TOPIC_ID) throw new Error('Choose an existing ordinary Topic for its image.')
    const context = await scratchIdentityContext(workspace.path, topicId)
    if (context.roots.motes.includes(dirname(directory))) throw new Error('This target is a Mote. Its original avatar remains available.')
    try {
      await lstat(join(directory, MOTE_SOUL_PATH))
      throw new Error('This target is a Mote. Its original avatar remains available.')
    } catch (error) { if (errorCode(error) !== 'ENOENT') throw error }
    const identity = await this.identityFact(workspace, topicId, directory)
    if (!identity.identityDirectoryPath) throw new Error(identity.readError ?? 'The original Topic identity is unconfirmed.')
    return { id: topicId, directoryPath: scratchTopicDirectoryName(topicId), identityDirectoryPath: identity.identityDirectoryPath, physicalDirectoryPath: directory }
  }

  private async readMoteArchive(directory: string, topicId: string): Promise<MoteArchiveState> {
    return (await this.observeMoteArchive(directory, topicId)).archive
  }

  async readDirectoryArchive(workspace: WorkspaceRecord, topicId: string, spaceId: string): Promise<MoteArchiveState> {
    const directory = await this.originalObjectDirectory(workspace, topicId, spaceId)
    return this.readMoteArchive(directory, topicId)
  }

  private async observeMoteArchive(directory: string, topicId: string): Promise<{
    archive: MoteArchiveState; revision: string | null
  }> {
    const absent: MoteArchiveState = { state: 'active', version: topicId === PMO_TEAMS_TOPIC_ID ? 'primary' : 'unwritten' }
    try {
      const metadata = await lstat(join(directory, '.agentmux'))
      if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error('Mote metadata is not a regular directory.')
      const file = await open(join(directory, MOTE_STATE_PATH), constants.O_RDONLY | constants.O_NOFOLLOW)
      let bytes: Buffer
      try {
        if (!(await file.stat()).isFile()) throw new Error('Mote archive metadata is not a regular file.')
        bytes = await file.readFile()
      } finally { await file.close() }
      const value = JSON.parse(bytes.toString('utf8'))
      if (typeof value.archived !== 'boolean' || !(isObjectId(value.version) || typeof value.version === 'string' && /^[0-9a-f-]{36}$/.test(value.version)))
        throw new Error('Mote archive metadata is invalid.')
      if (topicId === PMO_TEAMS_TOPIC_ID && value.archived) throw new Error('The primary Mote cannot be archived. Its existing work remains available; repair its archive metadata and retry the directory read.')
      return { archive: { state: value.archived ? 'archived' : 'active', version: value.version }, revision: revisionFor(bytes) }
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return { archive: absent, revision: null }
      return { archive: { state: 'unknown', issue: error instanceof Error ? error.message : String(error) }, revision: null }
    }
  }

  async setMoteArchived(workspace: WorkspaceRecord, topicId: string, archived: boolean, objectKey: string,
    expectedVersion: string): Promise<MoteArchiveState & { state: 'active' | 'archived' }> {
    if (topicId === PMO_TEAMS_TOPIC_ID) throw new Error('The primary Mote cannot be archived.')
    if (typeof archived !== 'boolean') throw new Error('Choose Archive or Restore explicitly.')
    const directory = await this.originalObjectDirectory(workspace, topicId, objectKey)
    await this.requireMoteDirectory(directory, topicId)
    return await withMoteArchiveLock(directory, async () => {
      if (await this.originalObjectDirectory(workspace, topicId, objectKey) !== directory) throw new Error('The original Mote directory changed.')
      await this.requireMoteDirectory(directory, topicId)
      const observed = await this.observeMoteArchive(directory, topicId)
      const current = observed.archive
      if (current.state === 'unknown') throw new Error('Mote archive state is unconfirmed: ' + current.issue)
      if (current.version !== expectedVersion) throw new Error('Mote archive state changed. Refresh this Mote before retrying.')
      const version = mintObjectId()
      const saved = await this.files.writeContent(workspace, {
        path: join(scratchTopicDirectoryName(topicId), MOTE_STATE_PATH),
        content: JSON.stringify({ archived, version }) + '\n',
        expectedRevision: observed.revision,
        ...(observed.revision === null ? { exclusive: true as const, createMode: 0o600 } : {})
      })
      if (saved.status === 'conflict') throw new Error('Mote archive state changed. Refresh this Mote before retrying.')
      if (saved.status !== 'written') throw Object.assign(new Error('Mote archive write is unconfirmed: ' + saved.message), {
        code: saved.code, ...(saved.status === 'unknown' ? { writeOutcomeUnknown: true } : {})
      })
      const confirmed = await this.readMoteArchive(directory, topicId)
      if (confirmed.state === 'unknown' || confirmed.version !== version || confirmed.state !== (archived ? 'archived' : 'active'))
        throw new Error('The archive write could not be confirmed. Refresh this Mote to inspect its saved state.')
      return confirmed
    })
  }

  /** Hold the original directory's archive ordering only through the caller's durable admission. */
  async withMoteArchiveForAdmission<T>(workspace: WorkspaceRecord, topicId: string, objectKey: string,
    admit: (observed: MoteArchiveState) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const directory = await this.originalObjectDirectory(workspace, topicId, objectKey)
    return await withMoteArchiveLock(directory, async () => {
      if (await this.originalObjectDirectory(workspace, topicId, objectKey) !== directory)
        throw new AgentMuxError('The original Mote directory changed. Refresh the same destination.', 'MOTE_ARCHIVE_ORDER_UNCONFIRMED')
      return await admit(await this.readMoteArchive(directory, topicId))
    }, signal)
  }

  /** Current cwd only: no library scan, guessed hash ID, or saved Session change. */
  async readForDirectory(workspace: WorkspaceRecord, directory: string): Promise<ScratchDirectoryFact | null> {
    requireScratchWorkspace(workspace)
    const name = basename(directory), longId = scratchTopicIdFromDirectoryName(name)
    if (!longId && !/^[0-9a-f]{16}$/.test(name)) return null
    const context = await scratchIdentityContext(workspace.path)
    const allowed = longId ? Object.values(context.roots).flat() : context.roots.motes
    if (!allowed.includes(dirname(directory))) return null
    let topicId = longId
    if (!topicId) {
      const saved = await inspectDirectoryIdentity(directory, context)
      if (!saved?.topicId || moteDirectoryName(saved.topicId) !== name) throw new Error('This cwd has no confirmed original Mote content ID. Repair the same directory record.')
      topicId = saved.topicId
    }
    const resolved = await resolveScratchTopicDirectory(workspace.path, topicId)
    if (!resolved) return null
    const physicalDirectoryPath = await scratchDirectoryAddress(workspace.path, topicId, resolved)
    const identity = await this.identityFact(workspace, topicId, physicalDirectoryPath)
    const confirmedDirectoryPaths = await scratchConfirmedDirectoryPaths(workspace.path, topicId, resolved)
    if (!confirmedDirectoryPaths.includes(directory)) return null
    return { id: topicId, physicalDirectoryPath, ...identity, confirmedDirectoryPaths }
  }

  async list(workspace: WorkspaceRecord): Promise<ScratchTopicList> {
    requireScratchWorkspace(workspace)
    const topicIds = await scratchStorageTopicIds(workspace.path)
    const snapshots = await Promise.all(topicIds.map(async (topicId): Promise<ScratchTopicSnapshot | null> => {
      try {
        return await this.read(workspace, topicId)
      } catch (error) {
        const directoryPath = scratchTopicDirectoryName(topicId)
        return {
          id: topicId, directoryPath, topicPath: `${directoryPath}/topic.md`,
          title: topicId, summary: '', collaborators: [],
          readError: error instanceof Error ? error.message : String(error)
        }
      }
    }))
    const result: ScratchTopicList = snapshots.filter((snapshot): snapshot is ScratchTopicSnapshot => snapshot !== null)
    const maintenance = this.directoryMaintenanceObservation()
    const issues = [...topicIds.issues ?? [], ...(maintenance?.directory === workspace.path ? [maintenance.message] : [])]
    if (issues.length) result.issues = [...new Set(issues)]
    return result
  }

  private async readMoteQuickMode(directory: string): Promise<MoteQuickMode> {
    try {
      const info = await lstat(join(directory, MOTE_QUICK_MODE_PATH))
      if (info.size > 65536) return { status: 'unconfirmed', message: 'MOTE.md exceeds the 64 KiB settings limit. Inspect the original file; existing work is kept.' }
      const content = await readRegularFile(join(directory, MOTE_QUICK_MODE_PATH))
      const parsed = parseMoteQuickMode(content)
      return parsed.status === 'valid' ? { status: 'saved', defaults: parsed.defaults, version: wikiVersion(content) } : parsed
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return { status: 'missing' }
      return { status: 'unconfirmed', message: `MOTE.md read failed: ${error instanceof Error ? error.message : String(error)}. Original work is kept.` }
    }
  }

  /** Exact directory copy for presentation; no Wiki, personality or collaborator bodies. */
  async readDisplayCopy(workspace: WorkspaceRecord, topicId: string): Promise<Pick<ScratchTopicSnapshot, 'id' | 'identityDirectoryPath' | 'title' | 'summary' | 'readError'> | null> {
    requireScratchWorkspace(workspace)
    const resolved = await resolveScratchTopicDirectory(workspace.path, topicId)
    if (!resolved) return null
    const directory = await scratchDirectoryAddress(workspace.path, topicId, resolved)
    const identity = await this.identityFact(workspace, topicId, directory)
    return { id: topicId, ...identity, ...topicCopy(await readRegularFile(join(resolved, 'topic.md'), WORKSPACE_FILE_MAX_BYTES)) }
  }

  async read(workspace: WorkspaceRecord, topicId: string, options?: { requireTopicFile: boolean }): Promise<ScratchTopicSnapshot | null> {
    requireScratchWorkspace(workspace)
    const directoryName = scratchTopicDirectoryName(topicId)
    const resolved = await resolveScratchTopicDirectory(workspace.path, topicId)
    if (!resolved) return null
    const physicalDirectoryPath = await scratchDirectoryAddress(workspace.path, topicId, resolved)
    const identity = await this.identityFact(workspace, topicId, physicalDirectoryPath)
    const issues: string[] = identity.readError ? [identity.readError] : []
    async function observe<T>(detail: string, read: () => Promise<T>): Promise<T | undefined> {
      try { return await read() }
      catch (error) { issues.push(`${detail}: ${error instanceof Error ? error.message : String(error)}`); return undefined }
    }
    // Resource identity, personality, collaborator plaques and display copy are
    // independent observations. A failed plaque read cannot hide a known Mote.
    let wikiIssue: string | undefined
    const [content, agentFiles, soulFact, wiki, confirmedDirectoryPaths] = await Promise.all([
      observe('topic.md', () => readRegularFile(join(resolved, 'topic.md'), WORKSPACE_FILE_MAX_BYTES)),
      observe('.agents', () => readdir(join(resolved, '.agents'))),
      observe(MOTE_SOUL_PATH, async () => {
        try {
          const content = await readRegularFile(join(resolved, MOTE_SOUL_PATH))
          return { kind: 'mote' as const, soul: { path: `${directoryName}/${MOTE_SOUL_PATH}`, content, version: wikiVersion(content) } }
        } catch (error) {
          if (errorCode(error) === 'ENOENT') return { kind: 'topic' as const }
          // Only the original regular SOUL file confirms kind when its contents
          // are unavailable. A directory, symlink or failed stat proves nothing.
          if (await soulKind(resolved) === 'mote') {
            return { kind: 'mote' as const, issue: `${MOTE_SOUL_PATH}: ${error instanceof Error ? error.message : String(error)}` }
          }
          throw error
        }
      }),
      readOptionalWiki(
        join(resolved, SCRATCH_TOPIC_WIKI_PATH), join(resolved, SCRATCH_TOPIC_WIKI_STATE_PATH),
        topicId === PMO_TEAMS_TOPIC_ID ? DEFAULT_PMO_TEAMS_TOPIC_WIKI : DEFAULT_TOPIC_WIKI).catch(error => {
          wikiIssue = 'Topic Wiki: ' + (error instanceof Error ? error.message : String(error))
          return undefined
        }),
      observe('directory addresses', () => scratchConfirmedDirectoryPaths(workspace.path, topicId, resolved))
    ])
    wikiIssue ??= wiki?.issue
    // resolveScratchTopicDirectory verified the full identity record of this short Mote directory.
    const moteDirectory = basename(resolved) === moteDirectoryName(topicId)
    const kind = topicId === PMO_TEAMS_TOPIC_ID ? 'mote' : soulFact?.kind
    if (options?.requireTopicFile && content === undefined && kind !== 'mote')
      throw new AgentMuxError(`Could not read topic.md for Topic ${topicId}. Restore access to the original file and retry with the same ID. Existing work is kept.`, 'TOPIC_CONTENT_UNAVAILABLE')
    return {
      id: topicId, directoryPath: directoryName, physicalDirectoryPath, ...identity,
      ...(confirmedDirectoryPaths ? { confirmedDirectoryPaths } : {}),
      topicPath: `${directoryName}/topic.md`,
      ...(content === undefined ? { title: topicId, summary: '' } : topicCopy(content)),
      ...(kind ? { kind } : {}),
      ...(soulFact?.issue ? { motePersonalityIssue: soulFact.issue } : {}),
      ...(soulFact?.soul ? { soul: soulFact.soul } : {}),
      ...(moteDirectory || kind === 'mote' ? { moteArchive: await this.readMoteArchive(resolved, topicId) } : {}),
      ...(kind === 'mote' ? { quickMode: await this.readMoteQuickMode(resolved) } : {}),
      ...(issues.length ? { readError: issues.join('\n') } : {}),
      collaborators: (agentFiles ?? []).flatMap((fileName) => collaborator(fileName) ?? []),
      ...(wikiIssue ? { wikiIssue } : {}),
      ...(wiki ? { wiki: {
        path: `${directoryName}/${SCRATCH_TOPIC_WIKI_PATH}`, content: wiki.content, version: wikiVersion(wiki.content),
        source: wiki.source, enabled: wiki.enabled, updatedAt: wiki.updatedAt
      } } : {})
    }
  }

  async ensure(workspace: WorkspaceRecord, topicId: string, initialTitle?: string, mote = topicId === PMO_TEAMS_TOPIC_ID, originalPath?: string): Promise<ScratchTopicSnapshot> {
    requireScratchWorkspace(workspace)
    const key = JSON.stringify([workspace.hostId, workspace.path, topicId, mote, originalPath])
    const pending = pendingEnsures.get(key)
    if (pending) return await pending
    const job = this.ensureTopic(workspace, topicId, initialTitle, mote, originalPath)
    pendingEnsures.set(key, job)
    try { return await job }
    finally { if (pendingEnsures.get(key) === job) pendingEnsures.delete(key) }
  }

  private async ensureTopic(workspace: WorkspaceRecord, topicId: string, initialTitle: string | undefined, mote: boolean, originalPath?: string): Promise<ScratchTopicSnapshot> {
    requireScratchWorkspace(workspace)
    const directoryName = scratchTopicDirectoryName(topicId)
    const roots = scratchTopicStorageRoots(workspace.path)
    const root = mote ? roots.motes : roots.topics
    await ensureScratchStorageRoot(root)
    const existing = await resolveScratchTopicDirectory(workspace.path, topicId)
    // A recovery may fill missing auxiliary files, never recreate a vanished
    // directory or topic.md from a template after preflight read the original.
    if (originalPath && (!existing || await scratchDirectoryAddress(workspace.path, topicId, existing) !== originalPath))
      throw new AgentMuxError(`The directory for Topic ${topicId} changed. Restore the original directory and retry with the same ID.`, 'TOPIC_CONTENT_UNAVAILABLE')
    const contextKind = mote ? 'mote' : existing ? await soulKind(existing) : 'topic'
    const absolutePath = existing ?? join(root, mote ? moteDirectoryName(topicId) : directoryName)
    let created = false
    if (!existing && mote) {
      try { await mkdir(absolutePath, { mode: 0o700 }); created = true }
      catch (error) { if (errorCode(error) !== 'EEXIST') throw error }
      const context = await scratchIdentityContext(workspace.path, topicId, absolutePath)
      if (!created) {
        const saved = await inspectDirectoryIdentity(absolutePath, context)
        if (!saved || saved.needsUpgrade || saved.topicId !== topicId) throw new Error('The Mote destination is not confirmed as this full content ID. Existing bytes are kept; inspect its original directory before retrying.')
      } else await retainDirectoryIdentity(absolutePath, context,
        { ...(this.options.directoryIdentityHelper ? { helperPath: this.options.directoryIdentityHelper } : {}) })
    }
    if (!originalPath) await ensureDirectory(absolutePath)
    // Freeze the same identity read() will publish before a new ordinary Topic reaches Core.
    if (!existing && !mote) await retainDirectoryIdentity(absolutePath,
      await scratchIdentityContext(workspace.path, topicId, absolutePath),
      { ...(this.options.directoryIdentityHelper ? { helperPath: this.options.directoryIdentityHelper } : {}) })
    if (mote && existing) {
      const context = await scratchIdentityContext(workspace.path, topicId)
      const saved = await inspectDirectoryIdentity(absolutePath, context)
      if (saved) await normalizeDirectoryIdentity(absolutePath, context, { ...(this.options.directoryIdentityHelper ? { helperPath: this.options.directoryIdentityHelper } : {}) })
      else await retainDirectoryIdentity(absolutePath, { ...context, original: await scratchDirectoryIdentity(workspace.path, topicId, absolutePath) }, { ...(this.options.directoryIdentityHelper ? { helperPath: this.options.directoryIdentityHelper } : {}) })
    }
    await Promise.all([
      ensureDirectory(join(absolutePath, 'outcome')),
      ensureDirectory(join(absolutePath, 'refs')),
      ensureDirectory(join(absolutePath, '.agents')),
      ensureDirectory(join(absolutePath, '.agentmux'))
    ])
    if (!originalPath) await ensureRegularFile(join(absolutePath, 'topic.md'), topicId === PMO_TEAMS_TOPIC_ID ? '# Mote\n\nYour global coordination partner.\n' : initialTitle ? renamedTopicContent(TOPIC_TEMPLATE, initialTitle) : TOPIC_TEMPLATE)
    const contextIssues: string[] = []
    try {
      if (!contextKind) throw new Error('The original object kind is unconfirmed; its existing instructions are kept.')
      await ensureRegularFile(join(absolutePath, TOPIC_AGENT_INSTRUCTIONS_PATH), contextKind === 'mote' ? DEFAULT_MOTE_AGENT_INSTRUCTIONS : DEFAULT_TOPIC_AGENT_INSTRUCTIONS)
    } catch (error) {
      // The original file is preserved. prepareAgent reports its actual read result.
      contextIssues.push(`${TOPIC_AGENT_INSTRUCTIONS_PATH} could not be prepared: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (contextKind === 'mote') {
      try { await ensureRegularFile(join(absolutePath, MOTE_MEMORY_PATH), DEFAULT_MOTE_MEMORY) }
      catch (error) { contextIssues.push(`${MOTE_MEMORY_PATH} could not be prepared: ${error instanceof Error ? error.message : String(error)}`) }
    }
    if (mote) {
      const createdSoul = await ensureRegularFile(join(absolutePath, MOTE_SOUL_PATH), DEFAULT_MOTE_SOUL)
      const scaffoldKey = JSON.stringify([workspace.id, workspace.hostId, workspace.path, topicId, absolutePath])
      if (createdSoul) pendingBehaviorScaffolds.add(scaffoldKey)
      // Retry only this owner's observed partial creation, never infer an old Mote from SOUL prose.
      if (pendingBehaviorScaffolds.has(scaffoldKey)) {
        await ensureRegularFile(join(absolutePath, MOTE_BEHAVIOR_PATH), DEFAULT_MOTE_BEHAVIOR)
        pendingBehaviorScaffolds.delete(scaffoldKey)
      }
    }
    try {
      await ensureRegularFile(join(absolutePath, SCRATCH_TOPIC_WIKI_PATH), topicId === PMO_TEAMS_TOPIC_ID ? DEFAULT_PMO_TEAMS_TOPIC_WIKI : DEFAULT_TOPIC_WIKI)
      await ensureRegularFile(join(absolutePath, SCRATCH_TOPIC_WIKI_STATE_PATH), '{"enabled":true}\n')
    } catch (error) {
      contextIssues.push('Topic Wiki could not be prepared: ' + (error instanceof Error ? error.message : String(error)))
    }
    const snapshot = await this.read(workspace, topicId, { requireTopicFile: Boolean(originalPath) })
    if (!snapshot) throw new AgentMuxError(`Topic ${topicId} is unavailable. Restore the original directory before retrying.`, 'TOPIC_CONTENT_UNAVAILABLE')
    return contextIssues.length ? { ...snapshot, readError: [snapshot.readError, ...contextIssues].filter(Boolean).join('\n') } : snapshot
  }

  /** Explicit promotion resumes missing base files without overwriting later persona edits. */
  async prepareMotePromotion(workspace: WorkspaceRecord, topicId: string): Promise<void> {
    const original = await resolveScratchTopicDirectory(workspace.path, topicId)
    if (!original) throw new AgentMuxError('The exact original Topic is unavailable.', 'TOPIC_NOT_FOUND')
    await this.ensure(workspace, topicId, undefined, true)
    for (const [name, content] of [[MOTE_SOUL_PATH, DEFAULT_MOTE_SOUL], [MOTE_BEHAVIOR_PATH, DEFAULT_MOTE_BEHAVIOR], [MOTE_MEMORY_PATH, DEFAULT_MOTE_MEMORY]] as const) {
      await ensureRegularFile(join(original, name), content)
      const handle = await open(join(original, name), constants.O_RDONLY | constants.O_NOFOLLOW)
      try { if (!(await handle.stat()).isFile()) throw new Error('The personality file is not regular.'); await handle.sync() } finally { await handle.close() }
    }
    const directory = await open(original, 'r')
    try { await directory.sync() } finally { await directory.close() }
  }

  async promoteMoteDirectory(workspace: WorkspaceRecord, topicId: string): Promise<void> {
    requireScratchWorkspace(workspace)
    const report = await migrateTopicDirectories({ scratchRoot: workspace.path, execute: true, motesOnly: true, topicId,
      ...(this.options.directoryIdentityHelper ? { helperPath: this.options.directoryIdentityHelper } : {}) })
    const target = report.objects.find(item => item.id === topicId)
    if (!report.success || !target || target.kind !== 'mote') {
      const problem = target?.issue ?? report.issues[0]
      throw new AgentMuxError(problem?.message ?? 'The exact Mote directory is unconfirmed; keep and inspect this promotion operation.', problem?.code ?? 'DIRECTORY_MIGRATION_RESULT_UNKNOWN')
    }
  }

  async ensureMote(workspace: WorkspaceRecord, topicId: string): Promise<ScratchTopicSnapshot> {
    return await this.ensure(workspace, topicId, 'Untitled Mote', true)
  }

  private async saveTopicFile(workspace: WorkspaceRecord, topicId: string, file: string, before: string | null, content: string) {
    const saved = await this.files.writeContent(workspace, {
      path: join(scratchTopicDirectoryName(topicId), file), content,
      expectedRevision: before === null ? null : revisionFor(Buffer.from(before)),
      ...(before === null ? { exclusive: true as const, createMode: 0o600 } : {})
    })
    if (saved.status === 'conflict') throw new Error(file + ' changed. Review the original before retrying.')
    if (saved.status !== 'written') throw Object.assign(new Error(file + ' write is unconfirmed: ' + saved.message), {
      code: saved.code, ...(saved.status === 'unknown' ? { writeOutcomeUnknown: true } : {})
    })
  }

  async renameTitle(
    workspace: WorkspaceRecord,
    topicId: string,
    title: string
  ): Promise<ScratchTopicSnapshot> {
    const key = `${workspace.id}\0${topicId}`
    const job = Promise.resolve(titleWrites.get(key)).catch(() => {}).then(async () => {
      const snapshot = await this.read(workspace, topicId)
      if (!snapshot) throw new Error('Scratch Topic no longer exists')
      const topicPath = join(snapshot.physicalDirectoryPath!, 'topic.md')
      const content = await readRegularFile(topicPath, WORKSPACE_FILE_MAX_BYTES)
      const replacement = renamedTopicContent(content, title)
      const change = { target: { kind: 'topic', id: JSON.stringify([workspace.id, topicId]) },
        location: { workspaceId: workspace.id, hostId: workspace.hostId, cwd: workspace.path, topicPath }, before: topicCopy(content).title,
        requested: topicCopy(replacement).title, ownerRevision: wikiVersion(content) }
      const apply = async (): Promise<ScratchTopicSnapshot> => {
        await this.saveTopicFile(workspace, topicId, 'topic.md', content, replacement)
        return (await this.read(workspace, topicId))!
      }
      return this.nameAudit ? await this.nameAudit.run([change], apply,
        result => ({ actual: result.title, ownerRevision: wikiVersion(replacement) })) : await apply()
    })
    titleWrites.set(key, job)
    try { return await job }
    finally { if (titleWrites.get(key) === job) titleWrites.delete(key) }
  }

  async setWikiEnabled(workspace: WorkspaceRecord, topicId: string, enabled: boolean): Promise<ScratchTopicSnapshot> {
    return this.updateWiki(workspace, topicId, enabled)
  }

  async resetWiki(workspace: WorkspaceRecord, topicId: string): Promise<ScratchTopicSnapshot> {
    return this.updateWiki(workspace, topicId, 'reset')
  }

  private async updateWiki(workspace: WorkspaceRecord, topicId: string, intent: boolean | 'reset') {
    const snapshot = await this.read(workspace, topicId)
    if (!snapshot) throw new Error('Scratch Topic no longer exists')
    const directory = snapshot.physicalDirectoryPath!
    const state = await readRegularFile(join(directory, SCRATCH_TOPIC_WIKI_STATE_PATH)).catch(error => {
      if (errorCode(error) === 'ENOENT') return null
      throw error
    })
    const enabled = intent === 'reset' || intent
    const desired = JSON.stringify({ enabled }) + '\n'
    if (intent === 'reset') {
      if (!snapshot.wiki) throw new Error('Read the original Wiki before resetting it.')
      await this.saveTopicFile(workspace, topicId, SCRATCH_TOPIC_WIKI_PATH,
        snapshot.wiki.updatedAt === null ? null : snapshot.wiki.content,
        topicId === PMO_TEAMS_TOPIC_ID ? DEFAULT_PMO_TEAMS_TOPIC_WIKI : DEFAULT_TOPIC_WIKI)
    }
    if (state !== desired) {
      try {
        await this.saveTopicFile(workspace, topicId, SCRATCH_TOPIC_WIKI_STATE_PATH, state, desired)
      } catch (error) {
        if (intent !== 'reset') throw error
        throw new Error('Wiki content was reset. Check its enabled setting before retrying. ' + String(error), { cause: error })
      }
    }
    return (await this.read(workspace, topicId))!
  }

  /** Saved behavior is original file context, never Runtime, permission or an existing Session update. */
  private async behaviorContext(directory: string): Promise<{ prompt: string; present: boolean }> {
    try {
      const content = await readRegularFile(join(directory, MOTE_BEHAVIOR_PATH))
      const parsed = parseMoteBehaviorDocument(content)
      return { present: true, prompt: parsed.status === 'valid'
        ? renderAmuxProtocol('topic-context', 'behavior', { file: MOTE_BEHAVIOR_PATH, version: wikiVersion(content), behavior: moteBehaviorIntroduction(parsed.preferences, 'full') })
        : renderAmuxProtocol('topic-context', 'behavior-invalid', { file: MOTE_BEHAVIOR_PATH, diagnostic: parsed.message }) }
    } catch (error) {
      return { present: errorCode(error) !== 'ENOENT', prompt: renderAmuxProtocol('topic-context', 'behavior-missing', { file: MOTE_BEHAVIOR_PATH, diagnostic: error instanceof Error ? error.message : String(error) }) }
    }
  }

  async prepareAgent(workspace: WorkspaceRecord, topicId: string, input: {
    providerId: AgentProviderId
    sessionId: string
    expectedDirectoryPath?: string
  }): Promise<PreparedScratchAgentTopic> {
    const snapshot = await this.ensure(workspace, topicId)
    const absolutePath = snapshot.physicalDirectoryPath!
    if (input.expectedDirectoryPath !== undefined && absolutePath !== input.expectedDirectoryPath)
      throw new Error('The original Topic directory changed. Re-read its location before starting a new conversation.')
    const instructions = await initialFileContext(absolutePath, TOPIC_AGENT_INSTRUCTIONS_PATH)
    const memoryContext = snapshot.kind === 'mote' ? await initialFileContext(absolutePath, MOTE_MEMORY_PATH) : null
    const behaviorContext = snapshot.kind === 'mote' ? await this.behaviorContext(absolutePath) : null
    const diagnostic = [snapshot.readError, snapshot.motePersonalityIssue, snapshot.wikiIssue].filter(Boolean).join('\n')
    const identityPath = join(
      absolutePath,
      '.agents',
      `${input.providerId}.${input.sessionId}.identity.md`
    )
    const identityCreated = await ensureRegularFile(identityPath, identityContent({
      providerId: input.providerId,
      sessionId: input.sessionId,
      directoryPath: absolutePath
    }))
    return {
      snapshot: {
        ...snapshot,
        collaborators: [
          ...snapshot.collaborators,
          ...(!snapshot.collaborators.some((entry) => entry.fileName === identityPath.split(sep).at(-1))
            ? [{
                fileName: identityPath.split(sep).at(-1)!,
                providerId: input.providerId,
                sessionId: input.sessionId
              }]
            : [])
        ]
      },
      absolutePath,
      optionalContext: [
        instructions,
        ...(snapshot.soul ? [optionalFileContext(absolutePath, MOTE_SOUL_PATH, renderAmuxProtocol('topic-context', 'soul', {
          file: MOTE_SOUL_PATH, version: snapshot.soul.version,
          content: moteSoulForBehaviorContext(snapshot.soul.content, behaviorContext?.present ?? false)
        }))] : []),
        ...(behaviorContext ? [optionalFileContext(absolutePath, MOTE_BEHAVIOR_PATH, behaviorContext.prompt)] : []),
        ...(memoryContext ? [{ ...memoryContext, text: renderAmuxProtocol('topic-context', 'memory', {
          mote: topicId, context: memoryContext.text
        }) }] : []),
        ...(snapshot.wiki?.enabled ? [optionalFileContext(absolutePath, SCRATCH_TOPIC_WIKI_PATH,
          renderAmuxProtocol('topic-context', 'wiki', { version: snapshot.wiki.version, content: snapshot.wiki.content }))] : [])
      ],
      prompt: [
        ...(snapshot.kind === 'mote' ? [renderAmuxProtocol('topic-context', 'mote-identity', { mote: topicId, directory: absolutePath })] : []),
        ...(snapshot.kind === 'mote' ? [MOTE_COORDINATION_ROLE] : snapshot.kind === 'topic' ? [TOPIC_KNOWLEDGE_GUIDANCE] : []),
        ...(diagnostic ? [renderAmuxProtocol('topic-context', 'partial', { diagnostic })] : []),
        topicPrompt(absolutePath, snapshot.kind),
        ...(snapshot.wiki?.enabled ? [] : [getAmuxProtocolTemplate('topic-context', snapshot.wiki && !snapshot.wikiIssue ? 'wiki-disabled' : 'wiki-unknown')])
      ].join('\n\n'),
      identityPath,
      identityCreated
    }
  }

  async discardPreparedIdentity(prepared: PreparedScratchAgentTopic): Promise<void> {
    if (!prepared.identityCreated) return
    try {
      await unlink(prepared.identityPath)
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error
    }
  }
}

export * from './mote-directories.js'
export * from './mote-directory-identity.mjs'

export type MoteChatResource = { workspace: ScratchWorkspace; topic: ScratchTopicSnapshot; profileContext?: string }
export interface MoteChatResourcePort {
  read(target: import('@agentmux/core/mote-chat').MoteChatTarget): Promise<MoteChatResource>
  prepare(target: import('@agentmux/core/mote-chat').MoteChatTarget, resource: MoteChatResource, input: { providerId: AgentProviderId; sessionId: string }): Promise<PreparedScratchAgentTopic>
}
export type MoteResourceConfiguration = { workspace: ScratchWorkspace | null; profileContext?: string }
export async function readOriginalMoteConfiguration(path: string): Promise<unknown> {
  if (!isAbsolute(path)) throw new Error('The original absolute Mote configuration path is unavailable.')
  return JSON.parse(await readFile(path, 'utf8'))
}
/**
 * Whether `workspacePath` is exactly one Mote or Topic home of the one local Scratch workspace, as
 * its directory-identity owner confirms it; a retained alias of that home counts. A Provider is
 * pre-trusted only there. A folder nested in a home, a user Project and every other folder keep
 * their native folder-trust prompt. The bare legacy Scratch root is deliberately not a home: it is
 * the general no-Project workspace, and AgentMux cannot vouch for the arbitrary user and Agent
 * folders (clones, drafts, downloads) that live in it.
 */
export async function moteOwnedWorkspaceHome(path: string, workspacePath: string): Promise<boolean> {
  const raw = await readOriginalMoteConfiguration(path) as { workspaces?: unknown }
  const scratch = Array.isArray(raw?.workspaces) ? raw.workspaces.filter((value): value is ScratchWorkspace =>
    !!value && typeof value === 'object' && value.id === SCRATCH_WORKSPACE_ID && value.hostId === 'local' && typeof value.path === 'string') : []
  return scratch.length === 1 && await new ScratchTopics().readForDirectory(scratch[0]!, workspacePath) !== null
}
/**
 * All Mote and Topic home directories this Host creates and owns inside the local Scratch workspace.
 * Only each exact directory is eligible, never its descendants. A targeted launch reads only that
 * original directory identity, so unrelated unreadable homes cannot delay it. Read failures remain
 * unknown to Core; returning an empty list would falsely claim ownership was checked.
 * User Projects and every other folder keep their native folder-trust prompt.
 */
export async function moteOwnedWorkspaceRoots(path: string, workspacePath?: string): Promise<readonly string[]> {
  const raw = await readOriginalMoteConfiguration(path) as { workspaces?: unknown }
  const scratch = Array.isArray(raw?.workspaces) ? raw.workspaces.filter((value): value is ScratchWorkspace =>
    !!value && typeof value === 'object' && (value as { id?: unknown }).id === SCRATCH_WORKSPACE_ID &&
    (value as { hostId?: unknown }).hostId === 'local' && typeof (value as { path?: unknown }).path === 'string') : []
  if (scratch.length > 1) throw new AgentMuxError('The original Scratch directory identity is ambiguous.', 'AGENT_WORKSPACE_TRUST_UNCONFIRMED')
  if (!scratch.length) return []
  const workspace = scratch[0]!
  if (workspacePath !== undefined) {
    const physical = await realpath(workspacePath)
    return await new ScratchTopics().readForDirectory(workspace, physical) ? [physical] : []
  }
  const ids: ScratchStorageIds = await scratchStorageTopicIds(workspace.path)
  const roots: string[] = []
  await Promise.all(ids.map(async topicId => {
    const resolved = await resolveScratchTopicDirectory(workspace.path, topicId)
    if (resolved) roots.push(resolved)
  }))
  return roots
}
/** Read only the original AppConfig launch fields; no registration, mirror or alternate lookup. */
export async function readConfiguredExecutor(path: string, executorId: string): Promise<AgentExecutorConfig> {
  let raw: unknown
  try { raw = await readOriginalMoteConfiguration(path) } catch { throw new AgentMuxError('The original Executor launch configuration is unreadable. Keep its saved settings and conversations.', 'EXECUTOR_CONFIGURATION_UNAVAILABLE') }
  return configuredExecutor(raw, executorId)
}
/** Saved-choice discovery uses the original launch configuration, not launch readiness. */
export async function readConfiguredExecutorChoices(path: string): Promise<Array<{ id: string; name: string; providerId: string }>> {
  const raw = await readOriginalMoteConfiguration(path)
  const executors = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).executors : null
  if (!executors || typeof executors !== 'object' || Array.isArray(executors)) {
    throw new AgentMuxError('The original Executor launch configuration is unconfirmed. Keep its saved settings and conversations.', 'EXECUTOR_CONFIGURATION_UNAVAILABLE')
  }
  return Object.entries(executors).flatMap(([id, value]) => {
    const executor = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
    if (!executor || typeof executor.providerId !== 'string' || !executor.providerId.trim()) {
      process.emitWarning(`Executor ${JSON.stringify(id)} in the original launch configuration has unconfirmed Provider metadata. Other configured choices and healthy Agents remain available.`, { code: 'EXECUTOR_CONFIGURATION_UNAVAILABLE' })
      return []
    }
    // Command/args/env are checked only when this exact Executor is started.
    // An unrelated broken launch must not prevent choosing a healthy Executor.
    return [{ id, name: typeof executor.label === 'string' ? executor.label : id, providerId: executor.providerId }]
  })
}
/** Fresh launch configurations from the original executing Host; no registration write or mirror. */
export async function readConfiguredExecutors(path: string, executorId?: string): Promise<Record<string, AgentExecutorConfig>> {
  let raw: unknown
  try { raw = await readOriginalMoteConfiguration(path) }
  catch { throw new AgentMuxError('The original Host Executor configuration could not be read. Its saved settings and healthy Agents are retained.', 'EXECUTOR_CONFIGURATION_UNAVAILABLE') }
  const values = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).executors : null
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new AgentMuxError(
    'The original Host Executor configuration is unconfirmed. Existing registrations and Agents are retained.', 'EXECUTOR_CONFIGURATION_UNAVAILABLE')
  const ids = executorId === undefined ? Object.keys(values) : Object.hasOwn(values, executorId) ? [executorId] : []
  return Object.fromEntries(ids.map(id => [id, configuredExecutor(raw, id)]))
}
export function configuredExecutor(raw: unknown, executorId: string): AgentExecutorConfig {
  const invalid = (): never => { throw new AgentMuxError('The original Executor launch configuration is unconfirmed. Keep its saved settings and conversations; inspect that exact Executor.', 'EXECUTOR_CONFIGURATION_UNAVAILABLE') }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid()
  const executors = (raw as Record<string, unknown>).executors
  if (!executors || typeof executors !== 'object' || Array.isArray(executors)) return invalid()
  if (!Object.hasOwn(executors, executorId)) throw new AgentMuxError('The saved Executor is unavailable in its original configuration. Keep that choice and restore its original settings; no other Executor was selected.', 'EXECUTOR_UNKNOWN')
  const value = (executors as Record<string, unknown>)[executorId]
  try { return parseAgentExecutorConfig(value, 'configured') } catch { return invalid() }
}
/** Fresh projection of the original file, not a second configuration or a cached AppConfig mirror. */
export async function readMoteResourceConfiguration(path: string, resource: Pick<import('@agentmux/core/mote-chat').MoteChatTarget['expectedResource'], 'workspaceId'>): Promise<MoteResourceConfiguration> {
  const fail = (): never => { throw new AgentMuxError('The original Mote resource configuration is unconfirmed. Retain its files and conversations; restore the original configuration.', 'MOTE_CHAT_TARGET_UNCONFIRMED') }
  let raw: Record<string, unknown>
  try { raw = await readOriginalMoteConfiguration(path) as Record<string, unknown> } catch { return fail() }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.workspaces)) return fail()
  const found = raw.workspaces.filter((value): value is ScratchWorkspace => !!value && typeof value === 'object' && value.id === resource.workspaceId)
  if (found.length !== 1 || typeof found[0]!.path !== 'string' || typeof found[0]!.hostId !== 'string') return fail()
  const { configuredProfileAgentContext } = await import('./context/human/profile.js')
  const context = configuredProfileAgentContext(raw.profile)
  return { workspace: { id: found[0]!.id, hostId: found[0]!.hostId, path: found[0]!.path }, ...(context ? { profileContext: context } : {}) }
}
/** The same original graph, MOTE files and directory witnesses serve Desktop and Headless. */
export function createMoteChatResources(options: {
  configuration(resource: import('@agentmux/core/mote-chat').MoteChatTarget['expectedResource']): Promise<MoteResourceConfiguration>
  catalog(target: import('@agentmux/core/mote-chat').MoteChatTarget): Promise<Pick<import('@agentmux/core/control').AgentMuxSpaceCatalog, 'spaces' | 'zones' | 'bindings'> | null>
  topics?: Pick<ScratchTopics, 'readForDirectory' | 'read' | 'prepareAgent'>
}): MoteChatResourcePort {
  const topics = options.topics ?? new ScratchTopics()
  const fail = (): never => { throw new AgentMuxError('The exact original Mote resource is unconfirmed. Retain its files, conversations and saved route; refresh the original resource.', 'MOTE_CHAT_TARGET_UNCONFIRMED') }
  async function read(target: import('@agentmux/core/mote-chat').MoteChatTarget): Promise<MoteChatResource> {
    const [configuration, catalog] = await Promise.all([options.configuration(target.expectedResource), options.catalog(target)])
    const spaces = catalog?.spaces.filter(space => space.spaceId === target.spaceId), zones = catalog?.zones.filter(zone => zone.zoneId === target.zoneId)
    const mote = spaces?.length === 1 ? spaces[0] : null, zone = zones?.length === 1 ? zones[0] : null, workspace = configuration.workspace
    if (!mote || mote.kind !== 'mote' || !zone || zone.kind !== 'home' || !workspace || workspace.id !== SCRATCH_WORKSPACE_ID || workspace.hostId !== 'local' ||
      workspace.hostId !== target.expectedResource.hostId || workspace.path !== target.expectedResource.workspacePath || mote.hostId !== workspace.hostId ||
      zone.hostId !== workspace.hostId || zone.workspaceId !== workspace.id || zone.zoneId !== homeZoneId(mote.spaceId) || !mote.directoryPath || !zone.directoryPath ||
      !catalog?.bindings.some(binding => binding.spaceId === mote.spaceId && binding.zoneId === zone.zoneId)) return fail()
    const fact = await topics.readForDirectory(workspace, mote.directoryPath)
    if (!fact || fact.id !== mote.topicId || !fact.identityDirectoryPath || directoryIdentity(workspace.hostId, fact.identityDirectoryPath) !== mote.spaceId ||
      !fact.physicalDirectoryPath || !fact.confirmedDirectoryPaths?.includes(mote.directoryPath) || !fact.confirmedDirectoryPaths.includes(zone.directoryPath)) return fail()
    const topic = await topics.read(workspace, fact.id)
    if (!topic || topic.kind !== 'mote' || topic.identityDirectoryPath !== fact.identityDirectoryPath || topic.physicalDirectoryPath !== fact.physicalDirectoryPath) return fail()
    return { workspace, topic, ...(configuration.profileContext ? { profileContext: configuration.profileContext } : {}) }
  }
  return { read, prepare: async (target, original, input) => {
    const current = await read(target)
    if (current.topic.id !== original.topic.id || current.topic.identityDirectoryPath !== original.topic.identityDirectoryPath || current.topic.physicalDirectoryPath !== original.topic.physicalDirectoryPath ||
      JSON.stringify(current.topic.quickMode) !== JSON.stringify(original.topic.quickMode)) return fail()
    const prepared = await topics.prepareAgent(current.workspace, current.topic.id, input)
    if (prepared.snapshot.kind !== 'mote' || prepared.snapshot.id !== original.topic.id || prepared.absolutePath !== original.topic.physicalDirectoryPath ||
      prepared.snapshot.identityDirectoryPath !== original.topic.identityDirectoryPath) return fail()
    return prepared
  } }
}

export * from './mote-directory-maintenance.mjs'
