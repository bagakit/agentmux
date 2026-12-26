// @vitest-environment happy-dom
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore } from '../../core/dist/index.js'
import type { AgentProviderPreparedNativeInput } from '../../core/src/agent-provider.js'
import { codexQuestionAnswers } from '../../core/src/providers/app-server.js'
import { savedQuestionEvent, savedQuestionJsonl, savedQuestionId } from '../../core/test/helpers/codex-saved-question.js'
import { imagePng } from '../../../apps/desktop/test/fixtures/mote-identity-image.js'
import { feishuCardElements } from './fixtures/feishu-publication.js'
import { permissionActionsFixture } from './fixtures/permission-actions.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
async function fixture(outcome: 'admitted' | 'unknown' = 'admitted') {
  const mutant = process.env.AGENTMUX_TEST_QUESTION_ACTION_MUTANT
  const portrait = imagePng()
  const speaker = vi.fn(async (reference: { agentSessionId: string }) => ({ name: 'Original Question author', avatar: { observation: 'available' as const, image: {
    dataBase64: portrait.toString('base64'), byteLength: portrait.length, mimeType: 'image/png' as const, width: 2, height: 2,
    sha256: createHash('sha256').update(portrait).digest('hex') } } }))
  const f = await permissionActionsFixture(true, speaker); cleanup.push(f.close)
  if (mutant) {
    const actions = f.services.ingress!.permissions
    expect(actions.constructor.name).toBe('ConversationActions')
    if (mutant === 'permission-grant-answers') {
      const grants = Reflect.get(actions, 'grants').bind(actions)
      vi.spyOn(actions as any, 'grants').mockImplementation((binding, capability) => grants(binding, capability === 'answer' ? 'permission' : capability))
    } else if (mutant === 'changed-original-option') {
      const answers = Reflect.get(actions, 'questionAnswers').bind(actions)
      vi.spyOn(actions as any, 'questionAnswers').mockImplementation((ref, record) => answers(ref, record).map((answer: { questionId: string; answer: string }, index: number) => index ? answer : { ...answer, answer: 'Changed selected option' }))
    } else throw Error('Unknown question action mutant')
    process.stderr.write(`[loaded-question-mutant:${mutant}:ConversationActions]\n`)
  }
  f.services.publication!.refresh()
  await vi.waitFor(() => expect(f.services.publication!.store.list(f.binding).some(value => value.payload.kind === 'binding-lifecycle' && value.state === 'confirmed')).toBe(true))
  f.effects.splice(0)
  const original = (await f.original.store.readMetadata('original-agent'))!
  const actor = { protocolId: 'codex-app-server-v2-0.163', actorId: 'original-question-actor', lifecycleOperationId: 'original-question-lifecycle', token: 'a'.repeat(64), launch: { command: 'codex', args: [] } }
  await f.original.store.compareAndSwap(original, { ...original, nativeActor: actor }); await f.original.inner.registry.load('local')
  const send = vi.fn<AgentProviderPreparedNativeInput['send']>(async (_text, plan) => {
    const admission = await new AgentMuxFileAgentSessionStore(f.original.store.path).readPromptAdmission('original-agent', original.run, plan.clientCorrelation ? JSON.parse(Buffer.from(plan.clientCorrelation.split('.')[1]!, 'base64url').toString()).key.submissionId : '')
    expect(admission, 'The original answer is durable before native dispatch').toBeDefined()
    if (outcome === 'unknown') throw Error('Controlled native reply loss')
    return plan.operation === 'queue-idle'
      ? { outcome: 'admitted', queuedSubmissionId: 'answer-native-queue-item' }
      : { outcome: 'admitted', turnId: 'answer-native-turn' }
  })
  f.original.client.providers.get('codex').prepareNativeInput = async (_context, source) => ({
    plan: { kind: 'native-rpc', protocolId: actor.protocolId, sourceId: JSON.stringify([source.providerId, source.nativeSessionId]), actorId: actor.actorId, threadId: source.nativeSessionId, operation: source.idleOnly ? 'queue-idle' : 'start-or-steer' },
    assertCurrent: async () => {}, send, dispose() {}
  })
  // A genuine preceding message lets the existing nonblocking avatar upload settle.
  // The Question must reuse that original receipt, not upload or invent its own identity.
  await appendFile(join(f.original.root, 'native.jsonl'), JSON.stringify({ type: 'response_item', payload: { type: 'message', id: 'before-original-question',
    role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'Preparing the original question.' }] } }) + '\n')
  f.services.publication!.refresh()
  await vi.waitFor(() => expect(f.services.publication!.store.list(f.binding).some(value => value.payload.kind === 'speech' && value.state === 'confirmed' && value.avatarUploads?.at(-1)?.state === 'confirmed')).toBe(true), { timeout: 8_000 })
  f.effects.splice(0)
  const event = savedQuestionEvent(); event.payload.thread_id = 'original-native'
  event.payload.item.questions.push({ title: 'What should happen after the original work?', options: ['Proceed', 'Wait'] })
  const questionId2 = JSON.stringify(['request_user_input_async', event.payload.item.id, 1])
  const publish = async () => {
    await appendFile(join(f.original.root, 'native.jsonl'), savedQuestionJsonl([event])); f.services.publication!.refresh()
    await vi.waitFor(() => { expect(f.card()?.schema).toBe('2.0'); expect(f.services.publication!.store.list(f.binding).some(value => value.payload.kind === 'question' && value.state === 'confirmed')).toBe(true) }, { timeout: 8_000 })
  }
  const card = () => {
    const question = f.services.publication!.store.list(f.binding).filter(value => value.payload.kind === 'question' && value.state === 'confirmed').at(-1)
    return question?.mapping ? f.card(question.mapping.messageId) : undefined
  }
  const submit = () => feishuCardElements(card()!).find(value => value.name === 'submit_original_answer') as { name: string; behaviors: Array<{ type: string; value: Record<string, unknown> }> }
  const callback = () => submit().behaviors.find(behavior => behavior.type === 'callback')!.value
  const answer = (eventId = 'original-answer-action', fields: Record<string, unknown> = { question_0_option: '0', question_1_text: 'Continue with the original plan' }) => {
    const value = structuredClone(callback())
    const mapping = f.services.publication!.store.list(f.binding).filter(value => value.payload.kind === 'question' && value.state === 'confirmed').at(-1)!.mapping!
    return f.action(String(value.actionRef), eventId, { context: { open_chat_id: 'original-room', open_message_id: mapping.messageId }, action: { tag: 'button', name: submit().name, value, form_value: fields } })
  }
  return { ...f, card, send, publish, submit, callback, answer, questionId2, speaker }
}

