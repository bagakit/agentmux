// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { AttentionRequestPanel } from '../src/renderer/src/components/AttentionRequestPanel.js'
import { RuntimeController } from '../src/main/runtime-controller.js'
import { useAppStore } from '../src/renderer/src/store.js'
import { api } from '../src/renderer/src/lib/api.js'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture.js'
import { interactionOperationHook, OPERATION_SESSION_ID as AGENT_SESSION_ID, OPERATION_RUN_ID as RUN_ID } from '../../../packages/core/test/fixtures/interaction-operation-hook.js'
import type { AgentMuxInteractionOperationIntent, AgentMuxQuestionRequest } from '@agentmux/core'

vi.mock('electron', () => ({ app: {}, nativeImage: {} }))

const dom = composerDOM()
const resources: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of resources.splice(0).reverse()) await close() })
async function fixture() {
  const h = await interactionOperationHook('desktop-original'); resources.push(h.close)
  const request = h.request
  const session = { ...composerSession(AGENT_SESSION_ID), pendingInteraction: request,
    control: { kind: 'agent' as const, hostId: 'local', agentSessionId: AGENT_SESSION_ID, run: { runId: RUN_ID } } }
  useAppStore.setState({ sessions: [session], agentSteerQueues: {}, agentComposerDrafts: { [AGENT_SESSION_ID]: 'Retain this draft' } })
  // The configured host is the test seam; actual lifecycle tracking and response forwarding stay real.
  const runtime = Object.create(RuntimeController.prototype) as RuntimeController
  const reservations = new Set<string>()
  Object.assign(runtime, { hostReconfigurationReservations: reservations,
    hosts: new Map([[session.control.hostId, { client: h.client, activeOperations: 0, operationRevision: 0 }]]) })
  const inspect = vi.spyOn(api.sessions, 'inspectInteraction').mockImplementation((control, operationId) => runtime.inspectInteraction(control, operationId))
  const respond = vi.spyOn(api.sessions, 'respondInteraction').mockImplementation((control, response, intent) => runtime.respondInteraction(control, response, intent))
  const submit = vi.spyOn(useAppStore.getState(), 'respondInteraction')
  await dom.render(createElement(AttentionRequestPanel, { sessionId: AGENT_SESSION_ID, onClose: () => {} }))
  const rejectLabel = request.options.find(option => option.id === 'reject-once')!.label
  const button = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(value => value.querySelector('.agent-interaction__label')?.textContent === rejectLabel)!
  expect(button).toBeTruthy()
  return { ...h, request, runtime, reservations, respond, inspect, submit, button }
}

it('the original Desktop request card reaches the same Core operation owner with its displayed request', async () => {
  const h = await fixture()
  await act(async () => { h.button.click(); await h.submit.mock.results[0]!.value })
  expect(h.respond).toHaveBeenCalledOnce()
  const intent = h.respond.mock.calls[0]![2]
  expect(intent).toEqual({ operationId: expect.any(String), expectedRequest: h.request })
  expect(await h.client.inspectAgentInteractionOperation({ agentSessionId: AGENT_SESSION_ID, operationId: intent.operationId }))
    .toMatchObject({ delivery: 'hook-written', nativeAdoption: 'unknown' })
  expect(await h.callback).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } })
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
  expect(dom.container.textContent).toContain('Waiting for confirmation')
  expect(useAppStore.getState().agentComposerDrafts[AGENT_SESSION_ID]).toBe('Retain this draft')
})

