const { fixturePath: _hygiene_fixturePath, fixtureTime: _hygiene_fixtureTime } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
import { createWorkspaceLayout } from '@agentmux/layout'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { checkpointMountedSpaceInputs, useAppStore, type AgentSteerQueueEntry } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const sessionId = 'agent-1'
const clock = _hygiene_fixtureTime(23606400000)
let disposeBootstrap: (() => void) | undefined
beforeAll(async () => { disposeBootstrap = await useAppStore.getState().initialize() })
afterAll(() => disposeBootstrap?.())
beforeEach(() => {
  vi.spyOn(api.sessions, 'refresh').mockImplementation(async control => {
    const session = useAppStore.getState().sessions.find(item => control.kind === 'agent' && item.id === control.agentSessionId)
    if (!session) throw new Error('Private Session is missing')
    return session
  })
})
let dispose: (() => void) | undefined
const inputGates: Array<() => void> = []
beforeEach(() => useAppStore.setState({ agentSteerInFlight: {}, noticeReadReceipts: {},
  timelines: { [sessionId]: { agentSessionId: sessionId, revision: 0, items: [] } } }))
afterEach(async () => {
  await act(async () => {
    for (const release of inputGates.splice(0)) release()
    if (useAppStore.getState().agentSteerInFlight[sessionId]) await useAppStore.getState().flushAgentSteerQueue(sessionId)
  })
  dispose?.(); dispose = undefined; vi.useRealTimers()
})
const queue = () => useAppStore.getState().agentSteerQueues[sessionId]!
const texts = () => queue().map(entry => entry.text)
const rows = () => [...dom.container.querySelectorAll<HTMLLIElement>('.composer-outbox li')]
const rowTexts = () => rows().map(row => row.querySelector('.composer-mailbox__preview')?.textContent)
function pending(id: string, overrides: Partial<AgentSteerQueueEntry> = {}): AgentSteerQueueEntry {
  return { operationId: id, runId: `run-${sessionId}`, text: id, status: 'queued', promptCondition: null, ...overrides }
}
function gate() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  inputGates.push(() => resolve())
  return { promise, resolve: () => resolve() }
}
async function openOutbox() {
  await dom.render(<AgentSessionComposer sessionId={sessionId} />)
  const mailbox = dom.container.querySelector('.composer-mailbox')!
  expect(mailbox).not.toBeNull()
  await act(async () => {
    for (const type of ['beforetoggle', 'toggle']) {
      const event = new Event(type)
      Object.defineProperty(event, 'newState', { value: 'open' })
      mailbox.dispatchEvent(event)
    }
  })
  const inputs = '[role="tab"][id$="-user-tab"]'
  await dom.click(inputs)
  expect(mailbox.querySelector(inputs)?.getAttribute('aria-selected')).toBe('true')
}
async function moveButton(text: string, direction: 'up' | 'down', activate = false) {
  const row = rows().find(value => value.querySelector('.composer-mailbox__preview')?.textContent === text)
  expect(row, `Missing actual pending message ${text}`).toBeDefined()
  const open = row!.querySelector<HTMLButtonElement>('.composer-mailbox__row')
  expect(open).not.toBeNull()
  await act(async () => open!.click())
  const button = dom.container.querySelector<HTMLButtonElement>(`.composer-outbox__actions button[aria-label="Move ${direction}"]`)
  expect(button, `Missing actual Move ${direction} action`).not.toBeNull()
  const observed = { disabled: button!.disabled }
  if (activate) await act(async () => button!.click())
  const back = dom.container.querySelector<HTMLButtonElement>('.composer-mailbox__back button')
  expect(back).not.toBeNull()
  await act(async () => back!.click())
  return observed
}
async function move(text: string, direction: 'up' | 'down') {
  await moveButton(text, direction, true)
}
async function initialize(processState: 'running' | 'exited' = 'running') {
  const session = { ...composerSession(), processState }
  const tab = createWorkbenchTab('queue-tab', { regionId: 'queue-region', kind: 'agent', phase: 'attached',
    workspaceId: 'workspace', sessionId })
  useAppStore.setState({ loading: true })
  const graph = desktopSpatialGraph({ ...useAppStore.getState(), sessions: [session], tabs: { [tab.id]: tab },
    layouts: { workspace: createWorkspaceLayout('queue-group', [tab.id]) } }, [])
  vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph })
  vi.spyOn(api.config, 'get').mockResolvedValue(composerConfig)
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [session], recoveryCandidates: [] })
  dispose = await useAppStore.getState().initialize()
  expect(useAppStore.getState().loading).toBe(false)
  expect(useAppStore.getState().tabs['queue-tab']).toMatchObject(tab)
  await vi.waitFor(() => expect(useAppStore.getState().sessions).toContainEqual(expect.objectContaining({ id: sessionId, processState })))
}

