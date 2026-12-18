// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxSpatialStateStore } from '@agentmux/core'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { categoryResource, categorySpaceFact } from '@agentmux/host/topic-categories'
import { createWorkspaceLayout } from '@agentmux/layout'
import { WorkspaceTopicsPanel } from '../src/renderer/src/components/WorkspaceTopicsPanel'
import { desktopProjectCatalog } from '../src/renderer/src/lib/project-topic-navigation'
import { seedTopicNavigation, topicCategory, topicConfig, topicWorkspace } from './fixtures/topics-navigation-quality'
import { ProjectTopicLifecycleDialog } from '../src/renderer/src/components/ProjectTopicLifecycleDialog'
import { ProjectTopicLifecycleMenu } from '../src/renderer/src/components/ProjectTopicLifecycleMenu'
import { WorkspaceZonesPanel } from '../src/renderer/src/components/WorkspaceZonesPanel'
import { api } from '../src/renderer/src/lib/api'
import { desktopBindingsFromSpatial } from '../src/renderer/src/lib/desktop-spatial-state'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig } from './helpers/composer-dom-fixture'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let root: Root
let host: HTMLDivElement
let spatialStore: AgentMuxSpatialStateStore
let server: AgentMuxControlServer
let storageRoot: string
const initial = useAppStore.getState()
const workspace = { id: 'project-topic-lifecycle', hostId: 'local', path: fixturePath('topic/lifecycle'), name: 'Lifecycle', kind: 'folder' as const }
const spaceId = directoryIdentity(workspace.hostId, workspace.path)
const sourceZoneId = workspaceZoneId(spaceId, workspace.id)
const topicId = '23456789ABCF'
const zoneId = projectTopicZoneId(topicId)
const otherSpace = { spaceId: 'other-project-space', kind: 'folder' as const, name: 'Other project', hostId: 'local', directoryPath: fixturePath('topic/other'), projectId: 'other-project' }

function graph() {
  const state = { ...useAppStore.getState(), config: { ...composerConfig, workspaces: [workspace] },
    spaceZoneBindings: {}, workbenchSpaceSelection: null, tabs: {}, layouts: {} }
  const created = addProjectTopic(desktopSpatialGraph(state, []), {
    spaceId, sourceZoneId, title: 'Research', topicId, expectedRevision: 1
  })
  return { ...created, spaces: [...created.spaces, otherSpace] }
}

function spatial() {
  return { schemaVersion: 1 as const, revision: 7, graph: graph() }
}

async function settle() { await vi.waitFor(async () => { await act(async () => {}); }) }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace] }, workbenchSpaceSelection: null })
  return (async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'agentmux-project-topic-lifecycle-'))
    spatialStore = new AgentMuxSpatialStateStore(join(storageRoot, 'spatial.json'))
    server = new AgentMuxControlServer({ spatialState: spatialStore, coreClients: () => [] })
    let saved = await spatialStore.commit({ expectedRevision: 0, graph: graph() })
    while (saved.revision < 7) saved = await spatialStore.commit({ expectedRevision: saved.revision, graph: saved.graph })
    api.spatial.read = () => spatialStore.read()
    api.spatial.commit = input => spatialStore.commit(input)
    api.topics.call = ((...args: Parameters<typeof api.topics.call>) => server.callRpc(...args, {
      transport: 'unix',
      principal: { kind: 'user', id: 'local-user:test' }
    })) as typeof api.topics.call
    useAppStore.setState({
      refreshSpatialState: async () => {
        const current = await spatialStore.read()
        if (current) useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(current.graph, useAppStore.getState().config!) })
      }
    })
  })()
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  useAppStore.setState(initial, true)
  await server.stop()
  await rm(storageRoot, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('exposes the independent Project Topic lifecycle menu without using Mote actions', async () => {
  const action = vi.fn()
  await act(async () => root.render(<ProjectTopicLifecycleMenu title="Research" onAction={action} />))
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Actions for project Topic Research"]')!
  await act(async () => trigger.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull())
  const labels = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(item => item.textContent)
  expect(labels).toEqual(['Rename project Topic…', 'Archive project Topic', 'Transfer project Topic…', 'Delete project Topic…'])
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Archive project Topic')!.click())
  expect(action).toHaveBeenCalledWith('archive')
})

it('requires explicit confirmation and sends the observed spatial revision for archive', async () => {
  const close = vi.fn()
  await act(async () => root.render(<ProjectTopicLifecycleDialog target={{ spaceId, zoneId, topicId, title: 'Research' }} action="archive" onClose={close} />))
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-confirm-label="Archive Topic"]')?.disabled).toBe(false))
  await act(async () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Archive Topic"]')!.click())
  await vi.waitFor(async () => expect((await spatialStore.read())?.graph.zones.find(zone => zone.zoneId === zoneId)?.projectTopic?.archived).toBe(true))
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
})

it('disables rename after a lifecycle error instead of presenting a no-op retry', async () => {
  const close = vi.fn()
  await act(async () => root.render(<ProjectTopicLifecycleDialog target={{ spaceId, zoneId, topicId, title: 'Research' }} action="rename" onClose={close} />))
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  const submit = document.querySelector<HTMLButtonElement>('[type="submit"]')!
  await vi.waitFor(() => expect(submit.disabled).toBe(false))
  const current = (await spatialStore.read())!
  await spatialStore.commit({ expectedRevision: current.revision, graph: current.graph })
  await act(async () => submit.click())
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull())
  expect(document.querySelector('[role="alert"]')!.textContent).toContain('original project changed')
  expect(submit.disabled).toBe(true)
  expect(close).not.toHaveBeenCalled()
})

