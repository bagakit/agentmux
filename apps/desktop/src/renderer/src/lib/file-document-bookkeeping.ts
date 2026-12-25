import { hasFileDocumentConsumer } from './file-document-consumers'
import { api } from './api'
import type { AppState } from '../store'
import { mainFileReaderMatches } from './file-source-workspace'
import { fileViewReadSource } from './file-view-path'
import { isScratchWorkspaceId, type AppConfig } from '../../../shared/contracts'
import { scratchTopicIdFromDirectoryName } from '@agentmux/host/mote-model'
import { workspaceFileFormat } from '@agentmux/editor-extensions/catalog'
import { isPathWithinSubtree } from './workspace-paths'
import {
  documentKey,
  titleWorkbenchSurface,
  workbenchSurfaces,
  type FileWorkbenchSurface,
  type WorkbenchTab,
  fileDocumentKey,
  fileDocumentWorkspace
} from './workbench-tabs'

/**
 * 开启中的文件文档的簿记（bookkeeping）——从 store 的 persist 闭包里拆出来的一整簇。
 *
 * 这些 Map 与 helper 本就是一件事的不同侧面：一份「当前打开的文件文档」在其生命周期里，Main 侧有一个
 * observer 子进程、renderer 侧有读/写/删/改名多条异步路径在并发跑。它们靠同一套纪律互相咬合：
 *   - 都以 `documentKey(workspaceId, path)` 为键（`regionDiffRequestIds` 例外，按 regionId 键——一个
 *     Region 同时只显示一个文件）；
 *   - `fileDocumentLifetimes` / `documentLifetime` / `advanceDocumentLifetime`：文档「代」计数。关一个
 *     文档面就 advance 一次，任何在途异步结果回来时先比对代号，代变了就丢弃——防止旧文档的读/写落到
 *     新文档上；
 *   - `fileReadRequestIds` + `fileReadInFlightCounts`：单调递增的读请求 id 做去抖，配合在途计数做去重；
 *   - `fileInvalidationSequences`：外部改动（observer 报文件变了）时递增，让在途的读知道自己已过期；
 *   - `fileSaveTails` + `workspaceFileMutationTails` + `withWorkspaceFileMutation` + `transferFileSaveTail`：
 *     写入/改名/删除的尾链（tail-chaining），保证同一文件、同一子树的写与结构性变更串行不交错；
 *   - `openFileRefs` / `disposeClosedFileOwners` / `disposeObserversForRemovedWorkspaces`：按当前打开的
 *     文件面枚举，回收不再被任何 Tab 引用（或所在 Workspace 已被删除）的 observer 子进程。
 *
 * 这些簿记只活在进程内。关闭动作从原工作面和 File 绑定快照计算监听是否还有消费者，
 * Main 继续持有实际监听句柄。
 */

const fileDocumentLifetimes = new Map<string, number>()
export const fileReadRequestIds = new Map<string, number>()
export const fileReadInFlightCounts = new Map<string, number>()
export const fileInvalidationSequences = new Map<string, number>()
export const fileSaveTails = new Map<string, Promise<void>>()
const admittedFileSaves = new Set<string>()
/** Queued tails may wait for the very mutation projecting a result. Only admitted work is busy. */
export const hasAdmittedFileSave = (key: string): boolean => admittedFileSaves.has(key)
export async function withAdmittedFileSaves<T>(keys: readonly string[], work: () => Promise<T>): Promise<T> {
  keys.forEach(key => admittedFileSaves.add(key))
  try { return await work() }
  finally { keys.forEach(key => admittedFileSaves.delete(key)) }
}
const workspaceFileMutationTails = new Map<string, Promise<void>>()
function mutationQueueKey(workspaceId: string, directory?: string | null): string {
  return directory ? documentKey(workspaceId, directory) : workspaceId
}
export function fileMutationTail(workspaceId: string, directory?: string | null): Promise<void> {
  return workspaceFileMutationTails.get(mutationQueueKey(workspaceId, directory)) ?? Promise.resolve()
}
// Shared data verdicts: a document, a directory, or a failed read; no UI activation permission.
export const fileOpenRequests = new Map<string, Promise<boolean | 'directory' | 'missing'>>()

export function fileSurface(tab: WorkbenchTab | undefined, regionId?: string): FileWorkbenchSurface | null {
  if (!tab) return null
  const surface = regionId ? tab.regions[regionId] : titleWorkbenchSurface(tab)
  return surface?.kind === 'file' ? surface : null
}

export function isScratchTopicDocument(surface: FileWorkbenchSurface): boolean {
  const segments = surface.path.split('/').filter(Boolean)
  const directoryName = segments.at(-2)
  const fileName = segments.at(-1)
  return isScratchWorkspaceId(surface.workspaceId) &&
    fileName === 'topic.md' &&
    scratchTopicIdFromDirectoryName(directoryName ?? '') !== null
}

type FileObservationState = Pick<AppState, 'tabs' | 'documents' | 'sourceFilesInputs' | 'config'>

