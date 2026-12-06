// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxSpatialStateStore } from '@agentmux/core'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { ProjectTopicLifecycleDialog } from '../src/renderer/src/components/ProjectTopicLifecycleDialog'
import { ProjectTopicLifecycleMenu } from '../src/renderer/src/components/ProjectTopicLifecycleMenu'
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
  const state = { ...useAppStore.getState(), config: { ...composerConfig, workspaces: [workspace] } }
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
    api.topics.call = ((method, params) => server.callRpc(method, params, {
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
  expect(close).toHaveBeenCalledOnce()
})

it('transfers to a confirmed same-host Project Space and preserves the selected Topic', async () => {
  const close = vi.fn()
  useAppStore.setState({ workbenchSpaceSelection: { spaceId, zoneId, workspaceId: workspace.id, displayWorkspaceId: workspace.id, groupId: 'group', tabId: '', regionId: '' } })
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
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: otherSpace.spaceId, zoneId })
  expect(close).toHaveBeenCalledOnce()
})

it('keeps the original selection when a dangerous lifecycle mutation fails', async () => {
  const selection = { spaceId, zoneId, workspaceId: workspace.id, displayWorkspaceId: workspace.id, groupId: 'group', tabId: '', regionId: '' }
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
