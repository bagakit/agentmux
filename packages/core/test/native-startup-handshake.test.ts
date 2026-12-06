import { fixtureEpoch } from './helpers/fixture-values.js'
import { readFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { agentSpawnContext } from '../src/agent-spawn.js'
import { composeAgentLaunchPrompt, composeAgentResumePrompt, formatAmuxTriggerNote } from '../src/agent-outbound-message.js'
import { initialHumanMessageId } from '../src/agent-message-identity.js'
import { parseAgentMuxMessagePrefix } from '../src/agent-message-render.js'
import { jsonl, nativeHistoryFixture } from './fixtures/native-history-session.js'
import { creationInputOwner } from './helpers/creation-input-owner.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  try { for (const close of cleanups.splice(0).reverse()) await close() }
  finally { vi.restoreAllMocks() }
})

// Captured Codex launches, including the paired human event and the peer's
// retained response item. IDs, local paths and the peer task are redacted.
// Keep the old guide and the provider metadata independent of today's templates.
const cases = [
  { kind: 'h2a', body: '看看项目里的 a2a 协议设计\n然后这个是不是不符合规范 @fixture.png ', identity: { declaredHumanMessageId: 'human-start' } },
  { kind: 'a2a', body: '  请核对原始输入。\r\n<amux>literal</amux>  ', identity: { declaredMessageId: 'peer-start', declaredAgentSessionId: 'creator' } }
]

async function replay(kind: string, wire?: string) {
  const capture = await readFile(new URL('./fixtures/native-startup/' + kind + '.jsonl', import.meta.url), 'utf8')
  const rows = capture.trimEnd().split('\n').map(line => JSON.parse(line))
  // The paired records describe one input. Restore both provider clocks from one fixture instant.
  const capturedAt = fixtureEpoch(1, 2, 345)
  for (const row of rows) row.timestamp = new Date(capturedAt).toISOString()
  rows[0].payload.internal_chat_message_metadata_passthrough.create_time = capturedAt / 1_000
  const original: string = rows[0].payload.content[0].text
  const text = wire ?? original
  if (kind === 'h2a') expect(rows[1].payload.message).toBe(original)
  if (wire !== undefined) {
    rows[0].payload.content[0].text = wire
    if (rows[1]) rows[1].payload.message = wire
  }
  const f = await nativeHistoryFixture('codex', cwd => jsonl([
    { type: 'session_meta', payload: { id: 'native-main', cwd, history_mode: 'legacy' } }, ...rows
  ]))
  cleanups.push(f.close)
  const page = await f.client.sessionHistoryPage(f.session.agentSessionId)
  const messages = page.items.filter(item => item.kind === 'user-message')
  expect(messages).toHaveLength(1)
  expect(messages[0]).toMatchObject({ kind: 'user-message', contentParts: [{ kind: 'text', text }] })
  expect(await readFile(f.path)).toEqual(f.before.native)
  const part = messages[0]!.contentParts[0]!
  if (part.kind !== 'text') throw Error('Expected a native text part')
  const parsed = parseAgentMuxMessagePrefix(part.text)!
  expect(parsed.declaredContexts).toHaveLength(1)
  if (wire !== undefined && kind === 'h2a') {
    const previous = parseAgentMuxMessagePrefix(original)!.declaredContexts![0]!.raw
    const current = parsed.declaredContexts![0]!.raw
    // The human capture has no additional creation note. Measure the entire escaped handshake.
    expect(Buffer.byteLength(current)).toBeLessThan(Buffer.byteLength(previous) / 2)
  }
  return parsed
}

it.each(cases)('preserves the recorded $kind launch including its historical preamble', async ({ kind, body, identity }) => {
  const original = await replay(kind)
  expect(original.declaredContexts![0]!.raw).toContain('The user request follows.')
  expect(original).toMatchObject({ ...identity, body })
})

it.each(cases)('round trips a new $kind launch through the recorded native carrier', async ({ kind, body }) => {
  const owner = await creationInputOwner()
  cleanups.push(owner.close)
  const input = { agentSessionId: 'new-agent', createOperationId: 'first-input', workspacePath: owner.root,
    providerId: 'codex', executorId: 'codex', injectAgentMuxGuide: true, prompt: body,
    ...(kind === 'a2a' ? { initialMessage: { callerAgentSessionId: 'source', capability: owner.capability } } : {}) }
  const result = await owner.client.createAgentWithDelivery(input)
  const packet = (await owner.store.readMetadata(input.agentSessionId))!.initialInput!
  expect(owner.started[0].args).toContain(packet.prompt)
  const current = await replay(kind, packet.prompt)
  expect(current.body).toBe(body)
  const guide = current.declaredContexts![0]!.raw
  expect(guide).not.toContain('The user request follows.')
  expect(guide).not.toContain('No request yet.')
  expect(guide).not.toContain('partially restored backup')
  expect(guide).toContain('"$AGENTMUX_CLI" whoami')
  expect(guide.split('whoami')).toHaveLength(2)
  expect(guide).toContain('amux:follow-ups')
  expect(guide).not.toContain(body)
  // Both routes must carry exactly the same handshake. Only a peer start has a creator note.
  const shared = composeAgentLaunchPrompt(body, true, undefined, [], undefined, true).systemContext
  if (kind === 'a2a') {
    const note = agentSpawnContext(result.creation.createdBy!)
    expect(packet.message.systemContext?.replace('\n\n' + note, '')).toBe(shared)
    expect(packet.message.authorAgentSessionId).toBe('source')
    expect(packet.message.authorHuman).toBeUndefined()
    expect(guide).toContain('AgentMux Session source, Run run-source')
    expect(result.creation.initialMessageId).toBeTruthy()
    expect(current).toMatchObject({ declaredAgentSessionId: 'source', declaredMessageId: result.creation.initialMessageId })
    expect(current.reminder?.text).toContain('message --skill')
  } else {
    expect(packet.message).toMatchObject({ authorHuman: true, userContent: body, systemContext: shared })
    expect(current.declaredHumanMessageId).toBe(initialHumanMessageId(input.agentSessionId, packet.lifecycleOperationId))
    expect(current.declaredAgentSessionId).toBeNull()
  }
  expect((await owner.client.createAgentWithDelivery(input)).session.run).toEqual(result.session.run)
  expect(owner.started).toHaveLength(1)
  expect((await owner.store.readMetadata(input.agentSessionId))!.initialInput).toEqual(packet)
})

it('round trips a fresh scheduled resume through both records of the native carrier', async () => {
  const body = '  按原计划继续。\r\n<amux>原文</amux> '
  const packet = composeAgentResumePrompt(body, formatAmuxTriggerNote('calendar', 'Schedule <original> & scope'))
  const parsed = await replay('h2a', packet.text)
  expect(parsed).toMatchObject({ declaredTrigger: 'calendar', body: '\n\n' + body })
  expect(parsed.declaredHumanMessageId).toBeUndefined()
  expect(parsed.declaredContexts![0]!.raw).toContain('Schedule &lt;original&gt; &amp; scope')
})
