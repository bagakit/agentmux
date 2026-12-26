import { MOTE_INPUT_GUIDANCE } from '@agentmux/core/mote-input-source'
import { composeAgentPrompt } from '@agentmux/core/agent-outbound-message'
import { rpcResponseError } from '@agentmux/core/public-rpc-http'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentInputMoteSource, AgentMuxInteractionOperationReceipt } from '@agentmux/core'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { mobileQuestionKey } from '../src/conversation/question-replies'
import { MobileApp } from '../src/MobileApp'
import { MobileConversationSurface } from '../src/conversation/MobileConversationSurface'
import { createLocalDrafts } from '../src/conversation/local-drafts'
import { mobileMoteInputSource } from '../src/conversation/mote-input-source'
import { createBrowserPlatform } from '../src/platform/browser'
import { DeviceWorkfaceStore, emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { acceptedPrompt, button, click, deferred, evidence, fixture, history, mount, mounted, paste, plainEnter, session } from './conversation-fixture'

const sid = 'session-original', connected = { state: 'connected' as const, message: 'Connected' }
const source: AgentInputMoteSource = { spaceId: 'original-mote', zoneId: 'original-zone', tabId: 'original-tab', regionId: 'original-region' }
const otherSource: AgentInputMoteSource = { spaceId: 'other-mote', zoneId: 'other-zone', tabId: 'other-tab', regionId: 'other-region' }
const identity = { name: 'Original member', project: 'Original project', mote: { spaceId: source.spaceId },
  context: { ...source, workspaceId: 'original-workspace', displayWorkspaceId: 'original-display', groupId: 'original-group' } }
const platform = createBrowserPlatform()
const record = () => getDeviceWorkface().snapshot().record.conversation
const prompt = () => record().attempts.find(([key]) => key === JSON.stringify(['draft', sid]))?.[1]
const surface = (f: ReturnType<typeof fixture>, moteSource: AgentInputMoteSource | undefined) =>
  <MobileConversationSurface client={f.client} agentSessionId={sid} moteSource={moteSource} connection={connected} platform={platform} />

beforeEach(async () => { localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
afterEach(async () => {
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
  document.body.replaceChildren(); vi.restoreAllMocks()
})

it('the actual App sends and durably retains the original Mote Region before its manual prompt dispatch', async () => {
  const f = fixture()
  let durableAtDispatch: unknown
  await getDeviceWorkface().updatePresentation({ selectedSessionId: sid, hostUrl: '', panel: 'conversation' },
    { primary: 'mote', showSession: true, showGoalWork: false, identity, profile: null,
      recentMoteSpaceId: source.spaceId, moteView: { spaceId: source.spaceId, section: 'threads', detail: true, directAgent: true } })
  f.client.forwardRpc = vi.fn().mockImplementation(async (method: string) => method === 'space.ls' || method === 'space.inspect'
    ? { catalog: { spaces: [], zones: [], tabs: [], regions: [], bindings: [], locations: [], agentPresentation: [] } }
    : { agents: [], workspaces: [], projects: [], executors: [], unavailable: [], goals: [], topics: [], categories: [] })
  f.submit.mockImplementation(async input => {
    durableAtDispatch = structuredClone(prompt())
    return acceptedPrompt(input)
  })
  const view = await mount(<MobileApp client={f.client} connection={connected} platform={platform} restoreWorkface />)
  await paste(view.element, 'Original Mote member decision')
  expect(f.submit).not.toHaveBeenCalled()
  await click(button(view.element, 'Send'))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(f.submit.mock.calls[0]![0]).toMatchObject({ agentSessionId: sid, moteSource: source, admissionIntent: { kind: 'manual-actor' } })
  expect(f.submit.mock.calls[0]![0]).toMatchObject({ agentMuxNote: MOTE_INPUT_GUIDANCE })
  expect(f.submit.mock.calls[0]![0].prompt).toBe('Original Mote member decision')
  expect(durableAtDispatch).toMatchObject({ operationId: f.submit.mock.calls[0]![0].operationId, agentMuxNote: MOTE_INPUT_GUIDANCE, moteSource: source, inputRequested: true, phase: 'sending' })
  expect(createLocalDrafts().attempts.get(JSON.stringify(['draft', sid]))?.moteSource).toEqual(source)
})

it('conditioned prompt retries retain the exact original operation and source across navigation and device restoration', async () => {
  const f = fixture()
  let durableAtDispatch: unknown
  f.submit.mockImplementationOnce(async input => {
    durableAtDispatch = structuredClone(prompt())
    throw new Error('Original transport acknowledgement unavailable')
  })
  const view = await mount(surface(f, source))
  await paste(view.element, 'Original conditioned input'); await plainEnter(view.element)
  expect(f.submit).toHaveBeenCalledOnce()
  const original = structuredClone(f.submit.mock.calls[0]![0])
  expect(durableAtDispatch).toMatchObject({ operationId: original.operationId, moteSource: source, phase: 'sending' })
  expect(original.moteSource).toEqual(source)
  expect(original.agentMuxNote).toBe(MOTE_INPUT_GUIDANCE)
  expect(createLocalDrafts().attempts.get(JSON.stringify(['draft', sid]))).toMatchObject({ phase: 'unknown', moteSource: source })
  await click(button(view.element, 'Send'))
  expect(f.submit).toHaveBeenCalledOnce()
  await view.render(null)
  await view.render(surface(f, otherSource))
  await click(button(view.element, '重试发送'))
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(f.submit.mock.calls[1]![0]).toEqual(original)
})

it.each(['Enter', 'retry', 'Send'] as const)('replaces a refused member Enter only at the original Mote source on %s', async action => {
  const f = fixture(), text = 'Member message'
  const note = action === 'Send' ? 'Earlier frozen platform note' : MOTE_INPUT_GUIDANCE
  if (action === 'Send') {
    const local = createLocalDrafts(), key = JSON.stringify(['draft', sid])
    local.drafts.set(key, text)
    local.attempts.set(key, { operationId: 'never-requested', runId: 'run-original', draft: text,
      phase: 'rejected', message: '', inputRequested: false, originalHostId: 'host-original', originalRuntimeId: 'original-runtime',
      moteSource: source, agentMuxNote: note, request: { condition: { expectedRun: { runId: 'run-original' }, afterSubmissionId: null },
        execution: 'default', explicit: false, runtimeId: 'original-runtime' } })
    await local.save()
  }
  f.submit.mockRejectedValueOnce(rpcResponseError({ jsonrpc: '2.0', id: 1, error: {
    code: -32000, message: 'Refused before admission.',
    data: { code: action === 'Send' ? 'AGENT_TURN_END_UNCONFIRMED' : 'AGENT_PROMPT_CONDITION_CHANGED',
      controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } }
  } }))
  const view = await mount(surface(f, source))
  if (action !== 'Send') await paste(view.element, text)
  await plainEnter(view.element)
  const [first] = f.submit.mock.calls[0]!
  expect(first).toMatchObject({ execution: 'default', afterSubmissionId: null, moteSource: source, agentMuxNote: note })
  const current = { ...session(), promptCompletionAdmission: {
    operationId: 'other-phase', submissionId: 'other-input', startByte: 0, endByte: 5, acknowledged: true as const
  } }
  await act(async () => f.emit({ type: 'agent-session', session: current }))
  const resend = () => action === 'Enter' ? plainEnter(view.element) : click(button(view.element, action === 'Send' ? 'Send' : '重试发送'))
  const changed = { ...source, regionId: otherSource.regionId }
  if (action === 'Enter') {
    const reading = deferred<typeof current>()
    vi.mocked(f.client.readAgentSession).mockReturnValueOnce(reading.promise)
    await resend()
    await view.render(surface(f, changed))
    await act(async () => reading.resolve(current))
  } else {
    await view.render(surface(f, changed))
    await resend()
  }
  expect(f.submit).toHaveBeenCalledOnce()
  expect(prompt()).toMatchObject({ operationId: first.operationId, phase: 'rejected', draft: first.prompt, moteSource: source })
  await view.render(surface(f, { ...source }))
  expect(f.submit).toHaveBeenCalledOnce()
  await resend()
  expect(f.submit).toHaveBeenCalledTimes(2)
  const [next] = f.submit.mock.calls[1]!
  expect(next.operationId).not.toBe(first.operationId)
  expect(next).toMatchObject({ agentSessionId: sid, expectedRun: first.expectedRun, prompt: first.prompt,
    moteSource: source, agentMuxNote: first.agentMuxNote, ...(action === 'Send'
      ? { execution: 'immediate', admissionIntent: { kind: 'manual-actor' } }
      : { execution: 'default', afterSubmissionId: 'other-input' }) })
  expect(record().attempts).toContainEqual([JSON.stringify(['refused-prompt', sid, first.operationId]),
    expect.objectContaining({ phase: 'rejected', moteSource: source, agentMuxNote: first.agentMuxNote })])
})

it('a legacy unknown prompt never acquires a new navigation source when explicitly retried', async () => {
  const f = fixture(), local = createLocalDrafts()
  local.attempts.set(JSON.stringify(['draft', sid]), { operationId: 'legacy-original-operation', runId: 'run-original', draft: 'Legacy original input',
    phase: 'unknown', message: 'Unknown original receipt', inputRequested: true, originalHostId: 'host-original', originalRuntimeId: 'original-runtime',
    request: { condition: { expectedRun: { runId: 'run-original' }, afterSubmissionId: null }, execution: 'default', explicit: false, runtimeId: 'original-runtime' } })
  await local.save()
  const view = await mount(surface(f, otherSource))
  await click(button(view.element, '重试发送'))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(f.submit.mock.calls[0]![0]).toMatchObject({ operationId: 'legacy-original-operation', prompt: 'Legacy original input' })
  expect(f.submit.mock.calls[0]![0]).not.toHaveProperty('moteSource')
  expect(f.submit.mock.calls[0]![0]).not.toHaveProperty('agentMuxNote')
})

it('manual prompt checks keep their original source and operation after navigation without replaying unknown input', async () => {
  const f = fixture()
  f.submit.mockRejectedValueOnce(new Error('Original manual acknowledgement unavailable'))
  const view = await mount(surface(f, source))
  await paste(view.element, 'Original manual input'); await click(button(view.element, 'Send'))
  expect(f.submit).toHaveBeenCalledOnce()
  const original = structuredClone(f.submit.mock.calls[0]![0])
  expect(original.moteSource).toEqual(source)
  expect(original.agentMuxNote).toBe(MOTE_INPUT_GUIDANCE)
  await view.render(surface(f, otherSource))
  await act(async () => {
    const details = view.element.querySelector<HTMLDetailsElement>('.mobile-delivery-details')!
    details.open = true
    details.dispatchEvent(new Event('toggle', { bubbles: true }))
  })
  await click(button(view.element, '核对原输入'))
  expect(f.inspectInput).toHaveBeenCalledWith({ key: { kind: 'prompt', agentSessionId: sid,
    expectedRun: original.expectedRun, submissionId: original.operationId } })
  expect(prompt()).toMatchObject({ operationId: original.operationId, phase: 'unknown', moteSource: source })
  expect(f.submit).toHaveBeenCalledOnce()
  expect(f.rejoinInput).not.toHaveBeenCalled()
})


it.each([undefined, 'Earlier frozen platform note'] as const)('a legacy original Mote source retains its frozen note=%s without adopting the upgraded guide', async savedNote => {
  const f = fixture(), local = createLocalDrafts()
  local.attempts.set(JSON.stringify(['draft', sid]), { operationId: 'legacy-mote-original-operation', runId: 'run-original', draft: 'Legacy exact human body',
    moteSource: source, ...(savedNote === undefined ? {} : { agentMuxNote: savedNote }),
    phase: 'unknown', message: 'Unknown original receipt', inputRequested: true, originalHostId: 'host-original', originalRuntimeId: 'original-runtime',
    request: { condition: { expectedRun: { runId: 'run-original' }, afterSubmissionId: null }, execution: 'default', explicit: false, runtimeId: 'original-runtime' } })
  await local.save()
  const view = await mount(surface(f, otherSource))
  expect(f.submit).not.toHaveBeenCalled()
  await click(button(view.element, '重试发送'))
  expect(f.submit).toHaveBeenCalledOnce()
  const input = f.submit.mock.calls[0]![0]
  expect(input).toMatchObject({ operationId: 'legacy-mote-original-operation', prompt: 'Legacy exact human body', moteSource: source })
  if (savedNote === undefined) expect(input).not.toHaveProperty('agentMuxNote')
  else expect(input.agentMuxNote).toBe(savedNote)
  expect(input.prompt).not.toContain('Mote collaboration:')
})

it.each([true, false])('an original admission only resumes when its frozen human message and platform note match: %s', async matches => {
  const f = fixture(), local = createLocalDrafts()
  const operationId = 'admission-original-operation', body = 'Original human message'
  const note = matches ? MOTE_INPUT_GUIDANCE : 'A different original platform note'
  const wire = composeAgentPrompt(body, note).text
  f.sessions.set(sid, { ...session(), promptCompletionAdmission: { submissionId: operationId, operationId, startByte: 0,
    endByte: new TextEncoder().encode(wire).length, acknowledged: false,
    intent: { run: { runId: 'run-original' }, ownerInstanceId: 'original-owner', prompt: wire, execution: 'default',
      plan: { kind: 'single-phase', data: wire }, message: { userContent: body, systemContext: note, authorHuman: true } } } })
  local.attempts.set(JSON.stringify(['draft', sid]), { operationId, runId: 'run-original', draft: body,
    moteSource: source, agentMuxNote: MOTE_INPUT_GUIDANCE, phase: 'unknown', message: 'Unknown original receipt',
    inputRequested: true, originalHostId: 'host-original', originalRuntimeId: 'original-runtime' })
  await local.save()
  const view = await mount(surface(f, otherSource))
  expect(f.submit).not.toHaveBeenCalled()
  await click(button(view.element, '重试发送'))
  if (!matches) {
    expect(f.submit).not.toHaveBeenCalled()
    expect(createLocalDrafts().attempts.get(JSON.stringify(['draft', sid]))).toMatchObject({ operationId, phase: 'unknown' })
  } else {
    expect(f.submit).toHaveBeenCalledOnce()
    expect(f.submit.mock.calls[0]![0]).toMatchObject({ agentSessionId: sid, operationId, expectedRun: { runId: 'run-original' },
      afterSubmissionId: operationId, prompt: body, authorHuman: true, execution: 'default', moteSource: source, agentMuxNote: MOTE_INPUT_GUIDANCE })
  }
})

const { mote: _mote, ...ordinaryIdentity } = identity
const { context: _context, ...unknownIdentity } = identity
it.each([
  ['non-Mote', ordinaryIdentity, sid],
  ['unknown Region', unknownIdentity, sid],
  ['different Mote', { ...identity, mote: { spaceId: 'different-space' } }, sid],
  ['background Session identity', identity, 'different-recipient']
] as const)('%s has no guessed source and keeps healthy prompt input available', async (_label, original, identityRecipient) => {
  const f = fixture(), moteSource = mobileMoteInputSource(original, sid, identityRecipient)
  expect(moteSource).toBeUndefined()
  const view = await mount(surface(f, moteSource))
  await paste(view.element, 'Healthy input without confirmed Mote source'); await click(button(view.element, 'Send'))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(f.submit.mock.calls[0]![0]).not.toHaveProperty('moteSource')
  expect(f.submit.mock.calls[0]![0]).not.toHaveProperty('agentMuxNote')
})

it('native question answers persist the exact source before dispatch and retry their original frozen reply after navigation', async () => {
  const f = fixture(), target = { source: history().source, turnId: 'original-turn', recordId: 'original-question' }
  f.setPage({ ...history(), nextCursor: null, items: [{ id: target.recordId, turnId: target.turnId, kind: 'assistant-message',
    contentParts: [{ kind: 'text', text: 'Original native question' }], questionRequest: { delivery: 'async', questions: [
      { id: 'choice', prompt: 'Original decision?', options: [{ id: 'keep', label: 'Keep original' }], acceptsText: false }
    ] } }] })
  f.sessions.set(sid, { ...session(), nativeHandle: { kind: 'provider', providerId: target.source.providerId, sessionId: target.source.nativeSessionId } })
  const key = mobileQuestionKey(sid, target, { hostId: 'host-original', runtimeId: 'original-runtime' })
  const durableAtDispatch: unknown[] = []
  const reply = vi.fn<AgentMuxHostedClient['replySessionQuestion']>().mockImplementation(async input => {
    durableAtDispatch.push(structuredClone(record().questions?.find(([id]) => id === key)?.[1]))
    return { agentSessionId: sid, source: input.source, recordId: input.recordId, questionIds: input.answers.map(answer => answer.questionId),
      operationId: input.operationId, outcome: 'submitted' }
  }).mockImplementationOnce(async input => {
    durableAtDispatch.push(structuredClone(record().questions?.find(([id]) => id === key)?.[1]))
    throw new Error('Question original acknowledgement unavailable')
  })
  Object.assign(f.client, { replySessionQuestion: reply })
  const view = await mount(surface(f, source))
  await click(button(view.element, 'Keep original')); await click(button(view.element, '发送答案'))
  expect(reply).toHaveBeenCalledOnce()
  expect(durableAtDispatch[0]).toMatchObject({ phase: 'sending', input: { moteSource: source, operationId: reply.mock.calls[0]![0].operationId } })
  expect(reply.mock.calls[0]![0]).toMatchObject({ ...target, moteSource: source, agentSessionId: sid, answers: [{ questionId: 'choice', answer: 'Keep original' }] })
  expect(createLocalDrafts().questions.get(key)?.input.moteSource).toEqual(source)
  await view.render(surface(f, otherSource)); await click(button(view.element, '继续原发送'))
  expect(reply).toHaveBeenCalledTimes(2)
  expect(durableAtDispatch[1]).toMatchObject({ input: { moteSource: source, operationId: reply.mock.calls[0]![0].operationId } })
  expect(reply.mock.calls[1]![0]).toEqual(reply.mock.calls[0]![0])
  expect(f.submit).not.toHaveBeenCalled()
})

it('permission responses persist the original Card operation and source before dispatch and preserve unknown responses after navigation', async () => {
  const f = fixture(), value = session()
  let durableAtDispatch: unknown
  const toolInput = JSON.stringify({ command: 'inspect', description: 'Review changes' })
  value.pendingInteraction = { request: { kind: 'permission', agentSessionId: sid, id: 'original-permission', title: 'Original request', evidence,
    toolName: 'Shell', toolInput, toolDescription: 'Review changes', toolInputShape: 'command-and-description',
    permissionHook: { receiptId: 'original-permission' }, options: [{ id: 'exact-allow', label: 'Original option', kind: 'allow-once' }] } }
  f.sessions.set(sid, value)
  f.respond.mockImplementationOnce(async input => {
    durableAtDispatch = structuredClone(record().responses[0]?.[1])
    throw new Error('Permission original acknowledgement unavailable')
  })
  const view = await mount(surface(f, source))
  await click(button(view.element, 'Original option'))
  expect(f.respond).toHaveBeenCalledOnce()
  expect(durableAtDispatch).toMatchObject({ phase: 'sending', original: { input: { moteSource: source, operationId: f.respond.mock.calls[0]![0].operationId } } })
  expect(f.respond.mock.calls[0]![0]).toMatchObject({ agentSessionId: sid, moteSource: source, expectedRequest: value.pendingInteraction.request,
    response: { kind: 'permission', requestId: 'original-permission', decision: { outcome: 'selected', optionId: 'exact-allow' } } })
  await view.render(surface(f, otherSource))
  expect(f.respond).toHaveBeenCalledOnce()
  expect(createLocalDrafts().responses.values().next().value).toMatchObject({ phase: 'unknown', original: { input: { moteSource: source } } })
  expect(view.element.textContent).toContain('还没确认答复是否送达')
  expect(view.element.textContent).not.toContain('可选择同一选项重试')
  expect(view.element.querySelector('.mobile-permission-answer')?.textContent).toContain('Original option 仅本次')
  const original = view.element.querySelector<HTMLDetailsElement>('.agent-interaction__parameters')!
  expect(original.open).toBe(false)
  expect(view.element.querySelectorAll('.agent-interaction pre')).toHaveLength(1)
  await click(original.querySelector('summary')!)
  expect(original.querySelector('pre')?.textContent).toBe(toolInput)
  expect(f.respond).toHaveBeenCalledOnce()
  const { response, operationId } = f.respond.mock.calls[0]![0]
  const request = value.pendingInteraction.request
  if (request.kind !== 'permission' || response.kind !== 'permission') throw Error('Expected a permission')
  const observed = { ...value, pendingInteraction: { request: { ...request, permissionHook: {
    receiptId: 'original-permission', response: { delivery: 'unknown' as const, value: response, operationId, responseDigest: 'observed' }
  } } } }
  await act(async () => f.emit({ type: 'agent-session', session: observed }))
  const details = view.element.querySelector('.agent-interaction__native-details')!
  await click(details.querySelector('summary')!)
  expect(details.querySelector('.mobile-permission-answer')?.textContent).toContain('Original option 仅本次')
  expect(f.respond).toHaveBeenCalledOnce()
})

it.each([source, undefined])('a cold refused permission retry keeps its entire original operation and source %j', async originalSource => {
  const f = fixture(), value = session(), local = createLocalDrafts()
  const request = { kind: 'permission' as const, agentSessionId: sid, id: 'original-permission', title: 'Original request', evidence,
    permissionHook: { receiptId: 'original-permission' }, options: [{ id: 'exact-allow', label: 'Original option', kind: 'allow-once' as const }] }
  value.pendingInteraction = { request }; f.sessions.set(sid, value)
  const original = { agentSessionId: sid, expectedRun: value.run, expectedRequest: request, operationId: 'original-rejected-permission',
    response: { kind: 'permission' as const, requestId: request.id, decision: { outcome: 'selected' as const, optionId: 'exact-allow' } },
    ...(originalSource ? { moteSource: originalSource } : {}) }
  local.responses.set(JSON.stringify([sid, value.run.runId, request.id, original.operationId]), { phase: 'rejected', message: 'Original refused reply',
    original: { input: original, runtimeId: 'original-runtime', hostId: 'host-original' } })
  await local.save()
  const view = await mount(surface(f, otherSource))
  await click(button(view.element, 'Original option'))
  expect(f.respond).toHaveBeenCalledExactlyOnceWith(original)
})

async function openSyncQuestion() {
  const f = fixture(), original = session()
  original.pendingInteraction = { request: { kind: 'question', agentSessionId: sid, id: 'original-question',
    evidence: { ...evidence, source: 'acp', acpAdapterId: 'original-adapter', acpSessionId: 'original-session' },
    questions: [{ id: 'topic', prompt: 'Choose a topic', options: [{ id: 'first', label: 'First topic' }, { id: 'second', label: 'Second topic' }] }] } }
  f.sessions.set(sid, original)
  const inspect = vi.fn<AgentMuxHostedClient['inspectAgentInteractionOperation']>()
  f.client.inspectAgentInteractionOperation = inspect
  const view = await mount(surface(f, source))
  return { f, original, view, inspect }
}

it('only reuses the refused operation when retrying the same answer without a remount', async () => {
  const { f, view } = await openSyncQuestion()
  f.respond.mockRejectedValue(Object.assign(new Error('Original denied'), { code: 'UNKNOWN_AGENT_INTERACTION',
    detail: 'interaction_unclaimed', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } }))
  for (const label of ['First topic', 'First topic', 'Second topic']) {
    await click(button(view.element, label))
    await vi.waitFor(() => expect(button(view.element, label).disabled).toBe(false))
  }
  const inputs = f.respond.mock.calls.map(([input]) => input)
  expect(inputs).toHaveLength(3)
  expect(inputs[1]).toEqual(inputs[0])
  expect(inputs[2]!.operationId).not.toBe(inputs[0]!.operationId)
  expect(record().responses.map(([, r]) => r.original?.input)).toEqual([inputs[0], inputs[2]])
})

async function savedSyncQuestion() {
  const { f, original, view, inspect } = await openSyncQuestion()
  f.respond.mockImplementationOnce(async input => ({ agentSessionId: sid, operationId: input.operationId, run: input.expectedRun,
    expectedRequest: input.expectedRequest, response: input.response, delivery: 'saved', nativeAdoption: 'unknown' }))
  await click(button(view.element, 'First topic'))
  const input = f.respond.mock.calls[0]![0], receipt = await f.respond.mock.results[0]!.value as AgentMuxInteractionOperationReceipt
  expect(input.moteSource).toEqual(source)
  expect(view.element.textContent).toContain('继续发送原答复')
  expect(button(view.element, 'Second topic').disabled).toBe(true)
  return { f, original, view, input, receipt, inspect }
}

it.each(['saved', 'unknown'] as const)('keeps the synchronous %s receipt observed before a late initial transport refusal', async delivery => {
  const { f, view, inspect } = await openSyncQuestion()
  const held = deferred<AgentMuxInteractionOperationReceipt>()
  f.respond.mockReturnValueOnce(held.promise)
  await click(button(view.element, 'First topic'))
  const input = f.respond.mock.calls[0]![0]
  inspect.mockResolvedValueOnce({ agentSessionId: sid, operationId: input.operationId, run: input.expectedRun,
    expectedRequest: input.expectedRequest, response: input.response, delivery, nativeAdoption: 'unknown' })
  await click(button(view.element, '查询答复结果'))
  await act(async () => held.reject(Object.assign(new Error('Late first refusal'), { code: 'CONTROL_FORBIDDEN' })))
  expect(record().responses[0]?.[1].phase).toBe('unknown')
  expect(button(view.element, 'Second topic').disabled).toBe(true)
  expect(view.element.textContent).not.toContain('Late first refusal')
  expect(view.element.textContent?.includes('继续发送原答复')).toBe(delivery === 'saved')
  expect(f.respond).toHaveBeenCalledOnce()
})

it('does not resume the saved answer when a peer already replaced the device record before the click', async () => {
  const { f, view, inspect, receipt } = await savedSyncQuestion()
  const peer = new DeviceWorkfaceStore(() => localStorage)
  await peer.replaceBackup(emptyDeviceWorkface())
  inspect.mockResolvedValue(receipt)
  await click(button(view.element, '继续发送原答复'))
  expect(f.respond).toHaveBeenCalledOnce()
  expect(view.element.textContent).toContain('设备记录已替换')
  expect(view.element.textContent).not.toContain('继续发送原答复')
  await click(button(view.element, '查询答复结果'))
  expect(inspect).toHaveBeenCalledOnce()
  expect(f.respond).toHaveBeenCalledOnce()
  expect(peer.snapshot().record.conversation.responses).toHaveLength(0)
})

it('selects the inspected saved answer over a newer competing unknown after reopening', async () => {
  const { f, view, input, receipt, inspect } = await savedSyncQuestion()
  await view.render(<div />)
  const backup = getDeviceWorkface().snapshot().record
  const other = { ...input, operationId: 'competing-operation', response: { kind: 'question' as const,
    requestId: input.expectedRequest.id, outcome: 'answered' as const, answers: [{ questionId: 'topic', optionId: 'second' }] } }
  backup.conversation.responses.push([JSON.stringify([sid, input.expectedRun.runId, input.expectedRequest.id, other.operationId]),
    { phase: 'unknown', original: { input: other, runtimeId: 'original-runtime', hostId: 'host-original' } }])
  await getDeviceWorkface().replaceBackup(backup)
  await view.render(surface(f, source))
  const originalStatus = () => view.element.querySelector<HTMLElement>(`[data-original-response="${input.operationId}"]`)!
  inspect.mockResolvedValue(receipt)
  f.respond.mockResolvedValueOnce({ ...receipt, delivery: 'acp-acknowledged' })
  await click(button(originalStatus(), '查询答复结果'))
  expect(originalStatus().closest('[data-request-id]')).not.toBeNull()
  const review = originalStatus().querySelector('details')!
  expect(review.open).toBe(false)
  expect(review.querySelector('summary')?.textContent).toBe('我的选择 · First topic')
  await act(async () => review.querySelector('summary')!.click())
  expect(review.open).toBe(true)
  expect(review.querySelector('pre')?.textContent).toBe('First topic')
  expect(f.respond).toHaveBeenCalledOnce()
  await click(button(originalStatus(), '继续发送原答复'))
  expect(f.respond.mock.calls).toEqual([[input], [input]])
  expect(record().responses.find(([, value]) => value.original?.input.operationId === input.operationId)?.[1].phase).toBe('confirmed')
  expect(record().responses.find(([, value]) => value.original?.input.operationId === other.operationId)?.[1].phase).toBe('unknown')
  expect(button(view.element, 'Second topic').disabled).toBe(true)
})

it('keeps malformed imported synchronous answers readable by operation without rendering untrusted answer payloads', async () => {
  const { f, view, input, inspect } = await savedSyncQuestion()
  await view.render(<div />)
  const backup = getDeviceWorkface().snapshot().record
  backup.conversation.responses = [{ answers: {} }, { answers: [null, { questionId: 'topic', text: {} }] },
    { answers: [{ questionId: 'topic', optionId: 'first' }] }].map((body, index) => {
    const operationId = 'old-answer-' + index
    const expectedRequest = { ...input.expectedRequest, questions: [{ id: 'topic', title: {}, options: {} }] }
    const malformed = { ...input, expectedRequest, operationId, response: { ...input.response, ...body } } as unknown as typeof input
    return [JSON.stringify([sid, input.expectedRun.runId, input.expectedRequest.id, operationId]),
      { phase: 'unknown', original: { input: malformed, runtimeId: 'original-runtime', hostId: 'host-original' } }]
  })
  await getDeviceWorkface().replaceBackup(backup)
  await view.render(surface(f, source))
  inspect.mockResolvedValue(null)
  const entries = view.element.querySelectorAll<HTMLElement>('[data-original-response]')
  expect(entries).toHaveLength(3)
  for (const entry of entries) await click(button(entry, '查询答复结果'))
  expect(inspect.mock.calls.map(([key]) => key.operationId)).toEqual(['old-answer-0', 'old-answer-1', 'old-answer-2'])
  expect(view.element.textContent).not.toContain('继续发送原答复')
  expect(f.respond).toHaveBeenCalledOnce()
})

it('joins only the frozen synchronous answer and keeps an earlier inspection confirmation over a late dispatch error', async () => {
  const { f, view, input, receipt, inspect } = await savedSyncQuestion()
  await view.render(surface(f, otherSource))
  const held = deferred<AgentMuxInteractionOperationReceipt>()
  inspect.mockResolvedValueOnce(receipt).mockResolvedValueOnce({ ...receipt, delivery: 'acp-acknowledged' })
  f.respond.mockReturnValueOnce(held.promise)
  const resume = button(view.element, '继续发送原答复')
  await act(async () => { resume.click(); resume.click() })
  expect(f.respond.mock.calls).toEqual([[input], [input]])
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ agentSessionId: sid, operationId: input.operationId })
  await click(button(view.element, '查询答复结果'))
  await act(async () => held.reject(Object.assign(new Error('Late refusal'), { code: 'CONTROL_FORBIDDEN' })))
  expect(record().responses).toHaveLength(1)
  expect(record().responses[0]?.[1]).toMatchObject({ phase: 'confirmed', original: { input } })
  expect(view.element.textContent).toContain('答复已送达')
  expect(view.element.textContent).not.toContain('继续发送原答复')
  expect(view.element.textContent).not.toContain('Late refusal')
})

