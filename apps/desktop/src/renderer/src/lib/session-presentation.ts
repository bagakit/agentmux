import { agentPresentationState, agentStatusLabel } from '@agentmux/client-ui/agent-presentation'
import { observeAgent } from '@agentmux/core/agent-status'
import { agentObservationInput, observeAgentSession } from './agent-observation'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { AgentSessionRecoveryCandidate, AppConfig, SessionSnapshot } from '../../../shared/contracts'
import type { AgentCatalogEntry, AgentStatus } from '@agentmux/core'
import { isNeedsYouState } from '@agentmux/client-ui/attention-vocabulary'
import { focusLaneForSession } from './agent-focus'
import { publishedScratchTopicPaths, publishedTopicDirectory, scratchTopicsForConfig, scratchTopicsForWorkspace, type ScratchTopicsSnapshot } from './scratch-topic-snapshots'
import { workspaceTopicForSession } from './workbench-tabs'
import { timelineInputVersion } from './session-timeline-patch'
import { firstPromptFromTimeline } from '@agentmux/client-ui/display-name'
import type { AgentTimelineSnapshot } from '../../../shared/contracts'
import type { SessionViewMode } from './session-state'

type PresentationSettings = Pick<AppConfig, 'hosts' | 'executors' | 'workspaces'> & {
  completion: Pick<AppConfig, 'messageToolCompletion' | 'composerShortcuts' | 'messageToolCollapseLongPastes'>
}

// IPC replaces the whole tree. Preserve only references to equal display sections
// so that the next unrelated notification cannot replay the same settings edit.
const settingsByReceipt = new WeakMap<AppConfig, PresentationSettings>()
export function sessionPresentationSettings({ config }: { config: AppConfig | null }) {
  if (!config) return null
  let settings = settingsByReceipt.get(config)
  if (!settings) {
    const { hosts, executors, composerShortcuts, messageToolCompletion } = config
    const completion = { ...(composerShortcuts && { composerShortcuts }), ...(messageToolCompletion && { messageToolCompletion }),
      messageToolCollapseLongPastes: config.messageToolCollapseLongPastes !== false }
    settings = { hosts, executors, workspaces: config.workspaces, completion }
    settingsByReceipt.set(config, settings)
  }
  return settings
}

type AgentSessionSnapshot = Extract<SessionSnapshot, { kind: 'agent' }>
type AgentPositions = number[] | { all: number[]; byHost: Map<string, number[]> }
type AgentPresentationPositions = ReadonlyMap<string, AgentPositions>
const agentPresentationPositions = new WeakMap<readonly SessionSnapshot[], AgentPresentationPositions>()
type SessionPresentationPositions = { byId: ReadonlyMap<string, number>; duplicates: ReadonlySet<string>; takeovers: readonly number[] }
class SessionPresentationIndex {
  private takeoverRows: readonly AgentSessionSnapshot[] | undefined

  constructor(private readonly sessions: readonly SessionSnapshot[], readonly positions: SessionPresentationPositions) {}

  get size(): number { return this.positions.byId.size }
  has(id: string): boolean { return this.positions.byId.has(id) }
  hasDuplicate(id: string): boolean { return this.positions.duplicates.has(id) }
  get(id: string): SessionSnapshot | undefined {
    const position = this.positions.byId.get(id)
    return position === undefined ? undefined : this.sessions[position]
  }
  *values(): IterableIterator<SessionSnapshot> {
    for (const position of this.positions.byId.values()) yield this.sessions[position]!
  }

  get takeovers(): readonly AgentSessionSnapshot[] {
    return this.takeoverRows ??= this.positions.takeovers.map(position => this.sessions[position] as AgentSessionSnapshot)
  }
}
const sessionIndexes = new WeakMap<readonly SessionSnapshot[], SessionPresentationIndex>()
const sessionReplacements = new WeakMap<readonly SessionSnapshot[], { before: WeakRef<readonly SessionSnapshot[]>; position: number }>()
type SessionPaths = {
  paths: ReadonlyMap<string, ReadonlyMap<string, readonly number[]>>
  rows: Map<readonly number[], readonly SessionSnapshot[]>
  children: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>>
}
const pathIndexes = new WeakMap<readonly SessionSnapshot[], SessionPaths>()
const NO_SESSIONS: readonly SessionSnapshot[] = []
const NO_PATHS: ReadonlySet<string> = new Set()

