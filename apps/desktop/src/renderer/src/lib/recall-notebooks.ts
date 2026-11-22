import { detachedFileSurface, knowledgeSurfacePresented } from './knowledge-surface-navigation'
import type { Notebook, NotebookPage, NoteResource } from '@agentmux/core/notebook-catalog'
import { noteContentInCatalogScope } from '@agentmux/core/notebook-observation'
import { fileNavigationSelection, useAppStore, watchFileNavigation } from '../store'
import { changeNotebook, notebookPageResourceMatches, sameNoteResource } from './notebook-library'
import { api } from './api'
import { recallObservedLocation, rememberRecallLocation } from './recall-location-review'
import { spatialCatalog, zoneContext } from './space-agent-control'
import { scratchTopicsForConfig, scratchTopicsForWorkspace } from './scratch-topic-snapshots'
import { noteResourceReadParams } from './note-history-target'
import { surveyInitialZoneSelection, surveySelectReference } from './survey-workface'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { NoteBlockTarget } from '@agentmux/client-ui/note/note-document'
import type { WorkbenchProjection, WorkbenchProjectionSelection } from './workbench-projection'
import { sameWorkbenchProjectionSelection } from './workbench-projection'
import type { WorkbenchTab } from './workbench-tabs'

export type NotePageOpenOrigin = { reference: WorkbenchProjectionSelection; space: NonNullable<WorkbenchTab['space']>; projection?: WorkbenchProjection;
  onResult?: import('./file-workbench-state').FileOpenPlacement['onResult']; onPlaced?(reference: WorkbenchProjectionSelection): void }
type NotePageTarget = Pick<NotebookPage, 'noteId' | 'resource' | 'workface'>
export type OpenedNotebookPage = { page: NotePageTarget; reference: WorkbenchProjectionSelection }

function catalogNow() {
  const state = useAppStore.getState()
  return spatialCatalog(state, scratchTopicsForWorkspace(state.scratchTopicSnapshots, state.config?.workspaces.find(w => w.id === SCRATCH_WORKSPACE_ID)) ?? [])
}

export function resolveNotebookPageWorkface<Page extends Pick<NotebookPage, 'resource' | 'workface'>>(page: Page) {
  const state = useAppStore.getState()
  const topics = scratchTopicsForConfig(state.config, state.scratchTopicSnapshots) ?? []
  const { zoneId } = noteResourceReadParams(state, topics, page.resource, page.workface)
  return { ...page, workface: { zoneId, workspaceId: page.resource.workspaceId } }
}
/** A Notebook's workface is the original shared Zone, created only when content is added. */
export async function prepareNotebookWorkface(notebook: Notebook, workspaceId: string, onPrepared?: (workface: { zoneId: string; workspaceId: string }) => void) {
  if (notebook.workface) return notebook.workface
  const created = await useAppStore.getState().createWorkbenchZone({ workspaceId, spaceIds: [] })
  const workface = { zoneId: created.zone.zoneId, workspaceId }
  onPrepared?.(workface)
  await changeNotebook({ kind: 'bind', notebookId: notebook.notebookId, workface }, 'notebook-workface:' + notebook.notebookId + ':' + workface.zoneId)
  return workface
}
/** Closing a page never loses this resource. Reopening uses the same file and original workbench. */
export async function openNotebookPage(page: NotePageTarget, onSelectReference?: (reference: WorkbenchProjectionSelection) => void, selectedReference?: WorkbenchProjectionSelection | null, target?: NoteBlockTarget, options?: { signal?: AbortSignal; isCurrent?: () => boolean; onOpened?: (opened: OpenedNotebookPage) => void; origin?: NotePageOpenOrigin }): Promise<boolean> {
  const { signal, isCurrent, onOpened, origin } = options ?? {}
  const selected = (actual: NotePageTarget) => (reference: WorkbenchProjectionSelection) => {
    onOpened?.({ page: actual, reference })
    onSelectReference?.(reference)
  }
  return openNotebookFile(page, selected(page), selectedReference, target, origin, signal, async (stillSelected) => {
    const current = () => stillSelected() && (isCurrent?.() ?? true)
    if (!current()) return false
    const { libraryId, state } = await api.notebooks.readLibrary()
    if (!current()) return false
    const registered = state.pages[page.noteId]
    const unconfirmed = () => new Error('The original Note location could not be confirmed. Refresh its Notebook and reopen the page.')
    if (!libraryId || !registered || !sameNoteResource(registered.resource, page.resource))
      throw unconfirmed()
    const observed = await api.notebooks.content(page.noteId, { libraryId, ...(signal ? { signal } : {}) })
    if (!current()) return false
    if (observed.status !== 'read' && !(observed.status === 'invalid' && !target)) throw new Error(observed.message)
    if (observed.libraryId !== libraryId || observed.actualNoteId !== page.noteId || !noteContentInCatalogScope(state, observed))
      throw unconfirmed()
    const destination = resolveNotebookPageWorkface({ ...page, resource: observed.resource })
    const location = recallObservedLocation(libraryId, observed)
    const opened = await openNotebookFile(destination, selected(destination), selectedReference, target, origin, signal)
    if (opened && location) rememberRecallLocation(location)
    return opened
  })
}

