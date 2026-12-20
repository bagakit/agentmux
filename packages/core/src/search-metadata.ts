import { parseAmuxObjectLink, type AmuxObjectLinkTarget } from './sharing.js'
import type { AgentMuxSpaceCatalog, AgentMuxSpaceLocation } from './space-control.js'
import type { AgentMuxSearchTarget } from './search-contract.js'
import type { AgentSessionHistoryDescriptor } from './types.js'

type ContextEntry = { label: string; value: string }
type Identity = {
  goal: Set<string>; agent: Set<string>; region: Set<string>; tab: Set<string>; space: Set<string>; zone: Set<string>; capsule: Set<string>; mote: Set<string>; ids: Set<string>
  titles: string[]; activity: string[]; context: ContextEntry[]
}
const identity = (): Identity => ({ goal: new Set(), agent: new Set(), region: new Set(), tab: new Set(), space: new Set(), zone: new Set(), capsule: new Set(), mote: new Set(), ids: new Set(), titles: [], activity: [], context: [] })
const add = (set: Set<string>, ...values: (string | null | undefined)[]) => { for (const value of values) if (value) set.add(value) }
const addText = (list: string[], ...values: (string | null | undefined)[]) => { for (const value of values) if (value?.trim()) list.push(value) }
const addContext = (list: ContextEntry[], label: string, value: string | null | undefined) => { if (value?.trim()) list.push({ label, value }) }
const isOpaqueSpatialId = (value: string) => value.length >= 2 && value.startsWith('[') && value.endsWith(']')
const matchesId = (value: string, raw: string) => isOpaqueSpatialId(value) ? value === raw : value.includes(raw)
const fileBasename = (path: string | undefined) => {
  if (!path) return undefined
  const clean = path.replaceAll('\\', '/').replace(/\/+$/, '')
  const index = clean.lastIndexOf('/')
  return index >= 0 ? clean.slice(index + 1) : clean
}
const targetId = (target: Exclude<AmuxObjectLinkTarget, { kind: 'host' | 'mote-group' | 'recall' | 'human-chat' }>) => target.kind === 'goal' ? JSON.stringify([target.runtimeId, target.namespace, target.goalId]) : target.kind === 'agent' ? target.agentSessionId : target.kind === 'region' ? target.regionId : target.kind === 'tab' ? target.tabId : target.kind === 'space' || target.kind === 'mote' ? target.spaceId ?? '' : target.kind === 'zone' ? target.zoneId : target.capsuleId
export const agentMuxSearchSessionKey = (hostId: string, sessionId: string, kind: 'agent' | 'terminal' = 'agent') => JSON.stringify([hostId, kind, sessionId])
export type AgentMuxSearchMatchField = 'title' | 'activity' | 'identity' | 'context'
/** Read-only relevance tier and matched-field cue; never grants control or alters identity boundaries. */
export type AgentMuxSearchMatch = { tier: 1 | 2 | 3 | 4; field: AgentMuxSearchMatchField; label?: string }
export type AgentMuxSearchLocation = { reference: Pick<AgentMuxSpaceLocation, 'displayWorkspaceId' | 'groupId' | 'tabId' | 'regionId'>; name: string; kind: string; address: string; sessionId: string | null; match?: AgentMuxSearchMatch }

