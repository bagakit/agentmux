// @vitest-environment happy-dom
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentMuxAgentStopReceipt } from '@agentmux/core'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { AgentOperationFeedback } from '../src/renderer/src/components/AgentOperationFeedback'
import { agentOperationKey, beginAgentOperation, checkRetainedFork, inspectAgentOperation, settleAgentCreation, submitSessionRestart, updateAgentOperation, type AgentOperationFeedback as Operation } from '../src/renderer/src/lib/agent-operation-feedback'
import * as operationReferences from '../src/renderer/src/lib/agent-operation'
import { agentOperationsForSubject, persistedAgentOperations, restoredAgentOperations } from '../src/renderer/src/lib/agent-operation'
import { stopSessionInBackground } from '../src/renderer/src/lib/session-stop-background'

const initial = useAppStore.getState(), session = composerSession('operation-source')
const subject = { hostId: session.control.hostId, agentSessionId: session.control.agentSessionId }
const operation = (id: string): Operation => ({ kind: 'stop', operationId: id, control: session.control, subject, phase: 'pending', startedAt: 1 })
let root: Root, container: HTMLDivElement
const receipt = (id: string): AgentMuxAgentStopReceipt => ({ agentSessionId: session.control.agentSessionId, expectedRun: session.control.run,
  operationId: id, lifecycleOperationId: `lifecycle-${id}`, admission: 'new', retiredAt: 7,
  runtime: { observed: 'running', stop: 'graceful' }, stages: [] })
const render = () => act(async () => root.render(<div className="focus-context-card"><button>Original Agent</button><AgentOperationFeedback subject={subject} /></div>))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) { this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
    disconnect() {}
  })
  useAppStore.setState({ ...initial, config: composerConfig, sessions: [session], agentOperations: {}, error: null }, true)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove()
  vi.restoreAllMocks(); vi.unstubAllGlobals(); useAppStore.setState(initial, true)
})

it('a hanging original Stop is shared across consumers, keeps reading, and settles only from its matching receipt', async () => {
  let resolve!: (value: AgentMuxAgentStopReceipt) => void
  const stop = vi.spyOn(api.sessions, 'stop').mockImplementation(() => new Promise(done => { resolve = done }))
  const intent = { control: session.control, operationId: 'one-stop' }
  let sent!: Promise<boolean>
  await act(async () => { sent = stopSessionInBackground(intent) })
  await render()
  expect(container.textContent).toContain('停止中')
  expect(container.querySelector('button')?.textContent).toBe('Original Agent')
  expect(container.querySelector('[data-motion-active="true"]')).not.toBeNull()
  expect(stopSessionInBackground(intent)).toBe(sent)
  expect(stop).toHaveBeenCalledExactlyOnceWith(session.control, 'one-stop')
  await act(async () => { resolve(receipt('one-stop')); await sent })
  expect(useAppStore.getState().sessions).toEqual([session])
  expect(container.textContent).not.toContain('停止中')
})

it('restored references remain static and checking the original Stop cannot send it again', async () => {
  const original = operation('retained-stop')
  const refs = restoredAgentOperations({ [agentOperationKey(original)]: original })
  const stop = vi.spyOn(api.sessions, 'stop')
  const inspect = vi.spyOn(api.sessions, 'inspectStop').mockResolvedValue({ agentSessionId: subject.agentSessionId,
    expectedRun: session.control.run, phase: 'unconfirmed', canRetry: false, operationIdMatched: true, observedAt: 8 })
  useAppStore.setState({ agentOperations: refs })
  await render()
  expect(container.textContent).toContain('停止未确认')
  expect(container.querySelector('[data-motion-active="true"]')).toBeNull()
  expect(inspect).not.toHaveBeenCalled()
  await act(async () => { await inspectAgentOperation(original) })
  expect(inspect).toHaveBeenCalledExactlyOnceWith(session.control, original.operationId)
  expect(stop).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentOperations[agentOperationKey(original)]?.phase).toBe('unconfirmed')
})

