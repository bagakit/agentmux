import { createRelayMeshIdentity } from '@agentmux/relay/gateway'
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { parseAuthorityHistory, parseAuthorityHistoryInput } from '../src/agent-authority-history.js'
import { AgentMuxCreationAuthority, agentSignerFingerprint, mintAgentSigner } from '../src/agent-creation-authority.js'

// Never consult the machine's live peer bindings for disposable test keys.
vi.mock('../src/mesh-peer-owner.js', () => ({ inspectMeshPeerBinding: async () => null }))
const directories: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})
async function fixture() {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'authority-history-'))
  directories.push(stateDirectory)
  const runtimeId = 'target-runtime', sourceRuntimeId = 'source-runtime'
  const owner = () => new AgentMuxCreationAuthority({ stateDirectory, runtimeId })
  const target = owner(), key = mintAgentSigner(sourceRuntimeId)
  const principal = { kind: 'user' as const, id: 'private-test-operator' }
  const pin = async () => ({ targetRuntimeId: runtimeId, targetKeyFingerprint: (await target.identity()).fingerprint,
    sourceRuntimeId, publicKey: key.publicKey })
  const file = async (purpose: string) => {
    const folder = join(stateDirectory, purpose)
    return join(folder, (await readdir(folder))[0]!)
  }
  return { stateDirectory, target, owner, key, principal, pin, file, db: join(stateDirectory, 'agent-authority-history.sqlite') }
}

it('queries without creating signing material, history, approvals or peer keys', async () => {
  const f = await fixture()
  expect(await f.target.authorityHistory()).toEqual({
    runtimeId: f.target.runtimeId, history: 'absent', comparison: null, events: [], nextBefore: null,
    observations: { signer: 'confirmed', meshPeer: 'confirmed', creation: 'confirmed', messages: 'confirmed' }
  })
  expect(await readdir(f.stateDirectory)).toEqual([])
})

it('retains the last confirmed signer until the same Runtime adopts the replacement public key', async () => {
  const f = await fixture(), original = await f.target.identity()
  let binding = original.publicKey
  const owner = new AgentMuxCreationAuthority({ stateDirectory: f.stateDirectory, runtimeId: original.runtimeId, expectedPublicKey: () => binding })
  await owner.recordAuthorityObservation()
  const next = mintAgentSigner(original.runtimeId), path = join(f.stateDirectory, 'agent-creation-identity.json')
  for (const file of [path, path + '.original']) await writeFile(file, JSON.stringify(next), { mode: 0o600 })
  await owner.recordAuthorityObservation()
  const unconfirmed = await owner.authorityHistory()
  expect(unconfirmed).toMatchObject({ observations: { signer: 'unavailable' }, comparison: null })
  expect(unconfirmed.events).toMatchObject([{ purpose: 'signer', kind: 'observed', fingerprint: original.fingerprint }])
  binding = next.publicKey
  expect((await owner.authorityHistory()).comparison).toEqual({ added: 0, missing: 0, changed: 1 })
  await owner.recordAuthorityObservation()
  const observed = await owner.authorityHistory()
  expect(observed.comparison).toEqual({ added: 0, missing: 0, changed: 0 })
  expect(observed.events[0]).toMatchObject({ purpose: 'signer', kind: 'changed',
    previousFingerprint: original.fingerprint, fingerprint: agentSignerFingerprint(next.publicKey) })
})

it.each(['hard-link', 'other-owner'])('leaves an unrelated %s journal untouched without blocking authorization', async shape => {
  const f = await fixture(), pin = await f.pin()
  const unrelated = join(f.stateDirectory, 'unrelated')
  await writeFile(f.db, '', { mode: 0o600 })
  if (shape === 'hard-link') await link(f.db, unrelated)
  else vi.spyOn(process as Required<Pick<NodeJS.Process, 'getuid'>>, 'getuid').mockReturnValue((await lstat(f.db)).uid + 1)
  await f.target.recordAuthorityObservation()
  expect(await f.target.trust(pin, f.principal)).toMatchObject({ sourceRuntimeId: pin.sourceRuntimeId })
  expect(await f.target.authorityHistory()).toMatchObject({ history: 'unavailable', comparison: null })
  expect(await readFile(shape === 'hard-link' ? unrelated : f.db, 'utf8')).toBe('')
})

