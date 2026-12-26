import { placedTabIds } from '../../../shared/workbench-binding-status'
import { retiredSessionBinding, sameSessionAuthority } from '@agentmux/core/space-sessions'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { spaceMountKey } from '../../../shared/space-mount'
import type { AppState } from '../store'
import { api } from './api'
import type { DesktopSpatialPersistence } from './desktop-spatial-state'
import { originalSourceInputOwnerKey, originalSourceProjectionAt, originalSourceSessionId } from './original-space-navigation'
import { acceptsMountedSnapshot, mountedSpaceInput } from './space-mount-view'
import type { WorkbenchTab } from './workbench-tabs'

/** A Space has one carrier. Its selected Zone and sibling readers can change
 * independently of this Tab. Index their original members once per Space. */
function retainedMembers(state: AppState, source: NonNullable<WorkbenchTab['source']>, waiting: Set<string>): Set<string> | null {
  const key = spaceMountKey(source.reference)
  try {
    const input = mountedSpaceInput(state.mountedSpaceInputs, key)
    if (!input || input.target.hostId !== 'local' || input.view || input.memberInputs !== undefined ||
        input.launchers !== undefined || Object.keys(input.drafts).length) return null
  } catch { return null } // Unknown private input stays with its view.
  const observed = state.mountedSpaceObservations[key], reader = state.mountedSpaceSessions[key]
  if (observed && (observed.reading || observed.error || !observed.snapshot || !acceptsMountedSnapshot(source, observed.snapshot)) ||
      reader?.reading || reader?.error) {
    waiting.add(key)
    return null
  }
  const held = new Set<string>()
  const snapshot = observed?.snapshot?.scope.space === null ? observed.lastPresentSnapshot : observed?.snapshot
  for (const tab of snapshot?.scope.tabs ?? []) held.add(tab.tabId)
  for (const region of snapshot?.scope.regions ?? []) {
    held.add(region.regionId)
    if (region.agentSessionId) held.add(region.agentSessionId)
  }
  if (reader) for (const entries of [reader.members, reader.lastConfirmed]) {
    for (const fact of Object.values(entries)) held.add(fact.member.agentSessionId)
  }
  return held
}

/** A saved local folder can outlive its private mirror. Its original membership,
 * ordinary composer and Agent history belong to their existing owners. */
function detached(state: AppState, graph: AgentMuxSpatialGraph, tabs: Iterable<WorkbenchTab>, waiting: Set<string>) {
  const placed = placedTabIds(state.layouts)!
  const originals = new Set(graph.tabs.map(tab => tab.tabId))
  const regions = new Set(graph.regions.map(region => region.regionId))
  const sessions = new Set(graph.regions.map(region => region.agentSessionId))
  for (const session of state.sessions) if (session.control.kind === 'agent') sessions.add(session.control.agentSessionId)
  for (const candidate of state.recoveryCandidates) sessions.add(candidate.agentSessionId)
  const result = new Map<WorkbenchTab, { runtimeId: string; agentSessionId: string; runId: string }>()
  const mounts = new Map<string, Set<string> | null>()
  for (const tab of tabs) {
    const source = tab.source
    if (!source || state.tabs[tab.id] !== tab || placed.has(tab.id) || originals.has(tab.id) || originals.has(source.tabId) ||
        state.tabs[source.tabId] || state.closingWorkbenchViews[tab.id] || state.workbenchSpaceSelection?.tabId === tab.id ||
        tab.layout.root.type !== 'leaf' || Object.keys(tab.regions).length !== 1) continue
    const surface = tab.regions[tab.layout.root.regionId]
    if (surface?.kind !== 'agent' || surface.phase !== 'attached') continue
    const member = originalSourceProjectionAt(tab, tab.workspaceId, tab.id, surface.regionId)
    const agentSessionId = member?.agentSessionId
    if (!member?.runId || !agentSessionId || sessions.has(agentSessionId) || regions.has(member.regionId) ||
        surface.sessionId !== originalSourceSessionId(source, source.tabId, member.regionId, agentSessionId)) continue
    const { runtimeId } = source.reference, key = spaceMountKey(source.reference)
    // A private request, reader or saved composition may still need this exact view.
    if (!mounts.has(key)) mounts.set(key, retainedMembers(state, source, waiting))
    const held = mounts.get(key)
    if (!held || state.pendingAgentLaunches[agentSessionId]) continue
    // An original member can be released after the first snapshot. Wait for
    // that specific reader, not a timer or an unrelated Session event.
    if (held.has(source.tabId) || held.has(member.regionId) || held.has(agentSessionId)) {
      waiting.add(key)
      continue
    }
    const owners = [surface.regionId, surface.sessionId, originalSourceInputOwnerKey(runtimeId, agentSessionId)]
    if (owners.some(id => state.agentComposerDrafts[id] || state.agentComposerNotes[id] || state.agentSteerQueues[id]?.length ||
      state.agentSteerInFlight[id] || state.pendingAgentLaunches[id])) continue
    result.set(tab, { runtimeId, agentSessionId, runId: member.runId })
  }
  return result
}

