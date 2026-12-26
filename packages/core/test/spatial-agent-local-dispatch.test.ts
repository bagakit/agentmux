import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { sourceCreationFixture } from './helpers/source-creation-fixture.js'
import { spatialAgentOpenRecord } from '../src/spatial-agent-open.js'

const releases: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const close of releases.splice(0).reverse()) await close(); vi.restoreAllMocks() })

const runtimeId = 'runtime-b'
const modes = ['ordinary', 'explicit'] as const
async function localFixture(mode: typeof modes[number]) {
  const f = await sourceCreationFixture(releases)
  const path = join(f.root, 'spatial.json')
  await writeFile(join(f.root, 'unused-local-executor-config.json'), JSON.stringify({ executors: {} }))
  Object.assign(f.runtime.client, f.client)
  vi.mocked(f.runtime.executionHost).mockImplementation(async () => ({ runtimeId, client: f.client } as never))
  f.client.listHostExecutors.mockResolvedValue({ runtimeId, executors: [
    { executorId: 'd-executor', configRevision: 'd'.repeat(64), creationContract: { ordinaryLaunch: 1 } }
  ] } as never)
  const { agentTarget, ...content } = f.input.content
  const input = { ...f.input, content: { ...content, executorRevision: 'd'.repeat(64), prompt: 'private first input',
    ...(mode === 'explicit' ? { agentTarget: { ...agentTarget, hostId: 'local', runtimeId } } : {}) } }
  const inspect = async () => (await f.rpc.call('space.inspect', { target: { operationId: input.operationId } })).request?.report
  const open = () => f.rpc.call('agent.open', input)
  const record = async () => spatialAgentOpenRecord((await f.spatial.read())!.graph, input.operationId)!
  return { ...f, path, open, inspect, record }
}

const progress = (code: string) => ({ outcome: 'unknown', agent: null, save: { layoutApplied: true },
  issues: expect.arrayContaining([
    expect.objectContaining({ step: 'observation', code: 'AGENT_CREATION_UNKNOWN' }),
    expect.objectContaining({ step: 'creation', code })
  ]) })

it.each(modes)('%s lost placement ACK retains only the placement and never reissues the launch', async mode => {
  const f = await localFixture(mode)
  const save = f.spatial.admitAgentOpen.bind(f.spatial)
  vi.spyOn(f.spatial, 'admitAgentOpen').mockImplementationOnce(async (...args) => {
    await save(...args)
    throw Error('lost placement ACK')
  })
  await expect(f.open()).rejects.toThrow('lost placement ACK')
  const original = await f.record(), revision = (await f.spatial.read())!.revision
  expect(original.localDispatch).toBe('placed')
  expect(await readFile(f.path, 'utf8')).not.toContain('private first input')
  f.sourceNote.mockRejectedValue(Error('No current context may replace the original.'))
  expect(await f.inspect()).toMatchObject(progress('AGENT_OPEN_PLACEMENT_RECORDED'))
  expect(await f.open()).toMatchObject(progress('AGENT_OPEN_PLACEMENT_RECORDED'))
  expect((await f.spatial.read())!.revision).toBe(revision)
  expect(await f.record()).toEqual(original)
  expect(f.sourceNote).toHaveBeenCalledTimes(1)
  expect(f.create).not.toHaveBeenCalled()
  expect(f.agentInput).not.toHaveBeenCalled()
})

it.each(modes)('%s dispatch stays claimed across lost execution ACK, rollback and legacy images', async mode => {
  const f = await localFixture(mode)
  f.create.mockRejectedValueOnce(Error('lost execution ACK'))
  const initial = (await f.spatial.read())!.revision
  expect(await f.open()).toMatchObject(progress('AGENT_OPEN_DISPATCH_CLAIMED'))
  const revision = (await f.spatial.read())!.revision
  expect(revision - initial).toBe(2)
  expect(await f.inspect()).toMatchObject(progress('AGENT_OPEN_DISPATCH_CLAIMED'))
  expect(await f.open()).toMatchObject(progress('AGENT_OPEN_DISPATCH_CLAIMED'))
  expect((await f.spatial.read())!.revision).toBe(revision)
  expect(f.create).toHaveBeenCalledTimes(1)
  await copyFile(f.path + '.previous', f.path)
  expect(await f.open()).toMatchObject(progress('AGENT_OPEN_PLACEMENT_RECORDED'))
  const legacy = JSON.parse(await readFile(f.path, 'utf8'))
  delete legacy.graph.resources['core:agent-open'].requests[f.input.operationId].localDispatch
  await writeFile(f.path, JSON.stringify(legacy))
  expect(await f.open()).toMatchObject(progress('AGENT_OPEN_DISPATCH_UNKNOWN'))
  expect(await f.inspect()).toMatchObject(progress('AGENT_OPEN_DISPATCH_UNKNOWN'))
  expect(f.create).toHaveBeenCalledTimes(1)
  expect(f.agentInput).not.toHaveBeenCalled()
})

