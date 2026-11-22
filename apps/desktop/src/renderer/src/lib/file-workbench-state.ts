import { isNoteMarkdownPath, readNoteMarkdownHeader } from '@agentmux/core/note-format'
import { fileDocumentConsumerKeys, hasFileDocumentConsumer } from './file-document-consumers'
import { hasOriginalSourceFileSurface, type OriginalSpaceSelectionState } from './original-space-navigation'
import { mintObjectId } from '@agentmux/core/object-id'
import type { FileDocument, WorkspaceFileReadResult, WorkspaceSshFileTarget } from '../../../shared/contracts'
import { activateTab, addTab, addTabOccurrence, groupIds, type WorkspaceLayout } from '@agentmux/layout'
import {
  createWorkbenchTab,
  availableWorkbenchTabIdentity,
  addWorkbenchRegion,
  focusWorkbenchTabRegion,
  documentKey,
  fileTabId,
  initialWorkbenchRegionId,
  removeWorkbenchRegion,
  removeTabsFromLayouts,
  replaceWorkbenchRegion,
  tabGroupForTab,
  titleWorkbenchSurface,
  workbenchSurfaces,
  type FileWorkbenchSurface,
  type WorkbenchTab,
  type WorkbenchSurface,
  fileDocumentKey, fileDocumentWorkspace
} from './workbench-tabs'
import { isPathWithinSubtree, remapPathWithinSubtree } from './workspace-paths'
import {
  deleteFileExplorerViewPaths,
  renameFileExplorerViewPaths,
  type FileExplorerViewState
} from './file-explorer-selection'

export type FileWorkbenchState = {
  tabs: Record<string, WorkbenchTab>
  documents: Record<string, FileDocument>
  /** Alternate user drafts remain reachable independently of disk observations. */
  retainedDocumentDrafts?: Record<string, FileDocument[]>
  dirtyDocuments: Record<string, boolean>
  documentGenerations: Record<string, number>
  documentObservationGenerations: Record<string, number>
  documentIssues: Record<string, FileDocumentIssue | undefined>
  savingDocuments: Record<string, boolean>
  layouts: Record<string, WorkspaceLayout>
  lastActiveFileByWorkspace: Record<string, string | undefined>
  fileExplorerStates: Record<string, FileExplorerViewState | undefined>
}

export type FileDocumentIssue =
  | { kind: 'changed'; observed: FileDocument; noteMerge?: { baseContent: string; proposedContent: string; reason: string; observedIsDraft?: true; earlierInput?: true }; operationIssue?: { kind: 'write-unknown' | 'write-error' | 'read-error'; code: string; message: string } }
  | { kind: 'binary'; revision: string; byteLength: number; sshTarget?: WorkspaceSshFileTarget }
  | { kind: 'deleted' }
  | { kind: 'read-error'; code: string; message: string; sshTarget?: WorkspaceSshFileTarget }
  | { kind: 'write-error'; code: string; message: string }
  | { kind: 'write-unknown'; code: string; message: string; attempted: { content: string; expectedRevision: string | null; generation: number; resource: { hostId: string; path: string }; source?: FileDocument['readSource'] }; checkMessage?: string }

/** The current buffer cannot be reconstructed from a confirmed current disk body.
 * This is retention/discard input, never dirty state or permission to write. */
export function hasRecoverableFileBuffer(document: FileDocument | undefined, issue: FileDocumentIssue | undefined): boolean {
  // Overwrite of a formerly clean deleted file can end in write-unknown/error;
  // replacing that diagnostic cannot revoke custody of its existing body.
  return Boolean(document && (issue || document.noteEditing?.shareCleanupIssue))
}

/** A write receipt has no same-opened-FD read source for the replacement inode. */
export function withoutFileReadIdentity(document: FileDocument): FileDocument {
  const { readIdentity: _previousRead, ...kept } = document
  return kept
}

export type FileRenameProjectionCollision = {
  owner: 'tab' | 'document' | 'region'
  path: string
}

/**
 * Bump a Workspace's file-tree invalidation counter.
 *
 * The tree keys its cache on this number, so **every** seam that writes a file into a Workspace has
 * to advance it or the new file simply is not in the tree until some unrelated write happens to bump
 * it. That failure is silent — the file is on disk and the tree is confidently stale — which is why
 * this is a function rather than the increment written out at each call site: a sixth writer that
 * forgets it should be a missing call, not a missing line nobody notices.
 *
 * It returns just the one slice so a caller can spread it into whatever else that action reduces.
 */
export function bumpWorkspaceFileRevision(
  revisions: Record<string, number>,
  workspaceId: string
): Record<string, number> {
  return { ...revisions, [workspaceId]: (revisions[workspaceId] ?? 0) + 1 }
}

function withoutIssue(
  issues: FileWorkbenchState['documentIssues'],
  key: string
): FileWorkbenchState['documentIssues'] {
  if (!issues[key]) return issues
  const next = { ...issues }
  delete next[key]
  return next
}

/** Same-call owner facts; false from openFile remains the existing navigation verdict. */
export type FileOpenResult = {
  placement: { status: 'created' | 'reused' | 'none' | 'unconfirmed'; tabId: string | null; regionId: string | null }
  data: { kind: 'text' | 'media-preview' | 'binary-preview' | 'not-file' | 'failed' | 'unconfirmed'; reason: string | null }
  navigation: 'background' | 'applied' | 'cancelled' | 'unconfirmed'
}

export type FileOpenPlacement = {
  displayWorkspaceId: string
  space: { spaceId: string; zoneId: string }
  resource: { hostId: string; path: string }
  projection?: import('./workbench-projection').WorkbenchProjection
  reference?: import('./workbench-projection').WorkbenchProjectionSelection
  /** Consume this exact empty Launcher; repeat reads may reuse the same File Region. */
  launcher?: { tabId: string; regionId: string }
  /** Insert beside this exact Region, or reuse the same resource in this Tab. */
  split?: { tabId: string; regionId: string; direction: 'left' | 'right' | 'up' | 'down' }
  focus?: boolean
  inputPolicy?: 'preserve' | 'target'
  fileOnly?: boolean
  /** The Files result the user chose, carried independently of its display placement. */
  candidateSource?: import('./source-files-workbench').SourceFilesInput | undefined
  /** An explicit link resolves from its originating editor's captured Source. */
  fileSource?: NonNullable<FileDocument['readSource']>
  documentScope?: string
  expectedNoteId?: string
  /** Lets this navigation consumer handle an exact missing-file receipt. */
  onMissing?: () => void
  /** Intended object/occurrence, including background creation; only focus grants navigation. */
  selection?: import('@agentmux/core').AgentMuxDesktopSpaceSelection
  onResult?: (result: FileOpenResult) => void
}

