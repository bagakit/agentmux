import * as fs from 'node:fs'
import { appendFile, link, mkdir, mkdtemp, rename, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { reportDecodeTiming } from '../src/decode-timing.js'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMachineOutputReader } from '../src/machine-output.js'
import { NativeJsonlHistoryReader } from '../src/native-jsonl-history-reader.js'
import { SESSION_HISTORY_TIMEOUT_MS } from '../src/session-history.js'
import { fixtureEpoch } from './helpers/fixture-values.js'

vi.mock('node:fs', async original => {
  const native = await original<typeof import('node:fs')>()
  return { ...native, watch: vi.fn(native.watch) }
})

const now = fixtureEpoch(20000)
const jsonl = (...rows: object[]) => rows.map(row => JSON.stringify(row) + '\n').join('')
const stamp = (ms: number) => new Date(now + ms).toISOString()
const header = (id: string, extra = {}) => ({ type: 'session_meta', payload: { id, ...extra } })
const response = (ms: number, id: string, count: number, extra = {}) => ({
  type: 'token_usage_record', timestamp: stamp(ms),
  payload: { response_id: id, usage: { output_tokens: count }, turn_token_usage: { output_tokens: count + 99 }, ...extra }
})
const legacy = (ms: number, output: number) => ({ type: 'event_msg', timestamp: stamp(ms),
  payload: { type: 'token_count', info: { total_token_usage: { output_tokens: output }, last_token_usage: { output_tokens: 900 } } } })
const assistant = (ms: number, id: string, output: number, extra = {}) => ({
  type: 'assistant', timestamp: stamp(ms), sessionId: 'local', isSidechain: false, ...extra,
  message: { id, usage: { output_tokens: output, input_tokens: 300 }, content: 'private message' }
})

let root: string, codex: string, claude: string, lease: AbortController, sample: ReturnType<typeof createMachineOutputReader>
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'machine-output-'))
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', root)
  vi.stubEnv('CODEX_HOME', root)
  vi.stubEnv('CLAUDE_CONFIG_DIR', root)
  vi.spyOn(Date, 'now').mockReturnValue(now)
  codex = join(root, 'sessions')
  claude = join(root, 'projects', 'private-project')
  for (const dir of [codex, claude]) await mkdir(dir, { recursive: true })
  lease = new AbortController()
  sample = createMachineOutputReader()
})
afterEach(async () => {
  lease.abort()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('counts external responses once across both native trees, including only the original child interval', async () => {
  const inherited = { thread_id: 'child', session_id: 'parent' }
  const side = join(claude, 'local', 'subagents')
  await mkdir(side, { recursive: true })
  await writeFile(join(side, 'agent-nested.jsonl'), jsonl(assistant(-100, 'nested', 5, { isSidechain: true, agentId: 'nested' })))
  await writeFile(join(claude, 'local.jsonl'), jsonl(assistant(-300000, 'excluded', 500), assistant(-299999, 'a', 2),
    assistant(-11000, 'b', 8), assistant(-10000, 'b', 9), assistant(-9000, 'b', 9), assistant(-1, 's', 200, { isSynthetic: true })))
  await writeFile(join(codex, 'rollout-active.jsonl'), jsonl(header('parent'), legacy(-3000, 250), legacy(-2000, 265),
    response(-1000, 'primary', 10), response(0, 'primary', 10)))
  await writeFile(join(codex, 'rollout-fork.jsonl'), jsonl(header('child', { session_id: 'parent', subagent_history_start_ordinal: 2 }),
    { ...response(-2000, 'old', 100, inherited), ordinal: 1 }, { ...response(0, 'new', 3, inherited), ordinal: 2 }))
  const result = await sample(lease.signal)
  expect(result).toEqual({ observedAt: now, windowMs: 300000, outputTokens: 29, reports: 5, activeSessions: 4, sources: 4,
    partial: false, providers: ['claude', 'codex'], samples: Array.from({ length: 30 }, (_, i) => ({
      at: now - (29 - i) * 10000, reports: i === 0 ? 1 : i === 29 ? 4 : 0, outputTokens: i === 0 ? 2 : i === 29 ? 27 : 0 })) })
})

it('requires a matching native origin and exact response, preserving healthy coverage on a bad sibling', async () => {
  await writeFile(join(codex, 'rollout-wrong.jsonl'), jsonl(header('thread', { session_id: 'session' }),
    response(0, 'other', 900, { thread_id: 'other', session_id: 'session' }), response(0, 'unknown', 900)))
  const main = join(claude, 'local.jsonl')
  await writeFile(main, jsonl(assistant(-100, 'good', 4), assistant(-10, 'no-count', -1),
    assistant(0, 'moved', 333, { sessionId: 'another' })))
  await symlink(main, join(claude, 'alias.jsonl'))
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 4, sources: 1, activeSessions: 1, partial: true })
})