it('records the actual first accepted time and creates no intent for refused admission', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(clock)
  expect(useAppStore.getState().enqueueAgentSteer(sessionId, 'first')).toBe(true)
  now.mockReturnValue(clock + 90_000)
  expect(useAppStore.getState().enqueueAgentSteer(sessionId, 'second')).toBe(true)
  const admitted = queue()
  expect(admitted).toEqual([
    { operationId: expect.any(String), enqueuedAt: clock, runId: `run-${sessionId}`, text: 'first', status: 'queued', promptCondition: null },
    { operationId: expect.any(String), enqueuedAt: clock + 90_000, runId: `run-${sessionId}`, text: 'second', status: 'queued', promptCondition: null }
  ])
  expect(admitted[0]!.operationId).not.toBe(admitted[1]!.operationId)
  const rejected = vi.fn()
  expect(useAppStore.getState().enqueueAgentSteer(sessionId, ' ', rejected)).toBe(false)
  expect(useAppStore.getState().enqueueAgentSteer('missing', 'message', rejected)).toBe(false)
  expect(queue()).toBe(admitted)
  expect(rejected).not.toHaveBeenCalled()
})

it('uses the actual mailbox controls and shows immutable known time next to an unknown old intent', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(clock + 300_000)
  const first = pending('first', { enqueuedAt: clock }), old = pending('old'), last = pending('last', { enqueuedAt: clock + 90_000 })
  useAppStore.setState({ agentSteerQueues: { [sessionId]: [first, old, last] } })
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue()
  const recover = vi.spyOn(api.sessions, 'recover')
  await openOutbox()
  expect(rowTexts()).toEqual(['first', 'old', 'last'])
  expect(rows().map(row => row.querySelector('time')?.getAttribute('datetime') ?? null)).toEqual([
    new Date(clock).toISOString(), null, new Date(clock + 90_000).toISOString()
  ])
  expect(rows()[1]!.textContent).toContain('Time not recorded')
  expect((await moveButton('first', 'up')).disabled).toBe(true)
  expect((await moveButton('last', 'down')).disabled).toBe(true)
  await move('last', 'up')
  expect(rowTexts()).toEqual(['first', 'last', 'old'])
  expect(queue()).toEqual([first, last, old])
  expect(queue()[1]).toBe(last)
  await move('first', 'down')
  expect(rowTexts()).toEqual(['last', 'first', 'old'])
  expect(rows().map(row => row.querySelector('time')?.getAttribute('datetime') ?? null)).toEqual([
    new Date(clock + 90_000).toISOString(), new Date(clock).toISOString(), null
  ])
  expect(submit).not.toHaveBeenCalled()
  expect(recover).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('Keep my draft')
})

it.each([undefined, NaN, Infinity, -1, 9e15, 'not-a-time'])(
  'keeps absent or invalid recorded admission time honestly unknown: %s', async value => {
    const old = pending('old', value === undefined ? {} : { enqueuedAt: value as number })
    useAppStore.setState({ agentSteerQueues: { [sessionId]: [old] } })
    await openOutbox()
    expect(rowTexts()).toEqual(['old'])
    expect(rows()[0]!.textContent).toContain('Time not recorded')
    expect(rows()[0]!.querySelector('time')).toBeNull()
    expect(queue()).toEqual([old])
  })

