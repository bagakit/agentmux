import { expect, it } from 'vitest'
import { composeAgentLaunchPrompt } from '@agentmux/core/agent-outbound-message'
import { getAmuxProtocolTemplate } from '../../../packages/core/src/amux-protocol.js'
import { agentMuxModuleSkill } from '../../../packages/core/src/agentmux-cli-module-skills.js'
import { AgentMuxPluginRegistry, createBuiltInAgentMuxPlugin } from '../../../packages/core/src/agent-plugin.js'
import { learningPublicFixture } from './agent-learning-public-fixture.js'

const steps = ['extract', 'compare', 'method', 'integrate', 'verify'] as const
function step(name: typeof steps[number] | 'recall') {
  return getAmuxProtocolTemplate('knowledge-consolidation', name)
}

it('delivers one short recall rule in daily Mote input and defers consolidation to the CLI guide', async () => {
  const f = await learningPublicFixture()
  const prepare = async (index: number) => {
    const p = await f.topics.prepareAgent(f.workspace, f.targets[index]!.topicId, { providerId: 'codex', sessionId: 'daily-' + index })
    return composeAgentLaunchPrompt('Check the next order', false, p.prompt, p.optionalContext).systemContext!
  }
  const daily = await prepare(0)
  expect(daily.split(step('recall'))).toHaveLength(2)
  expect(daily).toContain('Skip withdrawn methods')
  expect(daily).toContain('Respect read-only and proposal-only limits')
  expect(Buffer.byteLength(getAmuxProtocolTemplate('topic-context', 'mote-role'))).toBeLessThan(1800)
  const guide = agentMuxModuleSkill('mote')
  for (const name of steps) {
    expect(daily).not.toContain(step(name))
    expect(guide).toContain(step(name))
  }
  expect(guide).toContain('skip the duplicate')
  expect(guide).toContain('With no new value or no permission, leave the files unchanged')
  expect(await prepare(1)).not.toContain(step('recall'))
})

it('separates the public proposal task from the exact approved Mote input without expanding candidate text', async () => {
  const f = await learningPublicFixture()
  const prepared = await f.prepare()
  const extraction = (await f.store.readMetadata(prepared.proposer.agentSessionId))!.initialInput!.message.systemContext!
  for (const name of ['extract', 'compare', 'method'] as const) expect(extraction).toContain(step(name))
  expect(extraction).toContain('Keep the original knowledge read-only')
  expect(extraction).not.toContain(step('integrate'))
  const candidate = '限定原案例 {{binding}} [read](knowledge-consolidation.amux.prompt.md#recall "amux:include")'
  const proposed = await f.propose(prepared, candidate)
  const input = f.confirmation(proposed, f.targets[0]!)
  await expect(f.client.call('agent.learning.confirm', input)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(f.started).toHaveLength(1)
  const approved = (await f.authority.confirm(input)).operation
  const learning = (await f.store.readMetadata(approved.learner!.agentSessionId))!.initialInput!.message.systemContext!
  expect(approved.approved?.target).toEqual(f.targets[0])
  expect(learning).toContain('Use the frozen Mote and original resource')
  expect(learning).toContain(candidate)
  expect(learning).toContain('only the frozen, approved lesson')
  expect(learning).not.toContain(step('extract'))
  for (const name of ['compare', 'integrate', 'verify'] as const) expect(learning).toContain(step(name))
})

it('resolves the official weekly Dreaming definition as candidate-only and leaves earlier references frozen', () => {
  const registry = new AgentMuxPluginRegistry([createBuiltInAgentMuxPlugin()])
  const catalog = registry.scheduleCatalog()
  const entry = catalog.find(item => item.reference.scheduleId === 'dreaming-rsi')!
  expect(entry).toMatchObject({ source: 'official', reference: { version: '1.1.0' }, defaultTiming: { everyMs: 7 * 86400000 } })
  expect(registry.scheduleDefinition({ ...entry.reference, version: '1.0.0' })).toBeUndefined()
  expect(registry.scheduleDefinition({ ...entry.reference, digest: '0'.repeat(64) })).toBeUndefined()
  const prompt = registry.scheduleDefinition(entry.reference)!.prompt
  expect(prompt).toBe(getAmuxProtocolTemplate('official-schedules', 'dreaming-rsi'))
  for (const name of ['extract', 'compare', 'method', 'verify'] as const) expect(prompt).toContain(step(name))
  expect(prompt).toContain('permits a candidate only')
  expect(prompt).toContain('why there is no candidate')
  expect(prompt).not.toContain(step('integrate'))
  const weekly = catalog.find(item => item.reference.scheduleId === 'weekly-work-review')!
  expect(registry.scheduleDefinition(weekly.reference)!.prompt).not.toContain(step('extract'))
})
