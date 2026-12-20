import { AgentMuxError } from '@agentmux/core/control'
import { spaceCloseDigest, type SpaceClosePrepare, type SpaceCloseProjection, type SpaceCloseReceipt } from '@agentmux/core/space-close'
import type { AppState } from '../store'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { removeWorkbenchRegion, tabStillOpen, workbenchSurfaces, fileDocumentKey, type FileWorkbenchSurface } from './workbench-tabs'
import { applyWorkbenchViewCloseTopology, planWorkbenchViewClose, workbenchRegionCloseTarget, reconcileWorkbenchViewClose, workbenchViewCloseStillApproved,
  browserAgentBinding, closingWorkbenchReservations, type WorkbenchViewClosePlan, type WorkbenchViewCloseSurfaceOwner } from './workbench-view-close'
import { documentLifetime, fileSaveTails } from './file-document-bookkeeping'
import { hasFileDocumentConsumer } from './file-document-consumers'
import { hasNoteComposition } from './note-live-merge'
import { readNoteMarkdownHeader } from '@agentmux/core/note-format'
import { hasRecoverableFileBuffer } from './file-workbench-state'
import { requiresSourceWorkbenchClose, sourceWorkbenchCloseHost } from './source-workbench-close'

type State = Pick<AppState, 'tabs' | 'layouts' | 'sessions' | 'documents' | 'dirtyDocuments' | 'documentGenerations' |
  'documentObservationGenerations' | 'savingDocuments' | 'closingWorkbenchViews' | 'config'> & Partial<Pick<AppState, 'documentIssues' | 'mountedSpaceInputs' | 'mountedSpaceObservations'>>
const stale = () => new AgentMuxError('The original close target, Run, last View or draft changed. Its current content and healthy work are retained; prepare its current plan.', 'WORKBENCH_CLOSE_STALE')
function originalPlan(state: State, input: SpaceClosePrepare): WorkbenchViewClosePlan {
  const t = input.target, tab = state.tabs[t.tabId]
  const workspaceId = t.kind === 'unplaced-tab' ? t.workspaceId : t.displayWorkspaceId
  const tabGroupId = t.kind === 'unplaced-tab' ? null : t.groupId
  if (requiresSourceWorkbenchClose(state, t.tabId, t.kind === 'region' ? t.regionId : undefined)) throw new AgentMuxError('This is a Source member projection. Choose its original Source display position and prepare space.close at that original Host; its member, Agent and inputs are retained.', 'WORKBENCH_CLOSE_TARGET_REQUIRED')
  if (!tab || tabGroupId !== null && !state.layouts[workspaceId]?.groups.some(g => g.id === tabGroupId && g.tabOrder.includes(t.tabId))) throw stale()
  const sessions = tab.source ? [] : state.sessions
  if (t.kind !== 'region') {
    const plan = planWorkbenchViewClose({ tabs: state.tabs, layouts: state.layouts, sessions,
      workspaceId, tabGroupId, tabId: t.tabId, keepAgentSessions: input.keepAgentSessions,
      closing: closingWorkbenchReservations(state.closingWorkbenchViews) })
    if (!plan) throw stale(); return plan
  }
  if (!tab.regions[t.regionId] || !removeWorkbenchRegion(tab, t.regionId)) throw new AgentMuxError('A single Region cannot close its entire Tab. Prepare that exact Tab occurrence instead.', 'WORKBENCH_CLOSE_TARGET_REQUIRED')
  const selected = workbenchRegionCloseTarget({ tabs: state.tabs, sessions, tabId: t.tabId, regionId: t.regionId, keepAgentSessions: input.keepAgentSessions,
    closing: closingWorkbenchReservations(state.closingWorkbenchViews) })
  if (!selected) throw stale()
  return { ...selected, workspaceId: t.displayWorkspaceId, tabGroupId: t.groupId, closesView: true,
    reservedSessionIds: selected.resources.flatMap(r => r.kind === 'session' ? [r.sessionId] : []) }
}
function draftBusy(state: State, tabId: string, regionId: string): boolean {
  const surface = state.tabs[tabId]?.regions[regionId]
  if (surface?.kind !== 'file') return false
  const key = fileDocumentKey(surface), editing = state.documents[key]?.noteEditing
  return state.dirtyDocuments[key] === true && !state.documents[key] || state.savingDocuments[key] === true || fileSaveTails.has(key) || hasNoteComposition(key) || Boolean(editing?.attempt || editing?.input || editing?.share || editing?.shareUndo)
}
function fileWitness(state: State, surface: FileWorkbenchSurface, cache?: Map<string, string>): string {
  const key = fileDocumentKey(surface), document = state.documents[key], workspace = state.config?.workspaces.find(w => w.id === surface.workspaceId)
  const held = cache?.get(key); if (held !== undefined) return held
  const witness = spaceCloseDigest({ workspace: workspace ? { id: workspace.id, hostId: workspace.hostId, path: workspace.path } : null,
    document: document ?? null, generation: state.documentGenerations[key] ?? null, observation: state.documentObservationGenerations[key] ?? null,
    lifetime: documentLifetime(key), dirty: state.dirtyDocuments[key] === true, issue: state.documentIssues?.[key] ?? null, saving: state.savingDocuments[key] === true,
    consumer: hasFileDocumentConsumer(key), composition: hasNoteComposition(key) })
  cache?.set(key, witness); return witness
}
/** Recheck discard authority after the spatial write. The original surfaces identify
 * the documents, while their contents, pending saves and lifetimes are live. */
