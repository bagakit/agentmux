// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { createWorkspaceLayout } from '@agentmux/layout'
import { useAppStore } from '../src/renderer/src/store'
import { SurfaceToolDock } from '../src/renderer/src/components/SurfaceToolDock'
import { WorkspaceZonesPanel } from '../src/renderer/src/components/WorkspaceZonesPanel'
import { api } from '../src/renderer/src/lib/api'
import { desktopBindingsFromSpatial, desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

const dom = composerDOM()
const workspace = { id: 'repo', hostId: 'local', path: fixturePath('topic/repo'), name: 'Search', kind: 'folder' as const }
const spaceId = directoryIdentity(workspace.hostId, workspace.path), sourceZoneId = workspaceZoneId(spaceId, workspace.id)
const title = 'Ranking'
const ids = ['23456789ABCD', '23456789ABCE'] as const
it.each([true, false])('projects two same-directory Topics without merging their selections (Git %s)', async git => {
  vi.spyOn(api.git, 'worktrees').mockResolvedValue({ kind: git ? 'ready' : 'not-a-git-repository',
    hostId: workspace.hostId, workspacePath: workspace.path, repoPath: workspace.path, checkedAt: 1,
    warnings: [], directories: [{ path: workspace.path, kind: 'directory', canonicalPath: workspace.path }],
    worktrees: [{ path: workspace.path, branch: 'main', kind: 'main', detached: false, aliases: [] }] })
  const config = { ...composerConfig, workspaces: [workspace] }
  useAppStore.setState({ config, activeWorkspaceId: workspace.id, layouts: { repo: createWorkspaceLayout('initial') },
    tabs: {}, spaceZoneBindings: {}, workbenchSpaceSelection: null, scratchTopicSnapshots: {}, topicCategories: [], projectGroups: [] })
  let graph = desktopSpatialGraph(useAppStore.getState(), [])
  for (const topicId of ids) graph = addProjectTopic(graph, { spaceId, sourceZoneId, title, topicId, expectedRevision: 1 })
  useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(graph, config) })
  const execute = vi.spyOn(useAppStore.getState(), 'executeControl')
  const start = vi.spyOn(api.sessions, 'launchAgent')
  await dom.render(<WorkspaceZonesPanel workspace={workspace} onManageWorktrees={vi.fn()} />)
  const topics = '.project-zone-views button:nth-child(2)'
  await vi.waitFor(() => expect(dom.container.querySelector(topics)?.getAttribute('aria-pressed')).toBe(String(!git)))
  await dom.click(topics)
  expect(execute).not.toHaveBeenCalled()
  const rows = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('[data-zone-id]'))
  expect(rows.map(row => row.dataset.zoneId)).toEqual(ids.map(projectTopicZoneId))
  expect(rows.map(row => row.querySelector('.workspace-zone-entry__name')?.textContent)).toEqual([title, title])
  for (const [index, row] of rows.entries()) {
    await act(async () => row.click())
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ zoneId: projectTopicZoneId(ids[index]!), topicId: null, spaceId })
  }
  await dom.click('.project-zone-views button:first-child')
  expect(execute).toHaveBeenCalledTimes(2)
  expect(dom.container.querySelector('.selector-list__header strong')?.textContent).toBe('Saved views')
  const view = dom.container.querySelector('[aria-pressed="true"][data-zone-id]')!
  expect(view.querySelector('.workspace-zone-entry__kind')?.textContent).toBe('Topic')
  expect(view.querySelector('.workspace-zone-entry__path')?.textContent).toBe(workspace.name)
  expect(dom.container.querySelector('[aria-pressed="true"][data-zone-id]')?.getAttribute('data-zone-id')).toBe(projectTopicZoneId(ids[1]))
  const after = desktopSpatialGraph(useAppStore.getState(), [])
  expect(after.zones.map(zone => zone.projectTopic?.topicId)).toEqual([undefined, ...ids])
  expect(rows[1]!.textContent).toContain('(2)')
  await act(async () => useAppStore.setState({ workspaceTool: 'agents', projectRailOpen: true }))
  await dom.render(<SurfaceToolDock workspace={workspace} />)
  await dom.click('[aria-label="New Agent"]')
  expect(Object.values(useAppStore.getState().tabs).map(tab => tab.space))
    .toEqual([{ spaceId, zoneId: projectTopicZoneId(ids[1]) }])
  expect(start).not.toHaveBeenCalled()
})

