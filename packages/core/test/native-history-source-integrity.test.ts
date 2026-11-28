import { createHash } from 'node:crypto'
import { appendFile, mkdtemp, open, rename, rm, truncate, writeFile, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { nativeHistoryFixture, jsonl } from './fixtures/native-history-session.js'
import { readSessionHistoryTextResource } from '../src/session-history-content.js'
import { nativeStringChunks } from '../src/native-history-source.js'

const trace = vi.hoisted(() => ({ path: '', opened: [] as FileHandle[] }))
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, open: async (...args: Parameters<typeof fs.open>) => {
    const file = await fs.open(...args)
    if (args[0] === trace.path) trace.opened.push(file)
    return file
  } }
})

const fixtures: Awaited<ReturnType<typeof nativeHistoryFixture>>[] = []
afterEach(async () => {
  trace.path = ''; trace.opened.length = 0
  for (const fixture of fixtures.splice(0)) await fixture.close()
})
const body = 'original '.repeat(300_000)
async function fixture() {
  const f = await nativeHistoryFixture('claude', jsonl([{ sessionId: 'native-main', uuid: 'original', type: 'user', message: { content: body } }]))
  fixtures.push(f)
  const page = await f.client.sessionHistoryPage(f.session.agentSessionId, { limit: 1 })
  const part = page.items[0]!.contentParts[0]!
  if (part.kind !== 'resource' || part.resourceType !== 'text') throw new Error('Expected signed original content')
  const request = { source: page.source, recordId: 'original', partIndex: 0, expectedReference: part.reference }
  return { f, part, request }
}

it('rejects a same-inode same-size middle rewrite before returning that block', async () => {
  const { f, part, request } = await fixture()
  const encoded = part.reference.slice('amux-native-content:'.length).split('.')[0]!
  const reference = JSON.parse(Buffer.from(encoded, 'base64url').toString())
  const ranges = reference.segments.filter((segment: { literal?: string }) => segment.literal === undefined)
  const target = ranges[Math.floor(ranges.length / 2)]
  let offsetBytes = 0
  for (const segment of reference.segments) {
    if (segment === target) break
    offsetBytes += 'literal' in segment ? Buffer.byteLength(segment.literal) : segment.byteLength
  }
  const file = await open(f.path, 'r+')
  const before = await file.stat()
  try { await file.write(Buffer.from('X'), 0, 1, target.start + 10) } finally { await file.close() }
  const current = await open(f.path, 'r')
  try {
    const after = await current.stat()
    expect(after.ino).toBe(before.ino); expect(after.size).toBe(before.size)
  } finally { await current.close() }
  await expect(f.client.sessionHistoryResource(f.session.agentSessionId, { ...request, offsetBytes, maxBytes: 128 * 1024 }))
    .rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})

it('allows a legitimate append while original content and block digests stay unchanged', async () => {
  const { f, part, request } = await fixture()
  await appendFile(f.path, jsonl([{ sessionId: 'native-main', uuid: 'later', type: 'assistant', message: { content: 'later answer' } }]))
  expect(await readSessionHistoryTextResource(part, 0, request,
    input => f.client.sessionHistoryResource(f.session.agentSessionId, input))).toEqual({ kind: 'text', text: body, contentEligibility: 'unconfirmed' })
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})

