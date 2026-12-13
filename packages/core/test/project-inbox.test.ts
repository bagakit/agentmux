import { expect, it } from 'vitest'
import { mintObjectId } from '../src/object-id.js'
import { directoryIdentity } from '../src/space-identity.js'
import { createWorkbenchViewLayout, createWorkspaceLayout } from '../src/spatial-layout.js'
import { INBOX_CATEGORY_ID, inboxCandidateZoneIds, parseAgentMuxSpatialGraph, planInboxBindings, projectCatalog,
  registerProjectDescription, spatialCatalog, type AgentMuxSpatialGraph } from '../src/spatial-graph.js'
import { fixturePath } from './helpers/fixture-values.js'

const hostId = 'local', workspaceId = '__scratch__', workspacePath = fixturePath('scratch')
const scratch = directoryIdentity(hostId, workspacePath)
const directoryPath = fixturePath('inbox'), spaceId = directoryIdentity(hostId, directoryPath)
const input = { hostId, workspaceId, workspacePath, spaceId, surveyZoneIds: new Set<string>() }

function fixture() {
  const graph: AgentMuxSpatialGraph = {
    spaces: [{ spaceId: scratch, kind: 'container', name: 'Work', projectId: null, hostId, directoryPath: workspacePath }],
    zones: [], bindings: [], tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {}
  }
  registerProjectDescription(graph, { spaceId, hostId, directoryPath, categoryId: INBOX_CATEGORY_ID, title: 'Personal', revision: null })

  function tab(zoneId: string, agent: boolean) {
    const tabId = mintObjectId(), page = mintObjectId(), thread = mintObjectId()
    graph.tabs.push({ tabId, zoneId, workspaceId, name: null, regionIds: agent ? [thread, page] : [page] })
    graph.resources['tab:' + tabId] = { space: { spaceId: scratch, zoneId }, draft: 'Unsent' }
    graph.regions.push({ tabId, regionId: page, kind: 'browser', browserId: mintObjectId(), agentSessionId: null, runId: null, execution: null })
    if (agent) graph.regions.push({ tabId, regionId: thread, kind: 'agent', agentSessionId: mintObjectId(),
      runId: mintObjectId(), execution: { hostId, cwd: fixturePath('original-execution') } })
    graph.tabLayouts[tabId] = agent ? { activeRegionId: thread, root: { type: 'split', direction: 'horizontal',
      ratio: 0.5, first: { type: 'leaf', regionId: thread }, second: { type: 'leaf', regionId: page } } } : createWorkbenchViewLayout(page)
    return tabId
  }

  function zone(bound = true, agent = true) {
    const zoneId = mintObjectId()
    graph.zones.push({ zoneId, workspaceId, hostId, kind: 'directory', directoryPath: workspacePath, branch: null })
    graph.resources['zone:' + zoneId] = { spaceId: scratch, workspaceId, workspacePath }
    if (bound) graph.bindings.push({ spaceId: scratch, zoneId })
    tab(zoneId, agent)
    return zoneId
  }
  return { graph, zone, tab }
}

it('records a single Inbox migration for original Scratch Agent workfaces and preserves all other displays', () => {
  const { graph, zone, tab } = fixture()
  const ids = [zone(), zone(), zone(), zone(), zone(false), zone(false)]
  for (let i = 0; i < 6; i++) tab(ids[5]!, false)
  const browser = zone(false, false)
  const tabIds = graph.tabs.map(item => item.tabId)
  graph.layouts[workspaceId] = createWorkspaceLayout('work', tabIds)
  graph.layouts.other = createWorkspaceLayout('extra', [tabIds[0]!])
  const before = parseAgentMuxSpatialGraph(graph)
  expect(inboxCandidateZoneIds(graph, input)).toEqual(ids)
  const result = planInboxBindings(graph, input)
  expect(result.zoneIds).toEqual(ids)
  expect(graph).toEqual(before)
  const added = ids.map(zoneId => ({ zoneId, spaceId }))
  const resources = structuredClone(before.resources)
  for (const id of ids) Object.assign(resources['zone:' + id] as object, { inboxMigrated: true })
  expect(parseAgentMuxSpatialGraph(result.graph)).toEqual({ ...before, resources, bindings: [...before.bindings, ...added] })
  expect(projectCatalog(result.graph).projects[0]?.zoneIds).toEqual(ids)
  const visible = spatialCatalog(result.graph, { spaceId })
  expect(visible.tabs).toHaveLength(12)
  expect(visible.zones.some(item => item.zoneId === browser)).toBe(false)
  expect(visible.locations.some(item => item.displayWorkspaceId === 'other')).toBe(true)
  const repeat = planInboxBindings(result.graph, input)
  expect(repeat.zoneIds).toEqual([])
  expect(repeat.graph).toBe(result.graph)
  const unbound = { ...result.graph, bindings: before.bindings }
  expect(planInboxBindings(unbound, input).graph).toBe(unbound)
})