it('re-reads a changed lifecycle target before enabling its action', async () => {
  let release!: (value: Awaited<ReturnType<typeof spatial>>) => void
  const changed = spatial()
  changed.graph = {
    ...changed.graph,
    zones: changed.graph.zones.map(zone => zone.zoneId === zoneId
      ? { ...zone, projectTopic: { ...zone.projectTopic!, title: 'Research changed' } }
      : zone)
  }
  vi.spyOn(api.spatial, 'read')
    .mockResolvedValueOnce(spatial())
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  const close = vi.fn()
  await act(async () => root.render(<ProjectTopicLifecycleDialog target={{ spaceId, zoneId, topicId, title: 'Research' }} action="archive" onClose={close} />))
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-confirm-label="Archive Topic"]')?.disabled).toBe(false))

  await act(async () => root.render(<ProjectTopicLifecycleDialog target={{ spaceId, zoneId, topicId, title: 'Research changed' }} action="archive" onClose={close} />))
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-confirm-label="Archive Topic"]')?.disabled).toBe(true))
  release(changed)
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-confirm-label="Archive Topic"]')?.disabled).toBe(false))
})

it.each([false, true])('transfers on the same Host without undoing a selection change (%s)', async changed => {
  const close = vi.fn()
  useAppStore.setState({ workbenchSpaceSelection: { spaceId, zoneId, workspaceId: workspace.id, topicId: null, groupId: 'group', tabId: null, regionId: null } })
  if (changed) {
    const refresh = useAppStore.getState().refreshSpatialState
    useAppStore.setState({ refreshSpatialState: async () => {
      await refresh()
      useAppStore.setState({ workbenchSpaceSelection: null })
    } })
  }
  await act(async () => root.render(<ProjectTopicLifecycleDialog target={{ spaceId, zoneId, topicId, title: 'Research' }} action="transfer" onClose={close} />))
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  await vi.waitFor(() => expect(document.querySelector<HTMLSelectElement>('[aria-label="Destination Project"]')?.options.length).toBeGreaterThan(1))
  await act(async () => {
    const select = document.querySelector<HTMLSelectElement>('[aria-label="Destination Project"]')!
    select.value = otherSpace.spaceId
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Transfer Topic"]')!.click())
  await vi.waitFor(async () => expect((await spatialStore.read())?.graph.bindings).toContainEqual({ spaceId: otherSpace.spaceId, zoneId }))
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
  const selection = useAppStore.getState().workbenchSpaceSelection
  if (changed) expect(selection).toBeNull()
  else expect(selection).toMatchObject({ spaceId: otherSpace.spaceId, zoneId })
})

it('transfers to a category Project and reopens the same directory from its Topic row', async () => {
  const close = vi.fn()
  const current = (await spatialStore.read())!
  const { graph } = current
  const remote = { ...topicCategory, categoryId: 'remote', spaceId: 'remote', hostId: 'remote' }
  for (const category of [topicCategory, remote]) {
    graph.spaces.push(categorySpaceFact(category))
    graph.resources['space:' + category.spaceId] = categoryResource(category)
  }
  graph.bindings.push({ spaceId: otherSpace.spaceId, zoneId })
  graph.bindings.push({ spaceId: topicCategory.spaceId, zoneId })
  await spatialStore.commit({ expectedRevision: current.revision, graph })
  seedTopicNavigation()
  const config = { ...topicConfig, workspaces: [topicWorkspace, workspace] }
  useAppStore.setState({ config, activeWorkspaceId: workspace.id, spaceZoneBindings: desktopBindingsFromSpatial(graph, config),
    layouts: { ...useAppStore.getState().layouts, [workspace.id]: createWorkspaceLayout('group') },
    workbenchSpaceSelection: { spaceId, zoneId, workspaceId: workspace.id, groupId: 'group', tabId: null, regionId: null, topicId: null } })
  await act(async () => root.render(<ProjectTopicLifecycleDialog target={{ spaceId, zoneId, topicId, title: 'Research' }} action="transfer" onClose={close} />))
  const destination = () => document.querySelector<HTMLSelectElement>('[aria-label="Destination Project"]')!
  await vi.waitFor(() => expect(Array.from(destination().options, option => option.value)).toEqual(['', otherSpace.spaceId, topicCategory.spaceId]))
  await act(async () => {
    destination().value = topicCategory.spaceId
    destination().dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Transfer Topic"]')!.click())
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: topicCategory.spaceId, zoneId })
  expect(desktopProjectCatalog(useAppStore.getState()).byZone.get(zoneId)).toMatchObject({
    ownerSpaceId: topicCategory.spaceId, workspaceId: workspace.id, topicId, directoryPath: workspace.path
  })
  expect((await spatialStore.read())?.graph.bindings).toContainEqual({ spaceId: otherSpace.spaceId, zoneId })
  useAppStore.setState({ workbenchSpaceSelection: null })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([])
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  await act(async () => root.render(<WorkspaceTopicsPanel workspace={topicWorkspace} onRevealDirectory={vi.fn()} categorySpaceId={topicCategory.spaceId} />))
  await act(async () => host.querySelector<HTMLButtonElement>('.workspace-topic-entry[data-zone-id]')!.click())
  await vi.waitFor(() => expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({
    spaceId: topicCategory.spaceId, zoneId, workspaceId: workspace.id
  }))
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Actions for project Topic Research"]')!
  await act(async () => trigger.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull())
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(item => item.textContent === 'Archive project Topic')!.click())
  const archive = () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Archive Topic"]')!
  await vi.waitFor(() => expect(archive().disabled).toBe(false))
  await act(async () => archive().click())
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
  expect((await spatialStore.read())?.graph.zones.find(zone => zone.zoneId === zoneId)?.projectTopic?.archived).toBe(true)
})

it('does not grant management to a Project that only displays the Topic', async () => {
  const current = (await spatialStore.read())!
  current.graph.bindings.push({ spaceId: otherSpace.spaceId, zoneId })
  await spatialStore.commit({ expectedRevision: current.revision, graph: current.graph })
  await act(async () => root.render(<ProjectTopicLifecycleDialog target={{ spaceId: otherSpace.spaceId, zoneId, topicId, title: 'Research' }} action="archive" onClose={vi.fn()} />))
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('owner is unavailable'))
  expect(document.querySelector<HTMLButtonElement>('[data-confirm-label="Archive Topic"]')!.disabled).toBe(true)
})

