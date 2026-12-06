import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxSpatialStateStore, connectAgentMuxRpc, legacyProjectLinksResourceKey, parseTopicParams, parseTopicResult } from '@agentmux/core'
import { mintObjectId } from '@agentmux/core/object-id'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { createWorkbenchViewLayout, createWorkspaceLayout } from '@agentmux/core/spatial-layout'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { createHostContent } from '../src/content-owner.js'
import { OrdinaryWorkspaceFiles } from '../src/ordinary-files.js'

const roots: string[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true }) })

async function project(git = false) {
  const root = await mkdtemp(join(tmpdir(), 'amux-links-'))
  roots.push(root)
  const hostId = 'local', spaceId = 'search', topicId = mintObjectId()
  const zones = ['main', 'experiment'].map(workspaceId => ({ zoneId: workspaceId, hostId, workspaceId,
    kind: git ? 'worktree' as const : 'directory' as const, directoryPath: join(root, workspaceId), branch: git ? workspaceId : null }))
  await mkdir(zones[0]!.directoryPath)
  if (git) {
    const run = (...args: string[]) => execFileSync('git', ['-c','core.hooksPath=/dev/null',...args], { cwd: zones[0]!.directoryPath })
    run('init','-q','-b','main')
    run('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','--no-gpg-sign','--no-verify','-qm','init')
    run('worktree','add','-q','-b','experiment',zones[1]!.directoryPath)
  } else await mkdir(zones[1]!.directoryPath)
  const otherPath = join(root, 'other')
  await mkdir(otherPath)
  const otherZone = { zoneId: 'other', hostId, workspaceId: 'other', kind: 'directory' as const, directoryPath: otherPath, branch: null }
  const workspaces = [...zones.map(z => ({ id: z.workspaceId, path: z.directoryPath, hostId, name: 'Search' })),
    { id: 'other', path: otherPath, hostId, name: 'Other' }]
  const configurationPath = join(root,'config.json'), statePath = join(root,'spatial.json')
  await writeFile(configurationPath,JSON.stringify({ hosts:[{id:hostId,kind:'local',label:'Local'}],workspaces }))
  const spatial = new AgentMuxSpatialStateStore(statePath)
  const first = await spatial.commit({ expectedRevision: 0, graph: {
    spaces: [{ spaceId, kind:'folder', name: 'Search', directoryPath: zones[0]!.directoryPath, hostId, projectId: spaceId },
      { spaceId: 'other-space', kind:'folder', name: 'Other', directoryPath: otherPath, hostId, projectId: 'other-space' }],
    zones: [...zones, otherZone], bindings: [...zones.map(z => ({ spaceId, zoneId: z.zoneId })), { spaceId: 'other-space', zoneId: 'other' }],
    tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {}
  } })
  const graph = addProjectTopic(first.graph,{ spaceId, sourceZoneId:'main', topicId, title:'Ranking',expectedRevision:first.revision })
  await spatial.commit({ expectedRevision:first.revision, graph })
  const ordinary = new OrdinaryWorkspaceFiles()
  const open = () => createHostContent({configurationPath,spatial:new AgentMuxSpatialStateStore(statePath),files:ordinary}).topics!
  const zonePath = zones[1]!.directoryPath
  const target = { hostId, workspaceId:'experiment', workspacePath:zonePath, zoneId:'experiment', zonePath }
  const otherTarget = { hostId, workspaceId:'other', workspacePath:otherPath, zoneId:'other', zonePath:otherPath }
  const file = join(zonePath, 'design.md')
  await writeFile(file, '# Search\n## Ranking\nExperiment')
  await writeFile(join(otherPath, 'design.md'), '# Other\n## Ranking\nCross project')
  await writeFile(join(zones[0]!.directoryPath,'design.md'), '# Main')
  const main = zones[0]!, scope = { spaceId, topicZoneId: projectTopicZoneId(topicId) }
  const self = { kind: 'section' as const, path: 'design.md', heading: 'Main', target: { hostId, workspaceId: main.workspaceId,
    workspacePath: main.directoryPath, zonePath: main.directoryPath, zoneId: scope.topicZoneId } }
  return { root, open, spatial, ordinary, file, topicId, configurationPath, main, self, scope,
    workface:{kind:'workface' as const,target}, section:{kind:'section' as const,target,path:'design.md',heading:'Ranking'},
    crossSection:{kind:'section' as const,target:otherTarget,targetSpaceId:'other-space',path:'design.md',heading:'Ranking'} }
}