it('requires a live matching saved question receipt on every explicit continuation', async () => {
  const { f, view, input, receipt, inspect } = await savedSyncQuestion()
  for (const changed of [null, { ...receipt, operationId: 'foreign-operation' },
    { ...receipt, response: { kind: 'question' as const, requestId: receipt.expectedRequest.id, outcome: 'answered' as const,
      answers: [{ questionId: 'topic', optionId: 'second' }] } }]) {
    inspect.mockResolvedValueOnce(changed).mockResolvedValueOnce(receipt)
    await click(button(view.element, '继续发送原答复'))
    expect(view.element.textContent).not.toContain('继续发送原答复')
    expect(f.respond).toHaveBeenCalledOnce()
    expect(record().responses[0]?.[1]).toMatchObject({ phase: 'unknown', original: { input } })
    await click(button(view.element, '查询答复结果'))
  }
})

it.each(['unknown', 'completed'] as const)('stays read-only after a saved question reports %s even if an older saved observation follows', async state => {
  const { f, view, receipt, inspect } = await savedSyncQuestion()
  inspect.mockResolvedValueOnce(state === 'unknown' ? { ...receipt, delivery: 'unknown' } : { ...receipt, nativeCompleted: evidence })
    .mockResolvedValueOnce(receipt)
  await click(button(view.element, '继续发送原答复'))
  await click(button(view.element, '查询答复结果'))
  expect(view.element.textContent).not.toContain('继续发送原答复')
  expect(button(view.element, 'Second topic').disabled).toBe(true)
  expect(f.respond).toHaveBeenCalledOnce()
})