function retainedCloseDocuments(original: State, current: State, record: SpaceCloseReceipt, removed: ReadonlySet<string>): Set<string> {
  const { tabId, drafts } = record.plan.projection
  const approved = new Map(drafts.flatMap(draft => draft.regionIds.map(id => [id, draft.witness] as const)))
  const witnesses = new Map<string, string>(), retained = new Set<string>()
  for (const surface of workbenchSurfaces(original.tabs[tabId]!)) {
    if (surface.kind !== 'file') continue
    const key = fileDocumentKey(surface), document = current.documents[key]
    const needsDiscard = current.dirtyDocuments[key] || hasRecoverableFileBuffer(document, current.documentIssues?.[key])
    if (!removed.has(surface.regionId) || draftBusy(current, tabId, surface.regionId) ||
      needsDiscard && approved.get(surface.regionId) !== fileWitness(current, surface, witnesses)) retained.add(key)
  }
  return retained
}
function surfaceWitness(state: State, plan: WorkbenchViewClosePlan, owner: WorkbenchViewCloseSurfaceOwner, cache?: Map<string, string>): string {
  const surface = state.tabs[plan.tabId]?.regions[owner.regionId]
  const hasOwnStop = plan.surfaces.find(s => s.owner.regionId === owner.regionId)?.resourceKeys.some(k => k.startsWith('session:'))
  return spaceCloseDigest({ owner: owner.kind === 'agent' || owner.kind === 'terminal' ? { ...owner, runId: hasOwnStop ? owner.runId : null } : owner,
    binding: binding(state, plan, owner).binding,
    sourceReference: surface?.source && 'reference' in surface.source ? { ...surface.source, runId: null } : null,
    source: !surface ? null : surface.kind === 'browser' ? { browserId: surface.browserId, navigationId: surface.navigationId, agent: browserAgentBinding(surface) }
      : surface.kind === 'file' ? fileWitness(state, surface, cache) : null })
}
function binding(state: State, plan: WorkbenchViewClosePlan, owner: WorkbenchViewCloseSurfaceOwner): Pick<SpaceCloseProjection['surfaces'][number], 'binding' | 'bindingAvailability'> {
  if (owner.kind === 'agent') {
    const session = state.tabs[plan.tabId]?.source ? undefined : state.sessions.find(s => s.id === owner.sessionId)
    return session?.control.kind === 'agent' ? { binding: { hostId: session.control.hostId, agentSessionId: session.control.agentSessionId }, bindingAvailability: 'known' }
      : { binding: null, bindingAvailability: 'unconfirmed' }
  }
  const surface = state.tabs[plan.tabId]?.regions[owner.regionId]
  if (surface?.kind === 'browser') {
    const source = browserAgentBinding(surface)
    if (source === undefined) return { binding: null, bindingAvailability: 'unconfirmed' }
    if (source === null) return { binding: null, bindingAvailability: null }
    const original = { hostId: source.hostId, agentSessionId: source.agentSessionId }
    return { binding: original, bindingAvailability: state.sessions.some(s => s.control.kind === 'agent' && s.control.hostId === original.hostId && s.control.agentSessionId === original.agentSessionId) ? 'known' : 'unconfirmed' }
  }
  return { binding: null, bindingAvailability: null }
}
/** Same GUI planner, with frozen machine witnesses. Bodies never leave the original document. */
export function captureWorkbenchClose(state: State, input: SpaceClosePrepare): SpaceCloseProjection {
  const witnesses = new Map<string, string>(), plan = originalPlan(state, input), drafts: SpaceCloseProjection['drafts'] = []
  if (plan.closesView) {
    const closingRegions = new Set(plan.surfaces.map(s => s.owner.regionId))
    const documents = new Map<string, { surface: FileWorkbenchSurface; regionIds: string[] }>()
    for (const { owner } of plan.surfaces) if (owner.kind === 'file') {
      const surface = state.tabs[plan.tabId]?.regions[owner.regionId]
      if (surface?.kind !== 'file') throw stale()
      const key = fileDocumentKey(surface), found = documents.get(key)
      if (found) found.regionIds.push(owner.regionId)
      else documents.set(key, { surface, regionIds: [owner.regionId] })
    }
    // One relevant topology pass, independent of how many selected Views share
    // one document. This is a snapshot-local index, never a historical cache.
    const outside = new Set<string>()
    if (documents.size) for (const tab of Object.values(state.tabs)) for (const surface of workbenchSurfaces(tab)) {
      if (surface.kind !== 'file' || tab.id === plan.tabId && closingRegions.has(surface.regionId)) continue
      const key = fileDocumentKey(surface)
      if (documents.has(key)) outside.add(key)
    }
    const workspaces = new Map(state.config?.workspaces.map(w => [w.id, w]) ?? [])
    for (const [key, { surface, regionIds }] of documents) {
      const document = state.documents[key]
      if (!document || !state.dirtyDocuments[key] && !hasRecoverableFileBuffer(document, state.documentIssues?.[key]) || outside.has(key) || hasFileDocumentConsumer(key) || document.noteEditing?.share || document.noteEditing?.shareUndo) continue
      const header = readNoteMarkdownHeader(document.content)
      if (header.status === 'valid' && header.kind === 'shared-block') continue
      const source = surface.documentScope ? document.readSource : undefined
      const sourceHost = sourceWorkbenchCloseHost(state, plan.tabId)
      const workspace = workspaces.get(surface.workspaceId) ?? (sourceHost ? { id: surface.workspaceId, hostId: sourceHost } : undefined)
      if (!workspace) throw stale()
      drafts.push({ document: { hostId: source?.target.hostId ?? workspace.hostId, workspaceId: source?.resource.workspaceId ?? workspace.id,
        path: source?.resource.path ?? surface.path, noteId: header.status === 'valid' ? header.noteId : null },
        witness: fileWitness(state, surface, witnesses), regionIds })
    }
  }
  return { ...plan, surfaces: plan.surfaces.map(({ owner, resourceKeys, sessionRetainedElsewhere }) => {
    const requiresRun = plan.closesView && !sessionRetainedElsewhere &&
      (owner.kind === 'terminal' || owner.kind === 'agent' && !input.keepAgentSessions)
    return { owner: { ...owner }, resourceKeys: [...resourceKeys], witness: surfaceWitness(state, plan, owner, witnesses), ...binding(state, plan, owner),
      blocker: owner.kind === 'file' && draftBusy(state, plan.tabId, owner.regionId) ? 'draft-busy'
        : requiresRun && owner.phase === 'attached' && owner.runId === null ? 'session-unconfirmed' : null }
  }),
    resources: structuredClone([...plan.resources]), reservedSessionIds: [...plan.reservedSessionIds], drafts, otherOccurrences: Object.entries(state.layouts).flatMap(([displayWorkspaceId, layout]) => layout.groups.flatMap(g => g.tabOrder.includes(plan.tabId) && (displayWorkspaceId !== plan.workspaceId || g.id !== plan.tabGroupId) ? [{ displayWorkspaceId, groupId: g.id }] : [])) }
}
function plannerProjection(record: SpaceCloseReceipt): WorkbenchViewClosePlan {
  // The strict shared codec has already checked these exact resource-key forms.
  return record.plan.projection as WorkbenchViewClosePlan
}
function ownsCloseProjection(state: State, record: SpaceCloseReceipt): boolean {
  const target = record.plan.target, lease = state.closingWorkbenchViews[target.tabId], surfaces = record.plan.projection.surfaces
  return lease?.operationId === record.operationId && lease.tabId === target.tabId &&
    (target.kind === 'region' ? lease.regionId === target.regionId : lease.regionId === undefined) &&
    record.plan.projection.closesView && surfaces.length > 0
}

