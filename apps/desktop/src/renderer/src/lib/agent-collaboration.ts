import type { AgentMuxMessageEvent, AgentMuxMessageEventReference, AgentMuxSpawnRecord, AgentSessionHistoryDescriptor } from '@agentmux/core'
import type { SessionHistoryReference, SessionHistorySourceReference } from '../../../shared/contracts'
import type { FocusContext } from './focus-context'
import type { WorkspaceAgentMember } from './workspace-agent-scope'
import type { SpaceIconTarget } from './space-object-appearance'
import type { AgentMuxAgentParent } from '@agentmux/core/agent-derived-actions'
import type { FocusAgentCreations, FocusCreationPath } from './focus-agent-creations'

export type CollaborationSubject = SessionHistoryReference
export const collaborationSubjectKey = (subject: CollaborationSubject) => JSON.stringify([subject.hostId, subject.agentSessionId])
export type CollaborationArea = { id: string; name: string; kind: 'mote' | 'topic' | 'project' | 'category' | 'unplaced'; parentId?: string | null; iconTarget?: SpaceIconTarget; workspaceId?: string; hostId?: string; members: readonly string[]; affiliations?: ReadonlyMap<string, WorkspaceAgentMember>; issue?: string | null }
export type CollaborationReading = {
  subject: CollaborationSubject
  incarnation: string | null
  events: readonly AgentMuxMessageEvent[]
  spawns: readonly AgentMuxSpawnRecord[]
  /** Ephemeral page deltas for this reader; original flat rows remain the facts. */
  changes?: CollaborationChanges | undefined
}
export type CollaborationChanges = {
  previous: CollaborationChanges | undefined
  events: readonly AgentMuxMessageEvent[]
  spawns: readonly AgentMuxSpawnRecord[]
}
export type CollaborationEvidence =
  | { kind: 'communication'; id: string; subject: CollaborationSubject; incarnation: string | null; message: AgentMuxMessageEventReference; events: readonly AgentMuxMessageEvent[] }
  | { kind: 'creation'; id: string; subject: CollaborationSubject; record: AgentMuxSpawnRecord }
  | { kind: 'derivation'; id: string; subject: CollaborationSubject; parent: AgentMuxAgentParent }
  | { kind: 'supervision'; id: string; subject: CollaborationSubject; incarnation: string | null; events: readonly AgentMuxMessageEvent[] }
type Endpoints = { id: string; source: string; target: string }
export type RecordedCollaborationRelation = Endpoints & {
  kind: CollaborationEvidence['kind']; evidence: CollaborationEvidence[]; path?: never
}
type ProjectedPath = Endpoints & { kind: 'path'; evidence: []; path: FocusCreationPath }
export type CollaborationRelation = RecordedCollaborationRelation | ProjectedPath
export type CollaborationAgent = { id: string; subject: CollaborationSubject | null; reference?: SessionHistorySourceReference; sessionId: string; context?: FocusContext; providerId?: string; executorId?: string; provenance?: string; name?: string; tier?: 'active' | 'idle' | 'closed' | 'unknown'; lastActivityAt?: number | null; retiredAt?: number }

/** Areas choose membership before folding or viewport culling. A projected
 * path is a reading aid, never another spawn or a second direct derivation. */
export function collaborationCreationPaths(creation: FocusAgentCreations | undefined, members: ReadonlySet<string>,
  agents: ReadonlyMap<string, CollaborationAgent>): ProjectedPath[] {
  if (!creation?.index.direct.size) return []
  const endpoints = new Map<string, string | null>()
  for (const key of creation.ambiguous) endpoints.set(key, null)
  for (const id of members) {
    const subject = agents.get(id)?.subject
    if (!subject) continue
    const key = creation.originalKey(subject)
    if (creation.index.subject(key)) endpoints.set(key, endpoints.has(key) ? null : id)
  }
  const result: ProjectedPath[] = []
  for (const edge of creation.index.project(new Set(endpoints.keys())).values()) {
    if (edge.hops === 1) continue
    const source = endpoints.get(edge.parent), target = endpoints.get(edge.child)
    if (!source || !target) continue
    result.push({ source, target, id: JSON.stringify(['creation-path', source, target]), kind: 'path', evidence: [],
      path: creation.describe(edge) })
  }
  return result
}

