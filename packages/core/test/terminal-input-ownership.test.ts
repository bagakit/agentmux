import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore, AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { prepareTerminalInputRevision, terminalInputRevision, terminalStoreRevision } from '../src/terminal-input-revision.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'

const owned = (id: string, runId: string, retired: string[] = []): AgentMuxStoredAgentSession => ({
  kind: 'agent', agentSessionId: id, hostId: 'local', providerId: 'codex', executorId: 'codex',
  workspacePath: tmpdir(), run: { runId }, retiredRuns: retired.map(runId => ({ runId })),
  hookBindingId: id + '-binding', hookToken: id + '-token', createdAt: 1, updatedAt: 1
})
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const dispose of cleanups.splice(0)) await dispose()
})

async function fixture(initial = true, name = 'sessions', custom?: AgentMuxMemoryAgentSessionStore, cold = false) {
  // Cold cases use a separate module instance so that they cannot inherit a
  // ready reader, nor leave the stable-channel tests dependent on test order.
  const Client = cold ? (await import('../src/client.js')).AgentMuxClient : AgentMuxClient
  const Store = cold ? (await import('../src/agent-session-store.js')).AgentMuxFileAgentSessionStore : AgentMuxFileAgentSessionStore
  if (!cold) await prepareTerminalInputRevision()
  const root = await mkdtemp(join(tmpdir(), 'amux-input-owner-'))
  const path = join(root, name)
  const store = new Store(path)
  const writer = new Store(path)
  const client = new Client({ store: custom ?? store })
  cleanups.push(async () => { try { await client.dispose() } finally { await rm(root, { recursive: true }) } })
  if (initial) await writer.compareAndSwap(null, owned('other-agent', 'other-run'))
  const inner = client as unknown as { connected: boolean; kernel: {
    identity(): object; isConnected(): boolean; openInput(id: string): Promise<object>; attach(id: string): Promise<object>
  } }
  const bytes: string[] = []
  const channel = () => ({
    run: { runId: 'raw' }, waitWritable: async () => {},
    input(data: string) {
      bytes.push(data)
      return Promise.resolve({ appliedByteRange: { startByte: bytes.length - 1, endByte: bytes.length } })
    }
  })
  let owner = channel()
  inner.connected = true
  inner.kernel.isConnected = () => true
  inner.kernel.identity = () => ({ daemonInstanceId: 'original-daemon' })
  inner.kernel.openInput = async () => owner
  inner.kernel.attach = async runId => ({ run: { runId, pid: 10, nativeService: null, state: { type: 'running' } } })
  const write = (assertCurrent?: () => Promise<void>) =>
    client.writeTerminalBytes({ runId: 'raw' }, 'x', undefined, assertCurrent ? { assertCurrent } : undefined)
  const statements = vi.spyOn(DatabaseSync.prototype, 'prepare')
  const queries = () => statements.mock.calls.filter(([sql]) => sql.includes('FROM run_bindings WHERE run_id=')).length
  return { path, store, writer, write, bytes, queries, attach: () => client.attachTerminal('raw'), reconnect() { owner = channel() } }
}

it.runIf(process.platform === 'darwin').each(['attach', 'write'] as const)(
  'keeps %s and input live while the optional native reader is pending', async entry => {
    vi.resetModules()
    const require = createRequire(import.meta.url)
    const path = require.resolve('koffi'), loaded = require.cache[path]
    delete require.cache[path]
    const worker = Object.assign(new EventEmitter(), { unref: vi.fn() })
    const start = vi.fn(() => worker)
    vi.doMock('node:worker_threads', async original => ({
      ...await original<typeof import('node:worker_threads')>(), Worker: start
    }))
    try {
      const f = await fixture(true, 'sessions', undefined, true)
      expect(start).not.toHaveBeenCalled()
      if (entry === 'attach') await f.attach()
      else await f.write()
      await vi.waitFor(() => expect(start).toHaveBeenCalledOnce())
      expect(f.queries()).toBe(entry === 'attach' ? 2 : 1)
      const prior = f.queries()
      const author = vi.fn(async () => {})
      await f.write(author)
      // With no generation, recheck after the asynchronous author too.
      expect(f.queries()).toBe(prior + 2)
      const revision = await import('../src/terminal-input-revision.js')
      if (entry === 'attach') worker.emit('exit', 0)
      else worker.emit('error', new Error('native reader unavailable'))
      await revision.prepareTerminalInputRevision()
      expect(Boolean(revision.terminalStoreRevision(f.path))).toBe(entry === 'attach')
      await f.write(author)
      await f.write(author)
      expect(f.queries()).toBe(prior + (entry === 'attach' ? 3 : 6))
      expect(author).toHaveBeenCalledTimes(3)
      expect(f.bytes).toHaveLength(entry === 'attach' ? 3 : 4)
      expect(start).toHaveBeenCalledOnce()
    } finally {
      if (loaded) require.cache[path] = loaded
      else delete require.cache[path]
      vi.doUnmock('node:worker_threads')
      vi.resetModules()
    }
  })

it.runIf(process.platform === 'darwin')('checks one binding per stable channel and keeps capacity and authority per key', async () => {
  const f = await fixture()
  const author = vi.fn(async () => {})
  for (let i = 0; i < 64; i++) await f.write(author)
  expect(f.queries()).toBe(1)
  expect(author).toHaveBeenCalledTimes(64)
  expect(f.bytes).toHaveLength(64)
  await expect(f.write(async () => { throw new Error('revoked') })).rejects.toThrow('revoked')
  expect(f.bytes).toHaveLength(64)
  f.reconnect()
  await f.write()
  expect(f.queries()).toBe(2)
})