/** Native closed events can retire these exact Browsers before their request returns. */
export function workbenchCloseBrowsersAlreadyApplied(state: State, record: SpaceCloseReceipt): boolean {
  if (!ownsCloseProjection(state, record)) return false
  const regions = new Set<string>(), browsers = new Set<string>()
  for (const surface of record.plan.projection.surfaces) {
    if (surface.owner.kind !== 'browser' || surface.blocker !== null) return false
    const key = `browser:${surface.owner.browserId}` as const, result = record.resources.find(resource => resource.key === key)
    if (!surface.resourceKeys.includes(key) || result?.outcome !== 'acknowledged' || !result.receipt || !('kind' in result.receipt) || result.receipt.kind !== 'browser-closed' ||
      result.receipt.browserId !== surface.owner.browserId) return false
    regions.add(surface.owner.regionId); browsers.add(surface.owner.browserId)
  }
  return !Object.values(state.tabs).some(tab => Object.entries(tab.regions).some(([id, surface]) =>
    regions.has(id) || surface.kind === 'browser' && browsers.has(surface.browserId)))
}

/** The original Stop receipt can arrive after its Region was retired. Absence
 * alone cannot certify the close, and a current Session may have a new display ID. */
export function workbenchCloseAgentsAlreadyApplied(state: State, record: SpaceCloseReceipt, graph?: AgentMuxSpatialGraph): boolean {
  const { target, projection } = record.plan
  if (!ownsCloseProjection(state, record) || record.plan.keepAgentSessions || target.kind === 'unplaced-tab') return false
  if (target.kind === 'tab-occurrence' && (state.tabs[target.tabId] || tabStillOpen(state.layouts, target.tabId) ||
    graph && (graph.tabs.some(tab => tab.tabId === target.tabId) || tabStillOpen(graph.layouts, target.tabId)))) return false
  const regions = new Set<string>(), sessions = new Set<string>()
  for (const surface of projection.surfaces) {
    const owner = surface.owner
    if (owner.kind !== 'agent' || surface.blocker !== null || surface.bindingAvailability !== 'known') return false
    const resource = projection.resources.find(r => r.kind === 'session' && r.sessionId === owner.sessionId && surface.resourceKeys.includes(r.key))
    if (resource?.kind !== 'session' || resource.control.kind !== 'agent') return false
    const control = resource.control
    if (control.run.runId !== owner.runId || surface.binding?.hostId !== control.hostId || surface.binding.agentSessionId !== control.agentSessionId) return false
    const result = record.resources.find(r => r.key === resource.key), receipt = result?.receipt
    if (result?.outcome !== 'acknowledged' || !receipt || !('agentSessionId' in receipt) ||
      receipt.admission === 'new' && receipt.operationId !== result.operationId ||
      receipt.agentSessionId !== control.agentSessionId || receipt.expectedRun.runId !== owner.runId) return false
    if (state.sessions.some(s => s.id === owner.sessionId || s.control.kind === 'agent' &&
      s.control.hostId === control.hostId && s.control.agentSessionId === control.agentSessionId)) return false
    if (graph?.regions.some(region => region.regionId === owner.regionId || region.agentSessionId === control.agentSessionId &&
      (!region.execution || region.execution.hostId === control.hostId))) return false
    regions.add(owner.regionId); sessions.add(owner.sessionId)
  }
  return !Object.values(state.tabs).some(tab => Object.entries(tab.regions).some(([id, surface]) =>
    regions.has(id) || surface.kind === 'agent' && sessions.has(surface.sessionId)))
}
/** Immediately before every child, not only before the first external await. */
export function validateWorkbenchClose(state: State, record: SpaceCloseReceipt, resourceKey?: string): void {
  const witnesses = new Map<string, string>(), approved = plannerProjection(record), current = originalPlan(state, record.request)
  if (record.plan.projection.source) throw stale() // Retained historical entity-deletion plans remain inspectable, never replayed.
  if (!workbenchViewCloseStillApproved(approved, current, state.tabs[approved.tabId])) throw stale()
  const relevant = resourceKey === undefined ? approved.surfaces.filter(s => record.plan.projection.surfaces.find(p => p.owner.regionId === s.owner.regionId)?.blocker !== 'draft-busy') : approved.surfaces.filter(s => s.resourceKeys.includes(resourceKey as never))
  if (resourceKey && !current.resources.some(r => r.key === resourceKey)) throw stale()
  for (const surface of relevant) {
    const frozen = record.plan.projection.surfaces.find(s => s.owner.regionId === surface.owner.regionId)!
    const now = current.surfaces.find(s => s.owner.regionId === surface.owner.regionId)
    if (!now || frozen.blocker === 'draft-busy' || frozen.blocker === 'session-unconfirmed' && frozen.bindingAvailability !== 'unconfirmed' || now.owner.kind === 'file' && draftBusy(state, approved.tabId, now.owner.regionId) || surfaceWitness(state, approved, now.owner, witnesses) !== frozen.witness) throw stale()
  }
}
/** Call inside the one original state transaction: external waits can never consume new dirty input. */
export function reconcileWorkbenchClose(state: State, record: SpaceCloseReceipt): { plan: WorkbenchViewClosePlan; tab: AppState['tabs'][string] | null } {
  const approved = plannerProjection(record), currentTab = state.tabs[approved.tabId]
  if (!approved.closesView) { validateWorkbenchClose(state, record); return { plan: approved, tab: null } }
  let current: WorkbenchViewClosePlan | undefined
  try { current = originalPlan(state, record.request) } catch { /* The original surface may already be gone; no replacement is adopted. */ }
  if (!current || !current.closesView) return { plan: approved, tab: currentTab ?? null }
  const witnesses = new Map<string, string>()
  const acknowledgedWithoutProjection = new Set<string>()
  const eligible = approved.surfaces.filter(s => {
    const frozen = record.plan.projection.surfaces.find(p => p.owner.regionId === s.owner.regionId)!, now = current?.surfaces.find(p => p.owner.regionId === s.owner.regionId)
    if (!now || frozen.blocker === 'draft-busy' || frozen.blocker === 'session-unconfirmed' && frozen.bindingAvailability !== 'unconfirmed' || now.owner.kind === 'file' && draftBusy(state, approved.tabId, now.owner.regionId)) return false
    // Another View can close after reservation, making this the last View.
    // Its newly necessary resource effect still needs its own review.
    if (now.resourceKeys.some(key => !frozen.resourceKeys.includes(key))) return false
    if (surfaceWitness(state, approved, now.owner, witnesses) === frozen.witness) return true
    // An exact original ACK can retire the Session projection before the View
    // consumes it. Absence alone proves nothing, and a present successor never
    // enters this branch. Keep the real surface/source and original child fence.
    const owner = s.owner, actual = now.owner
    if ((owner.kind !== 'agent' && owner.kind !== 'terminal') || actual.kind !== owner.kind || actual.phase !== owner.phase || actual.sessionId !== owner.sessionId ||
      state.sessions.some(session => session.id === owner.sessionId)) return false
    const resource = approved.resources.find(r => r.kind === 'session' && r.sessionId === owner.sessionId && s.resourceKeys.includes(r.key))
    if (resource?.kind !== 'session' || resource.control.kind !== owner.kind || resource.control.run.runId !== owner.runId ||
      resource.control.kind === 'agent' && (frozen.binding?.hostId !== resource.control.hostId || frozen.binding.agentSessionId !== resource.control.agentSessionId)) return false
    const result = record.resources.find(r => r.key === resource.key)
    if (result?.outcome !== 'acknowledged' || !result.receipt) return false
    acknowledgedWithoutProjection.add(owner.regionId)
    return true
  })
  const result = reconcileWorkbenchViewClose({ plan: { ...approved, surfaces: eligible.map(s => acknowledgedWithoutProjection.has(s.owner.regionId) && (s.owner.kind === 'agent' || s.owner.kind === 'terminal') ? { ...s, owner: { ...s.owner, runId: null } } : s) }, currentTab, currentSessions: currentTab?.source ? [] : state.sessions,
    receipts: record.resources.map(r => ({ key: r.key as never, status: r.outcome === 'acknowledged' ? 'fulfilled' : 'rejected' })) })
  return { plan: approved, tab: result.tab }
}

