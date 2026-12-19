import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError } from '../src/errors.js'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore, AgentMuxMemoryAgentSessionStore, type AgentMuxLifecycleReservation } from '../src/agent-session-store.js'
import { defineAgentProvider } from '../src/agent-provider.js'
import { AgentMuxHostExecutorOwner } from '../src/executor-owner.js'
import { previewExecutorRotation, executorActivity } from '../src/executor-rotation.js'
import { parseAgentCreationFact } from '../src/agent-session-codec.js'
import type { AgentExecutorRotation } from '../src/types.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  try { while (cleanup.length) await cleanup.pop()!() }
  finally { vi.unstubAllEnvs(); vi.restoreAllMocks() }
}, 60_000)
async function sandbox() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'atr-')))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  return root
}
const scope = { providerId: 'test-turn', executorId: 'original' }
const rotation: AgentExecutorRotation = { strategy: 'round-robin', fallback: true, profiles: [
  { id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }, { id: 'c', label: 'Gamma' }
] }

it.each(['memory', 'file'])('%s serializes concurrent reservations, replays by operation and counts only open assignments', async kind => {
  const path = join(await sandbox(), 'sessions.sqlite')
  const memory = new AgentMuxMemoryAgentSessionStore()
  const open = () => kind === 'memory' ? memory : new AgentMuxFileAgentSessionStore(path)
  const lease = async (sid: string) => {
    const reservation: AgentMuxLifecycleReservation = { kind: 'create', operationId: 'create-' + sid, agentSessionId: sid,
      ownerId: 'owner', ownerPid: process.pid, reservationId: 'reserve-' + sid, expiresAt: Date.now() + 60_000 }
    await open().reserveLifecycle(reservation)
    return { ...scope, reservation, intentDigest: 'a'.repeat(64), rotation }
  }
  const requests = await Promise.all(['one', 'two', 'three'].map(lease))
  const result = await Promise.all(requests.map(request => open().assignExecutorTurn(request)))
  expect(result.map(t => t.id).sort()).toEqual(['a', 'b', 'c'])
  const b = requests[result.findIndex(t => t.id === 'b')]!
  const again = await open().assignExecutorTurn(b)
  expect(again).toEqual({ id: 'b', attempted: ['b'], replayed: true })
  const preview = async () => previewExecutorRotation(rotation, await open().executorActivity(scope))
  expect(await preview()).toMatchObject({ nextId: 'a', profiles: [{ active: 1 }, { active: 1 }, { active: 1 }] })
  expect(await open().assignExecutorTurn({ ...b, afterMissing: 'b' })).toEqual({ id: 'c', attempted: ['b', 'c'] })
  expect(await preview()).toMatchObject({ nextId: 'a', profiles: [{ active: 1 }, { active: 0 }, { active: 2 }] })
  const least = { ...rotation, strategy: 'least-active' as const }
  expect((await open().assignExecutorTurn({ ...await lease('four'), rotation: least })).id).toBe('b')
  await open().releaseLifecycle(b.reservation)
  expect((await preview()).profiles.map(p => p.active)).toEqual([1, 1, 1])
  await expect(open().assignExecutorTurn(b)).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  expect(await open().executorActivity({ ...scope, executorId: 'other' })).toEqual({ active: new Map() })
}, 60_000)

async function runtime() {
  const root = await sandbox()
  for (const key of Object.keys(process.env)) if (/^(AGENTMUX_|CTXMUX_)/u.test(key) && !key.startsWith('AGENTMUX_TEST_')) vi.stubEnv(key, undefined)
  const run = join(root, 'r'), state = join(root, 's')
  await mkdir(run); await mkdir(state)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', run)
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', state)
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.ndjson'))
  const daemon = spawn(resolve(import.meta.dirname, '../vendor/ctxmux', `${process.platform}-${process.arch}`, 'bin/ctxmuxd'),
    ['--socket', join(run, 'ctxmux.sock'), '--state-dir', join(state, 'ctxmux'), '--readiness-fd', '3'],
    { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] })
  cleanup.push(async () => {
    if (daemon.exitCode === null && daemon.signalCode === null) {
      const exited = once(daemon, 'exit'); daemon.kill('SIGTERM'); await exited
    }
  })
  await Promise.race([once(daemon.stdio[3]!, 'data'), once(daemon, 'exit').then(() => { throw new Error('Test Runtime exited') })])
  const provider = defineAgentProvider({ catalog: { id: scope.providerId, label: 'Controlled process',
    executable: process.execPath, expectedProcess: 'node', promptDelivery: 'positional-argv',
    readySignal: { kind: 'foreground-process', expectedProcess: 'node' }, hookStrategy: { kind: 'none' },
    resumeStrategy: { kind: 'none' }, acpStrategy: { kind: 'none' },
    capabilities: { terminal: true, timeline: 'unavailable', permission: 'none', providerResume: false, replyCorrelation: 'none' } },
    buildArgs: (prompt, args) => [...args, prompt], hook: { rules: [] } })
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
  const owner = new AgentMuxHostExecutorOwner({ path: join(state, 'executors.json'), runtimeId: 'turn-host', catalog: () => [provider.catalog],
    configurations: async () => ({ original: { providerId: scope.providerId, label: 'Test', command: process.execPath,
      injectAgentMuxGuide: false, args: [], env: {}, rotation } }) })
  const client = new AgentMuxClient({ store, providers: [provider], hostExecutorOwner: owner })
  const inner = client as any
  Object.defineProperty(inner.hookServer, 'port', { value: 0 })
  await client.connect()
  cleanup.push(async () => {
    try {
      for (const session of await client.readAgentSessions()) await client.stopAgent(session.agentSessionId, session.run)
    } finally { await client.dispose() }
  })
  const log = join(root, 'started')
  const program = "require('fs').appendFileSync(process.env.LOG, JSON.stringify([process.env.SELECTED,process.argv[1]])+'\\n');setInterval(()=>{},1000)"
  const input = { ...scope, workspacePath: root, injectAgentMuxGuide: false, prompt: 'one input', args: ['-e', program],
    env: { LOG: log, SELECTED: 'base' } }
  return { client, store, owner, inner, input, log, root, program }
}