it('keeps legacy counter baselines separate from response evidence across resets, idle readings and large gaps', async () => {
  const path = join(codex, 'rollout-counter.jsonl')
  await writeFile(path, jsonl(header('counter'), legacy(-250000, 810)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 0, outputTokens: 0 })
  await appendFile(path, jsonl(legacy(-240000, 810)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 1, activeSessions: 0, outputTokens: 0, partial: false })
  await appendFile(path, jsonl(legacy(-230000, 817), legacy(-220000, 3), legacy(-210000, 5)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 1, activeSessions: 1, outputTokens: 9, partial: true })
  vi.mocked(Date.now).mockReturnValue(now + 130000)
  await appendFile(path, jsonl(legacy(130000, 1200)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 0, outputTokens: 0, partial: true })
})

it('ignores last-response echoes but breaks a cumulative interval on an explicit bad count', async () => {
  const path = join(codex, 'rollout-echo.jsonl')
  const echo = { type: 'event_msg', timestamp: stamp(-4000),
    payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 20, output_tokens: 900 } } } }
  await writeFile(path, jsonl(header('counter'), legacy(-5000, 10), echo, legacy(-3000, 17)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 7, reports: 1, partial: false })
  await appendFile(path, jsonl(legacy(-2000, -1), legacy(-1000, 1000), legacy(0, 1003)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 10, reports: 2, partial: true })
})

it('preserves a live counter across oversized tool output containing terminal escapes and quoted receipts', async () => {
  const path = join(codex, 'rollout-tool.jsonl')
  const reads = vi.spyOn(NativeJsonlHistoryReader, 'open')
  await writeFile(path, jsonl(header('counter'), legacy(-3000, 1)))
  await sample(lease.signal)
  const output = 'x'.repeat(5 * 1024 * 1024) + '\u001b[0m token_count ' + JSON.stringify(response(-2000, 'copy', 800))
  const append = jsonl({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'one', output } },
    legacy(-1000, 3001))
  await appendFile(path, append)
  const warm = await sample(lease.signal)
  expect(warm).toMatchObject({ outputTokens: 3000, reports: 1, sources: 1, partial: false })
  expect(reads.mock.calls[1]![1]!.bytesRead).toBeLessThan(Buffer.byteLength(append) + 4096)
  const cold = new AbortController()
  try { expect(await sample(cold.signal)).toEqual(warm) }
  finally { cold.abort() }
})

it('only commits complete appends, reopens replacement files and releases every directory lease', async () => {
  const path = join(codex, 'rollout-live.jsonl'), other = join(root, 'replacement')
  await writeFile(path, jsonl(header('source'), response(-2000, 'a', 10)) + jsonl(response(-1000, 'b', 8)).slice(0, -1))
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 1, outputTokens: 10 })
  await appendFile(path, '\n')
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 18 })
  await writeFile(other, jsonl(header('other'), response(0, 'c', 12)))
  await rename(other, path)
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 1, outputTokens: 12, partial: true })
  lease.abort()
  await expect(sample(lease.signal)).rejects.toMatchObject({ name: 'AbortError' })
  lease = new AbortController()
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 12, partial: false })
})

it('never counts one native source twice through multiple aliases', async () => {
  const path = join(codex, 'rollout-original.jsonl')
  await writeFile(path, jsonl(header('thread'), response(0, 'a', 7)))
  const reads = vi.spyOn(NativeJsonlHistoryReader, 'open')
  await link(path, join(codex, 'rollout-mirror.jsonl'))
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 7, sources: 1, activeSessions: 1 })
  expect(reads).toHaveBeenCalledTimes(1)
})