it('keeps an interrupted synchronous answer inspectable after a continuation is refused', async () => {
  const { f, view, receipt, inspect } = await savedSyncQuestion()
  inspect.mockResolvedValueOnce(receipt)
  f.respond.mockRejectedValueOnce(Object.assign(new Error('Current authority lost'), { code: 'CONTROL_FORBIDDEN' }))
  await click(button(view.element, '继续发送原答复'))
  expect(record().responses[0]?.[1].phase).toBe('unknown')
  expect(button(view.element, 'Second topic').disabled).toBe(true)
  expect(view.element.textContent).not.toContain('继续发送原答复')
  inspect.mockResolvedValueOnce({ ...receipt, delivery: 'acp-acknowledged' })
  await click(button(view.element, '查询答复结果'))
  expect(record().responses[0]?.[1].phase).toBe('confirmed')
  expect(f.respond).toHaveBeenCalledTimes(2)
})

it.each(['inspect', 'continue'] as const)('ignores a late %s read after reconnecting the same client to the same Runtime', async action => {
  const { f, view, input, receipt, inspect } = await savedSyncQuestion()
  let epoch = 1
  f.client.captureControlConnection = () => {
    const captured = epoch
    return () => epoch === captured
  }
  const held = deferred<AgentMuxInteractionOperationReceipt>()
  inspect.mockReturnValueOnce(held.promise).mockResolvedValueOnce(receipt)
  await click(button(view.element, action === 'inspect' ? '查询答复结果' : '继续发送原答复'))
  expect(inspect).toHaveBeenCalledOnce()
  epoch++
  if (action === 'inspect') {
    await click(button(view.element, '查询答复结果'))
    expect(inspect).toHaveBeenCalledTimes(2)
  }
  await act(async () => held.resolve(action === 'inspect' ? { ...receipt, delivery: 'unknown' } : receipt))
  expect(f.respond).toHaveBeenCalledOnce()
  expect(record().responses[0]?.[1]).toMatchObject({ phase: 'unknown', original: { input } })
  f.respond.mockResolvedValueOnce({ ...receipt, delivery: 'acp-acknowledged' })
  inspect.mockResolvedValueOnce(receipt)
  await click(button(view.element, '继续发送原答复'))
  expect(f.respond.mock.calls).toEqual([[input], [input]])
  expect(record().responses[0]?.[1].phase).toBe('confirmed')
})

