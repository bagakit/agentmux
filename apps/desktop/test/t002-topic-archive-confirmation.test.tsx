// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { AppConfig, ScratchTopicSnapshot, WorkspaceRecord } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import { useAppStore } from '../src/renderer/src/store'
import { topicSpaceIconTarget } from '../src/renderer/src/lib/space-object-appearance'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const workspace: WorkspaceRecord = { id: SCRATCH_WORKSPACE_ID, hostId: 'local', name: 'Topics', path: fixturePath('private/topics'), kind: 'folder' }
const topic: ScratchTopicSnapshot = {
  id: 'view:archive-confirmation',
  title: 'Archive confirmation',
  summary: 'Keep the original workface',
  directoryPath: 'topic--launcher--archive-confirmation',
  topicPath: 'topic--launcher--archive-confirmation/topic.md',
  identityDirectoryPath: fixturePath('private/topics/topic--launcher--archive-confirmation'),
  physicalDirectoryPath: fixturePath('private/topics/topic--launcher--archive-confirmation'),
  collaborators: [],
  soul: { path: 'topic--launcher--archive-confirmation/SOUL.md', content: 'Identity', version: '1' },
  moteArchive: { state: 'active', version: 'archive-1' }
}
const config: AppConfig = {
  version: 9,
  hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
  executors: {},
  workspaces: [workspace],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
}
const selection = {
  spaceId: 'local:private-topics',
  zoneId: 'topic-zone',
  workspaceId: workspace.id,
  topicId: topic.id,
  tabId: 'topic-tab',
  groupId: 'topic-group',
  regionId: 'topic-region'
}
let catalog: ScratchTopicSnapshot[]

beforeEach(() => {
  catalog = [structuredClone(topic)]
  useAppStore.setState({
    config,
    loading: false,
    activeWorkspaceId: workspace.id,
    mainSurface: 'workbench',
    sessions: [],
    tabs: {},
    layouts: {},
    topicCategories: [],
    spaceZoneBindings: {},
    workbenchSpaceSelection: selection,
    scratchTopicSnapshots: {
      [workspace.id]: { scope: scratchTopicsScope(workspace), revision: 0, topics: catalog, error: null, reading: false }
    }
  })
  vi.spyOn(api.scratch, 'listTopics').mockImplementation(async () => structuredClone(catalog))
  vi.spyOn(api.scratch, 'setMoteArchived').mockImplementation(async (workspaceId, topicId, archived, objectKey, expectedVersion) => {
    expect(workspaceId).toBe(workspace.id)
    const current = catalog.find(item => item.id === topicId)
    expect(current?.moteArchive?.version).toBe(expectedVersion)
    expect(topicSpaceIconTarget(workspace, current!)?.key).toBe(objectKey)
    const moteArchive = { state: archived ? 'archived' as const : 'active' as const, version: `archive-${archived ? '2' : '3'}` }
    catalog = catalog.map(item => item.id === topicId ? { ...item, moteArchive } : item)
    return moteArchive
  })
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function mount() {
  await dom.render(<WorkspaceSidebar />)
}

async function openMenu() {
  const more = dom.container.querySelector<HTMLButtonElement>('[data-space-nav="topic:view:archive-confirmation"]')?.parentElement?.querySelector<HTMLButtonElement>('.mote-directory-more')!
  expect(more).not.toBeNull()
  await act(async () => more.click())
  await act(async () => new Promise(resolve => setTimeout(resolve, 0)))
}

function menuItem(label: string): HTMLElement {
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent?.trim() === label)
  expect(item, label).toBeDefined()
  return item!
}

it('requires confirmation before archive and preserves the original Mote identity when cancelled', async () => {
  await mount()
  await openMenu()
  expect(menuItem('Archive Mote')).toBeTruthy()
  await act(async () => menuItem('Archive Mote').click())
  expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('Archive confirmation')
  expect(api.scratch.setMoteArchived).not.toHaveBeenCalled()
  await act(async () => document.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')?.click())
  expect(document.querySelector('.confirmation-dialog')).toBeNull()
  expect(api.scratch.setMoteArchived).not.toHaveBeenCalled()
  expect(useAppStore.getState().scratchTopicSnapshots[workspace.id]?.topics?.[0]).toMatchObject({
    id: topic.id,
    physicalDirectoryPath: topic.physicalDirectoryPath,
    moteArchive: topic.moteArchive
  })
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selection)
})

it('confirms archive through the existing Store owner without changing Topic identity', async () => {
  await mount()
  await openMenu()
  await act(async () => menuItem('Archive Mote').click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Archive Mote"]')?.click())
  await vi.waitFor(() => expect(useAppStore.getState().scratchTopicSnapshots[workspace.id]?.topics?.[0]?.moteArchive?.state).toBe('archived'))
  expect(api.scratch.setMoteArchived).toHaveBeenCalledWith(
    workspace.id,
    topic.id,
    true,
    topicSpaceIconTarget(workspace, topic)!.key,
    topic.moteArchive!.version
  )
  expect(useAppStore.getState().scratchTopicSnapshots[workspace.id]?.topics?.[0]?.id).toBe(topic.id)
  expect(useAppStore.getState().scratchTopicSnapshots[workspace.id]?.topics?.[0]?.physicalDirectoryPath).toBe(topic.physicalDirectoryPath)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selection)
})

it('keeps the confirmed Topic and workface after the real archive write fails', async () => {
  vi.mocked(api.scratch.setMoteArchived).mockRejectedValueOnce(new Error('Filesystem write unavailable'))
  await mount()
  await openMenu()
  await act(async () => menuItem('Archive Mote').click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Archive Mote"]')?.click())
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toContain('Filesystem write unavailable'))
  expect(api.scratch.setMoteArchived).toHaveBeenCalledOnce()
  expect(useAppStore.getState().scratchTopicSnapshots[workspace.id]?.topics?.[0]?.moteArchive?.state).toBe('active')
  expect(useAppStore.getState().scratchTopicSnapshots[workspace.id]?.topics?.[0]?.id).toBe(topic.id)
  expect(useAppStore.getState().scratchTopicSnapshots[workspace.id]?.topics?.[0]?.physicalDirectoryPath).toBe(topic.physicalDirectoryPath)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selection)
})