/** Shared Markdown uses the same original file and workface navigation as a catalog page. */
export async function openNotebookFile(page: Pick<NotebookPage, 'noteId' | 'resource' | 'workface'>, onSelectReference?: (reference: WorkbenchProjectionSelection) => void, selectedReference?: WorkbenchProjectionSelection | null, target?: NoteBlockTarget, origin?: NotePageOpenOrigin, signal?: AbortSignal, recoverMissing?: (stillSelected: () => boolean) => Promise<boolean>): Promise<boolean> {
  if (signal?.aborted) return false
  if (target && target.noteId !== page.noteId) throw new Error('The requested block belongs to another Note. The original page is kept; choose its exact source.')
  return openNotebookResource(page, onSelectReference, selectedReference, target ? { line: 1, noteBlock: target } : undefined, origin, signal, page.noteId, recoverMissing)
}

/** Attachments retain the same Files owner without claiming a Note identity. */
export function openNotebookAttachment(resource: NoteResource, workface: NonNullable<Notebook['workface']>, onSelectReference?: (reference: WorkbenchProjectionSelection) => void, selectedReference?: WorkbenchProjectionSelection | null, location?: { line: number; column?: number }, signal?: AbortSignal, origin?: NotePageOpenOrigin): Promise<boolean> {
  return openNotebookResource({ resource, workface }, onSelectReference, selectedReference, location, origin, signal)
}

