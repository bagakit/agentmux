import { fixturePath } from '../../../test/fixture-values.mjs'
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

it('uses a shared parent as a device-level root and keeps the same group while filtering', () => {
  const home = project('home', fixturePath('work'))
  const pair = ['a', 'b'].map(id => ({ ...project(id, fixturePath('work/archive/') + id), groupByPath: 'siblings' as const }))
  const other = { ...project('other', fixturePath('work/archive/alt')), hostId: 'remote' }
  const tree = projectRailTree([home, ...pair, other, { ...home, id: 'remoteHome', hostId: 'remote' }])
  expect(tree.map(group => [group.label, group.nodes.map(n => n.project.id)])).toEqual([
    [null, ['home']], ['archive', ['a', 'b']], [null, ['remoteHome']]
  ])
  const filtered = filterProjectRail(tree, row => row.id === 'a')
  expect(filtered.map(group => group.groupPath)).toEqual([fixturePath('work/archive')])
  expect(projectRailNodes(tree).find(n => n.project.id === 'other')?.parentId).toBe('remoteHome')
  expect(projectRailTree(pair.slice(0, 1))[0]?.label).toBeNull()
})

it('lets an explicitly opened parent own the group in either registration order', () => {
  const parent = project('registered', fixturePath('work/library/'))
  const pair = ['one', 'two'].map(id => ({ ...project(id, fixturePath('work/library/') + id), groupByPath: 'siblings' as const }))
  for (const rows of [[...pair, parent], [parent, ...pair]]) {
    const tree = projectRailTree(rows)
    expect(projectRailNodes(tree).map(n => n.parentId)).toEqual([null, 'registered', 'registered'])
    expect(tree[0]!.nodes[0]!.children.map(group => group.label)).toEqual([null])
  }
})

it.each([32, 512])('bounds path reads for %i peers during grouping and filtering', size => {
  let reads = 0
  const rows = Array.from({ length: size }, (_, i) => ({
    id: String(i), hostId: 'local', groupByPath: 'siblings' as const,
    get repoPath() { reads++; return fixturePath('home/collections/item-') + i }
  }))
  const tree = projectRailTree(rows)
  expect(tree[0]?.nodes).toHaveLength(size)
  const filtered = filterProjectRail(tree, row => row.id === '0')
  expect(filtered.map(group => [group.groupPath, group.nodes.length])).toEqual([[fixturePath('home/collections'), 1]])
  expect(reads).toBeLessThanOrEqual(size * 6)
})

it('lifts the nearest chosen directory, keeps its sole member, and restores the original hierarchy', () => {
  const home = project('home', fixturePath('home'))
  const code = project('code', fixturePath('home/code/libs/client'))
  const near = project('neighbor', fixturePath('home/code-old/lib'))
  const remote = { ...code, hostId: 'remote', id: 'remote' }
  const rows = [home, near, code, remote]
  const key = JSON.stringify(['local', fixturePath('home/code')])
  const hints = new Map([[key, { label: 'Development', topLevel: true }]])
  const groups = projectRailTree(rows, hints)
  expect(groups[0]).toMatchObject({ hostId: 'local', groupPath: fixturePath('home/code'), label: 'Development' })
  expect(projectRailNodes(groups).map(n => [n.project.id, n.parentId])).toEqual([
    ['code', null], ['home', null], ['neighbor', 'home'], ['remote', null]
  ])
  const parent = project('registered', fixturePath('home/code'))
  const promoted = projectRailTree([...rows, parent], hints)
  expect(promoted[0]!.nodes[0]!.project).toBe(parent)
  expect(projectRailNodes(promoted).find(n => n.project === code)?.parentId).toBe(parent.id)
  expect(projectRailNodes(projectRailTree(rows)).find(n => n.project === code)?.parentId).toBe(home.id)
})

it('keeps user-authored singletons and puts device roots before ordinary projects without changing path facts', () => {
  const one = project('one', '/library/first')
  const rows = [project('home', fixturePath('home')), one, project('two', '/library/second')]
  const key = JSON.stringify(['local', '/library'])
  const groups = projectRailTree(rows, new Map([[key, { automatic: true }]]))
  expect(groups[0]!.label).toBe('library')
  expect(projectRailTree([one], new Map([[key, { keep: true }]]))[0]!.label).toBe('library')
  expect(projectRailTree([one], new Map([[key, { label: 'Books' }]]))[0]!.label).toBe('Books')
  expect(projectRailTree([one])[0]!.label).toBeNull()
})

it('keeps an explicitly named ancestor within its registered parent when the last project is deeper', () => {
  const home = project('home', fixturePath('home'))
  const nested = project('nested', fixturePath('home/work/libs/project'))
  const tree = projectRailTree([home, nested], new Map([[JSON.stringify(['local', fixturePath('home/work')]), { label: 'Code' }]]))
  expect(tree[0]!.nodes[0]!.children[0]).toMatchObject({ label: 'Code', groupPath: fixturePath('home/work') })
  expect(projectRailNodes(tree).map(node => node.parentId)).toEqual([null, 'home'])
})