/** Current original-owner fact for this commit; never written back to the retained Tab. */
export type ConfirmedExistingFileSpace = { tabId: string; space: FileOpenPlacement['space'] }

export function matchesFileDocument(surface: WorkbenchSurface | undefined, workspaceId: string, path: string, documentScope?: string): surface is FileWorkbenchSurface {
  return surface?.kind === 'file' && surface.workspaceId === workspaceId && surface.path === path && surface.documentScope === documentScope
}

/** File creation consumes its original Launcher without touching siblings or making a substitute Tab. */
export function fileOpenLauncherMatches(
  state: Pick<FileWorkbenchState, 'tabs' | 'layouts'>, workspaceId: string, path: string,
  groupId: string | undefined, placement: FileOpenPlacement
): boolean {
  if (!placement.launcher) return true
  const tab = state.tabs[placement.launcher.tabId], surface = tab?.regions[placement.launcher.regionId]
  const layout = state.layouts[placement.displayWorkspaceId]
  return Boolean(tab && tab.workspaceId === workspaceId && (!tab.space || tab.space.zoneId === placement.space.zoneId) &&
    layout && groupId && groupIds(layout.root).includes(groupId) && layout.groups.some(group => group.id === groupId && group.tabOrder.includes(tab.id)) &&
    (surface?.kind === 'launcher' && surface.workspaceId === workspaceId || matchesFileDocument(surface, workspaceId, path, placement.documentScope)))
}

/** A split is bound to the original resource, Zone and display occurrence. */
export function fileOpenSplitMatches(
  state: Pick<FileWorkbenchState, 'tabs' | 'layouts'>, workspaceId: string,
  groupId: string | undefined, placement: FileOpenPlacement, confirmedExistingSpace?: ConfirmedExistingFileSpace
): boolean {
  if (!placement.split) return true
  const tab = state.tabs[placement.split.tabId], layout = state.layouts[placement.displayWorkspaceId]
  const space = tab?.space ?? (confirmedExistingSpace?.tabId === tab?.id ? confirmedExistingSpace?.space : undefined)
  return Boolean(tab && tab.workspaceId === workspaceId && space?.zoneId === placement.space.zoneId &&
    space.spaceId === placement.space.spaceId && tab.regions[placement.split.regionId] &&
    layout && groupId && groupIds(layout.root).includes(groupId) &&
    layout.groups.some(group => group.id === groupId && group.tabOrder.includes(tab.id)))
}

/** An existing File Region is an exact address, not an instruction to create another Tab. */
export function fileOpenReferenceMatches(
  state: Pick<FileWorkbenchState, 'tabs' | 'layouts'>, workspaceId: string, path: string,
  groupId: string | undefined, placement: FileOpenPlacement
): boolean {
  const reference = placement.reference
  if (!reference) return true
  const tab = state.tabs[reference.tabId], surface = tab?.regions[reference.regionId]
  const layout = state.layouts[reference.displayWorkspaceId]
  const group = layout?.groups.find(item => item.id === reference.groupId)
  if (reference.displayWorkspaceId !== placement.displayWorkspaceId || reference.groupId !== groupId ||
    !group?.tabOrder.includes(reference.tabId) || !layout || !groupIds(layout.root).includes(reference.groupId) ||
    surface?.kind !== 'file' || surface.workspaceId !== workspaceId || surface.path !== path ||
    tab?.space?.zoneId !== placement.space.zoneId || tab.space.spaceId !== placement.space.spaceId) return false
  const projection = placement.projection
  if (!projection) return true
  return projection.displayWorkspaceId === reference.displayWorkspaceId && (projection.entity.kind === 'zone'
    ? projection.entity.zoneId === tab.space.zoneId : projection.entity.kind === 'tab'
      ? projection.entity.tabId === reference.tabId : projection.entity.regionId === reference.regionId)
}


/** Reuse the original File, including an unplaced owner or one promoted out of its initial Tab. */
export function findFileWorkbenchSurface(state: Pick<FileWorkbenchState, 'tabs' | 'layouts'>, workspaceId: string, path: string,
  context?: { displayWorkspaceId?: string; space?: { spaceId: string; zoneId: string }; selection?: { topicId: string | null }; documentScope?: string }) {
  const layout = state.layouts[context?.displayWorkspaceId ?? workspaceId]
  const ordered = [...(layout?.groups.flatMap(group => group.tabOrder) ?? []),
    ...Object.values(state.layouts).flatMap(item => item.groups.flatMap(group => group.tabOrder))]
  const ids = [...new Set([fileTabId(workspaceId, path), ...ordered, ...Object.keys(state.tabs)])]
  for (const id of ids) {
    const tab = state.tabs[id]
    if (!tab || context?.space && tab.space &&
      (tab.space.spaceId !== context.space.spaceId || tab.space.zoneId !== context.space.zoneId)) continue
    // A retained file in another Topic keeps its original entity and shared Document.
    // A requested display context must not borrow that unrelated occurrence.
    if (!tab.space && context?.selection?.topicId && tab.topicId !== context.selection.topicId) continue
    const surface = workbenchSurfaces(tab).find(surface => matchesFileDocument(surface, workspaceId, path, context?.documentScope))
    if (surface) return { tab, surface }
  }
  return undefined
}

/** Read existing entity facts before deriving an identity for a genuinely new File. */
export function fileWorkbenchIdentity(state: Pick<FileWorkbenchState, 'tabs' | 'layouts'>, workspaceId: string, path: string,
  context?: { displayWorkspaceId?: string; space?: { spaceId: string; zoneId: string }; selection?: { topicId: string | null }; documentScope?: string }): { tabId: string; regionId: string } {
  const original = findFileWorkbenchSurface(state, workspaceId, path, context)
  if (original) return { tabId: original.tab.id, regionId: original.surface.regionId }
  return availableWorkbenchTabIdentity(state.tabs, incarnation => fileTabId(workspaceId, path, incarnation))
}