it('preserves workface, section and session links across transfer, reopen and transfer back', async () => {
  const { root, open, spatial, scope, topicId, workface, crossSection } = await project()
  const current = (await spatial.read())!
  const sessionTab = { tabId: 'session-tab', zoneId: workface.target.zoneId, workspaceId: workface.target.workspaceId,
    name: 'Session', regionIds: ['session-region'] }
  const sessionRegion = { regionId: 'session-region', tabId: 'session-tab', kind: 'agent' as const,
    agentSessionId: 'session', runId: 'run', execution: { hostId: 'local', cwd: workface.target.workspacePath } }
  await spatial.commit({ expectedRevision: current.revision, graph: {
    ...current.graph,
    tabs: [...current.graph.tabs, sessionTab],
    regions: [...current.graph.regions, sessionRegion],
    layouts: { ...current.graph.layouts, experiment: createWorkspaceLayout('session-group', ['session-tab']) },
    tabLayouts: { ...current.graph.tabLayouts, 'session-tab': createWorkbenchViewLayout('session-region') }
  } })
  const server = new AgentMuxControlServer({ socketPath: join(root, 'transfer.sock'), coreClients: () => [], spatialState: spatial, topics: open() })
  await server.start()
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  try {
    const links = [
      { ...workface, share: 'workface' as const },
      crossSection,
      { kind: 'session' as const, targetSpaceId: scope.spaceId, share: 'session' as const,
        target: { hostId: 'local', agentSessionId: 'session', runId: 'run', zoneId: workface.target.zoneId,
          tabId: 'session-tab', regionId: 'session-region', displayWorkspaceId: 'experiment', groupId: 'session-group' } }
    ]
    let linkRevision = 0
    for (const link of links) {
      const saved = await client.call('topic.project.link', { ...scope, action: 'add', expectedRevision: linkRevision, link })
      linkRevision = saved.revision
    }
    expect((await client.call('topic.project.links', scope)).links).toEqual(links)
    const beforeTransfer = (await spatial.read())!
    await client.call('space.project-topic.transfer', {
      spaceId: scope.spaceId, topicId, targetSpaceId: 'other-space', confirmation: 'transfer', expectedRevision: beforeTransfer.revision
    })
    const moved = await client.call('topic.project.links', { spaceId: 'other-space', topicZoneId: scope.topicZoneId })
    expect(moved).toMatchObject({ spaceId: 'other-space', topicZoneId: scope.topicZoneId, revision: linkRevision })
    expect(moved.links[0]).toMatchObject({ ...links[0], targetSpaceId: scope.spaceId })
    const removed = await client.call('topic.project.link', {
      spaceId: 'other-space', topicZoneId: scope.topicZoneId, action: 'remove', expectedRevision: moved.revision, link: moved.links[0]!
    })
    const replacement = { ...workface, targetSpaceId: scope.spaceId, share: 'files' as const }
    const edited = await client.call('topic.project.link', {
      spaceId: 'other-space', topicZoneId: scope.topicZoneId, action: 'add', expectedRevision: removed.revision, link: replacement
    })
    const transferredBack = await client.call('space.project-topic.transfer', {
      spaceId: 'other-space', topicId, targetSpaceId: scope.spaceId, confirmation: 'transfer', expectedRevision: (await spatial.read())!.revision
    })
    expect(transferredBack.previousSpaceId).toBe('other-space')
    const returned = await client.call('topic.project.links', scope)
    expect(returned).toMatchObject({ spaceId: scope.spaceId, topicZoneId: scope.topicZoneId, revision: edited.revision })
    expect(returned.links).toContainEqual(replacement)
    expect(returned.links).not.toContainEqual(expect.objectContaining({ share: 'workface', target: workface.target }))
  } finally {
    await client.dispose()
    await server.stop()
  }
}, 30000)