it.each([0, 48])('bounds bootstrap and append reads beside %i unrelated transcripts', async count => {
  const path = join(codex, 'rollout-live.jsonl')
  const inactive = Array.from({ length: count }, (_, n) => join(codex, 'rollout-idle-' + n + '.jsonl'))
  await Promise.all(inactive.map(async file => {
    await writeFile(file, jsonl(header(file), response(-300001, 'old', 400)))
    await utimes(file, new Date(now - 400000), new Date(now - 400000))
  }))
  await writeFile(path, jsonl(header('active'), { type: 'unrelated', content: 'x'.repeat(8 * 1024 * 1024) },
    response(-300001, 'old', 12345), response(-100, 'a', 4)))
  const reads = vi.spyOn(NativeJsonlHistoryReader, 'open')
  const [a, b] = await Promise.all([sample(lease.signal), sample(lease.signal)])
  expect(a).toEqual(b)
  expect(a).toMatchObject({ outputTokens: 4, partial: false })
  expect(reads).toHaveBeenCalledTimes(1)
  expect(reads.mock.calls[0]![1]!.bytesRead).toBeLessThan(1024 * 1024)
  await sample(lease.signal)
  expect(reads).toHaveBeenCalledTimes(1)
  await appendFile(path, jsonl(response(0, 'b', 8)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 12 })
  expect(reads).toHaveBeenCalledTimes(2)
  expect(reads.mock.calls[1]![1]!.bytesRead).toBeLessThan(4096)
})

it('discovers a resumed older directory through the live lease without rescanning its neighbors', async () => {
  const nested = join(codex, 'previous-period')
  await mkdir(nested)
  const path = join(nested, 'rollout-resumed.jsonl')
  await writeFile(path, jsonl(header('older'), response(-400000, 'old', 400)))
  await utimes(path, new Date(now - 400000), new Date(now - 400000))
  const reads = vi.spyOn(NativeJsonlHistoryReader, 'open')
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 0 })
  expect(reads).not.toHaveBeenCalled()
  await appendFile(path, jsonl(response(0, 'new', 6)))
  await vi.waitFor(async () => {
    await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 1, outputTokens: 6 })
  }, { timeout: 3000 })
  expect(reads).toHaveBeenCalledTimes(1)
})

it('finds resumed threads through the native activity index when an open writer sends no notification', async () => {
  const db = new DatabaseSync(join(root, 'state_5.sqlite'))
  const reads = vi.spyOn(NativeJsonlHistoryReader, 'open')
  try {
    db.exec('CREATE TABLE threads (rollout_path TEXT, updated_at_ms INTEGER)')
    const index = db.prepare('INSERT INTO threads VALUES (?, ?)')
    const watchers = vi.mocked(fs.watch).mockClear()
    await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 0, partial: true })
    for (const watcher of watchers.mock.results) {
      if (watcher.type === 'return') watcher.value.removeAllListeners('change')
    }

    const path = join(codex, 'rollout-resumed.jsonl')
    const outside = join(root, 'rollout-outside.jsonl')
    await writeFile(outside, jsonl(header('outside'), response(0, 'foreign', 300)))
    await writeFile(path, jsonl(header('own'), response(-100, 'measured', 7)))
    index.run(outside, now)
    index.run(path, now - 100)
    // Without the index, never scan the entire threads table. Retry on the same lease.
    await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 0, partial: true })
    expect(reads).not.toHaveBeenCalled()
    db.exec('CREATE INDEX idx_threads_updated_at_ms ON threads(updated_at_ms DESC)')
    await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 7, sources: 1, partial: false })
    await sample(lease.signal)
    expect(reads).toHaveBeenCalledTimes(1)
    await appendFile(path, jsonl(response(0, 'next', 11)))
    await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 18, sources: 1 })
    expect(reads).toHaveBeenCalledTimes(2)
    expect(reads.mock.calls[1]![1]!.bytesRead).toBeLessThan(4096)
  } finally { db.close() }
})

it('keeps reading original files when the activity index is unusable', async () => {
  await writeFile(join(root, 'state_5.sqlite'), 'unavailable')
  await writeFile(join(codex, 'rollout-local.jsonl'), jsonl(header('local'), response(0, 'a', 11)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 11, partial: true })
})