it('default Desktop and authenticated Feishu form answer exact original questions through Hosted Core once', async () => {
  const f = await fixture(); await f.grant(['answer']); await f.publish()
  expect(f.effects.filter(value => value.method === 'POST')).toHaveLength(1)
  expect(f.speaker).toHaveBeenCalled()
  expect(f.speaker.mock.calls.every(([reference]) => reference.agentSessionId === 'original-agent')).toBe(true)
  expect(f.imageUploads).toHaveLength(1)
  const card = f.card()!, elements = feishuCardElements(card)
  expect(card.header).toBeUndefined()
  expect(elements.find(value => value.text?.content?.startsWith('Choose one option'))).toMatchObject({ text_size: 'notation', text: { text_size: 'notation', text_color: 'grey' } })
  expect(elements.filter(value => value.tag === 'form')).toHaveLength(1)
  const formElements = feishuCardElements(elements.find(value => value.tag === 'form')!)
  expect(formElements.filter(value => value.tag === 'button').map(value => value.name)).toEqual(['submit_original_answer'])
  expect(formElements.filter(value => ['button', 'input', 'select_static'].includes(value.tag)).every(value => typeof value.name === 'string' && value.name.length > 0)).toBe(true)
  expect(f.submit()).toMatchObject({ form_action_type: 'submit', behaviors: [{ type: 'callback' }] })
  expect(f.submit()).not.toHaveProperty('value')
  expect(elements.find(value => value.tag === 'div')).toMatchObject({ text_size: 'notation', text: { content: 'Original Question author · Agent · Question', text_color: 'grey' },
    icon: { tag: 'custom_icon', img_key: 'original-question-portrait', size: '16px 16px' } })
  expect(elements.filter(value => value.tag === 'input')).toMatchObject([{ input_type: 'multiline_text', show_icon: false }, { input_type: 'multiline_text', show_icon: false }])
  expect(card.config).toMatchObject({ style: { color: { 'question-surface': { light_mode: 'rgba(30,130,130,0.06)', dark_mode: 'rgba(85,185,180,0.12)' } } } })
  const question = f.services.publication!.store.list(f.binding).find(value => value.payload.kind === 'question' && value.state === 'confirmed')!
  expect(question.speaker).toMatchObject({ kind: 'agent', reference: { agentSessionId: 'original-agent' }, name: 'Original Question author' })
  expect(question.avatarSource).toMatchObject({ imageKey: 'original-question-portrait' })
  const delivery = await f.cli(['connection', 'delivery', 'inspect', '--operation-id', question.operationId])
  expect(JSON.stringify(delivery)).toContain(question.mapping!.messageId)
  if (process.env.QUESTION_CARD_PROOF) {
    await mkdir(process.env.QUESTION_CARD_PROOF, { recursive: true })
    await writeFile(join(process.env.QUESTION_CARD_PROOF, 'pending-card.json'), JSON.stringify(card, null, 2) + '\n')
    await writeFile(join(process.env.QUESTION_CARD_PROOF, 'pending-operation.json'), JSON.stringify({ question, delivery }, null, 2) + '\n')
  }

  const wire = f.answer(), actionRef = f.callback().actionRef
  const formRead = { connectionId: 'feishu-connection', application: f.actor.application, actor: f.actor,
    externalConversationId: wire.event.context.open_chat_id, sourceMessageId: wire.event.context.open_message_id, actionRef: String(actionRef) }
  expect(f.services.ingress!.questionForm(formRead)).toMatchObject({ status: 'pending', questions: [{ id: savedQuestionId }, { id: f.questionId2 }] })
  expect(f.services.ingress!.questionForm({ ...formRead, actor: { ...f.actor, userId: 'foreign-person' } })).toBeNull()
  await f.sdk.receive(wire)
  expect(nativeActionResponse(f)).toEqual({})
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce(), { timeout: 8_000 })
  expect(codexQuestionAnswers([{ type: 'text', text: f.send.mock.calls[0]![0] }])).toEqual([
    { questionId: savedQuestionId, prompt: 'Choose how to continue the original work.', answer: 'Keep the original work' },
    { questionId: f.questionId2, prompt: 'What should happen after the original work?', answer: 'Continue with the original plan' }
  ])
  const list = await f.cli(['connection', 'ingress', 'ls', '--connection', 'feishu-connection']), record = list.ingresses[0]
  expect(record).toMatchObject({ kind: 'action', state: 'claimed', input: { responseKind: 'question', author: { actionRef, actor: f.actor, grantRevision: 1 } } })
  const receipt = await f.cli(['connection', 'ingress', 'inspect', '--ingress', record.ingressId])
  expect(receipt.inputReceipt).toBeNull()
  expect(receipt.questionReceipt).toMatchObject({ operationId: record.input.operationId, outcome: 'submitted', questionIds: [savedQuestionId, f.questionId2] })
  const original = await f.original.client.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: 'original-agent', expectedRun: record.input.expectedRun, submissionId: record.input.operationId })
  expect(original?.admission?.intent?.message?.questionReply?.externalAction).toEqual(record.input.author)
  expect(original?.admission?.intent?.message?.authorHuman).toBeUndefined()
  expect(f.services.ingress!.questionForm(formRead)).toBeNull()
  await f.sdk.receive(wire); await f.sdk.receive({ ...wire, header: { ...wire.header, event_id: 'duplicate-answer-event' } })
  await vi.waitFor(async () => expect((await f.services.ingress!.list({ connectionId: 'feishu-connection' })).ingresses).toHaveLength(2))
  expect(f.send).toHaveBeenCalledOnce(); expect(f.original.inner.kernel.input).not.toHaveBeenCalled()
  expect(f.original.rawInput).not.toHaveBeenCalled()
  f.services.publication!.refresh()
  await vi.waitFor(() => expect(JSON.stringify(f.card())).toContain('Answer submitted to the original Agent'), { timeout: 8_000 })
  expect(JSON.stringify(f.card())).toContain('Answer 1: Keep the original work')
  expect(JSON.stringify(f.card())).toContain('Answer 2: Continue with the original plan')
  expect(JSON.stringify(f.card())).not.toContain('submit_original_answer')
  expect(JSON.stringify(f.card())).toContain('original-question-portrait')
  expect(f.imageUploads).toHaveLength(1)
  if (process.env.QUESTION_CARD_PROOF) await writeFile(join(process.env.QUESTION_CARD_PROOF, 'response-sent-card.json'), JSON.stringify(f.card(), null, 2) + '\n')
  expect(f.original.client.agentSession('original-agent').run).toEqual({ runId: 'run-original-agent' })
}, 45_000)

