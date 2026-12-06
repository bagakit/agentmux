// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import type { GitWorktreesResult } from '@agentmux/git/types'
import { createWorkspaceLayout } from '@agentmux/layout'
import { WorkspaceZonesPanel } from '../src/renderer/src/components/WorkspaceZonesPanel'
import { api } from '../src/renderer/src/lib/api'
import { defaultProjectNavigationView, projectNavigationLabel, projectNavigationView } from '../src/renderer/src/lib/project-navigation'
import { desktopBindingsFromSpatial, desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { useAppStore } from '../src/renderer/src/store'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

const dom = composerDOM()
const workspace = { id: 'navigation-repo', name: 'Navigation', hostId: 'local', path: fixturePath('navigation/repo'), kind: 'folder' as const }
const spaceId = directoryIdentity(workspace.hostId, workspace.path)
const topicId = '23456789ABCD'
const topicZoneId = projectTopicZoneId(topicId)

const readyGit = {
  kind: 'ready',
  hostId: workspace.hostId,
  workspacePath: workspace.path,
  repoPath: workspace.path,
  checkedAt: 1,
  warnings: [],
  directories: [{ path: workspace.path, kind: 'directory', canonicalPath: workspace.path }],
  worktrees: [{ path: workspace.path, branch: 'main', kind: 'main', detached: false, aliases: [] }]
} satisfies GitWorktreesResult

const nonGit = {
  kind: 'not-a-git-repository',
  hostId: workspace.hostId,
  workspacePath: workspace.path
} satisfies GitWorktreesResult

function seed(snapshot: GitWorktreesResult, preference?: boolean) {
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [workspace] },
    activeWorkspaceId: workspace.id,
    layouts: { [workspace.id]: createWorkspaceLayout('navigation-group') },
    tabs: {},
    workbenchSpaceSelection: {
      spaceId,
      zoneId: topicZoneId,
      workspaceId: workspace.id,
      topicId,
      tabId: null,
      groupId: null,
      regionId: null
    },
    spaceZoneBindings: {},
    topicCategories: [],
    projectGroups: [],
    projectTopicViews: preference === undefined ? {} : { [spaceId]: preference }
  })
  const graph = addProjectTopic(desktopSpatialGraph(useAppStore.getState(), []), {
    spaceId,
    sourceZoneId: workspaceZoneId(spaceId, workspace.id),
    title: 'Ranking',
    topicId,
    expectedRevision: 1
  })
  useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(graph, useAppStore.getState().config!) })
  vi.spyOn(api.git, 'worktrees').mockResolvedValue(snapshot)
}

async function mount() {
  await dom.render(<WorkspaceZonesPanel workspace={workspace} onManageWorktrees={vi.fn()} />)
  return {
    buttons: [...dom.container.querySelectorAll<HTMLButtonElement>('.project-zone-views button')]
  }
}

describe('work-navigation', () => {
  it('keeps Git, non-Git and unknown observations distinct in the default view', () => {
    expect(defaultProjectNavigationView(readyGit)).toBe('directories')
    expect(defaultProjectNavigationView(nonGit)).toBe('topics')
    expect(defaultProjectNavigationView(null)).toBe('directories')
    expect(projectNavigationView(undefined, readyGit)).toBe('directories')
    expect(projectNavigationView(undefined, nonGit)).toBe('topics')
    expect(projectNavigationView(true, readyGit)).toBe('topics')
    expect(projectNavigationView(false, nonGit)).toBe('directories')
    expect(projectNavigationLabel('directories', readyGit)).toBe('Worktrees')
    expect(projectNavigationLabel('directories', nonGit)).toBe('Directories')
  })

  it('shows Worktrees first for a Git project even when the selected Zone is a Topic', async () => {
    seed(readyGit)
    const { buttons } = await mount()
    expect(buttons[0]?.textContent).toBe('Worktrees')
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('true')
    expect(buttons[1]?.textContent).toBe('Topics')
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('false')
  })

  it('uses Topics first for a non-Git project and keeps an explicit view preference', async () => {
    seed(nonGit)
    let mounted = await mount()
    expect(mounted.buttons[0]?.textContent).toBe('Directories')
    expect(mounted.buttons[0]?.getAttribute('aria-pressed')).toBe('false')
    expect(mounted.buttons[1]?.textContent).toBe('Topics')
    expect(mounted.buttons[1]?.getAttribute('aria-pressed')).toBe('true')

    await dom.render(null)
    seed(readyGit, true)
    mounted = await mount()
    expect(mounted.buttons[0]?.textContent).toBe('Directories')
    expect(mounted.buttons[0]?.getAttribute('aria-pressed')).toBe('false')
    expect(mounted.buttons[1]?.textContent).toBe('Topics')
    expect(mounted.buttons[1]?.getAttribute('aria-pressed')).toBe('true')
  })
})