it('shares the read budget fairly with a quieter provider despite discovery overflow', async () => {
  const quiet = join(claude, 'local.jsonl')
  await writeFile(quiet, jsonl(assistant(-100000, 'quiet', 10)))
  await utimes(quiet, new Date(now - 100000), new Date(now - 100000))
  await Promise.all(Array.from({ length: 70 }, (_, i) =>
    writeFile(join(codex, 'rollout-' + i + '.jsonl'), jsonl(header('source-' + i), response(0, 'event-' + i, 1)))))
  const reads = vi.spyOn(NativeJsonlHistoryReader, 'open')
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 64, activeSessions: 64, outputTokens: 73, providers: ['claude', 'codex'], partial: true })
  await sample(lease.signal)
  expect(reads).toHaveBeenCalledTimes(64)
})

it('rejects a cancelled in-flight read, then reopens the same input with a fresh lease', async () => {
  const path = join(codex, 'rollout-close.jsonl')
  await writeFile(path, jsonl(header('source'), response(-1000, 'a', 11)))
  const open = NativeJsonlHistoryReader.open.bind(NativeJsonlHistoryReader)
  vi.spyOn(NativeJsonlHistoryReader, 'open').mockImplementationOnce(async (...args) => {
    const reader = await open(...args)
    lease.abort()
    return reader
  })
  await expect(sample(lease.signal)).rejects.toMatchObject({ name: 'AbortError' })
  lease = new AbortController()
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 1, activeSessions: 1, outputTokens: 11 })
  vi.mocked(Date.now).mockReturnValue(now + 300000)
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 0, activeSessions: 0, outputTokens: 0 })
})

it('uses structural evidence across escaped JSON markers, split blocks and malformed siblings', async () => {
  const path = join(codex, 'rollout-escaped.jsonl')
  const counter = response(-2000, 'sparse', 7)
  const reversed = { payload: counter.payload, timestamp: counter.timestamp, padding: 'x'.repeat(180 * 1024), type: counter.type }
  const escaped = JSON.stringify(reversed).replace('"type":"token_usage_record"', '"type"  :  "token_\\u0075sage_record"')
  await writeFile(path, jsonl(header('source')) + escaped + '\r\n' +
    '{"type":"token_usage_record",broken}\n' +
    jsonl({ type: 'other', text: JSON.stringify(response(-1000, 'copy', 555)) }, response(0, 'ok', 13)))
  const message = JSON.stringify(assistant(-500, 'claude', 10)).replace('"usage"', '"\\u0075sage"')
  await writeFile(join(claude, 'local.jsonl'), message + '\n')
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 2, activeSessions: 2, outputTokens: 30, partial: true })
})

it('stops at a preceding counter and follows a large append without losing earlier responses', async () => {
  const path = join(codex, 'rollout-window.jsonl')
  const reads = vi.spyOn(NativeJsonlHistoryReader, 'open')
  await writeFile(path, jsonl(header('window'), legacy(-300000, 1000), legacy(-299999, 1002),
    { type: 'unrelated', text: 'x'.repeat(850 * 1024) }, legacy(-10, 1010)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 1, outputTokens: 10, partial: false })
  expect(reads.mock.calls[0]![1]!.bytesRead).toBeLessThan(2 * 1024 * 1024)
  await appendFile(path, jsonl(response(-5, 'before', 7), { type: 'unrelated', text: 'x'.repeat(5 * 1024 * 1024) }, response(0, 'new', 2)))
  const next = await sample(lease.signal)
  expect(next).toMatchObject({ sources: 1, outputTokens: 9, partial: false })
  expect(reads.mock.calls[1]![1]!.bytesRead).toBeLessThan(6 * 1024 * 1024)
  const cold = new AbortController()
  try { expect(await sample(cold.signal)).toEqual(next) }
  finally { cold.abort() }
})

it('keeps only one contribution for a conflicting copy of the same native thread', async () => {
  const archived = join(root, 'archived_sessions')
  await mkdir(archived)
  const copy = join(archived, 'rollout-copy.jsonl')
  await writeFile(copy, jsonl(header('shared'), response(-1000, 'prior', 25)))
  await utimes(copy, new Date(now - 1000), new Date(now - 1000))
  await writeFile(join(codex, 'rollout-current.jsonl'), jsonl(header('shared'), response(0, 'latest', 7)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 1, activeSessions: 1, outputTokens: 7, partial: true })
})

