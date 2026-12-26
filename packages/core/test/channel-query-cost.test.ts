import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { ObjectCliProbe } from './helpers/object-cli-rpc.js'
import { expect, it, vi } from 'vitest'
import { codexTurnTiming } from '../../providers/src/codex/turn-timing.js'
import { parseTurnTiming } from '../src/turn-timing.js'
import { messageInputWireMatches, prepareMessageInputRepresentation, renderMessageInputRepresentation } from '../src/agent-message-input.js'
import type { AgentMuxMessageEnvelope } from '../src/agent-message-envelope.js'
import { fixtureEpoch } from './helpers/fixture-values.js'

const base = fixtureEpoch(100)
const actor = { application: { domain: 'chat.example', appId: 'original-app' }, idType: 'open_id', userId: 'sender' }
const envelope: AgentMuxMessageEnvelope = {
  schema: 'agentmux.a2a.v1', messageId: 'original-mid', operationId: 'original-operation', createdAt: base,
  sender: { kind: 'external', connectionId: 'connection', actor, externalConversationId: 'conversation',
    externalMessageId: 'platform-mid', bindingId: 'original-binding', bindingRevision: 1, grantId: 'grant', grantRevision: 1 },
  recipient: { kind: 'agent-session', agentSessionId: 'recipient' }, threadId: 'thread', correlationId: 'correlation',
  replyTo: null, workspaceId: null, senderSessionId: null, senderRunId: null, recipientSessionId: 'recipient', recipientRunId: 'run',
  channelProfile: { actor, state: 'unavailable', profile: { name: 'Original sender', observedAt: base },
    freshness: 'stale', checkedAt: base, reason: 'source-unconfirmed' },
  body: 'Original user request'
}
const direct = (body: string) => prepareMessageInputRepresentation({ ...envelope, body }, 'direct',
  { ingressId: 'original', route: 'original-owner' })

it('delivers the available facts and the one-shot private route without a preliminary read or a new grant', ({ task }) => {
  const { representation, promptWire } = direct(envelope.body)
  expect(messageInputWireMatches(envelope, { representation, promptWire })).toBe(true)
  expect(promptWire).toContain('message-id="platform-mid"')
  expect(promptWire).toContain('name="Original sender"')
  expect(promptWire).toContain('unavailable/stale/source-unconfirmed')
  expect(promptWire).toContain('Quote: absent')
  expect(promptWire).not.toContain('original-binding')
  expect(promptWire).toContain('connection reply --source original-mid --operation-id ID --text TEXT --wait-ms 3000')
  expect(promptWire).toContain('report the current state now unless asked to wait')
  const inline = { bodyCopies: promptWire.split(envelope.body).length - 1,
    requiredFieldReads: Number(representation.body === 'reference') + Number(representation.quote === 'reference'),
    bytes: Buffer.byteLength(promptWire) }
  expect(inline.bodyCopies).toBe(1)
  expect(inline.requiredFieldReads).toBe(0)
  expect(inline.bytes).toBeLessThan(2048)
  const large = direct('文'.repeat(20000))
  expect(large.representation.body).toBe('reference')
  expect(large.promptWire).toContain('Read it before acting.')
  expect(large.promptWire).toContain('message read --message-id original-mid --field FIELD')
  expect(large.promptWire).not.toContain('Use the supplied channel header')
  // The optional hint must yield to the original inline request at the byte limit.
  const edge = direct('x'.repeat(16384 - inline.bytes + envelope.body.length + 1))
  expect(edge.representation.body).toBe('inline')
  expect(Buffer.byteLength(edge.promptWire)).toBeLessThanOrEqual(16384)
  expect(renderMessageInputRepresentation(envelope, representation)).toBe(promptWire)
  const frozen = { ...representation, reminder: 'Use amux connection reply --source original-mid --operation-id ID --text TEXT.' }
  const oldWire = renderMessageInputRepresentation(envelope, frozen)
  expect(oldWire).not.toContain('--wait-ms')
  expect(messageInputWireMatches(envelope, { representation: frozen, promptWire: oldWire })).toBe(true)
  Object.assign(task.meta, { benchmark: { inline } })
})