it.each([true, false])('invalidates a warm channel when another Store binds the original Run (retired=%s)', async retired => {
  const f = await fixture()
  await f.write()
  await f.writer.compareAndSwap(null, retired ? owned('agent', 'next', ['raw']) : owned('agent', 'raw'))
  await expect(f.write()).rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
  expect(f.bytes).toEqual(['x'])
})

it.runIf(process.platform === 'darwin')('does not reuse an absent database or a binding changed during final authorization', async () => {
  const f = await fixture(false)
  await f.write()
  await expect(f.write(async () => { await f.writer.compareAndSwap(null, owned('agent', 'raw')) }))
    .rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
  expect(f.bytes).toEqual(['x'])
})

it.runIf(process.platform === 'darwin')('rechecks authority following a cold lookup after invalidation', async () => {
  const f = await fixture()
  await f.write()
  let checks = 0
  await expect(f.write(async () => {
    if (++checks > 1) throw new Error('authority withdrawn')
    await f.writer.compareAndSwap(null, owned('unrelated', 'new-run'))
  })).rejects.toThrow('authority withdrawn')
  expect(f.bytes).toEqual(['x'])
})

it('keeps the original error and recovers on the original channel after an incarnation conflict', async () => {
  const f = await fixture()
  await f.write()
  const marker = f.path + '.sqlite-identity'
  const original = await readFile(marker)
  await writeFile(marker, 'conflicting-original')
  await expect(f.write()).rejects.toThrow()
  expect(f.bytes).toEqual(['x'])
  await writeFile(marker, original)
  await f.write()
  expect(f.bytes).toEqual(['x', 'x'])
})

it.runIf(process.platform === 'darwin')('invalidates an empty namespace if a lifecycle record appears outside the profile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-empty-store-'))
  const profile = join(root, 'profile')
  const path = join(profile, 'agent-sessions.json')
  try {
    await mkdir(profile)
    await prepareTerminalInputRevision()
    const empty = terminalStoreRevision(path)
    expect(empty).toMatch(/^empty:/)
    await rename(profile, join(root, 'blank'))
    await new AgentMuxFileAgentSessionStore(path).initializeRuntimeAddress(async () => ({ runtimeId: 'registered', signerPublicKey: null }))
    await rename(profile, join(root, 'saved'))
    await rename(join(root, 'blank'), profile)
    expect(terminalStoreRevision(path, empty)).toBeUndefined()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.runIf(process.platform === 'darwin')('follows the managed SQLite alias and refuses reuse with unfinished journals', async () => {
  const f = await fixture(true, 'agent-sessions.json')
  await f.store.migrateDatabaseName()
  const file = join(f.path, '..', 'agent-sessions.sqlite')
  expect(terminalStoreRevision(f.path)).toBeTruthy()
  await f.write()
  await f.write()
  expect(f.queries()).toBe(1)
  for (const name of [file, f.path]) for (const suffix of ['-journal', '-wal']) {
    await writeFile(name + suffix, '')
    expect(terminalStoreRevision(f.path)).toBeUndefined()
    await rm(name + suffix)
  }
  await f.writer.compareAndSwap(null, owned('new', 'raw'))
  await expect(f.write()).rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
  await rename(file, file + '.moved')
  await symlink(file + '.moved', file)
  expect(terminalStoreRevision(f.path)).toBeUndefined()
})

it('uses a real indexed lookup on every unconfirmed revision', async () => {
  const f = await fixture()
  vi.spyOn(f.store, terminalInputRevision).mockReturnValue(undefined)
  await f.write()
  await f.write()
  expect(f.queries()).toBe(2)
  expect(f.bytes).toHaveLength(2)
})

it('checks a competing binding even if authority waits without a usable generation', async () => {
  const f = await fixture()
  vi.spyOn(f.store, terminalInputRevision).mockReturnValue(undefined)
  await expect(f.write(async () => { await f.writer.compareAndSwap(null, owned('bound', 'raw')) }))
    .rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
  expect(f.bytes).toEqual([])
})

it('does not spin when every authority check updates an unrelated Run', async () => {
  const f = await fixture()
  await f.write()
  let checks = 0
  await f.write(async () => {
    if (++checks > 2) throw new Error('unbounded revalidation')
    await f.writer.compareAndSwap(null, owned('unrelated-' + checks, 'other-' + checks))
  })
  expect(f.bytes).toEqual(['x', 'x'])
})

it.each([true, false])('checks the original target after the last authorization (versioned=%s)', async versioned => {
  const f = await fixture()
  if (!versioned) vi.spyOn(f.store, terminalInputRevision).mockReturnValue(undefined)
  await f.write()
  let checks = 0
  await expect(f.write(async () => {
    const other = versioned && process.platform === 'darwin' && ++checks === 1
    await f.writer.compareAndSwap(null, other ? owned('other', 'new-run') : owned('bound', 'raw'))
  })).rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
  expect(f.bytes).toEqual(['x'])
})

it('preserves a custom ownership check across the authorization wait', async () => {
  class External extends AgentMuxMemoryAgentSessionStore {
    bound = false
    override async hasAgentRun() { return this.bound }
  }
  const custom = new External()
  const f = await fixture(false, 'sessions', custom)
  await expect(f.write(async () => { custom.bound = true })).rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
  expect(f.bytes).toEqual([])
})

it('keeps a pending binding from qualifying a previously checked channel', async () => {
  const f = await fixture()
  await f.write()
  const admitted = f.store.compareAndSwap(null, owned('agent', 'raw'))
  expect(f.store[terminalInputRevision]('raw')).toBeUndefined()
  await Promise.all([admitted, expect(f.write()).rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })])
  expect(f.bytes).toEqual(['x'])
})