it('a refusal before dispatch stays on the original card and retries only on request', async () => {
  const h = await fixture()
  const dispatch = vi.spyOn(h.client, 'respondAgentInteraction')
  h.reservations.add('local')
  await act(async () => {
    h.button.click()
    await expect(h.submit.mock.results[0]!.value).rejects.toThrow('Runtime host is being reconfigured')
  })
  expect(dispatch).not.toHaveBeenCalled()
  const [control, response, intent] = h.respond.mock.calls[0]!
  expect(h.inspect).not.toHaveBeenCalled()
  const reason = 'Runtime host is being reconfigured: local'
  expect(dom.container.textContent?.split(reason)).toHaveLength(2)
  expect(dom.container.querySelector('.agent-interaction__error')?.textContent).toContain(reason)
  expect(h.button.disabled).toBe(false)
  h.reservations.delete('local')
  await act(async () => { h.button.click(); await h.submit.mock.results[1]!.value })
  expect(h.respond).toHaveBeenLastCalledWith(control, response, intent)
  expect(dispatch).toHaveBeenCalledOnce()
  expect(await h.callback).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } })
})

it('keeps the original answer locked while its reply and receipt lookup are unavailable', async () => {
  const h = await fixture()
  h.respond.mockImplementationOnce(async (...args) => {
    await h.runtime.respondInteraction(...args)
    throw new Error('IPC reply lost')
  })
  h.inspect.mockRejectedValueOnce(new Error('Original host temporarily unreachable'))
  await act(async () => { h.button.click(); await Promise.allSettled([h.submit.mock.results[0]!.value]) })
  expect(h.button.disabled).toBe(true)
  const check = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Check original response')!
  expect(check).toBeDefined()
  await act(async () => { check.click(); await h.inspect.mock.results.at(-1)!.value })
  expect(h.inspect).toHaveBeenLastCalledWith(h.respond.mock.calls[0]![0], h.respond.mock.calls[0]![2].operationId)
  expect(dom.container.textContent).toContain('Waiting for confirmation')
  await act(async () => h.button.click())
  expect(h.respond).toHaveBeenCalledOnce()
})

it('a lost IPC response queries the same operation instead of submitting another answer', async () => {
  const h = await fixture()
  let submitted: AgentMuxInteractionOperationIntent | undefined
  h.respond.mockImplementation(async (control, response, intent) => {
    submitted = intent
    await h.runtime.respondInteraction(control, response, intent)
    throw new Error('IPC receipt lost')
  })
  await act(async () => { h.button.click(); await h.submit.mock.results[0]!.value })
  expect(h.inspect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentSessionId: AGENT_SESSION_ID }), submitted!.operationId)
  expect(await h.callback).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } })
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
  expect(dom.container.textContent).not.toContain('IPC receipt lost')
  await act(async () => h.button.click())
  expect(h.respond).toHaveBeenCalledOnce()
})

it('an unknown callback keeps the original question and reports its receipt without replay', async () => {
  const h = await fixture()
  const original = h.server.respondPermission.bind(h.server)
  const dispatch = vi.spyOn(h.server, 'respondPermission').mockImplementation(async (...args) => { await original(...args); throw new Error('Hook receipt lost') })
  await act(async () => { h.button.click(); await h.submit.mock.results[0]!.value })
  expect(dispatch).toHaveBeenCalledOnce()
  expect(await h.callback).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } })
  expect(h.inspect).toHaveBeenCalledOnce()
  expect(dom.container.textContent).toContain('Delivery unknown')
  const check = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Check original response')!
  expect(check).toBeTruthy()
  await act(async () => { check.click(); await h.inspect.mock.results.at(-1)!.value })
  expect(h.inspect).toHaveBeenCalledTimes(2)
  const pending = h.client.agentSession(AGENT_SESSION_ID).pendingInteraction?.request
  expect(pending?.id).toBe(h.request.id)
  // Reproject the actual stored callback. Its operation must survive folding, without a second lookup.
  const session = useAppStore.getState().sessions[0]!
  if (session.kind !== 'agent' || pending?.kind !== 'permission') throw new Error('Original permission missing')
  await act(async () => useAppStore.setState({ sessions: [{ ...session, pendingInteraction: pending }] }))
  const summary = dom.container.querySelector('.attention-request-panel__context')
  expect(summary?.textContent).toContain(h.respond.mock.calls[0]![2].operationId)
  expect(summary?.querySelector('summary')?.textContent).toContain('Delivery unknown')
  const toggle = dom.container.querySelector<HTMLButtonElement>('.attention-request-panel__actions button[aria-expanded]')!
  await act(async () => toggle.click())
  expect(dom.container.querySelector('.attention-request-panel__later')?.textContent).toBe(h.request.title)
  await act(async () => toggle.click())
  expect(h.inspect).toHaveBeenCalledTimes(2)
  expect(h.button.isConnected).toBe(true)
  await act(async () => h.button.click())
  expect(dispatch).toHaveBeenCalledOnce()
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
})