type Row = Record<string, unknown>
const thread = 'thread'
const record = (offset: number, type: string, payload: object): Row => ({
  timestamp: new Date(base + offset).toISOString(), type, payload
})
const start = (at: number, turn_id: string) => record(at, 'event_msg', { type: 'task_started', turn_id })
const usage = (at: number, turn_id: string, response_id: string) => record(at, 'token_usage_record',
  { thread_id: thread, turn_id, response_id, usage: { output_tokens: 4 } })
async function timings(rows: Row[], limit: number) {
  const clock = vi.fn(() => undefined)
  async function* reverse() { yield* rows.toReversed() }
  const report = await codexTurnTiming(reverse(), { nativeSessionId: thread, usage: { sessionId: thread, firstOrdinal: undefined } },
    { limit, env: {}, signal: new AbortController().signal }, clock)
  return { ...parseTurnTiming(report, limit), lookups: clock.mock.calls.length }
}

// Three incident shapes with relative times only. Synthetic native calls expose
// each lookup separately. Never infer subcommands by parsing arbitrary scripts.
const traces = [
  { gaps: [4219,4384,3393,2910,3543,5816,4578,3353,5862,5531,4122,2738,4180,3846,8378],
    tools: [1162,1552,1120,902,804,599,1372,1632,544,1339,3056,3163,1667,2290],
    facts: [['message','guide'],['message','guide'],['message','guide'],['guide'],[],[],[],[],[],['status'],[],[],['status']],
    expected: [66853,21202,6] },
  { gaps: [4273,2898,2465,3128,2988,5747], tools: [731,841,569,3203,521],
    facts: [['guide'],['guide'],['list'],[],['list']], expected: [21499,5865,2] },
  { gaps: [8327,3320,5285,3562,6464], tools: [1677,3080,597,1148],
    facts: [['status'],[],['status']], expected: [26958,6502,1] }
]
it('keeps query multiplicity and elapsed time distinct for overlapping calls and tail reads', async ({ task }) => {
  const benchmark: Record<string, object> = {}
  for (const { gaps, tools, facts, expected } of traces) {
    const rows = [start(0, 'original')]
    let at = 0
    for (const [i, gap] of gaps.entries()) {
      at += gap
      const queries = facts[i]?.length ? facts[i]! : ['distinct-' + i]
      for (const query of queries) rows.push(record(at, 'response_item',
        { type: 'function_call', call_id: i + query, name: 'lookup', arguments: JSON.stringify({ query }) }))
      rows.push(usage(at, 'original', 'response-' + i))
      if (i < tools.length) {
        at += tools[i]!
        for (const query of queries) rows.push(record(at, 'response_item', { type: 'function_call_output', call_id: i + query }))
      }
    }
    const { responses, lookups } = await timings(rows, 30)
    const toolMs = responses.reduce((sum, row) => sum + (row.toolWallMs ?? 0), 0)
    // The controlled writer records usage precisely at each call, including the last uncompleted send.
    const gapsMs = responses.at(-1)!.reportedAt - base - toolMs
    const repeats = responses.reduce((sum, row) => sum + row.repeatedToolCalls!, 0)
    expect([gapsMs, toolMs, repeats]).toEqual(expected)
    expect(lookups).toBe(gaps.length)
    expect(responses).toHaveLength(gaps.length)
    const suffix = await timings(rows, 3)
    expect(suffix.responses).toEqual(responses.slice(-3))
    expect(suffix.lookups).toBe(3)
    expect(suffix.truncated).toBe(true)
    benchmark['front-' + tools.length] = { responses: responses.length, gapsMs, toolMs, repeats, lookups, tailLookups: suffix.lookups }
  }
  Object.assign(task.meta, { benchmark })
})

