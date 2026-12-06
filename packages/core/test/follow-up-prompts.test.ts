import { fixturePath } from '../../../test/fixture-values.mjs'
import { join } from 'node:path'
import { appendFile, writeFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENTMUX_PROTOCOL_CATALOG, renderAmuxProtocol } from '../src/amux-protocol.js'
import { composeAgentLaunchPrompt } from '../src/agent-outbound-message.js'
import { normalizeFollowUpPrompts, projectFollowUpPage } from '../src/agent-follow-up-prompts.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import type { AgentConversationReadPage } from '../src/conversation.js'
import { jsonl, nativeHistoryFixture } from './fixtures/native-history-session.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { grokChunk, grokDone, grokUpdate, grokUser } from './fixtures/grok-updates.js'

const closes: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close() })

const sessionId = 'native-main'
const answer = 'The narrow layout still needs verification.'
const prompts = ['How does the panel behave at 320 px?', 'Which inputs should we verify first?']
const output = answer + '\n\n' + renderAmuxProtocol('follow-ups', 'wire', { json: JSON.stringify(prompts) })
const malformed = answer + '\n\n' + renderAmuxProtocol('follow-ups', 'wire', { json: '["next", "next"]' })
const escaped = answer + '\n\n' + renderAmuxProtocol('follow-ups', 'wire', {
  json: prompts.map(prompt => JSON.stringify([prompt])).join('\n')
}).replaceAll('<', '&lt;').replaceAll('>', '&gt;')

function codexMessage(id: string, text: string, role = 'assistant', phase = 'final_answer') {
  return { type: 'response_item', payload: { type: 'message', id, role, phase,
    content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } }
}
function claudeMessage(uuid: string, text: string, role = 'assistant', stopReason = 'end_turn') {
  return { type: role, sessionId, uuid, message: { id: uuid, role, stop_reason: stopReason, content: [{ type: 'text', text }] } }
}

it('reads finalized Grok follow-ups after background updates through the public original history route', async () => {
  const f = await nativeHistoryFixture('grok', jsonl([
    grokUser(sessionId, 'Original question'), grokChunk(sessionId, escaped), grokDone(sessionId),
    grokUpdate(sessionId, { sessionUpdate: 'memory_dream_completed' }, 'prompt-1', '_x.ai/session/update')
  ]), { relativePath: 'updates.jsonl', nativeSessionId: sessionId })
  closes.push(f.close)
  await writeFile(join(f.root, 'summary.json'), JSON.stringify({ info: { id: sessionId, cwd: f.root } }))
  const stored = (await f.store.readMetadata(f.session.agentSessionId))!
  await f.store.compareAndSwapMetadata(stored, { ...stored, updatedAt: 3000,
    nativeSourceObservation: { run: stored.run, state: 'unknown', reason: 'current-main-unconfirmed', observedAt: 3000 } })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start()
  closes.push(() => server.stop())
  const load = async () => {
    const result = await runCompiledObjectCli(['agent', 'history', '--host', 'local', '--session', f.session.agentSessionId,
      '--source', 'native', '--kind', 'follow-ups', '--run', f.session.run.runId], objectCliEnvironment(f.root))
    expect(result.code, result.stderr).toBe(0)
    return JSON.parse(result.stdout).result
  }
  expect((await load()).followUpReply).toMatchObject({ atHead: false, prompts })
  const original = (await f.client.sessionHistoryPage(f.session.agentSessionId)).items.find(item => item.followUpPrompts)
  expect(original?.contentParts).toMatchObject([{ text: escaped, readingRange: { start: 0, end: answer.length } }])
  await appendFile(f.path, jsonl([grokUser(sessionId, 'Newest question', 'prompt-2')]))
  expect((await load()).followUpReply).toBeUndefined()
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})