it('continues a retained Stop only after the original owner explicitly says it was never admitted', async () => {
  const original = operation('original-not-admitted')
  useAppStore.setState({ agentOperations: restoredAgentOperations({ [agentOperationKey(original)]: original }) })
  const write = vi.spyOn(api.sessions, 'stop').mockResolvedValue(receipt(original.operationId))
  const check = vi.spyOn(api.sessions, 'inspectStop').mockResolvedValue({ agentSessionId: subject.agentSessionId, expectedRun: session.control.run,
    phase: 'not-requested', operationIdMatched: false, canRetry: true, observedAt: 8 })
  await act(async () => { await inspectAgentOperation(original) })
  expect(check).toHaveBeenCalledExactlyOnceWith(session.control, original.operationId)
  expect(write).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentOperations[agentOperationKey(original)]?.canContinue).toBe(true)
  await act(async () => {
    await stopSessionInBackground({ control: session.control, operationId: original.operationId }, { continueOriginal: true })
  })
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control, original.operationId)
})

it('reads a completed Restart while its original write reply is pending and ignores the late lost reply', async () => {
  let loseReply!: (error: Error) => void
  const operationId = 'one-pending-restart'
  const restart = vi.spyOn(api.sessions, 'restart').mockImplementation(async (_target, id, observeOnly) => {
    if (!observeOnly) return await new Promise((_done, fail) => { loseReply = fail })
    return { agentSessionId: subject.agentSessionId, operationId: id, expectedRun: session.control.run,
      previousRun: session.control.run, newRun: { runId: 'successor' }, phase: 'restarted', canRetry: false, observedAt: 2 }
  })
  const submission = submitSessionRestart(session, operationId)
  await vi.waitFor(() => expect(restart).toHaveBeenCalledExactlyOnceWith(session.control, operationId, false))
  const original = Object.values(useAppStore.getState().agentOperations)[0]!
  await act(async () => { await inspectAgentOperation(original) })
  expect(restart.mock.calls).toEqual([[session.control, operationId, false], [session.control, operationId, true]])
  expect(useAppStore.getState().agentOperations[agentOperationKey(original)]?.phase).toBe('succeeded')
  loseReply(Error('Original write acknowledgement was lost'))
  await submission
  expect(useAppStore.getState().agentOperations[agentOperationKey(original)]?.phase).toBe('succeeded')
})

it('a wrong original receipt cannot turn a healthy source into a completed Stop', async () => {
  vi.spyOn(api.sessions, 'stop').mockResolvedValue({ ...receipt('expected'), expectedRun: { runId: 'later-run' } })
  await act(async () => { expect(await stopSessionInBackground({ control: session.control, operationId: 'expected' })).toBe(false) })
  expect(Object.values(useAppStore.getState().agentOperations).map(item => item.phase)).toEqual(['unconfirmed'])
  expect(useAppStore.getState().sessions).toEqual([session])
})

it('Core retained/joined Stop receipts retain their canonical operation and the caller provenance', async () => {
  vi.spyOn(api.sessions, 'stop').mockResolvedValue({ ...receipt('original-core-stop'), admission: 'retained' })
  await act(async () => { expect(await stopSessionInBackground({ control: session.control, operationId: 'caller-stop' })).toBe(true) })
  const references = Object.values(useAppStore.getState().agentOperations)
  expect(references).toHaveLength(1)
  expect(references[0]).toMatchObject({ phase: 'succeeded', operationId: 'original-core-stop', callerOperationIds: ['caller-stop'] })
})

