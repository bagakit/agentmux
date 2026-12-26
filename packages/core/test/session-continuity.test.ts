import { afterEach, beforeEach, expect, it } from 'vitest'
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentMuxFileAgentSessionStore as Store } from '../src/agent-session-store.js'
import { currentRunBinding } from '../src/terminal-input-revision.js'
import { inspectInstalledRuntimeBinding, prepareRuntimeAddress } from '../src/runtime-address-initialization.js'
import { readSessionWitness, sessionWitnessPath } from '../src/session-continuity.js'

let root: string, directory: string, logical: string, physical: string, early: string, witness: string
let store: Store
const location = () => ({ stateDirectory: directory, storePath: logical })
const session = { kind: 'agent' as const, agentSessionId: 'original', providerId: 'codex', executorId: 'codex',
  hostId: 'local', workspacePath: tmpdir(), run: { runId: 'original-run' }, retiredRuns: [],
  hookBindingId: 'binding', hookToken: 'token', createdAt: 100, updatedAt: 100 }
const address = async () => ({ runtimeId: 'original-runtime', signerPublicKey: null })
const unavailable = { code: 'AGENT_SESSION_STORE_UNAVAILABLE' }
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'amx-continuity-'))
  directory = join(root, 'profile')
  logical = join(directory, 'agent-sessions.json')
  physical = join(directory, 'agent-sessions.sqlite')
  early = join(root, 'original.sqlite')
  store = new Store(logical)
  await store.initializeRuntimeAddress(address)
  witness = sessionWitnessPath(logical)!
  await copyFile(physical, early)
  await store.compareAndSwap(null, session)
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('keeps the original address after profile loss, with no empty catalog or raw Terminal substitution', async () => {
  const saved = join(root, 'saved')
  await rename(directory, saved)
  await expect(inspectInstalledRuntimeBinding(location())).rejects.toMatchObject(unavailable)
  await expect(prepareRuntimeAddress(location())).rejects.toMatchObject(unavailable)
  const replacement = new Store(logical)
  await expect(replacement.initializeRuntimeAddress(address)).rejects.toMatchObject(unavailable)
  await expect(replacement.loadMetadata()).rejects.toMatchObject(unavailable)
  expect(() => replacement[currentRunBinding](session.run.runId)).toThrow(/missing/)
  await expect(lstat(physical)).rejects.toMatchObject({ code: 'ENOENT' })
  const sibling = new Store(join(root, 'another', 'agent-sessions.json'))
  await expect(sibling.loadMetadata()).resolves.toEqual([])
  await rm(directory, { recursive: true, force: true })
  await rename(saved, directory)
  await expect(replacement.hasAgentRun(session.run)).resolves.toBe(true)
})

