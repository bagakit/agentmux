import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { addTabOccurrence, createWorkspaceLayout, moveTab, moveTabToNewGroup } from '@agentmux/layout'
import { reconcileSpatialGraphs } from '../src/renderer/src/lib/spatial-merge'
import { addWorkbenchRegion, createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { DesktopSpatialPersistence, desktopSpatialGraph, desktopWorkbenchFromSpatial, SpatialConflictError } from '../src/renderer/src/lib/desktop-spatial-state'

const file = (id: string) => ({ regionId: id, kind: 'file' as const, workspaceId: 'project', path: id + '.md' })
const original = createWorkbenchTab('editor', file('first'))
const split = addWorkbenchRegion(original, 'first', 'right', file('second'))

function graph(state: 'original' | 'closed' | 'split' | 'add' | 'move' | 'third' | 'edited' | 'mirror' | 'elsewhere', independent = false) {
  const editor = state === 'split' || state === 'edited' ? split : original
  const tabs = {
    anchor: createWorkbenchTab('anchor', file('anchor-file')),
    ...(state === 'closed' ? {} : { editor }),
    side: createWorkbenchTab('side', file('side-file')),
    other: createWorkbenchTab('other', file('other-file')),
    ...(independent ? { extra: createWorkbenchTab('extra', file('extra-file')) } : {})
  }
  let project = moveTabToNewGroup(createWorkspaceLayout('left', Object.keys(tabs)), 'side', 'left', 'left', 'right', 'right')
  project = moveTabToNewGroup(project, 'other', 'left', 'left', 'right', 'new')
  if (state === 'move') project = moveTab(project, 'editor', 'left', 'right', 1)
  if (state === 'add' || state === 'third') project = addTabOccurrence(project, 'right', 'editor')!
  if (state === 'third') project = addTabOccurrence(project, 'new', 'editor')!
  const mirror = createWorkspaceLayout('left', state === 'mirror' || state === 'elsewhere' ? ['anchor', 'editor'] : ['anchor'])
  const elsewhere = createWorkspaceLayout('left', state === 'elsewhere' ? ['other', 'editor'] : ['other'])
  const result = desktopSpatialGraph({ config: null, sessions: [], tabs, spaceZoneBindings: {}, spatialRequests: {}, layouts: { project, mirror, elsewhere } }, [])
  if (state === 'edited') result.resources['region:second'] = { ...result.resources['region:second'] as object, path: 'edited.md' }
  return result
}

it.each([
  { operation: 'add', concurrent: null, retry: false },
  { operation: 'move', concurrent: null, retry: false },
  { operation: 'mirror', concurrent: 'elsewhere', retry: false },
  { operation: 'split', concurrent: null, retry: false },
  { operation: 'add', concurrent: 'third', retry: false },
  { operation: 'create', concurrent: 'third', retry: false },
  { operation: 'create', concurrent: 'third', retry: true },
  { operation: 'split', concurrent: 'edited', retry: true },
  { operation: 'split', concurrent: 'edited', retry: false }
] as const)('closes known changes after a lost $operation reply and preserves $concurrent (lost retry $retry)', async ({ operation, concurrent, retry }) => {
  const dir = await mkdtemp(join(tmpdir(), 'amux-retry-close-'))
  const owner = new AgentMuxSpatialStateStore(join(dir, 'graph.json'))
  const notices: string[][] = []
  let offline = false
  const persistence = new DesktopSpatialPersistence({
    read: () => offline ? Promise.reject(new Error('Offline')) : owner.read(),
    onChange: listener => owner.subscribe(listener),
    commit: async input => {
      const saved = await owner.commit(input)
      if (input.expectedRevision === 1 || retry && input.expectedRevision === 3) {
        offline = true
        throw new Error('Lost reply')
      }
      return saved
    }
  }, error => {
    if (error instanceof SpatialConflictError) notices.push(error.conflicts.map(conflict => conflict.key))
  })
  try {
    await owner.commit({ expectedRevision: 0, graph: graph(operation === 'create' ? 'closed' : 'original') })
    await persistence.read()
    persistence.stage(graph(operation === 'create' ? 'add' : operation))
    await expect(persistence.flush()).rejects.toThrow('Lost reply')
    if (concurrent) await owner.commit({ expectedRevision: 2, graph: graph(concurrent) })
    offline = false
    persistence.removeEntity('editor')
    persistence.stage(graph('closed', true))
    if (retry) {
      await expect(persistence.flush()).rejects.toThrow('Lost reply')
      expect(notices).toEqual([])
      offline = false
    }
    await persistence.flush()
    const saved = (await new AgentMuxSpatialStateStore(owner.path).read())!.graph
    const cold = desktopWorkbenchFromSpatial(saved)
    expect(cold.tabs.extra?.regions['extra-file']).toMatchObject({ path: 'extra-file.md' })
    const placements = Object.entries(cold.layouts).flatMap(([workspace, layout]) =>
      layout.groups.filter(group => group.tabOrder.includes('editor')).map(group => [workspace, group.id]))
    const expected = concurrent === 'elsewhere' ? ['elsewhere', 'left'] : ['project', concurrent === 'third' ? 'new' : 'left']
    expect(placements).toEqual(concurrent ? [expected] : [])
    const ids = concurrent === 'edited' ? ['first', 'second'] : concurrent ? ['first'] : []
    expect(saved.tabs.filter(tab => tab.tabId === 'editor').map(tab => tab.regionIds)).toEqual(concurrent ? [ids] : [])
    expect(saved.regions.filter(region => region.tabId === 'editor').map(region => region.regionId)).toEqual(ids)
    expect(!!saved.tabLayouts.editor).toBe(!!concurrent)
    expect(Object.hasOwn(saved.resources, 'tab:editor')).toBe(!!concurrent)
    for (const id of ['first', 'second']) expect(Object.hasOwn(saved.resources, 'region:' + id)).toBe(ids.includes(id))
    if (concurrent === 'edited') expect(cold.tabs.editor?.regions.second).toMatchObject({ path: 'edited.md' })
    const reason = concurrent === 'edited' ? 'new-region' : 'new-placement'
    expect(notices).toEqual(concurrent ? [['tabs:editor:' + reason]] : [])
    expect(persistence.pendingChanges).toBe(false)
  } finally {
    persistence.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

it.each([false, true])('does not restore a collapsed Group from a lost creation reply (new display %s)', anotherDisplay => {
  const attempted = graph('original')
  attempted.layouts.project = moveTabToNewGroup(attempted.layouts.project!, 'editor', 'left', 'left', 'right', 'fourth')
  const remote = structuredClone(attempted)
  remote.layouts.project!.activeGroupId = 'new'
  if (anotherDisplay) remote.layouts.elsewhere = addTabOccurrence(remote.layouts.elsewhere!, 'left', 'editor')!
  const { graph: saved } = reconcileSpatialGraphs(graph('closed'), graph('closed', true), remote, attempted)
  const cold = desktopWorkbenchFromSpatial(saved)
  expect(saved.layouts.project!.groups.some(group => group.tabOrder.includes('editor') || group.activeTabId === 'editor'
    || group.recentTabIds.includes('editor'))).toBe(false)
  expect(saved.layouts.project!.groups.map(group => group.id)).not.toContain('fourth')
  expect(saved.layouts.project!.activeGroupId).toBe('new')
  expect(saved.layouts.elsewhere!.groups[0]!.tabOrder.includes('editor')).toBe(anotherDisplay)
  expect(!!cold.tabs.editor).toBe(anotherDisplay)
  expect(cold.tabs.extra?.regions['extra-file']).toMatchObject({ path: 'extra-file.md' })
})

it('keeps only the new arrival when a closed Group survives in the remote tree', () => {
  const attempted = graph('original')
  const project = moveTabToNewGroup(attempted.layouts.project!, 'editor', 'left', 'left', 'right', 'fourth')
  const original = project.groups.find(group => group.id === 'fourth')!
  original.tabOrder = ['editor', 'other', 'side']
  original.recentTabIds = ['side', 'other']
  attempted.layouts.project = project
  const remote = structuredClone(attempted)
  remote.layouts.project = addTabOccurrence(remote.layouts.project!, 'fourth', 'anchor')!
  remote.layouts.project.activeGroupId = 'new'
  const { graph: saved } = reconcileSpatialGraphs(graph('closed'), graph('closed', true), remote, attempted)
  const surviving = saved.layouts.project!.groups.find(group => group.id === 'fourth')
  expect(surviving).toMatchObject({ tabOrder: ['anchor'], activeTabId: 'anchor' })
  expect(surviving?.recentTabIds.every(id => id === 'anchor')).toBe(true)
})