it('stops the saved answer before dispatch on a changed Run or a connection replaced during the receipt check', async () => {
  const { f, original, view, input, receipt, inspect } = await savedSyncQuestion()
  vi.mocked(f.client.readAgentSession).mockResolvedValueOnce({ ...original, run: { runId: 'replacement-run' } })
  await click(button(view.element, '继续发送原答复'))
  expect(f.respond).toHaveBeenCalledOnce()
  expect(inspect).not.toHaveBeenCalled()
  const held = deferred<AgentMuxInteractionOperationReceipt>()
  inspect.mockReturnValueOnce(held.promise)
  await click(button(view.element, '继续发送原答复'))
  expect(inspect).toHaveBeenCalledOnce()
  await view.render(<MobileConversationSurface client={null} agentSessionId={sid} platform={platform}
    connection={{ state: 'unavailable', message: 'Disconnected' }} />)
  await act(async () => held.resolve(receipt))
  await view.render(surface(f, source))
  expect(f.respond).toHaveBeenCalledOnce()
  expect(record().responses[0]?.[1]).toMatchObject({ phase: 'unknown', original: { input } })
  expect(button(view.element, '查询答复结果')).toBeDefined()
})

async function openPermission(delivery: 'saved' | 'unknown') {
  const f = fixture(), original = session()
  original.pendingInteraction = { request: { kind: 'permission', agentSessionId: sid, id: 'original-permission',
    title: 'Original permission', evidence, permissionHook: { receiptId: 'original-hook' },
    options: [{ id: 'exact-allow', label: 'Original option', kind: 'allow-once' }] } }
  f.sessions.set(sid, original)
  await getDeviceWorkface().updatePresentation({ selectedSessionId: sid, hostUrl: '', panel: 'conversation' },
    { primary: 'mote', showSession: true, showGoalWork: false, identity, profile: null })
  f.client.forwardRpc = vi.fn().mockImplementation(async (method: string) => method === 'space.ls' || method === 'space.inspect'
    ? { catalog: { spaces: [], zones: [], tabs: [], regions: [], bindings: [], locations: [], agentPresentation: [] } }
    : { agents: [], workspaces: [], projects: [], executors: [], unavailable: [], goals: [], topics: [], categories: [] })
  f.respond.mockImplementationOnce(async input => {
    expect(record().responses[0]?.[1]).toMatchObject({ phase: 'sending', original: { input: { operationId: input.operationId, moteSource: source } } })
    return { agentSessionId: input.agentSessionId, operationId: input.operationId, run: input.expectedRun,
      expectedRequest: input.expectedRequest, response: input.response, delivery, nativeAdoption: 'unknown', nativeCompleted: evidence }
  })
  const inspect = vi.fn<AgentMuxHostedClient['inspectAgentInteractionOperation']>()
  f.client.inspectAgentInteractionOperation = inspect
  const app = <MobileApp client={f.client} connection={connected} platform={platform} />
  const view = await mount(app)
  await click(button(view.element, 'Original option'))
  const input = f.respond.mock.calls[0]![0]
  const exact = { agentSessionId: sid, operationId: input.operationId, run: input.expectedRun,
    expectedRequest: input.expectedRequest, response: input.response, delivery: 'hook-written' as const,
    nativeAdoption: 'unknown' as const, nativeCompleted: evidence }
  expect(input.moteSource).toEqual(source)
  expect(view.element.textContent).toContain(delivery === 'saved' ? '答复已保存' : '还没确认答复是否送达')
  expect(view.element.textContent).not.toContain('继续发送原答复')
  expect(view.element.textContent).not.toContain('这个请求已完成')
  expect(view.element.querySelector('[data-request-id="original-permission"]')?.getAttribute('data-completed')).toBe('false')
  return { f, inspect, original, app, view, input, exact }
}

