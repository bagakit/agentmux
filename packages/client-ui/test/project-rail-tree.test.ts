import { expect, it } from 'vitest'
import { filterProjectRail, projectRailNodes, projectRailTree } from '../src/lib/project-rail-tree'

const project = (id: string, repoPath: string, groupByPath = true) => ({ id, repoPath, hostId: 'local', groupByPath })

it('keeps adjacent private paths as independent rows without moving them to a separate section', () => {
  const projects = [
    project('code', 'source/code'),
    project('notes', 'storage/notes', false),
    project('other', 'archive/other'),
    project('plans', 'storage/plans', false)
  ]
  const tree = projectRailTree(projects)
  expect(tree.map(group => group.label)).toEqual([null, null, null, null])
  expect(projectRailNodes(tree).map(node => node.project)).toEqual(projects)
})

it('never infers parents or children from a private path, while real descendants keep their nearest directory', () => {
  const tree = projectRailTree([
    project('root', 'work'),
    project('private', 'work/materials', false),
    project('child', 'work/materials/files'),
    project('other', 'work/materials/links')
  ])
  const nodes = projectRailNodes(tree)
  expect(nodes.map(({ project, parentId }) => [project.id, parentId])).toEqual([
    ['root', null], ['child', 'root'], ['other', 'root'], ['private', null]
  ])
  const filtered = filterProjectRail(tree, row => row.id === 'child')
  expect(projectRailNodes(filtered).map(node => node.project.id)).toEqual(['root', 'child'])
  expect(filtered[0]?.nodes[0]?.children[0]?.label).toBe('materials')
})