/** Only propose the frozen operations that still apply after earlier writes and child effects. */
export function proposeWorkbenchClose(state: State, record: SpaceCloseReceipt) {
  const { plan, tab } = reconcileWorkbenchClose(state, record)
  const topology = applyWorkbenchViewCloseTopology(state, plan, tab)
  const before = state.tabs[plan.tabId], after = topology.tabs[plan.tabId]
  const group = (layouts: State['layouts']) => layouts[plan.workspaceId]?.groups.find(g => g.id === plan.tabGroupId)
  const order = group(state.layouts)?.tabOrder ?? []
  const unlinked = order.includes(plan.tabId) && !group(topology.layouts)?.tabOrder.includes(plan.tabId)
  const ids = plan.closesView ? plan.surfaces.map(s => s.owner.regionId) : []
  const removedRegions = ids.filter(id => !after?.regions[id])
  const removedTab = before && !after ? before : undefined
  const removed = new Set(removedTab ? [plan.tabId] : removedRegions.filter(id => before?.regions[id]))
  const applied = removed.size > 0 || unlinked || workbenchCloseBrowsersAlreadyApplied(state, record)
  const projection = { applied, removedRegions, retainedRegions: ids.filter(id => after?.regions[id]) }
  return { topology, projection, removedTab, order, removed, retired: !applied && workbenchCloseAgentsAlreadyApplied(state, record) }
}