it('gives each physical read its own stall budget even when discovery runs longer than that budget', async () => {
  await writeFile(join(codex, 'rollout-delayed.jsonl'), jsonl(header('source'), response(-500, 'a', 5)))
  // The first clock read sets the discovery cutoff. Time advances before any file is opened.
  const afterDiscovery = now + SESSION_HISTORY_TIMEOUT_MS + 1
  vi.mocked(Date.now).mockReturnValueOnce(now).mockReturnValue(afterDiscovery)
  await expect(sample(lease.signal)).resolves.toMatchObject({
    observedAt: afterDiscovery, sources: 1, activeSessions: 1, outputTokens: 5, partial: false
  })
})

it('discovers changed executor roots beside external defaults and releases removed sources', async () => {
  const custom = join(root, 'custom')
  const dir = join(custom, 'sessions')
  await mkdir(dir, { recursive: true })
  await writeFile(join(codex, 'rollout-default.jsonl'), jsonl(header('default'), response(-5000, 'one', 3)))
  await writeFile(join(dir, 'rollout-extra.jsonl'), jsonl(header('extra'), response(-2000, 'two', 7)))
  const executor = { providerId: 'codex', env: { CODEX_HOME: custom } }
  let entries = [executor, executor]
  const read = createMachineOutputReader(() => entries)
  await expect(read(lease.signal)).resolves.toMatchObject({ outputTokens: 10, sources: 2 })
  entries = []
  await expect(read(lease.signal)).resolves.toMatchObject({ outputTokens: 3, sources: 1 })
  entries = [executor]
  await expect(read(lease.signal)).resolves.toMatchObject({ outputTokens: 10, sources: 2 })
})

it('tracks distinct profile roots with inherited environment, including paused sessions, without duplicate reads', async () => {
  const home = join(root, 'private-home'), base = join(root, 'private-base')
  const profile = join(home, '.codex', 'sessions'), alternate = join(root, 'alternate', 'projects', 'project')
  for (const dir of [join(base, 'sessions'), profile, alternate]) await mkdir(dir, { recursive: true })
  await writeFile(join(base, 'sessions', 'rollout-base.jsonl'), jsonl(header('base'), response(-3000, 'a', 3)))
  await writeFile(join(profile, 'rollout-profile.jsonl'), jsonl(header('profile'), response(-2000, 'b', 7)))
  await writeFile(join(alternate, 'local.jsonl'), jsonl(assistant(-1000, 'c', 11)))
  const override = { CODEX_HOME: '', PRIVATE_SETTING: 'private-token' }
  const codexProfiles = [
    { id: 'paused', label: 'Paused', disabled: true as const, env: override },
    { id: 'same', label: 'Same', env: override }
  ]
  const read = createMachineOutputReader(() => [
    { providerId: 'codex', env: { CODEX_HOME: base, HOME: home }, rotation: { strategy: 'priority', fallback: true, profiles: codexProfiles } },
    { providerId: 'claude', env: {}, rotation: { strategy: 'round-robin', fallback: false,
      profiles: [{ id: 'different', label: 'Different', env: { CLAUDE_CONFIG_DIR: join(root, 'alternate') } }] } }
  ])
  const reads = vi.spyOn(NativeJsonlHistoryReader, 'open')
  const first = await read(lease.signal)
  expect(first).toMatchObject({ outputTokens: 21, sources: 3, providers: ['claude', 'codex'], partial: false })
  expect(JSON.stringify(first)).not.toMatch(/private-token|private-home|private-base/)
  expect(reads).toHaveBeenCalledTimes(3)
  codexProfiles.pop()
  await appendFile(join(profile, 'rollout-profile.jsonl'), jsonl(response(0, 'd', 2)))
  await expect(read(lease.signal)).resolves.toMatchObject({ outputTokens: 23, sources: 3 })
  expect(reads).toHaveBeenCalledTimes(4)
})

it('keeps the latest receipt for one response in the same bucket across warm and cold windows', async () => {
  const path = join(codex, 'rollout-same.jsonl')
  await writeFile(path, jsonl(header('same'), response(-299000, 'same', 8)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 8 })
  await appendFile(path, jsonl(response(-1000, 'same', 8)))
  const warm = await sample(lease.signal)
  expect(warm.outputTokens).toBe(8)
  expect(warm.samples.at(-1)?.outputTokens).toBe(8)
  vi.mocked(Date.now).mockReturnValue(now + 2000)
  const next = await sample(lease.signal)
  expect(next.outputTokens).toBe(8)
  const fresh = new AbortController()
  try { expect(await sample(fresh.signal)).toEqual(next) }
  finally { fresh.abort() }
})

