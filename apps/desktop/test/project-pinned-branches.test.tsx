// @vitest-environment happy-dom
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { act, Profiler } from 'react'
import { expect, it, vi } from 'vitest'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { ProjectHomeSurface } from '../src/renderer/src/components/ProjectHomeSurface'
import { ProjectPinnedBranches } from '../src/renderer/src/components/ProjectPinnedBranches'
import { WindowSidebarLayoutContext } from '../src/renderer/src/components/TopRowChrome'
import { api } from '../src/renderer/src/lib/api'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { projectWorkspaces, workspaceProjectId } from '../src/renderer/src/lib/workspace-projects'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const scratch = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path: fixturePath('topics'), kind: 'folder' as const }
const repo = { id: 'repo', name: 'Product', hostId: 'local', path: fixturePath('work/product'), kind: 'folder' as const, branch: 'main' }
const project = { spaceId: workspaceProjectId(repo), title: repo.name, hostId: repo.hostId, directoryPath: repo.path }
const checkout = (id: string, branch: string) => ({
  id, name: id, branch, kind: 'worktree' as const, hostId: repo.hostId, repoPath: repo.path, path: fixturePath('work/' + id)
})
const unique = checkout('implementation', 'feature/landing')
const first = checkout('first', 'review')
const second = checkout('second', 'review')
const foreign = { ...repo, id: 'other', path: fixturePath('other/product'), branch: unique.branch }
const card = '[aria-label="Pinned branches"]'
const button = (branch: string) => `${card} button[aria-label="Open pinned branch · ${branch}"]`

async function mount(branches: string[]) {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.workspaces, 'listBranches').mockRejectedValue(new Error('Git observation unavailable'))
  const select = vi.spyOn(useAppStore.getState(), 'selectWorkspace')
  const revealTools = vi.fn()
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch, foreign, first, second, unique, repo] },
    activeWorkspaceId: scratch.id, mainSurface: 'workbench', localHome: fixturePath('work'), toolsOpen: false,
    sessions: [], recoveryCandidates: [], topicCategories: [], spaceZoneBindings: {},
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [], error: null, reading: false } },
    pinnedItems: { [workspaceProjectId(foreign)]: ['elsewhere'], [project.spaceId]: branches }
  })
  await dom.render(<WindowSidebarLayoutContext.Provider value={{ toolsOpen: false, revealTools }}>
    <ProjectHomeSurface category={project} scratchWorkspace={scratch} />
  </WindowSidebarLayoutContext.Provider>)
  return { select, revealTools }
}

it('keeps independent project actions available while Git is unknown and waits for a confirmed empty project', async () => {
  await mount([])
  const read = vi.mocked(api.workspaces.listBranches)
  expect(read).toHaveBeenCalled()
  expect(dom.container.textContent).not.toContain('Start your first Topic')
  expect(dom.container.textContent).toContain('New Topic')
  expect(dom.container.querySelector('[aria-label="Open project Knowledge"]')).not.toBeNull()
  const response = Promise.withResolvers<Awaited<ReturnType<typeof api.workspaces.listBranches>>>()
  read.mockReturnValueOnce(response.promise)
  await dom.click('[aria-label="Retry Git discovery"]')
  expect(dom.container.textContent).not.toContain('Start your first Topic')
  await act(async () => response.resolve({ kind: 'not-a-git-repository', hostId: repo.hostId, workspacePath: repo.path }))
  expect(dom.container.textContent).toContain('Start your first Topic')
  expect(dom.container.querySelector('[aria-label="Retry Git discovery"]')).toBeNull()
})

async function choices(branch: string, key: string) {
  const trigger = dom.container.querySelector<HTMLButtonElement>(button(branch))
  expect(trigger?.getAttribute('aria-haspopup')).toBe('menu')
  trigger!.focus()
  await dom.press(key, {}, trigger!)
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeTruthy())
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
}

it('shows only this project’s pins in saved order and opens its exact worktree despite unavailable Git observation', async () => {
  const { select, revealTools } = await mount([])
  expect(dom.container.querySelector(card)).toBeNull()
  const branches = ['review', unique.branch, 'missing', 'main']
  await act(async () => {
    for (const branch of branches) useAppStore.getState().togglePinnedItem(project.spaceId, branch)
  })
  const section = dom.container.querySelector(card)
  expect(section).not.toBeNull()
  expect(dom.container.querySelector('[aria-label="Create first Topic"]')).toBeNull()
  expect([...section!.querySelectorAll('button')].map(row => [
    row.querySelector('strong')?.textContent, row.querySelector('small')?.textContent
  ])).toEqual([['review', 'Choose…'], [unique.branch, '~/implementation'], ['missing', 'Find…'], ['main', '~/product']])
  expect(section!.querySelector('[data-space-nav], [data-space-parent], [data-space-pin-owner], [aria-label^="Unpin "]')).toBeNull()
  expect(select).not.toHaveBeenCalled()
  await dom.click(button(unique.branch))
  expect(select).toHaveBeenCalledExactlyOnceWith(unique.id)
  expect(useAppStore.getState().activeWorkspaceId).toBe(unique.id)
  expect(useAppStore.getState().pinnedItems[project.spaceId]).toEqual(branches)
  expect(revealTools).not.toHaveBeenCalled()
})

it('waits for an explicit worktree choice on a shared branch and honors the second selection', async () => {
  const { select, revealTools } = await mount(['review'])
  const menu = await choices('review', 'ArrowDown')
  expect(menu.map(item => item.textContent)).toEqual(['~/first', '~/second', 'Open Branches in Product'])
  expect(select).not.toHaveBeenCalled()
  await act(async () => menu[1]!.click())
  expect(select).toHaveBeenCalledExactlyOnceWith(second.id)
  expect(useAppStore.getState().activeWorkspaceId).toBe(second.id)
  expect(revealTools).not.toHaveBeenCalled()
})

it('keeps an unmatched branch pinned, opening the owning Git panel only on explicit request', async () => {
  const { select, revealTools } = await mount(['missing'])
  const menu = await choices('missing', 'Enter')
  expect(menu.map(item => item.textContent)).toEqual(['Open Branches in Product'])
  expect(select).not.toHaveBeenCalled()
  expect(useAppStore.getState().activeWorkspaceId).toBe(scratch.id)
  expect(revealTools).not.toHaveBeenCalled()
  await act(async () => menu[0]!.click())
  expect(select).toHaveBeenCalledExactlyOnceWith(repo.id)
  expect(useAppStore.getState()).toMatchObject({
    activeWorkspaceId: repo.id, workspaceGitView: 'branches', workspaceTool: 'git', toolsOpen: true
  })
  expect(useAppStore.getState().pinnedItems[project.spaceId]).toEqual(['missing'])
  expect(revealTools).toHaveBeenCalledTimes(1)
})

it('skips unrelated project pin changes and removes the card when its last branch is unpinned', async () => {
  const folder = projectWorkspaces([repo, unique])[0]!
  const commits = vi.fn()
  useAppStore.setState({ pinnedItems: { [folder.id]: [unique.branch] } })
  await dom.render(<Profiler id="pins" onRender={commits}><ProjectPinnedBranches project={folder} /></Profiler>)
  expect(dom.container.querySelector(button(unique.branch))).not.toBeNull()
  commits.mockClear()
  await act(async () => useAppStore.getState().togglePinnedItem(workspaceProjectId(foreign), unique.branch))
  expect(commits).not.toHaveBeenCalled()
  await act(async () => useAppStore.getState().togglePinnedItem(folder.id, unique.branch))
  expect(commits).toHaveBeenCalled()
  expect(dom.container.childElementCount).toBe(0)
})