it('distinguishes explicit approvals and reviewed updates from retries across purposes and restarts', async () => {
  const f = await fixture(), pin = await f.pin()
  await f.target.recordAuthorityObservation()
  const initial = await f.target.trust(pin, f.principal)
  await f.target.trustMessageSource(pin, f.principal)
  const next = mintAgentSigner(pin.sourceRuntimeId)
  const change = { ...pin, publicKey: next.publicKey, expectedSourceKeyFingerprint: initial.fingerprint }
  const approved = await f.target.trust(change, f.principal)
  await f.target.trust(change, f.principal)
  await expect(f.target.trust({ ...pin, expectedSourceKeyFingerprint: initial.fingerprint }, f.principal)).rejects.toMatchObject({
    code: 'AGENT_CREATION_SOURCE_KEY_CONFLICT'
  })
  const restarted = f.owner()
  await restarted.recordAuthorityObservation()
  const first = await restarted.authorityHistory({ limit: 2 })
  expect(first.comparison).toEqual({ added: 0, changed: 0, missing: 0 })
  expect(first.events).toMatchObject([
    { kind: 'updated', purpose: 'agent-creation', sourceRuntimeId: pin.sourceRuntimeId,
      previousFingerprint: initial.fingerprint, fingerprint: approved.fingerprint, registeredAt: approved.registeredAt },
    { kind: 'approved', purpose: 'agent-message', fingerprint: initial.fingerprint }
  ])
  const second = await restarted.authorityHistory({ before: first.nextBefore! })
  expect(second.events).toMatchObject([
    { kind: 'approved', purpose: 'agent-creation', fingerprint: initial.fingerprint },
    { kind: 'observed', purpose: 'signer', sourceRuntimeId: null, fingerprint: pin.targetKeyFingerprint }
  ])
  expect(second.nextBefore).toBeNull()
  const foreign = new AgentMuxCreationAuthority({ stateDirectory: f.stateDirectory, runtimeId: 'different-owner' })
  expect((await foreign.authorityHistory()).events).toEqual([])
  const data = await readFile(f.db)
  for (const secret of [pin.publicKey, next.publicKey, f.key.privateKey, f.principal.id, f.stateDirectory]) {
    expect(data.includes(secret)).toBe(false)
    expect(JSON.stringify(first)).not.toContain(secret)
  }
  expect(() => parseAuthorityHistory({ ...first, events: [...first.events].reverse() })).toThrow()
  expect(() => parseAuthorityHistory({ ...first, nextBefore: first.events[0]!.sequence })).toThrow()
  expect(() => parseAuthorityHistory({ ...first, events: [{ ...first.events[0], privateKey: f.key.privateKey }] })).toThrow()
  expect(() => parseAuthorityHistory({ ...first, comparison: { added: -1, changed: 0, missing: 0 } })).toThrow()
  for (const query of [{ limit: 0 }, { before: -1 }, { limit: 201 }, { before: 'last' }, { unrecognized: true }]) {
    expect(() => parseAuthorityHistoryInput(query)).toThrow()
  }
})

it('does not backfill approvals, convert read failures to revocation or authorize restored files', async () => {
  const f = await fixture(), pin = await f.pin()
  await mkdir(f.db)
  const original = await f.target.trust(pin, f.principal)
  await f.target.trustMessageSource(pin, f.principal)
  expect((await f.target.authorityHistory()).history).toBe('unavailable')
  await rm(f.db, { recursive: true })
  await f.target.recordAuthorityObservation()
  const baseline = await f.target.authorityHistory()
  expect(baseline.events).toHaveLength(3)
  expect(baseline.events.every(event => event.kind === 'observed')).toBe(true)
  const file = await f.file('agent-creation-trusted-sources'), message = await f.file('agent-message-trusted-sources')
  const messageBytes = await readFile(message)
  await writeFile(file, 'incomplete')
  await rm(message)
  await f.target.recordAuthorityObservation()
  const broken = await f.target.authorityHistory()
  expect(broken).toMatchObject({ observations: { creation: 'unavailable', messages: 'confirmed' }, comparison: null })
  expect(broken.events).toHaveLength(4)
  expect(broken.events[0]).toMatchObject({ purpose: 'agent-message', kind: 'missing', previousFingerprint: original.fingerprint })
  expect(await f.target.listTrustedMessageSources()).toEqual([])
  const key = mintAgentSigner(pin.sourceRuntimeId), fingerprint = agentSignerFingerprint(key.publicKey)
  await writeFile(file, JSON.stringify({ ...original, publicKey: key.publicKey, fingerprint }))
  await writeFile(message, messageBytes)
  const comparison = await f.target.authorityHistory()
  expect(comparison.comparison).toEqual({ added: 1, missing: 0, changed: 1 })
  expect(comparison.events).toEqual(broken.events)
  await f.target.recordAuthorityObservation()
  expect((await f.target.authorityHistory()).events.slice(0, 2)).toMatchObject([
    { kind: 'reappeared', purpose: 'agent-message', fingerprint: original.fingerprint },
    { kind: 'changed', purpose: 'agent-creation', previousFingerprint: original.fingerprint, fingerprint }
  ])
})

