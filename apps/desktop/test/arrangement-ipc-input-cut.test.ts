// @vitest-environment happy-dom
import { afterEach,expect,it,vi } from 'vitest'
import { fixtureCivil, fixtureClock } from '../scripts/lib/fixture-values.mjs'
import { join } from 'node:path'
import { bridge,owningBridge } from './helpers/first-execution-ipc-bridge'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { ContinuousProgressLoopStore } from '../../host/src/continuous-progress-loop-store.js'
import { ContinuousProgressLoopManager } from '../../host/src/continuous-progress-loop-manager.js'
import { createGoalRuntime } from '../../host/src/goal-runtime.js'
import { DEFAULT_CONFIG } from '../src/main/config-store.js'
import { act, createElement } from 'react'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { api, createRendererScheduleApi } from '../src/renderer/src/lib/api'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { ContinuousProgressControl } from '../src/renderer/src/components/ContinuousProgressControl'
import { ScheduleCreateForm } from '../src/renderer/src/components/ScheduleCreateForm'
import { useAppStore } from '../src/renderer/src/store'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import AutomationWindow from '../src/renderer/src/components/automation/AutomationWindow'

const dom = composerDOM()
const cleanup:Array<()=>Promise<void>>=[]
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();bridge.invoke.mockClear();vi.restoreAllMocks();vi.unstubAllEnvs()})
async function fixture(ids = ['recipient'], now = () => 100){
 const h=await rpcOwnerFixture(ids);cleanup.push(h.close)
 const cut=await h.store.admitRecoveryInputCut({operationId:'original-ipc-recovery',sourceSHA256:'a'.repeat(64)})
 if(cut.state!=='admitted')throw Error('Expected qualified cut')
 await Reflect.get(h.client,'registry').refresh('recipient',{runId:'run-recipient'})
 const target={hostId:'local',agentSessionId:'recipient',providerId:'codex',workspacePath:h.root}
 const store=new ContinuousProgressLoopStore(join(h.root,'loops.json')),runtime=createGoalRuntime({clients:h.coreClients,inputOccupied:async()=>false,checkIn:async()=>{throw Error('No check-in fixture')}})
 const manager=new ContinuousProgressLoopManager(store,async()=>{throw Error('No automatic Native fixture')},now,(loop,tick,at,signal)=>runtime.observeContinuousProgress(loop,tick,at,signal),runtime);await manager.start();cleanup.push(()=>manager.stop())
 const server=new AgentMuxControlServer({socketPath:join(h.root,'actual-ipc.sock'),coreClients:h.coreClients,schedules:manager,progress:{call:(m,p,c)=>manager.callProgress(m,p,c)}});await server.start();cleanup.push(()=>server.stop())
 const ipc=await owningBridge({client:h.client,store:h.store,publicCoreEndpointPath:server.path,config:{...structuredClone(DEFAULT_CONFIG),workspaces:[{id:'fixture-workspace',hostId:'local',path:h.root,name:'Fixture',kind:'folder'}]}});cleanup.push(ipc.dispose)
 return{...h,sessionStore:h.store,target,cut,manager,store}
}
it('fresh restored-cut progress gesture crosses actual preload registered IPC Main Unix RPC Core and Host with the original epoch',async()=>{
 const f=await fixture()
 const inputEpoch=await bridge.api!.sessions.readInputEpoch('local')
 expect(inputEpoch).toBe(f.cut.inputEpoch)
 const result=await bridge.api!.continuousProgress.create({target:f.target,intervalMs:60_000,prompt:'new explicit original progress',inputEpoch:inputEpoch!,operationId:'original-explicit-progress'})
 expect(result).toMatchObject({ loop: { inputEpoch: f.cut.inputEpoch } })
 if (!('loop' in result)) throw Error('Expected new progress')
 expect(f.manager.list()[0]).toEqual(result.loop);expect(await f.store.load()).toEqual([result.loop])
 const call=bridge.invoke.mock.calls.find(([channel])=>channel==='continuousProgress:create')!
 expect(call[1]).toMatchObject({inputEpoch:f.cut.inputEpoch,operationId:'original-explicit-progress'});expect(f.inner.kernel.input).not.toHaveBeenCalled()
})
it('actual preload IPC never upgrades a legacy schedule request, while a new exact arrangement reaches the original Core future ledger',async()=>{
 const f=await fixture(),old={target:f.target,everyMs:60_000,prompt:'original retained text',operationId:'old-request'}
 const owner = createRendererScheduleApi(bridge.api!.schedule)
 // The fixture clock is just past epoch. The civil fixture starts on Thursday,
 // so the New York spring gap falls on March 8.
 for (const when of [
   { timezone: 'UTC', date: new Date(0).toISOString().slice(0, 10), time: fixtureClock(0) },
   { timezone: 'America/New_York', date: fixtureCivil(3, 8), time: fixtureClock(2, 30) }
 ]) {
   await expect(owner.create({ target: f.target, prompt: old.prompt, operationId: 'expired-' + when.date,
     calendar: { kind: 'once', ...when, policies: { gap: 'skip', fold: 'earlier', monthEnd: 'clamp', overdue: 'latest' } } }))
     .rejects.toMatchObject({ code: 'SCHEDULE_NO_FUTURE_OCCURRENCE' })
   expect(f.manager.list()).toHaveLength(0)
 }
 await expect(owner.create(old)).rejects.toMatchObject({code:'AGENT_PROMPT_INPUT_UNCONFIRMED'})
 expect(f.manager.list()[0]).toMatchObject({creationOperationId:old.operationId,lastOutcome:'unknown',status:'paused'})
 expect(f.manager.list()[0]?.inputEpoch).toBeUndefined()
 const inputEpoch=(await bridge.api!.sessions.readInputEpoch('local'))!
 const fresh=await owner.create({...old,operationId:'new-explicit-request',inputEpoch})
 expect(fresh.schedule.inputEpoch).toBe(f.cut.inputEpoch)
 await expect(owner.pause({ scheduleId: fresh.schedule.loopId, expectedRevision: fresh.schedule.revision! + 1,
   operationId: 'stale-basis' })).rejects.toMatchObject({ code: 'SCHEDULE_REVISION_CONFLICT' })
 expect(f.manager.list().find(record => record.loopId === fresh.schedule.loopId)?.status).toBe('active')
 expect(await f.client.readAgentFuturePromptIntent('recipient',fresh.schedule.futureIntentId!)).toMatchObject({active:true,inputEpoch,operationId:'new-explicit-request'})
 expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it('creates one arrangement when the same message is confirmed in both views during qualification', async () => {
  const instance = await fixture()
  const owner = createRendererScheduleApi(bridge.api!.schedule)
  const session = { ...composerSession('recipient'), workspacePath: instance.root }
  useAppStore.setState({ sessions: [session] })
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  vi.spyOn(api.automation, 'workspace').mockResolvedValue({ rows: [], coverage: [], asOf: 1 })
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const slow = Promise.withResolvers<string | null>()
  const reader = vi.spyOn(api.sessions, 'readInputEpoch').mockReturnValueOnce(slow.promise)
    .mockImplementation(bridge.api!.sessions.readInputEpoch)
  const create = vi.spyOn(api.schedule, 'create').mockImplementation(owner.create)
  const message = 'Review message'
  await dom.render(createElement(AutomationWindow, { session, draft: message, name: session.label, opener: null, onClose: vi.fn() }))
  const submit = '.calendar-schedules__form button[type="submit"]'
  const click = async (selector: string, parent: ParentNode = document) => {
    await act(async () => parent.querySelector<HTMLButtonElement>(selector)!.click())
  }
  await click(submit)
  await click(submit)
  expect(reader).toHaveBeenCalledOnce()
  await click('.automation-window__target header button')
  await click('.aw-create')
  const field = document.querySelector<HTMLSelectElement>('[aria-label="Automation destination"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(field, JSON.stringify(instance.target))
    field.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const globalForm = field.closest('.automation-window__body')!
  expect(globalForm.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!.value).toBe(message)
  await click(submit, globalForm)
  await click(submit, globalForm)
  expect(reader).toHaveBeenCalledOnce()
  expect(create).not.toHaveBeenCalled()
  await act(async () => {
    slow.resolve(instance.cut.inputEpoch)
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    await create.mock.results[0]!.value
  })
  const original = create.mock.calls[0]![0]
  expect(original).toMatchObject({ target: instance.target, prompt: message, inputEpoch: instance.cut.inputEpoch })
  expect(await instance.store.load()).toMatchObject([{ creationOperationId: original.operationId, prompt: message, status: 'active' }])
  expect(instance.inner.kernel.input).not.toHaveBeenCalled()
})

it.each(['thread', 'direct'])('keeps the original %s request after recovery and allows a separately qualified creation', async route => {
  const instance = await fixture()
  if (route === 'thread') {
    const { createAutomationAgentOwner } = await import('../../host/src/automation-owner.js')
    instance.manager.setAutomationAgentOwner(createAutomationAgentOwner(() => instance.client))
    instance.manager.setOriginalScheduleSpaceReader(async () => ({ spaceId: 'original-space', zoneId: 'original-zone',
      expectedResource: { hostId: 'local', workspaceId: 'fixture-workspace', workspacePath: instance.root } }))
  }
  const owner = createRendererScheduleApi(bridge.api!.schedule)
  const draftKey = 'schedule-create:' + JSON.stringify(instance.target)
  const draft = () => useLauncherState.getState().drafts[draftKey]?.schedule
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  const reader = vi.spyOn(api.sessions, 'readInputEpoch').mockRejectedValueOnce(Error('Observation failed'))
    .mockImplementation(bridge.api!.sessions.readInputEpoch)
  const inspect = vi.spyOn(api.schedule, 'inspect').mockImplementation(owner.inspect)
  const create = vi.spyOn(api.schedule, 'create').mockImplementation(owner.create)
  const form = createElement(ScheduleCreateForm, { draftKey, target: instance.target, onReceipt: vi.fn(),
    initialMessage: 'Message after recovery', defaultTiming: 'afterMs', defaultKind: 'once', embedded: true, reviewDestination: 'Agent' })
  const submit = '.calendar-schedules__form button[type="submit"]'
  const button = (label: string) => [...dom.container.querySelectorAll('button')].find(item => item.textContent === label)!
  await dom.render(form)
  await dom.click(submit)
  await act(async () => {
    dom.container.querySelector<HTMLButtonElement>(submit)!.click()
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    await expect(create.mock.results[0]!.value).rejects.toMatchObject({ code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
  })
  const original = create.mock.calls[0]![0]
  expect(original.inputEpoch).toBeUndefined()
  expect(draft()?.pending?.params).toEqual(original)
  expect(await instance.store.load()).toHaveLength(route === 'thread' ? 0 : 1)
  await dom.render(null)
  await useLauncherState.persist.rehydrate()
  await dom.render(form)
  await act(async () => {
    button('Retry original operation').click()
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2))
    await expect(create.mock.results[1]!.value).rejects.toMatchObject({ code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
  })
  expect(create.mock.calls[1]![0]).toEqual(original)
  expect(reader).toHaveBeenCalledOnce()
  await act(async () => button('Keep original and edit separately').click())
  expect(create).toHaveBeenCalledTimes(2)
  expect(draft()?.pending).toBeUndefined()
  expect(draft()?.form?.prompt).toBe(original.prompt)
  await dom.click(submit)
  expect(create).toHaveBeenCalledTimes(2)
  await act(async () => {
    dom.container.querySelector<HTMLButtonElement>(submit)!.click()
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(3))
    await create.mock.results[2]!.value
  })
  const fresh = create.mock.calls[2]![0]
  expect(fresh.operationId).not.toBe(original.operationId)
  expect(fresh).toMatchObject({ inputEpoch: instance.cut.inputEpoch, prompt: original.prompt })
  expect((await instance.store.load()).filter(record => record.status === 'active')).toMatchObject([{ creationOperationId: fresh.operationId }])
  await dom.render(null)
  await useLauncherState.persist.rehydrate()
  await dom.render(form)
  expect(draft()?.unconfirmedCreations).toEqual([original])
  await act(async () => {
    button('Check saved request').click()
    await inspect.mock.results[0]!.value
  })
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ operationId: original.operationId })
  expect(create).toHaveBeenCalledTimes(3)
  expect(instance.inner.kernel.input).not.toHaveBeenCalled()
})

it.each([false, true])('retries the original one-time save after expiry through registered IPC (Host received it %s)', async received => {
  const day = 86_400_000
  let now = 100
  const f = await fixture(undefined, () => now)
  const owner = createRendererScheduleApi(bridge.api!.schedule)
  const draftKey = 'schedule-create:' + JSON.stringify(f.target)
  const draft = () => useLauncherState.getState().drafts[draftKey]?.schedule
  const message = 'Original one-time arrangement'
  const accepted = vi.fn()
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  vi.spyOn(api.sessions, 'readInputEpoch').mockImplementation(bridge.api!.sessions.readInputEpoch)
  const inspect = vi.spyOn(api.schedule, 'inspect').mockImplementation(owner.inspect)
  const create = vi.spyOn(api.schedule, 'create').mockImplementationOnce(async request => {
    if (received) await owner.create(request)
    throw new Error('Connection lost')
  }).mockImplementation(owner.create)
  await dom.render(createElement(ScheduleCreateForm, { draftKey, target: f.target, onReceipt: accepted,
    initialMessage: message, initialDate: new Date(3 * day).toISOString().slice(0, 10), defaultKind: 'once' }))
  await act(async () => {
    dom.container.querySelector<HTMLButtonElement>('.calendar-schedules__form button[type="submit"]')!.click()
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    await expect(create.mock.results[0]!.value).rejects.toThrow('Connection lost')
  })
  const retry = () => dom.container.querySelector<HTMLButtonElement>('.calendar-schedules__actions button:last-child')
  expect(retry()?.disabled).toBe(false)
  const original = create.mock.calls[0]![0]
  expect(original.inputEpoch).toBe(f.cut.inputEpoch)
  expect(draft()?.pending?.params).toEqual(original)
  expect(f.manager.list()).toHaveLength(received ? 1 : 0)
  now = 6 * day
  await act(async () => {
    retry()!.click()
    await vi.waitFor(() => expect(draft()?.pending).toBeUndefined())
  })
  expect(create.mock.calls).toEqual([[original], [original]])
  expect(accepted).toHaveBeenCalledTimes(received ? 1 : 0)
  if (received) {
    expect(draft()?.form).toBeUndefined()
    expect(dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!.value).toBe('')
    expect(accepted.mock.calls[0]![0]).toMatchObject({ creationOperationId: original.operationId, inputEpoch: f.cut.inputEpoch })
    expect(inspect).not.toHaveBeenCalled()
  } else {
    expect(draft()?.form?.prompt).toBe(message)
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ operationId: original.operationId })
    expect(dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!.disabled).toBe(false)
  }
  expect(await f.store.load()).toHaveLength(received ? 1 : 0)
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it('returns only the original creation through registered IPC after progress changes owners', async () => {
  const f = await fixture(['recipient', 'successor'])
  const { createAutomationAgentOwner } = await import('../../host/src/automation-owner.js')
  const { continuousProgressRequestDigest } = await import('@agentmux/core/continuous-progress-scheduler')
  f.manager.setAutomationAgentOwner(createAutomationAgentOwner(() => f.client))
  const request = { target: f.target, intervalMs: 60_000, prompt: 'Original IPC progress', inputEpoch: f.cut.inputEpoch, operationId: 'original-ipc' }
  const port = bridge.api!.continuousProgress
  await port.create(request)
  await f.manager.takeoverAutomation({ sourceSessionId: 'recipient', recipientSessionId: 'successor', operationId: 'move-ipc' }, { assertCurrent: async () => {} })
  const original = { target: f.target, operationId: request.operationId, requestDigest: continuousProgressRequestDigest(request) }
  expect((await port.list(f.target)).loops).toEqual([])
  expect(await port.list(f.target, request.operationId)).toEqual({ loops: [], creationReceipt: original })
  expect(await port.create(request)).toEqual({ creationReceipt: original, diskDurability: 'confirmed' })
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it.each([false, true])('same Agent successor confirms a pause through registered IPC before its first tick (lost reply %s)', async lost => {
  const f = await fixture(['recipient', 'successor'])
  const { createAutomationAgentOwner } = await import('../../host/src/automation-owner.js')
  f.manager.setAutomationAgentOwner(createAutomationAgentOwner(() => f.client))
  const port = bridge.api!.continuousProgress
  await port.create({ target: f.target, intervalMs: 60_000, prompt: 'Original work', inputEpoch: f.cut.inputEpoch, operationId: 'start' })
  const [loop] = f.manager.list()
  const successor = (await f.sessionStore.readMetadata('successor'))!
  const creationOperationId = 'successor-creation'
  await f.sessionStore.compareAndSwap(successor, { ...successor, creation: { createOperationId: creationOperationId, initialPrompt: 'not-requested' } })
  await f.client.adoptAgentIdentitySession({ agentId: loop!.targetAgentId!, previousSessionId: 'recipient', successorSessionId: 'successor', creationOperationId })
  await f.inner.registry.load('local')
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ executionScope: 'connected-host', schedules: [] })
  const list = vi.spyOn(api.continuousProgress, 'list').mockImplementation(port.list)
  const action = vi.spyOn(api.continuousProgress, 'action').mockImplementation(async (...args) => {
    const reply = await port.action(...args)
    if (lost) throw Error('Lost reply')
    return reply
  })
  const session = { ...composerSession('successor'), workspacePath: f.root }
  await dom.render(createElement(ContinuousProgressControl, { session }))
  const pause = '[aria-label="Pause continuous progress"]'
  await vi.waitFor(() => expect(dom.container.querySelector(pause)).not.toBeNull())
  await dom.click(pause)
  await vi.waitFor(() => expect(f.manager.list()[0]).toMatchObject({ agentSessionId: 'recipient', status: 'paused', lastMutation: { action: 'pause', phase: 'settled' } }))
  const pending = () => Object.values(useLauncherState.getState().drafts).flatMap(d => d.progressRequest ? [d.progressRequest.input.operationId] : [])
  if (lost) {
    const check = () => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Check original request')
    await vi.waitFor(() => expect(check()?.disabled).toBe(false))
    expect(pending()).toEqual([action.mock.calls[0]![4]])
    await act(async () => check()!.click())
    expect(list).toHaveBeenCalledWith({ ...f.target, agentSessionId: 'successor' }, action.mock.calls[0]![4])
  }
  await vi.waitFor(() => expect(pending()).toEqual([]))
  await vi.waitFor(() => expect(dom.container.querySelector('[data-progress-state]')?.getAttribute('data-progress-state')).toBe('paused'))
  expect(action).toHaveBeenCalledTimes(1)
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})