it('permission grants do not authorize answers, and revocation refuses the exact callback while local input stays available', async () => {
  const f = await fixture(); await f.grant(['permission']); await f.publish()
  expect(JSON.stringify(f.card())).toContain('Open the original conversation to continue')
  expect(JSON.stringify(f.card())).not.toContain('submit_original_answer')
  await f.grant(['answer'], 1)
  // A new exact observation of the same source creates the explicitly authorized answer form.
  f.services.publication!.refresh()
  await appendFile(join(f.original.root, 'native.jsonl'), savedQuestionJsonl([{ ...savedQuestionEvent(), payload: { ...savedQuestionEvent().payload, thread_id: 'original-native', turn_id: 'next-question-turn' } }]))
  f.services.publication!.refresh()
  await vi.waitFor(() => expect(JSON.stringify(f.card())).toContain('submit_original_answer'), { timeout: 8_000 })
  const wire = f.answer('revoked-answer', { question_0_text: 'A different response', question_1_text: 'Original second answer' })
  await f.grant([], 2); await f.sdk.receive(wire)
  await vi.waitFor(async () => expect((await f.services.ingress!.list({ connectionId: 'feishu-connection' })).ingresses[0]).toMatchObject({ state: 'refused', code: 'INGRESS_ACTOR_NOT_AUTHORIZED' }))
  expect(f.send).not.toHaveBeenCalled()
  await f.original.client.writeAgent({ agentSessionId: 'original-agent', expectedRun: { runId: 'run-original-agent' }, source: 'user', data: 'Local input remains usable' })
  expect(f.original.rawInput).toHaveBeenCalledExactlyOnceWith('run-original-agent', 'Local input remains usable')
}, 25_000)

