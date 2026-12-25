import { createHash } from 'node:crypto'
import { access, constants, lstat, opendir, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { AgentMuxError } from '../errors.js'
import { NativeJsonlHistoryReader } from '../native-jsonl-history-reader.js'
import { observeRecoveryFileRevision, recoveryFileRevision } from '../storage-snapshot.js'
import type { AgentNativeSessionCatalog, AgentOriginalSessionProbe, AgentProviderNativeSessionListContext } from '../types.js'

function nativeChild(root: string, path: string): string | undefined {
  const child = relative(root, path)
  return child && !isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`) ? child : undefined
}

/** The configured root may itself be an alias. Redirects below it cannot prove
 * a missing original. The retained locator may use the alias or the physical root. */
async function originalLocation(path: string, roots: readonly string[], signal: AbortSignal) {
  if (!isAbsolute(path) || resolve(path) !== path) return
  for (const root of roots) {
    signal.throwIfAborted()
    let physical: string
    try { physical = await realpath(root) } catch { continue }
    const child = nativeChild(root, path) ?? nativeChild(physical, path)
    if (child) return { path: join(physical, child), root, physical }
  }
}

/** Only the leaf lookup can establish absence. A missing mount, replaced parent,
 * unreadable file or redirected ancestor leaves the retained location unconfirmed. */
export async function checkOriginalNativeFile(locator: string, roots: readonly string[], signal: AbortSignal): Promise<AgentOriginalSessionProbe> {
  const location = await originalLocation(locator, roots, signal)
  if (!location) return 'unconfirmed'
  const { path, root, physical } = location
  const parent = dirname(path)
  signal.throwIfAborted()
  if (await realpath(parent) !== parent) return 'unconfirmed'
  const before = await lstat(parent, { bigint: true })
  if (!before.isDirectory()) return 'unconfirmed'
  await access(parent, constants.R_OK | constants.X_OK)
  signal.throwIfAborted()
  let leaf
  try { leaf = await lstat(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (leaf) {
    if (!leaf.isFile()) return 'unconfirmed'
    await access(path, constants.R_OK)
  }
  // A compressed sibling is only a lead. Never open it, follow symlinks or
  // let a failed sibling probe erase a trustworthy result for the original.
  let gzip = false
  if (!leaf) {
    signal.throwIfAborted()
    const sibling = path + '.gz'
    try {
      if ((await lstat(sibling)).isFile()) {
        await access(sibling, constants.R_OK)
        gzip = true
      }
    } catch { /* optional sibling unavailable */ }
  }
  signal.throwIfAborted()
  const after = await lstat(parent, { bigint: true })
  if (before.dev !== after.dev || before.ino !== after.ino || before.ctimeNs !== after.ctimeNs ||
      await realpath(parent) !== parent || await realpath(root) !== physical) return 'unconfirmed'
  return leaf ? 'path-present' : gzip ? 'not-found-with-gzip-sibling' : 'not-found'
}

export function nativeCatalogIssue(error: unknown): AgentNativeSessionCatalog['issues'][number] {
  return { code: error instanceof AgentMuxError ? error.code : (error as NodeJS.ErrnoException)?.code ?? 'AGENT_NATIVE_SESSION_DISCOVERY_FAILED',
    message: error instanceof Error ? error.message : 'Native conversation metadata could not be read.' }
}

/** Related source count controls IO; a failed entry does not erase other persisted conversations. */
export async function* nativeCatalogFiles(root: string, context: AgentProviderNativeSessionListContext,
  issues: AgentNativeSessionCatalog['issues'], accepts: (name: string) => boolean): AsyncGenerator<string> {
  context.signal.throwIfAborted()
  let directory
  try { directory = await opendir(root) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') issues.push(nativeCatalogIssue(error))
    return
  }
  for await (const entry of directory) {
    context.signal.throwIfAborted()
    const path = join(root, entry.name)
    if (entry.isDirectory()) yield* nativeCatalogFiles(path, context, issues, accepts)
    else if (entry.isFile() && accepts(entry.name)) yield path
  }
}

type TranscriptIdentity = { id: string; cwd: string; createdAt: number }
type IdentityRead = { version: string; value: TranscriptIdentity; revision: string; updatedAt: number }
export type NativeIdentityObservation = {
  providerId: string; path: string; prior?: IdentityRead; current?: IdentityRead
  staged?: { file: string; version: string | undefined }
}
// The private symbol follows the Provider's in-process context through both checks.
// Ordinary catalog, resume and wire calls cannot inject an observation by field name.
export const nativeIdentityObservation = Symbol('native-recovery-identity')

async function readerVersion(path: string, reader: NativeJsonlHistoryReader) {
  try {
    const held = await reader.observedFileVersion()
    return held && await observeRecoveryFileRevision(path, held)
  } catch { return undefined }
}

/** Only the backup's original transcript qualifies. List and Resume have no such observation. */
export async function readNativeCatalogFile(providerId: string, path: string,
  context: AgentProviderNativeSessionListContext & { [nativeIdentityObservation]?: NativeIdentityObservation },
  read: (reader: NativeJsonlHistoryReader) => Promise<TranscriptIdentity | null>) {
  const scope = context[nativeIdentityObservation]
  if (!scope || scope.providerId !== providerId || scope.path !== path)
    return readCatalogMetadata(providerId, path, context, read)
  const before = scope.current?.version
  const saved = scope.current ?? scope.prior
  let metadata: { value: TranscriptIdentity | null; revision: string; updatedAt: number }
  if (saved && await recoveryFileRevision(path).catch(() => undefined) === saved.version) {
    context.signal.throwIfAborted()
    scope.current = saved
    metadata = saved
  } else {
    delete scope.current
    let version: string | undefined
    metadata = await readCatalogMetadata(providerId, path, context, async reader => {
      const initial = await readerVersion(path, reader)
      const value = await read(reader)
      if (initial && value && await readerVersion(path, reader) === initial) version = initial
      return value
    })
    if (version && metadata.value) {
      const { id, cwd, createdAt } = metadata.value
      scope.current = { ...metadata, value: { id, cwd, createdAt }, version }
    }
  }
  // A live transcript may advance on both sides of the cut, or temporarily
  // belong to another Session. Use the same Provider parser on the private
  // snapshot only if neither observation proves which bytes were captured.
  const staged = scope.staged
  if (staged && metadata.value && !(staged.version && (staged.version === before || staged.version === scope.current?.version))) {
    const selected = await readCatalogMetadata(providerId, staged.file, context, read).catch(error => {
      context.signal.throwIfAborted()
      if (!(error instanceof AgentMuxError)) throw error
      throw new AgentMuxError('The captured transcript could not be qualified.', 'RECOVERY_NATIVE_COHORT_CHANGED', error.code)
    })
    if (!selected.value || selected.value.id !== metadata.value.id || selected.value.cwd !== metadata.value.cwd)
      throw new AgentMuxError('The captured transcript belongs to another original source.', 'RECOVERY_NATIVE_COHORT_CHANGED')
  }
  return metadata
}

async function readCatalogMetadata(providerId: string, path: string,
  context: AgentProviderNativeSessionListContext,
  read: (reader: NativeJsonlHistoryReader) => Promise<TranscriptIdentity | null>) {
  const before = await lstat(path)
  if (!before.isFile()) throw new AgentMuxError('Native conversation metadata must be an original regular file.', 'INVALID_AGENT_NATIVE_RESUME_SOURCE')
  const revision = (metadata: typeof before): string => createHash('sha256')
    .update(JSON.stringify([metadata.dev, metadata.ino, metadata.birthtimeMs])).digest('hex')
  const reader = await NativeJsonlHistoryReader.open({ source: { providerId, nativeSessionId: 'catalog-metadata' },
    transcriptPath: path, command: '', args: [], env: context.env, workspacePath: context.workspacePath ?? '', limit: 1, signal: context.signal })
  try {
    const value = await read(reader)
    await reader.verifyUnchanged()
    const after = await lstat(path)
    if (!after.isFile() || revision(before) !== revision(after)) {
      throw new AgentMuxError('The original native conversation file changed. Refresh its exact source.', 'AGENT_NATIVE_RESUME_SOURCE_CHANGED')
    }
    return { value, revision: revision(before), updatedAt: after.mtimeMs }
  } finally { await reader.close() }
}

/** A selected UI locator grants no authority to read a file outside this Provider's actual roots. */
export async function assertNativeCatalogPath(path: string, roots: readonly string[]): Promise<void> {
  if (!isAbsolute(path) || await realpath(path) !== path || !(await stat(path)).isFile()) {
    throw new AgentMuxError('Native resume source is not an original Provider file. Refresh native conversations.', 'INVALID_AGENT_NATIVE_RESUME_SOURCE')
  }
  let contained = false
  for (const root of roots) {
    let actualRoot: string
    try { actualRoot = await realpath(root) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    if (nativeChild(actualRoot, path)) contained = true
  }
  if (!contained) throw new AgentMuxError('Native resume source belongs to another Provider storage location.', 'INVALID_AGENT_NATIVE_RESUME_SOURCE')
}
