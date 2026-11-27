import { open, type FileHandle } from 'node:fs/promises'
import { nativeDataGeneration } from '../src/native-file-clone.js'
import { afterEach, expect, it, vi } from 'vitest'
import { consumeConversationWindowPage, CONVERSATION_MAX_READ_BYTES } from '../src/conversation-changes.js'
import { conversationRevision } from '../src/conversation-stream.js'
import { jsonl, nativeHistoryFixture } from './fixtures/native-history-session.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'

const rowCount = 12
const ids = Array.from({ length: rowCount }, (_, index) => 'step-' + index)
const input = (id: string) => id + ' 中🙂 " \\ \n'.repeat(70)
const source = (provider: 'claude' | 'codex', root: string) => jsonl([
  ...(provider === 'codex' ? [{ type: 'session_meta', payload: { id: 'native-main', cwd: root } }] : []),
  ...ids.map(id => provider === 'claude' ? { sessionId: 'native-main', type: 'assistant', uuid: id,
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'shell', input: { value: input(id) } }] } }
    : { type: 'response_item', payload: { type: 'function_call', id, name: 'shell', call_id: id, arguments: input(id) } })
])
afterEach(() => { vi.restoreAllMocks() })

async function traceFile(path: string) {
  const file = await open(path), identity = await file.stat(), proto = Object.getPrototypeOf(file)
  await file.close()
  const matches = new WeakMap<FileHandle, boolean>()
  const read = proto.read
  const calls: Array<{ position: number; bytes: number }> = []
  vi.spyOn(proto, 'read').mockImplementation(async function (this: FileHandle, ...args: unknown[]) {
    let match = matches.get(this)
    if (match === undefined) {
      const stat = await this.stat()
      match = stat.ino === identity.ino && stat.dev === identity.dev
      matches.set(this, match)
    }
    const result = await Reflect.apply(read, this, args) as { bytesRead: number }
    if (match && typeof args[3] === 'number') calls.push({ position: args[3], bytes: result.bytesRead })
    return result
  })
  return calls
}

function inspect(page: Parameters<typeof consumeConversationWindowPage>[0]) {
  const result = consumeConversationWindowPage(page)
  if (result.kind !== 'complete') throw Error('Expected a complete fixture conversation window')
  return result.snapshot.units.flatMap(unit => unit.records)
}

it.each(['claude', 'codex'] as const)('measures original %s reads on SDK history, changes, and exact process disclosure', async provider => {
  const f = await nativeHistoryFixture(provider, root => source(provider, root))
  try {
    const probe = await open(f.path)
    let confirmed = false
    try { confirmed = nativeDataGeneration(probe) !== undefined }
    catch { /* Writable filesystems can lack a qualified data generation. */ }
    finally { await probe.close() }
    const trace = await traceFile(f.path), src = f.before.native
    const physicalRows = new Map<number, number>()
    let start = 0
    for (let at = 0; at < src.length; at++) if (src[at] === 10) { physicalRows.set(start, at - start); start = at + 1 }
    function measure() {
      const calls = trace.splice(0)
      expect(calls.length).toBeGreaterThan(0)
      return { calls: calls.length, bytes: calls.reduce((n, r) => n + r.bytes, 0),
        rowReads: calls.filter(r => physicalRows.get(r.position) === r.bytes).length }
    }
    const { agentSessionId } = f.session, ref = { hostId: 'local', agentSessionId }
    const options = { ...ref, limit: 50, maxBytes: CONVERSATION_MAX_READ_BYTES, processDetails: 'deferred' as const }
    const opening = await settledConversationOpening(query => f.client.readAgentConversation(query), options)
    const openingCost = measure(), headers = inspect(opening)
    expect(headers).toHaveLength(rowCount)
    expect(headers.every(r => r.original.kind === 'deferred')).toBe(true)
    const normal = await f.client.sessionHistoryPage(agentSessionId, { limit: rowCount })
    const historyCost = measure()
    const original = normal.items.map(item => [item.id, conversationRevision(item)])
    expect(headers.map(r => [r.reference?.source.recordId, r.revision])).toEqual(original.reverse())
    const checkpoint = await f.client.conversationCheckpoint({ ...ref, nativePosition: 'beginning' })
    trace.length = 0
    const changed = await f.client.readConversationChanges({ ...options, checkpoint: checkpoint.checkpoint })
    const changesCost = measure(), changedRecords = inspect(changed)
    expect(changedRecords.map(r => [r.reference?.source.recordId, r.revision])).toEqual(original)
    const head = headers.at(-1)!
    const exact = await f.client.readAgentConversation({ ...ref, anchor: { record: head.reference!, revision: head.revision, frontier: opening.window.checkpoint } })
    const exactCost = measure(), [selected] = inspect(exact)
    expect(selected?.original.kind).toBe('native')
    expect(selected?.revision).toBe(head.revision)
    if (selected?.original.kind !== 'native') throw Error('Missing exact native version')
    expect(selected.original.item).toEqual(normal.items[0])
    const tool = selected.original.item.contentParts[0]
    expect(tool?.kind).toBe('tool-call')
    if (tool?.kind !== 'tool-call') throw Error('Missing exact tool input')
    expect(provider === 'claude' ? JSON.parse(tool.input).value : tool.input).toBe(input('step-0'))
    console.info(provider, JSON.stringify({ confirmed, sourceBytes: src.length, opening: openingCost, history: historyCost, changes: changesCost, exact: exactCost }))
    // These cold fixtures each fit a delimiter block. The Codex opener also reads the
    // original format header. Fingerprints and forward physical digests still read source bytes.
    if (!confirmed) {
      expect(openingCost.rowReads).toBeGreaterThanOrEqual(rowCount)
      expect(historyCost.rowReads).toBeGreaterThanOrEqual(rowCount)
      return
    }
    const openingPasses = provider === 'claude' ? 2 : 3
    expect(openingCost.bytes).toBeGreaterThanOrEqual(src.length)
    expect(openingCost.bytes).toBeLessThanOrEqual(openingPasses * src.length + 6 * 1024)
    expect(historyCost.bytes).toBeLessThanOrEqual(openingPasses * src.length + 6 * 1024)
    expect(openingCost.calls).toBeLessThanOrEqual(4 * rowCount)
    expect(changesCost.bytes).toBeLessThanOrEqual(2 * src.length + 6 * 1024)
    expect(changesCost.calls).toBeLessThanOrEqual(5 * rowCount + 4)
    expect(exactCost.bytes).toBeLessThanOrEqual((openingPasses - 1) * src.length + 6 * 1024)
    expect(historyCost.rowReads).toBe(0)
    expect(openingCost.rowReads).toBe(0)
    expect(changesCost.rowReads).toBeLessThanOrEqual(rowCount)
  } finally { await f.close() }
})