/** The CAS can keep an entire Tab or move just one leaf. Charge only this
 * operation's confirmed removals, even when the new owner is not mounted here. */
export function settleWorkbenchClose(original: AppState, current: AppState, record: SpaceCloseReceipt,
  proposal: ReturnType<typeof proposeWorkbenchClose>, graph?: AgentMuxSpatialGraph) {
  const { tabId, surfaces } = record.plan.projection
  const previous = original.tabs[tabId]
  const removed = new Set(proposal.projection.removedRegions)
  if (graph) {
    for (const region of graph.regions) removed.delete(region.regionId)
    for (const tab of Object.values(current.tabs)) for (const id of Object.keys(tab.regions)) removed.delete(id)
  }
  const removedTab = current.tabs[tabId] || graph?.tabs.some(tab => tab.tabId === tabId) ? undefined : proposal.removedTab
  const changed = removedTab !== proposal.removedTab || removed.size !== proposal.projection.removedRegions.length
  const projection = changed ? { applied: !proposal.removedTab && removed.size > 0, removedRegions: [...removed],
    retainedRegions: surfaces.map(s => s.owner.regionId).filter(id => !removed.has(id)) } : proposal.projection
  const prior = previous ? { ...current, tabs: { ...current.tabs, [tabId]: previous } } : current
  const retained = previous && graph ? retainedCloseDocuments(original, prior, record, removed) : new Set<string>()
  const released = previous && workbenchSurfaces(previous).filter(surface =>
    surface.kind === 'file' && removed.has(surface.regionId))
  const files = released?.length ? { ...original, tabs: { [tabId]: { ...previous!, regions: Object.fromEntries(released.map(s => [s.regionId, s])) } } } : null
  const reason = !changed ? null : proposal.removedTab && graph && Object.entries(graph.layouts).some(([workspace, layout]) =>
    layout.groups.some(group => group.tabOrder.includes(tabId) &&
      !original.layouts[workspace]?.groups.some(old => old.id === group.id && old.tabOrder.includes(tabId))))
    ? 'A new position was saved for the original Tab. Open that position to review or close it.'
    : 'The original workface changed while closing. Review the retained Regions in their current positions.'
  return { projection, removedTab, prior, retained, files, reason }
}