/** Provider ids name capabilities within the original execution Host's catalog. */
export function sessionProviderCatalogEntry(state: {
  providerCatalogsByHost: Readonly<Record<string, readonly AgentCatalogEntry[]>>
}, session: Pick<AgentSessionSnapshot, 'kind' | 'control' | 'providerId'> | { kind: 'terminal' } | undefined): AgentCatalogEntry | undefined {
  if (session?.kind === 'agent') {
    return state.providerCatalogsByHost[session.control.hostId]?.find(entry => entry.id === session.providerId)
  }
}

function sessionPresentations(sessions: readonly SessionSnapshot[]): SessionPresentationIndex {
  let index = sessionIndexes.get(sessions)
  if (!index) {
    const byId = new Map<string, number>(), takeovers: number[] = []
    const duplicates = new Set<string>()
    for (const [position, session] of sessions.entries()) {
      const id = session.id
      if (byId.has(id)) duplicates.add(id)
      byId.set(id, position)
      if (isTakeoverPresentation(session)) takeovers.push(position)
    }
    index = new SessionPresentationIndex(sessions, { byId, duplicates, takeovers })
    sessionIndexes.set(sessions, index)
  }
  return index
}

/** Shared lookup over the immutable Store projection; references remain owned by the Store. */
export function sessionPresentationById(sessions: readonly SessionSnapshot[]): Pick<SessionPresentationIndex, 'size' | 'has' | 'hasDuplicate' | 'get' | 'values'> {
  return sessionPresentations(sessions)
}

/** Null marks a conflicting presentation. Undefined leaves the saved/history route available. */
export function uniqueSessionPresentation(sessions: readonly SessionSnapshot[], id: string): SessionSnapshot | null | undefined {
  const index = sessionPresentations(sessions)
  return index.hasDuplicate(id) ? null : index.get(id)
}

export function recoveryPresentation(sessions: readonly SessionSnapshot[], hostId: string, agentSessionId: string) {
  const matches = agentSessionPresentationIndex(sessions).forAgent(hostId, agentSessionId)
  const match = matches[0]
  if (!match) return uniqueSessionPresentation(sessions, agentSessionId) === undefined ? undefined : null
  return matches.length === 1 && match.hostId === hostId && uniqueSessionPresentation(sessions, match.id) === match ? match : null
}

export type ExistingAgentTarget = { hostId: string; sessionId: string; presentationSessionId: string; runtimeId?: string | undefined }

/** A recipient is selected by its original control identity inside one exact presentation.
 * Input admission and any Run-specific requirements remain with the operation owner. */
export function selectedAgentSession(sessions: readonly SessionSnapshot[], target: ExistingAgentTarget) {
  const session = uniqueSessionPresentation(sessions, target.presentationSessionId)
  if (session?.kind === 'agent' && session.hostId === target.hostId &&
      session.control.hostId === target.hostId && session.control.agentSessionId === target.sessionId) return session
}

// A native Hook and its transcript can report the same turn in either order.
// Only the hidden display can defer their attribution. The Store keeps both sources.
function sameWorkingSource(before: AgentStatus['source'] | undefined, after: AgentStatus['source'] | undefined, turn: string | undefined) {
  return before === after || Boolean(turn && (before === 'native-hook' && after === 'native-transcript' ||
    before === 'native-transcript' && after === 'native-hook'))
}

// Store rows share immutable values. A new field is live unless explicitly
// deferred or compared separately, even if another field disappears with it.
function sameFieldsExcept<T extends object>(before: T, after: T, except: (key: keyof T) => boolean): boolean {
  for (const key of Object.keys(before) as (keyof T)[]) {
    if ((!Object.hasOwn(after, key) || !Object.is(before[key], after[key])) && !except(key)) return false
  }
  for (const key of Object.keys(after) as (keyof T)[]) {
    if (!Object.hasOwn(before, key) && !except(key)) return false
  }
  return true
}

/** A timeline append can advance only the receipt clock. An identical
 * replacement can signal expiry and must still reach the observation owner. */