it.each(['codex', 'claude'] as const)('%s provides suggestions only on the original qualifying reply', async provider => {
  const fixture = await nativeHistoryFixture(provider, root => jsonl(provider === 'codex' ? [
    { type: 'session_meta', payload: { id: sessionId, cwd: root } },
    codexMessage('user', output, 'user'), codexMessage('progress', output, 'assistant', 'commentary'),
    codexMessage('malformed', malformed), codexMessage('final', output)
  ] : [
    claudeMessage('user', output, 'user'), claudeMessage('progress', output, 'assistant', 'tool_use'),
    claudeMessage('malformed', malformed), claudeMessage('final', output)
  ]))
  closes.push(fixture.close)
  const read = await fixture.client.sessionHistoryPage(fixture.session.agentSessionId)
  expect(read.items.filter(item => item.followUpPrompts !== undefined).map(item => item.id)).toEqual(['final'])
  expect(read.items.at(-1)).toMatchObject({
    followUpPrompts: prompts,
    contentParts: [{ kind: 'text', text: output, readingRange: { start: 0, end: answer.length } }]
  })
  expect(read.items.find(item => item.id === 'malformed')?.contentParts[0]).toMatchObject({ text: malformed })
  expect(fixture.client.providers.get(provider).catalog.capabilities).toMatchObject({ followUpPrompts: 'assistant-reply' })
  expect(fixture.client.providers.get('gemini').catalog.capabilities).not.toHaveProperty('followUpPrompts')
  expect(fixture.client.providers.get('copilot').catalog.capabilities).not.toHaveProperty('followUpPrompts')
  for (const control of fixture.controls) expect(control).not.toHaveBeenCalled()
  const after = await fixture.bytes()
  expect(after.native.equals(fixture.before.native)).toBe(true)
  expect(after.store.equals(fixture.before.store)).toBe(true)
})

it('ships original suggestions through the existing public CLI history and Provider catalog', async () => {
  const fixture = await nativeHistoryFixture('claude', jsonl([claudeMessage('final', output)]))
  closes.push(fixture.close)
  const server = new AgentMuxControlServer({ socketPath: join(fixture.root, 'control.sock'),
    coreClients: () => [{ hostId: 'local', client: fixture.client }] })
  await server.start()
  closes.push(() => server.stop())
  const env = objectCliEnvironment(fixture.root)
  const sid = fixture.session.agentSessionId
  const results = await Promise.all([
    runCompiledObjectCli(['agent', 'history', '--host', 'local', '--session', sid, '--source', 'native'], env),
    runCompiledObjectCli(['agent', 'provider', 'ls', '--host', 'local', '--provider', 'claude'], env),
    runCompiledObjectCli(['agent', 'conversation', 'inspect', '--input', '-'], env, JSON.stringify({
      hostId: 'local', agentSessionId: sid, limit: 3,
      nativeSource: { providerId: 'claude', nativeSessionId: sessionId }
    }))
  ])
  for (const result of results) expect(result.code, result.stderr).toBe(0)
  const [history, catalog, rawConversation] = results.map(result => JSON.parse(result.stdout).result)
  const conversation = rawConversation as AgentConversationReadPage
  expect(history.nativeSource).toEqual({ providerId: 'claude', nativeSessionId: sessionId })
  expect(history.items[0].item.followUpPrompts).toEqual(prompts)
  expect(catalog.catalog[0].capabilities.followUpPrompts).toBe('assistant-reply')
  const originals = (page: Pick<AgentConversationReadPage, 'items'>) => page.items.flatMap(entry => entry.kind === 'item'
    ? entry.item.records.flatMap(record => record.original.kind === 'native' ? [record.original.item] : []) : [])
  expect(originals(conversation).find(item => item.id === 'final')?.followUpPrompts).toEqual(prompts)
  expect(conversation.window.checkpoint.frontier.cuts).toContainEqual(expect.objectContaining({ kind: 'native' }))
  async function readChanges(page: Pick<AgentConversationReadPage, 'window'>) {
    const changed = await runCompiledObjectCli(['agent', 'conversation', 'changes', '--input', '-'], env, JSON.stringify({
      hostId: 'local', agentSessionId: sid, view: page.window.view, checkpoint: page.window.checkpoint
    }))
    expect(changed.code, changed.stderr).toBe(0)
    return JSON.parse(changed.stdout).result as AgentConversationReadPage
  }
  let accepted = conversation
  // Captured may join this view independently of the already-visible native reply.
  // Finish opening both sources before asking for a native append on that accepted view.
  await vi.waitFor(async () => {
    if (!accepted.window.checkpoint.frontier.cuts.some(cut => cut.kind === 'captured')) {
      accepted = await readChanges(accepted)
    }
    expect(accepted.window.checkpoint.frontier.cuts).toContainEqual(expect.objectContaining({ kind: 'captured' }))
  }, { timeout: 3000 })
  await appendFile(fixture.path, jsonl([claudeMessage('later-final', output)]))
  expect(originals(await readChanges(accepted)).find(item => item.id === 'later-final')?.followUpPrompts).toEqual(prompts)
})

