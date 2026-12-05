import type { CollaborationLocate } from '../lib/collaboration-map-camera'
import { Button } from '@agentmux/client-ui/components/Button'
import { retainedFocusContext } from '../lib/focus-context'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { createCollaborationAreasSelector } from '../lib/collaboration-areas'
import type { WorkspaceAgentScopeState } from '../lib/workspace-agent-scope'
import type { AgentMuxRpcResult, AgentSessionHistoryDescriptor } from '@agentmux/core'
import { MailboxOriginalMessage } from './MailboxCollaboration'
import { collaborationWorkfaces } from '../lib/collaboration-workface'
import { sameWorkbenchProjectionSelection, type WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { useWorkbenchDocumentVisibility } from '../lib/workbench-window-registry'
import { useWorkbenchDocument } from '../lib/workbench-document'
import type { FocusContext } from '../lib/focus-context'
import { agentContextForSession } from '../lib/focus-context'
import { agentRegionExecution, useAppStore } from '../store'
import { workspaceForSession, topicIdForSession, workspaceTopicForSession } from '../lib/workbench-tabs'
import { workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { scratchTopicsForConfig, scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { focusLaneForSession } from '../lib/agent-focus'
import { uniqueSessionPresentation } from '../lib/session-presentation'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { collaborationAgents, collaborationCreationPaths, collaborationDerivations, collaborationHistoryMember, collaborationRelationsInScope, collaborationSubjectKey, COLLABORATION_RELATION_KINDS, createCollaborationProjector, visibleCollaboration, type CollaborationAgent, type CollaborationArea, type CollaborationEvidence, type CollaborationRelation, type CollaborationSubject } from '../lib/agent-collaboration'
import { useCollaborationReading, type CollaborationSource } from '../lib/use-collaboration-reading'
import { createFocusContextIdentitySelector } from '../lib/focus-context-identity'
import { createFocusGoalLinksSelector } from '../lib/focus-goal-links'
import { WorkbenchPresentationContext, useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { api } from '../lib/api'
import { AgentCollaborationGraph, CollaborationLegend, type CollaborationSelection } from './AgentCollaborationGraph'
import { collaborationPathTitle, collaborationRelationSummary, collaborationRelationVisibility } from '../lib/collaboration-relation-presentation'
import { FocusRelationKey } from './FocusRelationMark'
import { MailboxA2A } from './MailboxA2A'
import type { CollaborationMapTarget } from '../lib/collaboration-map-navigation'
import { useFocusHistorySources, type FocusHistoryCatalogue } from '../lib/focus-history-sources'
import { focusCreationStepLabel, type FocusAgentCreations, type FocusCreationPath } from '../lib/focus-agent-creations'
import { useCollaborationIdentities, resolveCollaborationIdentities } from '../lib/use-collaboration-identities'
import { CollaborationMapToolbar } from './CollaborationMapToolbar'
import { collaborationAgentPresentation, collaborationAgentName, createCollaborationSessionSelector } from '../lib/collaboration-map-presentation'

const allKinds: ReadonlySet<CollaborationRelation['kind']> = new Set(COLLABORATION_RELATION_KINDS)

type MapAddressing = { history: FocusHistoryCatalogue; scope: ReadonlySet<string> | undefined; creation: FocusAgentCreations; tools: HTMLElement | null; reading: HTMLElement | null;
  onSelectWorkface: ((context: FocusContext, reference: WorkbenchProjectionSelection) => boolean | void) | undefined
  selected: CollaborationSubject | undefined; onSelect(id: string): void; locate: { agentId: string; token: object } | undefined }
type MapActions = { onOpen(context: FocusContext, reference: WorkbenchProjectionSelection): void;
  onViewInFocus(subject: CollaborationSubject, presentationSessionId?: string): void }
type WorkfaceChoice = { intent: 'select' | 'open'; context: FocusContext; locations: WorkbenchProjectionSelection[] }
export function AgentCollaborationMap({ request, active = true, addressing, ...actions }: MapActions & {
  request: CollaborationMapTarget | null; active?: boolean; addressing?: MapAddressing
}) {
  const presented = useWorkbenchPresentationActive()
  const documentVisible = useWorkbenchDocumentVisibility(useWorkbenchDocument())
  const enabled = active && presented && documentVisible
  return request ? <CollaborationReadingMap request={request} visible={active} enabled={enabled} addressing={addressing} {...actions} /> : null
}

// Deliver both visibility edges. While parked, keep the camera and selection without
// running the graph for fresh Focus props. Closing the request still unmounts it.
const CollaborationReadingMap = memo(function CollaborationReadingMap({ request, visible, enabled, addressing, onOpen, onViewInFocus }: MapActions & {
  request: CollaborationMapTarget; visible: boolean; enabled: boolean; addressing: MapAddressing | undefined
}) {
  const ownHistory = useFocusHistorySources(enabled && !addressing)
  const history = addressing?.history ?? ownHistory
  type Facts = WorkspaceAgentScopeState & { names: ReturnType<typeof useAppStore.getState>['agentNames'] }
  const selectSessions = useMemo(createCollaborationSessionSelector, [])
  const retainedFacts = useRef<Facts | null>(null)
  const facts = useAppStore(useShallow(state => {
    if (!enabled && retainedFacts.current) return retainedFacts.current
    retainedFacts.current = { sessions: selectSessions(state.sessions), config: state.config, scratchTopicSnapshots: state.scratchTopicSnapshots, names: state.agentNames,
      tabs: state.tabs, layouts: state.layouts, spaceZoneBindings: state.spaceZoneBindings, workbenchSpaceSelection: state.workbenchSpaceSelection,
      topicCategories: state.topicCategories, projectGroups: state.projectGroups, spatialRequests: state.spatialRequests }
    return retainedFacts.current
  }))
  const subjectKey = request.kind === 'focus' ? collaborationSubjectKey(request.subject) : undefined
  const addressedKey = addressing?.selected && collaborationSubjectKey(addressing.selected)
  const memberScope = addressing?.scope
  const inScope = useCallback((id: string) => !memberScope || memberScope.has(id) || subjectKey === id, [memberScope, subjectKey])
  const focusAddress = addressing?.onSelect
  const selectWorkface = addressing?.onSelectWorkface
  const [navigation, setNavigation] = useState<WorkfaceChoice | null>(null)
  const [visibleIds, setVisibleIds] = useState<readonly string[]>([])
  const reportVisible = useCallback((ids: readonly string[]) => setVisibleIds(previous => previous.length === ids.length && previous.every((id, index) => id === ids[index]) ? previous : ids), [])
  const [peeked, setPeeked] = useState<string | null>(null)
  const previewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const previewAgent = useCallback((id: string | null) => { clearTimeout(previewTimer.current); if (id) setPeeked(id); else previewTimer.current = setTimeout(() => setPeeked(null), 220) }, [])
  useEffect(() => () => clearTimeout(previewTimer.current), [])
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(Boolean(subjectKey))
  const [locate, setLocate] = useState<CollaborationLocate>()
  const [selection, setSelection] = useState<CollaborationSelection>(subjectKey ? { kind: 'agent', id: subjectKey } : null)
  const [kinds, setKinds] = useState<ReadonlySet<CollaborationRelation['kind']>>(allKinds)
  const areaSelector = useMemo(() => createCollaborationAreasSelector(agentRegionExecution), [])
  const catalogCache = useRef(new Map<string, { source: object; name: string | undefined; agent: CollaborationAgent }>())
  const catalog = useMemo(() => {
    const result = new Map<string, CollaborationAgent>(), sessions = new Map<string, Facts['sessions'][number]>(), descriptors = new Map<string, AgentSessionHistoryDescriptor>()
    for (const session of facts.sessions) if (session.kind === 'agent') {
      const subject = { hostId: session.control.hostId, agentSessionId: session.control.agentSessionId }, id = collaborationSubjectKey(subject)
      if (!result.has(id)) {
        const name = facts.names[session.id], held = catalogCache.current.get(id)
        const presentation = held?.source === session && held.name === name ? held.agent : collaborationAgentPresentation(session, name)
        const agent = held && held.agent.name === presentation.name && held.agent.tier === presentation.tier && held.agent.lastActivityAt === presentation.lastActivityAt && held.agent.providerId === presentation.providerId && held.agent.executorId === presentation.executorId ? held.agent : { id, subject, sessionId: subject.agentSessionId, ...presentation }
        catalogCache.current.set(id, { source: session, name, agent }); result.set(id, agent)
      }
      if (session.hostId === subject.hostId && !sessions.has(id)) sessions.set(id, session)
    }
    for (const source of history.sources) {
      const id = collaborationSubjectKey({ hostId: source.hostId, agentSessionId: source.agentSessionId })
      descriptors.set(id, source)
      if (!result.has(id)) result.set(id, collaborationHistoryMember(source, source.state === 'retired' ? 'Retired Session' : 'Retained Session · Current Run unconfirmed', facts.names[source.agentSessionId] ?? source.agentSessionId))
    }
    for (const id of catalogCache.current.keys()) if (!result.has(id)) catalogCache.current.delete(id)
    return { agents: result, sessions, history: descriptors }
  }, [facts.sessions, facts.names, history.sources])
  const scope = useMemo(() => areaSelector(facts, request.kind === 'space' ? request : undefined, catalog.history), [areaSelector, facts, request, catalog.history])
  const areaReferences = useMemo(() => {
    const result = new Map<string, CollaborationAgent>()
    for (const area of scope.areas) for (const [id, member] of area.affiliations ?? []) if (!result.has(id)) result.set(id, { id, subject: member.subject, sessionId: member.subject.agentSessionId })
    return result
  }, [scope.areas])
  useEffect(() => {
    const target = subjectKey ?? addressedKey
    setSelection(target ? { kind: 'agent', id: target } : null)
    setNavigation(null)
    setCollapsed(false)
    setDetailsOpen(Boolean(subjectKey))
    if (subjectKey) focusAddress?.(subjectKey)
    setLocate({ token: request, neighborhood: request.kind === 'focus' && Boolean(request.neighborhood), ...(subjectKey ? { agentId: subjectKey } : { areaIds: scope.current }) })
  }, [request])
  // The initial Focus address seeds a new request. Later workspace changes
  // must not overwrite the Agent or relation the user is reading in the map.
  const requestedLocate = addressing?.locate
  useEffect(() => {
    if (!requestedLocate) return
    setNavigation(null)
    setLocate(requestedLocate)
    setSelection({ kind: 'agent', id: requestedLocate.agentId })
    setCollapsed(false)
    setDetailsOpen(true)
    setSourcesOpen(false)
  }, [requestedLocate])
  useEffect(() => {
    if (!selectWorkface) setNavigation(current => current?.intent === 'select' ? null : current)
  }, [selectWorkface])
  const wanted = useMemo(() => new Set([...visibleIds, ...(peeked ? [peeked] : []), ...(detailsOpen && selection?.kind === 'agent' ? [selection.id] : [])].filter(inScope)),
    [visibleIds, detailsOpen, selection, peeked, inScope])
  const subjects = useMemo(() => [...wanted].flatMap(id => { const subject = (catalog.agents.get(id) ?? areaReferences.get(id))?.subject; return subject ? [subject] : subjectKey === id && request.kind === 'focus' ? [request.subject] : [] }), [wanted, catalog, areaReferences, request, subjectKey])
  const activityScope = useRef<ReadonlySet<string>>(new Set())
  const reading = useCollaborationReading(subjects, enabled, activityScope)
  const project = useMemo(createCollaborationProjector, [])
  const recordedFacts = useMemo(() => project(reading.facts, history.sources), [project, reading.facts, history.sources])
  const derivations = useMemo(() => collaborationDerivations(addressing?.creation), [addressing?.creation])
  const recorded = useMemo(() => ({ agents: new Map([...areaReferences, ...derivations.agents, ...recordedFacts.agents]),
    relations: derivations.relations.length ? [...recordedFacts.relations, ...derivations.relations] : recordedFacts.relations
  }), [recordedFacts, areaReferences, derivations])
  const metadata = useCollaborationIdentities(recorded.agents, wanted, catalog.agents, enabled, facts.config?.hosts)
  const resolved = useMemo(() => resolveCollaborationIdentities(recorded, metadata.reads, catalog.agents), [recorded, metadata.reads, catalog.agents])
  const descriptors = useMemo(() => new Map([...resolved.sources, ...catalog.history]), [resolved.sources, catalog.history])
  const contextDemand = useMemo(() => new Set([...wanted].map(id => resolved.aliases.get(id) ?? id)), [wanted, resolved.aliases])
  const contextCache = useRef(new Map<string, { session: Facts['sessions'][number] | AgentSessionHistoryDescriptor; name: string | undefined; workspace: ReturnType<typeof workspaceForSession>; topicId: ReturnType<typeof topicIdForSession>; context: FocusContext }>())
  const previousHeldContexts = useRef<FocusContext[]>([]), previousContexts = useRef<FocusContext[]>([])
  const heldContexts = useMemo(() => {
    const topics = scratchTopicsForConfig(facts.config, facts.scratchTopicSnapshots)
    // Retained marks still show live metadata after leaving body demand. Refresh
    // only demanded or previously held identities, without consulting timelines.
    const refresh = new Set([...contextDemand, ...contextCache.current.keys()])
    for (const id of refresh) {
      const session = catalog.sessions.get(id)
      if (!session || session.kind !== 'agent') {
        const source = descriptors.get(id)
        if (!source) continue
        const key = id, old = contextCache.current.get(key), name = facts.names[source.agentSessionId]
        if (old?.session === source && old.name === name) continue
        const context = retainedFocusContext(source, name)
        contextCache.current.set(key, { session: source, name, workspace: undefined, topicId: null, context })
        continue
      }
      const key = id, old = contextCache.current.get(key), name = facts.names[session.id]
      const workspace = workspaceForSession(facts.config, session, topics), topicId = topicIdForSession(facts.config, session, topics)
      if (old && old.session === session && old.name === name && old.workspace === workspace && old.topicId === topicId) continue
      const context = { ...agentContextForSession(session, undefined, name, workspace, topicId), recap: undefined }
      contextCache.current.set(key, { session, name, workspace, topicId, context })
    }
    for (const id of contextCache.current.keys()) if (!catalog.sessions.has(id) && !descriptors.has(id)) contextCache.current.delete(id)
    const rows = [...contextCache.current.values()].map(value => value.context)
    if (previousHeldContexts.current.length !== rows.length || rows.some((row, index) => row !== previousHeldContexts.current[index])) previousHeldContexts.current = rows
    return previousHeldContexts.current
  }, [catalog.sessions, descriptors, facts.config, facts.scratchTopicSnapshots, facts.names, contextDemand])
  const contexts = useMemo(() => {
    const rows = [...contextDemand].flatMap(id => contextCache.current.get(id)?.context ?? [])
    if (previousContexts.current.length !== rows.length || rows.some((row, index) => row !== previousContexts.current[index])) previousContexts.current = rows
    return previousContexts.current
  }, [heldContexts, contextDemand])
  const originals = useMemo(() => {
    const result = collaborationAgents(heldContexts)
    for (const context of heldContexts) if (!context.control) {
      const id = collaborationSubjectKey({ hostId: context.hostId, agentSessionId: context.id })
      const agent = catalog.agents.get(id) ?? resolved.agents.get(id)
      if (agent && descriptors.has(id) && !catalog.sessions.has(id)) result.set(id, { ...agent, context })
    }
    return result
  }, [heldContexts, catalog.agents, descriptors, catalog.sessions, resolved.agents])
  const overlays = useRef(new Map<string, { base: CollaborationAgent | undefined; context: FocusContext | undefined; agent: CollaborationAgent }>())
  const agents = useMemo(() => {
    const result = new Map([...resolved.agents, ...catalog.agents])
    for (const [id, agent] of originals) {
      const base = result.get(id), old = overlays.current.get(id)
      const merged = old && old.base === base && old.context === agent.context ? old.agent : { ...base, ...agent }
      overlays.current.set(id, { base, context: agent.context, agent: merged }); result.set(id, merged)
    }
    for (const id of overlays.current.keys()) if (!originals.has(id)) overlays.current.delete(id)
    return result
  }, [resolved.agents, catalog.agents, originals])
  const affiliation = useMemo(() => areaSelector(facts, request.kind === 'space' ? request : undefined, descriptors), [areaSelector, facts, request, descriptors])
  const areas = useMemo<readonly CollaborationArea[]>(() => {
    const placed = new Set(affiliation.areas.flatMap(area => area.members)), unplaced: string[] = [], unresolved: string[] = []
    for (const [id, agent] of agents) if (!placed.has(id)) (agent.subject ? unplaced : unresolved).push(id)
    const all = [...affiliation.areas, ...(unplaced.length ? [{ id: 'retained-unplaced', name: 'Area unconfirmed', kind: 'unplaced' as const, members: unplaced }] : []),
      ...(unresolved.length ? [{ id: 'unresolved-references', name: 'Unresolved references', kind: 'unplaced' as const, members: unresolved }] : [])]
    if (!memberScope) return all
    return all.map(area => ({ ...area, members: area.members.filter(inScope) }))
  }, [affiliation.areas, agents, memberScope, inScope])
  // The notification scope follows original displayed identities; it never expands history/body demand.
  activityScope.current = useMemo(() => new Set([...agents.values()].flatMap(agent => agent.subject ? [collaborationSubjectKey(agent.subject)] : [])), [agents])
  const resolvedSelection = useMemo(() => {
    if (!selection) return null
    const original = (id: string) => resolved.aliases.get(id) ?? id
    const relatedIds = selection.relatedIds && [...new Set(selection.relatedIds.map(original))]
    return { ...selection, id: original(selection.id), ...(relatedIds && { relatedIds }) }
  }, [selection, resolved.aliases])
  const members = useMemo(() => new Set(areas.flatMap(area => area.members)), [areas])
  const paths = useMemo(() => collaborationCreationPaths(addressing?.creation, members, agents), [addressing?.creation, members, agents])
  const hasPaths = paths.length > 0
  const loadedRelations = useMemo(() => [...collaborationRelationsInScope(resolved.relations, members), ...paths], [resolved.relations, members, paths])
  const relations = useMemo(() => visibleCollaboration(loadedRelations, kinds), [loadedRelations, kinds])
  const identitySelector = useMemo(createFocusContextIdentitySelector, []), goalSelector = useMemo(createFocusGoalLinksSelector, [])
  const retainedIdentities = useRef<ReturnType<ReturnType<typeof createFocusContextIdentitySelector>>>(new Map())
  const identities = useAppStore(useShallow(state => {
    if (!enabled) return retainedIdentities.current
    retainedIdentities.current = identitySelector(workbenchSelectionCatalog(state), state.tabs, contexts, state.config, state.layouts, agentRegionExecution)
    return retainedIdentities.current
  })), goals = useAppStore(state => goalSelector(state, enabled))
  const selectedAgent = resolvedSelection?.kind === 'agent' ? agents.get(resolvedSelection.id) : undefined
  const selectedAffiliations = selectedAgent ? areas.filter(area => area.kind !== 'unplaced' && area.affiliations?.has(selectedAgent.id)) : []
  const selectedMetadata = selectedAgent ? [...metadata.reads].find(([id]) => (resolved.aliases.get(id) ?? id) === selectedAgent.id) : undefined
  const selectedRelation = resolvedSelection?.kind === 'relation' ? loadedRelations.find(relation => relation.id === resolvedSelection.id) ?? resolved.relations.find(relation => relation.id === resolvedSelection.id) : undefined
  const grouped = useMemo(() => {
    const ids = resolvedSelection?.relatedIds
    if (!ids || ids.length < 2) return []
    const members = new Set(ids)
    return loadedRelations.filter(relation => members.has(relation.id))
  }, [resolvedSelection, loadedRelations])
  const open = useCallback((context: FocusContext, intent: WorkfaceChoice['intent'] = 'open', chosen?: WorkbenchProjectionSelection) => {
    const state = useAppStore.getState()
    const session = uniqueSessionPresentation(state.sessions, context.id)
    const current = session?.kind === 'agent' && session.hostId === context.control?.hostId &&
      session.control.hostId === context.control.hostId && session.control.agentSessionId === context.control.agentSessionId
    const locations = intent === 'open' || current
      ? collaborationWorkfaces(state, context, agentRegionExecution) : []
    const target = chosen ? locations.find(location => sameWorkbenchProjectionSelection(location, chosen))
      : locations.length === 1 ? locations[0] : undefined
    if (target && intent === 'open') {
      setNavigation(null)
      onOpen(context, target)
    } else if (target && selectWorkface && selectWorkface(context, target) !== false) {
      setNavigation(null)
    } else {
      setCollapsed(false)
      setNavigation({ intent, context, locations })
    }
  }, [onOpen, selectWorkface])
  const areaIssues = useMemo(() => areas.filter(area => area.issue), [areas])
  const areaIssueCount = areaIssues.length + Number(Boolean(scope.issue))
  const issues = reading.sources.reduce((count, source) => count + Object.keys(source.issues).length + Number(Boolean(source.observationIssue)), Number(Boolean(history.error)))
  const metadataIssues = [...metadata.reads].filter(([, read]) => read.issue)
  const sourceIssues = issues + metadataIssues.length + areaIssueCount
  const loading = history.loading || reading.sources.some(source => source.loading.length) || [...metadata.reads.values()].some(read => read.loading)
  const mapPresentation = useMemo(() => ({ active: enabled, retainedRegionId: null }), [enabled])
  const select = useCallback((value: CollaborationSelection) => {
    setCollapsed(false); setSelection(value); setDetailsOpen(Boolean(value)); setSourcesOpen(false); setNavigation(null)
    if (value?.kind === 'agent' && agents.get(value.id)?.subject) focusAddress?.(value.id)
  }, [agents, focusAddress])
  const activateAgent = useCallback((id: string) => {
    select({ kind: 'agent', id })
    // Compact marks need no mounted card. Resolve only this occurrence now,
    // never defer an automatic workspace switch until a reader finishes.
    const session = catalog.sessions.get(id)
    if (selectWorkface && session?.kind === 'agent') {
      const { workspace, topicId } = workspaceTopicForSession(facts.config, session, scratchTopicsForConfig(facts.config, facts.scratchTopicSnapshots))
      if (focusLaneForSession(topicId, scratchTopicsForWorkspace(facts.scratchTopicSnapshots, workspace)) === 'execution') {
        const context = agents.get(id)?.context ?? agentContextForSession(session, undefined, facts.names[session.id], workspace, topicId)
        open(context, 'select')
      }
    }
  }, [select, selectWorkface, catalog.sessions, facts.config, facts.scratchTopicSnapshots, facts.names, agents, open])
  const locateAgent = useCallback((id: string) => { select({ kind: 'agent', id }); setLocate({ token: {}, agentId: id }) }, [select])
  const selectedAgentId = selectedAgent?.id
  const loadedAgentRelations = useMemo(() => selectedAgentId
    ? loadedRelations.filter(relation => relation.source === selectedAgentId || relation.target === selectedAgentId)
    : [], [loadedRelations, selectedAgentId])
  const visibleAgentRelations = visibleCollaboration(loadedAgentRelations, kinds)
  const connectionVisibility = collaborationRelationVisibility(loadedRelations.length, relations.length)
  const clearFilters = <Button type="button" onClick={() => setKinds(allKinds)}>Clear relation filters</Button>
  const toolbar = <CollaborationMapToolbar embedded={Boolean(addressing)} active={enabled} agents={agents} hasPaths={hasPaths} selectedKinds={kinds} onToggleKind={kind => setKinds(previous => { const next = new Set(previous); if (!next.delete(kind)) next.add(kind); return next })}
        onLocate={locateAgent} sourcesOpen={sourcesOpen} onSources={() => { setCollapsed(false); setSourcesOpen(value => !value); setNavigation(null) }} issues={sourceIssues} loading={loading} connectionVisibility={connectionVisibility} participants={subjects.length}
        onRefresh={() => { history.refresh(); for (const [id] of metadataIssues) metadata.retry(id); for (const subject of subjects) reading.act(subject, 'refresh') }} />
  const readingOpen = detailsOpen || sourcesOpen || Boolean(navigation)
  const inspectorRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (inspectorRef.current) inspectorRef.current.scrollTop = 0
  }, [selection, navigation])
  const choosingSelected = navigation?.context.control && selectedAgent?.id === collaborationSubjectKey(navigation.context.control)
  const choices = navigation ? <section className="collaboration-navigation" aria-label="Original workface locations">
    {!choosingSelected ? <h4>{navigation.context.name}</h4> : null}
    {navigation.locations.length ? <><p>Choose a workface.</p>{navigation.locations.map(location =>
      <Button key={JSON.stringify(location)} type="button" onClick={() => open(navigation.context, navigation.intent, location)}>
        {facts.config?.workspaces.find(workspace => workspace.id === location.displayWorkspaceId)?.name ?? location.displayWorkspaceId} · {location.groupId} · {location.tabId} · {location.regionId}
      </Button>)}</> : <p role="status">Original workface location is unconfirmed. Its identity and reading remain available.</p>}
    <Button type="button" onClick={() => open(navigation.context, navigation.intent)}>Refresh locations</Button>
    <Button type="button" onClick={() => setNavigation(null)}>Dismiss</Button>
  </section> : null
  const areaNotice = areaIssueCount ? <AreaIssues areas={areaIssues} scopeIssue={scope.issue} title={scope.title} /> : null
  const inspector = (
    <aside ref={inspectorRef} className="collaboration-inspector" aria-label="Collaboration details" hidden={!readingOpen || collapsed}><button type="button" className="icon-button collaboration-inspector__close" aria-label="Close map details" onClick={() => { setDetailsOpen(false); setSourcesOpen(false); setNavigation(null) }}><SemanticIcon name="action.close" size={14} /></button>
      {!choosingSelected ? choices : null}
      {sourcesOpen ? <>
        <div className="collaboration-inspector__heading"><span className="collaboration-inspector__eyebrow">Map</span><h3>Sources</h3><p>{agents.size} Agents · Connections: {connectionVisibility}</p></div>
        {loadedRelations.length > relations.length ? clearFilters : null}
        <p>{loading ? 'Reading original records…' : `${reading.sources.length} participants observed`} · Loaded records only</p>
        {selection ? <Button type="button" onClick={() => setSourcesOpen(false)}><SemanticIcon name="navigation.previous" size={13} />Back to selection</Button> : null}
        {areaNotice}
        <div className="collaboration-sources">{reading.sources.map(source => <Source key={collaborationSubjectKey(source.subject)} source={source} onAction={action => reading.act(source.subject, action)} />)}</div>
        {metadataIssues.map(([id, read]) => <p role="status" key={id}>{read.reference.agentSessionId}: {read.issue}<Button type="button" onClick={() => metadata.retry(id)}>Retry identity</Button></p>)}
        {history.error ? <p role="status">History: {history.error}<Button type="button" onClick={history.refresh}>Retry history</Button></p> : null}
      </> : null}
      <div hidden={sourcesOpen} inert={sourcesOpen}>{selectedAgent ? <div className="collaboration-agent-reading">
        <div>
        <div className="collaboration-inspector__heading"><span className="collaboration-inspector__eyebrow">Agent</span><h3>{collaborationAgentName(selectedAgent)}</h3></div>
        <div className="collaboration-inspector__actions">{selectedAgent.subject ? <Button type="button"
          onClick={() => onViewInFocus(selectedAgent.subject!, selectedAgent.context?.id)}><SemanticIcon name="navigation.focus" size={13} />View in Focus</Button> : null}<Button type="button" onClick={() => locateAgent(selectedAgent.id)}><SemanticIcon name="action.locate" size={13} />Locate</Button>
          {selectedAgent.context?.control ? <Button type="button" onClick={() => open(selectedAgent.context!)}><SemanticIcon name="navigation.space" size={13} />Open workface</Button> : null}</div>
        {choosingSelected ? choices : null}
        {!selectedAgent.context?.control ? <p>Original workface is not confirmed by this record.</p> : null}
        <details className="collaboration-identity"><summary>Identity</summary><p>{selectedAgent.provenance ?? selectedAgent.subject?.hostId} · <code>{selectedAgent.sessionId}</code></p></details>
        {selectedMetadata?.[1].loading ? <p role="status">Reading original identity…</p> : selectedMetadata?.[1].issue ? <p role="status">{selectedMetadata[1].issue}<Button type="button" onClick={() => metadata.retry(selectedMetadata[0])}>Retry identity</Button></p> : null}
        {descriptors.get(selectedAgent.id)?.history ? <dl className="collaboration-identity"><dt>Provider</dt><dd>{descriptors.get(selectedAgent.id)!.history!.providerId}</dd><dt>Workspace</dt><dd>{descriptors.get(selectedAgent.id)!.history!.workspacePath}</dd></dl> : null}
        <section aria-label="Area affiliation">{selectedAffiliations.length ? <dl>{selectedAffiliations.map(area => {
          const member = area.affiliations!.get(selectedAgent.id)!
          return <div key={area.id}><dt>{member.basis === 'spatial' ? 'Display binding' : member.basis === 'collaborator' ? 'Recorded collaborator' : 'Workspace association'}</dt><dd>{area.name}{member.workspacePath ? <small>{member.workspacePath}</small> : null}</dd></div>
        })}</dl> : <p>{selectedAgent.subject ? 'Area unconfirmed. No original binding or matching work resource is confirmed.' : 'Original identity is unresolved. Area association is unconfirmed.'}</p>}</section>
        </div>
        <section aria-label="Agent relations">
          <h4>Relations <span>{collaborationRelationVisibility(loadedAgentRelations.length, visibleAgentRelations.length)}</span></h4>
          {!loadedAgentRelations.length ? <p>No recorded relations in the loaded window.</p> : null}
          {loadedAgentRelations.length > visibleAgentRelations.length ? clearFilters : null}
          {visibleAgentRelations.map(relation => <RelationButton key={relation.id} relation={relation} agents={agents} subjectId={selectedAgent.id} onSelect={select} />)}
        </section>
      </div> : selectedRelation ? <>
        <div className="collaboration-inspector__heading"><span className="collaboration-inspector__eyebrow">Relation</span><h3>
          <FocusRelationKey kind={selectedRelation.kind} />{collaborationRelationSummary(selectedRelation.kind, selectedRelation.evidence).title}
        </h3></div>
        {!kinds.has(selectedRelation.kind) ? <p>Hidden on the map by relation filters. {clearFilters}</p> : null}
        <div className="collaboration-endpoints">{[selectedRelation.source, selectedRelation.target].map((id, index) => <button key={`${id}-${index}`} type="button" onClick={() => locateAgent(id)} title="Locate Agent in map"><small>{index ? 'To' : 'From'}</small><span>{collaborationAgentName(agents.get(id))}</span><SemanticIcon name="action.locate" size={13} /></button>)}</div>
        {selectedRelation.kind === 'path' ? <PathDetail key={selectedRelation.id} path={selectedRelation.path} /> : <p>{selectedRelation.evidence.length} recorded {selectedRelation.kind === 'communication' ? 'message' : selectedRelation.kind === 'supervision' ? 'request' : selectedRelation.kind}{selectedRelation.evidence.length === 1 ? '' : 's'}</p>}
        {grouped.length > 1 ? <div aria-label="Grouped connections">{grouped.map(relation => <RelationButton key={relation.id} relation={relation} agents={agents} onSelect={select} />)}</div> : null}
        <div className="collaboration-evidence">{selectedRelation.evidence.map(evidence => <Evidence key={evidence.id} evidence={evidence} active={enabled && detailsOpen && !collapsed && !sourcesOpen} />)}</div>
      </> : resolvedSelection?.kind === 'relation' ? <p role="status">The selected relation is outside the current map. Check the scope or refresh sources.</p> : null}</div>
      {!sourcesOpen ? areaNotice : null}
    </aside>
  )
  const readingTitle = sourcesOpen ? 'Sources' : navigation && !choosingSelected ? navigation.context.name : selectedAgent ? collaborationAgentName(selectedAgent) : selectedRelation ? 'Relation' : null
  return <WorkbenchPresentationContext.Provider value={mapPresentation}><section className="collaboration-map" data-desktop-focus-view="map" aria-label="Agent map" hidden={!visible} inert={!visible}>
      {addressing ? addressing.tools && createPortal(toolbar, addressing.tools) : toolbar}
      <div className="collaboration-map__body"><div className="collaboration-map__world"><AgentCollaborationGraph showLegend={!addressing} active={enabled} locate={locate} context={{ name: request.kind === 'focus' ? request.name : scope.title, onLocate: () => setLocate({ token: {}, ...(subjectKey ? { agentId: subjectKey } : { areaIds: scope.current }) }) }} onVisibleAgents={reportVisible} peeked={peeked} onPreviewAgent={previewAgent} agents={agents} areas={areas} relations={relations} referenceRelations={loadedRelations} pulses={enabled ? reading.pulses : []} selection={resolvedSelection} onSelect={select} onActivateAgent={activateAgent} onOpen={open} identities={identities} goals={goals} /></div>
        {addressing ? addressing.reading && createPortal(<>
          <div className="focus-map-reading__bar">
            {readingOpen ? <button type="button" aria-label={collapsed ? 'Expand map details' : 'Collapse map details'}
              aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
              <SemanticIcon name={collapsed ? 'navigation.up' : 'navigation.down'} size={14} />
              <strong>Map details</strong>{readingTitle ? <span title={readingTitle}>{readingTitle}</span> : null}
            </button> : null}
            <CollaborationLegend hasPaths={hasPaths} />
          </div>
          {inspector}
        </>, addressing.reading) : inspector}
      </div>
    </section></WorkbenchPresentationContext.Provider>
}, (before, after) => !before.enabled && !after.enabled && before.visible === after.visible)

function AreaIssues({ areas, scopeIssue, title }: { areas: CollaborationArea[]; scopeIssue: string | null; title: string }) {
  const groups = useMemo(() => {
    const byIssue = new Map<string, string[]>()
    if (scopeIssue) byIssue.set(scopeIssue, [title])
    for (const area of areas) if (area.issue) {
      const names = byIssue.get(area.issue) ?? []
      names.push(area.name)
      byIssue.set(area.issue, names)
    }
    return [...byIssue]
  }, [areas, scopeIssue, title])
  const count = areas.length + Number(Boolean(scopeIssue))
  const retry = () => {
    const state = useAppStore.getState()
    void state.refreshSpatialState().catch(error => state.reportError(error))
    if (areas.some(area => area.workspaceId === SCRATCH_WORKSPACE_ID)) {
      void state.refreshScratchTopics(SCRATCH_WORKSPACE_ID, true).catch(error => state.reportError(error))
    }
  }
  return <details className="collaboration-area-issues" aria-label="Area membership issues">
    <summary>{count} area membership {count === 1 ? 'issue' : 'issues'}</summary>
    <Button type="button" onClick={retry}>Refresh areas</Button>
    {groups.map(([message, names]) => <p key={message}><strong>{names.join(' · ')}</strong> · {message}</p>)}
  </details>
}

function PathDetail({ path }: { path: FocusCreationPath }) {
  const [expanded, setExpanded] = useState(false)
  return <details className="collaboration-identity" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary className="collaboration-creation-path">{path.hops} 跳 · {path.labels()}</summary>
    {expanded ? <div className="collaboration-evidence"><ol aria-label="Path steps">{path.steps().map((step, index) =>
      <li key={index}><p><FocusRelationKey kind={step.kind} />{step.from} → {step.to} · {focusCreationStepLabel(step)}</p></li>)}</ol></div> : null}
  </details>
}

function RelationButton({ relation, agents, subjectId, onSelect }: { relation: CollaborationRelation; agents: ReturnType<typeof collaborationAgents>; subjectId?: string; onSelect(selection: CollaborationSelection): void }) {
  const from = agents.get(relation.source), to = agents.get(relation.target), outgoing = relation.source === subjectId
  const label = relation.kind === 'path' ? collaborationPathTitle(relation.path.hops) : collaborationRelationSummary(relation.kind, relation.evidence).title
  const title = subjectId ? collaborationAgentName(outgoing ? to : from) : `${collaborationAgentName(from)} → ${collaborationAgentName(to)}`
  return <button type="button" className="collaboration-relation" data-kind={relation.kind} aria-label={`${collaborationAgentName(from)} → ${collaborationAgentName(to)} · ${label}`} onClick={() => onSelect({ kind: 'relation', id: relation.id })}>
    <FocusRelationKey kind={relation.kind} /><span className="collaboration-relation__body"><span>{title}</span><small>{subjectId ? `${outgoing ? 'Outgoing' : 'Incoming'} · ` : ''}{label}{relation.kind === 'path' ? '' : ` · ${relation.evidence.length}`}</small></span><SemanticIcon name="navigation.next" size={13} />
  </button>
}
function Source({ source, onAction }: { source: CollaborationSource; onAction(action: 'refresh' | 'earlier' | 'updates' | 'created'): void }) {
  return <section><strong>{source.subject.agentSessionId}</strong><small>{source.subject.hostId} · {source.events.length} events · {source.spawns.length} creations</small>
    {Object.entries(source.issues).map(([kind, issue]) => <p role="status" key={kind}>{kind}: {issue}</p>)}{source.observationIssue ? <p role="status">{source.observationIssue}</p> : null}
    <div><button type="button" disabled={source.loading.length > 0} onClick={() => onAction('refresh')}>Refresh</button>{source.history?.before ? <button type="button" disabled={source.loading.includes('events')} onClick={() => onAction('earlier')}>Earlier events</button> : null}{source.updates?.more ? <button type="button" disabled={source.loading.includes('events')} onClick={() => onAction('updates')}>More updates</button> : null}{source.spawnCreated?.nextCursor ? <button type="button" disabled={source.loading.includes('created')} onClick={() => onAction('created')}>More creations</button> : null}</div>
  </section>
}
function Evidence({ evidence, active }: { evidence: CollaborationEvidence; active: boolean }) {
  const [read, setRead] = useState(false)
  const hostId = evidence.subject.hostId, agentSessionId = evidence.subject.agentSessionId
  const incarnation = evidence.kind === 'communication' || evidence.kind === 'supervision' ? evidence.incarnation : null
  const sender = evidence.kind === 'communication' ? evidence.message.senderSessionId : null
  const recipient = evidence.kind === 'communication' ? evidence.message.recipientSessionId : null
  const threadId = evidence.kind === 'communication' ? evidence.message.threadId : null
  const bodyOwner = useMemo(() => ({}), [active, read, hostId, agentSessionId, incarnation, sender, recipient, threadId])
  const live = useRef<object | null>(null)
  useLayoutEffect(() => { live.current = active && read ? bodyOwner : null; return () => { if (live.current === bodyOwner) live.current = null } }, [bodyOwner, active, read])
  const readMessage = useCallback(async (messageId: string) => {
    const reference = { hostId, agentSessionId }
    const page = await api.sessions.messageEvents(reference, { latest: true, messageId, limit: 1 })
    if (page.hostId !== hostId || page.incarnation !== incarnation) throw Error('The source journal changed. Refresh the original source before reading its message.')
    if (live.current !== bodyOwner) throw Error('This reading surface closed. The original message is retained.')
    const result = await api.sessions.readMessage(reference, messageId)
    if (result.hostId !== hostId || result.message && (result.message.envelope.senderSessionId !== sender || result.message.envelope.recipientSessionId !== recipient || result.message.envelope.threadId !== threadId)) throw Error('The original message source did not match.')
    return result.message
  }, [bodyOwner, hostId, agentSessionId, incarnation, sender, recipient, threadId])
  if (evidence.kind === 'creation') return <article><strong>{evidence.record.agentSessionId}</strong><p>{collaborationRelationSummary('creation', [evidence]).title} · Source: {evidence.record.creation.createdBy.agentSessionId}</p><small>Recorded {evidence.record.phase} · {new Date(evidence.record.createdAt).toLocaleString()}</small><p>Creation provenance · task ownership is separate.</p></article>
  if (evidence.kind === 'derivation') return <article><strong>{evidence.subject.agentSessionId}</strong>
    <p>Derived from <code>{evidence.parent.agentSessionId}</code></p>
    <p>Creation operation <code>{evidence.parent.createOperationId}</code></p>
  </article>
  const mid = evidence.kind === 'communication' ? evidence.message.messageId : evidence.events[0]?.messages[0]?.messageId
  return <article><code>{mid}</code>{evidence.kind === 'supervision' ? <p>{'Supervision recorded'}</p> : null}
    <ol>{evidence.events.map(event => <li key={event.sequence}><span>{event.kind}{event.state ? ` · ${event.state}` : ''}{event.eventKind ? ` · ${event.eventKind}` : ''}</span>{event.at ? <time>{new Date(event.at).toLocaleTimeString()}</time> : null}{event.reason ? <p>{event.reason}</p> : null}</li>)}</ol>
    {evidence.kind === 'supervision' && mid ? <><Button type="button" onClick={() => setRead(value => !value)}>{read ? 'Close request' : 'Read supervised request'}</Button>{read ? <SupervisionSource key={JSON.stringify([hostId, agentSessionId, mid, incarnation])} subject={evidence.subject} messageId={mid} incarnation={incarnation} active={active} /> : null}</> : null}
    {evidence.kind === 'communication' && mid ? <><Button type="button" onClick={() => setRead(value => !value)}>{read ? 'Close message' : 'Read original message'}</Button>{read ? <MailboxA2A reference={evidence.subject} direction={evidence.message.senderSessionId === evidence.subject.agentSessionId ? 'outgoing' : 'incoming'} items={[]} selectedKey={`a2a:${mid}`} active={active} loading={false} error={null} observationError={null} nextCursor={null} refresh={() => {}} loadEarlier={() => {}} readMessage={readMessage} onOpen={() => {}} /> : null}</> : null}
  </article>
}

function SupervisionSource({ subject, messageId, incarnation, active }: { subject: CollaborationSubject; messageId: string; incarnation: string | null; active: boolean }) {
  type Issue = { kind: 'refresh' | 'source'; message: string }
  const [reading, setReading] = useState<{
    lastRead?: { record: AgentMuxRpcResult<'message.dispatch.read'>; at: number }
    issue?: Issue
    loading: boolean
  }>({ loading: true })
  const [retry, setRetry] = useState(0)
  const readStatus = useRef<HTMLParagraphElement>(null), retryButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!active) return
    let current = true, generation = 0
    async function load() {
      const request = ++generation
      const fail = (issue: Issue) => {
        if (current && generation === request) setReading(previous => ({ ...previous, loading: false, issue }))
      }
      setReading(previous => previous.loading ? previous : { ...previous, loading: true })
      try {
        const page = await api.sessions.messageEvents(subject, { latest: true, messageId, limit: 1 })
        if (!current || generation !== request) return
        if (page.hostId !== subject.hostId || page.incarnation !== incarnation) {
          fail({ kind: 'source', message: 'The source journal changed. Refresh its recorded evidence before reading this request.' })
          return
        }
        const record = await api.sessions.dispatch(subject, messageId)
        if (!current || generation !== request) return
        if (record.hostId !== subject.hostId || record.dispatch.sourceMessageId !== messageId || record.source.envelope.messageId !== messageId || record.dispatch.ownerAgentSessionId !== subject.agentSessionId && record.dispatch.workerAgentSessionId !== subject.agentSessionId) {
          fail({ kind: 'source', message: 'The original request did not match this Host and participant.' })
          return
        }
        const lastRead = { record, at: Date.now() }
        const button = retryButton.current
        if (button && button.ownerDocument.activeElement === button) readStatus.current?.focus({ preventScroll: true })
        setReading({ lastRead, loading: false })
      } catch (error) { fail({ kind: 'refresh', message: error instanceof Error ? error.message : String(error) }) }
    }
    void load()
    const unsubscribe = api.sessions.onEvent(({ hostId, event }) => { if (hostId === subject.hostId && event.type === 'agent-message-changed' && event.messageId === messageId) void load() })
    return () => { current = false; ++generation; unsubscribe() }
  }, [subject.hostId, subject.agentSessionId, messageId, incarnation, active, retry])
  const lastRead = reading.lastRead
  const readAt = lastRead && new Date(lastRead.at)
  const report = lastRead ? `${lastRead.record.dispatch.originAwaits ? 'Origin awaits report' : 'Worker report recorded'} · Task acceptance is separate` : null
  return <section aria-label="Original supervised request">
    <div className="collaboration-supervision__status">
      <p ref={readStatus} tabIndex={-1} role="status">{reading.loading ? lastRead ? 'Refreshing original request…' : 'Reading original request…'
        : reading.issue?.kind === 'source' ? <><strong>Source unconfirmed</strong><span>{reading.issue.message}</span></> : reading.issue?.message ?? report}</p>
      {reading.issue ? <Button ref={retryButton} aria-disabled={reading.loading} onClick={() => {
        if (reading.loading) return
        setReading(previous => ({ ...previous, loading: true }))
        setRetry(value => value + 1)
      }}>Retry</Button> : null}
    </div>
    {lastRead ? <>
      {readAt && (reading.loading || reading.issue) ? <p>Last successful read <time dateTime={readAt.toISOString()}>{readAt.toLocaleString()}</time> · {report}</p> : null}
      <MailboxOriginalMessage record={lastRead.record.source} />{lastRead.record.replies.map(reply => <MailboxOriginalMessage key={reply.envelope.messageId} record={reply} />)}
    </> : null}
  </section>
}