it('keeps the original selection when a dangerous lifecycle mutation fails', async () => {
  const selection = { spaceId, zoneId, workspaceId: workspace.id, topicId: null, groupId: 'group', tabId: null, regionId: null }
  useAppStore.setState({ workbenchSpaceSelection: selection })
  await act(async () => root.render(<ProjectTopicLifecycleDialog target={{ spaceId, zoneId, topicId, title: 'Research' }} action="delete" onClose={vi.fn()} />))
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-confirm-label="Delete Topic"]')?.disabled).toBe(false))
  const current = (await spatialStore.read())!
  const changed = {
    ...current.graph,
    zones: current.graph.zones.map(zone => zone.zoneId === zoneId
      ? { ...zone, projectTopic: { ...zone.projectTopic!, title: 'Research changed' } }
      : zone)
  }
  await spatialStore.commit({ expectedRevision: current.revision, graph: changed })
  await act(async () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Delete Topic"]')!.click())
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull())
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selection)
  expect((await spatialStore.read())?.graph.zones.find(zone => zone.zoneId === zoneId)?.projectTopic?.title).toBe('Research changed')
})

it('opens the lifecycle Dialog from a real WorkspaceZonesPanel Topic row', async () => {
  vi.spyOn(api.git, 'worktrees').mockResolvedValue({
    kind: 'ready', hostId: workspace.hostId, workspacePath: workspace.path, repoPath: workspace.path, checkedAt: 1,
    warnings: [], directories: [{ path: workspace.path, kind: 'directory', canonicalPath: workspace.path }],
    worktrees: [{ path: workspace.path, branch: 'main', kind: 'main', detached: false, aliases: [] }]
  })
  const current = (await spatialStore.read())!
  useAppStore.setState({
    spaceZoneBindings: desktopBindingsFromSpatial(current.graph, useAppStore.getState().config!),
    workbenchSpaceSelection: { spaceId, zoneId, workspaceId: workspace.id, topicId: null, groupId: 'group', tabId: null, regionId: null }
  })
  await act(async () => root.render(<WorkspaceZonesPanel workspace={workspace} onManageWorktrees={vi.fn()} />))
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Actions for project Topic Research"]')
  expect(trigger).not.toBeNull()
  await act(async () => trigger!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull())
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(item => item.textContent === 'Archive project Topic')!.click())
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-confirm-label="Archive Topic"]')?.disabled).toBe(false))
  await act(async () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Archive Topic"]')!.click())
  await vi.waitFor(async () => expect((await spatialStore.read())?.graph.zones.find(zone => zone.zoneId === zoneId)?.projectTopic?.archived).toBe(true))
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
  expect(host.textContent).toContain('Archived Topic')
})