it('lets the real consumer read edited tails after acknowledgement without moving its in-flight head', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(clock)
  for (const text of ['head', 'second', 'last']) expect(useAppStore.getState().enqueueAgentSteer(sessionId, text)).toBe(true)
  const admitted = queue()
  const held = gate()
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementationOnce(() => held.promise).mockResolvedValue()
  const drain = useAppStore.getState().flushAgentSteerQueue(sessionId)
  await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
  expect(submit.mock.calls.map(call => call[1])).toEqual(['head'])
  const preparedHead = queue()[0]!
  expect(preparedHead).toMatchObject({ ...admitted[0], promptCondition: { expectedRun: { runId: `run-${sessionId}` }, afterSubmissionId: null } })
  await openOutbox()
  expect(rowTexts()).toEqual(['head', 'second', 'last'])
  expect((await moveButton('head', 'down')).disabled).toBe(true)
  expect((await moveButton('second', 'up')).disabled).toBe(true)
  await move('last', 'up')
  expect(queue()).toEqual([preparedHead, admitted[2], admitted[1]])
  expect(queue()[0]).toBe(preparedHead)
  useAppStore.getState().moveAgentSteer(sessionId, admitted[0]!.operationId, 'down')
  useAppStore.getState().moveAgentSteer(sessionId, admitted[2]!.operationId, 'up')
  expect(texts()).toEqual(['head', 'last', 'second'])
  // Both tails are explicitly selected, in the old order, while the head owns delivery.
  await act(async () => {
    const second = useAppStore.getState().sendQueuedAgentSteer(sessionId, admitted[1]!.operationId)
    const last = useAppStore.getState().sendQueuedAgentSteer(sessionId, admitted[2]!.operationId)
    expect(submit).toHaveBeenCalledOnce()
    held.resolve()
    await drain
    expect(await Promise.all([second, last])).toEqual(['submitted', 'submitted'])
  })
  expect(submit.mock.calls.map(([target, text, operation]) => [target, text, operation])).toEqual([
    [composerSession().control, 'head', admitted[0]!.operationId],
    [composerSession().control, 'last', admitted[2]!.operationId],
    [composerSession().control, 'second', admitted[1]!.operationId]
  ])
  expect(useAppStore.getState().agentSteerQueues[sessionId]).toBeUndefined()
})

it('fences the in-flight identity at any array position and leaves invalid moves inert', async () => {
  const old = pending('old-run', { runId: 'old-run' }), head = pending('head'), tail = pending('tail'), last = pending('last')
  useAppStore.setState({ agentSteerQueues: { [sessionId]: [old, head, tail, last] } })
  const held = gate()
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementationOnce(() => held.promise).mockResolvedValue()
  const drain = useAppStore.getState().flushAgentSteerQueue(sessionId)
  await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
  expect(useAppStore.getState().agentSteerInFlight[sessionId]).toBe('head')
  await openOutbox()
  expect(rowTexts()).toEqual(['old-run', 'head', 'tail', 'last'])
  expect((await moveButton('old-run', 'down')).disabled).toBe(true)
  expect((await moveButton('head', 'up')).disabled).toBe(true)
  expect((await moveButton('head', 'down')).disabled).toBe(true)
  expect((await moveButton('tail', 'up')).disabled).toBe(true)
  for (const [id, direction] of [['old-run', 'up'], ['old-run', 'down'], ['head', 'up'], ['head', 'down'], ['tail', 'up'], ['last', 'down'], ['gone', 'up']] as const) {
    useAppStore.getState().moveAgentSteer(sessionId, id, direction)
  }
  expect(queue()).toEqual([old, { ...head, promptCondition: { expectedRun: { runId: `run-${sessionId}` }, afterSubmissionId: null } }, tail, last])
  await move('last', 'up')
  expect(queue()).toEqual([old, { ...head, promptCondition: { expectedRun: { runId: `run-${sessionId}` }, afterSubmissionId: null } }, last, tail])
  await act(async () => { held.resolve(); await drain })
  expect(submit.mock.calls.map(call => call[1])).toEqual(['head'])
  expect(queue()).toEqual([old, last, tail])
  await act(async () => {
    for (const entry of [last, tail]) {
      await expect(useAppStore.getState().sendQueuedAgentSteer(sessionId, entry.operationId)).resolves.toBe('submitted')
    }
  })
  expect(submit.mock.calls.map(call => call[1])).toEqual(['head', 'last', 'tail'])
  expect(queue()).toEqual([old])
})