/** Disposable filtering of original facts. Links keep their type and exact identity. */
export type AgentMuxSearchSession = {
  agentSessionId: string; hostId: string; kind: 'agent' | 'terminal'
  workspaceId?: string; workspacePath?: string; topicId?: string | null
  /** Optional primary display title for Tier 1/2 ranking; falls back to text[0] when omitted. */
  title?: string
  /** Optional indirect context cues (Workspace/Space/Path) ranked at Tier 4. */
  context?: readonly { label: string; value: string }[]
  /** Original observed IDs and searchable presentation; never control authority. */
  identities: readonly string[]; text: readonly string[]
}
export type AgentMuxSearchProject = { hostId: string; projectId: string; name: string; sessionIds: readonly string[] }
export type AgentMuxSearchObject = { target: AgentMuxSearchTarget; name: string; identities: readonly string[]; text: readonly string[]; locations: readonly AgentMuxSearchLocation[] }
export type AgentMuxSearchMetadata = {
  objects?: readonly AgentMuxSearchObject[]
  sessions: readonly AgentMuxSearchSession[]; catalog: AgentMuxSpaceCatalog
  sources: readonly AgentSessionHistoryDescriptor[]; projects: readonly AgentMuxSearchProject[]
}
export type AgentMuxSearchSessionReference = { hostId: string; agentSessionId: string; kind: 'agent' | 'terminal' }
export type AgentMuxSearchProjectReference = { hostId: string; projectId: string }
function classifyTitleMatch(titles: readonly string[], needle: string): { tier: 1 | 2; exact: boolean } | null {
  let substring = false, prefix = false
  for (const title of titles) {
    const lower = title.trim().toLocaleLowerCase()
    if (!lower) continue
    if (lower === needle) return { tier: 1, exact: true }
    if (lower.startsWith(needle)) prefix = true
    else if (lower.includes(needle)) substring = true
  }
  if (prefix) return { tier: 1, exact: false }
  if (substring) return { tier: 2, exact: false }
  return null
}
/** Query only supplied original observations. No IO, history body, global state or Run control. */
export function searchAgentMuxMetadata(query: string, input: AgentMuxSearchMetadata) {
  const raw = query.trim(), text = raw.toLocaleLowerCase()
  if (!raw) {
    const sessions = new Map<string, AgentMuxSearchSessionReference>()
    for (const row of input.sessions) sessions.set(JSON.stringify([row.hostId, row.kind, row.agentSessionId]), { hostId: row.hostId, kind: row.kind, agentSessionId: row.agentSessionId })
    for (const source of input.sources) sessions.set(JSON.stringify([source.hostId, 'agent', source.agentSessionId]), { hostId: source.hostId, kind: 'agent', agentSessionId: source.agentSessionId })
    return { sessions: [...sessions.values()], sessionMatches: {} as Record<string, AgentMuxSearchMatch>, projects: input.projects.map(({hostId, projectId}) => ({hostId, projectId})), locations: [] as AgentMuxSearchLocation[], objects: [...input.objects ?? []], objectMatches: new Map<AgentMuxSearchObject, AgentMuxSearchMatch>(), unplaced: [] as { kind: 'space' | 'zone' | 'tab' | 'region'; id: string; name: string }[], issue: null as string | null }
  }
  let target: Exclude<AmuxObjectLinkTarget, { kind: 'host' | 'mote-group' | 'recall' | 'human-chat' }> | undefined, issue: string | null = null
  if (/^amux:/iu.test(raw)) {
    try {
      const parsed = parseAmuxObjectLink(raw)
      if (parsed.kind === 'host') issue = 'Resolve this published Node through node locate; local metadata cannot establish an alias or Runtime source.'
      else if (parsed.kind === 'human-chat') issue = 'Open the exact link in Human Context on the original Host. Personal chats are outside metadata search.'
      else if (parsed.kind === 'recall') issue = 'Read the original Note with notebook inspect --note ID --content, or open the exact link with app focus --recall.'
      else if (parsed.kind === 'mote-group') issue = 'Read the local Group directory or open the exact link in Desktop.'
      else if (parsed.kind === 'mote' && parsed.address) issue = 'Resolve this exact public Mote address through space link resolve at its original Runtime; a token is not a Space ID.'
      else { target = parsed; if (target.kind === 'mote' && target.eventId !== undefined) issue = 'Read this exact work event through its original Mote thread; metadata does not inspect thread records.' }
    } catch (error) { issue = error instanceof Error ? error.message : String(error) }
  }
  const evaluate = (fact: Identity): { match: AgentMuxSearchMatch; exactTitle: boolean } | null => {
    if (issue) return null
    if (target) {
      return fact[target.kind].has(targetId(target)) ? { match: { tier: 3, field: 'identity', label: 'Link' }, exactTitle: false } : null
    }
    const titleHit = classifyTitleMatch(fact.titles, text)
    if (titleHit?.tier === 1) return { match: { tier: 1, field: 'title' }, exactTitle: titleHit.exact }
    if (titleHit?.tier === 2) return { match: { tier: 2, field: 'title' }, exactTitle: false }
    if (fact.activity.some(value => value.toLocaleLowerCase().includes(text))) return { match: { tier: 2, field: 'activity', label: 'Activity' }, exactTitle: false }
    const allIds = [...fact.agent, ...fact.region, ...fact.tab, ...fact.space, ...fact.zone, ...fact.capsule, ...fact.ids]
    if (allIds.some(id => matchesId(id, raw))) return { match: { tier: 3, field: 'identity', label: 'ID' }, exactTitle: false }
    const ctx = fact.context.find(entry => entry.value.toLocaleLowerCase().includes(text))
    if (ctx) return { match: { tier: 4, field: 'context', label: ctx.label }, exactTitle: false }
    return null
  }
  const matches = (fact: Identity) => evaluate(fact) !== null
  const rank = <T>(entries: Array<{ item: T; match: AgentMuxSearchMatch; exactTitle: boolean; index: number }>): T[] => {
    const score = (entry: { match: AgentMuxSearchMatch; exactTitle: boolean }) =>
      entry.match.tier * 2 - (entry.exactTitle || (entry.match.tier === 2 && entry.match.field === 'title') ? 1 : 0)
    return entries.sort((a, b) => score(a) - score(b) || a.index - b.index).map(entry => entry.item)
  }
  const agents = new Map<string, Identity>()
  const agent = (id: string, host: string, kind: 'agent' | 'terminal' = 'agent') => {
    const key = JSON.stringify([host, kind, id]); let fact = agents.get(key)
    if (!fact) {
      fact = identity(); add(fact.ids, id); agents.set(key, fact)
    }
    return fact
  }
  for (const row of input.sessions) {
    const fact = agent(row.agentSessionId, row.hostId, row.kind)
    if (row.kind === 'agent') add(fact.agent, row.agentSessionId)
    add(fact.ids, row.hostId, row.workspaceId, row.topicId, ...row.identities)
    if (row.title !== undefined) {
      addText(fact.titles, row.title)
      addText(fact.activity, ...row.text)
    } else if (row.text.length) {
      addText(fact.titles, row.text[0])
      addText(fact.activity, ...row.text.slice(1))
    }
    if (row.context) for (const entry of row.context) addContext(fact.context, entry.label, entry.value)
    if (row.workspacePath) addContext(fact.context, 'Path', row.workspacePath)
  }
  for (const source of input.sources) {
    const fact = agent(source.agentSessionId, source.hostId), history = source.history
    add(fact.agent, source.agentSessionId)
    add(fact.ids, source.hostId, history?.nativeHandle?.sessionId, history?.observedNativeHandle?.sessionId, history?.previousNativeHandle?.sessionId)
    addContext(fact.context, 'Path', history?.workspacePath)
    addText(fact.activity, history?.providerId)
  }
  for (const project of input.projects) for (const id of project.sessionIds) {
    for (const kind of ['agent', 'terminal'] as const) {
      const fact = agents.get(JSON.stringify([project.hostId, kind, id]))
      if (fact) { add(fact.ids, project.projectId); addContext(fact.context, `Project: ${project.name}`, project.name) }
    }
  }
  const tabs = new Map(input.catalog.tabs.map(tab => [tab.tabId, tab]))
  const zones = new Map(input.catalog.zones.map(zone => [zone.zoneId, zone]))
  const spaces = new Map(input.catalog.spaces.map(space => [space.spaceId, space]))
  const moteSpacesByTopic = new Map<string, string[]>()
  for (const space of input.catalog.spaces) if (space.kind === 'mote' && space.topicId) {
    const key = JSON.stringify([space.hostId, space.topicId]), ids = moteSpacesByTopic.get(key) ?? []
    ids.push(space.spaceId); moteSpacesByTopic.set(key, ids)
  }
  const spacesByZone = new Map<string, string[]>()
  for (const binding of input.catalog.bindings) {
    const members = spacesByZone.get(binding.zoneId) ?? []; members.push(binding.spaceId); spacesByZone.set(binding.zoneId, members)
  }
  // Resource context supplements only scalar Project/Topic IDs. Aggregate each
  // original Zone/binding once; Session count must not multiply catalog traversal.
  const projectIdsByContext = new Map<string, Set<string>>()
  const resourceKey = (host: string | null, workspace: string, topic: string | null) => JSON.stringify([host, workspace, topic])
  for (const zone of input.catalog.zones) for (const id of spacesByZone.get(zone.zoneId) ?? []) {
    const space = spaces.get(id)
    if (!space || space.hostId !== zone.hostId) continue
    const topics = [...(space.kind === 'folder' ? [null] : []), ...(space.topicId ? [space.topicId] : [])]
    for (const topic of topics) {
      const key = resourceKey(zone.hostId, zone.workspaceId, topic), ids = projectIdsByContext.get(key) ?? new Set<string>()
      add(ids, space.projectId, space.topicId); projectIdsByContext.set(key, ids)
    }
  }
  const locationsByRegion = new Map<string, typeof input.catalog.locations>(), placed = identity()
  for (const location of input.catalog.locations) {
    const key = JSON.stringify([location.tabId, location.regionId]); const group = locationsByRegion.get(key) ?? []
    group.push(location); locationsByRegion.set(key, group)
    add(placed.space, location.spaceId); add(placed.zone, location.zoneId); add(placed.tab, location.tabId); add(placed.region, location.regionId)
  }
  // A Workspace relation never confirms membership of its adjacent Zones.
  for (const row of input.sessions) if (row.workspaceId) {
    const ids = projectIdsByContext.get(resourceKey(row.hostId, row.workspaceId, row.topicId || null))
    if (ids) for (const id of ids) agent(row.agentSessionId, row.hostId, row.kind).ids.add(id)
  }
  const rankedLocations: Array<{ item: AgentMuxSearchLocation; match: AgentMuxSearchMatch; exactTitle: boolean; index: number }> = [], seen = new Set<string>()
  for (const region of input.catalog.regions) {
    const tab = tabs.get(region.tabId), zone = tab?.zoneId ? zones.get(tab.zoneId) : undefined
    const fact = identity()
    add(fact.region, region.regionId); add(fact.tab, region.tabId); add(fact.zone, tab?.zoneId)
    if (region.kind === 'agent') add(fact.agent, region.agentSessionId); add(fact.ids, region.runId, region.browserId, tab?.workspaceId, zone?.hostId)
    addText(fact.titles, tab?.name, region.file?.zoneRelativePath, fileBasename(region.file?.path))
    for (const id of tab?.zoneId ? spacesByZone.get(tab.zoneId) ?? [] : []) {
      const space = spaces.get(id); add(fact.space, id); if (space?.kind === 'mote') add(fact.mote, id); add(fact.ids, space?.projectId, space?.topicId)
      if (space?.name) {
        const label = space.kind === 'mote' ? `Mote: ${space.name}` : space.kind === 'topic' ? `Topic: ${space.name}` : `Space: ${space.name}`
        addContext(fact.context, label, space.name)
      }
    }
    addContext(fact.context, zone?.branch ? `Branch: ${zone.branch}` : 'Branch', zone?.branch)
    addContext(fact.context, 'Path', zone?.directoryPath)
    addContext(fact.context, 'Path', region.file?.path)
    const occurrences = locationsByRegion.get(JSON.stringify([region.tabId, region.regionId])) ?? []
    const host = region.execution?.hostId
    const row = region.agentSessionId && host !== undefined ? agents.get(JSON.stringify([host, 'agent', region.agentSessionId])) : undefined
    if (row) for (const key of ['agent', 'region', 'tab', 'space', 'zone', 'mote', 'ids'] as const) for (const id of fact[key]) row[key].add(id)
    if (row) {
      addText(row.titles, tab?.name)
      for (const entry of fact.context) row.context.push(entry)
      for (const location of occurrences) add(row.ids, location.workspaceId, location.displayWorkspaceId, location.groupId)
      if (region.kind === 'agent') addText(fact.titles, ...row.titles)
    }
    // Resource entries keep every exact occurrence. They never borrow an Agent's target.
    if (raw) for (const location of occurrences) {
      const own: Identity = { ...fact, ids: new Set(fact.ids) }
      add(own.ids, location.workspaceId, location.displayWorkspaceId, location.groupId)
      const hit = evaluate(own)
      if (!hit) continue
      const reference = { displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId, tabId: location.tabId, regionId: location.regionId }
      const address = JSON.stringify(Object.values(reference))
      if (seen.has(address)) continue
      seen.add(address)
      rankedLocations.push({ item: { reference, address, kind: region.kind, name: tab?.name || region.file?.path || region.regionId, sessionId: region.agentSessionId, match: hit.match }, match: hit.match, exactTitle: hit.exactTitle, index: rankedLocations.length })
    }
  }
  const locations = rank(rankedLocations)
  const unplacedCandidates = [
    ...input.catalog.spaces.map(space => ({ kind: 'space' as const, id: space.spaceId, name: space.name, fact: (() => { const fact = identity(); add(fact.space, space.spaceId); if (space.kind === 'mote') add(fact.mote, space.spaceId); add(fact.ids, space.projectId, space.topicId, space.hostId); addText(fact.titles, space.name); addContext(fact.context, 'Path', space.directoryPath); return fact })() })),
    ...input.catalog.zones.map(zone => ({ kind: 'zone' as const, id: zone.zoneId, name: zone.directoryPath ?? zone.zoneId, fact: (() => { const fact = identity(); add(fact.zone, zone.zoneId); add(fact.ids, zone.workspaceId, zone.hostId); addText(fact.titles, zone.branch); addContext(fact.context, 'Path', zone.directoryPath); return fact })() })),
    ...input.catalog.tabs.map(tab => ({ kind: 'tab' as const, id: tab.tabId, name: tab.name ?? tab.tabId, fact: (() => { const fact = identity(); add(fact.tab, tab.tabId); add(fact.ids, tab.workspaceId); addText(fact.titles, tab.name); return fact })() })),
    ...input.catalog.regions.map(region => ({ kind: 'region' as const, id: region.regionId, name: region.regionId, fact: (() => { const fact = identity(); add(fact.region, region.regionId); return fact })() }))
  ]
  const rankedUnplaced: Array<{ item: { kind: 'space' | 'zone' | 'tab' | 'region'; id: string; name: string }; match: AgentMuxSearchMatch; exactTitle: boolean; index: number }> = []
  for (const object of unplacedCandidates) {
    if (!raw || placed[object.kind].has(object.id)) continue
    const hit = evaluate(object.fact)
    if (hit) rankedUnplaced.push({ item: { kind: object.kind, id: object.id, name: object.name }, match: hit.match, exactTitle: hit.exactTitle, index: rankedUnplaced.length })
  }
  const unplaced = rank(rankedUnplaced)
  const rankedSessions: Array<{ item: AgentMuxSearchSessionReference; match: AgentMuxSearchMatch; exactTitle: boolean; index: number }> = []
  const sessionMatches: Record<string, AgentMuxSearchMatch> = {}
  for (const [key, fact] of agents) {
    const hit = evaluate(fact)
    if (!hit) continue
    const [hostId, kind, agentSessionId] = JSON.parse(key) as [string, 'agent' | 'terminal', string]
    rankedSessions.push({ item: { hostId, agentSessionId, kind }, match: hit.match, exactTitle: hit.exactTitle, index: rankedSessions.length })
    sessionMatches[agentMuxSearchSessionKey(hostId, agentSessionId, kind)] = hit.match
  }
  const sessions = rank(rankedSessions)
  const projects: AgentMuxSearchProjectReference[] = input.projects.filter(project => {
    const fact = identity(); add(fact.ids, project.hostId, project.projectId); addText(fact.titles, project.name)
    return matches(fact) || project.sessionIds.some(id => (['agent', 'terminal'] as const).some(kind => { const member = agents.get(JSON.stringify([project.hostId, kind, id])); return member ? matches(member) : false }))
  }).map(({hostId, projectId}) => ({hostId, projectId}))
  const rankedObjects: Array<{ item: AgentMuxSearchObject; match: AgentMuxSearchMatch; exactTitle: boolean; index: number }> = []
  const objectMatches = new Map<AgentMuxSearchObject, AgentMuxSearchMatch>()
  for (const object of input.objects ?? []) {
    const fact = identity(), original = object.target
    if (original.kind === 'goal' || original.kind === 'agent' || original.kind === 'region' || original.kind === 'tab' || original.kind === 'space' || original.kind === 'zone' || original.kind === 'capsule') add(fact[original.kind], targetId(original))
    else add(fact.ids, original.kind === 'terminal' ? original.terminalId : original.kind === 'project' ? original.projectId : original.kind === 'workspace' ? original.workspaceId : original.topicId)
    if (original.kind === 'mote') add(fact.mote, ...moteSpacesByTopic.get(JSON.stringify([original.hostId, original.topicId])) ?? [])
    add(fact.ids, original.hostId, ...object.identities); addText(fact.titles, object.name); addText(fact.activity, ...object.text)
    const hit = evaluate(fact)
    if (hit) {
      rankedObjects.push({ item: object, match: hit.match, exactTitle: hit.exactTitle, index: rankedObjects.length })
      objectMatches.set(object, hit.match)
    }
  }
  const objects = rank(rankedObjects)
  return { sessions, sessionMatches, projects, locations, objects, objectMatches, unplaced, issue }
}