it('backs off missing original question receipts and reconciles unknown native delivery without another answer', async () => {
  const f = await fixture('unknown'); await f.grant(['answer']); await f.publish()
  const ingress = f.services.ingress!, connectionId = 'feishu-connection'
  const dispatch = vi.spyOn(ingress, 'dispatch'), answer = vi.spyOn(f.hosted, 'replySessionQuestion')
  const lost = vi.spyOn(f.hosted, 'inspectAgentPromptSubmission').mockRejectedValue(Error('Original owner offline'))
  await f.sdk.receive(f.answer())
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce(), { timeout: 8_000 })
  const first = await dispatch.mock.results[0]!.value
  expect(first).toMatchObject({ observation: 'unavailable', ingress: { state: 'claimed' }, questionReceipt: null })
  const { ingressId, input } = first.ingress!
  const candidates = () => ingress.received(connectionId).ingressIds
  expect(candidates()).not.toContain(ingressId)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
  try { expect(candidates()).toContain(ingressId) } finally { clock.mockRestore() }
  await f.grant([], 1)
  const receipt = await f.original.client.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: input!.agentSessionId,
    expectedRun: input!.expectedRun, submissionId: input!.operationId })
  expect(receipt).toBeTruthy()
  lost.mockResolvedValue({ ...receipt!, run: { runId: 'another-run' } })
  expect(await ingress.dispatch(ingressId)).toMatchObject({ observation: 'unavailable', questionReceipt: null })
  lost.mockResolvedValue(null)
  expect(await ingress.dispatch(ingressId)).toMatchObject({ observation: 'observed', questionReceipt: null })
  expect(ingress.permissions.recoveryCandidates(connectionId, 0, 25)).toMatchObject([{ ingressId }])
  lost.mockRestore()
  expect(await ingress.dispatch(ingressId)).toMatchObject({ observation: 'observed', questionReceipt: {
    operationId: input!.operationId, outcome: 'unknown' } })
  expect(ingress.permissions.recoveryCandidates(connectionId, 0, 25)).toEqual([])
  expect(answer).toHaveBeenCalledOnce()
  expect(f.send).toHaveBeenCalledOnce()
}, 25_000)

