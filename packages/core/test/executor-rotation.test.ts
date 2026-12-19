import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError } from '../src/errors.js'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore, AgentMuxMemoryAgentSessionStore, type AgentMuxLifecycleReservation } from '../src/agent-session-store.js'
import { defineAgentProvider } from '../src/agent-provider.js'
import { AgentMuxHostExecutorOwner } from '../src/executor-owner.js'
import { previewExecutorRotation, executorActivityReader, executorCreationSessionId } from '../src/executor-rotation.js'
import { agentLifecycleOperationIdentity } from '../src/agent-session-identity.js'
import { parseAgentExecutorRotationSummary } from '../src/executor-configuration.js'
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

function turnRequest(agentSessionId: string, createOperationId = 'create-' + agentSessionId) {
  const reservation: AgentMuxLifecycleReservation = {
    kind: 'create', operationId: agentLifecycleOperationIdentity('create', agentSessionId, createOperationId), agentSessionId,
    ownerId: 'owner', ownerPid: process.pid, reservationId: 'reserve-' + agentSessionId, expiresAt: Date.now() + 60_000
  }
  return { ...scope, reservation, createOperationId, intentDigest: 'a'.repeat(64), rotation }
}

it.each(['memory', 'file'])('%s serializes concurrent reservations, replays by operation and counts only open assignments', async kind => {
  const path = join(await sandbox(), 'sessions.sqlite')
  const memory = new AgentMuxMemoryAgentSessionStore()
  const open = () => kind === 'memory' ? memory : new AgentMuxFileAgentSessionStore(path)
  const lease = async (sid: string) => {
    const request = turnRequest(sid)
    await open().reserveLifecycle(request.reservation, request)
    return request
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
  const retry = { ...b.reservation, reservationId: 'retry' }
  await expect(open().reserveLifecycle(retry, { ...b, intentDigest: 'b'.repeat(64) })).rejects.toMatchObject({ code: 'AGENT_CREATION_OPERATION_CONFLICT' })
  expect(await open().loadCreationCorrelation(retry.agentSessionId)).toBeNull()
  await open().reserveLifecycle(retry, b)
  expect(await open().assignExecutorTurn({ ...b, reservation: retry })).toEqual({ id: 'c', attempted: ['b', 'c'], replayed: true })
  await open().releaseLifecycle(retry)
  expect(await open().executorActivity({ ...scope, executorId: 'other' })).toEqual({ active: new Map() })
}, 60_000)

it.each(['memory', 'file'])('%s admits only one of two SIDs racing for the same CID', async kind => {
  const path = join(await sandbox(), 'sessions.sqlite'), memory = new AgentMuxMemoryAgentSessionStore()
  const open = () => kind === 'memory' ? memory : new AgentMuxFileAgentSessionStore(path)
  const requests = [turnRequest('one', 'shared'), turnRequest('two', 'shared')]
  const results = await Promise.allSettled(requests.map(request => open().reserveLifecycle(request.reservation, request)))
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'AGENT_CREATION_OPERATION_CONFLICT' } })
  const winner = requests[results.findIndex(result => result.status === 'fulfilled')]!
  expect(await open().assignExecutorTurn(winner)).toEqual({ id: 'a', attempted: ['a'] })
  await open().releaseLifecycle(winner.reservation)
  expect(await open().loadCreationSessionId('shared')).toBe(winner.reservation.agentSessionId)
  const other = turnRequest('third', 'shared')
  await expect(open().reserveLifecycle(other.reservation, other)).rejects.toMatchObject({ code: 'AGENT_CREATION_OPERATION_CONFLICT' })
  expect(await open().loadCreationCorrelation('third')).toBeNull()
  expect(await open().executorActivity(scope)).toEqual({ active: new Map(), cursor: 'a', last: { id: 'a', attempted: ['a'] } })
}, 60_000)