it('moves only the original Topic section in a mixed legacy list, including after the next edit and transfer back', async () => {
  const { root, open, spatial, scope, topicId, main, self, ordinary } = await project()
  const { target } = self
  const destination = { ...scope, spaceId: 'other-space' }
  const sibling = { ...self, target: { ...target, zoneId: main.zoneId } }
  const foreign = { ...self, targetSpaceId: 'third-project' }
  const stale = { ...self, target: { ...target, workspacePath: join(root, 'previous') } }
  const saved = await spatial.commitOwnedResource({
    key: legacyProjectLinksResourceKey(scope), expectedRevision: (await spatial.read())!.revision,
    value: { ...scope, revision: 3, links: [self, sibling, foreign, stale] }
  })
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), coreClients: () => [], spatialState: spatial, topics: open() })
  await server.start()
  try {
    const cli = async (args: string[]) => {
      const response = await runCompiledObjectCli(args, objectCliEnvironment(root))
      expect(response.code, response.stderr).toBe(0)
      return JSON.parse(response.stdout).result
    }
    const transfer = (from: string, to: string, revision: number) => cli(['space', 'project-topic', 'transfer', '--space', from,
      '--topic', topicId, '--target-space', to, '--confirm', 'transfer', '--revision', String(revision)])
    await transfer(scope.spaceId, destination.spaceId, saved.state.revision)
    const read = vi.spyOn(ordinary, 'read')
    const moved = await cli(['topic', 'project', 'links', '--space', destination.spaceId, '--zone', scope.topicZoneId])
    const linked = { ...self, targetSpaceId: destination.spaceId }
    const originalSibling = { ...sibling, targetSpaceId: scope.spaceId }
    const retained = { ...stale, targetSpaceId: scope.spaceId }
    expect(moved).toEqual({ ...destination, revision: 3, links: [linked, originalSibling, foreign, retained] })
    expect(await open().call('topic.project.links', destination)).toEqual(moved)
    await expect(open().call('topic.project.link', {
      ...destination, action: 'add', link: self, expectedRevision: moved.revision
    })).rejects.toMatchObject({ code: 'PROJECT_LINK_CHANGED' })
    const edited = await open().call('topic.project.link', {
      ...destination, action: 'remove', link: retained, expectedRevision: moved.revision
    })
    expect(edited.links).toEqual([linked, originalSibling, foreign])
    await transfer(destination.spaceId, scope.spaceId, (await spatial.read())!.revision)
    expect((await open().call('topic.project.links', scope)).links).toEqual([
      { ...self, targetSpaceId: scope.spaceId }, originalSibling, foreign
    ])
    expect(read).not.toHaveBeenCalled()
  } finally { await server.stop() }
})

it('preserves a transferred section across an unrelated unlink while its Workspace is ambiguous', async () => {
  const { open, spatial, scope, topicId, self, crossSection, configurationPath } = await project()
  const { hostId, workspaceId } = self.target
  const destination = { ...scope, spaceId: 'other-space' }
  const owner = open()
  await owner.call('topic.project.link', { ...scope, expectedRevision: 0, action: 'add', link: self })
  await owner.call('topic.project.link', { ...scope, expectedRevision: 1, action: 'add', link: crossSection })
  const server = new AgentMuxControlServer({ spatialState: spatial, coreClients: () => [], topics: owner })
  try {
    await server.callRpc('space.project-topic.transfer', {
      spaceId: scope.spaceId, topicId, targetSpaceId: destination.spaceId, confirmation: 'transfer',
      expectedRevision: (await spatial.read())!.revision
    }, { transport: 'unix', principal: { kind: 'user', id: 'local-user:test' } })
    const config = await readFile(configurationPath, 'utf8')
    const ambiguous = JSON.parse(config)
    ambiguous.workspaces.push({ id: workspaceId, hostId, path: crossSection.target.workspacePath })
    await writeFile(configurationPath, JSON.stringify(ambiguous))
    const listed = await open().call('topic.project.links', destination)
    const unresolved = { ...self, targetSpaceId: scope.spaceId }
    expect(listed.links).toEqual([unresolved, crossSection])
    const removed = await open().call('topic.project.link', {
      ...destination, expectedRevision: listed.revision, action: 'remove', link: crossSection
    })
    expect(removed).toMatchObject({ ...destination, links: [unresolved] })
    const { targetSpaceId: _space, ...implicit } = crossSection
    await open().call('topic.project.link', {
      ...destination, expectedRevision: removed.revision, action: 'add', link: implicit
    })
    await writeFile(configurationPath, config)
    expect((await open().call('topic.project.links', destination)).links).toEqual([
      { ...self, targetSpaceId: destination.spaceId }, crossSection
    ])
  } finally { await server.stop() }
})