it('asks for optional same-turn suggestions only on guided launches with a reply source', () => {
  const guided = composeAgentLaunchPrompt('Check the settings.', true, undefined, [], undefined, true)
  expect(guided.systemContext).toContain(renderAmuxProtocol('follow-ups', 'wire', { json: 'JSON_ARRAY' }))
  expect(guided.systemContext).not.toContain(AGENTMUX_PROTOCOL_CATALOG.find(entry => entry.id === 'follow-ups')!.examples[0]!.wire)
  expect(guided.text).toMatch(/Check the settings\.$/u)
  expect(composeAgentLaunchPrompt('Check the settings.', true).systemContext).not.toContain('<amux:follow-ups')
  expect(composeAgentLaunchPrompt('Check the settings.', false, undefined, [], undefined, true).systemContext)
    .not.toContain('<amux:follow-ups')
})

it('keeps suggested drafts plain text', () => {
  expect(normalizeFollowUpPrompts(['How does this work 👩‍💻?'])).toEqual(['How does this work 👩‍💻?'])
  expect(normalizeFollowUpPrompts(['Open [file](agentmux-file:%40settings)?'])).toBeUndefined()
  expect(normalizeFollowUpPrompts(['Explain @' + fixturePath('follow-up/.agentmux/pasted/example.png')])).toBeUndefined()
})

it('preserves a full original page when adding suggestions would exhaust its byte budget', () => {
  const page = { items: [{ id: 'final', kind: 'assistant-message' as const, contentParts: [{ kind: 'text' as const, text: output }] }] }
  const originalBytes = Buffer.byteLength(JSON.stringify(page))
  expect(projectFollowUpPage(page, originalBytes)).toBe(page)
  expect(projectFollowUpPage(page, originalBytes + 4096).items[0]).toMatchObject({ followUpPrompts: prompts })
})

it('selects the physical AGY tail before public history fragmentation and fences newer input', async () => {
  const nativeId = '00000000-0000-4000-8000-000000000050'
  const reply = (index: number, text: string, status = 'DONE') => ({ step_index: index, source: 'MODEL', type: 'PLANNER_RESPONSE', status,
    content: text, created_at: new Date(index * 3000).toISOString() })
  const fixture = await nativeHistoryFixture('antigravity', jsonl([
    reply(1, 'Previous answer '.repeat(1500)), reply(2, output)
  ]), { nativeSessionId: nativeId, relativePath: `brain/${nativeId}/.system_generated/logs/transcript_full.jsonl` })
  closes.push(fixture.close)
  const server = new AgentMuxControlServer({ socketPath: join(fixture.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: fixture.client }] })
  await server.start(); closes.push(() => server.stop())
  const request = ['agent', 'history', '--host', 'local', '--session', fixture.session.agentSessionId, '--source', 'native', '--max-bytes', '4096']
  const load = async (kind?: string, runId?: string) => {
    const result = await runCompiledObjectCli([...request, ...(kind ? ['--kind', kind] : []), ...(runId ? ['--run', runId] : [])], objectCliEnvironment(fixture.root))
    expect(result.code, result.stderr).toBe(0)
    return JSON.parse(result.stdout).result
  }
  expect((await load()).items[0].kind).toBe('fragment')
  const suggested = await load('follow-ups')
  expect(suggested).toMatchObject({ kind: 'follow-ups', items: [], nextCursor: null, followUpReply: { recordId: `${nativeId}:2`, atHead: true, prompts } })
  const run = fixture.session.run
  expect((await load('follow-ups', run.runId)).followUpReply).toEqual(suggested.followUpReply)
  expect((await load('follow-ups', 'foreign-run')).followUpReply).toBeUndefined()
  const stored = (await fixture.store.readMetadata(fixture.session.agentSessionId))!
  await fixture.store.compareAndSwapMetadata(stored, { ...stored, latestNativeUserPrompt: { run, nativeSessionId: nativeId, observedAt: 9000 } })
  expect((await load('follow-ups', run.runId)).followUpReply, 'an observed input fences the prior reply even before its native file append').toBeUndefined()
  await appendFile(fixture.path, jsonl([{ step_index: 3, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>New input</USER_REQUEST>' }]))
  expect((await load('follow-ups')).followUpReply).toBeUndefined()
  await appendFile(fixture.path, jsonl([reply(4, output, 'RUNNING')]))
  expect((await load('follow-ups')).followUpReply).toBeUndefined()
  await appendFile(fixture.path, jsonl([reply(5, output), { step_index: 6, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', content: 'Background activity' }]))
  expect((await load('follow-ups', run.runId)).followUpReply).toMatchObject({ recordId: `${nativeId}:5`, atHead: false, prompts })
  for (const control of fixture.controls) expect(control).not.toHaveBeenCalled()
}, 30_000)