it('reconciles a newly written source after a directory watch closes unexpectedly', async () => {
  const watch = vi.mocked(fs.watch).mockClear()
  await writeFile(join(codex, 'rollout-one.jsonl'), jsonl(header('one'), response(-6000, 'a', 5)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 5 })
  const first = watch.mock.calls.findIndex(([path]) => String(path).endsWith('sessions'))
  expect(first).toBeGreaterThanOrEqual(0)
  const lost = watch.mock.results[first]!.value as fs.FSWatcher
  const closed = new Promise<void>(resolve => lost.once('close', resolve))
  lost.close()
  await closed
  await writeFile(join(codex, 'rollout-two.jsonl'), jsonl(header('two'), response(-2000, 'b', 9)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 14, sources: 2, partial: false })
})

it('pairs late clocks without rescanning and adds Claude creation once to inclusive input', async () => {
  const thread = 'source', turn = 'turn', id = 'answer'
  const key = createHash('sha256').update(JSON.stringify([thread, turn, id])).digest('hex')
  const reads = vi.spyOn(NativeJsonlHistoryReader, 'open')
  const usage = { input_tokens: 90, cached_input_tokens: 70, output_tokens: 21, reasoning_output_tokens: 10 }
  await writeFile(join(codex, 'rollout-pair.jsonl'), jsonl(header(thread),
    response(-1, id, 21, { thread_id: thread, session_id: thread, turn_id: turn, usage })))
  const other = assistant(-2, 'other', 4)
  Object.assign(other.message.usage, { input_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 })
  await writeFile(join(claude, 'local.jsonl'), jsonl(other))
  const initial = await sample(lease.signal)
  expect(initial).toMatchObject({ outputTokens: 25, reports: 2, input: { tokens: 100, reports: 2 },
    cache: { readTokens: 73, inputTokens: 100, reports: 2 } })
  expect(initial.decode).toBeUndefined()
  reportDecodeTiming(key, 200)
  expect(await sample(lease.signal)).toEqual({ ...initial, decode: { intervals: 20, generationMs: 200, reports: 1 } })
  reportDecodeTiming(key, 300)
  expect(await sample(lease.signal)).toEqual(initial)
  expect(reads).toHaveBeenCalledTimes(2)
})

it('computes independent counter deltas without reusing an earlier cache total after a reset', async () => {
  const counter = (ms: number, output: number, input: number, cached: number) => {
    const record = legacy(ms, output)
    Object.assign(record.payload.info.total_token_usage, { input_tokens: input, cached_input_tokens: cached })
    return record
  }
  await writeFile(join(codex, 'rollout-counters.jsonl'), jsonl(header('source'),
    counter(-300000, 99, 1000, 700), counter(-20000, 110, 1500, 1000), counter(-100, 115, 1600, 30)))
  expect(await sample(lease.signal)).toMatchObject({ outputTokens: 16, input: { tokens: 600, reports: 2 },
    cache: { readTokens: 300, inputTokens: 500, reports: 1 } })
})

it('revisits a source clipped by shared capacity but never loops on a hard cap', async () => {
  const open = vi.spyOn(NativeJsonlHistoryReader, 'open')
  for (const [i, size] of [33, 31, 24].entries()) {
    const path = join(codex, 'rollout-burst-' + i + '.jsonl')
    await writeFile(path, jsonl(header('source-' + i), response(-2000, 'earlier', 10)))
    await truncate(path, size * 1024 * 1024)
    await appendFile(path, '\n' + jsonl(response(-500, 'latest', 1)))
    await utimes(path, new Date(now - i), new Date(now - i))
  }
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 13, partial: true })
  expect(open).toHaveBeenCalledTimes(3)
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 23, partial: true })
  expect(open).toHaveBeenCalledTimes(4)
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 23, partial: true })
  expect(open).toHaveBeenCalledTimes(4)
})

it('never turns a copied prefix into a burst before the first owned fork response', async () => {
  const path = join(codex, 'rollout-fork.jsonl')
  const fork = { session_id: 'parent', forked_from_id: 'parent' }
  await writeFile(path, jsonl(header('child', fork), legacy(-4000, 5), legacy(-3000, 400005)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 0, sources: 0, reports: 0 })
  await appendFile(path, jsonl(response(-100, 'own', 7, { thread_id: 'child', session_id: 'parent' })))
  const warm = await sample(lease.signal)
  expect(warm).toMatchObject({ outputTokens: 7, sources: 1, reports: 1, partial: false })
  const cold = new AbortController()
  try { expect(await sample(cold.signal)).toEqual(warm) }
  finally { cold.abort() }
})