it('unknown native answer delivery preserves the original action and refuses a changed repeat without replay', async () => {
  const f = await fixture('unknown'); await f.grant(['answer']); await f.publish()
  const wire = f.answer(); await f.sdk.receive(wire)
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce(), { timeout: 8_000 })
  const first = (await f.services.ingress!.list({ connectionId: 'feishu-connection' })).ingresses[0]!
  await f.sdk.receive({ ...wire, header: { ...wire.header, event_id: 'invalid-after-unknown' }, event: { ...wire.event, action: { ...wire.event.action, form_value: {} } } })
  expect(nativeActionResponse(f)).toMatchObject({ toast: { type: 'warning', content: expect.stringContaining('no longer accept') } })
  expect((await f.services.ingress!.list({ connectionId: 'feishu-connection' })).ingresses[1]).toMatchObject({ state: 'refused', code: 'INGRESS_AUTHORITY_REVISED' })
  expect((await f.services.ingress!.inspect({ ingressId: first.ingressId })).ingress!.input?.operationId).toBe(first.input!.operationId)
  const inspection = vi.spyOn(f.hosted, 'inspectAgentPromptSubmission').mockRejectedValue(Error('Original receipt observation unavailable'))
  expect(await f.cli(['connection', 'ingress', 'inspect', '--ingress', first.ingressId])).toMatchObject({ observation: 'unavailable', questionReceipt: null, inputReceipt: null })
  inspection.mockRestore()
  await f.sdk.receive({ ...wire, header: { ...wire.header, event_id: 'changed-repeat' }, event: { ...wire.event, action: { ...wire.event.action, form_value: { question_0_text: 'Changed answer', question_1_text: 'Changed next step' } } } })
  await vi.waitFor(async () => expect((await f.services.ingress!.list({ connectionId: 'feishu-connection' })).ingresses.find(r => r.eventId === 'changed-repeat')).toMatchObject({ state: 'refused', code: 'INGRESS_AUTHORITY_REVISED' }))
  await f.services.ingress!.dispatch(first.ingressId)
  await expect(f.services.ingress!.rejoin({ ingressId: first.ingressId, operationId: 'reject-question-rejoin',
    source: { kind: 'received', preparationRevision: 1 } }, { actor: { kind: 'user', id: 'fixture-user' } }))
    .rejects.toMatchObject({ code: 'INGRESS_REJOIN_SOURCE_UNAVAILABLE' })
  expect(f.send).toHaveBeenCalledOnce(); expect(f.original.inner.kernel.input).not.toHaveBeenCalled()
  f.services.publication!.refresh()
  await vi.waitFor(() => expect(JSON.stringify(f.card())).toContain('Answer delivery is unconfirmed'), { timeout: 8_000 })
  expect(JSON.stringify(f.card())).not.toContain('submit_original_answer')
  expect(JSON.stringify(f.card())).toContain('amux://agent/original-agent')
}, 25_000)

it('original live Hook question preserves the same unavailable route as local Conversation and opens its exact Agent', async () => {
  const f = await fixture(); await f.grant(['answer'])
  const opened = await f.open('original-live-question', 'Choose how the original work continues', 'question')
  f.services.publication!.refresh()
  await vi.waitFor(() => expect(JSON.stringify(f.card())).toContain('no addressable reply channel'), { timeout: 8_000 })
  expect(JSON.stringify(f.card())).toContain('Choose how the original work continues')
  expect(JSON.stringify(f.card())).toContain('amux://agent/original-agent')
  expect(JSON.stringify(f.card())).not.toContain('submit_original_answer')
  if (opened.request.kind !== 'question') throw Error('Original Hook did not expose its native question')
  await expect(f.hosted.respondAgentInteraction({ agentSessionId: 'original-agent', expectedRun: { runId: 'run-original-agent' },
    operationId: 'original-live-answer', expectedRequest: opened.request, response: { kind: 'question', requestId: opened.request.id,
      outcome: 'answered', answers: [{ questionId: opened.request.questions[0]!.id, optionId: opened.request.questions[0]!.options[0]!.id }] } }))
    .rejects.toHaveProperty('code', 'AGENT_INTERACTION_UNCONFIRMED')
  expect(f.send).not.toHaveBeenCalled(); expect(f.original.inner.kernel.input).not.toHaveBeenCalled()
  await f.original.client.writeAgent({ agentSessionId: 'original-agent', expectedRun: { runId: 'run-original-agent' }, source: 'user', data: 'Original terminal answer' })
  expect(f.original.inner.kernel.input).toHaveBeenCalledExactlyOnceWith('run-original-agent', expect.objectContaining({ data: 'Original terminal answer' }))
  expect(f.original.rawInput).not.toHaveBeenCalled()
}, 25_000)