it.each(['stopping', 'error'] as const)('a late %s inspection cannot overwrite a confirmed original Stop', async outcome => {
  const original = operation(`late-${outcome}`)
  beginAgentOperation(original)
  let resolve!: (value: Awaited<ReturnType<typeof api.sessions.inspectStop>>) => void, reject!: (error: Error) => void
  vi.spyOn(api.sessions, 'inspectStop').mockImplementation(() => new Promise((done, fail) => { resolve = done; reject = fail }))
  const inspecting = inspectAgentOperation(original)
  vi.spyOn(api.sessions, 'stop').mockResolvedValue(receipt(original.operationId))
  await act(async () => { await stopSessionInBackground({ control: session.control, operationId: original.operationId }) })
  await act(async () => {
    if (outcome === 'error') reject(new Error('old read failed'))
    else resolve({ agentSessionId: subject.agentSessionId, expectedRun: session.control.run, phase: 'stopping', canRetry: true, operationIdMatched: true, observedAt: 1 })
    await inspecting
  })
  expect(useAppStore.getState().agentOperations[agentOperationKey(original)]?.phase).toBe('succeeded')
})

it('hiding the workface pauses motion while retaining its original pending state and reading', async () => {
  beginAgentOperation(operation('hide-operation'))
  await render()
  expect(container.querySelector('[data-motion-active="true"]')).not.toBeNull()
  const status = container.querySelector('[role="status"]')!
  expect(status.textContent).toBe('停止中')
  expect(container.querySelector('[data-operation-action="details"]')!.textContent).toBe('停止中')
  expect(status.getAttribute('data-text')).toBe(status.textContent)
  expect(container.querySelector('.agent-operation-feedback__motion')).toBeNull()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  expect(container.querySelector('[data-motion-active="true"]')).toBeNull()
  expect(container.textContent).toContain('停止中')
  expect(Object.values(useAppStore.getState().agentOperations)).toHaveLength(1)
})

it('explicit Continue reaches Core on the same operation while its earlier reader is still waiting', async () => {
  let release!: (value: AgentMuxAgentStopReceipt) => void
  const stop = vi.spyOn(api.sessions, 'stop').mockImplementationOnce(() => new Promise(done => { release = done }))
    .mockResolvedValueOnce(receipt('pending-reader'))
  vi.spyOn(api.sessions, 'inspectStop').mockResolvedValue({ agentSessionId: subject.agentSessionId,
    expectedRun: session.control.run, phase: 'stopping', canRetry: true, operationIdMatched: true, observedAt: 8 })
  let first!: Promise<boolean>
  await act(async () => { first = stopSessionInBackground({ control: session.control, operationId: 'pending-reader' }) })
  await render()
  const original = Object.values(useAppStore.getState().agentOperations)[0]!
  await act(async () => { await inspectAgentOperation(original) })
  await act(async () => container.querySelector<HTMLButtonElement>('[data-operation-action="details"]')!.click())
  const button = [...document.querySelectorAll('.agent-operation-feedback__popover button')].find(button => button.textContent?.includes('继续同次停止'))
  expect(button).toBeDefined()
  await act(async () => { button!.click() })
  expect(stop.mock.calls).toEqual([[session.control, 'pending-reader'], [session.control, 'pending-reader']])
  await act(async () => { release(receipt('pending-reader')); await first })
  expect(useAppStore.getState().sessions).toEqual([session])
})

it('operation indexing retains exact Host subjects and is stable during unrelated Session updates', async () => {
  const local = operation('same-id'), other: Operation = { ...local, subject: { ...subject, hostId: 'other-host' }, control: { ...session.control, hostId: 'other-host' } }
  beginAgentOperation(local); beginAgentOperation(other)
  const refs = useAppStore.getState().agentOperations, selected = agentOperationsForSubject(refs, subject)
  expect(selected).toEqual([local])
  useAppStore.setState({ sessions: [...useAppStore.getState().sessions, composerSession('unrelated')] })
  expect(agentOperationsForSubject(useAppStore.getState().agentOperations, subject)).toBe(selected)
  expect(agentOperationsForSubject(refs, other.subject)).toEqual([other])
})