export function onlyAgentSessionClockChanged(before: SessionSnapshot, after: SessionSnapshot): boolean {
  return before.kind === 'agent' && after.kind === 'agent' &&
    (before.updatedAt !== after.updatedAt || before.agentSessionUpdatedAt !== after.agentSessionUpdatedAt) &&
    sameFieldsExcept(before, after, key => key === 'updatedAt' || key === 'agentSessionUpdatedAt')
}

// Short status events can omit the turn. Diagnostic text never establishes its identity.
function sameWorkingDisplay(before: AgentStatus, after: AgentStatus, retainedTurn: string | undefined, deferDetail: boolean): boolean {
  return before.state === 'working' && after.state === 'working' && !before.failure && !after.failure &&
    (deferDetail || before.detail === after.detail) &&
    sameWorkingSource(before.source, after.source, retainedTurn) &&
    (before.nativeTurnId ?? retainedTurn) === (after.nativeTurnId ?? retainedTurn) &&
    sameFieldsExcept(before, after, key => key === 'observedAt' || key === 'evidenceRevision' || key === 'currentActivityRevision' ||
      key === 'stateEnteredAt' || key === 'detail' || key === 'nativeTurnId' || key === 'source')
}

// The caller already compared child rosters by identity. Let Core decide whether
// a revision supersedes current activity without scanning or copying the children.
function mainObservation(session: AgentSessionSnapshot, now: number) {
  const { subagentSessions: _children, ...main } = agentObservationInput(session)
  return observeAgent(main, now)
}

/** Hidden workfaces defer clocks, usage and ordinary working diagnostics until reveal. */
export function onlyAgentDisplayChanged(previous: SessionSnapshot | undefined, next: SessionSnapshot | undefined): boolean {
  if (previous?.kind !== 'agent' || next?.kind !== 'agent' || previous.control !== next.control) return false
  const before = previous.semanticStatus, after = next.semanticStatus
  const running = next.processState === 'running'
  const deferDetail = running && !previous.status.continuity && !next.status.continuity
  const workingDisplayContinues = before?.state === 'working' && !before.failure && before.nativeTurnId === after?.nativeTurnId &&
    running && next.status.state === 'working' && !next.status.failure &&
    sameWorkingSource(before.source, next.status.source, before.nativeTurnId)
  const retainedTurn = workingDisplayContinues ? before.nativeTurnId : undefined
  if (previous.status !== next.status) {
    if (!sameWorkingDisplay(previous.status, next.status, retainedTurn, deferDetail)) return false
  }
  if (before !== after) {
    if (next.status.state !== 'working' || !before || !after || before.stateEnteredAt !== after.stateEnteredAt ||
      !sameWorkingDisplay(before, after, retainedTurn, deferDetail)) return false
  }
  // A Hook can advance the binding clock without reporting a turn ID. The
  // handle and confirmation still compare below. Activity requires a known turn.
  if (previous.nativeBinding !== next.nativeBinding && (!workingDisplayContinues || !previous.nativeBinding || !next.nativeBinding ||
    !sameFieldsExcept(previous.nativeBinding, next.nativeBinding, key => key === 'observedAt' || key === 'run') ||
    previous.nativeBinding.run.runId !== next.control.run.runId || next.nativeBinding.run.runId !== next.control.run.runId)) return false
  const activityChanged = previous.currentActivity !== next.currentActivity || previous.mainSessionActivity !== next.mainSessionActivity
  if (activityChanged) {
    const handle = next.nativeHandle
    if (!retainedTurn || handle?.kind !== 'provider' || handle.providerId !== next.providerId) return false
    for (const key of ['currentActivity', 'mainSessionActivity'] as const) {
      const prior = previous[key], current = next[key]
      if (!prior && !current) continue
      if (!prior || !current || current.state !== 'active' || current.nativeTurnId !== retainedTurn ||
        current.run.runId !== next.control.run.runId || current.nativeSessionId !== handle.sessionId ||
        prior.run.runId !== current.run.runId || !sameFieldsExcept(prior, current, field =>
          field === 'observedAt' || field === 'evidenceRevision' || field === 'sequence' || field === 'hookReceiptId' || field === 'run')) return false
    }
  }
  // Model and account observations feed the toolbar and avatar. Actual
  // configuration, input authority and receipts remain live in every view.
  if (!sameFieldsExcept(previous, next, key =>
    key === 'updatedAt' || key === 'agentSessionUpdatedAt' || key === 'status' || key === 'semanticStatus' ||
    (workingDisplayContinues && key === 'retainedTaskActivityAt') ||
    key === 'turnUsage' || key === 'contextWindowUsage' || key === 'nativeInformation' || key === 'nativeTurnModel' ||
    key === 'nativeBinding' || key === 'currentActivity' || key === 'mainSessionActivity')) return false
  if (!activityChanged && previous.status === next.status && before === after) return true
  // Activity notices also include the time of the last known observation.
  const now = Date.now()
  const from = mainObservation(previous, now), to = mainObservation(next, now)
  if ((activityChanged || previous.status.source !== next.status.source || before?.source !== after?.source) &&
    (to.semantic !== 'active' || to.mainSession?.semantic !== 'active')) return false
  // Unconfirmed children can make an idle main's aggregate activity unknown.
  if (next.nativeSubagents && to.semantic === 'idle') return false
  return !from.reason && !to.reason && from.semantic === to.semantic && from.mainSession?.semantic === to.mainSession?.semantic &&
    sameWorkingSource(from.mainSession?.source, to.mainSession?.source, retainedTurn) &&
    (from.mainSession?.nativeTurnId ?? retainedTurn) === (to.mainSession?.nativeTurnId ?? retainedTurn)
}

