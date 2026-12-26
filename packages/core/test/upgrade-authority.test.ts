import { mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxCreationAuthority } from '../src/agent-creation-authority.js'
import * as sessionDatabase from '../src/agent-session-database.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { assertUpgradeAuthority, inspectUpgradeAuthority, parseUpgradeAuthoritySnapshot } from '../src/upgrade-authority.js'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture() {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'authority-upgrade-'))
  roots.push(stateDirectory)
  const storePath = join(stateDirectory, 'agent-sessions.json')
  const location = { stateDirectory, storePath }
  const runtimeId = 'test-target'
  const target = new AgentMuxCreationAuthority({ runtimeId, stateDirectory })
  const inspect = () => inspectUpgradeAuthority(location)
  const user = { kind: 'user' as const, id: 'fixture' }
  async function start() {
    const original = await target.identity()
    const store = new AgentMuxFileAgentSessionStore(storePath)
    await store.initializeRuntimeAddress(async () => ({ runtimeId, signerPublicKey: original.publicKey }))
    return original
  }
  async function approval(name: string, sourceRuntimeId = 'test-source') {
    const source = new AgentMuxCreationAuthority({ runtimeId: sourceRuntimeId, stateDirectory: join(stateDirectory, name) })
    const peer = await source.identity()
    return { sourceRuntimeId, publicKey: peer.publicKey, targetRuntimeId: runtimeId, targetKeyFingerprint: (await target.identity()).fingerprint }
  }
  return { target, user, location, inspect, approval, start }
}

it('leaves first use empty and reads original pins without exporting keys, paths or principals', async () => {
  const f = await fixture(), empty = await f.inspect()
  expect(await readdir(f.location.stateDirectory)).toEqual([])
  expect(empty.runtimeId).toBeNull()
  const target = await f.start()
  assertUpgradeAuthority(empty, await f.inspect())
  const pin = await f.approval('a')
  await f.target.trust(pin, f.user)
  await f.target.trustMessageSource(pin, f.user)
  const original = await f.inspect()
  expect(original.signer).toBe(target.fingerprint)
  expect(original.runtimeId).toBe(target.runtimeId)
  const serialized = JSON.stringify(original)
  for (const detail of [pin.publicKey, pin.sourceRuntimeId, target.publicKey, f.location.stateDirectory, f.user.id])
    expect(serialized).not.toContain(detail)
  assertUpgradeAuthority(parseUpgradeAuthoritySnapshot(JSON.parse(serialized)), await f.inspect())
  for (const wrong of [{ ...original, messages: undefined }, { ...original, extra: true }, { ...original, relay: 'missing' }])
    expect(() => parseUpgradeAuthoritySnapshot(wrong)).toThrow()
})

it.each(['released', 'new message grant', 'held'] as const)('checks the original authority across a SQLite write lock (%s)', async scenario => {
  const f = await fixture(), target = await f.start(), pin = await f.approval('a')
  await f.target.trust(pin, f.user)
  await f.target.trustMessageSource(pin, f.user)
  const before = await f.inspect()
  expect(before).toMatchObject({ runtimeId: target.runtimeId, signer: target.fingerprint })
  const writer = new DatabaseSync(f.location.storePath)
  const read = sessionDatabase.inspectSessionRuntimeBinding
  // Release only after the real read encounters SQLITE_BUSY, then propagate that same failure.
  const reader = vi.spyOn(sessionDatabase, 'inspectSessionRuntimeBinding')
  reader.mockImplementationOnce(path => read(path).catch(async error => {
    if (error.errcode !== 5 || scenario === 'held') throw error
    if (scenario === 'new message grant') await f.target.trustMessageSource(await f.approval('b', 'another-source'), f.user)
    writer.exec('COMMIT')
    throw error
  }))
  try {
    writer.exec('BEGIN EXCLUSIVE')
    if (scenario === 'held') {
      await expect(f.inspect()).rejects.toMatchObject({ code: 'UPGRADE_AUTHORITY_UNCONFIRMED' })
      expect(reader.mock.calls.length).toBeGreaterThan(1)
    } else {
      const after = await f.inspect()
      expect(writer.isTransaction).toBe(false)
      expect(reader.mock.calls.length).toBeGreaterThan(1)
      expect(after).toEqual(await f.inspect())
      if (scenario === 'released') expect(after).toEqual(before)
      else expect(() => assertUpgradeAuthority(before, after)).toThrow('messages')
    }
  } finally { writer.close() }
})