it('retained operation feedback skips lookups on unrelated Runtime publications', async () => {
  const local = operation('hot-path-stop'), unrelated = composerSession('unrelated-session')
  beginAgentOperation(local)
  useAppStore.setState({ sessions: [session, unrelated] })
  const lookup = vi.spyOn(operationReferences, 'agentOperationsForSubject')
  const subjects = [subject, { ...subject, hostId: 'other-host' }, ...Array.from({ length: 37 }, (_, index) => ({
    hostId: subject.hostId, regionId: `unrelated-${index}`
  }))]
  await act(async () => root.render(subjects.map((original, index) => <section key={index}>
    <AgentOperationFeedback subject={original} compact="region" />
  </section>)))
  const readers = container.querySelectorAll('section')
  expect(readers).toHaveLength(39)
  expect(readers[0]?.textContent).toContain('停止中')
  expect(readers[1]?.textContent).toBe('')
  expect(lookup).toHaveBeenCalled()

  lookup.mockClear()
  const start = Math.max(Date.now(), unrelated.status.observedAt + 1)
  for (let index = 0; index < 8; index++) {
    await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: unrelated.control.hostId, event: {
      type: 'agent-status', agentSessionId: unrelated.control.agentSessionId,
      state: index % 2 ? 'waiting' : 'working', evidence: { source: 'native-hook', observedAt: start + index }
    } }))
  }
  expect(useAppStore.getState().sessions.find(item => item.id === unrelated.id)?.status.observedAt).toBe(start + 7)
  expect(lookup).toHaveBeenCalledTimes(0)

  await act(async () => updateAgentOperation(local, { phase: 'unconfirmed' }))
  expect(readers[0]?.textContent).toContain('停止未确认')
  expect(readers[1]?.textContent).toBe('')
})

it('only unresolved original references survive restart; confirmed success does not become a new warning', () => {
  const unresolved = operation('unresolved'), done = { ...operation('confirmed'), phase: 'succeeded' as const }
  const operations = { [agentOperationKey(unresolved)]: unresolved, [agentOperationKey(done)]: done }
  const retained = persistedAgentOperations(operations)
  expect(Object.values(retained)).toEqual([unresolved])
  expect(persistedAgentOperations(operations)).toBe(retained)
  expect(Object.values(restoredAgentOperations(retained)).map(item => item.phase)).toEqual(['unconfirmed'])
})

it('partial creation preserves its real result and does not mark or remove the source Agent', async () => {
  const fork: Operation = { kind: 'fork', operationId: 'one-fork', subject, phase: 'pending', startedAt: 1 }
  beginAgentOperation(fork)
  const report = { requestId: fork.operationId, outcome: 'partial' as const, from: null, to: null,
    agent: { agentSessionId: 'real-created-agent', hostId: 'local', runId: 'real-created-run' },
    resource: null, save: {}, issues: [{ step: 'save', code: 'SAVE_UNKNOWN', message: 'Save unconfirmed', recovery: 'inspect' }] } as unknown as NonNullable<Operation['report']>
  settleAgentCreation(fork, report)
  await render()
  expect(container.textContent).toContain('Fork部分完成')
  await act(async () => container.querySelector<HTMLButtonElement>('[data-operation-action="details"]')!.click())
  expect(document.querySelector('.agent-operation-feedback__popover')?.textContent).toContain('real-created-agent')
  expect(container.querySelector('[data-motion-active="true"]')).toBeNull()
  expect(useAppStore.getState().sessions).toEqual([session])
  expect(useAppStore.getState().agentOperations[agentOperationKey(fork)]?.report).toBe(report)
  const retired = { ...report, outcome: 'retired' as const }
  await act(async () => { settleAgentCreation(fork, retired) })
  expect(container.textContent).toContain('Fork目标已关闭')
  await act(async () => { settleAgentCreation(fork, { ...report, outcome: 'opened' }) })
  expect(useAppStore.getState().agentOperations[agentOperationKey(fork)]?.phase).toBe('retired')
  expect(useAppStore.getState().agentOperations[agentOperationKey(fork)]?.report).toBe(retired)
})

async function openCompactDetail() {
  const trigger = container.querySelector<HTMLButtonElement>('.agent-operation-feedback--compact button.agent-operation-feedback__label')!
  expect(trigger, 'the compact status is a real button').not.toBeNull()
  await act(async () => { trigger.click() })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  return trigger
}

