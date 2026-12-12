import { expect, it } from 'vitest'
import { parseTopicParams, parseTopicResult } from '../src/control.js'
import { projectTopicMaterialsPath, projectTopicZoneId } from '../src/spatial-graph.js'
import { fixturePath } from './helpers/fixture-values.js'

const method = 'topic.knowledge.template'
const topicId = '23456789ABCD'
const root = fixturePath('research')
const resource = { hostId: 'local', workspaceId: 'research', workspacePath: root, zonePath: root, zoneId: projectTopicZoneId(topicId) }
const request = { action: 'preview', spaceId: 'design', topicId, resource } as const
const preview = 'c'.repeat(64)
const directory = '.amux/topics/23456789ABCD'
const paths = ['.amux', '.amux/topics', directory, directory + '/README.md', directory + '/refs', directory + '/outcome']
const items = paths.map((path, index) => ({
  path, kind: index === 3 ? 'file' : 'directory', status: index < 2 ? 'exists' : 'absent'
}))

it('binds template paths and receipts to the original Topic rather than its title or display project', () => {
  expect(projectTopicMaterialsPath(topicId)).toBe(directory)
  const params = parseTopicParams(method, request)
  const receipt = { ...request, preview, items }
  expect(parseTopicResult(method, receipt, params)).toEqual(receipt)
  expect(parseTopicResult(method, { ...receipt, items: items.map(item => ({ ...item, status: 'absent' })) }, params).preview).toBe(preview)
  for (const change of [
    { topicId: '23456789ABCE' }, { topicId: undefined }, { spaceId: 'other' },
    { resource: { ...resource, zoneId: 'other' } },
    { items: items.slice(2) },
    { items: items.map((item, i) => i === 3 ? { ...item, path: 'README.md' } : item) },
    { items: items.map((item, i) => i === 0 ? { ...item, status: 'absent' } : item) },
    { items: items.map((item, i) => i === 2 ? { ...item, status: 'exists' } : item) }
  ]) {
    expect(() => parseTopicResult(method, { ...receipt, ...change }, params)).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  }
})

it('rejects a mismatched Zone, path injection or missing identity before dispatch', () => {
  for (const change of [{ topicId: '../materials' }, { topicId: null }, { topicId: '' },
    { topicId: '23456789ABCE' }, { resource: { ...resource, zoneId: 'worktree' } }, { path: 'other' }]) {
    expect(() => parseTopicParams(method, { ...request, ...change })).toThrow(expect.objectContaining({ code: 'INVALID_CONTROL_REQUEST' }))
  }
  expect(() => projectTopicMaterialsPath('../materials')).toThrow()
})

it('retains the root template contract without accepting an unsolicited destination change', () => {
  const target = { spaceId: request.spaceId, resource, action: 'preview' }
  const params = parseTopicParams(method, target)
  const receipt = { ...target, preview, items: items.slice(3).map(item => ({ ...item, path: item.path.slice(directory.length + 1) })) }
  expect(parseTopicResult(method, receipt, params)).toEqual(receipt)
  expect(() => parseTopicResult(method, { ...request, preview, items }, params)).toThrow()
  expect(() => parseTopicResult(method, { ...receipt, topicId }, params)).toThrow()
})
