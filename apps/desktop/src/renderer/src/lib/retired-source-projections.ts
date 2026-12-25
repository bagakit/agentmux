import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { spaceMountKey } from '../../../shared/space-mount'
import type { AppState } from '../store'
import { api } from './api'
import { originalSourceInputOwnerKey, originalSourceProjectionAt, originalSourceSessionId } from './original-space-navigation'
import { acceptsMountedSnapshot, mountedSpaceInput } from './space-mount-view'
import type { WorkbenchTab } from './workbench-tabs'

/** A Space has one carrier. Its selected Zone and sibling readers can change
 * independently of this Tab. Index their original members once per Space. */
function retainedMembers(state: AppState, source: NonNullable<WorkbenchTab['source']>): Set<string> | null {
  const key = spaceMountKey(source.reference)
  const observed = state.mountedSpaceObservations[key], reader = state.mountedSpaceSessions[key]
  if (observed && (observed.reading || observed.error || !observed.snapshot || !acceptsMountedSnapshot(source, observed.snapshot)) ||
      reader?.reading || reader?.error) return null
  try {
    const input = mountedSpaceInput(state.mountedSpaceInputs, key)
    if (!input || input.target.hostId !== 'local' || input.view || input.memberInputs !== undefined ||
        input.launchers !== undefined || Object.keys(input.drafts).length) return null
  } catch { return null } // Unknown private input stays with its view.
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
function detached(state: AppState, graph: AgentMuxSpatialGraph, tabs: Iterable<WorkbenchTab>) {
  const placed = new Set(Object.values(state.layouts).flatMap(layout => layout.groups.flatMap(group => group.tabOrder)))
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
    if (!mounts.has(key)) mounts.set(key, retainedMembers(state, source))
    const held = mounts.get(key)
    if (!held || held.has(source.tabId) || held.has(member.regionId) || held.has(agentSessionId) || state.pendingAgentLaunches[agentSessionId]) continue
    const owners = [surface.regionId, surface.sessionId, originalSourceInputOwnerKey(runtimeId, agentSessionId)]
    if (owners.some(id => state.agentComposerDrafts[id] || state.agentComposerNotes[id] || state.agentSteerQueues[id]?.length ||
      state.agentSteerInFlight[id] || state.pendingAgentLaunches[id])) continue
    result.set(tab, { runtimeId, agentSessionId, runId: member.runId })
  }
  return result
}

async function retirement(runtimeId: string, agentSessionId: string) {
  const observed = await api.sessions.historySource({ runtimeId, agentSessionId }).catch(() => null)
  const source = observed?.source
  if (observed && !observed.issue && 'runtimeId' in observed.reference && observed.reference.runtimeId === runtimeId &&
      observed.reference.agentSessionId === agentSessionId && source?.hostId === 'local' &&
      source.agentSessionId === agentSessionId && source.state === 'retired' && !source.pendingReopen &&
      typeof source.retiredAt === 'number') return source
}

/** Only detached mirrors on the connected owner. No remote inventory or Run action. */
export async function reconcileRetiredSourceProjections(get: () => AppState, graph: () => AgentMuxSpatialGraph | undefined,
  publish: (update: Pick<AppState, 'tabs'>) => void): Promise<void> {
  const initial = graph()
  if (!initial) return
  const state = get(), mirrors = Object.values(state.tabs).filter(tab => tab.source)
  if (!mirrors.length) return
  const candidates = detached(state, initial, mirrors)
  if (!candidates.size) return
  const owner = await api.spatial.owner().then(result => result.owner, () => null)
  if (owner?.availability !== 'connected') return
  const bySession = new Map<string, WorkbenchTab[]>()
  for (const [tab, { runtimeId, agentSessionId }] of candidates) {
    if (runtimeId !== owner.runtimeId) continue
    const group = bySession.get(agentSessionId)
    if (group) group.push(tab)
    else bySession.set(agentSessionId, [tab])
  }
  const retired = new Map<WorkbenchTab, { at: number; first: string | undefined }>()
  for (const [agentSessionId, tabs] of bySession) {
    if (!graph()) return
    const source = await retirement(owner.runtimeId, agentSessionId)
    if (!source) continue
    // The Space can host foreign executions. Require the same local Session to
    // attest the exact Run, either at creation or at retirement.
    const first = source.history?.creation?.createdRun?.runId
    const checkLast = tabs.some(tab => candidates.get(tab)!.runId !== first)
    const last = checkLast ? await api.sessions.creation('local', agentSessionId).catch(() => null) : null
    const finalRun = last?.kind === 'retired-agent' && last.agentSessionId === agentSessionId && last.hostId === 'local' &&
      last.observedAt === source.retiredAt ? last.run.runId : undefined
    for (const tab of tabs) {
      const { runId } = candidates.get(tab)!
      if (runId === first || runId === finalRun) retired.set(tab, { at: source.retiredAt!, first })
    }
  }
  if (!retired.size) return
  const cut = graph()
  if (!cut) return
  // A reopen or a newly retained view may have arrived during the scan.
  // Re-read only surviving candidates, once per Session, before publishing.
  const survivors = detached(get(), cut, retired.keys())
  if (!survivors.size) return
  const checked = new Map<string, Awaited<ReturnType<typeof retirement>>>()
  for (const { agentSessionId } of survivors.values()) {
    if (!graph()) return
    if (!checked.has(agentSessionId)) checked.set(agentSessionId, await retirement(owner.runtimeId, agentSessionId))
  }
  const current = await api.spatial.owner(owner.runtimeId).then(result => result.owner, () => null)
  const latest = graph()
  if (!latest || current?.availability !== 'connected' || current.runtimeId !== owner.runtimeId || current.ownerInstanceId !== owner.ownerInstanceId) return
  const live = get(), removable = detached(live, latest, survivors.keys())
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