/** Place every format through the same durable File surface; content is a separate fact. */
export function reduceFileSurfaceOpened(
  state: FileWorkbenchState,
  workspaceId: string,
  path: string,
  preferredTabGroupId?: string,
  topicId?: string,
  placement?: FileOpenPlacement,
  confirmedExistingSpace?: ConfirmedExistingFileSpace
): FileWorkbenchState {
  const displayId = placement?.displayWorkspaceId ?? workspaceId
  const layout = state.layouts[displayId]
  if (!layout) return state
  const file = { kind: 'file' as const, workspaceId, path, ...(placement?.documentScope ? { documentScope: placement.documentScope } : {}) }
  if (placement?.split) {
    if (!fileOpenSplitMatches(state, workspaceId, preferredTabGroupId, placement, confirmedExistingSpace)) throw new Error('The original resource or Region is unavailable. No substitute Tab was created.')
    const tab = state.tabs[placement.split.tabId]!
    const existing = workbenchSurfaces(tab).find(surface => matchesFileDocument(surface, workspaceId, path, placement.documentScope))
    const opened = existing ? focusWorkbenchTabRegion(tab, existing.regionId) : addWorkbenchRegion(tab, placement.split.regionId, placement.split.direction,
      { ...file, regionId: mintObjectId() })
    const retained = placement.projection || placement.focus === false
      ? { ...opened, layout: { ...opened.layout, activeRegionId: tab.layout.activeRegionId } } : opened
    return { ...state, tabs: { ...state.tabs, [tab.id]: retained },
      layouts: placement.projection || placement.focus === false ? state.layouts : { ...state.layouts, [displayId]: activateTab(layout, preferredTabGroupId!, tab.id) } }
  }
  if (placement?.launcher) {
    if (!fileOpenLauncherMatches(state, workspaceId, path, preferredTabGroupId, placement)) throw new Error('The original Note pane is unavailable; its file is kept and no substitute was created.')
    const { tabId, regionId } = placement.launcher, tab = state.tabs[tabId]!
    const placed = tab.regions[regionId]?.kind === 'file' ? tab : replaceWorkbenchRegion(tab, regionId, { ...file, regionId })
    return { ...state, tabs: { ...state.tabs, [tabId]: placed },
      layouts: placement.projection || placement.focus === false ? state.layouts : { ...state.layouts, [displayId]: activateTab(layout, preferredTabGroupId!, tabId) } }
  }
  if (placement?.reference) {
    if (!fileOpenReferenceMatches(state, workspaceId, path, preferredTabGroupId, placement)) throw new Error('The original File Region reference is unconfirmed; no substitute Tab was created.')
    if (placement.projection || placement.focus === false) return state
    const reference = placement.reference, tab = state.tabs[reference.tabId]!
    return { ...state,
      tabs: { ...state.tabs, [tab.id]: { ...tab, layout: { ...tab.layout, activeRegionId: reference.regionId } } },
      lastActiveFileByWorkspace: { ...state.lastActiveFileByWorkspace, [workspaceId]: path },
      layouts: { ...state.layouts, [displayId]: activateTab(layout, reference.groupId, reference.tabId) } }
  }
  const original = findFileWorkbenchSurface(state, workspaceId, path, placement)
  const { tabId } = fileWorkbenchIdentity(state, workspaceId, path, placement)
  const existingTabGroupId = tabGroupForTab(layout, tabId)
  const targetTabGroupId = placement ? preferredTabGroupId : existingTabGroupId ?? preferredTabGroupId ?? layout.activeGroupId
  if (!targetTabGroupId) return state
  const existingTab = state.tabs[tabId]
  const existingFile = existingTab && workbenchSurfaces(existingTab).some(surface => matchesFileDocument(surface, workspaceId, path, placement?.documentScope))
  const existingSpace = existingTab?.space ?? (confirmedExistingSpace?.tabId === existingTab?.id ? confirmedExistingSpace?.space : undefined)
  if (placement && existingTab && (existingSpace?.zoneId !== placement.space.zoneId || existingSpace.spaceId !== placement.space.spaceId)) throw new Error('The existing file Tab has another Zone context; its original placement is retained.')
  const placedTab = original ? focusWorkbenchTabRegion(original.tab, original.surface.regionId)
    : existingFile ? existingTab! : existingTab ? addWorkbenchRegion(existingTab, existingTab.layout.activeRegionId, 'right', {
      ...file,
      regionId: existingTab.regions[initialWorkbenchRegionId(tabId)] ? mintObjectId() : initialWorkbenchRegionId(tabId)
    }) : (() => {
    const surface: FileWorkbenchSurface = {
      regionId: initialWorkbenchRegionId(tabId),
      ...file
    }
    const createdTab = createWorkbenchTab(tabId, surface)
    return { ...createdTab, ...(topicId ? { topicId } : {}), ...(placement ? { space: placement.space } : {}) }
  })()
  const tab = existingTab && placedTab.layout.activeRegionId !== existingTab.layout.activeRegionId && (placement?.projection || placement?.focus === false)
    ? { ...placedTab, layout: { ...placedTab.layout, activeRegionId: existingTab.layout.activeRegionId } } : placedTab
  return {
    ...state,
    tabs: state.tabs[tab.id] === tab ? state.tabs : { ...state.tabs, [tab.id]: tab },
    lastActiveFileByWorkspace: placement?.projection || placement?.focus === false ? state.lastActiveFileByWorkspace : { ...state.lastActiveFileByWorkspace, [workspaceId]: path },
    layouts: {
      ...state.layouts,
      [displayId]: placement ? (() => {
        const placed = addTabOccurrence(layout, targetTabGroupId, tabId)
        if (!placed) throw new Error('The exact file display Group is unavailable.')
        return placement.projection || placement.focus === false ? placed : activateTab(placed, targetTabGroupId, tabId)
      })() : existingTabGroupId
        ? activateTab(layout, targetTabGroupId, tabId)
        : addTab(layout, targetTabGroupId, tabId)
    }
  }
}

export function reduceFileOpened(
  state: FileWorkbenchState, workspaceId: string, path: string, document: FileDocument,
  preferredTabGroupId?: string, topicId?: string, placement?: FileOpenPlacement,
  confirmedExistingSpace?: ConfirmedExistingFileSpace
): FileWorkbenchState {
  const opened = reduceFileSurfaceOpened(state, workspaceId, path, preferredTabGroupId, topicId, placement, confirmedExistingSpace)
  if (opened === state && !placement?.reference) return state
  const reference = placement?.reference
  const surface = reference && state.tabs[reference.tabId]?.regions[reference.regionId]
  const key = surface?.kind === 'file' ? fileDocumentKey(surface) : documentKey(placement?.documentScope ?? workspaceId, path)
  const alreadyOpen = Boolean(state.documents[key])
  if (alreadyOpen) return opened
  return {
    ...opened,
    documents: { ...state.documents, [key]: alreadyOpen ? state.documents[key]! : document },
    documentGenerations: { ...state.documentGenerations, [key]: state.documentGenerations[key] ?? 0 },
    documentObservationGenerations: { ...state.documentObservationGenerations, [key]: state.documentObservationGenerations[key] ?? 0 },
    documentIssues: alreadyOpen ? state.documentIssues : withoutIssue(state.documentIssues, key)
  }
}

