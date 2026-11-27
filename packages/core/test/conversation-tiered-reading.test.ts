import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { consumeConversationWindowPage, type AgentConversationReadPage, type ConversationWindowSnapshot } from '../src/conversation.js'
import { jsonl, nativeHistoryFixture } from './fixtures/native-history-session.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'

const closes: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close() })

function complete(page: AgentConversationReadPage): ConversationWindowSnapshot {
  const result = consumeConversationWindowPage(page)
  if (result.kind !== 'complete') throw new Error('The bounded read did not return a complete wire frame')
  return result.snapshot
}

it('reads one outline group and its exact originals through the scoped public SDK and compiled CLI', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'original-input', sessionId: 'native-main',
    timestamp: new Date(10).toISOString(), message: { role: 'user', content: 'Read the original input' } }]))
  closes.push(f.close)
  const agentSessionId = f.session.agentSessionId
  const originalBody = 'Original process payload '.repeat(30)
  const steps = Array.from({ length: 12 }, (_, position) => `original-step-${position}`)
  for (const [position, id] of steps.entries()) {
    await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: { id, agentSessionId,
      kind: 'tool_call', source: 'native-hook', status: position === 2 ? 'failed' : 'complete',
      title: `Step ${position}`, toolName: `tool-${position}`, toolOutput: originalBody + id,
      createdAt: 100 + position, updatedAt: 100 + position } })
  }
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: { id: 'original-reply', agentSessionId,
    kind: 'assistant_message', source: 'agentmux', status: 'complete', title: 'Reply', content: 'Read the original reply',
    createdAt: 500, updatedAt: 500 } })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'),
    coreClients: () => [{ hostId: 'original-route', client: f.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  closes.push(() => rpc.dispose())
  const ref = { hostId: 'original-route', agentSessionId }
  const options = { ...ref, inputProjection: 'committed' as const, limit: 100, maxBytes: 256 * 1024 }
  const inspect = (input: typeof options) => settledConversationOpening(request => rpc.call('agent.conversation.inspect', request), input)
  const eager = complete(await inspect(options))
  const request = { ...options, processDetails: 'outline' as const }
  const page = await settledConversationOpening(query => rpc.call('agent.conversation.inspect', query), request)
  const root = complete(page)
  expect(root.hostId).toBe(ref.hostId)
  expect(root.sourceHostId).toBe('local')
  expect(root.units.flatMap(unit => unit.records.map(record => record.reference?.source.recordId))).toEqual(['original-reply', 'original-input'])
  const groups = root.outline?.flatMap(entry => entry.kind === 'group' ? [entry.group] : []) ?? []
  expect(groups).toHaveLength(1)
  const group = groups[0]!
  expect(group).toMatchObject({ count: steps.length, recordCount: steps.length, failureCount: 1 })
  expect(JSON.stringify(page)).not.toContain(originalBody)
  expect(JSON.stringify(page)).not.toContain('original-step-2')
  expect(JSON.stringify(page)).not.toContain('tool-2')

  const outlineCli = await runCompiledObjectCli(['agent', 'conversation', 'inspect', '--host', ref.hostId,
    '--session', ref.agentSessionId, '--view', root.window.view!, '--process-details', 'outline', '--limit', '100'], objectCliEnvironment(f.root))
  expect(outlineCli.code, outlineCli.stderr).toBe(0)
  const cliOutline = complete(JSON.parse(outlineCli.stdout).result)
  expect(cliOutline.outline?.some(entry => entry.kind === 'group' && entry.group.failureCount === 1)).toBe(true)

  const cli = await runCompiledObjectCli(['agent', 'conversation', 'inspect', '--input', '-'],
    objectCliEnvironment(f.root), JSON.stringify({ ...ref, processDetails: 'deferred', cursor: group.read, limit: 4 }))
  expect(cli.code, cli.stderr).toBe(0)
  const firstSteps = complete(JSON.parse(cli.stdout).result)
  expect(firstSteps.window.id).not.toBe(root.window.id)
  expect(firstSteps.units.some(unit => unit.records.some(record => record.original.kind === 'deferred'))).toBe(true)
  expect(cli.stdout).not.toContain(originalBody)

  const readSteps = async (cursor: string) => complete(await rpc.call('agent.conversation.inspect', { ...ref,
    processDetails: 'deferred', cursor, limit: 4, maxBytes: 256 * 1024 }))
  let stepPage = await readSteps(group.read)
  const observed = [...stepPage.units.flatMap(unit => unit.records)]
  for (let pageCount = 1; stepPage.window.navigation.older && pageCount < 8; pageCount++) {
    stepPage = await readSteps(stepPage.window.navigation.older)
    observed.push(...stepPage.units.flatMap(unit => unit.records))
  }
  expect(stepPage.window.navigation.older).toBeNull()
  const originalSteps = eager.units.filter(unit => unit.event.role === 'process').flatMap(unit => unit.records)
  expect(observed.map(({ reference, revision }) => [reference, revision])).toEqual(originalSteps.map(({ reference, revision }) => [reference, revision]))

  const target = observed.find(record => record.reference?.source.recordId === steps[2])!
  expect(target.original.kind).toBe('deferred')
  const anchor = { record: target.reference!, revision: target.revision, frontier: stepPage.window.checkpoint }
  const body = complete(await rpc.call('agent.conversation.inspect', { ...ref, anchor, maxBytes: 256 * 1024 }))
  expect(body.units.flatMap(unit => unit.records)).toMatchObject([{ revision: target.revision,
    original: { kind: 'captured', item: { id: steps[2], toolOutput: originalBody + steps[2] } } }])
  const retained = complete(await rpc.call('agent.conversation.inspect', { ...ref, processDetails: 'outline', view: root.window.view!, maxBytes: 256 * 1024 }))
  expect(retained.window.checkpoint).toEqual(root.window.checkpoint)
  expect(retained.outline).toEqual(root.outline)
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
}, 60000)