it('reconciles actual completed neighbors before a real DOM move and never resurrects a stale target', async () => {
  const delivered = pending('delivered'), first = pending('first'), last = pending('last')
  useAppStore.setState({ agentSteerQueues: { [sessionId]: [delivered, first, last] }, timelines: {
    [sessionId]: { agentSessionId: sessionId, revision: 1, items: [{ id: 'prompt:delivered', agentSessionId: sessionId,
      kind: 'user_message', title: 'Prompt', content: delivered.text, status: 'complete', source: 'user', createdAt: 1, updatedAt: 1 }] }
  } })
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue()
  await openOutbox()
  expect(rowTexts()).toEqual(['first', 'last'])
  await move('last', 'up')
  expect(queue()).toEqual([last, first])
  expect(rowTexts()).toEqual(['last', 'first'])
  useAppStore.getState().moveAgentSteer(sessionId, delivered.operationId, 'down')
  expect(queue()).toEqual([last, first])
  expect(submit).not.toHaveBeenCalled()
})

it('reordering retained historical intent neither grants execution nor changes its Run binding or failure', async () => {
  const old = pending('old', { runId: 'previous-run', status: 'deferred', error: 'Unknown delivery', errorCode: 'AGENT_EXECUTION_NOT_REQUESTED', awaitingExplicitSend: true })
  const unbound = pending('unbound', { status: 'restoring', error: 'Queued before restart', errorCode: 'AGENT_EXECUTION_NOT_REQUESTED', awaitingExplicitSend: true })
  delete unbound.runId
  const current = pending('current', { enqueuedAt: clock, status: 'deferred', error: 'Queued before restart', errorCode: 'AGENT_EXECUTION_NOT_REQUESTED', awaitingExplicitSend: true })
  useAppStore.setState({ agentSteerQueues: { [sessionId]: [old, unbound, current] } })
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue()
  const recover = vi.spyOn(api.sessions, 'recover')
  const drain = vi.spyOn(useAppStore.getState(), 'flushAgentSteerQueue')
  await openOutbox()
  await move('current', 'up')
  expect(queue()).toEqual([old, current, unbound])
  expect(submit).not.toHaveBeenCalled()
  expect(recover).not.toHaveBeenCalled()
  expect(drain).not.toHaveBeenCalled()
  await act(async () => { await useAppStore.getState().flushAgentSteerQueue(sessionId) })
  expect(queue()).toEqual([old, current, unbound])
  expect(submit).not.toHaveBeenCalled()
  expect(recover).not.toHaveBeenCalled()
})