/**
 * Attach a document to a file surface that is already on the board.
 *
 * `reduceFileOpened` answers "the user opened this file", so it also activates the Tab and sets the
 * Workspace's last-active file — correct for a click, wrong for a surface that is merely coming back
 * on screen. A restored file Region already sits exactly where the user left it and only lacks its
 * content; activating it would reorder the board (with many restored Tabs, the last one loaded would
 * win the active slot) and rewrite last-active to a file nobody chose.
 *
 * So this writes the document keys and nothing else. It requires the Tab to exist: a document with no
 * surface behind it is unreachable state, and creating the surface here would duplicate the one act
 * `reduceFileOpened` owns.
 *
 * Existing mixed Tabs and restored File Regions keep their exact identity. Content attachment
 * follows the same Region facts as persistence and observation, without choosing a canonical Tab.
 */
export function reduceDocumentAttached(
  state: FileWorkbenchState,
  workspaceId: string,
  path: string,
  document: FileDocument
): FileWorkbenchState {
  const key = documentKey(workspaceId, path)
  if (state.documents[key]) return state
  if (!hasFileDocumentConsumer(key) && !hasOriginalSourceFileSurface(state as unknown as OriginalSpaceSelectionState, workspaceId, path) && !Object.values(state.tabs).some(tab => workbenchSurfaces(tab).some(surface =>
    surface.kind === 'file' && fileDocumentWorkspace(surface) === workspaceId && surface.path === path))) return state
  return {
    ...state,
    documents: { ...state.documents, [key]: document },
    documentGenerations: { ...state.documentGenerations, [key]: state.documentGenerations[key] ?? 0 },
    documentObservationGenerations: {
      ...state.documentObservationGenerations,
      [key]: state.documentObservationGenerations[key] ?? 0
    },
    documentIssues: withoutIssue(state.documentIssues, key)
  }
}

/**
 * Record why a persisted file surface could not be loaded, for a surface that has no document yet.
 *
 * `reduceDocumentRead` owns this for an OPEN document and returns state unchanged when there is none
 * (`!current`), which is exactly the restore case: the surface is on the board, the document never
 * loaded. Without somewhere to put the reason, `EditorPane` can only fall back to its generic
 * unavailable state, so "this file was deleted while you were away" and "reading it failed" look
 * identical — and the pane has no way to know it should stop retrying.
 *
 * The issue kinds are the existing ones, deliberately: a file deleted while the app was closed is the
 * same fact as one deleted while open, and it should reach the same failure state (which already
 * offers Reveal, falling back to the nearest surviving ancestor) rather than a second, restore-only one.
 *
 * The same actual File surfaces as successful attachment own the failure, including mixed and promoted Tabs.
 */
export function reduceDocumentLoadFailed(
  state: FileWorkbenchState,
  workspaceId: string,
  path: string,
  issue: FileDocumentIssue
): FileWorkbenchState {
  const key = documentKey(workspaceId, path)
  if (state.documents[key]) return state
  if (!hasFileDocumentConsumer(key) && !hasOriginalSourceFileSurface(state as unknown as OriginalSpaceSelectionState, workspaceId, path) && !Object.values(state.tabs).some(tab => workbenchSurfaces(tab).some(surface =>
    surface.kind === 'file' && fileDocumentWorkspace(surface) === workspaceId && surface.path === path))) return state
  return { ...state, documentIssues: { ...state.documentIssues, [key]: issue } }
}

export function reduceDocumentContent(
  state: FileWorkbenchState,
  tabId: string,
  content: string,
  regionId?: string
): FileWorkbenchState {
  const tab = state.tabs[tabId]
  if (!tab) return state
  const surface = regionId ? tab.regions[regionId] : titleWorkbenchSurface(tab)
  if (surface?.kind !== 'file') return state
  return reduceFileDocumentContent(state, fileDocumentWorkspace(surface), surface.path, content)
}

/** Exact resource input, shared by ordinary File Regions and embedded file presentations. */
export function reduceFileDocumentContent(state: FileWorkbenchState, workspaceId: string, path: string, content: string): FileWorkbenchState {
  const key = documentKey(workspaceId, path)
  const current = state.documents[key]
  if (!current || current.content === content) return state
  const noteEditing = isNoteMarkdownPath(path) && !state.dirtyDocuments[key]
    ? { ...current.noteEditing, baseline: { content: current.content, revision: current.revision } } : current.noteEditing
  return {
    ...state,
    documents: { ...state.documents, [key]: { ...current, content, ...(noteEditing ? { noteEditing } : {}) } },
    dirtyDocuments: { ...state.dirtyDocuments, [key]: true },
    documentGenerations: {
      ...state.documentGenerations,
      [key]: (state.documentGenerations[key] ?? 0) + 1
    },
    documentIssues: state.documentIssues[key]?.kind === 'write-error'
      ? withoutIssue(state.documentIssues, key)
      : state.documentIssues
  }
}

