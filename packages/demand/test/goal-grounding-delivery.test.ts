import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { openDemandStore } from '../src/demand-store.js'
import { parseDemandDiscussionInput, type DemandDiscussionInput } from '../src/discussion.js'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

const discussion = { tabId: 'tab', regionId: 'region', runtimeId: 'runtime', authorizedBy: { kind: 'device' as const, id: 'device' } }
const initial: DemandDiscussionInput = {
  mode: 'grounding', operationId: 'check', prompt: 'Verify the result', agentMuxNote: 'Original context',
  hostId: 'local', agentSessionId: 'session', runId: 'run', inputEpoch: 'epoch', afterSubmissionId: null,
  grounding: { state: 'prepared', discussion }
}

async function fixture(history = 0) {
  const root = await fs.mkdtemp(join(tmpdir(), 'grounding-delivery-'))
  roots.push(root)
  const reopen = () => openDemandStore({ root })
  const store = reopen()
  await store.create({ title: 'Unrelated history', description: 'x'.repeat(history) })
  const { demand } = await store.create({ title: 'Check the original result' })
  return { store, id: demand.id, reopen }
}

it('admits exactly one original verification attempt and rebinds only a proven refused predecessor', async () => {
  const { store, id, reopen } = await fixture()
  const attempt = { state: 'attempted' as const, afterSubmissionId: null }
  await expect(store.prepareDiscussionInput(id, { ...initial, grounding: { state: 'not-applied', discussion } })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await store.prepareDiscussionInput(id, initial)
  const before = await store.snapshot()
  await expect(store.transitionGroundingInput(id, initial, { state: 'not-applied' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(store.transitionGroundingInput(id, initial, { ...attempt, afterSubmissionId: 'manual' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  for (const change of [{ inputEpoch: 'new' }, { runId: 'new' }, { agentSessionId: 'other' }, { prompt: 'other' },
    { grounding: { state: 'prepared' as const, discussion: { ...discussion, runtimeId: 'new' } } }])
    await expect(store.transitionGroundingInput(id, { ...initial, ...change }, attempt)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect(await reopen().snapshot()).toEqual(before)
  const race = await Promise.allSettled([store, reopen()].map(owner => owner.transitionGroundingInput(id, initial, attempt)))
  expect(race.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(race.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'INVALID_INPUT' } })
  const attempted = (await reopen().get(id))!.discussionInputs![0]!
  expect(attempted).toEqual({ ...initial, grounding: { state: 'attempted', discussion } })
  await expect(store.transitionGroundingInput(id, attempted, attempt)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  const rejected = await store.transitionGroundingInput(id, attempted, { state: 'not-applied' })
  const retry = { ...attempt, afterSubmissionId: 'manual' }
  const continued = await reopen().transitionGroundingInput(id, rejected.demand.discussionInputs![0]!, retry)
  expect(continued.demand.discussionInputs).toEqual([{ ...attempted, afterSubmissionId: 'manual',
    unsubmittedBindings: [{ runId: initial.runId, inputEpoch: initial.inputEpoch, afterSubmissionId: null }] }])
  await expect(store.transitionGroundingInput(id, attempted, { state: 'not-applied' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await store.recordParticipation(id, { kind: 'discussion', agentSessionId: initial.agentSessionId, hostId: initial.hostId, entryPoint: 'goal.participation.confirm' },
    { operationId: initial.operationId })
  const confirmed = await reopen().snapshot()
  await expect(store.transitionGroundingInput(id, continued.demand.discussionInputs![0]!, { state: 'not-applied' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect(await reopen().snapshot()).toEqual(confirmed)
})

it('keeps selected, dedicated and authored verification grants distinct, including older read-only records', () => {
  const verification = { runtimeId: discussion.runtimeId, authorizedBy: discussion.authorizedBy,
    target: { kind: 'agent', agentSessionId: initial.agentSessionId, hostId: initial.hostId, tabId: discussion.tabId, regionId: discussion.regionId } }
  const selected = { ...initial, verification, grounding: { state: 'attempted' } }
  const { grounding: _delivery, ...legacy } = selected
  const agent = { ...initial, callerAgentSessionId: 'caller', grounding: { state: 'attempted',
    discussion: { ...discussion, authorizedBy: { kind: 'agent', id: 'caller', runId: 'caller-run' } } } }
  for (const valid of [initial, selected, legacy, agent]) expect(parseDemandDiscussionInput(valid)).toEqual(valid)
  for (const invalid of [{ ...initial, mode: 'grill' }, { ...initial, verification }, { ...initial, grounding: { state: 'attempted' } },
    { ...initial, grounding: { state: 'unknown', discussion } }, { ...agent, callerAgentSessionId: 'other' },
    { ...agent, grounding: { ...agent.grounding, state: 'not-applied' } }, { ...selected, callerAgentSessionId: 'caller' },
    { ...selected, unsubmittedBindings: [{ runId: 'another-run', inputEpoch: 'epoch', afterSubmissionId: null }] },
    { ...selected, unsubmittedBindings: [{ runId: 'run', inputEpoch: 'another-epoch', afterSubmissionId: null }] }])
    expect(() => parseDemandDiscussionInput(invalid)).toThrow()
})

it.each([0, 64 * 1024])('writes one snapshot per new phase and none for repeated evidence with %i unrelated bytes', async history => {
  const { store, id, reopen } = await fixture(history)
  const writes: number[] = [], open = fs.open.bind(fs)
  vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args)
    if (String(args[0]).startsWith(store.storePath)) {
      const write = handle.writeFile.bind(handle)
      vi.spyOn(handle, 'writeFile').mockImplementation(async (data, options) => {
        if (typeof data !== 'string') throw Error('Expected a UTF-8 snapshot')
        await write(data, options)
        writes.push(Buffer.byteLength(data))
      })
    }
    return handle
  })
  const size = async () => (await fs.stat(store.storePath)).size
  const original = await size()
  const prepared = await store.prepareDiscussionInput(id, initial)
  const reserved = await size()
  expect(writes).toEqual([reserved])
  expect(reserved - original).toBeLessThan(1024)
  const repeated = await reopen().prepareDiscussionInput(id, initial)
  expect(writes).toEqual([reserved])
  expect(repeated.replayed).toBe(true)
  const attempted = await store.transitionGroundingInput(id, initial, { state: 'attempted', afterSubmissionId: null })
  const claimed = await size()
  expect(writes).toEqual([reserved, claimed])
  expect(claimed - reserved).toBeLessThan(64)
  expect(attempted.revision).toBe(prepared.revision + 1)
  await expect(reopen().transitionGroundingInput(id, initial, { state: 'attempted', afterSubmissionId: null })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect((await reopen().get(id))!.discussionInputs).toEqual(attempted.demand.discussionInputs)
  expect(writes).toEqual([reserved, claimed])
  expect(await fs.readdir(store.root).then(files => files.sort())).toEqual(['store.json', 'store.lock'])
  expect(await size()).toBe(claimed)
})