it('keeps colliding section addresses separately removable after a transfer', async () => {
  const { open, spatial, scope, topicId, self } = await project()
  const original = { ...self, targetSpaceId: scope.spaceId }
  const destination = { ...scope, spaceId: 'other-space' }
  const explicit = { ...original, targetSpaceId: destination.spaceId }
  const saved = await spatial.commitOwnedResource({
    key: legacyProjectLinksResourceKey(scope), expectedRevision: (await spatial.read())!.revision,
    value: { ...scope, revision: 2, links: [original, explicit] }
  })
  const server = new AgentMuxControlServer({ spatialState: spatial, coreClients: () => [], topics: open() })
  const context = { transport: 'unix' as const, principal: { kind: 'user' as const, id: 'local-user:test' } }
  try {
    await server.callRpc('space.project-topic.transfer', {
      spaceId: scope.spaceId, topicId, targetSpaceId: destination.spaceId, confirmation: 'transfer', expectedRevision: saved.state.revision
    }, context)
    const moved = await server.callRpc('topic.project.links', destination, context)
    expect(moved.links).toEqual([original, explicit])
    const removed = await server.callRpc('topic.project.link', {
      ...destination, action: 'remove', link: original, expectedRevision: moved.revision
    }, context)
    expect(removed.links).toEqual([explicit])
    expect((await open().call('topic.project.links', destination)).links).toEqual([explicit])
  } finally { await server.stop() }
})

it('does not adopt a self section when its legacy key contradicts the stored owner', async () => {
  const { open, spatial, scope, self } = await project()
  const original = { ...self, targetSpaceId: 'other-space' }
  await spatial.commitOwnedResource({
    key: legacyProjectLinksResourceKey(scope), expectedRevision: (await spatial.read())!.revision,
    value: { ...scope, spaceId: 'other-space', revision: 1, links: [original] }
  })
  const listing = await open().call('topic.project.links', scope)
  expect(listing.links).toEqual([original])
  expect((await open().call('topic.project.link', {
    ...scope, expectedRevision: listing.revision, action: 'remove', link: original
  })).links).toEqual([])
})

it('rejects transfer when the destination already owns a conflicting project-links resource', async () => {
  const { root, open, spatial, scope, topicId, workface } = await project()
  const owner = open()
  const added = await owner.call('topic.project.link', { ...scope, action: 'add', expectedRevision: 0,
    link: { ...workface, targetSpaceId: scope.spaceId, share: 'workface' as const } })
  const current = (await spatial.read())!
  const conflict = { spaceId: 'other-space', topicZoneId: scope.topicZoneId, revision: 1, links: added.links }
  await spatial.commitOwnedResource({
    key: legacyProjectLinksResourceKey({ spaceId: 'other-space', topicZoneId: scope.topicZoneId }),
    expectedRevision: current.revision,
    value: conflict
  })
  const server = new AgentMuxControlServer({ socketPath: join(root, 'transfer-conflict.sock'), coreClients: () => [], spatialState: spatial, topics: open() })
  await server.start()
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  try {
    const before = await spatial.read()
    await expect(client.call('space.project-topic.transfer', {
      spaceId: scope.spaceId, topicId, targetSpaceId: 'other-space', confirmation: 'transfer', expectedRevision: before!.revision
    })).rejects.toMatchObject({ code: 'PROJECT_TOPIC_TARGET_CHANGED' })
    expect(await spatial.read()).toEqual(before)
    expect(await client.call('topic.project.links', scope)).toMatchObject({ revision: 1, links: added.links })
  } finally {
    await client.dispose()
    await server.stop()
  }
}, 30000)

it('preserves provenance when a legacy link is edited before transfer', async () => {
  const { root, open, spatial, scope, topicId, workface, section } = await project()
  const current = (await spatial.read())!
  await spatial.commitOwnedResource({
    key: legacyProjectLinksResourceKey(scope),
    expectedRevision: current.revision,
    value: { spaceId: scope.spaceId, topicZoneId: scope.topicZoneId, revision: 1, links: [workface] }
  })
  const owner = open()
  const edited = await owner.call('topic.project.link', {
    ...scope, action: 'add', expectedRevision: 1, link: section
  })
  expect(edited.revision).toBe(2)
  const state = (await spatial.read())!
  const server = new AgentMuxControlServer({ socketPath: join(root, 'legacy-edit-transfer.sock'), coreClients: () => [], spatialState: spatial, topics: open() })
  await server.start()
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  try {
    const moved = await client.call('space.project-topic.transfer', {
      spaceId: scope.spaceId, topicId, targetSpaceId: 'other-space', confirmation: 'transfer', expectedRevision: state.revision
    })
    await client.call('space.project-topic.transfer', {
      spaceId: 'other-space', topicId, targetSpaceId: scope.spaceId, confirmation: 'transfer',
      expectedRevision: (await spatial.read())!.revision
    })
    expect(moved.spaceId).toBe('other-space')
    expect((await client.call('topic.project.links', scope)).links).toEqual([workface, section])
  } finally {
    await client.dispose()
    await server.stop()
  }
}, 30000)