export function reduceDocumentWritten(
  state: FileWorkbenchState,
  workspaceId: string,
  path: string,
  savedGeneration: number,
  revision: string,
  expectedRevision: string | null = revision,
  savedObservationGeneration = 0,
  savedContent?: string,
  noteWriteAttribution?: FileDocument['noteWriteAttribution'],
  noteProvenance?: FileDocument['noteProvenance']
): FileWorkbenchState {
  const key = documentKey(workspaceId, path)
  const document = state.documents[key]
  if (!document) return state
  const issue = state.documentIssues[key]
  const observedConflictIsSavedRevision = issue?.kind === 'changed' && issue.observed.revision === revision
  const observedConflictWasCaptured =
    (state.documentObservationGenerations[key] ?? 0) === savedObservationGeneration && (
      (issue?.kind === 'changed' && issue.observed.revision === expectedRevision) ||
      (issue?.kind === 'deleted' && expectedRevision === null)
    )
  const clearsIssue = issue?.kind === 'write-error' || issue?.kind === 'write-unknown' || observedConflictIsSavedRevision || observedConflictWasCaptured
  const hasNewerDiskConflict =
    (issue?.kind === 'changed' && !clearsIssue) ||
    (issue?.kind === 'deleted' && !clearsIssue)
  return {
    ...state,
    documents: { ...state.documents, [key]: { ...withoutFileReadIdentity(document), revision, noteWriteAttribution: noteWriteAttribution ?? document.noteWriteAttribution,
      ...(noteProvenance ? { noteProvenance } : {}),
      ...(savedContent !== undefined && (state.documentGenerations[key] ?? 0) === savedGeneration && !hasNewerDiskConflict ? { content: savedContent } : {}) } },
    dirtyDocuments: {
      ...state.dirtyDocuments,
      [key]: (state.documentGenerations[key] ?? 0) !== savedGeneration || hasNewerDiskConflict
    },
    documentIssues: clearsIssue ? withoutIssue(state.documentIssues, key) : state.documentIssues,
    savingDocuments: { ...state.savingDocuments, [key]: false }
  }
}

export function reduceDocumentRead(
  state: FileWorkbenchState,
  workspaceId: string,
  path: string,
  result: WorkspaceFileReadResult,
  checkedWrite?: Extract<FileDocumentIssue, { kind: 'write-unknown' }>
): FileWorkbenchState {
  const key = documentKey(workspaceId, path)
  const current = state.documents[key]
  if (!current) return state
  const documentObservationGenerations = {
    ...state.documentObservationGenerations,
    [key]: (state.documentObservationGenerations[key] ?? 0) + 1
  }
  const unknown = state.documentIssues[key]
  if (unknown?.kind === 'write-unknown') {
    // A read begun before the missing receipt cannot settle that write.
    if (unknown !== checkedWrite) return state
    if (current.noteEditing?.attempt) return { ...state, documentObservationGenerations,
      documentIssues: { ...state.documentIssues, [key]: { ...unknown,
        checkMessage: result.status === 'error' ? result.message : 'The current file was observed. This original Note operation still needs its durable history receipt; matching bytes do not prove it committed.' } } }
    if (result.status === 'read' && result.document.content === unknown.attempted.content) {
      const settled = reduceDocumentWritten({ ...state, documentObservationGenerations }, workspaceId, path,
        unknown.attempted.generation, result.document.revision, unknown.attempted.expectedRevision, 0, undefined, undefined, result.document.noteProvenance)
      return settled.documentIssues[key]?.kind === 'write-unknown' ? settled : reduceDocumentRead(settled, workspaceId, path, result)
    }
    if (result.status === 'read' && result.document.revision === unknown.attempted.expectedRevision) {
      return { ...state, documentObservationGenerations, documentIssues: withoutIssue(state.documentIssues, key) }
    }
    if (result.status === 'read') return {
      ...state, documentObservationGenerations,
      documentIssues: { ...state.documentIssues, [key]: { kind: 'changed', observed: result.document } }
    }
    if (result.status === 'deleted') return {
      ...state, documentObservationGenerations, documentIssues: { ...state.documentIssues, [key]: { kind: 'deleted' } }
    }
    return { ...state, documentObservationGenerations, documentIssues: { ...state.documentIssues, [key]: {
      ...unknown, checkMessage: result.status === 'error' ? result.message
        : result.status === 'binary' ? 'The file now contains binary bytes.' : 'The original path is now a directory.'
    } } }
  }
  if (result.status === 'deleted') return {
    ...state,
    documentObservationGenerations,
    documentIssues: { ...state.documentIssues, [key]: { kind: 'deleted' } }
  }
  // An open file replaced on disk by a directory can no longer be read as a document. There is no
  // dedicated issue kind and inventing one buys nothing here, so surface it through the read-error
  // channel. openFile intercepts a directory before a document is ever created, so this only guards
  // the refresh of an already-open document.
  if (result.status === 'directory') return {
    ...state,
    documentObservationGenerations,
    documentIssues: {
      ...state.documentIssues,
      [key]: { kind: 'read-error', code: 'WORKSPACE_PATH_IS_DIRECTORY', message: 'Workspace path is now a directory' }
    }
  }
  if (result.status === 'error') return {
    ...state,
    documentObservationGenerations,
    documentIssues: { ...state.documentIssues, [key]: { kind: 'read-error', code: result.code, message: result.message } }
  }
  if (result.status === 'binary') return {
    ...state,
    documentObservationGenerations,
    documentIssues: { ...state.documentIssues, [key]: {
      kind: 'read-error', code: 'WORKSPACE_FILE_BECAME_BINARY',
      message: 'The file on disk is binary. The existing text buffer is preserved.'
    } }
  }
  // A recovered observation is not approval to discard a buffer whose prior
  // saved body was unavailable. Reload explicitly adopts this observed body.
  if (hasRecoverableFileBuffer(current, unknown) && result.document.revision !== current.revision && result.document.content !== current.content) return {
    ...state, documentObservationGenerations,
    documentIssues: { ...state.documentIssues, [key]: { kind: 'changed', observed: result.document } }
  }
  if (result.document.revision === current.revision) {
    const issue = state.documentIssues[key]
    const clearsIssue = issue?.kind === 'changed' || issue?.kind === 'deleted' || issue?.kind === 'read-error'
    const matchesCurrentContent = result.document.content === current.content
    const sameSourceBaseline = Boolean(current.readSource && result.document.readSource && JSON.stringify(current.readSource) === JSON.stringify(result.document.readSource))
    return {
      ...state,
      documentObservationGenerations,
      ...(matchesCurrentContent
        ? { dirtyDocuments: { ...state.dirtyDocuments, [key]: false },
          documents: { ...state.documents, [key]: { ...withoutFileReadIdentity(current),
            ...(result.document.readSource ? { readSource: result.document.readSource } : {}),
            ...(result.document.legacyMainNote ? { legacyMainNote: result.document.legacyMainNote } : {}),
            ...(result.document.readIdentity ? { readIdentity: result.document.readIdentity } : {}),
            ...(result.document.noteProvenance ? { noteProvenance: result.document.noteProvenance,
            // A read may reconcile an existing write receipt, but cannot invent one.
            ...(current.noteWriteAttribution?.status === 'unconfirmed' && result.document.noteProvenance.status === 'recorded'
              ? { noteWriteAttribution: { status: 'recorded' as const } } : {}) } : {}) } } }
        : sameSourceBaseline ? { documents: { ...state.documents, [key]: { ...withoutFileReadIdentity(current),
          ...(result.document.readIdentity ? { readIdentity: result.document.readIdentity } : {}) } } } : {}),
      ...(clearsIssue ? { documentIssues: withoutIssue(state.documentIssues, key) } : {})
    }
  }
  if (state.dirtyDocuments[key]) return {
    ...state,
    documentObservationGenerations,
    documentIssues: { ...state.documentIssues, [key]: { kind: 'changed', observed: result.document } }
  }
  return {
    ...state,
    documentObservationGenerations,
    documents: { ...state.documents, [key]: { ...result.document, ...(current.recallLocation ? { recallLocation: current.recallLocation } : {}), ...(result.document.legacyMainNote ?? current.legacyMainNote ? { legacyMainNote: result.document.legacyMainNote ?? current.legacyMainNote } : {}), ...(current.noteConversion ? { noteConversion: current.noteConversion } : {}),
      ...(current.noteEditing?.receipt ? { noteEditing: { receipt: current.noteEditing.receipt } } : {}) } },
    dirtyDocuments: { ...state.dirtyDocuments, [key]: false },
    documentGenerations: { ...state.documentGenerations, [key]: (state.documentGenerations[key] ?? 0) + 1 },
    documentIssues: withoutIssue(state.documentIssues, key)
  }
}