it.each(modes)('%s concurrent first admissions grant a single dispatch before the Core receipt', async mode => {
  const f = await localFixture(mode)
  const save = f.spatial.admitAgentOpen.bind(f.spatial)
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  let count = 0
  vi.spyOn(f.spatial, 'admitAgentOpen').mockImplementation(async (...args) => {
    if (++count === 2) release()
    await ready
    return save(...args)
  })
  f.create.mockRejectedValue(Error('unknown execution'))
  const reports = await Promise.all([f.open(), f.open()])
  expect(reports.map(r => r.outcome)).toEqual(['unknown', 'unknown'])
  expect(f.create).toHaveBeenCalledTimes(1)
  expect((await f.record()).localDispatch).toBe('claimed')
  expect(f.agentInput).not.toHaveBeenCalled()
})

it.each(modes)('%s an exact Core Session resolves a lost return without starting another Agent', async mode => {
  const f = await localFixture(mode)
  const create = f.create.getMockImplementation()!
  f.create.mockImplementationOnce(async input => { await create(input); throw Error('lost return') })
  const expected = { agent: { agentSessionId: 'original-d-session', runId: 'original-d-run', createOperationId: f.input.operationId } }
  expect(await f.open()).toMatchObject({ ...expected, outcome: 'partial' })
  expect(await f.inspect()).toMatchObject({ ...expected, outcome: 'opened', issues: [] })
  expect(await f.open()).toMatchObject({ ...expected, outcome: 'opened' })
  expect(f.create).toHaveBeenCalledTimes(1)
  expect(f.agentInput).not.toHaveBeenCalled()
})

it('an original placement cannot dispatch to a changed project or a different Runtime', async () => {
  const f = await localFixture('explicit')
  const save = f.spatial.admitAgentOpen.bind(f.spatial)
  vi.spyOn(f.spatial, 'admitAgentOpen').mockImplementationOnce(async (...args) => {
    const admission = await save(...args)
    const state = (await f.spatial.read())!
    await f.spatial.commit({ expectedRevision: state.revision, graph: { ...state.graph,
      zones: state.graph.zones.map(zone => ({ ...zone, directoryPath: '/changed' })) } })
    return admission
  })
  expect(await f.open()).toMatchObject({ outcome: 'unknown', issues: expect.arrayContaining([expect.objectContaining({ code: 'SPACE_TARGET_CHANGED' })]) })
  expect((await f.record()).localDispatch).toBe('placed')
  Object.assign(f.runtime.client, { semanticRuntimeAddress: () => 'different' })
  expect(await f.inspect()).toMatchObject({ outcome: 'unknown', issues: [expect.objectContaining({ code: 'RUNTIME_OWNER_MISMATCH' })] })
  expect(f.create).not.toHaveBeenCalled()
})

it('observes a lost dispatch claim ACK without calling the creation owner', async () => {
  const f = await localFixture('ordinary')
  const save = f.spatial.admitAgentOpen.bind(f.spatial)
  vi.spyOn(f.spatial, 'admitAgentOpen').mockImplementationOnce(async (...args) => {
    const admission = await save(...args)
    const claim = admission.claimLocalDispatch!
    return { ...admission, claimLocalDispatch: async runtimeId => {
      await claim(runtimeId)
      await expect(claim(runtimeId)).rejects.toMatchObject({ code: 'SPATIAL_CREATION_UNCONFIRMED' })
      throw Error('lost dispatch claim ACK')
    } }
  })
  expect(await f.open()).toMatchObject(progress('AGENT_OPEN_DISPATCH_CLAIMED'))
  expect(await f.inspect()).toMatchObject(progress('AGENT_OPEN_DISPATCH_CLAIMED'))
  expect(await f.open()).toMatchObject(progress('AGENT_OPEN_DISPATCH_CLAIMED'))
  expect(f.create).not.toHaveBeenCalled()
})