// A read may acquire the shared Main observation before it has a visible document.
const pendingFileObservations = new Map<string, Map<string, symbol>>()

function endPendingObservation(nativeKey: string, documentKey: string, claim?: symbol): boolean {
  const readers = pendingFileObservations.get(nativeKey)
  if (!readers || claim && readers.get(documentKey) !== claim) return false
  const removed = readers.delete(documentKey)
  if (!readers.size) pendingFileObservations.delete(nativeKey)
  return removed
}

export function beginFileObservation(workspaceId: string, path: string, key: string) {
  const nativeKey = documentKey(workspaceId, path)
  const claim = Symbol()
  const readers = pendingFileObservations.get(nativeKey) ?? new Map<string, symbol>()
  readers.set(key, claim)
  pendingFileObservations.set(nativeKey, readers)
  return {
    observation: (async () => await api.files.observe(workspaceId, path, true))(),
    finish(state?: FileObservationState) {
      if (!endPendingObservation(nativeKey, key, claim) || !state) return
      if (!hasNativeFileObservationConsumer(state, nativeKey, key)) return api.files.unobserve(workspaceId, path)
    }
  }
}

function openFileRefs(state: FileObservationState, nativeKey?: string) {
  const workspaces = new Map(state.config?.workspaces.map(workspace => [workspace.id, workspace]))
  const refs = new Map<string, { surface: FileWorkbenchSurface; native: boolean }>()
  for (const tab of Object.values(state.tabs)) for (const surface of workbenchSurfaces(tab)) {
    if (surface.kind !== 'file' || nativeKey && documentKey(surface.workspaceId, surface.path) !== nativeKey) continue
    const key = fileDocumentKey(surface)
    if (refs.get(key)?.native) continue
    const workspace = workspaces.get(surface.workspaceId)
    const source = fileViewReadSource(state, tab.id, surface)
    const native = Boolean(workspace && mainFileReaderMatches(surface.workspaceId, workspace, surface.path, source, surface.documentScope))
    refs.set(key, { surface, native })
  }
  return refs
}

function hasNativeFileObservationConsumer(state: FileObservationState, nativeKey: string, except?: string): boolean {
  if (pendingFileObservations.has(nativeKey) || hasFileDocumentConsumer(nativeKey)) return true
  return [...openFileRefs(state, nativeKey)].some(([key, ref]) => key !== except && ref.native)
}

export function fileObservationConsumers(state: FileObservationState, workspaceId: string, path: string) {
  const key = documentKey(workspaceId, path)
  const refs = openFileRefs(state, key)
  return {
    document: refs.has(key) || fileOpenRequests.has(key),
    native: pendingFileObservations.has(key) || [...refs.values()].some(ref => ref.native)
  }
}

/** A restored View of a cached document skips file loading. Reattach its
 * native observation on the first reader, whether opened here or elsewhere. */
export function reconcileFileViewOwners(previous: AppState, next: AppState, origin?: 'close'): void {
  if (previous.tabs === next.tabs) return
  const changedFiles = (from: AppState, to: AppState) => Object.values(from.tabs).filter(tab => {
    const other = to.tabs[tab.id]
    return other !== tab && workbenchSurfaces(tab).some(surface =>
      surface.kind === 'file' && other?.regions[surface.regionId] !== surface)
  })
  // Only the close acknowledgement settles owners after checking the draft.
  // Independent changes during a reservation still release their own readers.
  const leaving = origin === 'close' ? [] : changedFiles(previous, next)
  if (leaving.length) void disposeClosedFileOwners({ ...previous, tabs: Object.fromEntries(leaving.map(tab => [tab.id, tab])) }, next)
    .catch(error => next.reportError(error))

  const entering = changedFiles(next, previous)
  if (!entering.length) return
  const observed = new Set<string>()
  for (const { surface, native } of openFileRefs(previous).values())
    if (native) observed.add(documentKey(surface.workspaceId, surface.path))
  const tabs = Object.fromEntries(entering.map(tab => [tab.id, tab]))
  for (const [key, { surface, native }] of openFileRefs({ ...next, tabs })) {
    // A retained draft can outlive a rename to a read-only format. Only its
    // preview owns the bytes, even when this is the first restored View.
    if (!native || !next.documents[key] || !workspaceFileFormat(surface.path).sourceEditable) continue
    const { workspaceId, path } = surface, nativeKey = documentKey(workspaceId, path)
    if (observed.has(nativeKey) || pendingFileObservations.has(nativeKey) || hasFileDocumentConsumer(nativeKey)) continue
    observed.add(nativeKey)
    const watcher = beginFileObservation(workspaceId, path, key)
    void watcher.observation.then(() => next.refreshDocument(fileDocumentWorkspace(surface), path))
      .finally(() => watcher.finish()).catch(error => next.reportError(error))
  }
}