it('compact operation details open in the maintained non-modal Portal and Escape returns to the original status', async () => {
  const original = { ...operation('compact-original'), phase: 'unconfirmed' as const, canContinue: true }
  beginAgentOperation(original)
  const inspect = vi.spyOn(api.sessions, 'inspectStop').mockResolvedValue({ agentSessionId: subject.agentSessionId,
    expectedRun: session.control.run, phase: 'stopping', canRetry: true, operationIdMatched: true, observedAt: 8 })
  const stop = vi.spyOn(api.sessions, 'stop')
  await act(async () => root.render(<div><input aria-label="Original draft" defaultValue="Keep reading" /><AgentOperationFeedback subject={subject} compact /></div>))
  expect(document.querySelector('.agent-operation-feedback__popover')).toBeNull()
  const trigger = await openCompactDetail()
  const panel = document.querySelector<HTMLElement>('.agent-operation-feedback__popover')!
  expect(panel).not.toBeNull()
  expect(container.contains(panel)).toBe(false)
  expect(panel.getAttribute('role')).toBe('dialog')
  expect(panel.getAttribute('aria-modal')).not.toBe('true')
  expect(panel.style.visibility).toBe('visible')
  expect(document.activeElement).toBe(panel)
  expect(panel.textContent).toContain(original.operationId)
  expect(panel.querySelector('button')?.closest('summary')).toBeNull()
  const check = [...panel.querySelectorAll('button')].find(button => button.textContent?.includes('核对原操作'))!
  await act(async () => { check.click() })
  expect(inspect).toHaveBeenCalledExactlyOnceWith(session.control, original.operationId)
  expect(stop).not.toHaveBeenCalled()
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(document.querySelector('.agent-operation-feedback__popover')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(useAppStore.getState().agentOperations[agentOperationKey(original)]?.phase).toBe('pending')
})

it('compact operation details dismiss outside without taking later input focus or losing the original unresolved operation', async () => {
  const original = { ...operation('compact-outside'), phase: 'unconfirmed' as const }
  beginAgentOperation(original)
  await act(async () => root.render(<div><input aria-label="Later draft" defaultValue="Later input stays here" /><AgentOperationFeedback subject={subject} compact /></div>))
  await openCompactDetail()
  expect(document.querySelector('.agent-operation-feedback__popover')).not.toBeNull()
  const input = container.querySelector('input')!
  await act(async () => {
    input.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    input.focus()
    input.setSelectionRange(6, 11)
    input.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }))
    input.click()
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(document.querySelector('.agent-operation-feedback__popover')).toBeNull()
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe('Later input stays here')
  expect([input.selectionStart, input.selectionEnd]).toEqual([6, 11])
  expect(useAppStore.getState().agentOperations[agentOperationKey(original)]).toBe(original)
})

it('closing compact details keeps later input focus while Escape return-focus is queued', async () => {
  const original = { ...operation('compact-later-focus'), phase: 'unconfirmed' as const }
  beginAgentOperation(original)
  await act(async () => root.render(<div><input aria-label="Later input" defaultValue="Keep my new selection" /><AgentOperationFeedback subject={subject} compact /></div>))
  await openCompactDetail()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(document.querySelector('.agent-operation-feedback__popover')).toBeNull()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    const input = container.querySelector('input')!
    input.focus(); input.setSelectionRange(8, 11)
    await act(async () => { await vi.runAllTimersAsync() })
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd]).toEqual([8, 11])
    expect(useAppStore.getState().agentOperations[agentOperationKey(original)]).toBe(original)
  } finally { vi.useRealTimers() }
})