it('compares exact native inputs within one turn, without interpreting or publishing them', async () => {
  const rows = [start(0, 'first')]
  for (let i = 1; i <= 6; i++) {
    if (i === 6) rows.push(start(59, 'second'))
    const call_id = 'tool-' + i
    rows.push(record(i * 10, 'response_item', { type: 'custom_tool_call', call_id, name: i === 4 ? 'different' : 'reader',
      namespace: i === 3 ? 'other' : 'one', input: i === 2 ? 'private-value ' : 'private-value' }),
      usage(i * 10 + 1, i === 6 ? 'second' : 'first', call_id))
  }
  const all = await timings(rows, 6)
  expect(all.responses.map(r => r.repeatedToolCalls)).toEqual([0,0,0,0,1,0])
  expect(JSON.stringify(all)).not.toContain('private-value')
  expect((await timings(rows, 2)).responses).toEqual(all.responses.slice(-2))
  for (const missing of [{ name: undefined }, { input: undefined }]) {
    const partial = rows.with(1, record(10, 'response_item', { type: 'custom_tool_call', call_id: 'tool-1',
      name: 'reader', input: 'private-value', ...missing }))
    expect((await timings(partial, 2)).responses.map(r => r.repeatedToolCalls)).toEqual([undefined, 0])
  }
  for (const repeatedToolCalls of [1, 2, -1, 0.5]) {
    expect(() => parseTurnTiming({ truncated: false, responses: [{ ...all.responses[0], repeatedToolCalls }] }, 1)).toThrow()
  }
})


// Exercise the shipped recipe, including shell argument boundaries, actual CLI
// serialization and the number of requests that reach the original reader.
it('projects all channel facts in one read and never reuses that read for a later decision', async ({ task }) => {
  let source = envelope
  const probe = new ObjectCliProbe(request => {
    if (request.params.messageId === 'denied') throw Object.assign(new Error('Denied'), { code: 'MESSAGE_PARTICIPANT_MISMATCH' })
    return { hostId: 'local', message: { sequence: 1, inputOrigin: null,
      delivery: { state: 'queued', at: base }, envelope: source } }
  })
  await probe.start()
  try {
    const guide = await probe.run(['connection', '--skill'])
    expect(guide.code, guide.stderr).toBe(0)
    const recipe = /~~~sh\n([\s\S]+?)\n~~~/u.exec(guide.stdout)?.[1]
    if (!recipe) throw new Error('Missing runnable channel guide')
    const run = (mid: string) => promisify(execFile)('/bin/sh', ['-c',
      'amux() { "$NODE" "$CLI" --endpoint "$ENDPOINT" "$@"; }\n' + recipe], {
      env: probe.environment({ mid, CLI: fileURLToPath(new URL('../bin/amux', import.meta.url)),
        NODE: process.execPath, ENDPOINT: 'unix:' + probe.socketPath }), timeout: 15000
    })
    const first = JSON.parse((await run(envelope.messageId)).stdout)
    expect(first).toEqual({ application: actor.application, chat: 'conversation',
      message: 'platform-mid', profile: 'stale', hasQuote: false })
    const reads = probe.requests.length
    expect(reads).toBe(1)
    if (envelope.sender.kind !== 'external') throw new Error('Invalid fixture')
    const otherActor = { ...actor, application: { ...actor.application, appId: 'other-app' } }
    source = { ...envelope, messageId: 'second-mid', channelProfile: { ...envelope.channelProfile!, actor: otherActor },
      sender: { ...envelope.sender, externalConversationId: 'other-chat', actor: otherActor } }
    const other = JSON.parse((await run(source.messageId)).stdout)
    expect(other).toMatchObject({ application: { appId: 'other-app' }, chat: 'other-chat' })
    await expect(run('wrong-mid')).rejects.toMatchObject({ stdout: '' })
    await expect(run('denied')).rejects.toMatchObject({ stdout: '' })
    expect(probe.requests.map(r => [r.method, r.params.messageId])).toEqual(
      [envelope.messageId, source.messageId, 'wrong-mid', 'denied'].map(mid => ['message.read', mid]))
    Object.assign(task.meta, { benchmark: { script: { reads, projections: Object.keys(first).length } } })
  } finally { await probe.stop() }
}, 30000)