it.each([false,true])('keeps a workface and a section independent across reopen, git=%s', async git => {
  const { open, ordinary, scope, file, spatial, workface, section } = await project(git)
  const before = (await spatial.read())!.graph
  const reads = vi.spyOn(ordinary,'read')
  const owner = open()
  const add = { ...scope, expectedRevision:0, action:'add' as const, link:workface }
  const saved = await owner.call('topic.project.link', add)
  expect(saved).toMatchObject({revision:1,links:[workface],diskDurability:'confirmed'})
  expect(reads).not.toHaveBeenCalled()
  await expect(owner.call('topic.project.link',{ ...add, link:section })).rejects.toThrow()
  await owner.call('topic.project.link',{ ...add, expectedRevision:1, link:section })
  expect(reads).toHaveBeenCalledTimes(1)
  expect((await open().call('topic.project.links',scope)).links).toEqual([workface,section])
  const { resources, ...after } = (await spatial.read())!.graph
  const { resources: original, ...topology } = before
  expect(after).toEqual(topology)
  expect(resources).toMatchObject(original)
  expect(JSON.stringify(resources)).not.toContain('Experiment')
  await rm(file)
  const removed = await open().call('topic.project.link',{ ...add,action:'remove',expectedRevision:2 })
  expect(removed.links).toEqual([section])
  expect((await open().call('topic.project.link',{...add,link:section,action:'remove',expectedRevision:3})).links).toEqual([])
  expect(reads).toHaveBeenCalledTimes(1)
}, 30000)

it('rejects mismatched targets and ambiguous or missing section titles without saving',async () => {
  const { open, scope, file, workface, section } = await project()
  const owner = open()
  const change = {...scope,action:'add' as const,expectedRevision:0,link:section}
  for (const text of ['# Ranking\n## Ranking','\x60\x60\x60\n# Ranking\n\x60\x60\x60']) {
    await writeFile(file,text)
    await expect(owner.call('topic.project.link',change)).rejects.toMatchObject({code:'PROJECT_SECTION_UNCONFIRMED'})
    expect(await readFile(file,'utf8')).toBe(text)
  }
  for (const target of [{ ...workface.target,zonePath:'/elsewhere' },{ ...workface.target,hostId:'other' },
    { ...workface.target,workspacePath:'/elsewhere' }, { ...workface.target,zoneId:'missing' }])
    await expect(owner.call('topic.project.link',{ ...change,link:{...workface,target} })).rejects.toThrow()
  expect(()=>parseTopicParams('topic.project.link',{...change,link:{...section,path:'../design.md'}})).toThrow()
  expect(()=>parseTopicParams('topic.project.link',{...change,link:{...workface,target:{...workface.target,zoneId:scope.topicZoneId}}})).toThrow()
  expect(()=>parseTopicResult('topic.project.link',{...scope,revision:1,diskDurability:'confirmed',links:[workface]},change)).toThrow()
  expect(await owner.call('topic.project.links',scope)).toEqual({...scope,revision:0,links:[]})
})

it('round trips the same reference through the shipping CLI and Host owner',async () => {
  const { root,open,scope,section } = await project()
  const server = new AgentMuxControlServer({ socketPath:join(root,'control.sock'),coreClients:()=>[],topics:open() })
  await server.start()
  try {
    const cli = async (args:string[],input?:unknown) => {
      const response = await runCompiledObjectCli(['topic','project',...args],objectCliEnvironment(root), input ? JSON.stringify(input):'')
      expect(response.code,response.stderr).toBe(0)
      return JSON.parse(response.stdout).result
    }
    const change = {...scope,link:section,expectedRevision:0,action:'add'}
    const added = await cli(['link','--input','-'],change)
    expect(added).toMatchObject({diskDurability:'confirmed',revision:1,links:[section]})
    const read = await cli(['links','--space',scope.spaceId,'--zone',scope.topicZoneId])
    expect(read.links).toEqual([section])
    expect((await cli(['link','--input','-'],{...change,expectedRevision:read.revision,action:'remove'})).links).toEqual([])
  } finally { await server.stop() }
},60000)

