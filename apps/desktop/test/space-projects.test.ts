// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { projectRailTree } from '@agentmux/client-ui/project-rail-tree'
import { directoryChoices, railDirectoryPreferences } from '../src/renderer/src/lib/rail-directories'
import { spaceProjects, type ProjectOverviewEntry } from '../src/renderer/src/lib/space-projects'
import { projectWorkspaces } from '../src/renderer/src/lib/workspace-projects'
import { directoryIdentity } from '../src/shared/space-addresses'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

function overview(name: string, path: string, hostId = 'local'): ProjectOverviewEntry {
  return {
    category: { title: name, hostId, directoryPath: path, spaceId: directoryIdentity(hostId, path) },
    count: null, matches: false, pinnedTopics: []
  }
}

const path = fixturePath('workspace/library')
const workspace = { id: 'library', hostId: 'local', path, name: 'Original', kind: 'folder' as const }
const folder = projectWorkspaces([workspace])[0]!

it('keeps the configured order and joins only the exact original folder, including its worktrees', () => {
  const second = { ...workspace, name: 'Another', id: 'second', path: fixturePath('other/project') }
  const tree = { ...workspace, kind: 'worktree' as const, id: 'branch', repoPath: path, path: fixturePath('worktrees/branch') }
  const folders = projectWorkspaces([workspace, second, tree])
  const first = overview('Renamed', path)
  const remote = overview('Renamed', path, 'remote')
  const local = overview('Renamed', fixturePath('managed/library'))
  const { byHost } = spaceProjects(folders, [local, remote, first])
  const projects = byHost.get('local')!
  expect(projects.map(item => item.id)).toEqual([...folders.map(item => item.id), local.category.spaceId])
  expect(projects[0]).toMatchObject({ name: 'Renamed', folder: folders[0], overview: first, workspaces: [workspace, tree] })
  expect(folders[0]?.name).toBe('Original')
  expect(projects[2]?.folder).toBeUndefined()
  expect(byHost.get('remote')).toMatchObject([{ overview: remote, workspaces: [] }])
})

it('groups overview siblings under their own directory alongside the home project without creating workspaces', () => {
  const first = overview('Notes', fixturePath('home/storage/one'))
  const second = overview('Inbox', fixturePath('home/storage/two'))
  const home = projectWorkspaces([{ ...workspace, path: fixturePath('home') }])
  const rows = spaceProjects(home, [first, second]).byHost.get('local')!
  const groups = projectRailTree(rows)
  expect(groups.map(group => group.label)).toEqual([null, 'storage'])
  expect(groups[1]!.nodes.map(({ project, parentId }) =>
    [project.id, parentId, project.workspaces, project.folder])).toEqual([
    [first.category.spaceId, null, [], undefined], [second.category.spaceId, null, [], undefined]
  ])
})

it.each([{ hostId: 'another' }, { directoryPath: fixturePath('other/path') }])(
  'retains an available folder without applying a conflicting descriptor %o', conflict => {
    const entry = overview('Wrong', path)
    Object.assign(entry.category, conflict)
    const { byHost } = spaceProjects([folder], [entry])
    expect(byHost.size).toBe(1)
    const rows = byHost.get('local')!
    expect(rows).toHaveLength(1)
    expect(rows[0]?.folder).toBe(folder)
    expect(rows[0]?.overview).toBeUndefined()
    expect(rows[0]?.name).toBe('Original')
  }
)

it('derives promoted folders from the original storage root and host, never a conventional basename', () => {
  const root = fixturePath('storage')
  const key = directoryIdentity('local', root + '/topics')
  const remote = directoryIdentity('remote', root + '/topics')
  const preferences = railDirectoryPreferences({ hostId: 'local', path: root + '/scratch' },
    { [key]: { label: 'Desk' } }, { [key]: 'brain' })
  expect(preferences.get(key)).toMatchObject({ label: 'Desk', automatic: true, keep: true })
  expect(preferences.has(remote)).toBe(false)
  expect(preferences.has(directoryIdentity('local', fixturePath('elsewhere/topics')))).toBe(false)
  expect(directoryChoices({ hostId: 'remote', repoPath: 'C:\\work\\project\\' })).toEqual(['C:\\work\\project', 'C:\\work'])
  expect(directoryChoices({ hostId: 'remote', repoPath: '/' })).toEqual(['/'])
})