it('shares overlapping inspections and keeps delivery confirmed across stale reads, offline and reopening', async () => {
  const { f, inspect, app, view, exact } = await openPermission('unknown')
  const { nativeCompleted, ...written } = exact
  const held = deferred<typeof written>()
  inspect.mockReturnValueOnce(held.promise)
  const check = () => click(button(view.element, '查询答复结果'))
  await check()
  await check()
  expect(inspect).toHaveBeenCalledOnce()
  await act(async () => held.resolve(written))
  const delivered = () => {
    expect(view.element.textContent).toContain('答复已送达')
    expect(view.element.textContent).not.toContain('这个请求已完成')
    expect(record().responses[0]?.[1].phase).toBe('confirmed')
  }
  delivered()
  inspect.mockResolvedValueOnce({ ...written, delivery: 'saved' }).mockRejectedValueOnce(new Error('offline'))
  await check()
  delivered()
  await check()
  delivered()
  await view.render(<div />)
  await view.render(app)
  inspect.mockResolvedValueOnce({ ...written, delivery: 'unknown' }).mockResolvedValueOnce({ ...written, nativeCompleted })
  await check()
  expect(record().responses[0]?.[1].phase).toBe('confirmed')
  await check()
  expect(view.element.textContent).toContain('这个请求已完成')
  expect(f.respond).toHaveBeenCalledOnce()
})