it('an open compact result survives sibling decoration completion until its last reader closes it', async () => {
  const fork: Operation = { kind: 'fork', operationId: 'compact-reading-result', subject, phase: 'pending', startedAt: 1 }
  beginAgentOperation(fork)
  await act(async () => root.render(<><div className="focus-context-card"><AgentOperationFeedback subject={subject} /></div><AgentOperationFeedback subject={subject} compact /></>))
  const cardTrigger = container.querySelector<HTMLButtonElement>('.focus-context-card [data-operation-action="details"]')!
  await act(async () => { cardTrigger.click() })
  expect(cardTrigger.getAttribute('aria-expanded')).toBe('true')
  await openCompactDetail()
  const report = { requestId: fork.operationId, outcome: 'opened', from: null, to: null,
    agent: { agentSessionId: 'created-while-reading', hostId: 'local', runId: 'created-run' }, resource: null, save: {}, issues: [] } as unknown as NonNullable<Operation['report']>
  await act(async () => { settleAgentCreation(fork, report) })
  await act(async () => {
    container.querySelectorAll('.agent-operation-feedback__label').forEach(label => label.dispatchEvent(Object.assign(new Event('animationend', { bubbles: true }), { animationName: 'agent-operation-settle' })))
  })
  const panels = () => document.querySelectorAll('.agent-operation-feedback__popover')
  const panel = panels()[panels().length - 1]
  expect(panel, 'the original result stays available to its open reader').not.toBeNull()
  expect(panel!.textContent).toContain('created-while-reading')
  expect(useAppStore.getState().agentOperations[agentOperationKey(fork)]?.report).toBe(report)
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  expect(document.querySelector('.agent-operation-feedback__popover')).not.toBeNull()
  visibility.mockReturnValue('visible')
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  await act(async () => { panel!.querySelector<HTMLButtonElement>('[aria-label="关闭操作详情"]')!.click() })
  expect(panels()).toHaveLength(1)
  expect(cardTrigger.getAttribute('aria-expanded')).toBe('true')
  expect(useAppStore.getState().agentOperations[agentOperationKey(fork)]?.report).toBe(report)
  await act(async () => { cardTrigger.click() })
  const state = useAppStore.getState()
  expect(state.agentOperations[agentOperationKey(fork)]).toMatchObject({ phase: 'succeeded', feedbackDismissed: true })
  expect(persistedAgentOperations(state.agentOperations)).toEqual({})
  expect(beginAgentOperation({ ...fork, phase: 'unconfirmed' })).toMatchObject({ phase: 'succeeded' })
  expect(container.querySelectorAll('[data-operation-action="details"]')).toHaveLength(0)
  expect(useAppStore.getState().sessions).toEqual([session])
})

const retainedFork = (operationId: string): Extract<Operation, { kind: 'fork' }> =>
  ({ kind: 'fork', operationId, subject, phase: 'unconfirmed', startedAt: 1, admittedReference: true, receiptRead: 'needed' })

function originalForkCreation(fork: ReturnType<typeof retainedFork>, other = {}) {
  return {
    kind: 'agent', hostId: subject.hostId, agentSessionId: 'fork-child',
    forkedFrom: { agentSessionId: subject.agentSessionId },
    creation: { createOperationId: fork.operationId, initialPrompt: 'not-requested' },
    ...other,
  } as Awaited<ReturnType<typeof api.sessions.creation>>
}

it('reads one retained Fork across two consumers and confirms creation independently of placement', async () => {
  const fork = retainedFork('exact-fork')
  const execute = vi.fn<typeof initial.executeControl>().mockResolvedValue({
    operation: 'space.inspect', request: { requestId: fork.operationId, known: false, report: null },
  } as Awaited<ReturnType<typeof initial.executeControl>>)
  useAppStore.setState({ executeControl: execute })
  const resolve = vi.spyOn(api.sessions, 'resolveCreationSessionId').mockResolvedValue('fork-child')
  const creation = vi.spyOn(api.sessions, 'creation').mockResolvedValue(originalForkCreation(fork))
  beginAgentOperation(fork)
  await act(async () => {
    checkRetainedFork(fork)
    checkRetainedFork(fork)
    await inspectAgentOperation(fork)
  })
  await act(async () => root.render(<AgentOperationFeedback subject={subject} compact="focus-fork" />))
  expect(container.querySelector('button')?.getAttribute('aria-label')).toContain('Fork 已创建 · 原操作待核对')
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ operation: 'space.inspect', target: { requestId: fork.operationId } }))
  expect(resolve).toHaveBeenCalledExactlyOnceWith(subject.hostId, fork.operationId)
  expect(creation).toHaveBeenCalledExactlyOnceWith(subject.hostId, 'fork-child')
  const state = useAppStore.getState()
  expect(state.agentOperations[agentOperationKey(fork)]).toMatchObject({ phase: 'partial', confirmedForkChildId: 'fork-child' })
  expect(state.sessions).toEqual([session])
  expect(persistedAgentOperations(state.agentOperations)).toEqual({})
})