it('uses the original workface while offline and never substitutes an unbound Zone', async () => {
  const { open, scope, spatial, workface, section, file } = await project()
  await rm(workface.target.zonePath, { recursive: true })
  const input = { ...scope, expectedRevision:0, action:'add' as const, link:workface }
  expect((await open().call('topic.project.link', input)).links).toEqual([workface])
  await expect(open().call('topic.project.link', { ...input, expectedRevision:1, link:section })).rejects.toThrow()
  await expect(readFile(file)).rejects.toMatchObject({ code:'ENOENT' })
  const owner = open()
  const { graph, revision } = (await spatial.read())!
  const target = graph.zones.find(z => z.zoneId === workface.target.zoneId)!
  target.directoryPath += '/moved'
  await spatial.commit({ expectedRevision:revision, graph })
  const retained = await owner.call('topic.project.links', scope)
  expect(retained.links).toEqual([workface])
  expect((await owner.call('topic.project.link', { ...input, action:'remove', expectedRevision:retained.revision })).links).toEqual([])
  await expect(owner.call('topic.project.link', { ...input, expectedRevision:2 })).rejects.toMatchObject({code:'PROJECT_LINK_CHANGED'})
})

it('keeps a single winner for two simultaneous changes against the same revision', async () => {
  const { scope, open, workface, section } = await project()
  const changes = await Promise.allSettled([workface, section].map(link => open().call('topic.project.link',
    { ...scope, link, action:'add', expectedRevision:0 })))
  expect(changes.filter(item => item.status === 'fulfilled')).toHaveLength(1)
  expect(changes.find(item => item.status === 'rejected')).toMatchObject({ reason:{code:'PROJECT_LINK_CHANGED'} })
  const read = await open().call('topic.project.links', scope)
  expect(read.revision).toBe(1)
  expect(read.links).toHaveLength(1)
})

it('reads a cross-project section from its exact target Space', async () => {
  const { open, scope, crossSection, ordinary } = await project()
  const read = vi.spyOn(ordinary, 'read')
  await open().call('topic.project.link', { ...scope, action: 'add', expectedRevision: 0, link: crossSection })
  expect(read.mock.calls[0]?.[0]).toMatchObject({ id: 'other', path: crossSection.target.workspacePath })
  expect(read.mock.calls[0]?.[1]).toBe('design.md')
})

it('treats an old same-Space link as the same link after an explicit share choice', async () => {
  const { open, scope, workface } = await project()
  const old = { kind: 'workface' as const, target: workface.target }
  await open().call('topic.project.link', { ...scope, action: 'add', expectedRevision: 0, link: old })
  await expect(open().call('topic.project.link', {
    ...scope, action: 'add', expectedRevision: 0, link: { ...workface, share: 'workface' }
  })).rejects.toMatchObject({ code: 'PROJECT_LINK_CHANGED' })
})

it('requires an exact Session display occurrence and retains it for removal', async () => {
  const { open, scope, spatial, workface } = await project()
  const current = (await spatial.read())!
  const graph = {
    ...current.graph,
    tabs: [{ tabId: 'session-tab', zoneId: workface.target.zoneId, workspaceId: workface.target.workspaceId, name: 'Session', regionIds: ['session-region'] }],
    regions: [{ regionId: 'session-region', tabId: 'session-tab', kind: 'agent' as const, agentSessionId: 'session', runId: 'run', execution: { hostId: 'local', cwd: workface.target.workspacePath } }],
    layouts: { ...current.graph.layouts, experiment: createWorkspaceLayout('session-group', ['session-tab']) },
    tabLayouts: { ...current.graph.tabLayouts, 'session-tab': createWorkbenchViewLayout('session-region') }
  }
  await spatial.commit({ expectedRevision: current.revision, graph })
  const session = { kind: 'session' as const, targetSpaceId: scope.spaceId, share: 'session' as const,
    target: { hostId: 'local', agentSessionId: 'session', runId: 'run', zoneId: 'experiment', tabId: 'session-tab',
      regionId: 'session-region', displayWorkspaceId: 'experiment', groupId: 'session-group' } }
  await expect(open().call('topic.project.link', { ...scope, action: 'add', expectedRevision: 0,
    link: { ...session, target: { ...session.target, groupId: 'missing' } } })).rejects.toMatchObject({ code: 'PROJECT_LINK_CHANGED' })
  const added = await open().call('topic.project.link', { ...scope, action: 'add', expectedRevision: 0, link: session })
  expect(added.links).toEqual([session])
  await open().call('topic.project.link', { ...scope, action: 'remove', expectedRevision: 1, link: session })
})