it('uses exactly one real Start and one prompt after a missing executable, binds the merged private invocation and preserves the next turn', async () => {
  const { client, input, log, root, program, store } = await runtime()
  const profiles = [{ id: 'a', label: 'Alpha', command: join(root, 'missing'), env: { SELECTED: 'wrong' } },
    { id: 'b', label: 'Beta', command: process.execPath, args: ['-e', program], env: { SELECTED: 'private-b' } },
    { id: 'c', label: 'Gamma', command: process.execPath, args: ['-e', program], env: { SELECTED: 'private-c' } }]
  const request = { ...input, createOperationId: 'run-one', args: ['unused'], executorRotation: { ...rotation, profiles } }
  const [first, joined] = await Promise.all([client.createAgentWithDelivery(request), client.createAgentWithDelivery(request)])
  expect(first.session.run).toEqual(joined.session.run)
  expect(first.creation.executorProfile).toEqual({ id: 'b', label: 'Beta', strategy: 'round-robin', attempted: ['a', 'b'] })
  expect(JSON.stringify(first)).not.toContain('private-b')
  expect(JSON.stringify(first)).not.toContain('wrong')
  expect(parseAgentCreationFact(first.creation).executorProfile).toEqual(first.creation.executorProfile)
  expect(() => parseAgentCreationFact({ ...first.creation, executorProfile: { ...first.creation.executorProfile, attempted: ['a'] } })).toThrow()
  expect((await client.createAgentWithDelivery(request)).session.run).toEqual(first.session.run)
  const inspect = async () => (await client.listHostExecutors({ executorId: 'original' })).executors[0]!
  const before = await inspect()
  expect(before.rotation).toMatchObject({ nextId: 'b', last: { id: 'b', attempted: ['a', 'b'] },
    profiles: [{ active: 0 }, { active: 1 }, { active: 0 }] })
  expect(await inspect()).toEqual(before)
  const second = await client.createAgentWithDelivery({ ...request, createOperationId: 'run-two' })
  expect(second.creation.executorProfile?.id).toBe('b')
  await vi.waitFor(async () => {
    const starts = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as [string, string])
    expect(starts.map(([selected, prompt]) => [selected, prompt.match(/one input/gu)])).toEqual([
      ['private-b', ['one input']], ['private-b', ['one input']]
    ])
    expect(new Set(starts.map(([, prompt]) => prompt)).size).toBe(2)
  }, { timeout: 15_000 })
  expect((await store.executorActivity(scope)).active.get('b')).toBe(2)
  expect(await inspect()).toMatchObject({ configRevision: before.configRevision,
    rotation: { nextId: 'c', profiles: [{ active: 0 }, { active: 2 }, { active: 0 }] } })
  await client.stopAgent(first.session.agentSessionId, first.session.run)
  expect((await store.executorActivity(scope)).active.get('b')).toBe(1)
}, 90_000)