it.each(modes)('%s a changed occurrence denies only dispatch and never claims a successful placement', async mode => {
  const f = await localFixture(mode)
  const save = f.spatial.admitAgentOpen.bind(f.spatial)
  vi.spyOn(f.spatial, 'admitAgentOpen').mockImplementationOnce(async (...args) => {
    const admission = await save(...args)
    const { revision, graph } = (await f.spatial.read())!
    const { tabId, regionId } = admission.record.address
    graph.regions = graph.regions.map(region => region.regionId !== regionId ? region :
      { tabId, regionId, kind: 'launcher', agentSessionId: null, runId: null, execution: null })
    await f.spatial.commit({ expectedRevision: revision, graph })
    return admission
  })
  const changed = { outcome: 'unknown', agent: null, to: null, save: { layoutApplied: false, diskDurability: 'unconfirmed' } }
  expect(await f.open()).toMatchObject({ ...changed, issues: expect.arrayContaining([expect.objectContaining({ code: 'SPACE_TARGET_CHANGED' })]) })
  expect(await f.inspect()).toMatchObject(changed)
  expect(await f.open()).toMatchObject(changed)
  expect(f.create).not.toHaveBeenCalled()
})

it('a late creation receipt cannot roll an already attached Run back', async () => {
  const f = await localFixture('ordinary')
  const opened = await f.open()
  expect(opened.outcome).toBe('opened')
  const original = (await f.spatial.read())!
  const wrong = { agentSessionId: opened.agent!.agentSessionId, run: { runId: 'late-other-run' } }
  expect((await f.spatial.settleAgentOpen(f.input.operationId, wrong, {})).attached).toBe(false)
  const session = await f.client.inspectAgentCreation()
  if (session.kind !== 'agent') throw Error('Expected the original Agent')
  f.client.inspectAgentCreation.mockResolvedValue({ ...session, run: { ...session.run, ...wrong.run } })
  const changed = { outcome: 'partial', save: { layoutApplied: false }, to: null,
    issues: expect.arrayContaining([expect.objectContaining({ code: 'SPACE_PLACEMENT_UNKNOWN' })]) }
  expect(await f.inspect()).toMatchObject(changed)
  expect(await f.open()).toMatchObject(changed)
  expect(await f.spatial.read()).toEqual(original)
})

it.each(modes)('%s a changed Zone host never hands the retained operation to a second owner', async mode => {
  const f = await localFixture(mode)
  f.create.mockRejectedValue(Error('unknown execution'))
  expect(await f.open()).toMatchObject(progress('AGENT_OPEN_DISPATCH_CLAIMED'))
  const state = (await f.spatial.read())!
  await f.spatial.commit({ expectedRevision: state.revision, graph: { ...state.graph,
    zones: state.graph.zones.map(zone => ({ ...zone, hostId: 'another-host' })) } })
  expect(await f.open()).toMatchObject(progress('AGENT_OPEN_DISPATCH_CLAIMED'))
  expect(f.create).toHaveBeenCalledTimes(1)
})

it('a fresh Core process can recover the placement but cannot mint another dispatch claim', async () => {
  const f = await localFixture('ordinary')
  const admission = vi.spyOn(f.spatial, 'admitAgentOpen')
  f.create.mockRejectedValue(Error('lost execution ACK'))
  expect(await f.open()).toMatchObject(progress('AGENT_OPEN_DISPATCH_CLAIMED'))
  const original = (await f.spatial.read())!
  const input = admission.mock.calls[0]![0]
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import { AgentMuxSpatialStateStore } from '@agentmux/core'
    const spatial = new AgentMuxSpatialStateStore(process.argv[1])
    const { record, admitted, claimLocalDispatch } = await spatial.admitAgentOpen(JSON.parse(process.argv[2]))
    console.log(JSON.stringify({ record, admitted, canDispatch: !!claimLocalDispatch }))
  `, f.path, JSON.stringify(input)], { cwd: new URL('..', import.meta.url), timeout: 20000 })
  expect(JSON.parse(stdout)).toEqual({ record: await f.record(), admitted: false, canDispatch: false })
  expect(await f.spatial.read()).toEqual(original)
  expect(f.create).toHaveBeenCalledTimes(1)
}, 30000)