export function reduceDocumentReloaded(state: FileWorkbenchState, workspaceId: string, path: string, document: FileDocument): FileWorkbenchState {
  const key = documentKey(workspaceId, path)
  if (!state.documents[key]) return state
  return {
    ...state,
    ...(state.dirtyDocuments[key] ? { retainedDocumentDrafts: { ...state.retainedDocumentDrafts,
      [key]: [...state.retainedDocumentDrafts?.[key] ?? [], state.documents[key]!] } } : {}),
    documents: { ...state.documents, [key]: { ...document, ...(state.documents[key]?.recallLocation ? { recallLocation: state.documents[key]!.recallLocation } : {}), ...(state.documents[key]?.noteConversion ? { noteConversion: state.documents[key]!.noteConversion } : {}), ...(state.documents[key]?.noteEditing?.share || state.documents[key]?.noteEditing?.shareUndo ? { noteEditing: { ...document.noteEditing,
      ...(state.documents[key]?.noteEditing?.share ? { share: state.documents[key]!.noteEditing!.share } : {}), ...(state.documents[key]?.noteEditing?.shareUndo ? { shareUndo: state.documents[key]!.noteEditing!.shareUndo } : {}) } } : {}) } },
    dirtyDocuments: { ...state.dirtyDocuments, [key]: false },
    documentGenerations: { ...state.documentGenerations, [key]: (state.documentGenerations[key] ?? 0) + 1 },
    documentIssues: withoutIssue(state.documentIssues, key)
  }
}

export function reduceDocumentSaving(state: FileWorkbenchState, workspaceId: string, path: string, saving: boolean): FileWorkbenchState {
  const key = documentKey(workspaceId, path)
  return {
    ...state,
    savingDocuments: { ...state.savingDocuments, [key]: saving },
    ...(saving && state.documentIssues[key]?.kind === 'write-error'
      ? { documentIssues: withoutIssue(state.documentIssues, key) }
      : {})
  }
}

export function reduceDocumentWriteError(state: FileWorkbenchState, workspaceId: string, path: string, code: string, message: string): FileWorkbenchState {
  const key = documentKey(workspaceId, path)
  return {
    ...state,
    savingDocuments: { ...state.savingDocuments, [key]: false },
    documentIssues: { ...state.documentIssues, [key]: preserveNoteInputConflict(state.documents[key], state.documentIssues[key], { kind: 'write-error', code, message }) }
  }
}

/** A failed/unknown transport cannot hide an independently unresolved three-way editor conflict. */
export function preserveNoteInputConflict(document: FileDocument | undefined, current: FileDocumentIssue | undefined, next: FileDocumentIssue): FileDocumentIssue {
  return document?.noteEditing?.input?.phase === 'conflict' && current?.kind === 'changed' &&
    (next.kind === 'write-unknown' || next.kind === 'write-error' || next.kind === 'read-error')
    ? { ...current, operationIssue: { kind: next.kind, code: next.code, message: next.message } } : next
}

export function reconcileWorkbenchFileProjection(
  state: FileWorkbenchState,
  topology: Pick<FileWorkbenchState, 'tabs' | 'layouts'>,
  retainedDocumentKeys?: ReadonlySet<string>
): FileWorkbenchState {
  const documents = { ...state.documents }
  const dirtyDocuments = { ...state.dirtyDocuments }
  const documentGenerations = { ...state.documentGenerations }
  const documentObservationGenerations = { ...state.documentObservationGenerations }
  const documentIssues = { ...state.documentIssues }
  const savingDocuments = { ...state.savingDocuments }
  const openDocumentKeys = new Set(Object.values(topology.tabs).flatMap((tab) => (
    workbenchSurfaces(tab).flatMap((surface) => (
      surface.kind === 'file' ? [fileDocumentKey(surface)] : []
    ))
  )))
  for (const key of fileDocumentConsumerKeys()) openDocumentKeys.add(key)
  for (const key of retainedDocumentKeys ?? []) openDocumentKeys.add(key)
  for (const [key, document] of Object.entries(documents)) if (document.noteEditing?.share || document.noteEditing?.shareUndo) openDocumentKeys.add(key)
  // Only File occurrences removed by this close carry its discard intent.
  // Consumer/cache cleanup cannot discard a draft already retained without a View.
  const removedDocumentKeys = new Set<string>()
  if (state.tabs !== topology.tabs) for (const tab of Object.values(state.tabs)) {
    if (topology.tabs[tab.id] === tab) continue
    for (const surface of workbenchSurfaces(tab)) if (surface.kind === 'file') {
      const key = fileDocumentKey(surface)
      if (!openDocumentKeys.has(key)) removedDocumentKeys.add(key)
    }
  }
  for (const key of Object.keys(documents)) {
    if (!dirtyDocuments[key] && !hasRecoverableFileBuffer(documents[key], documentIssues[key])) continue
    if (!removedDocumentKeys.has(key)) { openDocumentKeys.add(key); continue }
    // A hidden/removed include cannot discard an unsaved shared-file draft.
    const header = readNoteMarkdownHeader(documents[key]!.content)
    if (header?.status === 'valid' && header.kind === 'shared-block') openDocumentKeys.add(key)
  }
  for (const key of Object.keys(documents)) {
    if (!openDocumentKeys.has(key)) delete documents[key]
  }
  for (const key of Object.keys(dirtyDocuments)) {
    if (!openDocumentKeys.has(key)) delete dirtyDocuments[key]
  }
  for (const collection of [documentGenerations, documentObservationGenerations, documentIssues, savingDocuments]) {
    for (const key of Object.keys(collection)) {
      if (!openDocumentKeys.has(key)) delete collection[key]
    }
  }
  return {
    ...state,
    tabs: topology.tabs,
    layouts: topology.layouts,
    documents,
    dirtyDocuments,
    documentGenerations,
    documentObservationGenerations,
    documentIssues,
    savingDocuments,
    lastActiveFileByWorkspace: Object.fromEntries(Object.entries(
      state.lastActiveFileByWorkspace
    ).map(([workspaceId, path]) => [
      workspaceId,
      path && openDocumentKeys.has(documentKey(workspaceId, path)) ? path : undefined
    ]))
  }
}