async function retirement(runtimeId: string, agentSessionId: string, unavailable: () => void) {
  const observed = await api.sessions.historySource({ runtimeId, agentSessionId }).catch(() => null)
  if (!observed || observed.issue) { unavailable(); return }
  const source = observed.source
  if ('runtimeId' in observed.reference && observed.reference.runtimeId === runtimeId &&
      observed.reference.agentSessionId === agentSessionId && source?.hostId === 'local' &&
      source.agentSessionId === agentSessionId && source.state === 'retired' && !source.pendingReopen &&
      typeof source.retiredAt === 'number') return source
}

/** One review per workbench. Readers can finish independently of restoration.
 * Revisit only their deferred Spaces, without polling or subscribing to Store updates. */
export function createRetiredSourceReview(spatial: DesktopSpatialPersistence, current: () => boolean,
  get: () => AppState, publish: (update: Pick<AppState, 'tabs'>) => void) {
  const waiting = new Set<string>(), pending = new Set<string>()
  let running = false, refresh = false, disconnected = false
  let generation = 0
  const active = () => current() && spatial.ready
  const unavailable = () => { disconnected = true }
  const review = { spatial, active, get, publish, waiting, pending, unavailable }

  async function drain() {
    if (running) return
    running = true
    try {
      while (active() && (refresh || pending.size)) {
        const started = generation
        const keys = refresh ? undefined : new Set(pending)
        if (refresh) { waiting.clear(); disconnected = false }
        refresh = false
        pending.clear()
        if (spatial.pendingChanges) await spatial.flush()
        if (!active() || spatial.pendingChanges) return
        await reconcile(review, keys)
        // A ready notification can race the previous connection's failed read.
        if (disconnected && started !== generation) refresh = true
      }
    } finally { running = false }
  }

  function check() {
    refresh = true
    void drain().catch(error => get().reportError(error))
  }

  function readerReady(key: string) {
    if (!waiting.has(key)) return
    const state = get(), source = state.mountedSpaceObservations[key], sessions = state.mountedSpaceSessions[key]
    if (source?.reading || source?.error || sessions?.reading || sessions?.error) return
    waiting.delete(key)
    pending.add(key)
    void drain().catch(error => get().reportError(error))
  }
  function retired(ids: ReadonlySet<string>) {
    if (!active() || !ids.size) return
    // A close receipt is only a signal. The same original proof and a fresh
    // check of saved inputs are still required before removing a mirror.
    for (const tab of Object.values(get().tabs)) {
      if (!tab.source || tab.layout.root.type !== 'leaf') continue
      const member = originalSourceProjectionAt(tab, tab.workspaceId, tab.id, tab.layout.root.regionId)
      if (member?.agentSessionId && ids.has(member.agentSessionId)) pending.add(spaceMountKey(tab.source.reference))
    }
    if (pending.size) void drain().catch(error => get().reportError(error))
  }
  return { check, readerReady, retired, connected() { generation++; if (disconnected) check() } }
}

type Review = {
  spatial: DesktopSpatialPersistence
  active(): boolean
  get(): AppState
  publish(update: Pick<AppState, 'tabs'>): void
  waiting: Set<string>
  pending: Set<string>
  unavailable(): void
}

