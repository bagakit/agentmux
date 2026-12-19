import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { expect, it } from 'vitest'
import { folderSpaceFacts } from '@agentmux/core/space-folder'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { homeZoneId } from '../src/shared/space-addresses'
import { deriveFocusCollectionLanes, focusScanProjectFilters } from '../src/renderer/src/lib/focus-collection-lanes'
import { deriveFocusProjectLanes, focusProjectKey, retainedWorktreeFacts } from '../src/renderer/src/lib/focus-project-lanes'
import type { FocusContext } from '../src/renderer/src/lib/focus-context'
import type { AppConfig, WorkspaceRecord } from '../src/shared/contracts'
import type { WorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'

it('keeps shared Topic filters on the registered roots before, during and after directory membership', () => {
  const root = { id: 'root', hostId: 'local', name: 'Same', path: _hygiene_fixturePath('root'), kind: 'folder' as const }
  const other = { ...root, id: 'other', path: _hygiene_fixturePath('other') }
  const remote = { ...root, hostId: 'remote' }
  const workspaces = [root, other, remote]
  const folders = workspaces.map(folderSpaceFacts)
  const home = (hostId: string) => ({ zoneId: homeZoneId(hostId), workspaceId: 'topics', kind: 'home' as const,
    hostId, directoryPath: _hygiene_fixturePath('topics'), branch: null })
  const homes = [home(root.hostId), home(remote.hostId)]
  const projects = (hostId: string) => folders.filter(({ space }) => space.hostId === hostId).map(({ space }) => space.spaceId)
  const catalog: AgentMuxSpaceCatalog = {
    spaces: folders.map(({ space }) => space), zones: [...homes, ...folders.map(({ zone }) => zone)],
    bindings: [...folders.map(({ space, zone }) => ({ spaceId: space.spaceId, zoneId: zone.zoneId })),
      ...homes.flatMap(zone => projects(zone.hostId).map(spaceId => ({ spaceId, zoneId: zone.zoneId })))],
    locations: [], regions: [], tabs: []
  }
  const bindings = Object.fromEntries(homes.map(zone => [zone.zoneId, { spaceId: zone.hostId, workspaceId: zone.workspaceId,
    topicId: 'shared', relations: Object.fromEntries(projects(zone.hostId).map(id => [id, true])) }]))
  const topics = deriveFocusProjectLanes(homes.map(zone => ({ id: 'member', hostId: zone.hostId, workspaceId: zone.workspaceId,
    workspaceName: 'Topics', workspacePath: zone.directoryPath, topicId: 'shared' } as FocusContext)))
    .map(lane => ({ ...lane, objectKind: 'topic' as const }))
  const directories = deriveFocusProjectLanes(workspaces.map(workspace => ({ id: workspace.id, hostId: workspace.hostId,
    workspace, workspaceId: workspace.id, workspacePath: workspace.path } as FocusContext)), { workspaces })
  for (const lanes of [topics, [...directories, ...topics], [...topics, ...directories], topics]) {
    const groups = deriveFocusCollectionLanes(lanes, catalog, { bindings, categories: [] })
    const { byLane, options } = focusScanProjectFilters(groups)
    expect([...options.keys()].sort()).toEqual(workspaces.map(workspace => focusProjectKey(workspace.hostId, workspace.id)).sort())
    for (const topic of topics) {
      const ids = workspaces.filter(workspace => workspace.hostId === topic.hostId).map(workspace => focusProjectKey(topic.hostId, workspace.id))
      expect([...byLane.get(topic.id)!].sort()).toEqual(ids.sort())
    }
  }
  const [first] = folders
  const duplicate = folderSpaceFacts({ ...root, id: 'duplicate' })
  const ambiguous = { ...catalog, zones: [...catalog.zones, duplicate.zone],
    bindings: [...catalog.bindings, { zoneId: duplicate.zone.zoneId, spaceId: first!.space.spaceId }] }
  const options = focusScanProjectFilters(deriveFocusCollectionLanes(topics, ambiguous, { bindings, categories: [] })).options
  expect(options.has(focusProjectKey(root.hostId, first!.space.spaceId))).toBe(true)
  expect(options.has(focusProjectKey(remote.hostId, remote.id))).toBe(true)
})

it('retains completed and terminal-only projects while distinguishing live Agent Run counts', () => {
  const rows = [{ id: 'a', hostId: 'local', workspaceId: 'alpha', workspaceName: 'Alpha', workspacePath: _hygiene_fixturePath("alpha"), liveAgent: true }, { id: 'done', hostId: 'local', workspaceId: 'alpha', workspaceName: 'Alpha', workspacePath: _hygiene_fixturePath("alpha"), liveAgent: false }, { id: 'terminal', hostId: 'local', workspaceId: 'beta', workspaceName: 'Beta', workspacePath: _hygiene_fixturePath("beta"), liveAgent: false }] as FocusContext[]
  const lanes = deriveFocusProjectLanes(rows)
  expect(lanes.map(lane => ({ workspaceId: lane.workspaceId, labels: lane.labels, active: lane.activeAgentRefs.map(ref => ref.id), contexts: lane.contextRefs.map(ref => ref.id) }))).toEqual([
    { workspaceId: 'alpha', labels: ['Alpha'], active: ['a'], contexts: ['a', 'done'] }, { workspaceId: 'beta', labels: ['Beta'], active: [], contexts: ['terminal'] }
  ])
})
it('preserves a known checkout association when Git no longer lists the checkout', () => {
  const before = retainedWorktreeFacts([], { kind: 'git-repository', hostId: 'local', repoPath: _hygiene_fixturePath("repo"), branches: [{ name: 'feature', worktreePath: _hygiene_fixturePath("checkout"), workspaceId: 'checkout', isCurrent: false }] })
  expect(before).toEqual([{ hostId: 'local', repoPath: _hygiene_fixturePath("repo"), path: _hygiene_fixturePath("checkout"), branch: 'feature', removed: false }])
  expect(retainedWorktreeFacts(before, { kind: 'git-repository', hostId: 'local', repoPath: _hygiene_fixturePath("repo"), branches: [{ name: 'feature', worktreePath: null, workspaceId: null, isCurrent: false }] })).toEqual([{ ...before[0], removed: true }])
})
it('gathers closed worktree Agents with the default project while preserving original Context execution paths', () => {
  const target: WorkspaceRecord = { id: 'default', name: 'Project', kind: 'folder', hostId: 'local', path: _hygiene_fixturePath('project') }
  const source: WorkspaceRecord = { id: 'checkout', name: 'Feature', kind: 'worktree', hostId: 'local', path: _hygiene_fixturePath('project-checkout'),
    repoPath: target.path, branch: 'feature', closeout: { targetWorkspaceId: target.id, operationId: 'close-original', cleanup: 'pending', reason: 'Original execution resources remain.' } }
  const row = (id: string, workspace: WorkspaceRecord): FocusContext => ({ id, hostId: workspace.hostId, workspace, workspaceId: workspace.id,
    workspaceName: workspace.name, workspacePath: workspace.path, topicId: null, liveAgent: true }) as FocusContext
  const rows = [row('original-agent', source), row('default-agent', target)]
  const config = { workspaces: [target, source] } as AppConfig
  for (const removed of [false, true]) {
    const lanes = deriveFocusProjectLanes(rows, config, { topics: {}, worktrees: [{ hostId: source.hostId, path: source.path, repoPath: target.path, branch: source.branch!, removed }] })
    expect(lanes).toHaveLength(1)
    expect(lanes[0]).toMatchObject({ workspaceId: target.id, projectId: target.id, path: target.path, labels: ['Project'], recovery: null,
      activeAgentRefs: (['original-agent', 'default-agent']).map(id => ({ hostId: 'local', id })), contextRefs: (['original-agent', 'default-agent']).map(id => ({ hostId: 'local', id })) })
  }
  expect(rows[0]!.workspacePath).toBe(source.path)
  expect(rows[0]!.workspace).toBe(source)
  const { closeout: _closeout, ...openSource } = source
  const openLanes = deriveFocusProjectLanes([row('original-agent', openSource)], { ...config, workspaces: [target, openSource] })
  expect(openLanes[0]).toMatchObject({ workspaceId: source.id, path: source.path, labels: ['Project', 'feature'] })
})
it('does not infer project membership from a detached retained Tab after its resource is withdrawn', () => {
  const target: WorkspaceRecord = { id: 'default', name: 'Project', kind: 'folder', hostId: 'local', path: _hygiene_fixturePath('project') }
  const originalPath = _hygiene_fixturePath('project-checkout')
  const row = { id: 'original-agent', hostId: 'local', workspaceId: 'unregistered', workspaceName: 'Feature', workspacePath: originalPath,
    topicId: null, liveAgent: true } as FocusContext
  const tabs = { original: { workspaceId: target.id, regions: { original: { sessionId: row.id } } } } as unknown as Record<string, WorkbenchTab>
  const lanes = deriveFocusProjectLanes([row], { workspaces: [target] } as AppConfig, { topics: {}, worktrees: [{ hostId: 'local', path: originalPath, repoPath: target.path, branch: 'feature', removed: true }] }, new Map(), Date.now())
  expect(lanes).toHaveLength(1)
  expect(lanes[0]).toMatchObject({ workspaceId: 'unconfirmed-project', labels: ['Project location unconfirmed'], path: '', recovery: null, locationUnconfirmed: true, activeAgentRefs: ([row.id]).map(id => ({ hostId: 'local', id })) })
  expect(row.workspacePath).toBe(originalPath)
})

function checkoutScene() {
  const root: WorkspaceRecord = { id: 'root', name: 'Root', kind: 'folder', hostId: 'local', path: _hygiene_fixturePath('root') }
  const child: WorkspaceRecord = { id: 'child', name: 'Child', kind: 'worktree', hostId: 'local', path: _hygiene_fixturePath('child'),
    repoPath: root.path, branch: 'test' }
  const rows = [root, child].map((workspace, i) => ({ id: workspace.id, kind: 'agent', hostId: workspace.hostId, workspace,
    workspaceId: workspace.id, workspacePath: workspace.path, lastActivityAt: i ? 9000 : 1000, bucket: i ? 'attention' : 'working' })) as FocusContext[]
  const placement = (status: 'confirmed' | 'unconfirmed') => new Map([[JSON.stringify(['local', child.id]), {
    occurrenceCount: status === 'confirmed' ? 1 : 0,
    locations: { status, occurrences: [{
      source: { spaceId: null, zoneId: null, workspaceId: child.id, hostId: 'local' },
      display: { workspaceId: child.id, hostId: 'local', groupId: 'g', tabId: 't', regionId: 'r' }
    }] }
  }]])
  const lanes = (status: 'confirmed' | 'unconfirmed', contexts = rows) => deriveFocusProjectLanes(contexts, { workspaces: [root, child] },
    undefined, placement(status), 10000)
  return { root, child, rows, lanes }
}

it('does not lend a retained unconfirmed checkout activity or priority to a confirmed project', () => {
  const { root, child, lanes } = checkoutScene()
  const retained = lanes('unconfirmed')
  expect(retained.find(lane => lane.workspaceId === child.id)).toMatchObject({ locationUnconfirmed: true, lastActivityAt: 9000, orderPriority: 0 })
  expect(retained.find(lane => lane.workspaceId === root.id)).toMatchObject({ lastActivityAt: 1000, orderPriority: 1 })
  expect(lanes('confirmed').map(lane => [lane.lastActivityAt, lane.orderPriority])).toEqual([[9000, 0], [9000, 0]])
})

it.each(['confirmed', 'unconfirmed'])('keeps mixed placement facts on the same checkout separate with %s first', first => {
  const { root, child, rows, lanes } = checkoutScene()
  const peer: FocusContext = { ...rows[1]!, id: 'peer', lastActivityAt: 4000, bucket: 'working' }
  const contexts = [rows[0]!, ...(first === 'confirmed' ? [peer, rows[1]!] : [rows[1]!, peer])]
  const original = lanes('confirmed', contexts)
  const checkout = original.find(lane => lane.workspaceId === child.id)!
  expect(original).toHaveLength(2)
  expect(checkout.contextRefs.map(ref => ref.id)).toEqual(contexts.slice(1).map(row => row.id))
  const mixed = lanes('unconfirmed', contexts)
  expect(mixed.find(lane => lane.workspaceId === root.id)).toMatchObject({ lastActivityAt: 4000, orderPriority: 1 })
  expect(new Set(mixed.map(lane => lane.id)).size).toBe(3)
  expect(mixed.find(lane => lane.id === checkout.id)).toMatchObject({ workspaceId: child.id, projectId: root.id,
    lastActivityAt: 4000, orderPriority: 1, contextRefs: [{ hostId: 'local', id: peer.id }] })
  expect(mixed.find(lane => lane.locationUnconfirmed)).toMatchObject({ workspaceId: child.id, path: child.path,
    lastActivityAt: 9000, orderPriority: 0, contextRefs: [{ hostId: 'local', id: rows[1]!.id }] })
  expect(lanes('confirmed', contexts)).toEqual(original)
})