export function reduceFileRename(
  state: FileWorkbenchState,
  workspaceId: string,
  path: string,
  nextPath: string
): FileWorkbenchState {
  const affectedTabs = Object.values(state.tabs).flatMap((tab) => {
    const surfaces = workbenchSurfaces(tab).filter((surface): surface is FileWorkbenchSurface => (
      surface.kind === 'file' &&
      fileDocumentWorkspace(surface) === workspaceId &&
      isPathWithinSubtree(surface.path, path)
    ))
    return surfaces.length > 0 ? [{ tab, surfaces }] : []
  })
  // Renaming the file changes its resource path, never its durable Tab or Region identity.
  const tabs = { ...state.tabs }
  const documents = { ...state.documents }
  const dirtyDocuments = { ...state.dirtyDocuments }
  const documentGenerations = { ...state.documentGenerations }
  const documentObservationGenerations = { ...state.documentObservationGenerations }
  const documentIssues = { ...state.documentIssues }
  const retainedDocumentDrafts = { ...state.retainedDocumentDrafts }
  const savingDocuments = { ...state.savingDocuments }
  for (const { tab, surfaces } of affectedTabs) {
    tabs[tab.id] = {
      ...tab,
      regions: Object.fromEntries(Object.entries(tab.regions).map(([regionId, surface]) => [
        regionId,
        surfaces.includes(surface as FileWorkbenchSurface)
          ? {
              ...surface,
              path: remapPathWithinSubtree((surface as FileWorkbenchSurface).path, path, nextPath)
            }
          : surface
      ]))
    }
  }
  const documentPrefix = `${workspaceId}\0`
  for (const [key, document] of Object.entries(state.documents)) {
    if (!key.startsWith(documentPrefix)) continue
    const documentPath = key.slice(documentPrefix.length)
    if (!isPathWithinSubtree(documentPath, path)) continue
    const renamedPath = remapPathWithinSubtree(documentPath, path, nextPath)
    delete documents[key]
    documents[documentKey(workspaceId, renamedPath)] = { ...document, path: renamedPath }
  }
  for (const [key, dirty] of Object.entries(state.dirtyDocuments)) {
    if (!key.startsWith(documentPrefix)) continue
    const documentPath = key.slice(documentPrefix.length)
    if (!isPathWithinSubtree(documentPath, path)) continue
    delete dirtyDocuments[key]
    dirtyDocuments[documentKey(workspaceId, remapPathWithinSubtree(documentPath, path, nextPath))] = dirty
  }
  for (const collection of [documentGenerations, documentObservationGenerations]) {
    for (const [key, value] of Object.entries(collection)) {
      if (!key.startsWith(documentPrefix)) continue
      const documentPath = key.slice(documentPrefix.length)
      if (!isPathWithinSubtree(documentPath, path)) continue
      delete collection[key]
      collection[documentKey(workspaceId, remapPathWithinSubtree(documentPath, path, nextPath))] = value
    }
  }
  for (const [key, issue] of Object.entries(documentIssues)) {
    if (!key.startsWith(documentPrefix)) continue
    const documentPath = key.slice(documentPrefix.length)
    if (!isPathWithinSubtree(documentPath, path)) continue
    const renamedPath = remapPathWithinSubtree(documentPath, path, nextPath)
    delete documentIssues[key]
    documentIssues[documentKey(workspaceId, renamedPath)] = issue?.kind === 'changed'
      ? {
          ...issue,
          observed: {
            ...issue.observed,
            path: remapPathWithinSubtree(issue.observed.path, path, nextPath)
          }
        }
      : issue
  }
  for (const [key, drafts] of Object.entries(state.retainedDocumentDrafts ?? {})) {
    if (!key.startsWith(documentPrefix)) continue
    const documentPath = key.slice(documentPrefix.length)
    if (!isPathWithinSubtree(documentPath, path)) continue
    const renamedPath = remapPathWithinSubtree(documentPath, path, nextPath)
    delete retainedDocumentDrafts[key]
    retainedDocumentDrafts[documentKey(workspaceId, renamedPath)] = drafts.map(draft => ({ ...draft, path: renamedPath }))
  }
  for (const key of Object.keys(savingDocuments)) {
    if (!key.startsWith(documentPrefix)) continue
    const documentPath = key.slice(documentPrefix.length)
    if (!isPathWithinSubtree(documentPath, path)) continue
    delete savingDocuments[key]
    savingDocuments[documentKey(workspaceId, remapPathWithinSubtree(documentPath, path, nextPath))] = false
  }
  return {
    tabs,
    documents,
    dirtyDocuments,
    documentGenerations,
    documentObservationGenerations,
    documentIssues,
    retainedDocumentDrafts,
    savingDocuments,
    layouts: state.layouts,
    lastActiveFileByWorkspace: {
      ...state.lastActiveFileByWorkspace,
      [workspaceId]: state.lastActiveFileByWorkspace[workspaceId]
        ? remapPathWithinSubtree(state.lastActiveFileByWorkspace[workspaceId], path, nextPath)
        : undefined
    },
    fileExplorerStates: state.fileExplorerStates[workspaceId]
      ? {
          ...state.fileExplorerStates,
          [workspaceId]: renameFileExplorerViewPaths(state.fileExplorerStates[workspaceId], path, nextPath)
        }
      : state.fileExplorerStates
  }
}