function retiredForkCreation(fork: ReturnType<typeof retainedFork>, other = {}) {
  return {
    kind: 'retired-agent', hostId: subject.hostId, agentSessionId: 'fork-child',
    history: { creation: { createOperationId: fork.operationId }, forkedFrom: { agentSessionId: subject.agentSessionId } },
    ...other,
  } as Awaited<ReturnType<typeof api.sessions.creation>>
}

it.each([0, 1000])('shows the original retired Fork without replay or extra reads with %i unrelated Sessions', async count => {
  const fork = retainedFork('retired-fork')
  const sessions = [session, ...Array.from({ length: count }, (_, i) => composerSession('other-' + i))]
  const execute = vi.fn<typeof initial.executeControl>().mockResolvedValue({
    operation: 'space.inspect', request: { requestId: fork.operationId, known: false, report: null },
  } as Awaited<ReturnType<typeof initial.executeControl>>)
  useAppStore.setState({ sessions, executeControl: execute })
  const resolve = vi.spyOn(api.sessions, 'resolveCreationSessionId').mockResolvedValue('fork-child')
  const creation = vi.spyOn(api.sessions, 'creation').mockResolvedValue(retiredForkCreation(fork))
  beginAgentOperation(fork)
  await act(async () => root.render(<AgentOperationFeedback subject={subject} compact="focus-fork" />))
  const trigger = await openCompactDetail()
  expect(trigger.getAttribute('aria-label')).toContain('Fork目标已关闭')
  const detail = document.querySelector('.agent-operation-feedback__popover')!
  expect(detail.textContent).toContain('子 Agent 已创建，后来已关闭')
  expect(detail.textContent).toContain('原放置回执仍待核对')
  expect(detail.textContent).toContain('fork-child')
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ operation: 'space.inspect', target: { requestId: fork.operationId } }))
  expect(resolve).toHaveBeenCalledExactlyOnceWith(subject.hostId, fork.operationId)
  expect(creation).toHaveBeenCalledExactlyOnceWith(subject.hostId, 'fork-child')
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(persistedAgentOperations(useAppStore.getState().agentOperations)).toEqual({})
})

it('rechecks a confirmed Fork child for later retirement and preserves its identity through an observation gap', async () => {
  const fork = retainedFork('recheck-fork')
  useAppStore.setState({ executeControl: vi.fn<typeof initial.executeControl>().mockResolvedValue({
    operation: 'space.inspect', request: { requestId: fork.operationId, known: false, report: null },
  } as Awaited<ReturnType<typeof initial.executeControl>>) })
  const resolve = vi.spyOn(api.sessions, 'resolveCreationSessionId').mockResolvedValue('fork-child')
  const creation = vi.spyOn(api.sessions, 'creation').mockResolvedValueOnce(originalForkCreation(fork))
    .mockResolvedValueOnce(retiredForkCreation(fork, { history: undefined }))
    .mockResolvedValueOnce(retiredForkCreation(fork))
  beginAgentOperation(fork)
  const current = () => useAppStore.getState().agentOperations[agentOperationKey(fork)]
  await inspectAgentOperation(fork)
  await inspectAgentOperation(fork)
  expect(current()).toMatchObject({ phase: 'partial', confirmedForkChildId: 'fork-child' })
  await inspectAgentOperation(fork)
  expect(current()).toMatchObject({ phase: 'retired', confirmedForkChildId: 'fork-child' })
  expect(resolve).toHaveBeenCalledTimes(1)
  expect(creation.mock.calls).toEqual(Array(3).fill([subject.hostId, 'fork-child']))
})