it('excludes paused profiles, reports every unavailable choice, and never retries an unknown Start', async () => {
  const { client, input, root, inner } = await runtime()
  const profiles = rotation.profiles.map((p, i) => i === 1 ? { ...p, disabled: true as const } : { ...p, command: join(root, p.id) })
  const request = { ...input, createOperationId: 'all-missing', executorRotation: { ...rotation, strategy: 'priority' as const, profiles } }
  const start = vi.spyOn(inner.kernel, 'startPrepared')
  await expect(client.createAgentWithDelivery(request)).rejects.toThrow(/Alpha — executable missing\nGamma — executable missing/)
  await expect(client.createAgentWithDelivery({ ...request, createOperationId: 'off', executorRotation: {
    ...request.executorRotation, fallback: false } })).rejects.toMatchObject({ message: 'Alpha — executable missing' })
  await expect(client.createAgentWithDelivery({ ...request, createOperationId: 'paused', executorRotation: {
    ...rotation, profiles: profiles.map(p => ({ ...p, disabled: true })) } })).rejects.toMatchObject({ code: 'EXECUTOR_PROFILES_PAUSED' })
  expect(start).not.toHaveBeenCalled()
  start.mockRejectedValueOnce(new Error('simulated missing acknowledgement'))
  await expect(client.createAgentWithDelivery({ ...input, createOperationId: 'unknown', executorRotation: rotation }))
    .rejects.toMatchObject({ creationFailure: { disposition: 'unknown' } })
  expect(start).toHaveBeenCalledTimes(1)
}, 90_000)

it('keeps the original lookup indexed and its retained receipt constant as unrelated work and retired history grow', async () => {
  const file = join(await sandbox(), 'sessions.sqlite')
  const store = new AgentMuxFileAgentSessionStore(file)
  const reservation = { kind: 'create' as const, agentSessionId: 'cost-test', operationId: 'cost-operation',
    reservationId: 'cost-lease', ownerId: 'owner', ownerPid: process.pid, expiresAt: Date.now() + 60_000 }
  await store.reserveLifecycle(reservation)
  const request = { ...scope, rotation, reservation, intentDigest: 'b'.repeat(64) }
  const choice = await store.assignExecutorTurn(request)
  const db = new DatabaseSync(file)
  cleanup.push(async () => db.close())
  const sample = () => {
    const queries = vi.spyOn(db, 'prepare')
    const value = previewExecutorRotation(rotation, executorActivity(db, scope))
    const statements = queries.mock.results.map(r => r.value.expandedSQL as string)
    queries.mockRestore()
    const plans = statements.flatMap(sql => db.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(r => String(r.detail)))
    expect(plans.some(detail => detail.includes('SEARCH executor_turns'))).toBe(true)
    expect(plans.filter(detail => /SCAN (?!sqlite_master|sqlite_schema)|TEMP B-TREE/u.test(detail))).toEqual([])
    return { value, bytes: Buffer.byteLength(JSON.stringify(value)), reads: statements.length }
  }
  const before = sample()
  const original = db.prepare('SELECT * FROM executor_turns').get()!
  const add = db.prepare('INSERT INTO executor_turns VALUES (?,?,?,?,?,?,?,?)')
  db.exec('BEGIN')
  for (let i = 1; i <= 2048; i++) {
    add.run(-i, 'old-' + i, i % 2 ? original.scope! : 'unrelated', 's-' + i, 'a'.repeat(64), 'z', '["z"]', i % 2 ? 0 : 1)
  }
  db.exec('COMMIT')
  expect(sample()).toEqual(before)
  expect(await store.assignExecutorTurn(request)).toEqual({ ...choice, replayed: true })
  expect(db.prepare('SELECT * FROM executor_turns WHERE operation=?').all(reservation.operationId)).toEqual([original])
  expect((await store.executorActivity(scope)).active).toEqual(new Map([['a', 1]]))
  await store.releaseLifecycle(reservation)
  expect((await store.executorActivity(scope)).active.size).toBe(0)
}, 60_000)

it('never switches after Start when a storage wait outlives the original executable', async () => {
  const { client, input, root, inner, store } = await runtime()
  const command = join(root, 'original-node')
  await symlink(process.execPath, command)
  const request = { ...input, createOperationId: 'disk-full', executorRotation: { ...rotation, profiles: [
    { id: 'a', label: 'Alpha', command }, { id: 'b', label: 'Beta', command: process.execPath }
  ] } }
  const start = vi.spyOn(inner.kernel, 'startPrepared').mockImplementationOnce(async (_request, operationId) => {
    await unlink(command)
    throw new AgentMuxError('Native storage is full', 'CTXMUX_storage', undefined, undefined, undefined,
      { operationId: operationId as string, disposition: 'not_applied' },
      { stage: 'start', sqlitePrimaryCode: 13, sqliteExtendedCode: 13, systemErrno: 28, transactionOutcome: 'not_started' })
  })
  await expect(client.createAgentWithDelivery(request)).rejects.toMatchObject({ message: 'Alpha — executable missing' })
  expect(start).toHaveBeenCalledOnce()
  expect((await store.executorActivity(scope)).last).toEqual({ id: 'a', attempted: ['a'] })
  await symlink(process.execPath, command)
  const result = await client.createAgentWithDelivery(request)
  expect(result.creation.executorProfile).toEqual({ id: 'a', label: 'Alpha', strategy: 'round-robin', attempted: ['a'] })
  expect(start).toHaveBeenCalledTimes(2)
}, 90_000)