/** Draw the direct derivations already qualified for Focus without rewriting the authenticated spawn records. */
export function collaborationDerivations(creation?: FocusAgentCreations) {
  const agents = new Map<string, CollaborationAgent>(), relations: RecordedCollaborationRelation[] = []
  if (!creation) return { agents, relations }
  // A retained Map member need not have a mounted Focus presentation.
  const original = (key: string) => {
    const context = creation.endpoint(key)
    if (context === null) return null
    const subject = creation.index.subject(key)
    if (subject?.hostId) return { hostId: subject.hostId, agentSessionId: subject.agentSessionId }
    return context ? { hostId: context.control?.hostId ?? context.hostId, agentSessionId: context.control?.agentSessionId ?? context.id } : null
  }
  for (const edge of creation.index.direct.values()) {
    const parent = edge.relation
    if (parent.kind === 'spawn') continue
    const subject = original(edge.child)
    if (!subject) continue
    const target = collaborationSubjectKey(subject)
    const creator = original(edge.parent)
    const source = creator ? collaborationSubjectKey(creator)
      : JSON.stringify(['runtime-reference', parent.owner.kind === 'runtime' ? parent.owner.runtimeId : '', parent.agentSessionId])
    if (source === target) continue
    if (!agents.has(source)) agents.set(source, creator ? { id: source, subject: creator, sessionId: creator.agentSessionId }
      : { id: source, subject: null, sessionId: parent.agentSessionId,
        ...(parent.owner.kind === 'runtime' ? { reference: { runtimeId: parent.owner.runtimeId, agentSessionId: parent.agentSessionId } } : {}) })
    const id = JSON.stringify(['derivation', source, target])
    relations.push({ id, source, target, kind: 'derivation', evidence: [{ id: parent.createOperationId, kind: 'derivation', subject, parent }] })
  }
  return { agents, relations }
}

/** Original owner + Session is identity. Display context IDs and area membership are not. */
export function collaborationAgents(contexts: readonly FocusContext[]): Map<string, CollaborationAgent> {
  const result = new Map<string, CollaborationAgent>()
  for (const context of contexts) if (context.control) {
    const subject = { hostId: context.control.hostId, agentSessionId: context.control.agentSessionId }, id = collaborationSubjectKey(subject)
    if (!result.has(id)) result.set(id, { id, subject, sessionId: subject.agentSessionId, context })
  }
  return result
}

/** A retained history descriptor as a Map member. Every load path converts through here so a
 * member's facts never depend on which path found it; only the provenance text differs. History
 * observes no activity, so lastActivityAt stays absent and retiredAt remains a lifecycle record. */
export function collaborationHistoryMember(source: AgentSessionHistoryDescriptor, provenance: string, name?: string): CollaborationAgent {
  const subject = { hostId: source.hostId, agentSessionId: source.agentSessionId }
  return { id: collaborationSubjectKey(subject), subject, sessionId: source.agentSessionId, ...(name === undefined ? {} : { name }),
    ...(source.history ? { providerId: source.history.providerId, executorId: source.history.executorId } : {}),
    tier: source.state === 'active' ? 'unknown' : 'closed', ...(source.retiredAt ? { retiredAt: source.retiredAt } : {}),
    provenance: source.state === 'deleted' ? `Record deleted · ${source.hostId}` : provenance }
}

type MessageContribution = { subject: CollaborationSubject; incarnation: string | null; ref: AgentMuxMessageEventReference; events: Map<number, AgentMuxMessageEvent> }
type CreationContribution = { subject: CollaborationSubject; record: AgentMuxSpawnRecord }
type SourceProjection = { reading: CollaborationReading; messages: Set<string>; creations: Set<string> }