it('keeps native question edits with their request when a replacement reuses its IDs', async () => {
  const session = composerSession(AGENT_SESSION_ID)
  const original: AgentMuxQuestionRequest = {
    kind: 'question', id: 'native-request', agentSessionId: session.id,
    evidence: { source: 'native-rpc', observedAt: session.updatedAt, run: session.control.run },
    questions: [
      { id: 'description', prompt: 'Describe the original task', options: [], acceptsText: true },
      { id: 'choice', prompt: 'Choose the original destination', options: [{ id: 'primary', label: 'Primary' }] }
    ]
  }
  const observe = async (request: typeof original, unavailable?: string) => {
    await act(async () => useAppStore.setState({ sessions: [{ ...session, pendingInteraction: request,
      ...(unavailable ? { interactionResponseUnavailableReason: unavailable } : {}) }] }))
  }
  await observe(original)
  let finishResponse!: () => void
  const respond = vi.spyOn(api.sessions, 'respondInteraction').mockImplementation((control, response, intent) =>
    new Promise(resolve => { finishResponse = () => resolve({ ...intent, response, agentSessionId: control.agentSessionId,
      run: control.run, delivery: 'bytes-accepted', nativeAdoption: 'unknown' }) }))
  await dom.render(<AttentionRequestPanel sessionId={session.id} onClose={() => {}} />)
  const field = () => dom.container.querySelector<HTMLTextAreaElement>('.agent-interaction textarea')!
  const choice = () => dom.container.querySelector<HTMLButtonElement>('.agent-question__field button')!
  const submit = () => dom.container.querySelector<HTMLButtonElement>('.agent-interaction button[type="submit"]')!
  const input = field()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Original private draft')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => choice().click())
  await observe(structuredClone(original))
  expect(field()).toBe(input)
  expect(field().value).toBe('Original private draft')
  expect(choice().getAttribute('aria-pressed')).toBe('true')
  await observe(original, 'Original response channel under inspection')
  expect(field()).toBeNull()
  await observe(original)
  expect(field().value).toBe('Original private draft')
  expect(choice().getAttribute('aria-pressed')).toBe('true')

  const previousField = field()
  const replacement: typeof original = { ...original, questions: [
    { ...original.questions[0]!, prompt: 'Describe the replacement task', textInitialValue: 'Replacement default' },
    { ...original.questions[1]!, prompt: 'Choose the replacement destination' }
  ] }
  await observe(replacement)
  expect(field().value).toBe('Replacement default')
  expect(field()).not.toBe(previousField)
  expect(choice().getAttribute('aria-pressed')).toBe('false')
  expect(submit().disabled).toBe(true)
  expect(respond).not.toHaveBeenCalled()
  await act(async () => choice().click())
  await act(async () => submit().click())
  expect(respond).toHaveBeenCalledExactlyOnceWith(session.control, { kind: 'question', requestId: replacement.id,
    outcome: 'answered', answers: [{ questionId: 'description', text: 'Replacement default' }, { questionId: 'choice', optionId: 'primary' }] },
    { operationId: expect.any(String), expectedRequest: replacement })
  await observe(structuredClone(replacement))
  expect(choice().disabled).toBe(true)
  await observe(original)
  expect(choice().disabled).toBe(false)
  expect(field().value).toBe('Original private draft')
  await act(async () => finishResponse())
  expect(choice().disabled).toBe(false)
  expect(respond).toHaveBeenCalledTimes(1)
})
