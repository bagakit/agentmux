// @vitest-environment happy-dom
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { WorkspaceZonesPanel } from '../src/renderer/src/components/WorkspaceZonesPanel'
import { desktopBindingsFromSpatial, desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

const dom = composerDOM()
const repo = { id: 'repo', name: 'Search', hostId: 'local', path: fixturePath('views/search'), kind: 'folder' as const }
const tree = { ...repo, id: 'tree', name: 'Trial', path: fixturePath('views/trial'), kind: 'worktree' as const, repoPath: repo.path }
const other = { ...repo, id: 'other', name: 'Elsewhere', path: fixturePath('views/elsewhere') }
const spaceId = directoryIdentity(repo.hostId, repo.path)
const topicId = '23456789ABCD', topicZoneId = projectTopicZoneId(topicId)
const scope = { spaceId, topicZoneId }
const target = { hostId: tree.hostId, zoneId: workspaceZoneId(spaceId, tree.id), workspaceId: tree.id, workspacePath: tree.path, zonePath: tree.path }
const link = { kind: 'workface' as const, target }
const original = { ...scope, revision: 1, links: [] }
const added = { ...scope, revision: 2, links: [link], diskDurability: 'confirmed' as const }
const show = '[aria-label="Linked views"]'
const open = 'button.project-link-target'
const add = '.project-linked-view:last-child > button:last-child'
const state = useAppStore.getState
const panel = <WorkspaceZonesPanel workspace={repo} onManageWorktrees={vi.fn()}/>

async function mount() {
  vi.spyOn(api.git, 'worktrees').mockRejectedValue(new Error('Git observation unavailable'))
  const config = { ...composerConfig, workspaces: [repo, tree, other] }
  useAppStore.setState({ config, activeWorkspaceId: repo.id, layouts: { repo: createWorkspaceLayout('root'), tree: createWorkspaceLayout('trial') },
    tabs: {}, spaceZoneBindings: {}, workbenchSpaceSelection: null, scratchTopicSnapshots: {}, topicCategories: [], projectGroups: [] })
  const graph = addProjectTopic(desktopSpatialGraph(state(), []), {
    spaceId, sourceZoneId: workspaceZoneId(spaceId, repo.id), title: 'Ranking', topicId, expectedRevision: 1 })
  useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(graph, config) })
  state().openLauncher({ workspaceId: repo.id, zoneId: topicZoneId, tabGroupId: 'root', reveal: true })
  const choice = state().workbenchSpaceSelection!
  expect(choice).toMatchObject({ spaceId, zoneId: topicZoneId, regionId: expect.any(String) })
  useAppStore.setState({ agentComposerDrafts: { [choice.regionId!]: 'Original unsent input' } })
  const call = vi.spyOn(api.topics, 'call')
  await dom.render(panel)
  return { choice, call }
}

describe('Project continuity', () => {
  it('remembers only the explicit project view, without navigating or reading links on the cold path', async () => {
    const { choice, call } = await mount()
    expect(state().projectTopicViews).toEqual({})
    await dom.click('.project-zone-views button:first-child')
    expect(state().projectTopicViews).toEqual({ [spaceId]: false })
    await dom.render(null)
    await dom.render(panel)
    expect(dom.container.querySelector('.project-zone-views button:first-child')?.getAttribute('aria-pressed')).toBe('true')
    expect(state().workbenchSpaceSelection).toEqual(choice)
    expect(call).not.toHaveBeenCalled()
  })

  it('links and revisits another saved worktree then returns to the exact draft without duplicating a tab or changing members', async () => {
    const { choice, call } = await mount()
    const before = state()
    const start = vi.spyOn(api.sessions, 'launchAgent')
    const focus = vi.spyOn(state(), 'executeControl')
    call.mockResolvedValueOnce(original).mockResolvedValueOnce(added).mockResolvedValueOnce(added)
      .mockResolvedValueOnce({ ...original, revision: 3, diskDurability: 'confirmed' })
    await dom.click(show)
    expect(call).toHaveBeenCalledWith('topic.project.links', scope)
    expect(dom.container.querySelector('.project-link-list')!.textContent).not.toContain('Elsewhere')
    await dom.click(add)
    expect(call).toHaveBeenCalledWith('topic.project.link', { ...scope, action: 'add', expectedRevision: 1, link })
    expect(focus).not.toHaveBeenCalled()
    await dom.click(open)
    expect(state().workbenchSpaceSelection).toMatchObject({ spaceId, zoneId: target.zoneId })
    await act(async () => { await focus.mock.results[0]!.value })
    expect(state().projectViewTrail).toHaveLength(1)
    await dom.click('.project-view-back')
    await act(async () => { await focus.mock.results[1]!.value })
    expect(state().workbenchSpaceSelection).toEqual(choice)
    expect(focus.mock.calls[1]![0]).toMatchObject({ inputPolicy: 'preserve', target: {
      spaceId, zoneId: topicZoneId, tabId: choice.tabId, regionId: choice.regionId, groupId: choice.groupId } })
    await dom.click(show)
    await dom.click('.project-linked-view > button:last-child')
    expect(call).toHaveBeenCalledWith('topic.project.link', { ...scope, action: 'remove', expectedRevision: 2, link })
    expect(dom.container.querySelector(open)).toBeNull()
    expect(state().agentComposerDrafts).toEqual(before.agentComposerDrafts)
    expect(Object.keys(state().tabs)).toEqual(Object.keys(before.tabs))
    expect(state().sessions).toEqual(before.sessions)
    expect(start).not.toHaveBeenCalled()
    await dom.click('.project-zone-views button:first-child')
    const row = [...dom.container.querySelectorAll<HTMLButtonElement>('[data-zone-id]')].find(entry => entry.dataset.zoneId === target.zoneId)!
    await act(async () => row.click())
    expect(state().workbenchSpaceSelection?.zoneId).toBe(target.zoneId)
  })

  it('retains the original target when confirmation is lost, refreshes without replay and refuses a remapped directory', async () => {
    const { choice, call } = await mount()
    call.mockResolvedValueOnce(original).mockRejectedValueOnce(new Error('Confirmation unavailable')).mockResolvedValueOnce(added)
    const focus = vi.spyOn(state(), 'executeControl')
    await dom.click(show)
    await dom.click(add)
    expect(dom.container.textContent).toContain(tree.path)
    expect(dom.container.textContent).toContain('Confirmation unavailable')
    await dom.click(add)
    expect(call).toHaveBeenCalledTimes(2)
    await dom.click('[aria-label="Refresh links"]')
    expect(call).toHaveBeenLastCalledWith('topic.project.links', scope)
    await act(async () => useAppStore.setState({ config: { ...composerConfig, workspaces: [repo, { ...tree, path: other.path }] } }))
    expect(dom.container.querySelector<HTMLButtonElement>(open)?.disabled).toBe(true)
    await dom.click(open)
    expect(state().workbenchSpaceSelection).toEqual(choice)
    expect(focus).not.toHaveBeenCalled()
  })
})