/** Incremental, disposable projection of original rows. It performs no IO and owns no journal. */
export function createCollaborationProjector() {
  const sources = new Map<string, SourceProjection>()
  const messages = new Map<string, Map<string, MessageContribution>>()
  const creations = new Map<string, Map<string, CreationContribution>>()
  const retainedCreations = new Map<string, AgentSessionHistoryDescriptor>()
  const relationEvidence = new Map<string, Map<string, CollaborationEvidence>>()
  const dirtyRelations = new Map<string, { kind: CollaborationEvidence['kind']; source: string; target: string }>()
  const relations = new Map<string, RecordedCollaborationRelation>()
  const agentUses = new Map<string, number>()
  let agents = new Map<string, CollaborationAgent>(), relationList: RecordedCollaborationRelation[] = []
  let result = { agents, relations: relationList }, copiedAgents = false, relationsChanged = false
  function useAgent(agent: CollaborationAgent, delta: number) {
    const count = (agentUses.get(agent.id) ?? 0) + delta
    if (count > 0) agentUses.set(agent.id, count)
    else agentUses.delete(agent.id)
    if (count > 0 && !agents.has(agent.id) || count === 0 && agents.has(agent.id)) {
      if (!copiedAgents) { agents = new Map(agents); copiedAgents = true }
      if (count > 0) agents.set(agent.id, agent); else agents.delete(agent.id)
    }
  }
  const agent = (subject: CollaborationSubject): CollaborationAgent => ({ id: collaborationSubjectKey(subject), subject, sessionId: subject.agentSessionId })
  function setEvidence(kind: CollaborationEvidence['kind'], from: CollaborationAgent, to: CollaborationAgent, id: string, evidence?: CollaborationEvidence) {
    const relationId = JSON.stringify([kind, from.id, to.id])
    const held = relationEvidence.get(relationId) ?? new Map<string, CollaborationEvidence>()
    if (held.get(id) === evidence) return
    const existed = held.size > 0
    relationsChanged = true; dirtyRelations.set(relationId, { kind, source: from.id, target: to.id })
    if (evidence) held.set(id, evidence); else held.delete(id)
    if (held.size) {
      relationEvidence.set(relationId, held)
      if (!existed) { useAgent(from, 1); useAgent(to, 1) }
    } else {
      relationEvidence.delete(relationId)
      if (existed) { useAgent(from, -1); useAgent(to, -1) }
    }
  }

  function messageEvidence(id: string, previous?: MessageContribution) {
    const contributors = messages.get(id), first = contributors?.values().next().value as MessageContribution | undefined
    const owner = first ?? previous
    if (!owner) return
    const from = agent({ hostId: owner.subject.hostId, agentSessionId: owner.ref.senderSessionId })
    const to = agent({ hostId: owner.subject.hostId, agentSessionId: owner.ref.recipientSessionId })
    const events = new Map<number, AgentMuxMessageEvent>()
    if (contributors) for (const source of contributors.values()) for (const [sequence, event] of source.events) if (!events.has(sequence)) events.set(sequence, event)
    const ordered = [...events.values()].sort((a, b) => a.sequence - b.sequence)
    const communication = relationEvidence.get(JSON.stringify(['communication', from.id, to.id]))?.get(id)
    // Another participant may report the same immutable original event. Preserve the evidence owner and reference.
    const unchanged = first && communication?.kind === 'communication' && communication.subject === first.subject && communication.events.length === ordered.length && communication.events.every((event, index) => event.sequence === ordered[index]!.sequence)
    if (unchanged) return
    setEvidence('communication', from, to, id, first ? { kind: 'communication', id, subject: first.subject, incarnation: first.incarnation, message: first.ref, events: ordered } : undefined)
    const supervised = ordered.filter(event => event.kind === 'dispatch-open' || event.kind === 'dispatch-event')
    setEvidence('supervision', from, to, id, first && supervised.length ? { kind: 'supervision', id, subject: first.subject, incarnation: first.incarnation, events: supervised } : undefined)
  }
  function creationEvidence(id: string, previous?: CreationContribution) {
    const contributors = creations.get(id), first = contributors?.values().next().value as CreationContribution | undefined
    const owner = first ?? previous
    if (!owner) return
    const creator = owner.record.creation.createdBy, hostId = owner.subject.hostId
    const from = creator.owner.kind === 'local' ? agent({ hostId, agentSessionId: creator.agentSessionId }) : {
      id: JSON.stringify(['runtime-reference', creator.owner.runtimeId, creator.agentSessionId]), subject: null, reference: { runtimeId: creator.owner.runtimeId, agentSessionId: creator.agentSessionId }, sessionId: creator.agentSessionId, provenance: `Runtime ${creator.owner.runtimeId}` }
    const to = agent({ hostId, agentSessionId: owner.record.agentSessionId })
    const held = relationEvidence.get(JSON.stringify(['creation', from.id, to.id]))?.get(id)
    if (first && held?.kind === 'creation' && held.subject === first.subject && held.record === first.record) return
    setEvidence('creation', from, to, id, first ? { kind: 'creation', id, subject: first.subject, record: first.record } : undefined)
  }
  return (readings: readonly CollaborationReading[], retained: readonly AgentSessionHistoryDescriptor[] = []) => {
    copiedAgents = false; relationsChanged = false; dirtyRelations.clear()
    const active = new Set(readings.map(reading => collaborationSubjectKey(reading.subject)))
    const dirtyMessages = new Map<string, MessageContribution | undefined>(), dirtyCreations = new Map<string, CreationContribution | undefined>()
    function remove(key: string, held: SourceProjection) {
      for (const id of held.messages) { const group = messages.get(id)!; dirtyMessages.set(id, group.get(key)); group.delete(key); if (!group.size) messages.delete(id) }
      for (const id of held.creations) { const group = creations.get(id)!; dirtyCreations.set(id, group.get(key)); group.delete(key); if (!group.size) creations.delete(id) }
    }
    for (const [key, held] of sources) if (!active.has(key)) { remove(key, held); sources.delete(key) }
    for (const reading of readings) {
      const key = collaborationSubjectKey(reading.subject), old = sources.get(key)
      if (old?.reading === reading) continue
      let reset = !old || old.reading.incarnation !== reading.incarnation
      const changes: CollaborationChanges[] = []
      if (!reset && reading.changes !== old!.reading.changes) {
        let change = reading.changes
        while (change && change !== old!.reading.changes) { changes.push(change); change = change.previous }
        if (change !== old!.reading.changes) reset = true
      }
      // Standalone callers have original flat rows without the reader's page hints.
      if (!reading.changes && old && (reading.events !== old.reading.events || reading.spawns !== old.reading.spawns)) reset = true
      if (reset && old) remove(key, old)
      const held = reset ? { reading, messages: new Set<string>(), creations: new Set<string>() } : old!
      const eventPages = reset ? [reading.events] : changes.reverse().map(change => change.events)
      const spawnPages = reset ? [reading.spawns] : changes.map(change => change.spawns)
      const { hostId } = reading.subject
      for (const events of eventPages) for (const event of events) for (const ref of event.messages) {
        const id = JSON.stringify([hostId, reading.incarnation, ref.messageId])
        const group = messages.get(id) ?? new Map<string, MessageContribution>()
        const contribution = group.get(key) ?? { subject: reading.subject, incarnation: reading.incarnation, ref, events: new Map<number, AgentMuxMessageEvent>() }
        if (!contribution.events.has(event.sequence)) { contribution.events.set(event.sequence, event); dirtyMessages.set(id, undefined) }
        group.set(key, contribution); messages.set(id, group); held.messages.add(id)
      }
      for (const records of spawnPages) for (const record of records) {
        const id = JSON.stringify([hostId, record.agentSessionId]), group = creations.get(id) ?? new Map<string, CreationContribution>()
        group.set(key, { subject: reading.subject, record }); creations.set(id, group); held.creations.add(id); dirtyCreations.set(id, undefined)
      }
      held.reading = reading; sources.set(key, held)
    }
    const retainedIds = new Set<string>()
    for (const source of retained) {
      if (source.state === 'deleted') continue
      const creation = source.history?.creation
      if (!creation?.createdBy) continue
      const subject = { hostId: source.hostId, agentSessionId: source.agentSessionId }, id = collaborationSubjectKey(subject), key = `retained:${id}`
      retainedIds.add(id)
      if (retainedCreations.get(id) === source) continue
      retainedCreations.set(id, source)
      const record: AgentMuxSpawnRecord = { agentSessionId: source.agentSessionId, phase: source.state, currentRun: null,
        createdAt: source.history!.createdAt, creation: { ...creation, createdBy: creation.createdBy } }
      const group = creations.get(id) ?? new Map<string, CreationContribution>()
      group.set(key, { subject, record }); creations.set(id, group); dirtyCreations.set(id, undefined)
    }
    for (const id of retainedCreations.keys()) if (!retainedIds.has(id)) {
      const group = creations.get(id)!, key = `retained:${id}`
      dirtyCreations.set(id, group.get(key)); group.delete(key); if (!group.size) creations.delete(id)
      retainedCreations.delete(id)
    }
    for (const [id, previous] of dirtyMessages) messageEvidence(id, previous)
    for (const [id, previous] of dirtyCreations) creationEvidence(id, previous)
    for (const [id, endpoints] of dirtyRelations) {
      const evidence = relationEvidence.get(id)
      if (evidence) relations.set(id, { id, ...endpoints, evidence: [...evidence.values()] }); else relations.delete(id)
    }
    if (relationsChanged) relationList = [...relations.values()]
    if (result.agents !== agents || result.relations !== relationList) result = { agents, relations: relationList }
    return result
  }
}

