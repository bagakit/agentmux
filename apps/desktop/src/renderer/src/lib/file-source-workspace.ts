import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import { isNoteMarkdownPath } from '@agentmux/core/note-format'
import type { FileDocument, WorkspaceRecord } from '../../../shared/contracts'
import type { SourceFileReadLocation } from '../../../shared/source-files'
import type { FileWorkbenchState } from './file-workbench-state'
import type { SourceFileReadPointer, SourceFilesInputs } from './source-files-workbench'
import { documentKey, fileDocumentWorkspace, fileViewPointerKey, type FileWorkbenchSurface, type WorkbenchTab } from './workbench-tabs'

const prefix = 'file-source-workspace:'

/** Browsing Files on a different Runtime does not move the library's original Note. */
export function ambientFileSource(inputs: SourceFilesInputs, workspaceId: string, path: string) {
  return workspaceId === NOTES_WORKSPACE_ID && isNoteMarkdownPath(path) ? undefined : inputs.selections[workspaceId]
}

/** The Desktop's native reader only accepts its own Workspace-relative resource. */
export function mainFileReaderMatches(workspaceId: string, workspace: { hostId: string; path: string } | undefined, path: string,
  source: Pick<SourceFileReadLocation, 'target' | 'resource'> | undefined, documentScope?: string): boolean {
  if (!source) return !documentScope
  const { resource, target } = source
  return workspace?.hostId === target.hostId && workspace.hostId === resource.hostId && workspace.path === resource.workspacePath &&
    workspaceId === resource.workspaceId && path === (resource.path === '.' ? '' : resource.path)
}

function mappedRoot(original: string, displayed: string): string | undefined {
  if (!displayed) return original === '.' ? '' : original
  if (original === displayed) return ''
  if (original.endsWith('/' + displayed)) return original.slice(0, -displayed.length - 1)
}

export function fileSourceWorkspaceId(workspaceId: string, { target, resource }: Pick<SourceFileReadLocation, 'target' | 'resource'>, path = ''): string {
  const runtimeId = 'reference' in target ? target.reference.runtimeId : target.expectedRuntimeId
  const mapped = mappedRoot(resource.path, path)
  const root = mapped === undefined ? ['exact', resource.path] : ['relative', mapped]
  return prefix + JSON.stringify([workspaceId, target.hostId, runtimeId, resource.hostId, resource.workspaceId,
    resource.workspacePath, resource.zoneId, resource.zonePath, JSON.stringify([resource.logicalDirectory ?? null, ...root])])
}

export function relatedFileSource(source: SourceFileReadLocation, currentPath: string, path: string): SourceFileReadLocation | undefined {
  const resourceRoot = mappedRoot(source.resource.path, currentPath), requestRoot = mappedRoot(source.query.path, currentPath)
  if (resourceRoot === undefined || requestRoot === undefined) return undefined
  const join = (root: string) => root ? root + '/' + path : path
  return { target: source.target, resource: { ...source.resource, path: join(resourceRoot) }, query: { ...source.query, path: join(requestRoot) } }
}

function sourceWorkspaceParts(workspaceId: string): string[] | undefined {
  if (!workspaceId.startsWith(prefix)) return undefined
  try {
    const parts: unknown = JSON.parse(workspaceId.slice(prefix.length))
    return Array.isArray(parts) && parts.length === 9 && parts.every(part => typeof part === 'string') ? parts : undefined
  } catch { return undefined }
}

/** Core topology keeps the original display resource. The renderer keys its file buffer separately. */
export function fileSourceDisplayWorkspaceId(workspaceId: string): string {
  return sourceWorkspaceParts(workspaceId)?.[0] ?? workspaceId
}

export function unassignedFileDocumentKey(workspaceId: string, path: string): string {
  return documentKey('unassigned-file-source:' + JSON.stringify(workspaceId), path)
}

export function fileSourceWorkspace(workspaceId: string): WorkspaceRecord | undefined {
  const parts = sourceWorkspaceParts(workspaceId)
  if (!parts) return undefined
  return { id: parts[4]!, hostId: parts[1]!, path: parts[5]!, name: parts[4]!, kind: 'folder' }
}

export function fileViewSourcePointer(inputs: SourceFilesInputs, tabId: string, view: FileWorkbenchSurface): SourceFileReadPointer | undefined {
  const pointer = inputs.readSources?.[fileViewPointerKey(tabId, view.regionId)]
  if (!pointer?.source?.target || !pointer.source.resource || pointer.path !== view.path) return undefined
  if (pointer.workspaceId === view.workspaceId && !view.documentScope) return pointer
  const display = view.workspaceId
  if (fileSourceDisplayWorkspaceId(pointer.workspaceId) !== display) return undefined
  const scoped = fileSourceWorkspaceId(display, pointer.source, pointer.path)
  if (pointer.workspaceId !== display && pointer.workspaceId !== scoped) return undefined
  if (view.documentScope && view.documentScope !== scoped) return undefined
  return pointer
}