it('observes signer loss without repair and peer changes without logging epochs', async () => {
  const f = await fixture(), signer = await f.target.identity()
  const peer = join(f.stateDirectory, 'mesh-network-peer.json'), anchor = join(f.stateDirectory, 'mesh-network-identity.json')
  const writePeer = async (value: ReturnType<typeof createRelayMeshIdentity>, epoch: number) => {
    await writeFile(peer, JSON.stringify({ schema: 'agentmux.mesh-peer.v1', ...value, epoch, reservationId: null }), { mode: 0o600 })
    await writeFile(anchor, JSON.stringify({ schema: 'agentmux.mesh-identity.v1', peerId: value.peerId, publicKey: value.publicKey }), { mode: 0o600 })
  }
  const first = createRelayMeshIdentity(), next = createRelayMeshIdentity()
  await writePeer(first, 1)
  await f.target.recordAuthorityObservation()
  await writePeer(first, 2)
  await f.target.recordAuthorityObservation()
  expect((await f.target.authorityHistory()).events).toHaveLength(2)
  const path = join(f.stateDirectory, 'agent-creation-identity.json')
  await rm(path)
  await rm(path + '.original')
  await writePeer(next, 1)
  expect((await f.target.authorityHistory()).comparison).toEqual({ added: 0, missing: 1, changed: 1 })
  await f.target.recordAuthorityObservation()
  expect((await f.target.authorityHistory()).events.slice(0, 2)).toMatchObject([
    { kind: 'changed', purpose: 'mesh-peer', previousFingerprint: first.peerId, fingerprint: next.peerId },
    { kind: 'missing', purpose: 'signer', previousFingerprint: signer.fingerprint, fingerprint: null }
  ])
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(path + '.original')).rejects.toMatchObject({ code: 'ENOENT' })
  const contents = await readFile(f.db)
  expect(contents.includes(next.secretKey)).toBe(false)
  expect(contents.includes(first.publicKey)).toBe(false)
})

it('discards a slow observation when a concurrent approval has already committed', async () => {
  const f = await fixture(), pin = await f.pin()
  let start!: () => void, resume!: () => void
  const started = new Promise<void>(resolve => { start = resolve })
  const paused = new Promise<void>(resolve => { resume = resolve })
  vi.spyOn(f.target, 'listTrusted').mockImplementationOnce(async () => { start(); await paused; return [] })
  const observation = f.target.recordAuthorityObservation()
  await started
  await f.target.trust(pin, f.principal)
  resume()
  await observation
  expect((await f.target.authorityHistory()).events).toMatchObject([{ kind: 'approved', purpose: 'agent-creation' }])
})

it('compares against the last retained fingerprint after consecutive journal failures without inventing approvals', async () => {
  const f = await fixture(), pin = await f.pin()
  await f.target.recordAuthorityObservation()
  const original = await f.target.trust(pin, f.principal)
  const saved = join(f.stateDirectory, 'retained-journal')
  await rename(f.db, saved)
  await mkdir(f.db)
  const replace = (previous: string) => f.target.trust({ ...pin, expectedSourceKeyFingerprint: previous,
    publicKey: mintAgentSigner(pin.sourceRuntimeId).publicKey }, f.principal)
  const first = await replace(original.fingerprint), second = await replace(first.fingerprint)
  const unknown = await f.target.authorityHistory()
  expect(unknown).toMatchObject({ history: 'unavailable', comparison: null, observations: { creation: 'confirmed' } })
  await rm(f.db, { recursive: true })
  await rename(saved, f.db)
  expect((await f.target.authorityHistory()).comparison).toEqual({ added: 0, missing: 0, changed: 1 })
  await f.target.recordAuthorityObservation()
  const records = (await f.target.authorityHistory()).events.filter(event => event.purpose === 'agent-creation')
  expect(records).toMatchObject([
    { kind: 'changed', fingerprint: second.fingerprint, previousFingerprint: original.fingerprint },
    { kind: 'approved', fingerprint: original.fingerprint }
  ])
})