/** One-shot use of the same original metadata projection; UI owners retain the projector. */
export function projectCollaboration(readings: readonly CollaborationReading[], originals: Map<string, CollaborationAgent>) {
  const result = createCollaborationProjector()(readings)
  return originals.size ? { ...result, agents: new Map([...result.agents, ...originals]) } : result
}

const recordedKinds = ['communication', 'creation', 'derivation', 'supervision'] as const
export const COLLABORATION_RELATION_KINDS = [...recordedKinds, 'path'] as const

/** Availability follows the loaded world, including kinds the user has hidden. */
export function collaborationRelationKinds(hasPaths: boolean): readonly CollaborationRelation['kind'][] {
  return hasPaths ? COLLABORATION_RELATION_KINDS : recordedKinds
}

/** Areas can overlap; each loaded relation keeps one source identity through folding. */
export function collaborationRelationsInScope(relations: readonly CollaborationRelation[], members: ReadonlySet<string>) {
  return relations.filter(relation => members.has(relation.source) || members.has(relation.target))
}

export function visibleCollaboration(relations: readonly CollaborationRelation[], kinds: ReadonlySet<CollaborationRelation['kind']>) {
  return kinds.size === COLLABORATION_RELATION_KINDS.length ? relations : relations.filter(relation => kinds.has(relation.kind))
}