export async function disposeClosedFileOwners(previous: FileObservationState, next: FileObservationState): Promise<void> {
  const nextRefs = openFileRefs(next)
  const liveNativeReaders = new Set<string>()
  for (const { surface, native } of nextRefs.values()) {
    if (native) liveNativeReaders.add(documentKey(surface.workspaceId, surface.path))
  }
  const releases = new Map<string, FileWorkbenchSurface>()
  for (const [key, { surface, native }] of openFileRefs(previous)) {
    if (nextRefs.has(key) || hasFileDocumentConsumer(key)) continue
    // The last View can leave while its document is still saving. Release
    // its watcher now, but let that document consume its own write receipt.
    if (!next.documents[key] || !fileSaveTails.has(key)) advanceDocumentLifetime(key)
    const nativeKey = documentKey(surface.workspaceId, surface.path)
    const pending = endPendingObservation(nativeKey, key)
    if ((native || pending) && !liveNativeReaders.has(nativeKey) && !hasFileDocumentConsumer(nativeKey)) releases.set(nativeKey, surface)
  }
  await Promise.all([...releases].flatMap(([key, surface]) => pendingFileObservations.has(key)
    ? [] : [api.files.unobserve(surface.workspaceId, surface.path)]))
}

/** Removed Workspaces can leave File Regions open. Release their original Main observation once per resource. */
export function disposeObserversForRemovedWorkspaces(state: FileObservationState, config: AppConfig): void {
  const live = new Set(config.workspaces.map(workspace => workspace.id))
  const releases = new Map<string, FileWorkbenchSurface>()
  for (const [key, { surface, native }] of openFileRefs(state)) {
    if (live.has(surface.workspaceId)) continue
    advanceDocumentLifetime(key)
    const nativeKey = documentKey(surface.workspaceId, surface.path)
    const pending = endPendingObservation(nativeKey, key)
    if (native || pending) releases.set(nativeKey, surface)
  }
  for (const { workspaceId, path } of releases.values()) void api.files.unobserve(workspaceId, path).catch(() => undefined)
}

export async function withWorkspaceFileMutation<T>(
  workspaceId: string,
  path: string,
  operation: () => Promise<T>,
  objectDirectory?: string | null,
  sourceWorkspaceId?: string
): Promise<T> {
  const ownerKey = mutationQueueKey(workspaceId, objectDirectory)
  const previousMutation = workspaceFileMutationTails.get(ownerKey) ?? Promise.resolve()
  let releaseMutation!: () => void
  const mutation = new Promise<void>((resolve) => { releaseMutation = resolve })
  const tail = previousMutation.catch(() => {}).then(async () => await mutation)
  workspaceFileMutationTails.set(ownerKey, tail)
  const prefix = `${workspaceId}\0`
  const sourcePrefix = sourceWorkspaceId === undefined ? undefined : sourceWorkspaceId + '\0'
  const saves = [...fileSaveTails.entries()].flatMap(([key, save]) => (
    key.startsWith(prefix) && isPathWithinSubtree(key.slice(prefix.length), path) ||
      sourcePrefix && key.startsWith(sourcePrefix) && isPathWithinSubtree(key.slice(sourcePrefix.length), path) ? [save] : []
  ))
  try {
    await previousMutation.catch(() => {})
    await Promise.all(saves.map(async (save) => await save.catch(() => {})))
    return await operation()
  } finally {
    releaseMutation()
    await tail
    if (workspaceFileMutationTails.get(ownerKey) === tail) {
      workspaceFileMutationTails.delete(ownerKey)
    }
  }
}

export function transferFileSaveTail(workspaceId: string, path: string, nextPath: string): void {
  const key = documentKey(workspaceId, path)
  const tail = fileSaveTails.get(key)
  if (!tail) return
  const nextKey = documentKey(workspaceId, nextPath)
  const previous = fileSaveTails.get(nextKey) ?? Promise.resolve()
  const transferred = Promise.all([previous.catch(() => {}), tail.catch(() => {})]).then(() => {})
  if (fileSaveTails.get(key) === tail) fileSaveTails.delete(key)
  fileSaveTails.set(nextKey, transferred)
  void transferred.finally(() => {
    if (fileSaveTails.get(nextKey) === transferred) fileSaveTails.delete(nextKey)
  })
}

export function documentLifetime(key: string): number {
  return fileDocumentLifetimes.get(key) ?? 0
}

export function advanceDocumentLifetime(key: string): number {
  // A new document lifetime must not join the previous lifetime’s pending read.
  fileOpenRequests.delete(key)
  const lifetime = documentLifetime(key) + 1
  fileDocumentLifetimes.set(key, lifetime)
  fileReadRequestIds.set(key, (fileReadRequestIds.get(key) ?? 0) + 1)
  return lifetime
}

// Monotonic per-Region request id so a slow diff cannot overwrite a newer one (the same request-id
// discipline useGitStatus uses). Keyed by regionId — a Region shows exactly one file at a time.
export const regionDiffRequestIds = new Map<string, symbol>()
