import { promises as fs } from 'node:fs'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { openDemandStore } from '../src/demand-store.js'
let root: string, store: ReturnType<typeof openDemandStore>
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'demand-relations-')); store = openDemandStore({ root }) })
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }) })
it('collaboration atomic relation CAS admits one complete collection without losing original historical refs', async () => {
  await seedStoredDemand(store, { id: 'goal', title: 'Original', sessionIds: ['host/original-history'] })
  const original = (await store.get('goal'))!, observed: unknown[] = []
  const off = store.subscribe(snapshot => observed.push(snapshot.demands[0]))
  const results = await Promise.allSettled([
    store.update('goal', { assigneeSessionIds: ['a', 'b'], supervisorSessionId: 'a' }, { expectedUpdatedAt: original.updatedAt }),
    store.update('goal', { assigneeSessionIds: ['c'], supervisorSessionId: 'c' }, { expectedUpdatedAt: original.updatedAt })
  ]); off()
  expect(results.map(item => item.status).sort()).toEqual(['fulfilled', 'rejected'])
  const saved = (await store.get('goal'))!
  expect(saved.assigneeSessionIds.includes(saved.supervisorSessionId!)).toBe(true)
  expect(saved.sessionIds).toContain('host/original-history')
  expect(observed).toHaveLength(1); expect(observed[0]).toEqual(saved)
  const bytes = await readFile(store.storePath, 'utf8')
  await expect(store.update('goal', { assigneeSessionIds: [], supervisorSessionId: saved.supervisorSessionId })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(store.unlinkSession('goal', saved.supervisorSessionId!)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect(await readFile(store.storePath, 'utf8')).toBe(bytes)
  await store.update('goal', { assigneeSessionIds: [], supervisorSessionId: null }, { expectedUpdatedAt: saved.updatedAt })
  expect((await store.get('goal'))!.sessionIds).toEqual(saved.sessionIds)
})
it('collaboration legacy disk retains Executor and unknown history without inferring a responsible Session or provenance', async () => {
  await seedStoredDemand(store, { id: 'goal', title: 'Legacy', sessionIds: ['unknown/old-agent'] })
  const disk = JSON.parse(await readFile(store.storePath, 'utf8')), goal = disk.demands[0]
  delete goal.assigneeSessionIds; delete goal.supervisorSessionId; delete goal.participations
  goal.executorId = 'old-launch-template'; await writeFile(store.storePath, JSON.stringify(disk))
  expect(await store.get('goal')).toMatchObject({ executorId: 'old-launch-template', assigneeSessionIds: [], supervisorSessionId: null, participations: [], sessionIds: ['unknown/old-agent'] })
  await store.update('goal', { assigneeSessionIds: ['new-responsible'], supervisorSessionId: 'new-responsible' })
  expect((await store.get('goal'))!).toMatchObject({ executorId: 'old-launch-template', sessionIds: ['unknown/old-agent', 'new-responsible'] })
  expect((await store.get('goal'))!.creationOrigin).toBeUndefined()
  await expect(store.create({ title: 'Forbidden new template owner', executorId: 'old-launch-template' } as any)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
})
it('collaboration trusted creation eligibility respects manual null and records policy-off original participants without applying a default', async () => {
  const source = { kind: 'create' as const, agentSessionId: 'exact-agent', hostId: 'local', entryPoint: 'authenticated-create' }
  const on = await store.create({ title: 'Source not yet available' }, { operationId: 'on-create', creationOrigin: { requesterAsSupervisor: true } })
  expect(on.demand.creationOrigin).toEqual({ operationId: 'on-create', requesterAsSupervisor: true, requesterParticipationId: null, supervisorDefaultPending: true })
  expect(on.demand.assigneeSessionIds).toEqual([]); expect(on.demand.sessionIds).toEqual([])
  await store.update(on.demand.id, { supervisorSessionId: null }, { expectedUpdatedAt: on.demand.updatedAt })
  expect((await store.get(on.demand.id))!.creationOrigin!.supervisorDefaultPending).toBe(false)
  const manual = await store.create({ title: 'Explicit clear', supervisorSessionId: null }, { creationOrigin: { requesterAsSupervisor: true } })
  expect(manual.demand.creationOrigin!.supervisorDefaultPending).toBe(false)
  const bound = await store.create({ title: 'Exact trusted requester' }, { operationId: 'bound-create', participation: source, creationOrigin: { requesterAsSupervisor: true } })
  expect(bound.demand.creationOrigin).toEqual({ operationId: 'bound-create', requesterAsSupervisor: true, requesterParticipationId: bound.demand.participations[0]!.id, supervisorDefaultPending: false })
  expect(bound.demand.supervisorSessionId).toBe('exact-agent')
  expect(bound.demand.assigneeSessionIds).toEqual(['exact-agent'])
  expect(bound.demand.sessionIds).toEqual(['exact-agent'])
  const off = await store.create({ title: 'Policy off' }, { operationId: 'off-create', creationOrigin: { requesterAsSupervisor: false } })
  const participant = await store.recordParticipation(off.demand.id, source, { operationId: 'off-create', expectedUpdatedAt: off.demand.updatedAt })
  expect(participant.demand.creationOrigin!.supervisorDefaultPending).toBe(false)
  expect(participant.demand.participations).toMatchObject([{ kind: 'create', agentSessionId: 'exact-agent' }])
  expect(participant.demand.supervisorSessionId).toBeNull(); expect(participant.demand.assigneeSessionIds).toEqual([])
  const repeat = await store.recordParticipation(off.demand.id, source, { operationId: 'off-create', expectedUpdatedAt: off.demand.updatedAt })
  expect(repeat).toEqual({ ...participant, replayed: true })
  await expect(store.update(on.demand.id, { participations: [] } as any)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(store.create({ title: 'Body policy', creationOrigin: { requesterAsSupervisor: true } } as any)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
})

it.each([true, false])('only the original creation can fill a missing routing decision once, with requester default=%s', async requesterAsSupervisor => {
  const input = { title: 'Review the original request', assigneeSessionIds: ['worker'] }
  const participation = { kind: 'create' as const, agentSessionId: 'author', hostId: 'original', entryPoint: 'goal.create' }
  const options = { goalOwner: { runtimeId: 'owner', namespace: 'store' }, operationId: 'create', discussionOperationId: 'discussion',
    creationOrigin: { requesterAsSupervisor }, participation }
  const routingDecision = { question: input.title, decision: 'project', rationale: 'Project selected', actorId: 'author' }
  const { participation: _source, ...user } = options
  await expect(store.create(input, { ...user, routingDecision })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(store.create(input, { ...options, routingDecision: { ...routingDecision, actorId: null } })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(store.create(input, { ...options, routingDecision: { ...routingDecision, question: '' } })).rejects.toThrow('decision.question')
  expect((await store.snapshot()).demands).toEqual([])
  // A prior writer persisted the creation and stopped before adding the routing record.
  const prior = await store.create(input, options)
  await expect(store.update(prior.demand.id, {}, { operationId: 'create', routingDecision })).rejects.toThrow('Only the original Goal creation')
  await expect(store.addDecision(prior.demand.id, { ...routingDecision, id: 'routing:create' })).rejects.toThrow('Only the original Goal creation')
  const published = vi.fn()
  store.subscribe(published)
  const another = { ...options, participation: { ...participation, agentSessionId: 'other' }, routingDecision: { ...routingDecision, actorId: 'other' } }
  await expect(store.create(input, another)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(store.create(input, { ...user, routingDecision })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(store.create(input, { ...options, participation: { ...participation, hostId: 'other' }, routingDecision })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(store.create({ ...input, title: 'Replaced' }, { ...options, routingDecision })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect(published).not.toHaveBeenCalled()
  const retry = { ...options, routingDecision, creationOrigin: { requesterAsSupervisor: !requesterAsSupervisor } }
  const saved = await store.create(input, retry)
  expect(saved.replayed).toBeUndefined()
  expect(saved.revision).toBe(prior.revision + 1)
  expect(saved.demand.updatedAt).toBeGreaterThan(prior.demand.updatedAt)
  expect(saved.demand).toMatchObject({ ...prior.demand, decisions: [{ ...routingDecision, id: 'routing:create' }], updatedAt: saved.demand.updatedAt })
  expect(await store.create(input, retry)).toEqual({ ...saved, replayed: true })
  const replacedId = { ...routingDecision, id: 'another-decision' }
  expect(await store.create(input, { ...retry, routingDecision: replacedId })).toEqual({ ...saved, replayed: true })
  await expect(store.create(input, { ...retry, routingDecision: { ...routingDecision, actorId: null } })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect(published).toHaveBeenCalledTimes(1)
  expect(await openDemandStore({ root }).get(saved.demand.id)).toEqual(saved.demand)
})

it.each([true, false])('collaboration confirms exact participation and requester retries with supervisor default allowed=%s', async allowSupervisorDefault => {
  const { demand } = await store.create({ title: 'Original' }, { operationId: 'create', creationOrigin: { requesterAsSupervisor: true } })
  const named = await store.update(demand.id, { title: 'Current' })
  const source = { kind: 'discussion' as const, agentSessionId: 'worker', hostId: 'local', entryPoint: 'discussion' }
  const record = (entry = source) => store.recordParticipation(demand.id, entry, { operationId: 'input', expectedUpdatedAt: named.demand.updatedAt })
  const published = vi.fn()
  store.subscribe(published)
  const open = fs.open.bind(fs), syncs: string[] = []
  let writeBytes = 0
  vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args), path = String(args[0])
    if (path.startsWith(store.storePath)) {
      const write = handle.writeFile.bind(handle)
      vi.spyOn(handle, 'writeFile').mockImplementation(async (data, options) => {
        await write(data, options)
        if (typeof data !== 'string') throw Error('Expected UTF-8 snapshot')
        writeBytes += Buffer.byteLength(data)
      })
    }
    if (path === store.storePath || path === store.root) {
      const sync = handle.sync.bind(handle)
      vi.spyOn(handle, 'sync').mockImplementation(async () => { await sync(); syncs.push(path) })
    }
    return handle
  })
  const participant = await record()
  expect(participant.demand.activities.at(-1)?.nameChange).toEqual(named.nameChange)
  const resolve = (entry = source, expectedUpdatedAt = participant.demand.updatedAt) => store.resolveCreationOrigin(demand.id, {
    creationOperationId: 'create', sourceOperationId: 'input', source: entry
  }, { expectedUpdatedAt, allowSupervisorDefault })
  const checkReplay = async (retry: typeof record, saved: typeof participant) => {
    expect(writeBytes).toBeGreaterThan(0)
    const before = await fs.stat(store.storePath)
    writeBytes = 0
    syncs.length = 0
    published.mockClear()
    const replay = await retry()
    expect(writeBytes).toBe(0)
    expect(syncs).toEqual([store.storePath, store.root])
    expect(replay).toEqual({ ...saved, replayed: true })
    await expect(retry({ ...source, hostId: 'another-host' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(published).not.toHaveBeenCalled()
    expect(await fs.stat(store.storePath)).toMatchObject({ ino: before.ino, size: before.size })
    expect(await openDemandStore({ root }).get(demand.id)).toEqual(saved.demand)
  }
  await checkReplay(record, participant)
  // A retained requester link alone does not settle the separate supervisor policy.
  const pending = JSON.parse(await readFile(store.storePath, 'utf8'))
  pending.demands[0].creationOrigin.requesterParticipationId = participant.demand.participations[0]!.id
  await writeFile(store.storePath, JSON.stringify(pending))
  await expect(resolve(source, named.demand.updatedAt)).rejects.toThrow('Goal changed before its original requester was confirmed')
  expect(writeBytes).toBe(0)
  expect(published).not.toHaveBeenCalled()
  const bound = await resolve()
  expect(bound.demand.updatedAt).toBeGreaterThan(participant.demand.updatedAt)
  expect(bound.demand.supervisorSessionId).toBe(allowSupervisorDefault ? 'worker' : null)
  expect(bound.demand.assigneeSessionIds).toEqual(allowSupervisorDefault ? ['worker'] : [])
  expect(bound.demand.sessionIds).toEqual(allowSupervisorDefault ? ['worker'] : [])
  expect(bound.demand.participations).toEqual(participant.demand.participations)
  expect(bound.demand.creationOrigin?.supervisorDefaultPending).toBe(false)
  await checkReplay(resolve, bound) // Same pre-commit version is now a completed retry.
  const later = await store.recordParticipation(demand.id, source, { operationId: 'next-input' })
  expect(later.demand.participations.map(entry => entry.operationId)).toEqual(['input', 'next-input'])
  expect(writeBytes).toBeGreaterThan(0)
})
