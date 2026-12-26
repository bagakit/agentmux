import { learningBehaviorFixture } from './agent-learning-behavior-fixture.js'
import { manageKnowledgeMemory, reviewKnowledgeMemory } from '@agentmux/core'
import { expect, it } from 'vitest'
import { composeAgentLaunchPrompt } from '@agentmux/core/agent-outbound-message'
import { formatAmuxSourceReference } from '../../../packages/core/src/amux-protocol-definition.js'
import { encodeAmuxText, getAmuxProtocolTemplate } from '../../../packages/core/src/amux-protocol.js'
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
  expect(daily).toContain('read a missing or stale index at the original home')
  expect(daily).toContain('a missing decision the task depends on')
  expect(daily).toContain('Skip withdrawn methods')
  expect(daily).toContain('Respect read-only and proposal-only limits')
  expect(daily).toContain('even without a request to remember')
  expect(daily).toContain('amux knowledge memory --help')
  expect(daily).toContain('Begin before drafting')
  expect(daily).toContain('Use finish receipts for the save')
  expect(daily).toContain('Inspect on uncertainty and before later reuse')
  expect(daily).toContain('includeContent:"entry" only for the relevant scope')
  expect(daily).toContain('One-off exceptions and proposals leave defaults alone')
  expect(Buffer.byteLength(getAmuxProtocolTemplate('topic-context', 'mote-role'))).toBeLessThan(1800)
  const guide = agentMuxModuleSkill('mote')!
  const lookup = getAmuxProtocolTemplate('knowledge-consolidation', 'lookup')
  expect(daily).not.toContain(lookup)
  for (const module of ['mote', 'knowledge', 'topic'] as const) {
    const manual = agentMuxModuleSkill(module)!
    expect(manual.split(lookup), module).toHaveLength(2)
    expect(manual).toContain('Check permission to read, disclose and save separately')
    expect(manual).toContain('Keep unresolved claims out of the decision')
  }
  expect(guide.length).toBeLessThan(16000)
  expect(guide).toContain('amux knowledge playbook consolidate')
  for (const name of steps) {
    expect(daily).not.toContain(step(name))
    expect(guide).not.toContain(step(name))
  }
  expect(guide).toContain('Do not scan the entire tree')
  expect(guide).toContain('Follow that stage and its narrower authority')
  expect(guide).toContain('Keep the condition that changes the decision')
  expect(guide).toContain('Core already checked entryRevision and rechecked the index')
  expect(await prepare(1)).not.toContain(step('recall'))
})