export function findFileRenameProjectionCollision(
  state: FileWorkbenchState,
  workspaceId: string,
  path: string,
  nextPath: string
): FileRenameProjectionCollision | null {
  const tabs = Object.values(state.tabs)
  const affectedTitleTabs = tabs.flatMap((tab) => {
    const titleSurface = titleWorkbenchSurface(tab)
    return (
      titleSurface.kind !== 'file' ||
      titleSurface.workspaceId !== workspaceId ||
      !isPathWithinSubtree(titleSurface.path, path)
    ) ? [] : [{ tab, titleSurface }]
  })
  const affectedTabIds = new Set(affectedTitleTabs.map(({ tab }) => tab.id))
  for (const { titleSurface } of affectedTitleTabs) {
    const renamedPath = remapPathWithinSubtree(titleSurface.path, path, nextPath)
    if (tabs.some(tab => !affectedTabIds.has(tab.id) && workbenchSurfaces(tab).some(surface =>
      surface.kind === 'file' && fileDocumentWorkspace(surface) === workspaceId && surface.path === renamedPath))) {
      return { owner: 'tab', path: renamedPath }
    }
  }

  const sourceDocumentKeys = new Set<string>()
  const documentPrefix = `${workspaceId}\0`
  const documentCollections = [
    state.documents,
    state.dirtyDocuments,
    state.documentGenerations,
    state.documentObservationGenerations,
    state.documentIssues,
    state.savingDocuments
  ]
  for (const collection of documentCollections) {
    for (const key of Object.keys(collection)) {
      if (!key.startsWith(documentPrefix)) continue
      const documentPath = key.slice(documentPrefix.length)
      if (isPathWithinSubtree(documentPath, path)) sourceDocumentKeys.add(key)
    }
  }
  for (const key of sourceDocumentKeys) {
    const documentPath = key.slice(documentPrefix.length)
    const renamedPath = remapPathWithinSubtree(documentPath, path, nextPath)
    const nextKey = documentKey(workspaceId, renamedPath)
    if (documentCollections.some((collection) => nextKey in collection) && !sourceDocumentKeys.has(nextKey)) {
      return { owner: 'document', path: renamedPath }
    }
  }

  const affectedRegions = new Set<string>()
  const occupiedRegions = new Map<string, string>()
  for (const tab of Object.values(state.tabs)) {
    for (const surface of workbenchSurfaces(tab)) {
      if (surface.kind !== 'file' || fileDocumentWorkspace(surface) !== workspaceId) continue
      const regionOwner = `${tab.id}\0${surface.regionId}`
      if (isPathWithinSubtree(surface.path, path)) {
        affectedRegions.add(regionOwner)
      } else {
        occupiedRegions.set(surface.path, regionOwner)
      }
    }
  }
  for (const tab of Object.values(state.tabs)) {
    for (const surface of workbenchSurfaces(tab)) {
      if (surface.kind !== 'file' || fileDocumentWorkspace(surface) !== workspaceId) continue
      const regionOwner = `${tab.id}\0${surface.regionId}`
      if (!affectedRegions.has(regionOwner)) continue
      const renamedPath = remapPathWithinSubtree(surface.path, path, nextPath)
      if (occupiedRegions.has(renamedPath)) return { owner: 'region', path: renamedPath }
    }
  }
  return null
}

export function reduceFileDelete(
  state: FileWorkbenchState,
  workspaceId: string,
  path: string
): FileWorkbenchState {
  const affectedTabs = Object.values(state.tabs).flatMap((tab) => {
    const regionIds = workbenchSurfaces(tab).flatMap((surface) => (
      surface.kind === 'file' &&
      fileDocumentWorkspace(surface) === workspaceId &&
      isPathWithinSubtree(surface.path, path)
        ? [surface.regionId]
        : []
    ))
    return regionIds.length > 0 ? [{ tab, regionIds }] : []
  })
  const tabs = { ...state.tabs }
  const removed: string[] = []
  for (const { tab, regionIds } of affectedTabs) {
    let nextTab: WorkbenchTab | null = tab
    for (const regionId of regionIds) {
      if (!nextTab) break
      nextTab = removeWorkbenchRegion(nextTab, regionId)
    }
    if (nextTab) {
      tabs[tab.id] = nextTab
    } else {
      delete tabs[tab.id]
      removed.push(tab.id)
    }
  }
  const documents = { ...state.documents }
  const dirtyDocuments = { ...state.dirtyDocuments }
  const documentGenerations = { ...state.documentGenerations }
  const documentObservationGenerations = { ...state.documentObservationGenerations }
  const documentIssues = { ...state.documentIssues }
  const savingDocuments = { ...state.savingDocuments }
  const documentPrefix = `${workspaceId}\0`
  for (const key of Object.keys(state.documents)) {
    if (!key.startsWith(documentPrefix)) continue
    if (isPathWithinSubtree(key.slice(documentPrefix.length), path)) delete documents[key]
  }
  for (const key of Object.keys(state.dirtyDocuments)) {
    if (!key.startsWith(documentPrefix)) continue
    if (isPathWithinSubtree(key.slice(documentPrefix.length), path)) delete dirtyDocuments[key]
  }
  for (const collection of [documentGenerations, documentObservationGenerations, documentIssues, savingDocuments]) {
    for (const key of Object.keys(collection)) {
      if (!key.startsWith(documentPrefix)) continue
      if (isPathWithinSubtree(key.slice(documentPrefix.length), path)) delete collection[key]
    }
  }
  return {
    tabs,
    documents,
    dirtyDocuments,
    documentGenerations,
    documentObservationGenerations,
    documentIssues,
    savingDocuments,
    layouts: removeTabsFromLayouts(state.layouts, removed),
    lastActiveFileByWorkspace: {
      ...state.lastActiveFileByWorkspace,
      [workspaceId]: state.lastActiveFileByWorkspace[workspaceId] &&
        isPathWithinSubtree(state.lastActiveFileByWorkspace[workspaceId], path)
        ? undefined
        : state.lastActiveFileByWorkspace[workspaceId]
    },
    fileExplorerStates: state.fileExplorerStates[workspaceId]
      ? {
          ...state.fileExplorerStates,
          [workspaceId]: deleteFileExplorerViewPaths(state.fileExplorerStates[workspaceId], path)
        }
      : state.fileExplorerStates
  }
}
