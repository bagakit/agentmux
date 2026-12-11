import { describe, expect, it } from 'vitest'
import { parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { parseTopicParams, parseTopicResult } from '../src/public-rpc-topics.js'
import { fixturePath } from './helpers/fixture-values.js'

const topicId = 'view:proposal'
const categoryId = '11111111-1111-4111-8111-111111111111'
const spaceId = JSON.stringify(['local', fixturePath('project files')])
const create = { topicId, title: 'Proposal' }
const move = { topicId, expectedRevision: 2 }
const topic = {
  ...create, hostId: 'local', zoneId: 'original', directoryPath: fixturePath('proposal'),
  summary: '', categorySpaceIds: [], chatIds: ['discussion'], spatialRevision: 3
}

describe('managed Topic destinations', () => {
  it('preserves the exact Project address through both CLI commands', async () => {
    const start = ['topic', 'create', '--topic', topicId, '--title', create.title]
    const transfer = ['topic', 'move', '--topic', topicId, '--revision', '2']
    expect((await parseAgentMuxCliInvocation([...start, '--space', spaceId])).params).toEqual({ ...create, spaceId })
    expect((await parseAgentMuxCliInvocation([...transfer, '--to-space', spaceId])).params).toEqual({ ...move, targetSpaceId: spaceId })
    expect((await parseAgentMuxCliInvocation(start)).params).toEqual(create)
    expect((await parseAgentMuxCliInvocation([...transfer, '--category', categoryId])).params).toEqual({ ...move, categoryId })
    await expect(parseAgentMuxCliInvocation([...start, '--category', categoryId, '--space', spaceId])).rejects.toThrow()
    await expect(parseAgentMuxCliInvocation(transfer)).rejects.toThrow()
  })

  it('rejects conflicting, empty or missing destinations before dispatch', () => {
    expect(() => parseTopicParams('topic.create', { ...create, categoryId, spaceId })).toThrow()
    expect(() => parseTopicParams('topic.create', { ...create, spaceId: '' })).toThrow()
    expect(() => parseTopicParams('topic.move', { ...move, categoryId, targetSpaceId: spaceId })).toThrow()
    expect(() => parseTopicParams('topic.move', move)).toThrow()
    expect(() => parseTopicParams('topic.move', { ...move, targetSpaceId: null })).toThrow()
    expect(parseTopicParams('topic.move', { ...move, targetSpaceId: spaceId })).toEqual({ ...move, targetSpaceId: spaceId })
  })

  it('checks the confirmed owner independently of other display positions and accepts old observations', () => {
    const params = { ...move, targetSpaceId: spaceId }
    const receipt = { previousCategorySpaceIds: [], spatialRevision: 3, diskDurability: 'confirmed' }
    const moved = { ...topic, projectSpaceIds: ['display', spaceId], ownerSpaceId: spaceId }
    expect(parseTopicResult('topic.move', { ...receipt, topic: moved }, params).topic).toEqual(moved)
    for (const invalid of [topic, { ...moved, ownerSpaceId: 'display' }, { ...moved, projectSpaceIds: ['display'] }]) {
      expect(() => parseTopicResult('topic.move', { ...receipt, topic: invalid }, params)).toThrow()
    }
    expect(parseTopicResult('topic.inspect', { topic, unavailable: [] }, { topicId }).topic).toEqual(topic)
    const pending = { ...moved, ownerSpaceId: null }
    expect(parseTopicResult('topic.inspect', { topic: pending, unavailable: [] }, { topicId }).topic).toEqual(pending)
  })
})