it('does not retry a busy failure closing the original reader', async () => {
  const f = await fixture()
  await f.start()
  const close = DatabaseSync.prototype.close
  const reader = vi.spyOn(sessionDatabase, 'inspectSessionRuntimeBinding')
  const release = vi.spyOn(DatabaseSync.prototype, 'close').mockImplementationOnce(function (this: DatabaseSync) {
    close.call(this)
    throw Object.assign(new Error('Unconfirmed close'), { errcode: 5 })
  })
  await expect(f.inspect()).rejects.toMatchObject({ code: 'UPGRADE_AUTHORITY_UNCONFIRMED' })
  expect(release).toHaveBeenCalledTimes(1)
  expect(reader).toHaveBeenCalledTimes(1)
})

it('checks a Store without a runtime address in one read', async () => {
  const f = await fixture(), empty = await f.inspect()
  const db = await sessionDatabase.openSessionDatabase(f.location.storePath, () => { throw new Error('Unexpected legacy import') })
  db.close()
  const release = vi.spyOn(DatabaseSync.prototype, 'close')
  expect(await f.inspect()).toEqual(empty)
  expect(release).toHaveBeenCalledTimes(1)
})

it.each(['creation', 'messages'] as const)('rejects a missing, added or replaced %s source while preserving the other purpose', async purpose => {
  const f = await fixture()
  await f.start()
  const original = await f.approval('a')
  const register = purpose === 'creation' ? f.target.trust.bind(f.target) : f.target.trustMessageSource.bind(f.target)
  if (purpose === 'creation') await f.target.trustMessageSource(original, f.user)
  else await f.target.trust(original, f.user)
  const other = await f.inspect()
  const retained = await register(original, f.user)
  const before = await f.inspect()
  expect(() => assertUpgradeAuthority(other, before)).toThrow(purpose)
  if (purpose === 'messages') {
    const expected = { ...original, expectedSourceKeyFingerprint: retained.fingerprint }
    await f.target.trustMessageSource({ ...expected, disabled: true }, f.user)
    const blocked = await f.inspect()
    expect(() => assertUpgradeAuthority(before, blocked)).toThrow('messages')
    await f.target.trustMessageSource({ ...expected, disabled: false }, f.user)
    expect(await f.inspect()).toEqual(before)
  }
  const next = await f.approval('b')
  await register({ ...next, expectedSourceKeyFingerprint: retained.fingerprint }, f.user)
  const changed = await f.inspect()
  expect(() => assertUpgradeAuthority(before, changed)).toThrow(purpose)
  const directory = join(f.location.stateDirectory, purpose === 'creation' ? 'agent-creation-trusted-sources' : 'agent-message-trusted-sources')
  await rename(directory, directory + '.held')
  const missing = await f.inspect()
  expect(missing).toEqual(other)
  expect(() => assertUpgradeAuthority(before, missing)).toThrow(purpose)
  expect(await readdir(f.location.stateDirectory)).not.toContain(directory.split('/').pop())
})

it('does not remint an unavailable signer or treat a corrupt record as an empty profile', async () => {
  const f = await fixture()
  await f.start()
  const base = f.location.stateDirectory
  await f.target.trust(await f.approval('a'), f.user)
  const file = join(base, 'agent-creation-identity.json')
  await rename(file, file + '.held')
  await rename(file + '.original', file + '.original.held')
  await expect(f.inspect()).rejects.toMatchObject({ code: 'UPGRADE_AUTHORITY_UNCONFIRMED' })
  expect(await readdir(base)).not.toContain('agent-creation-identity.json')
  await rename(file + '.held', file)
  await f.inspect()
  await writeFile(join(base, 'agent-creation-trusted-sources', 'invalid.json'), '{}')
  await expect(f.inspect()).rejects.toMatchObject({ code: 'UPGRADE_AUTHORITY_UNCONFIRMED' })
})