it('keeps original counters from non-fork children and proven intervals in forked histories', async () => {
  const shared = { session_id: 'parent', parent_thread_id: 'parent' }
  const fork = { ...shared, forked_from_id: 'parent' }
  await writeFile(join(codex, 'rollout-child.jsonl'), jsonl(header('child', shared), legacy(-2000, 1), legacy(-1000, 4)))
  await writeFile(join(codex, 'rollout-boundary.jsonl'), jsonl(header('boundary', { ...fork, subagent_history_start_ordinal: 4 }),
    { ...legacy(-3000, 2), ordinal: 3 }, { ...legacy(-2000, 1000), ordinal: 4 }, { ...legacy(-1000, 1005), ordinal: 5 }))
  const owned = (ms: number, amount: number) => {
    const row = legacy(ms, amount)
    return { ...row, payload: { ...row.payload, thread_id: 'identified', session_id: 'parent' } }
  }
  await writeFile(join(codex, 'rollout-identified.jsonl'), jsonl(header('identified', fork),
    legacy(-3000, 10), owned(-2000, 900), owned(-1000, 911)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 19, sources: 3, reports: 3, partial: false })
})

it('reports a broken cumulative interval only when that stream supplies the window', async () => {
  const path = join(codex, 'rollout-mixed.jsonl')
  await writeFile(path, jsonl(header('one'), legacy(-700000, 1), response(-290000, 'own', 23),
    legacy(-2000, 400), legacy(-1000, 405)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 23, reports: 1, partial: false })
  vi.mocked(Date.now).mockReturnValue(now + 20000)
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 5, reports: 1, partial: true })
})

it('continues past a directory budget while serving hot appends without reopening cold transcripts', async () => {
  const cold = join(codex, 'a')
  const hot = join(codex, 'z')
  await Promise.all(Array.from({ length: 130 }, (_, i) => mkdir(join(codex, 'm' + i))))
  await mkdir(cold)
  await mkdir(hot)
  const file = join(hot, 'rollout-live.jsonl')
  await writeFile(file, jsonl(header('hot'), response(-2000, 'first', 5)))
  await writeFile(join(cold, 'rollout-earlier.jsonl'), jsonl(header('other'), response(-3000, 'other', 7)))
  const reads = vi.spyOn(NativeJsonlHistoryReader, 'open')
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 5, partial: true })
  await appendFile(file, jsonl(response(-1000, 'second', 11)))
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 23, sources: 2, partial: false })
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 23, partial: false })
  expect(reads).toHaveBeenCalledTimes(3)
  const live = reads.mock.calls.filter(([c]) => c.transcriptPath === reads.mock.calls[0]![0].transcriptPath)
  expect(live).toHaveLength(2)
  expect(live[1]![1]!.bytesRead).toBeLessThan(4096)
})

it('resumes a wide leaf at its original cursor and releases it on cancellation', async () => {
  await writeFile(join(codex, 'rollout-last.jsonl'), jsonl(header('last'), response(-100, 'receipt', 17)))
  const iterate = fs.Dir.prototype[Symbol.asyncIterator]
  let openLeaves = 0, visited = 0
  // Pad the real leaf with irrelevant entries without allocating thousands of files.
  vi.spyOn(fs.Dir.prototype, Symbol.asyncIterator).mockImplementation(async function* (this: fs.Dir) {
    for await (const entry of iterate.call(this)) {
      if (entry.name === 'rollout-last.jsonl') {
        openLeaves++
        try {
          const unrelated = { name: 'unused', isFile: () => true, isDirectory: () => false } as fs.Dirent
          for (let i = 0; i < 2100; i++) { visited++; yield unrelated }
        } finally { openLeaves-- }
      }
      yield entry
    }
    return undefined
  })
  const reads = vi.spyOn(NativeJsonlHistoryReader, 'open')
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 0, partial: true })
  expect(openLeaves).toBe(1)
  expect(visited).toBeLessThan(2100)
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 17, partial: false })
  expect(visited).toBe(2100)
  expect(openLeaves).toBe(0)
  expect(reads).toHaveBeenCalledOnce()
  lease.abort()
  lease = new AbortController()
  await expect(sample(lease.signal)).resolves.toMatchObject({ partial: true })
  expect(openLeaves).toBe(1)
  lease.abort()
  await vi.waitFor(() => expect(openLeaves).toBe(0))
})