/** Reveal reads the current row even if the hidden selector skipped intermediate updates. */
export function createSessionWorkfaceSelector(sessionId: string, visible: boolean) {
  let observed: SessionSnapshot | undefined
  let presented: SessionSnapshot | undefined
  return (state: { sessions: readonly SessionSnapshot[] }): SessionSnapshot | undefined => {
    const next = sessionPresentationById(state.sessions).get(sessionId)
    if (next !== observed) {
      observed = next
      if (visible || !onlyAgentDisplayChanged(presented, next)) presented = next
    }
    return presented
  }
}

function isTakeoverPresentation(session: SessionSnapshot): boolean {
  return session.kind === 'agent' && Boolean(session.creation?.takeover)
}

type Candidates = AgentSessionRecoveryCandidate[]
type CandidateIndex = {
  sessions: Map<string, AgentSessionRecoveryCandidate>
  directories: Map<string, Set<AgentSessionRecoveryCandidate>>
}
const candidateIndexes = new WeakMap<Candidates, CandidateIndex>()
const candidateKey = (hostId: string, value: string) => JSON.stringify([hostId, value])

function addCandidate(index: CandidateIndex, candidate: AgentSessionRecoveryCandidate) {
  const { hostId, agentSessionId, workspacePath } = candidate
  index.sessions.set(candidateKey(hostId, agentSessionId), candidate)
  const path = candidateKey(hostId, workspacePath)
  let rows = index.directories.get(path)
  if (!rows) index.directories.set(path, rows = new Set())
  rows.add(candidate)
}

function indexOfCandidates(candidates: Candidates): CandidateIndex {
  const cached = candidateIndexes.get(candidates)
  if (cached) return cached
  const index: CandidateIndex = { sessions: new Map(), directories: new Map() }
  for (const candidate of candidates) addCandidate(index, candidate)
  candidateIndexes.set(candidates, index)
  return index
}

export function recoveryCandidateFor(candidates: Candidates, hostId: string, agentSessionId: string) {
  return indexOfCandidates(candidates).sessions.get(candidateKey(hostId, agentSessionId))
}

export function replaceRecoveryCandidate(candidates: Candidates, previous: AgentSessionRecoveryCandidate, next?: AgentSessionRecoveryCandidate) {
  const position = candidates.indexOf(previous)
  if (position < 0) return candidates
  const result = candidates.slice()
  if (next) result[position] = next
  else result.splice(position, 1)
  const index = candidateIndexes.get(candidates)
  if (!index) return result
  candidateIndexes.delete(candidates)
  const key = candidateKey(previous.hostId, previous.workspacePath)
  const rows = index.directories.get(key)!
  rows.delete(previous)
  if (!rows.size) index.directories.delete(key)
  index.sessions.delete(candidateKey(previous.hostId, previous.agentSessionId))
  if (next) addCandidate(index, next)
  candidateIndexes.set(result, index)
  return result
}