/** Both GUI choices are prepared before confirmation; Keep cannot consume a newer draft or binding. */
export function samePreparedCloseReview(left: SpaceCloseReceipt, right: SpaceCloseReceipt): boolean {
  const a = left.plan.projection, b = right.plan.projection
  const occurrences = (p: SpaceCloseProjection) => p.otherOccurrences.map(spaceCloseDigest).sort()
  return spaceCloseDigest(left.plan.authority) === spaceCloseDigest(right.plan.authority) && spaceCloseDigest(left.plan.target) === spaceCloseDigest(right.plan.target) &&
    spaceCloseDigest(a.source ?? null) === spaceCloseDigest(b.source ?? null) &&
    a.workspaceId === b.workspaceId && a.tabGroupId === b.tabGroupId && a.tabId === b.tabId && a.closesView === b.closesView &&
    a.surfaces.length === b.surfaces.length && spaceCloseDigest(occurrences(a)) === spaceCloseDigest(occurrences(b)) &&
    spaceCloseDigest(a.drafts) === spaceCloseDigest(b.drafts) &&
    left.plan.projection.surfaces.every(surface => {
      const other = right.plan.projection.surfaces.find(s => s.owner.regionId === surface.owner.regionId)
      return other && spaceCloseDigest(surface.binding) === spaceCloseDigest(other.binding) &&
        (surface.owner.kind === 'agent' ? other.owner.kind === 'agent' && surface.owner.sessionId === other.owner.sessionId && surface.owner.phase === other.owner.phase
          : surface.witness === other.witness)
    })
}