async function openNotebookResource(page: Pick<NotebookPage, 'resource' | 'workface'>, onSelectReference?: (reference: WorkbenchProjectionSelection) => void, selectedReference?: WorkbenchProjectionSelection | null, location?: { line: number; column?: number; noteBlock?: NoteBlockTarget }, origin?: NotePageOpenOrigin, signal?: AbortSignal, expectedNoteId?: string, recoverMissing?: (stillSelected: () => boolean) => Promise<boolean>): Promise<boolean> {
  if (signal?.aborted) return false
  const before = useAppStore.getState()
  if (!notebookPageResourceMatches(page, before.config)) throw new Error('The Note’s original Host or folder is unavailable. Its page and history are kept; reconnect this resource.')
  const catalog = catalogNow(), zone = catalog.zones.find(z => z.zoneId === (origin?.space.zoneId ?? page.workface?.zoneId))
  if (!zone) throw new Error('This page’s work surface is unavailable. Its saved Note and history remain in this Notebook.')
  const layout = before.layouts[origin?.reference.displayWorkspaceId ?? page.resource.workspaceId]
  const matches = catalog.locations.filter(location => {
    const region = before.tabs[location.tabId]?.regions[location.regionId]
    return location.zoneId === zone.zoneId && region?.kind === 'file' && region.workspaceId === page.resource.workspaceId && region.path === page.resource.path
  })
  const inCurrentGroup = matches.filter(location => location.displayWorkspaceId === (origin?.reference.displayWorkspaceId ?? page.resource.workspaceId) && location.groupId === (origin?.reference.groupId ?? layout?.activeGroupId))
  const selectedMatches = selectedReference ? matches.filter(location => sameWorkbenchProjectionSelection(location, selectedReference)) : []
  const reference = selectedMatches.length === 1 ? selectedMatches[0] : inCurrentGroup.length === 1 ? inCurrentGroup[0] : matches.length === 1 ? matches[0] : undefined
  const displayWorkspaceId = reference?.displayWorkspaceId ?? origin?.reference.displayWorkspaceId ?? page.resource.workspaceId
  const heldBook = before.recallNotebookId, heldNote = before.recallNoteId
  const detached = detachedFileSurface(origin ? origin.projection : { presentationId: 'recall-workbench' })
  const heldNavigation = fileNavigationSelection(before, detached)
  const initial = surveyInitialZoneSelection(catalog, zone.zoneId, before.layouts, before.tabs, page.resource.workspaceId)
  // Keep an already confirmed page visible while the canonical read is pending.
  // The layout's active sibling is not an intermediate navigation destination.
  if (!origin) before.setRecallZoneSelection(reference ? surveySelectReference(initial, reference) : initial)
  const heldSelection = useAppStore.getState().recallZoneSelection
  if (signal?.aborted) return false
  if (matches.length && !reference) throw new Error('This page is already open in multiple locations. Choose its Tab in the work surface, then reopen from this Notebook. Your page and all locations are kept.')
  const current = useAppStore.getState()
  if (signal?.aborted || (detached ? !knowledgeSurfacePresented(current.mainSurface, detached) : current.mainSurface !== before.mainSurface)) return false
  if (origin && fileNavigationSelection(current, detached) !== heldNavigation) return false
  if (current.recallNotebookId !== heldBook || current.recallNoteId !== heldNote || current.recallZoneSelection !== heldSelection) return false
  const groupId = reference?.groupId ?? origin?.reference.groupId ?? current.prepareWorkbenchLayout(displayWorkspaceId).activeGroupId
  const projection: WorkbenchProjection = { entity: { kind: 'zone', zoneId: zone.zoneId }, presentationId: 'recall-workbench',
    displayWorkspaceId, catalog: catalogNow(), selection: [], onSelect(reference) {
      const now = useAppStore.getState()
      if (knowledgeSurfacePresented(now.mainSurface, 'recall') && now.recallNotebookId === heldBook && now.recallNoteId === heldNote && now.recallZoneSelection === heldSelection)
        { now.setRecallZoneSelection(surveySelectReference(initial, reference)); onSelectReference?.(reference) }
    } }
  // Presentation may be scoped to the source Region. An existing destination must
  // carry its own exact scope while retaining the original navigation owner.
  const targetProjection: WorkbenchProjection | undefined = origin?.projection && reference ? {
    ...origin.projection, displayWorkspaceId, selection: [reference],
    entity: origin.projection.entity.kind === 'zone' ? origin.projection.entity
      : origin.projection.entity.kind === 'tab' ? { kind: 'tab', tabId: reference.tabId }
        : { kind: 'region', regionId: reference.regionId }
  } : origin?.projection
  const missing: { watch?: ReturnType<typeof watchFileNavigation> } = {}
  const opened = await current.openFile(page.resource.path, groupId, location, page.resource.workspaceId, Boolean(expectedNoteId),
    { displayWorkspaceId, ...(reference ? { reference } : {}), space: { zoneId: zone.zoneId, spaceId: zoneContext(current, scratchTopicsForWorkspace(current.scratchTopicSnapshots, current.config?.workspaces.find(w => w.id === SCRATCH_WORKSPACE_ID)) ?? [], zone) },
      resource: { hostId: page.resource.hostId, path: page.resource.workspacePath }, ...(expectedNoteId ? { expectedNoteId } : {}),
      ...(recoverMissing ? { onMissing() { missing.watch = watchFileNavigation(detached, signal) } } : {}), ...(origin ? { ...(targetProjection ? { projection: targetProjection } : {}),
        ...(origin.onResult || origin.onPlaced ? { onResult(result) {
          const placed = result.placement
          if (result.data.kind !== 'failed' && (placed.status === 'created' || placed.status === 'reused') && placed.tabId && placed.regionId)
            origin.onPlaced?.({ displayWorkspaceId, groupId, tabId: placed.tabId, regionId: placed.regionId })
          origin.onResult?.(result)
        } } : {}) } : { projection }) }, signal)
  const watch = missing.watch
  if (!watch) return opened
  try { return watch.current() && recoverMissing ? await recoverMissing(watch.current) : false }
  finally { watch.release() }
}