/** Only detached mirrors on the connected owner. No remote inventory or Run action. */
async function reconcile({ spatial, active, get, publish, waiting, pending, unavailable }: Review, keys?: Set<string>) {
  const initial = spatial.current?.graph
  if (!initial) return
  const state = get(), mirrors = Object.values(state.tabs).filter(tab => tab.source && (!keys || keys.has(spaceMountKey(tab.source.reference))))
  if (!mirrors.length) return
  const candidates = detached(state, initial, mirrors, waiting)
  if (!candidates.size) return
  const owner = await api.spatial.owner().then(result => result.owner, () => null)
  if (owner?.availability !== 'connected') return unavailable()
  const bySession = new Map<string, WorkbenchTab[]>()
  for (const [tab, { runtimeId, agentSessionId }] of candidates) {
    if (runtimeId !== owner.runtimeId) continue
    const group = bySession.get(agentSessionId)
    if (group) group.push(tab)
    else bySession.set(agentSessionId, [tab])
  }
  const retired = new Map<WorkbenchTab, { at: number; first: string | undefined }>()
  for (const [agentSessionId, tabs] of bySession) {
    if (!active()) return
    const source = await retirement(owner.runtimeId, agentSessionId, unavailable)
    if (!source) continue
    // The Space can host foreign executions. Require the same local Session to
    // attest the exact Run, either at creation or at retirement.
    const first = source.history?.creation?.createdRun?.runId
    const checkedRuns = new Map<string, boolean>()
    for (const tab of tabs) {
      const { runId } = candidates.get(tab)!
      const binding = { agentSessionId, runId }
      const proof = retiredSessionBinding(binding, source)
      if (proof === 'inspectStop' && !checkedRuns.has(runId)) {
        // A retained Session need not have creation history. Ask Core whether
        // this exact Run retired, without issuing or continuing a Stop.
        if (!active()) return
        const last = await api.sessions.inspectStop({ kind: 'agent', hostId: 'local', agentSessionId, run: { runId } }).catch(() => null)
        if (!last) unavailable()
        checkedRuns.set(runId, retiredSessionBinding(binding, source, last) === 'finalRun')
      }
      if (proof === 'createdRun' || checkedRuns.get(runId)) retired.set(tab, { at: source.retiredAt!, first })
    }
  }
  if (!retired.size || !active()) return
  // A layout write can start during metadata reads. Join it at the next
  // decision boundary instead of dropping the review or replaying all reads.
  if (spatial.pendingChanges) await spatial.flush()
  const cut = spatial.current?.graph
  if (!active() || !cut || spatial.pendingChanges) return
  // A reopen or a newly retained view may have arrived during the scan.
  // Re-read only surviving candidates, once per Session, before publishing.
  const survivors = detached(get(), cut, retired.keys(), waiting)
  if (!survivors.size) return
  const checked = new Map<string, Awaited<ReturnType<typeof retirement>>>()
  for (const { agentSessionId } of survivors.values()) {
    if (!active()) return
    if (!checked.has(agentSessionId)) checked.set(agentSessionId, await retirement(owner.runtimeId, agentSessionId, unavailable))
  }
  if (!active()) return
  const current = await api.spatial.owner(owner.runtimeId).then(result => result.owner, () => null)
  if (current?.availability !== 'connected' || !sameSessionAuthority(owner, current)) return unavailable()
  if (!active()) return
  // Never wait on a save between the final identity check and publication.
  // A reopen or owner change during that write would invalidate this proof.
  if (spatial.pendingChanges) {
    for (const tab of survivors.keys()) pending.add(spaceMountKey(tab.source!.reference))
    return
  }
  const latest = spatial.current?.graph
  if (!latest) return
  const live = get(), removable = detached(live, latest, survivors.keys(), waiting)
  for (const [tab, member] of removable) {
    const proof = retired.get(tab)!, source = checked.get(member.agentSessionId)
    if (!source || source.retiredAt !== proof.at || source.history?.creation?.createdRun?.runId !== proof.first ||
        member.runId !== candidates.get(tab)!.runId) removable.delete(tab)
  }
  if (!removable.size) return
  const tabs = { ...live.tabs }
  for (const tab of removable.keys()) delete tabs[tab.id]
  publish({ tabs })
}