it.each([
  { history: undefined },
  { history: { creation: { createOperationId: 'bound-fork' } } },
  { history: { creation: { createOperationId: 'bound-fork' }, forkedFrom: { agentSessionId: 'wrong-source' } } },
  { history: { creation: { createOperationId: 'other' }, forkedFrom: subject } },
  { history: { creation: { createOperationId: 'bound-fork', persistence: 'unconfirmed' }, forkedFrom: subject } },
  { hostId: 'different-host' },
  { agentSessionId: 'different-child' },
])('does not attribute another retirement to the original Fork: %j', async wrong => {
  const fork = retainedFork('bound-fork')
  useAppStore.setState({ executeControl: vi.fn<typeof initial.executeControl>().mockResolvedValue({
    operation: 'space.inspect', request: { requestId: fork.operationId, known: false, report: null },
  } as Awaited<ReturnType<typeof initial.executeControl>>) })
  vi.spyOn(api.sessions, 'resolveCreationSessionId').mockResolvedValue('fork-child')
  vi.spyOn(api.sessions, 'creation').mockResolvedValue(retiredForkCreation(fork, wrong))
  beginAgentOperation(fork)
  await inspectAgentOperation(fork)
  expect(useAppStore.getState().agentOperations[agentOperationKey(fork)]).toMatchObject({ phase: 'unconfirmed' })
})

it.each([
  { forkedFrom: { agentSessionId: 'different-source' } },
  { hostId: 'different-host' },
  { creation: { createOperationId: 'different-operation' } },
  { creation: { createOperationId: 'bound-fork', persistence: 'unconfirmed' } },
])('keeps the Fork unconfirmed when creation does not prove the original: %j', async wrong => {
  const fork = retainedFork('bound-fork')
  useAppStore.setState({ executeControl: vi.fn<typeof initial.executeControl>().mockResolvedValue({
    operation: 'space.inspect', request: { requestId: fork.operationId, known: false, report: null },
  } as Awaited<ReturnType<typeof initial.executeControl>>) })
  vi.spyOn(api.sessions, 'resolveCreationSessionId').mockResolvedValue('fork-child')
  vi.spyOn(api.sessions, 'creation').mockResolvedValue(originalForkCreation(fork, wrong))
  beginAgentOperation(fork)
  await act(async () => inspectAgentOperation(fork))
  expect(useAppStore.getState().agentOperations[agentOperationKey(fork)]).toMatchObject({ phase: 'unconfirmed' })
  expect(useAppStore.getState().agentOperations[agentOperationKey(fork)]).not.toHaveProperty('confirmedForkChildId')
})

it('a late legacy receipt cannot overwrite a newer complete Fork observation', async () => {
  const fork = retainedFork('late-fork')
  let finish!: (value: Awaited<ReturnType<typeof api.sessions.creation>>) => void
  const creation = vi.spyOn(api.sessions, 'creation').mockImplementation(() => new Promise(resolve => { finish = resolve }))
  vi.spyOn(api.sessions, 'resolveCreationSessionId').mockResolvedValue('fork-child')
  useAppStore.setState({ executeControl: vi.fn<typeof initial.executeControl>().mockResolvedValue({
    operation: 'space.inspect', request: { requestId: fork.operationId, known: false, report: null },
  } as Awaited<ReturnType<typeof initial.executeControl>>) })
  beginAgentOperation(fork)
  const pending = inspectAgentOperation(fork)
  await vi.waitFor(() => expect(creation).toHaveBeenCalled())
  const report = { requestId: fork.operationId, outcome: 'opened', issues: [] } as unknown as NonNullable<Operation['report']>
  settleAgentCreation(fork, report)
  finish(originalForkCreation(fork))
  await pending
  expect(useAppStore.getState().agentOperations[agentOperationKey(fork)]).toMatchObject({ phase: 'succeeded', report })
})