it('refuses to create a nested Project Topic from an existing Topic Zone', async () => {
  vi.spyOn(api.git, 'worktrees').mockResolvedValue({
    kind: 'ready', hostId: workspace.hostId, workspacePath: workspace.path, repoPath: workspace.path, checkedAt: 1,
    warnings: [], directories: [{ path: workspace.path, kind: 'directory', canonicalPath: workspace.path }],
    worktrees: [{ path: workspace.path, branch: 'main', kind: 'main', detached: false, aliases: [] }]
  })
  const config = { ...composerConfig, workspaces: [workspace] }
  useAppStore.setState({ config, activeWorkspaceId: workspace.id, layouts: { repo: createWorkspaceLayout('initial') },
    tabs: {}, spaceZoneBindings: {}, workbenchSpaceSelection: {
      spaceId, zoneId: projectTopicZoneId(ids[0]), workspaceId: workspace.id,
      displayWorkspaceId: workspace.id, groupId: 'initial', tabId: null, regionId: null, topicId: ids[0]
    }, scratchTopicSnapshots: {}, topicCategories: [], projectGroups: [] })
  const graph = addProjectTopic(desktopSpatialGraph(useAppStore.getState(), []), {
    spaceId, sourceZoneId, title, topicId: ids[0], expectedRevision: 1
  })
  useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(graph, config) })
  const create = vi.spyOn(useAppStore.getState(), 'createProjectTopic')
  const report = vi.spyOn(useAppStore.getState(), 'reportError')
  await dom.render(<WorkspaceZonesPanel workspace={workspace} onManageWorktrees={vi.fn()} />)
  await dom.click('[aria-label="New project Topic"]')
  expect(create).not.toHaveBeenCalled()
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: 'Select a saved project directory to start a Topic. Your current work is kept.' }))
})

it('freezes unconfirmed intent and does not steal focus after a late save', async () => {
  vi.spyOn(api.git, 'worktrees').mockRejectedValue(new Error('Git unavailable'))
  const config = { ...composerConfig, workspaces: [workspace] }
  useAppStore.setState({ config, activeWorkspaceId: workspace.id, layouts: { repo: createWorkspaceLayout('group') },
    tabs: {}, spaceZoneBindings: {}, workbenchSpaceSelection: null, scratchTopicSnapshots: {}, topicCategories: [], projectGroups: [] })
  const create = vi.spyOn(useAppStore.getState(), 'createProjectTopic').mockRejectedValue(new Error('Save unconfirmed'))
  const report = vi.spyOn(useAppStore.getState(), 'reportError').mockImplementation(() => {})
  await dom.render(<WorkspaceZonesPanel workspace={workspace} onManageWorktrees={vi.fn()} />)
  expect(dom.container.querySelector('[aria-label="New project Topic"]')?.getAttribute('aria-description')).toContain('Shares files and edits')
  await dom.click('[aria-label="New project Topic"]')
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Topic title"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, title)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await dom.click('.project-topic-create button[type="submit"]')
  expect(create).toHaveBeenCalledWith(spaceId, expect.objectContaining({ zoneId: sourceZoneId, directoryPath: workspace.path }), title, expect.any(String))
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: 'Save unconfirmed' }))
  expect(input.value).toBe(title)
  expect(dom.container.textContent).toContain(create.mock.calls[0]![3])
  const form = dom.container.querySelector('form')!
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
  expect(create).toHaveBeenCalledOnce()
  const navigate = vi.spyOn(useAppStore.getState(), 'executeControl')
  let finish!: (value: string) => void
  create.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await dom.click('[aria-label="New project Topic"]')
  await dom.click('.project-topic-create button[type="submit"]')
  expect(create.mock.calls[1]![3]).not.toBe(create.mock.calls[0]![3])
  await dom.click('.project-zone-views button:first-child')
  await act(async () => finish(projectTopicZoneId(create.mock.calls[1]![3])))
  expect(navigate).not.toHaveBeenCalled()
  expect(dom.container.querySelector('.project-zone-views button:first-child')?.getAttribute('aria-pressed')).toBe('true')
})