export function createRecoveryCandidateSelector(hostId: string, paths: readonly string[], ids: readonly string[]) {
  const directories = paths.map(path => candidateKey(hostId, path))
  const subjects = ids.map(id => candidateKey(hostId, id))
  let previous: Candidates | undefined
  let selected: Candidates = []
  return ({ recoveryCandidates }: { recoveryCandidates: Candidates }) => {
    if (previous === recoveryCandidates || !directories.length && !subjects.length) return selected
    previous = recoveryCandidates
    const index = indexOfCandidates(recoveryCandidates)
    const own = new Set<AgentSessionRecoveryCandidate>()
    for (const key of directories) for (const row of index.directories.get(key) ?? []) own.add(row)
    for (const key of subjects) {
      const row = index.sessions.get(key)
      if (row) own.add(row)
    }
    selected = [...own]
    return selected
  }
}

export function sessionTakeoverPresentations(sessions: readonly SessionSnapshot[]): readonly AgentSessionSnapshot[] {
  return sessionPresentations(sessions).takeovers
}

/** The index owns positions only. Each lookup reads the requested immutable snapshot. */
export function agentSessionPresentationIndex(sessions: readonly SessionSnapshot[]) {
  let positions = agentPresentationPositions.get(sessions)
  if (!positions) {
    const indexed = new Map<string, AgentPositions>()
    // Only collisions need a second key. Preserve the original order for unqualified lookups.
    const addHost = (byHost: Map<string, number[]>, position: number, hostId: string) => {
      const rows = byHost.get(hostId)
      if (rows) rows.push(position)
      else byHost.set(hostId, [position])
    }
    for (const [position, session] of sessions.entries()) {
      const agentSessionId = presentedAgentId(session)
      if (agentSessionId === undefined) continue
      for (const id of session.id === agentSessionId ? [session.id] : [session.id, agentSessionId]) {
        let matches = indexed.get(id)
        if (!matches) { indexed.set(id, [position]); continue }
        if (Array.isArray(matches)) {
          matches = { all: matches, byHost: new Map() }
          indexed.set(id, matches)
          const first = matches.all[0]!
          addHost(matches.byHost, first, sessions[first]!.control.hostId)
        }
        matches.all.push(position)
        addHost(matches.byHost, position, session.control.hostId)
      }
    }
    positions = indexed
    agentPresentationPositions.set(sessions, positions)
  }
  const index = positions
  const positionsOf = (id: string) => {
    const matches = index.get(id)
    return Array.isArray(matches) ? matches : matches?.all
  }
  const read = (position: number) => sessions[position] as AgentSessionSnapshot
  function positionsForAgent(hostId: string, agentSessionId: string): readonly number[] {
    const matches = index.get(agentSessionId)
    const slots = Array.isArray(matches) ? matches : matches?.byHost.get(hostId)
    return slots?.filter(position => {
      const { control } = read(position)
      return control.hostId === hostId && control.agentSessionId === agentSessionId
    }) ?? []
  }
  return {
    has: (id: string) => index.has(id),
    positionsForAgent,
    get: (id: string): readonly AgentSessionSnapshot[] | undefined => positionsOf(id)?.map(read),
    forAgent: (hostId: string, agentSessionId: string) => positionsForAgent(hostId, agentSessionId).map(read)
  }
}

function presentedAgentId(session: SessionSnapshot): string | undefined {
  return session.kind === 'agent' && session.control.kind === 'agent' ? session.control.agentSessionId : undefined
}

/** For projections that keep all presentation identities in their original positions. */
export function retainAgentPresentationPositions(previous: readonly SessionSnapshot[], next: SessionSnapshot[]): SessionSnapshot[] {
  const positions = agentPresentationPositions.get(previous)
  if (positions) agentPresentationPositions.set(next, positions)
  return next
}

export function replaceSessionPresentation(sessions: SessionSnapshot[], current: SessionSnapshot, next: SessionSnapshot): SessionSnapshot[] {
  const position = sessions.indexOf(current)
  return position < 0 ? sessions : replaceSessionPresentationAt(sessions, position, next)
}