it('cannot bypass the original profile by redirecting its name to a fresh directory', async () => {
  await rename(directory, join(root, 'retained'))
  const blank = join(root, 'blank')
  await mkdir(blank)
  await symlink(blank, directory)
  await expect(prepareRuntimeAddress(location())).rejects.toMatchObject(unavailable)
  await expect(new Store(logical).initializeRuntimeAddress(address)).rejects.toMatchObject(unavailable)
  await expect(lstat(physical)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(['logical', 'folder alias', 'physical only'] as const)('rejects a same-incarnation rollback via %s before observation, writing or backup', async mode => {
  const saved = join(root, 'latest')
  await rename(physical, saved)
  await copyFile(early, physical)
  let path = logical
  if (mode === 'physical only') { await unlink(logical); path = physical }
  if (mode === 'folder alias') {
    await symlink(directory, join(root, 'alias'))
    path = join(root, 'alias', 'agent-sessions.json')
  }
  const reopened = new Store(path)
  await expect(inspectInstalledRuntimeBinding({ ...location(), storePath: path })).rejects.toMatchObject(unavailable)
  await expect(reopened.loadMetadata()).rejects.toMatchObject(unavailable)
  await expect(reopened.hasAgentRun(session.run)).rejects.toMatchObject(unavailable)
  expect(() => reopened[currentRunBinding](session.run.runId)).toThrow(/predates/)
  await expect(reopened.compareAndSwap(null, session)).rejects.toMatchObject(unavailable)
  await expect(reopened.captureRecovery(join(root, 'backup'))).rejects.toMatchObject(unavailable)
  expect((await readFile(physical)).equals(await readFile(early))).toBe(true)
  await rename(saved, physical)
  await expect(reopened.hasAgentRun(session.run)).resolves.toBe(true)
})

it('preserves protected authority when a witness disappears or is replaced by a broken alias', async () => {
  const saved = witness + '.saved'
  await rename(witness, saved)
  await expect(store.loadMetadata()).rejects.toMatchObject(unavailable)
  await expect(store.initializeRuntimeAddress(address)).rejects.toMatchObject(unavailable)
  await symlink('missing', witness)
  await expect(store.hasAgentRun(session.run)).rejects.toThrow()
  expect(() => store[currentRunBinding](session.run.runId)).toThrow()
  await unlink(witness)
  await rename(saved, witness)
  await expect(store.loadMetadata()).resolves.toMatchObject([session])
})

it('reconfirms a newer committed cut on startup after a lost witness acknowledgement, without repeating creation', async () => {
  const old = await readFile(witness)
  const saved = join(root, 'saved')
  await copyFile(physical, saved)
  await store.retainAgentIdentity(session.agentSessionId)
  const expected = await readSessionWitness(logical)
  await writeFile(witness, old)
  const next = new Store(logical)
  await expect(next.initializeRuntimeAddress(async () => { throw Error('unexpected initialization') })).resolves.toEqual(await address())
  expect(await readSessionWitness(logical)).toEqual(expected)
  await copyFile(saved, physical)
  await expect(next.loadMetadata()).rejects.toMatchObject(unavailable)
})

it('covers cancellation and input cuts while avoiding independent witness writes for unchanged metadata updates', async () => {
  const witnessFile = await lstat(witness, { bigint: true })
  for (let i = 0; i < 12; i++) {
    const current = (await store.loadMetadata())[0]!
    await store.compareAndSwap(current, { ...current, updatedAt: current.updatedAt + 1 })
  }
  expect(await lstat(witness, { bigint: true })).toMatchObject({ ino: witnessFile.ino, mtimeNs: witnessFile.mtimeNs })
  const before = (await readSessionWitness(logical))!
  await store.admitCreationCancellation({ runtimeId: 'original-runtime', agentSessionId: 'another', createOperationId: 'requested', operationId: 'cancel' })
  const cancelled = (await readSessionWitness(logical))!
  expect(cancelled.revision).toBeGreaterThan(before.revision)
  await store.admitRecoveryInputCut({ operationId: 'hold', sourceSHA256: '1'.repeat(64) })
  expect((await readSessionWitness(logical))!.revision).toBeGreaterThan(cancelled.revision)
})

it('pins a profile originally registered through a link and refuses its replacement', async () => {
  const profile = join(root, 'original-alias'), leaf = join(profile, 'agent-sessions.json')
  await mkdir(profile + '-one')
  await symlink(profile + '-one', profile)
  await new Store(leaf).compareAndSwap(null, session)
  await expect(new Store(leaf).hasAgentRun(session.run)).resolves.toBe(true)
  await unlink(profile)
  await mkdir(profile + '-two')
  await symlink(profile + '-two', profile)
  await expect(new Store(leaf).loadMetadata()).rejects.toMatchObject(unavailable)
  await expect(lstat(leaf)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects a prior signer generation and keeps a confirmed replacement retry idempotent', async () => {
  const rotation = { operationId: 'proven', runtimeId: 'original-runtime', publicKey: 'next-key', previousKey: null }
  await copyFile(physical, early)
  await store.commitSignerReplacement(rotation)
  const saved = await readSessionWitness(logical)
  await store.commitSignerReplacement(rotation)
  expect(await readSessionWitness(logical)).toEqual(saved)
  await copyFile(early, physical)
  await expect(store.signerReplacement(rotation.operationId)).rejects.toMatchObject(unavailable)
})