it.each(['memory', 'file'])('%s fences interleaved ordinary creation and rotation before either can replace the CID owner', async kind => {
  const root = await sandbox(), path = join(root, 'sessions.sqlite'), memory = new AgentMuxMemoryAgentSessionStore()
  const open = () => kind === 'memory' ? memory : new AgentMuxFileAgentSessionStore(path)
  const plain = (agentSessionId: string, createOperationId: string) => ({
    ...scope, kind: 'agent' as const, hostId: 'local', workspacePath: root, agentSessionId, createdAt: 1, updatedAt: 1,
    hookBindingId: 'b'.repeat(43), hookToken: 't'.repeat(43), capabilityHash: 'c'.repeat(43),
    creation: { createOperationId, initialPrompt: 'unknown' as const, agentMuxContext: 'unknown' as const, intentDigest: 'a'.repeat(64) }
  })
  const conflict = { code: 'AGENT_CREATION_OPERATION_CONFLICT' }
  for (const phase of ['reserve', 'assign']) {
    const request = turnRequest('rotate-' + phase, phase)
    expect(await open().loadCreationSessionId(phase)).toBeNull()
    if (phase === 'assign') await open().reserveLifecycle(request.reservation, request)
    const original = plain('ordinary-' + phase, phase)
    await open().compareAndSwap(null, { ...original, run: { runId: 'run-' + phase }, retiredRuns: [] })
    if (phase === 'assign') {
      await expect(open().assignExecutorTurn(request)).rejects.toMatchObject(conflict)
      await open().releaseLifecycle(request.reservation)
    } else await expect(open().reserveLifecycle(request.reservation, request)).rejects.toMatchObject(conflict)
    expect(await open().loadCreationSessionId(phase)).toBe(original.agentSessionId)
    expect(await open().executorActivity(scope)).toEqual({ active: new Map() })
  }
  // A caller that reserved without supplying an intent still cannot prepare a plain
  // creation under a released rotating turn belonging to a different Session.
  const request = turnRequest('rotating', 'reverse')
  await open().reserveLifecycle(request.reservation, request)
  await open().assignExecutorTurn(request)
  await open().releaseLifecycle(request.reservation)
  const { reservation } = turnRequest('ordinary', 'reverse')
  await open().reserveLifecycle(reservation)
  await expect(open().prepareCreate(reservation, plain('ordinary', 'reverse'))).rejects.toMatchObject(conflict)
  await open().releaseLifecycle(reservation)
  expect(await open().loadCreationSessionId('reverse')).toBe('rotating')
}, 60_000)

async function inventory() {
  const root = await sandbox(), data = join(root, 'data')
  await mkdir(data)
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', root)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', root)
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.ndjson'))
  const path = join(data, 'sessions.sqlite'), store = new AgentMuxFileAgentSessionStore(path)
  const base = { label: 'Test', providerId: scope.providerId, command: process.execPath, args: [], env: {}, injectAgentMuxGuide: false }
  const owner = new AgentMuxHostExecutorOwner({ runtimeId: 'inventory', path: join(root, 'registry.json'), catalog: () => [],
    configurations: async () => ({ original: { ...base, rotation }, other: { ...base, rotation }, plain: base }) })
  const client = new AgentMuxClient({ store, hostExecutorOwner: owner })
  cleanup.push(() => client.dispose())
  const list = async () => (await client.listHostExecutors()).executors.map(executor => executor.rotation)
  return { path, store, data, client, list }
}

it.each(['pristine', 'legacy', 'truncated'])('observes a %s store without initializing, converting or salvaging it', async kind => {
  const { path, data, list } = await inventory()
  const original = kind === 'truncated' ? '{"version":5,"sessions":[' :
    JSON.stringify({ version: 5, sessions: [], reservations: [], retiredRuns: [], retiredAgentSessions: [] })
  if (kind !== 'pristine') {
    await writeFile(path, original)
    // dispose() releases lifecycle ownership via the writer. Remove the fixture first.
    cleanup.push(() => rm(path, { force: true }))
  }
  const files = await readdir(data)
  const empty = { ...rotation, nextId: 'a', profiles: rotation.profiles.map(profile => ({ ...profile, active: 0 })) }
  const expected = kind === 'pristine' ? empty : rotation
  expect(await list()).toEqual([expected, expected, undefined])
  expect(await readdir(data)).toEqual(files)
  if (kind !== 'pristine') expect(await readFile(path, 'utf8')).toBe(original)
})

it('shares one committed inventory snapshot and omits optional activity during contention', async () => {
  const { path, store, list, client } = await inventory()
  const request = turnRequest('sid')
  await store.reserveLifecycle(request.reservation, request)
  await store.assignExecutorTurn(request)
  const writer = new DatabaseSync(path)
  cleanup.push(async () => writer.close())
  const close = vi.spyOn(DatabaseSync.prototype, 'close')
  const transaction = vi.spyOn(DatabaseSync.prototype, 'exec')
  await client.listHostExecutors({ executorId: 'plain' })
  expect(close).not.toHaveBeenCalled()
  writer.exec('BEGIN IMMEDIATE')
  try {
    writer.exec('UPDATE executor_turns SET live = 0')
    const [original, other, plain] = await list()
    expect(original).toMatchObject({ nextId: 'b', profiles: [{ active: 1 }, { active: 0 }, { active: 0 }] })
    expect(other).toMatchObject({ nextId: 'a', profiles: [{ active: 0 }, { active: 0 }, { active: 0 }] })
    expect(plain).toBeUndefined()
    expect(close).toHaveBeenCalledOnce()
    expect(transaction.mock.calls.filter(([sql]) => sql === 'BEGIN')).toHaveLength(1)
  } finally { writer.exec('ROLLBACK') }
  close.mockClear()
  writer.exec('BEGIN EXCLUSIVE')
  try {
    expect(await list()).toEqual([rotation, rotation, undefined])
    expect(close).toHaveBeenCalledOnce()
  } finally { writer.exec('ROLLBACK') }
  expect((await list())[0]?.nextId).toBe('b')
  writer.exec("UPDATE executor_turns SET attempted = '[]'")
  const [damaged, healthy] = await list()
  expect(parseAgentExecutorRotationSummary(damaged)).toEqual(rotation)
  expect(parseAgentExecutorRotationSummary(healthy)).toMatchObject({ nextId: 'a', profiles: [{ active: 0 }, { active: 0 }, { active: 0 }] })
})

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

