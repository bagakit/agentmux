import { agentPresentationState, agentStatusLabel } from '@agentmux/client-ui/agent-presentation'
import { observeAgentSession } from './agent-observation'
import { scratchTopicsForConfig } from './scratch-topic-snapshots'
import type { AppConfig, SessionSnapshot } from '../../../shared/contracts'
import type { AgentCatalogEntry } from '@agentmux/core'
import { isNeedsYouState } from '@agentmux/client-ui/attention-vocabulary'
import { focusLaneForSession } from './agent-focus'
import { scratchTopicsForWorkspace, type ScratchTopicsSnapshot } from './scratch-topic-snapshots'
import { topicIdForSession, workspaceForSession } from './workbench-tabs'
import { firstPromptFromTimeline } from '@agentmux/client-ui/display-name'
import { shallow } from 'zustand/shallow'
import type { AgentTimelineSnapshot } from '../../../shared/contracts'
import type { SessionViewMode } from './session-state'

type AgentSessionSnapshot = Extract<SessionSnapshot, { kind: 'agent' }>
type AgentPresentationPositions = ReadonlyMap<string, readonly number[]>
const agentPresentationPositions = new WeakMap<readonly SessionSnapshot[], AgentPresentationPositions>()
type SessionPresentationPositions = { byId: ReadonlyMap<string, number>; duplicates: ReadonlySet<string>; takeovers: readonly number[] }
class SessionPresentationIndex {
  private takeoverRows: readonly AgentSessionSnapshot[] | undefined

  constructor(private readonly sessions: readonly SessionSnapshot[], readonly positions: SessionPresentationPositions) {}

  get size(): number { return this.positions.byId.size }
  has(id: string): boolean { return this.positions.byId.has(id) }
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
  paths: ReadonlyMap<string, ReadonlyMap<string, readonly SessionSnapshot[]>>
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
export function sessionPresentationById(sessions: readonly SessionSnapshot[]): Pick<SessionPresentationIndex, 'size' | 'has' | 'get' | 'values'> {
  return sessionPresentations(sessions)
}

/** Null marks a conflicting presentation. Undefined leaves the saved/history route available. */
export function uniqueSessionPresentation(sessions: readonly SessionSnapshot[], id: string): SessionSnapshot | null | undefined {
  const index = sessionPresentations(sessions)
  return index.positions.duplicates.has(id) ? null : index.get(id)
}

/** Captured activity and repeated Core facts can advance clocks without changing a workface. */
export function onlyAgentActivityTimeChanged(previous: SessionSnapshot | undefined, next: SessionSnapshot | undefined): boolean {
  if (previous?.kind !== 'agent' || next?.kind !== 'agent' || previous.control !== next.control) return false
  const clocksUnchanged = previous.updatedAt === next.updatedAt && previous.agentSessionUpdatedAt === next.agentSessionUpdatedAt
  if (previous.status !== next.status) {
    // Completion and diagnostics consume observation time as part of their result.
    if (previous.status.state !== 'working' || next.status.state !== 'working' || previous.status.failure || next.status.failure) return false
    const { observedAt: previousAt, ...previousFacts } = previous.status
    const { observedAt: nextAt, ...nextFacts } = next.status
    if (previousAt === nextAt && clocksUnchanged || !shallow(previousFacts, nextFacts)) return false
  } else if (clocksUnchanged) return false
  const keys = Object.keys(previous) as (keyof AgentSessionSnapshot)[]
  return keys.length === Object.keys(next).length && keys.every(key =>
    key === 'updatedAt' || key === 'agentSessionUpdatedAt' || key === 'status' ||
    Object.hasOwn(next, key) && Object.is(previous[key], next[key]))
}

/** Hidden workfaces hold a stable display result across clock-only changes. Reveal reads the current row. */
export function createSessionWorkfaceSelector(sessionId: string, visible: boolean) {
  let observed: SessionSnapshot | undefined
  let presented: SessionSnapshot | undefined
  return (state: { sessions: readonly SessionSnapshot[] }): SessionSnapshot | undefined => {
    const next = sessionPresentationById(state.sessions).get(sessionId)
    if (next !== observed) {
      observed = next
      if (visible || !onlyAgentActivityTimeChanged(presented, next)) presented = next
    }
    return presented
  }
}

function isTakeoverPresentation(session: SessionSnapshot): boolean {
  return session.kind === 'agent' && Boolean(session.creation?.takeover)
}

export function sessionTakeoverPresentations(sessions: readonly SessionSnapshot[]): readonly AgentSessionSnapshot[] {
  return sessionPresentations(sessions).takeovers
}

/** The index owns positions only. Each lookup reads the requested immutable snapshot. */
export function agentSessionPresentationIndex(sessions: readonly SessionSnapshot[]) {
  let positions = agentPresentationPositions.get(sessions)
  if (!positions) {
    const indexed = new Map<string, number[]>()
    for (const [position, session] of sessions.entries()) {
      const agentSessionId = presentedAgentId(session)
      if (agentSessionId === undefined) continue
      for (const id of session.id === agentSessionId ? [session.id] : [session.id, agentSessionId]) {
        const matches = indexed.get(id)
        if (matches) matches.push(position)
        else indexed.set(id, [position])
      }
    }
    positions = indexed
    agentPresentationPositions.set(sessions, positions)
  }
  const index = positions
  return {
    has: (id: string) => index.has(id),
    positionsOf: (id: string): readonly number[] => index.get(id) ?? [],
    get: (id: string): readonly AgentSessionSnapshot[] | undefined =>
      index.get(id)?.map(position => sessions[position] as AgentSessionSnapshot)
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
  if (position < 0) return sessions
  const updated = sessions.slice()
  updated[position] = next
  if (current.id !== next.id) return updated
  const positions = sessionIndexes.get(sessions)?.positions
  if (positions && isTakeoverPresentation(current) === isTakeoverPresentation(next)) {
    // Bind existing positions to the new array. Earlier readers keep their own snapshot.
    sessionIndexes.set(updated, new SessionPresentationIndex(updated, positions))
  }
  sessionReplacements.set(updated, { before: new WeakRef(sessions), position })
  return presentedAgentId(current) === presentedAgentId(next) ? retainAgentPresentationPositions(sessions, updated) : updated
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
    const byHost = new Map<string, Map<string, SessionSnapshot[]>>()
    const childrenByHost = new Map<string, Map<string, Set<string>>>()
    for (const session of sessions) {
      const host = byHost.get(session.hostId) ?? new Map<string, SessionSnapshot[]>()
      const atPath = host.get(session.workspacePath) ?? []
      atPath.push(session); host.set(session.workspacePath, atPath); byHost.set(session.hostId, host)
      const parent = session.workspacePath.slice(0, Math.max(session.workspacePath.lastIndexOf('/'), session.workspacePath.lastIndexOf('\\')))
      const children = childrenByHost.get(session.hostId) ?? new Map<string, Set<string>>()
      const atParent = children.get(parent) ?? new Set<string>()
      atParent.add(session.workspacePath); children.set(parent, atParent); childrenByHost.set(session.hostId, children)
    }
    indexed = { paths: byHost, children: childrenByHost }; pathIndexes.set(sessions, indexed)
  }
  return indexed
}

export function sessionPresentationsAtPath(sessions: readonly SessionSnapshot[], hostId: string, path: string): readonly SessionSnapshot[] {
  return indexSessionPaths(sessions).paths.get(hostId)?.get(path) ?? NO_SESSIONS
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
  return session && focusLaneForSession(topicIdForSession(state.config, session, scratchTopicsForConfig(state.config, state.scratchTopicSnapshots)),
    scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspaceForSession(state.config, session, scratchTopicsForConfig(state.config, state.scratchTopicSnapshots)))) === 'pmo'
    ? 'activity' : 'terminal'
}