it('application access answers original questions through the same native owner without materializing room grants', async () => {
  const f = await fixture()
  expect((await f.cli(['connection', 'application', 'access', 'configure', '--input', '-'], { operationId: 'application-answer', connectionId: 'feishu-connection', expectedConnectionRevision: 1, grantId: 'application-answerer', expectedRevision: null, actor: f.actor, state: 'active', capabilities: ['answer'] })).state).toBe('applied')
  expect((await f.cli(['connection', 'binding', 'inspect', '--binding', f.binding.bindingId])).grants).toEqual([])
  await f.publish()
  const originalProjections = f.services.publication!.store.list(f.binding).filter(value => value.payload.kind === 'question').map(value => ({ projectionId: value.projectionId, payload: value.payload }))
  const owner = Reflect.get(f.services.bindings!, 'options').connections
  const unavailable = vi.spyOn(owner.applicationAccess, 'grants').mockImplementation(() => { throw Error('Controlled application access outage') })
  f.services.publication!.refreshAccess('feishu', f.actor.application)
  await vi.waitFor(async () => expect((await f.services.connections.delivery!.list({ connectionId: 'feishu-connection', bindingId: f.binding.bindingId, bindingRevision: 1 })).observation?.reason).toBe('access-unconfirmed'))
  const observed = f.services.publication!.store.list(f.binding).filter(value => value.payload.kind === 'question').map(value => ({ projectionId: value.projectionId, payload: value.payload }))
  expect(observed, JSON.stringify({ originalProjections, observed })).toEqual(originalProjections)
  unavailable.mockRestore()
  const wire = f.answer(), actionRef = f.callback().actionRef
  await f.sdk.receive(wire)
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce(), { timeout: 8_000 })
  const record = (await f.cli(['connection', 'ingress', 'ls', '--connection', 'feishu-connection'])).ingresses[0]
  expect(record.input.author).toMatchObject({ actionRef, actor: f.actor, grantSource: 'application', grantId: 'application-answerer', grantRevision: 1 })
  expect((await f.cli(['connection', 'ingress', 'inspect', '--ingress', record.ingressId])).questionReceipt).toMatchObject({ operationId: record.input.operationId, outcome: 'submitted', questionIds: [savedQuestionId, f.questionId2] })
  await f.sdk.receive(wire)
  expect(f.send).toHaveBeenCalledOnce()
  expect(f.original.inner.kernel.input).not.toHaveBeenCalled()
}, 25_000)

const nativeActionResponse = (f: Awaited<ReturnType<typeof fixture>>) => {
  const ack = f.sdk.ack().at(-1)
  expect(ack.code).toBe(200)
  return JSON.parse(Buffer.from(ack.data, 'base64').toString())
}
const originalQuestionForm = (f: Awaited<ReturnType<typeof fixture>>, wire: ReturnType<Awaited<ReturnType<typeof fixture>>['answer']>) => ({
  connectionId: 'feishu-connection', application: f.actor.application, actor: f.actor,
  externalConversationId: wire.event.context.open_chat_id, sourceMessageId: wire.event.context.open_message_id,
  actionRef: String(wire.event.action.value.actionRef)
})