it('requires exact original resources and rejects unrelated bindings, Survey, Topics and misplaced Agents', () => {
  const { graph, zone } = fixture()
  const valid = zone()
  const survey = zone(false)
  graph.survey = { items: [{ zoneId: survey, name: 'Research' }], pages: [], selection: null, profileView: null }
  graph.bindings.push({ zoneId: zone(), spaceId: 'other' })
  for (const change of [{ topicId: 'view:original' }, { contentKind: 'mote' }, { ownerSpaceId: null },
    { spaceId }, { workspaceId: 'other' }, { workspacePath: fixturePath('other') }])
    Object.assign(graph.resources['zone:' + zone()]!, change)
  for (const change of [{ kind: 'home' }, { kind: 'worktree' }, { hostId: 'foreign' },
    { workspaceId: 'another' }, { directoryPath: fixturePath('elsewhere') }, { projectTopic: { topicId: mintObjectId(), title: 'Notes' } }]) {
    zone()
    Object.assign(graph.zones.at(-1)!, change)
  }
  const moved = zone()
  graph.resources['tab:' + graph.tabs.at(-1)!.tabId] = { space: { spaceId, zoneId: moved } }
  zone()
  graph.regions.at(-1)!.tabId = 'another'
  graph.layouts[workspaceId] = createWorkspaceLayout('work', graph.tabs.map(t => t.tabId))
  expect(inboxCandidateZoneIds(graph, input)).toEqual([valid])
  graph.spaces[0]!.kind = 'mote'
  expect(inboxCandidateZoneIds(graph, input)).toEqual([])
})

it('uses the registered Inbox identity even when another project has its display name', () => {
  const { graph, zone } = fixture()
  const zoneId = zone()
  graph.layouts[workspaceId] = createWorkspaceLayout('work', graph.tabs.map(t => t.tabId))
  const other = { hostId, categoryId: mintObjectId(), spaceId: 'another', directoryPath: fixturePath('other'), title: 'Inbox', revision: null }
  registerProjectDescription(graph, other)
  for (const change of [{ spaceId: other.spaceId }, { spaceId: scratch }, { hostId: 'other' }])
    expect(() => planInboxBindings(graph, { ...input, ...change })).toThrowError(expect.objectContaining({ code: 'SPACE_TARGET_CHANGED' }))
  expect(planInboxBindings(graph, input).zoneIds).toEqual([zoneId])
})

it('only considers displayed work and skips the Region and Tab scan after migration', () => {
  const { graph, zone } = fixture()
  const visible = zone()
  const first = graph.tabs[0]!.tabId
  zone()
  graph.layouts.other = createWorkspaceLayout('shared', [first])
  expect(inboxCandidateZoneIds(graph, { hostId, workspaceId, workspacePath })).toEqual([])
  expect(inboxCandidateZoneIds(graph, { ...input, surveyZoneIds: new Set([visible]) })).toEqual([])
  expect(inboxCandidateZoneIds(graph, input)).toEqual([visible])
  const migrated = planInboxBindings(graph, input).graph
  expect(migrated.tabs).toEqual(graph.tabs)
  expect(inboxCandidateZoneIds(migrated, input)).toEqual([])
  // Give the second Tab its own display, then grow unrelated presentation facts.
  graph.layouts[workspaceId] = createWorkspaceLayout('local', [graph.tabs[1]!.tabId])
  const done = planInboxBindings(graph, input).graph
  const cold = new Proxy(done, { get(target, key, receiver) {
    if (['regions', 'tabs', 'layouts'].includes(String(key))) throw new Error('Unrelated workface read')
    return Reflect.get(target, key, receiver)
  } })
  expect(inboxCandidateZoneIds(cold, input)).toEqual([])
})