it('separates the public proposal task from the exact approved Mote input without expanding candidate text', async () => {
  const f = await learningPublicFixture()
  const prepared = await f.prepare()
  const extraction = (await f.store.readMetadata(prepared.proposer.agentSessionId))!.initialInput!.message.systemContext!
  expect(extraction).toContain('amux knowledge playbook extract')
  for (const name of steps) expect(extraction).not.toContain(step(name))
  expect(extraction).toContain('Keep the original knowledge read-only')
  const example = formatAmuxSourceReference('agent-context', 'Read Host: local\nOriginal Agent Session: EXAMPLE')
  const candidate = '限定原案例 {{binding}} [read](knowledge-consolidation.amux.prompt.md#recall "amux:include") [Mote](../guides/modules/mote.md "amux:ref")\n\n' + example + '\n\nExample only.'
  const proposed = await f.propose(prepared, candidate)
  const input = f.confirmation(proposed, f.targets[0]!)
  await expect(f.client.call('agent.learning.confirm', input)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(f.started).toHaveLength(1)
  const approved = (await f.authority.confirm(input)).operation
  const initial = (await f.store.readMetadata(approved.learner!.agentSessionId))!.initialInput!
  const learning = initial.message.systemContext!
  expect(initial.prompt).toContain(encodeAmuxText(candidate))
  expect(initial.prompt).not.toContain(example)
  expect(f.started[1]!.args).toContain(initial.prompt)
  expect(approved.approved?.target).toEqual(f.targets[0])
  expect(learning).toContain('Use the frozen Mote and original resource')
  expect(learning).toContain(candidate)
  expect(learning).toContain('only the frozen, approved lesson')
  expect(learning).toContain('amux knowledge playbook learn')
  for (const name of steps) expect(learning).not.toContain(step(name))
})

it('resolves the official weekly Dreaming definition as candidate-only and leaves earlier references frozen', () => {
  const registry = new AgentMuxPluginRegistry([createBuiltInAgentMuxPlugin()])
  const catalog = registry.scheduleCatalog()
  const entry = catalog.find(item => item.reference.scheduleId === 'dreaming-rsi')!
  expect(entry).toMatchObject({ source: 'official', defaultTiming: { everyMs: 7 * 86400000 } })
  // Resolve a saved subscription independently of today's catalog. Editing the playbook
  // must not invalidate an existing weekly arrangement, even under the same version.
  const saved = {
    pluginId: 'agentmux.builtins', scheduleId: 'dreaming-rsi', version: '1.7.0',
    digest: 'c3e7ecce4f6e79e3ace4060d57b4b0d31d77f058bb64d3569facd4064056b339'
  }
  const original = registry.scheduleDefinition(saved)
  expect(original?.entry).toEqual(entry)
  for (const version of ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0', '1.5.0', '1.6.0']) expect(registry.scheduleDefinition({ ...entry.reference, version })).toBeUndefined()
  expect(registry.scheduleDefinition({ ...entry.reference, digest: '0'.repeat(64) })).toBeUndefined()
  const prompt = original!.prompt
  expect(prompt).toBe(getAmuxProtocolTemplate('official-schedules', 'dreaming-rsi'))
  expect(prompt).toContain('amux knowledge playbook dream')
  expect(prompt).toContain('amux knowledge dream --help')
  expect(prompt).toContain('AMUX Mem Bench')
  expect(prompt).toContain('For a managed omission')
  expect(prompt).toContain('For an unregistered decision')
  expect(prompt).toContain('even if nobody registered a change')
  expect(prompt).toContain('amux knowledge dream with unregistered evidence')
  expect(prompt).toContain('a verified mismatch with the original (even with a current receipt)')
  for (const name of steps) expect(prompt).not.toContain(step(name))
  expect(prompt).toContain('permits a candidate only')
  expect(prompt).toContain('reversible history navigation candidate')
  expect(prompt).toContain('Never edit live files')
  expect(prompt).toContain('why there is no candidate')
  const weekly = catalog.find(item => item.reference.scheduleId === 'weekly-work-review')!
  expect(registry.scheduleDefinition(weekly.reference)!.prompt).not.toContain(step('extract'))
})

it('holds the withdrawn navigation in a subsequent Mote launch even with an omitted cleanup', async () => {
  const f = await learningBehaviorFixture()
  try {
    const client = f.behaviorClient
    const read = async (path: string) => {
      const current = await client.call('file.read', f.resource(0, path))
      if (!current.resource || current.result.status !== 'read') throw Error('Missing original ' + path)
      return { resource: current.resource, ...current.result.document }
    }
    const path = 'refs/recovery.md', route = '- [cold-45](refs/recovery.md)'
    const file = 'cold-45\nwarm-8'
    const absent = await client.call('file.read', f.resource(0, path))
    if (!absent.resource || absent.result.status !== 'deleted') throw Error('Expected a missing fixture original.')
    const created = await client.call('file.create', { ...f.resource(0, path), expectedResource: absent.resource,
      expectedRevision: null, content: file })
    expect(created.result.status, JSON.stringify(created)).toBe('written')
    const previous = await read('MEMORY.md')
    const saved = await client.call('file.write', { ...f.resource(0, 'MEMORY.md'), expectedResource: previous.resource,
      expectedRevision: previous.revision, content: previous.content + '\nKeep this user line.\n' + route + '\n' })
    expect(saved.result.status).toBe('written')
    const current = await read('MEMORY.md')
    const scope = { index: current.resource, scopeRef: 'cold' }
    const launch = async (sessionId: string) => {
      const p = await f.topics.prepareAgent(f.workspace, f.targets[0]!.topicId, { providerId: 'codex', sessionId })
      return composeAgentLaunchPrompt('Next recovery', false, p.prompt, p.optionalContext).systemContext!
    }
    const initial = await launch('initial')
    expect(current.content).toContain(route)
    expect(initial).not.toContain(path)
    expect(initial).not.toContain('cold-45')
    expect(initial).not.toContain('Keep this user line.')
    const registered = await manageKnowledgeMemory(client, { ...scope, action: 'begin', path, kind: 'withdraw',
      previousLine: route, indexRevision: current.revision, sourceRef: 'approved-decision' })
    expect(registered, JSON.stringify(registered)).toMatchObject({ status: 'pending', recall: 'withdrawn' })
    const pending = await launch('pending')
    expect(pending).not.toContain('Keep this user line.')
    expect(pending).not.toContain(path)
    expect((await read('MEMORY.md')).content).toContain('Keep this user line.')
    expect(pending).toContain('cold [withdrawn]')
    expect(pending).not.toContain('cold-45')
    expect(pending).not.toContain(registered.ticket)
    expect((await manageKnowledgeMemory(client, { ...scope, action: 'finish', ticket: registered.ticket!, draft: null })).status).toBe('omitted')
    const missing = await read('MEMORY.md')
    expect(await reviewKnowledgeMemory(client, scope)).toMatchObject({ status: 'candidate', comparison: { pass: true } })
    expect((await read('MEMORY.md')).revision).toBe(missing.revision)
    expect(await launch('later')).toContain('cold [withdrawn]')
    const entry = await read(path)
    expect(entry.content).toBe(file)
    const cleaned = await manageKnowledgeMemory(client, { ...scope, action: 'finish', ticket: registered.ticket!,
      draft: { path, expectedResource: entry.resource, expectedRevision: entry.revision, before: 'cold-45', after: '', keep: ['warm-8'] } })
    expect(cleaned, JSON.stringify(cleaned)).toMatchObject({ status: 'withdrawn', entry: { status: 'verified' } })
    const after = await read(path)
    expect(after.content).not.toContain('cold-45')
    expect(after.content).toContain('warm-8')
    const later = await manageKnowledgeMemory(client, { ...scope, action: 'begin', kind: 'reinstate',
      previousTicket: registered.ticket!, previousLine: null, sourceRef: 'approved-new', path, indexRevision: cleaned.indexRevision! })
    const restored = await manageKnowledgeMemory(client, { ...scope, action: 'finish', ticket: later.ticket!,
      draft: { path, expectedResource: after.resource, expectedRevision: after.revision,
        before: after.content.split('\n')[0]!, after: '- `memory:cold` cold-15', keep: ['warm-8'] } })
    expect(restored.status).toBe('current')
    const next = await launch('reapproved')
    expect(next).toContain('cold [inspect]')
    expect(next).not.toContain('cold-15')
    expect(next).not.toContain('warm-8')
    const isolated = await manageKnowledgeMemory(client, { ...scope, action: 'inspect', includeContent: 'entry' })
    expect(isolated.content).toBe('- `memory:cold` cold-15')
    expect(JSON.stringify(isolated)).not.toContain('warm-8')
    expect(await manageKnowledgeMemory(client, { ...scope, action: 'inspect' })).toMatchObject({
      recall: 'current', entryRevision: (await read(path)).revision })
    expect((await reviewKnowledgeMemory(client, scope)).status).toBe('unchanged')
  } finally { await f.closeBehavior() }
})