it.each(['partial', 'empty', 'invalid-select', 'unknown-option'] as const)('correctable original Question %s form keeps native controls and accepts one corrected full submission', async shape => {
  const f = await fixture(); await f.grant(['answer']); await f.publish()
  // Independently apply the documented form callback contract: field values are keyed by
  // component name, while the clicked button contributes its opaque callback value.
  const elements = feishuCardElements(f.card()!), select = elements.find(e => e.tag === 'select_static')!, inputs = elements.filter(e => e.tag === 'input')
  const fields: Record<string, unknown> = shape === 'empty' ? {} : { [String(select.name)]: shape === 'invalid-select' ? ['0'] : '0' }
  if (shape === 'unknown-option') fields[String(inputs[1]!.name)] = 'Original next step'
  const wire = f.answer('invalid-form-' + shape, fields)
  if (shape === 'unknown-option') {
    const descriptions = (wire.event.action.value as Record<string, unknown>).questionFields as Array<{ optionIds: string[] }>
    descriptions[0]!.optionIds[0] = 'not-an-original-option'
  }
  const form = originalQuestionForm(f, wire), before = structuredClone(f.card()), beforeEffects = f.effects.length
  const database = f.services.database!, prepare = database.prepare.bind(database), mappingQueries: string[] = []
  const prepared = vi.spyOn(database, 'prepare').mockImplementation(sql => {
    if (sql.includes('FROM connector_publication_operation') && sql.includes('payload.actionRef')) mappingQueries.push(sql)
    return prepare(sql)
  })
  await f.sdk.receive(wire)
  const response = nativeActionResponse(f)
  prepared.mockRestore()
  expect(response).toMatchObject({ toast: { type: 'warning', content: expect.stringContaining('every question') } })
  expect(mappingQueries).toHaveLength(1)
  const queryPlan = database.prepare('EXPLAIN QUERY PLAN ' + mappingQueries[0]!).all(f.binding.bindingId, f.binding.revision, form.actionRef, form.sourceMessageId)
  for (const index of ['connector_publication_question_message', 'connector_publication_withdrawn_message']) {
    expect(queryPlan.some(row => String(row.detail).startsWith('SEARCH ') && String(row.detail).includes(index + ' (binding_id=? AND binding_revision=? AND '))).toBe(true)
  }
  if (process.env.QUESTION_FORM_PROOF && shape === 'partial') await writeFile(join(process.env.QUESTION_FORM_PROOF, 'question-mapping-query.json'), JSON.stringify({ sql: mappingQueries[0], plan: queryPlan, scope: 'original Binding, action and message with indexed withdrawal check' }, null, 2) + '\n')
  expect(response.card).toBeUndefined()
  const list = await f.cli(['connection', 'ingress', 'ls', '--connection', 'feishu-connection']), rejected = list.ingresses[0]
  expect(rejected).toMatchObject({ kind: 'action', state: 'refused', code: 'INGRESS_QUESTION_ANSWER_INVALID' })
  expect(rejected.input).toBeUndefined()
  const rejectedInspection = await f.cli(['connection', 'ingress', 'inspect', '--ingress', rejected.ingressId])
  expect(rejectedInspection.inputReceipt).toBeNull(); expect(rejectedInspection.questionReceipt ?? null).toBeNull()
  const diagnosis = await f.cli(['connection', 'diagnose', '--host', 'local', '--session', 'original-agent'])
  expect(diagnosis.groups.value.items[0].incoming.value.rows[0]).toMatchObject({ kind: 'action', scope: 'group-event', code: 'INGRESS_QUESTION_ANSWER_INVALID', inputOperationId: null })
  expect(f.services.ingress!.questionForm(form)).toMatchObject({ status: 'pending' })
  expect(f.card()).toEqual(before); expect(f.effects).toHaveLength(beforeEffects); expect(f.send).not.toHaveBeenCalled()
  await f.sdk.receive(wire)
  expect((await f.services.ingress!.list({ connectionId: 'feishu-connection' })).ingresses).toHaveLength(1)
  expect(f.send).not.toHaveBeenCalled()
  const corrected = f.answer('corrected-form-' + shape, { [String(inputs[0]!.name)]: 'Keep the original work', [String(inputs[1]!.name)]: 'Original next step' })
  await f.sdk.receive(corrected)
  expect(nativeActionResponse(f)).toEqual({})
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce(), { timeout: 8_000 })
  const accepted = (await f.cli(['connection', 'ingress', 'ls', '--connection', 'feishu-connection'])).ingresses.find((r: { eventId: string }) => r.eventId === corrected.header.event_id)
  expect(await f.cli(['connection', 'ingress', 'inspect', '--ingress', accepted.ingressId])).toMatchObject({ questionReceipt: { outcome: 'submitted', questionIds: [savedQuestionId, f.questionId2] } })
  expect(codexQuestionAnswers([{ type: 'text', text: f.send.mock.calls[0]![0] }])?.map(a => a.answer)).toEqual(['Keep the original work', 'Original next step'])
  await f.sdk.receive(corrected); await f.sdk.receive(wire)
  expect(f.send).toHaveBeenCalledOnce(); expect(f.services.ingress!.questionForm(form)).toBeNull()
  expect((await f.services.ingress!.inspect({ ingressId: rejected.ingressId })).ingress).toMatchObject({ state: 'refused', code: 'INGRESS_QUESTION_ANSWER_INVALID' })
}, 40_000)