/** Use the position resolved against this exact immutable snapshot. */
export function replaceSessionPresentationAt(sessions: SessionSnapshot[], position: number, next: SessionSnapshot): SessionSnapshot[] {
  const current = sessions[position]!
  const updated = sessions.slice()
  updated[position] = next
  if (current.id !== next.id) return updated
  const positions = sessionIndexes.get(sessions)?.positions
  if (positions && isTakeoverPresentation(current) === isTakeoverPresentation(next)) {
    // Bind existing positions to the new array. Earlier readers keep their own snapshot.
    sessionIndexes.set(updated, new SessionPresentationIndex(updated, positions))
  }
  const paths = pathIndexes.get(sessions)
  if (paths && current.hostId === next.hostId && current.workspacePath === next.workspacePath) {
    // A status or timeline update preserves directory membership. Only the
    // positions are shared. Materialized rows belong to this exact snapshot.
    pathIndexes.set(updated, { ...paths, rows: new Map() })
  }
  sessionReplacements.set(updated, { before: new WeakRef(sessions), position })
  return presentedAgentId(current) === presentedAgentId(next) && current.control.hostId === next.control.hostId
    ? retainAgentPresentationPositions(sessions, updated) : updated
}

/** Only the exact preceding collection proves which slot changed, even for duplicate presentation IDs. */
export function sessionPresentationReplacementPosition(before: readonly SessionSnapshot[], next: readonly SessionSnapshot[]): number | undefined {
  const replacement = sessionReplacements.get(next)
  return replacement?.before.deref() === before ? replacement.position : undefined
}

export function sessionPresentationReplacementOwner(before: readonly SessionSnapshot[], next: readonly SessionSnapshot[]): string | undefined {
  const position = sessionPresentationReplacementPosition(before, next)
  return position === undefined ? undefined : next[position]!.id
}

/** Directory consumers lazily share one path projection per immutable Session snapshot. */
function indexSessionPaths(sessions: readonly SessionSnapshot[]): SessionPaths {
  let indexed = pathIndexes.get(sessions)
  if (!indexed) {
    const byHost = new Map<string, Map<string, number[]>>()
    const childrenByHost = new Map<string, Map<string, Set<string>>>()
    let position = 0
    for (const { hostId, workspacePath } of sessions) {
      const host = byHost.get(hostId) ?? new Map<string, number[]>()
      const atPath = host.get(workspacePath) ?? []
      atPath.push(position++); host.set(workspacePath, atPath); byHost.set(hostId, host)
      const parent = workspacePath.slice(0, Math.max(workspacePath.lastIndexOf('/'), workspacePath.lastIndexOf('\\')))
      const children = childrenByHost.get(hostId) ?? new Map<string, Set<string>>()
      const atParent = children.get(parent) ?? new Set<string>()
      atParent.add(workspacePath); children.set(parent, atParent); childrenByHost.set(hostId, children)
    }
    indexed = { paths: byHost, children: childrenByHost, rows: new Map() }; pathIndexes.set(sessions, indexed)
  }
  return indexed
}

export function sessionPresentationsAtPath(sessions: readonly SessionSnapshot[], hostId: string, path: string): readonly SessionSnapshot[] {
  const index = indexSessionPaths(sessions)
  const positions = index.paths.get(hostId)?.get(path)
  if (!positions) return NO_SESSIONS
  let rows = index.rows.get(positions)
  if (!rows) {
    rows = positions.map(position => sessions[position]!)
    index.rows.set(positions, rows)
  }
  return rows
}

/** Original direct-child directories only; membership remains the resource owner's decision. */
export function sessionPresentationChildPaths(sessions: readonly SessionSnapshot[], hostId: string, parent: string): ReadonlySet<string> {
  return indexSessionPaths(sessions).children.get(hostId)?.get(parent) ?? NO_PATHS
}

/** Only a valid own preference is explicit; opaque Session IDs also name Object properties. */
export function storedSessionViewMode(viewModes: Readonly<Record<string, SessionViewMode>>, sessionId: string): SessionViewMode | null {
  const mode = Object.hasOwn(viewModes, sessionId) ? viewModes[sessionId] : undefined
  return mode === 'terminal' || mode === 'activity' ? mode : null
}

/** The original Run's structured prompt route only informs presentation here. */
export function structuredSessionViewMode(session: SessionSnapshot | undefined): SessionViewMode | null {
  return session?.kind === 'agent' && session.structuredPromptInput ? 'activity' : null
}

