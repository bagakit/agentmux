// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'
import { fileUploadRevision } from '@agentmux/core/files'
import { expandComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { consumeInputReceipt, useAppStore, type AgentSteerQueueEntry } from '../src/renderer/src/store'

const dom = composerDOM(), session = composerSession(), sid = session.id
const run = session.control.run, operationId = 'original-operation', text = 'review.png 看看这张图片'
const key = { kind: 'prompt' as const, agentSessionId: sid, expectedRun: run, submissionId: operationId }
const ref = { key, waitGeneration: 1 }
const unavailable = (): AgentInputSubmissionReceipt => ({
  key, ref, status: 'waiting', observation: 'rejoin-needed', persistence: 'confirmed', admission: null,
  control: { ref, state: 'enabled', at: 1, waiting: { phase: 'input-environment', reason: 'original-input-unconfirmed',
    wake: 'explicit-rejoin', failure: { name: 'AgentMuxError', code: 'AGENT_PROMPT_IMAGE_UNAVAILABLE', message: 'Image unavailable',
      detail: '1', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } } } }
})
const stopped = (): AgentInputSubmissionReceipt => ({ ...unavailable(), status: 'stopped', observation: 'closed',
  control: { ref, state: 'stopped-before-dispatch', at: 2 } })
const original = (inputReceipt = unavailable()): AgentSteerQueueEntry => ({
  operationId, text, origin: 'manual', runId: run.runId, status: 'deferred', promptCondition: null,
  awaitingExplicitSend: true, execution: 'immediate', directInputControl: session.control,
  directInputBinding: { expectedRun: run, admissionIntent: { kind: 'session-conversation' } },
  inputIntakeStarted: true, inputReceipt, inputImages: [{ start: 0, end: text.indexOf(' '),
    bodyRevision: fileUploadRevision(new TextEncoder().encode(text)), upload: {
      hostId: session.hostId, agentSessionId: sid, expectedRun: { runId: 'prior-run' }, operationId: 'original-image-upload',
      name: 'review.png', mimeType: 'image/png', byteLength: 3, revision: fileUploadRevision(new Uint8Array([1, 2, 3])) } }]
})
const entry = () => useAppStore.getState().agentSteerQueues[sid]![0]!
const draft = () => expandComposerInput(useAppStore.getState().agentComposerDrafts[sid]!)
const move = () => useAppStore.getState().moveQueuedAgentSteerToDraft(sid, operationId, text, run.runId, undefined, ref)
const send = () => useAppStore.getState().sendQueuedAgentSteer(sid, operationId)
const replace = (input: AgentInputSubmissionReceipt) => useAppStore.setState({ agentSteerQueues: { [sid]: [original(input)] } })
beforeEach(async () => {
  const dispose = await useAppStore.getState().initialize(); dispose()
  useAppStore.setState({ config: composerConfig, sessions: [session], agentSteerQueues: { [sid]: [original()] },
    agentComposerDrafts: { [sid]: '先前的草稿' }, agentSteerInFlight: {}, agentSteerInFlightPhase: {}, timelines: {} })
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue()
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue()
  vi.spyOn(api.sessions, 'rejoinInputWaiting').mockImplementation(async () => unavailable())
  vi.spyOn(api.sessions, 'inspectInput').mockImplementation(async () => stopped())
  vi.spyOn(api.sessions, 'stopInputWaiting').mockImplementation(async (_control, ref, cancelOperationId) =>
    ({ ref, cancelOperationId, outcome: 'stopped-before-dispatch', at: 2 }))
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
})