it('retains the first time when an actual refusal is retried at a later clock', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(clock)
  expect(useAppStore.getState().enqueueAgentSteer(sessionId, 'retry')).toBe(true)
  const admitted = queue()[0]!
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValueOnce(new Error('busy')).mockRejectedValueOnce(new Error('busy again'))
  await useAppStore.getState().flushAgentSteerQueue(sessionId)
  expect(queue()[0]).toMatchObject({ ...admitted, promptCondition: { expectedRun: composerSession().control.run, afterSubmissionId: null },
    status: 'deferred', awaitingExplicitSend: true, logId: expect.any(String), error: 'busy' })
  now.mockReturnValue(clock + 180_000)
  await expect(useAppStore.getState().sendQueuedAgentSteer(sessionId, admitted.operationId)).rejects.toThrow('busy again')
  expect(queue()).toEqual([{ ...admitted, promptCondition: { expectedRun: { runId: `run-${sessionId}` }, afterSubmissionId: null }, status: 'deferred', awaitingExplicitSend: true, logId: expect.any(String), error: 'busy again' }])
  expect(submit.mock.calls.map(call => call[2])).toEqual([admitted.operationId, admitted.operationId])
  expect(queue()[0]!.enqueuedAt).toBe(clock)
})

it('preserves first admission time through real restoration, once-only binding and a delivery refusal', async () => {
  await initialize('exited')
  const now = vi.spyOn(Date, 'now').mockReturnValue(clock)
  expect(useAppStore.getState().enqueueAgentSteer(sessionId, 'restore')).toBe(true)
  const admitted = queue()[0]!
  expect(admitted.runId).toBeUndefined()
  const revived = { ...composerSession(), control: { ...composerSession().control, run: { runId: 'revived-run' } } }
  const recover = vi.spyOn(api.sessions, 'recover').mockResolvedValue({ kind: 'resumed', session: revived })
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue()
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValue(new Error('busy after restoration'))
  now.mockReturnValue(clock + 180_000)
  await useAppStore.getState().flushAgentSteerQueue(sessionId)
  expect(queue()).toEqual([{ ...admitted, promptCondition: { expectedRun: { runId: 'revived-run' }, afterSubmissionId: null }, runId: 'revived-run', status: 'deferred', awaitingExplicitSend: true, logId: expect.any(String), error: 'busy after restoration' }])
  expect(recover).toHaveBeenCalledExactlyOnceWith(composerSession().control, _hygiene_fixturePath("repo"), admitted.operationId, { trigger: 'input' })
  expect(submit.mock.calls.map(([target, text, operation, condition]) => [target, text, operation, condition]))
    .toEqual([[revived.control, admitted.text, admitted.operationId, { expectedRun: revived.control.run, afterSubmissionId: null }]])
})

it('writes moved order and recorded or unknown time through the existing persistence owner and hydration', async () => {
  // Drain the real writer before changing clocks. No prior timeout can own this sample.
  await checkpointMountedSpaceInputs()
  vi.useFakeTimers()
  window.localStorage.removeItem('agentmux-workbench-v1')
  await initialize()
  vi.setSystemTime(clock)
  expect(useAppStore.getState().enqueueAgentSteer(sessionId, 'first')).toBe(true)
  const first = queue()[0]!
  vi.setSystemTime(clock + 90_000)
  expect(useAppStore.getState().enqueueAgentSteer(sessionId, 'last')).toBe(true)
  const last = queue()[1]!, old = pending('old')
  useAppStore.setState({ agentSteerQueues: { [sessionId]: [first, old, last] } })
  useAppStore.getState().moveAgentSteer(sessionId, last.operationId, 'up')
  await vi.advanceTimersByTimeAsync(450)
  const serialized = window.localStorage.getItem('agentmux-workbench-v1')
  expect(serialized).toBeTypeOf('string')
  const durable = JSON.parse(serialized!)
  expect(durable.state.agentSteerQueues[sessionId]).toEqual([first, last, old])
  expect(durable.version).toBe(1)
  useAppStore.setState({ agentSteerQueues: {} })
  expect(useAppStore.getState().agentSteerQueues[sessionId]).toBeUndefined()
  await useAppStore.persist.rehydrate()
  expect(queue()).toEqual([first, last, old])
  expect(queue()[0]).not.toBe(first)
  expect(queue()[2]!.enqueuedAt).toBeUndefined()
  await checkpointMountedSpaceInputs()
})