it('invalid Question feedback preserves missing reference, exact message and revoked answer authority boundaries', async () => {
  const f = await fixture(); await f.grant(['answer']); await f.publish()
  const missing = f.answer('missing-original-reference', {})
  delete (missing.event.action.value as Record<string, unknown>).actionRef
  await f.sdk.receive(missing)
  expect(nativeActionResponse(f)).toEqual({ toast: { type: 'warning', content: 'Answer not accepted. Open the original conversation to continue.' } })
  const wrong = f.answer('wrong-original-message', {}); wrong.event.context.open_message_id = 'another-original-card'
  await f.sdk.receive(wrong)
  expect(nativeActionResponse(f)).toEqual({ toast: { type: 'warning', content: 'This card can no longer accept an answer. Open the original conversation to continue.' } })
  const revoked = f.answer('revoked-invalid-form', {})
  await f.grant([], 1); await f.sdk.receive(revoked)
  expect(nativeActionResponse(f)).toEqual({ toast: { type: 'warning', content: 'Answer not accepted. Check your access to answer in this conversation.' } })
  const rows = (await f.cli(['connection', 'ingress', 'ls', '--connection', 'feishu-connection'])).ingresses
  expect(rows.map((r: { code: string }) => r.code)).toEqual(['INGRESS_ACTION_UNSUPPORTED', 'INGRESS_AUTHORITY_REVISED', 'INGRESS_ACTOR_NOT_AUTHORIZED'])
  expect(rows.every((r: { input?: unknown }) => r.input === undefined)).toBe(true)
  expect(f.send).not.toHaveBeenCalled()
  await f.original.client.writeAgent({ agentSessionId: 'original-agent', expectedRun: { runId: 'run-original-agent' }, source: 'user', data: 'Healthy original terminal input' })
  expect(f.original.rawInput).toHaveBeenCalledExactlyOnceWith('run-original-agent', 'Healthy original terminal input')
}, 30_000)

it('native select changes and unrelated button callbacks do not acquire Question refusal feedback', async () => {
  const f = await fixture(); await f.grant(['answer']); await f.publish()
  for (const [eventId, tag, name] of [['selection-only', 'select_static', 'question_0_option'], ['unrelated-button', 'button', 'another_action']]) {
    const wire = f.answer(eventId, {})
    Object.assign(wire.event.action, { tag, name, value: {} })
    await f.sdk.receive(wire)
    expect(nativeActionResponse(f)).toEqual({})
  }
  const rows = (await f.cli(['connection', 'ingress', 'ls', '--connection', 'feishu-connection'])).ingresses
  expect(rows).toHaveLength(2)
  expect(rows.every((row: { state: string; code: string; input?: unknown }) => row.state === 'refused' && row.code === 'INGRESS_ACTION_UNSUPPORTED' && !row.input)).toBe(true)
  expect(f.send).not.toHaveBeenCalled()
  expect(f.services.ingress!.questionForm(originalQuestionForm(f, f.answer()))).toMatchObject({ status: 'pending' })
}, 30_000)

it('invalid Question during an original authority observation gap recovers to validation without claiming input', async () => {
  const f = await fixture(); await f.grant(['answer']); await f.publish()
  const wire = f.answer('authority-gap-invalid-form', {}), form = originalQuestionForm(f, wire)
  const read = vi.spyOn(f.services.bindings!, 'effectiveGrant').mockImplementation(() => { throw Error('Controlled original grant observation gap') })
  await f.sdk.receive(wire)
  expect(nativeActionResponse(f)).toEqual({})
  const received = (await f.services.ingress!.list({ connectionId: 'feishu-connection' })).ingresses[0]!
  expect(received).toMatchObject({ state: 'received' }); expect(f.send).not.toHaveBeenCalled()
  read.mockRestore()
  await f.services.ingress!.dispatch(received.ingressId)
  expect((await f.cli(['connection', 'ingress', 'inspect', '--ingress', received.ingressId])).ingress).toMatchObject({ state: 'refused', code: 'INGRESS_QUESTION_ANSWER_INVALID' })
  expect(f.services.ingress!.questionForm(form)).toMatchObject({ status: 'pending' }); expect(f.send).not.toHaveBeenCalled()
}, 30_000)