/** An explicit choice wins, then the Run's route, then the workface default. */
export function effectiveSessionViewMode(state: {
  viewModes: Readonly<Record<string, SessionViewMode>>; sessions: readonly SessionSnapshot[]
  config: AppConfig | null; scratchTopicSnapshots: Readonly<Record<string, ScratchTopicsSnapshot>>
}, sessionId: string): SessionViewMode {
  const explicit = storedSessionViewMode(state.viewModes, sessionId)
  if (explicit !== null) return explicit
  const session = sessionPresentationById(state.sessions).get(sessionId)
  const structured = structuredSessionViewMode(session)
  if (structured !== null) return structured
  return workspaceViewMode(state, session).mode
}

function workspaceViewMode(state: Parameters<typeof effectiveSessionViewMode>[0], session: SessionSnapshot | undefined) {
  if (!session) return { mode: 'terminal' as const, workspaceId: undefined }
  const paths = publishedScratchTopicPaths(scratchTopicsForConfig(state.config, state.scratchTopicSnapshots))
  const { workspace, topicId } = workspaceTopicForSession(state.config, session, paths)
  const mode: SessionViewMode = focusLaneForSession(topicId, scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace)) === 'pmo' ? 'activity' : 'terminal'
  return { mode, workspaceId: workspace?.id }
}

// Status, output and activity clocks cannot change a Region's presentation mode.
const viewModeLocation = ['kind', 'hostId', 'workspacePath'] as const
export function sameSessionViewModeSource(a: SessionSnapshot | undefined, b: SessionSnapshot | undefined) {
  return structuredSessionViewMode(a) === structuredSessionViewMode(b) && viewModeLocation.every(key => a?.[key] === b?.[key])
}

/** A retained consumer checks cheap facts first, before walking directory observations. */
export function createSessionViewModeSelector(sessionId: string) {
  let previous: readonly unknown[] | undefined
  let selected: ReturnType<typeof workspaceViewMode> | undefined
  let owner: ScratchTopicsSnapshot | undefined
  return (state: Parameters<typeof effectiveSessionViewMode>[0]): SessionViewMode => {
    const explicit = storedSessionViewMode(state.viewModes, sessionId)
    if (explicit !== null) return explicit
    const session = sessionPresentationById(state.sessions).get(sessionId)
    const structured = structuredSessionViewMode(session)
    if (structured !== null) return structured
    const scratch = publishedTopicDirectory(state.scratchTopicSnapshots[SCRATCH_WORKSPACE_ID])
    const current = selected?.workspaceId ? publishedTopicDirectory(state.scratchTopicSnapshots[selected.workspaceId]) : undefined
    const facts = [sessionPresentationSettings(state)?.workspaces, scratch?.scope, scratch?.topics, ...viewModeLocation.map(key => session?.[key])]
    if (!selected || !previous || facts.some((fact, i) => fact !== previous![i]) ||
      current?.topics !== owner?.topics || current?.scope !== owner?.scope) {
      selected = workspaceViewMode(state, session)
      owner = selected.workspaceId ? publishedTopicDirectory(state.scratchTopicSnapshots[selected.workspaceId]) : undefined
      previous = facts
    }
    return selected.mode
  }
}

/** Revision also covers preview appends that mutate the same timeline object. */
export function createFirstPromptSelector(sessionId: string) {
  let previous: symbol | undefined
  let prompt: string | null = null
  return (state: { timelines: Readonly<Record<string, AgentTimelineSnapshot>> }): string | null => {
    const timeline = state.timelines[sessionId], version = timelineInputVersion(timeline)
    if (previous !== version) {
      prompt = firstPromptFromTimeline(timeline)
      previous = version
    }
    return prompt
  }
}

/** Human-readable status uses the same facts in Focus and a projected coordination context.
 * An Agent is read through its Core observation, so a running Agent whose native activity says idle
 * reads Idle, and a missing or stale activity signal is named instead of the bare process state. */
export function sessionStatusLabel(session: SessionSnapshot, now = Date.now(), language: 'en' | 'zh' = 'en'): string {
  if (session.kind !== 'agent') return agentStatusLabel(session, language)
  return agentPresentationState(session, observeAgentSession(session, now), false, language).stateLabel
}