it('reconciles a silent write outside the hot set on the same subscription', async () => {
  const watch = vi.mocked(fs.watch).mockClear()
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 0, partial: false })
  for (const result of watch.mock.results) if (result.type === 'return') result.value.removeAllListeners('change')
  await writeFile(join(claude, 'local.jsonl'), jsonl(assistant(5000, 'new', 12)))
  vi.mocked(Date.now).mockReturnValue(now + 160000)
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 12, partial: false })
})

it('keeps a clipped root partial until the omitted active files leave the window', async () => {
  const files = Array.from({ length: 66 }, (_, i) => join(codex, 'rollout-cap-' + i + '.jsonl'))
  await Promise.all(files.map(async (file, index) => {
    const at = index < 2 ? -200000 : -5000
    await writeFile(file, jsonl(header('cap-' + index), response(at, 'receipt', 1)))
    await utimes(file, new Date(now + at), new Date(now + at))
  }))
  const reads = vi.spyOn(NativeJsonlHistoryReader, 'open')
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 64, partial: true })
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 64, partial: true })
  vi.mocked(Date.now).mockReturnValue(now + 120000)
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 64, partial: false })
  expect(reads).toHaveBeenCalledTimes(64)
})

it('rebinds a changed native directory without mixing the previous watch or hot files', async () => {
  const linked = join(root, 'linked'), original = join(root, 'original'), replacement = join(root, 'replacement')
  await mkdir(linked)
  for (const [dir, count] of [[original, 5], [replacement, 12]] as const) {
    await mkdir(dir)
    await writeFile(join(dir, 'rollout-own.jsonl'), jsonl(header('thread-' + count), response(-100, 'own', count)))
  }
  const location = join(linked, 'sessions')
  const read = createMachineOutputReader(() => [{ providerId: 'codex', env: { CODEX_HOME: linked } }])
  await symlink(original, location)
  await expect(read(lease.signal)).resolves.toMatchObject({ sources: 1, outputTokens: 5 })
  await rm(location)
  await symlink(replacement, location)
  await expect(read(lease.signal)).resolves.toMatchObject({ sources: 1, outputTokens: 12 })
  await rm(location)
  await expect(read(lease.signal)).resolves.toMatchObject({ sources: 0 })
  await symlink(original, location)
  await expect(read(lease.signal)).resolves.toMatchObject({ sources: 1, outputTokens: 5 })
})

it('keeps hot reads alive without restarting a failed watch on every poll', async () => {
  const file = join(codex, 'rollout-hot.jsonl')
  await writeFile(file, jsonl(header('hot'), response(-1000, 'first', 4)))
  const watch = vi.mocked(fs.watch).mockClear()
  const native = watch.getMockImplementation()!
  watch.mockImplementation(() => { throw Object.assign(new Error('watch unavailable'), { code: 'EMFILE' }) })
  try {
    await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 4, partial: true })
    const attempts = watch.mock.calls.length
    expect(attempts).toBeGreaterThan(0)
    await appendFile(file, jsonl(response(0, 'second', 9)))
    await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 13, partial: true })
    expect(watch).toHaveBeenCalledTimes(attempts)
  } finally { watch.mockImplementation(native) }
  vi.mocked(Date.now).mockReturnValue(now + 160000)
  await expect(sample(lease.signal)).resolves.toMatchObject({ outputTokens: 13, partial: false })
})

it('applies the active limit to physical files, not hard links', async () => {
  const files = Array.from({ length: 64 }, (_, i) => join(codex, 'rollout-' + i + '.jsonl'))
  await Promise.all(files.map(async (file, i) => {
    await writeFile(file, jsonl(header('source-' + i), response(-200, 'own', 1)))
    await utimes(file, new Date(now - i), new Date(now - i))
  }))
  await link(files[0]!, join(codex, 'rollout-alias.jsonl'))
  const reads = vi.spyOn(NativeJsonlHistoryReader, 'open')
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 64, outputTokens: 64, partial: false })
  await expect(sample(lease.signal)).resolves.toMatchObject({ sources: 64, outputTokens: 64, partial: false })
  expect(reads).toHaveBeenCalledTimes(64)
})