it('verifies both original blocks that contribute a Base64 boundary quartet', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  const f = await nativeHistoryFixture('droid', jsonl([{ type: 'session_start', id },
    { type: 'message', id: 'document', message: { role: 'user', content: [
      { type: 'document', source: { type: 'text', data: body } }
    ] } }]), { nativeSessionId: id })
  fixtures.push(f)
  const page = await f.client.sessionHistoryPage(f.session.agentSessionId, { limit: 1 })
  const part = page.items[0]!.contentParts[1]!
  if (part.kind !== 'resource' || part.resourceType !== 'text') throw new Error('Expected original document content')
  const reference = JSON.parse(Buffer.from(part.reference.slice('amux-native-content:'.length).split('.')[0]!, 'base64url').toString())
  const target = reference.segments.find((segment: { literal?: string; sourceBlocks?: unknown[] }) => segment.sourceBlocks?.length === 2)
  expect(target).toBeDefined()
  let offsetBytes = 0
  for (const segment of reference.segments) {
    if (segment === target) break
    offsetBytes += 'literal' in segment ? Buffer.byteLength(segment.literal) : segment.byteLength
  }
  const file = await open(f.path, 'r+')
  try { await file.write(Buffer.from('X'), 0, 1, target.sourceBlocks[0].start + 10) } finally { await file.close() }
  await expect(f.client.sessionHistoryResource(f.session.agentSessionId, {
    source: page.source, recordId: 'document', partIndex: 1, expectedReference: part.reference, offsetBytes, maxBytes: 4
  })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})

it('opens a multi-megabyte Codex tool result only for its page and contiguous content', async () => {
  const output = '字'.repeat(1024 * 1024)
  const f = await nativeHistoryFixture('codex', root => jsonl([
    { type: 'session_meta', payload: { id: 'native-main', cwd: root } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'original-tool', output } }
  ]))
  fixtures.push(f)
  trace.path = f.path
  const page = await f.client.sessionHistoryPage(f.session.agentSessionId, { limit: 1 })
  expect(trace.opened.map(file => file.fd)).toEqual([-1, -1])
  const item = page.items[0]!, part = item.contentParts[0]!
  if (part.kind !== 'resource' || part.resourceType !== 'text') throw new Error('Expected a reference to the original tool result')
  const expected = Buffer.from(JSON.stringify({ kind: 'tool-result', output, callId: 'original-tool', contentEligibility: 'public' }))
  const resource = await f.client.sessionHistoryResource(f.session.agentSessionId, { source: page.source,
    recordId: item.id, partIndex: 0, expectedReference: part.reference, maxBytes: 64 })
  expect(resource.result).toMatchObject({ status: 'fragment',
    dataBase64: expected.subarray(0, 64).toString('base64'), sha256: createHash('sha256').update(expected).digest('hex') })
  expect((await f.bytes()).native.equals(f.before.native)).toBe(true)
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})

it.each(['replacement', 'truncation', 'boundary rewrite', 'cancellation', 'early return'] as const)(
  'releases an exact open stream after %s', async action => {
    const root = await mkdtemp(join(tmpdir(), 'native-stream-'))
    const path = join(root, 'stream.jsonl'), raw = Buffer.from('"' + 'x'.repeat(160 * 1024) + '"')
    const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
    const cancelled = new AbortController()
    try {
      await writeFile(path, raw)
      const original = await open(path, 'r'), { dev, ino } = await original.stat()
      await original.close()
      trace.path = path
      const stream = nativeStringChunks({ path, dev, ino, cut: raw.length, start: 1, end: raw.length - 1,
        head: digest(raw.subarray(0, 128)), tail: digest(raw.subarray(-128)) }, cancelled.signal)
      try {
        expect((await stream.next()).value?.text.length).toBe(64 * 1024)
        expect(trace.opened[0]?.fd).toBeGreaterThanOrEqual(0)
        if (action === 'replacement') {
          await rename(path, path + '.original')
          await writeFile(path, raw)
        } else if (action === 'truncation') await truncate(path, raw.length - 1)
        else if (action === 'boundary rewrite') {
          const writer = await open(path, 'r+')
          try { await writer.write(Buffer.from('y'), 0, 1, 42) } finally { await writer.close() }
        } else if (action === 'cancellation') cancelled.abort(new Error('reading cancelled'))

        if (action === 'early return') await stream.return(undefined)
        else if (action === 'cancellation') await expect(stream.next()).rejects.toThrow('reading cancelled')
        else await expect(stream.next()).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
        expect(trace.opened.every(file => file.fd === -1)).toBe(true)
      } finally { await stream.return(undefined) }
    } finally { await rm(root, { recursive: true, force: true }) }
  }
)