it.each(['saved', 'unknown'] as const)('the original Mote permission distinguishes %s from native completion through read-only inspection', async delivery => {
  const { f, inspect, original, app, view, input, exact } = await openPermission(delivery)
  inspect.mockResolvedValueOnce({ ...exact, operationId: 'other-operation' }).mockResolvedValueOnce(exact)
  await click(button(view.element, '查询答复结果'))
  expect(view.element.textContent).toContain('没有查到答复结果')
  expect(view.element.querySelector('[data-request-id="original-permission"]')?.getAttribute('data-completed')).toBe('false')
  await click(button(view.element, '查询答复结果'))
  expect(inspect.mock.calls).toEqual([[{ agentSessionId: sid, operationId: input.operationId }], [{ agentSessionId: sid, operationId: input.operationId }]])
  expect(view.element.querySelector('[data-request-id="original-permission"]')?.getAttribute('data-completed')).toBe('true')
  expect(view.element.textContent).toContain('这个请求已完成')
  expect(f.respond).toHaveBeenCalledOnce()
  expect(record().responses[0]?.[1]).not.toHaveProperty('receipt')
  expect(createLocalDrafts().responses.values().next().value).not.toHaveProperty('receipt')
  await view.render(<div />)
  await view.render(app)
  expect(view.element.textContent).not.toContain('这个请求已完成')
  expect(view.element.querySelector('[data-request-id="original-permission"]')?.getAttribute('data-completed')).toBe('false')
  inspect.mockResolvedValueOnce(exact)
  await click(button(view.element, '查询答复结果'))
  expect(inspect).toHaveBeenLastCalledWith({ agentSessionId: sid, operationId: input.operationId })
  expect(view.element.textContent).toContain('这个请求已完成')
  expect(f.respond).toHaveBeenCalledOnce()
  const settled = { ...original }; delete settled.pendingInteraction
  await act(async () => f.emit({ type: 'agent-session', session: settled }))
  const retained = view.element.querySelector<HTMLElement>(`[data-original-response="${input.operationId}"][data-original-request="original-permission"]`)!
  expect(retained.querySelector('.mobile-send-status__subject > strong')?.textContent).toBe('此前的请求 · Original permission')
  expect(button(retained, '查询答复结果')).not.toBeNull()
})