it('rejects a switch to the base command on retry and keeps both the original and independent creations usable', async () => {
  const { root, client, input, inner, store } = await runtime()
  const command = join(root, 'repaired-node'), createOperationId = 'retry-profile'
  const request = { ...input, createOperationId, executorRotation: { ...rotation, fallback: false,
    profiles: [{ id: 'a', label: 'Alpha', command }, { id: 'b', label: 'Beta' }] } }
  const start = vi.spyOn(inner.kernel, 'startPrepared')
  const agentSessionId = 'original-explicit'
  await expect(client.createAgentWithDelivery({ ...request, agentSessionId })).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND' })
  expect(await client.resolveAgentCreationSessionId(createOperationId)).toBe(agentSessionId)
  await expect(client.createAgentWithDelivery(request)).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND' })
  await expect(client.createAgentWithDelivery({ ...request, agentSessionId: 'replacement' })).rejects.toMatchObject({
    code: 'AGENT_CREATION_OPERATION_CONFLICT', controlFailure: { disposition: 'not_applied', confirmedInputBytes: null }
  })
  await expect(client.createAgentWithDelivery({ ...input, createOperationId })).rejects.toMatchObject({
    code: 'AGENT_CREATION_OPERATION_CONFLICT', creationFailure: { disposition: 'not_applied' }
  })
  expect(start).not.toHaveBeenCalled()
  expect(await store.executorActivity(scope)).toEqual({ active: new Map(), cursor: 'a', last: { id: 'a', attempted: ['a'] } })
  const independent = await client.createAgentWithDelivery({ ...input, createOperationId: 'independent' })
  expect(independent.creation.executorProfile).toBeUndefined()
  await symlink(process.execPath, command)
  const retry = await client.createAgentWithDelivery(request)
  expect(retry.session.agentSessionId).toBe(agentSessionId)
  expect(retry.creation.executorProfile).toEqual({ id: 'a', label: 'Alpha', strategy: 'round-robin', attempted: ['a'] })
  expect(start).toHaveBeenCalledTimes(2)
  expect((await store.executorActivity(scope)).active).toEqual(new Map([['a', 1]]))
}, 90_000)

it('keeps the original lookup indexed and its retained receipt constant as unrelated work and retired history grow', async () => {
  const file = join(await sandbox(), 'sessions.sqlite')
  const store = new AgentMuxFileAgentSessionStore(file)
  const request = turnRequest('cost-test')
  const { reservation, createOperationId } = request
  await store.reserveLifecycle(reservation, request)
  const choice = await store.assignExecutorTurn(request)
  const db = new DatabaseSync(file)
  cleanup.push(async () => db.close())
  const sample = () => {
    const queries = vi.spyOn(db, 'prepare')
    const value = previewExecutorRotation(rotation, executorActivityReader(db)(scope))
    expect(executorCreationSessionId(db, createOperationId)).toBe(reservation.agentSessionId)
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
  const index = db.prepare('INSERT INTO executor_turn_creations VALUES (?,?)')
  db.exec('BEGIN')
  for (let i = 1; i <= 2048; i++) {
    add.run(-i, 'old-' + i, i % 2 ? original.scope! : 'unrelated', 's-' + i, 'a'.repeat(64), 'z', '["z"]', i % 2 ? 0 : 1)
    index.run('cid-' + i, 'old-' + i)
  }
  db.exec('COMMIT')
  expect(sample()).toEqual(before)
  // A pre-index database still has its original lifecycle key. Replay adds the CID lookup in place.
  db.exec('DROP TABLE executor_turn_creations')
  expect(executorCreationSessionId(db, createOperationId)).toBeUndefined()
  expect(await store.assignExecutorTurn(request)).toEqual({ ...choice, replayed: true })
  expect(executorCreationSessionId(db, createOperationId)).toBe(reservation.agentSessionId)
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