it('wakes only the selected wait in the compact composer, then moves the stopped original into the latest draft once', async () => {
  const sending = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer')
  const moving = vi.spyOn(useAppStore.getState(), 'moveQueuedAgentSteerToDraft')
  await dom.render(<AgentSessionComposer sessionId={sid} />)
  const card = () => document.querySelector('.composer-pending__card')!
  expect(card().querySelector('.composer-pending__disclosure')?.getAttribute('aria-label')).toContain('第 1 张图片不可用')
  await act(async () => {
    card().querySelector<HTMLButtonElement>('[aria-label="接回原等待"]')!.click()
    await sending.mock.results[0]!.value
  })
  expect(api.sessions.rejoinInputWaiting).toHaveBeenCalledExactlyOnceWith(session.control, ref, 'wake-only')
  expect(api.sessions.inspectInput).not.toHaveBeenCalled()
  await act(async () => card().querySelector<HTMLButtonElement>('.composer-pending__disclosure')!.click())
  expect(card().querySelector('.composer-pending__details')!.textContent).toContain('第 1 张图片不可用')
  const stop = vi.mocked(api.sessions.stopInputWaiting)
  stop.mockImplementationOnce(async (_control, selected, cancelOperationId) => {
    expect(entry().archived).toBeUndefined()
    useAppStore.setState({ agentComposerDrafts: { [sid]: '更新后的草稿' } })
    return { ref: selected, cancelOperationId, outcome: 'stopped-before-dispatch', at: 2 }
  })
  await act(async () => {
    card().querySelector<HTMLButtonElement>('.composer-pending__recover')!.click()
    await moving.mock.results[0]!.value
    await move()
  })
  expect(stop).toHaveBeenCalledExactlyOnceWith(session.control, ref, entry().inputStopIntent!.cancelOperationId)
  expect(entry()).toMatchObject({ movedToDraft: true, archived: true, text, inputImages: original().inputImages })
  expect(draft().text).toBe('更新后的草稿\n\n' + text)
  expect(draft().inputImages.map(image => image.upload)).toEqual(original().inputImages!.map(image => image.upload))
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('continues a recovered original observation in one click without treating an unavailable admission as dispatch', async () => {
  replace({ ...unavailable(), status: 'unknown', admissionFailure: { name: 'Error', message: 'Read failed' } })
  vi.mocked(api.sessions.inspectInput).mockResolvedValue(unavailable())
  await send()
  expect(api.sessions.inspectInput).toHaveBeenCalledWith(session.control, key)
  expect(api.sessions.rejoinInputWaiting).toHaveBeenCalledExactlyOnceWith(session.control, ref, 'wake-only')
  expect(entry().inputReceipt?.status).toBe('waiting')
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it.each(['stopped', 'new-generation'])('a fresh inspection cannot retarget the original click to %s', async race => {
  const next = { ...ref, waitGeneration: 2 }
  replace({ ...unavailable(), status: 'unknown', admissionFailure: { name: 'Error', message: 'Read failed' } })
  vi.mocked(api.sessions.inspectInput).mockResolvedValue(race === 'stopped' ? stopped() :
    { ...unavailable(), ref: next, control: { ...unavailable().control, ref: next } })
  await send()
  expect(api.sessions.rejoinInputWaiting).not.toHaveBeenCalled()
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it.each(['observation-stopped', 'stale-generation', 'wrong-stop', 'wrong-ref', 'new-wait'] as const)(
  'retains both the pending image and draft after %s', async outcome => {
    const next = { ...ref, waitGeneration: 2 }
    vi.mocked(api.sessions.stopInputWaiting).mockImplementation(async (_control, selected, cancelOperationId) => ({
      ref: outcome === 'wrong-ref' ? next : selected, cancelOperationId: outcome === 'wrong-stop' ? 'another-stop' : cancelOperationId,
      outcome: outcome === 'observation-stopped' || outcome === 'stale-generation' ? outcome : 'stopped-before-dispatch', at: 2 }))
    vi.mocked(api.sessions.inspectInput).mockResolvedValue(outcome === 'new-wait'
      ? { ...unavailable(), ref: next, control: { ...unavailable().control, ref: next, at: 3 } } : unavailable())
    await expect(move()).rejects.toMatchObject({ code: expect.any(String) })
    expect(entry().archived).toBeUndefined()
    expect(draft().text).toBe('先前的草稿')
    expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  })

it.each(['unknown', 'dispatch-authorized', 'admitted'] as const)('cannot move a %s image into a new message', async state => {
  const input = unavailable()
  if (state === 'dispatch-authorized') input.control.state = state
  else input.status = state
  replace(input)
  await dom.render(<AgentSessionComposer sessionId={sid} />)
  expect(document.querySelector('.composer-pending__recover')).toBeNull()
  await expect(move()).rejects.toMatchObject({ code: expect.any(String) })
  expect(api.sessions.stopInputWaiting).not.toHaveBeenCalled()
  expect(draft().text).toBe('先前的草稿')
})

it('recovers a lost stop reply after rehydration on a new Run with the original stop ID and no resend', async () => {
  const stop = vi.mocked(api.sessions.stopInputWaiting)
  stop.mockRejectedValueOnce(new Error('Lost stop acknowledgement'))
  await expect(move()).rejects.toThrow('Lost stop acknowledgement')
  const recorded = structuredClone(entry())
  expect(recorded.archived).toBeUndefined()
  expect(draft().text).toBe('先前的草稿')
  useAppStore.setState({ agentSteerQueues: {}, agentComposerDrafts: {} })
  const storage = useAppStore.persist.getOptions().storage!
  vi.spyOn(storage, 'getItem').mockResolvedValue({ state: { ...useAppStore.persist.getOptions().partialize!(useAppStore.getState()), agentSteerQueues: { [sid]: [recorded] },
    agentComposerDrafts: { [sid]: '原草稿' } }, version: 1 })
  await useAppStore.persist.rehydrate()
  const newRun = 'next-run'
  useAppStore.setState({ sessions: [{ ...session, control: { ...session.control, run: { runId: newRun } } }] })
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(stop).toHaveBeenCalledTimes(1)
  await useAppStore.getState().moveQueuedAgentSteerToDraft(sid, operationId, text, newRun, undefined, ref)
  expect(stop.mock.calls[1]).toEqual([session.control, ref, recorded.inputStopIntent!.cancelOperationId])
  expect(entry().archived).toBe(true)
  expect(draft().text).toBe('原草稿\n\n' + text)
  expect(api.sessions.rejoinInputWaiting).not.toHaveBeenCalled()
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('finishes a stopped image move to the same Mote after a lost draft ACK and a Run change', async () => {
  const launcher = useLauncherState.getState(), owner = 'mote-main-start:attachment'
  const destination = () => useLauncherState.getState().drafts[owner]!
  const transfer = (runId: string) => useAppStore.getState().moveQueuedAgentSteerToDraft(sid, operationId, text, runId, owner, ref)
  const checkpoint = desktopUserFragments.checkpoint.bind(desktopUserFragments)
  try {
    launcher.setDraft(owner, 'prompt', 'Mote 原稿')
    let lost = false
    vi.spyOn(desktopUserFragments, 'checkpoint').mockImplementation(async name => {
      await checkpoint(name)
      if (name === 'launcher' && !lost) { lost = true; throw new Error('Lost draft ACK') }
    })
    await expect(transfer(run.runId)).rejects.toThrow('Lost draft ACK')
    expect(entry().archived).not.toBe(true)
    expect(destination().queuedInputMoves?.[operationId]).toMatchObject({ sessionId: sid, waitGeneration: ref.waitGeneration })
    const edited = destination().prompt + '\n后补内容'
    launcher.setDraft(owner, 'prompt', edited)
    const next = { runId: 'next-run' }
    useAppStore.setState({ sessions: [{ ...session, control: { ...session.control, run: next } }] })
    await transfer(next.runId)
    expect(entry()).toMatchObject({ archived: true, movedToDraft: true })
    expect(destination().queuedInputMoves?.[operationId]).toBeUndefined()
    const moved = expandComposerInput(destination().prompt!)
    expect(moved.text).toBe('Mote 原稿\n\n' + text + '\n后补内容')
    expect(moved.inputImages.map(image => image.upload)).toEqual(original().inputImages!.map(image => image.upload))
    expect(draft().text).toBe('先前的草稿')
    expect(api.sessions.stopInputWaiting).toHaveBeenCalledExactlyOnceWith(session.control, ref, entry().inputStopIntent!.cancelOperationId)
    expect(api.sessions.rejoinInputWaiting).not.toHaveBeenCalled()
    expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  } finally { useLauncherState.setState(launcher, true) }
})

it('keeps rejoin visible after a late owned reply, then accepts a real same-position reacquisition', async () => {
  const snapshot = (sequence: number, observation: 'owned' | 'rejoin-needed'): AgentInputSubmissionReceipt => ({
    key, ref, observation, status: 'waiting', persistence: 'confirmed', admission: null,
    controlPosition: { queueId: 'q', incarnation: 'first', sequence: 2 },
    observationPosition: { ownerId: 'observer', sequence },
    control: { ref, state: 'enabled', at: 1, waiting: { phase: 'runtime', reason: 'runtime-unavailable', wake: 'runtime-restored' } },
    ...(observation === 'rejoin-needed' ? { continuation: 'rejoin-wait' } : {})
  })
  const sending = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer')
  const early = snapshot(1, 'owned'), released = snapshot(2, 'rejoin-needed')
  replace(early)
  await dom.render(<AgentSessionComposer sessionId={sid} />)
  const label = () => document.querySelector('.composer-pending__card .composer-pending__send')?.getAttribute('aria-label')
  await act(async () => consumeInputReceipt(sid, released))
  expect(label()).toBe('接回原等待')
  await act(async () => consumeInputReceipt(sid, early))
  expect(label()).toBe('接回原等待')
  vi.mocked(api.sessions.rejoinInputWaiting).mockResolvedValue(snapshot(3, 'owned'))
  await act(async () => {
    document.querySelector<HTMLButtonElement>('.composer-pending__card .composer-pending__send')!.click()
    await sending.mock.results[0]!.value
  })
  expect(api.sessions.rejoinInputWaiting).toHaveBeenCalledExactlyOnceWith(session.control, ref, 'wake-only')
  expect(api.sessions.inspectInput).not.toHaveBeenCalled()
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  expect(entry().inputReceipt?.observation).toBe('owned')
})

it('a delayed Stop and its observation cannot settle the same key on another Host', async () => {
  const other = { ...session, hostId: 'another-host', control: { ...session.control, hostId: 'another-host' } }
  const replacement = { ...original(), directInputControl: other.control }
  vi.mocked(api.sessions.stopInputWaiting).mockImplementationOnce(async (_control, selected, cancelOperationId) => {
    useAppStore.setState({ sessions: [other], agentSteerQueues: { [sid]: [replacement] } })
    return { ref: selected, cancelOperationId, outcome: 'stopped-before-dispatch', at: 2 }
  })
  await expect(move()).rejects.toHaveProperty('code')
  expect(entry()).toEqual(replacement)
  expect(draft().text).toBe('先前的草稿')
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('a mismatched post-Stop read cannot mark a different queued input stopped', async () => {
  const otherKey = { ...key, submissionId: 'other-wait' }, otherRef = { ...ref, key: otherKey }
  const other = { ...original(), operationId: otherKey.submissionId, inputReceipt: {
    ...unavailable(), key: otherKey, ref: otherRef, control: { ...unavailable().control, ref: otherRef } } }
  useAppStore.setState({ agentSteerQueues: { [sid]: [original(), other] } })
  vi.mocked(api.sessions.inspectInput).mockResolvedValueOnce({ ...stopped(), key: otherKey, ref: otherRef,
    control: { ...stopped().control, ref: otherRef } })
  await move()
  expect(useAppStore.getState().agentSteerQueues[sid]![1]).toEqual(other)
  expect(entry()).toMatchObject({ archived: true, movedToDraft: true })
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it.each(['newer wait', 'edited body', 'changed host'] as const)('archive never cancels a %s selected after the original click', async race => {
  const next = { ...ref, waitGeneration: 2 }
  const replacement = race === 'newer wait'
    ? original({ ...unavailable(), ref: next, control: { ...unavailable().control, ref: next, at: 5 } })
    : race === 'edited body' ? { ...original(), text: 'independently edited' }
    : { ...original(), directInputControl: { ...session.control, hostId: 'another-host' } }
  vi.mocked(api.sessions.inspectInput).mockImplementationOnce(async () => {
    useAppStore.setState({ agentSteerQueues: { [sid]: [replacement] } })
    return unavailable()
  })
  await expect(useAppStore.getState().archiveAgentSteer(sid, operationId, text, true)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(api.sessions.stopInputWaiting).not.toHaveBeenCalled()
  expect(entry()).toEqual(replacement)
  expect(draft().text).toBe('先前的草稿')
})

it('an empty archive inspection cannot hide or stop a wait first observed after the click', async () => {
  const { inputReceipt: _unobserved, ...pending } = original()
  useAppStore.setState({ agentSteerQueues: { [sid]: [pending] } })
  vi.mocked(api.sessions.inspectInput).mockImplementationOnce(async () => {
    consumeInputReceipt(sid, unavailable(), { hostId: session.hostId })
    return null
  })
  await expect(useAppStore.getState().archiveAgentSteer(sid, operationId, text, true)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(entry().inputReceipt).toEqual(unavailable())
  expect(entry().archived).not.toBe(true)
  expect(api.sessions.stopInputWaiting).not.toHaveBeenCalled()
  expect(api.sessions.rejoinInputWaiting).not.toHaveBeenCalled()
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('rejects stale archive text before any request can stop the original', async () => {
  await expect(useAppStore.getState().archiveAgentSteer(sid, operationId, 'outdated', true)).rejects.toHaveProperty('code')
  expect(api.sessions.stopInputWaiting).not.toHaveBeenCalled()
  expect(api.sessions.inspectInput).not.toHaveBeenCalled()
  expect(entry()).toEqual(original())
})