/** A retained consumer checks cheap facts first, before walking directory observations. */
export function createSessionViewModeSelector(sessionId: string) {
  let previous: readonly unknown[] | undefined
  let mode: SessionViewMode = 'terminal'
  return (state: Parameters<typeof effectiveSessionViewMode>[0]): SessionViewMode => {
    const explicit = storedSessionViewMode(state.viewModes, sessionId)
    if (explicit !== null) return explicit
    const session = sessionPresentationById(state.sessions).get(sessionId)
    const facts = [state.config, state.scratchTopicSnapshots, session?.kind, session?.hostId, session?.workspacePath,
      structuredSessionViewMode(session)]
    if (!previous || facts.some((fact, i) => fact !== previous![i])) {
      mode = effectiveSessionViewMode(state, sessionId)
      previous = facts
    }
    return mode
  }
}

/** Revision also covers preview appends that mutate the same timeline object. */
export function createFirstPromptSelector(sessionId: string) {
  let previous: readonly unknown[] | undefined
  let prompt: string | null = null
  return (state: { timelines: Readonly<Record<string, AgentTimelineSnapshot>> }): string | null => {
    const timeline = state.timelines[sessionId]
    const facts = [timeline, timeline?.revision, timeline?.items, timeline?.items.length]
    if (!previous || facts.some((fact, i) => fact !== previous![i])) {
      prompt = firstPromptFromTimeline(timeline)
      previous = facts
    }
    return prompt
  }
}

/** Human-readable status uses the same facts in Focus and a projected coordination context.
 * An Agent is read through its Core observation, so a running Agent whose native activity says idle
 * reads Idle, and a missing or stale activity signal is named instead of the bare process state. */
export function sessionStatusLabel(session: SessionSnapshot, now = Date.now()): string {
  if (session.kind !== 'agent') return agentStatusLabel(session)
  return agentPresentationState(session, observeAgentSession(session, now), false).stateLabel
}