export function moveFileViewSourcePointer(inputs: SourceFilesInputs, oldTabId: string, newTabId: string, regionId: string, pointer: SourceFileReadPointer): SourceFilesInputs {
  const readSources = { ...inputs.readSources, [fileViewPointerKey(newTabId, regionId)]: pointer }
  delete readSources[fileViewPointerKey(oldTabId, regionId)]
  return { ...inputs, readSources }
}

/** Normalize stored collisions at the Workbench projection boundary, never from a render selector. */
export function projectFileSourceWorkspaces(tabs: Record<string, WorkbenchTab>, inputs: SourceFilesInputs, documents: Record<string, FileDocument>) {
  const views = new Map<string, { tabId: string; view: FileWorkbenchSurface; scope: string; alreadyScoped: boolean }[]>()
  for (const address of Object.keys(inputs.readSources ?? {})) {
    const separator = address.indexOf('\0')
    const tabId = address.slice(0, separator)
    const view = tabs[tabId]?.regions[address.slice(separator + 1)]
    if (view?.kind !== 'file') continue
    const pointer = fileViewSourcePointer(inputs, tabId, view)
    if (!pointer) continue
    const display = view.workspaceId, key = documentKey(display, view.path)
    const scope = fileSourceWorkspaceId(display, pointer.source, pointer.path)
    const group = views.get(key) ?? []
    group.push({ tabId, view, scope, alreadyScoped: display !== pointer.workspaceId || Boolean(view.documentScope) })
    views.set(key, group)
  }
  let projected = tabs
  const scopes = new Map<string, Set<string>>()
  for (const [key, group] of views) {
    const owners = new Set(group.map(entry => entry.scope))
    const documentSource = documents[key]?.readSource
    const differentDocument = documentSource && !owners.has(fileSourceWorkspaceId(group[0]!.view.workspaceId, documentSource, group[0]!.view.path))
    if (owners.size === 1 && !differentDocument && !group.some(entry => entry.alreadyScoped || documents[documentKey(entry.scope, entry.view.path)])) continue
    scopes.set(key, owners)
    for (const { tabId, view, scope } of group) {
      if (scope === fileDocumentWorkspace(view)) continue
      if (projected === tabs) projected = { ...tabs }
      const tab = projected[tabId]!
      projected[tabId] = { ...tab, regions: { ...tab.regions, [view.regionId]: { ...view, documentScope: scope } } }
    }
  }
  return { tabs: projected, scopes }
}

/** Only an original read binding can assign legacy content to a qualified document. */
export function projectedFileDocumentKey(key: string, document: FileDocument, scopes: ReadonlyMap<string, ReadonlySet<string>>): string {
  const owners = scopes.get(key)
  if (!owners || !document.readSource) return key
  const scope = fileSourceWorkspaceId(key.slice(0, key.indexOf('\0')), document.readSource, document.path)
  return owners.has(scope) ? documentKey(scope, document.path) : key
}

export function restoreFileSourceDocuments(state: Pick<FileWorkbenchState, 'documents' | 'documentIssues' | 'dirtyDocuments'> & { retainedDocumentDrafts: Record<string, FileDocument[]> },
  scopes: ReturnType<typeof projectFileSourceWorkspaces>['scopes']) {
  if (!scopes.size) return undefined
  const documents = { ...state.documents }, documentIssues = { ...state.documentIssues }, dirtyDocuments = { ...state.dirtyDocuments }
  const retainedDocumentDrafts = { ...state.retainedDocumentDrafts }
  for (const [key, document] of Object.entries(state.documents)) {
    if (!scopes.has(key)) continue
    const owner = projectedFileDocumentKey(key, document, scopes)
    const retained = unassignedFileDocumentKey(key.slice(0, key.indexOf('\0')), document.path)
    const scoped = owner === key || documents[owner] ? retained : owner
    if (documents[scoped]) continue
    documents[scoped] = document
    if (Object.hasOwn(documentIssues, key)) documentIssues[scoped] = documentIssues[key]
    if (Object.hasOwn(dirtyDocuments, key)) dirtyDocuments[scoped] = dirtyDocuments[key]!
    delete documents[key]
    delete documentIssues[key]
    delete dirtyDocuments[key]
  }
  for (const [key, drafts] of Object.entries(state.retainedDocumentDrafts)) {
    if (!scopes.has(key)) continue
    for (const draft of drafts) {
      const owner = projectedFileDocumentKey(key, draft, scopes)
      const scoped = owner === key ? unassignedFileDocumentKey(key.slice(0, key.indexOf('\0')), draft.path) : owner
      retainedDocumentDrafts[scoped] = [...retainedDocumentDrafts[scoped] ?? [], draft]
    }
    delete retainedDocumentDrafts[key]
  }
  return { documents, documentIssues, dirtyDocuments, retainedDocumentDrafts }
}
