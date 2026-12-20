import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'
import { fixturePath } from '../../../test/fixture-values.mjs'
import { questionReplyKey } from '@agentmux/client-ui/conversation-question-reply'
import { createLocalDrafts, type PromptAttempt, type ResponseAttempt } from '../src/conversation/local-drafts'
import { mobileQuestionKey, type MobileQuestionReplyAttempt } from '../src/conversation/question-replies'
import { emptyDeviceWorkface, getDeviceWorkface, parseDraftRecord } from '../src/recovery/device-workface'
import { readDeviceWorkface } from './read-device-workface'

const sid = 's'.repeat(81), run = { runId: 'r'.repeat(56) }
const origin = { runtimeId: 'u'.repeat(40), hostId: 'h'.repeat(24) }
const target = { source: { providerId: 'example', nativeSessionId: 'n'.repeat(50) }, turnId: 't'.repeat(52), recordId: 'q'.repeat(66) }
const key = mobileQuestionKey(sid, target, origin)
const answers = (answer: string) => [{ questionId: 'first', answer }]
function question(operationId: string): MobileQuestionReplyAttempt {
  return { ...origin, phase: 'sending', input: { ...target, operationId, expectedRun: run, afterSubmissionId: null, answers: answers(operationId) } }
}
function response() {
  const requestId = 'request-' + 'x'.repeat(124), operationId = 'sync-operation'
  const original: NonNullable<ResponseAttempt['original']> = { ...origin, input: {
    agentSessionId: sid, expectedRun: run, operationId,
    expectedRequest: { id: requestId, agentSessionId: sid, kind: 'permission', title: 'Permission',
      evidence: { source: 'native-hook', observedAt: 1, run }, options: [{ id: 'deny', kind: 'reject-once', label: 'Deny' }] },
    response: { kind: 'permission', requestId, decision: { outcome: 'selected', optionId: 'deny' } }
  } }
  return { original, address: JSON.stringify([sid, run.runId, requestId, operationId]) }
}

beforeEach(async () => {
  localStorage.clear()
  await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
})

it('keeps old opaque and provider addresses beside scoped keys through backup, restore and a peer conflict', async () => {
  const device = getDeviceWorkface(), seed = createLocalDrafts(), legacy = questionReplyKey(sid, target)
  expect(legacy.length).toBeGreaterThan(256)
  for (const address of ['opaque-old-key', legacy]) seed.questions.set(address, question(address))
  expect(await seed.save('durable')).toBe(true)
  const a = createLocalDrafts(), b = createLocalDrafts()
  a.questions.set(key, question('first'))
  b.questions.set(key, question('second'))
  expect(await a.saveReply('questions', key)).toBe(true)
  await b.saveReply('questions', key)
  expect(b.questions.get(key)).toMatchObject({ phase: 'unknown', input: { operationId: 'first' } })
  const backup = device.parseBackup(await b.exportCommittedBackup())
  expect(backup.conversation.conflicts).toContainEqual({ bucket: 'questions', key, value: question('second') })
  await device.replaceBackup(backup)
  const cold = createLocalDrafts()
  for (const address of ['opaque-old-key', legacy, key]) {
    expect(cold.questions.get(address)).toMatchObject({ phase: 'unknown', input: { operationId: address === key ? 'first' : address } })
  }
  expect(cold.conflicts).toEqual(backup.conversation.conflicts)
})

it('does not reinterpret malformed, foreign, or overlong single IDs as a compound key', () => {
  const original = question('first'), base = emptyDeviceWorkface().conversation
  const [session, runtime, host, inner] = JSON.parse(key)
  for (const invalid of ['q'.repeat(257), key + ' ', JSON.stringify(['foreign', runtime, host, inner]),
    JSON.stringify([session, 'other-runtime', host, inner]), JSON.stringify([session, runtime, host, inner, 'extra']),
    mobileQuestionKey(session, { ...target, recordId: 'r'.repeat(257) }, origin),
    mobileQuestionKey(session, { ...target, recordId: target.recordId + '-another' }, origin)]) {
    expect(() => parseDraftRecord({ ...base, questions: [[invalid, original]] })).toThrow()
  }
  expect(() => parseDraftRecord({ ...base, drafts: [[key, 'body']] })).toThrow()
  expect(() => parseDraftRecord({ ...base, questionDrafts: [['x'.repeat(257), answers('bad')]] })).toThrow()
  const { address, original: sync } = response()
  expect(() => parseDraftRecord({ ...base, responses: [[address, { phase: 'sending', original: {
    ...sync, input: { ...sync.input, operationId: 'foreign' } } }]] })).toThrow()
})

it('isolates a full draft bucket from other exact replies without acknowledging or removing the failed edit', async () => {
  const device = getDeviceWorkface(), seed = emptyDeviceWorkface()
  seed.conversation.questionDrafts = Array.from({ length: 256 }, (_, index) => ['old-' + index, answers('kept-' + index)])
  await device.replaceBackup(seed)
  const local = createLocalDrafts(), overflow = mobileQuestionKey(sid, { ...target, recordId: 'next' }, origin)
  expect(await local.saveQuestionDraft(overflow, answers('locally retained'))).toBe(false)
  const { original, address } = response()
  expect(address.length).toBeGreaterThan(256)
  local.responses.set(address, { phase: 'sending', message: '', original })
  expect(await local.saveReply('responses', address)).toBe(true)
  local.questions.set(key, question('async-original'))
  expect(await local.saveReply('questions', key)).toBe(true)
  expect(local.hasUnconfirmedSave).toBe(true)
  expect(local.saveIssue).toContain('答案草稿已达 256 条')
  expect(local.questionDrafts.get(overflow)).toEqual(answers('locally retained'))
  const reopened = readDeviceWorkface().conversation
  expect(reopened.questionDrafts).toEqual(seed.conversation.questionDrafts)
  expect(reopened.responses).toEqual([[address, { phase: 'sending', original }]])
  expect(reopened.questions).toEqual([[key, question('async-original')]])
  expect(createLocalDrafts().responses.get(address)).toMatchObject({ phase: 'unknown', original })
  expect(await local.save('durable')).toBe(false)
})

it.each([0, 100])('does not iterate unrelated live intents when editing an answer alongside %i foreign replies', async count => {
  const local = createLocalDrafts()
  for (let i = 0; i < count; i++) local.questions.set('other-' + i, question('other-' + i))
  expect(await local.save('durable')).toBe(true)
  const reads = vi.spyOn(local.questions, Symbol.iterator)
  expect(await local.saveQuestionDraft(key, answers('answer only'))).toBe(true)
  expect(reads).not.toHaveBeenCalled()
  expect(readDeviceWorkface().conversation.questionDrafts).toEqual([[key, answers('answer only')]])
})

it('keeps editing the retained answer after a conflict, even across a value equal to the primary', async () => {
  const primary = createLocalDrafts(), peer = createLocalDrafts()
  expect(await primary.saveQuestionDraft(key, answers('A'))).toBe(true)
  expect(await peer.saveQuestionDraft(key, answers('B'))).toBe(true)
  expect(peer.questionDraft(key)).toEqual(answers('B'))
  expect(peer.questionDrafts.get(key)).toEqual(answers('A'))
  expect(peer.conflicts).toEqual([{ bucket: 'questionDrafts', key, value: answers('B') }])
  peer.drafts.set('other', 'independent text')
  expect(await peer.save('durable')).toBe(true)
  expect(await peer.saveQuestionDraft(key, answers('A'))).toBe(true)
  expect(await peer.saveQuestionDraft(key, answers('B continued'))).toBe(true)
  expect(peer.questionDraft(key)).toEqual(answers('B continued'))
  const backup = getDeviceWorkface().parseBackup(await peer.exportCommittedBackup())
  expect(backup.conversation.questionDrafts).toEqual([[key, answers('A')]])
  expect(backup.conversation.conflicts).toEqual([{ bucket: 'questionDrafts', key, value: answers('B continued') }])
  const cold = createLocalDrafts()
  expect(cold.questionDraft(key)).toEqual(answers('A'))
  expect(cold.conflicts).toEqual(backup.conversation.conflicts)
  expect(await cold.saveQuestionDraft(key, answers('A continued'))).toBe(true)
  expect(readDeviceWorkface().conversation.questionDrafts).toEqual([[key, answers('A continued')]])
  expect(readDeviceWorkface().conversation.conflicts).toEqual(backup.conversation.conflicts)
})

it.each(['display only', 'earlier observation', 'later observation'] as const)(
  'keeps the original receipt across a second page and an unrelated save (%s)', async order => {
    const a = createLocalDrafts(), { original, address } = response(), prompt = JSON.stringify(['draft', sid])
    a.questions.set(key, question('async'))
    a.responses.set(address, { phase: 'sending', message: '', original })
    a.attempts.set(prompt, { operationId: 'manual', runId: run.runId, draft: 'captured', phase: 'sending', message: '',
      explicit: true, inputRequested: true, manualInput: { agentSessionId: sid, expectedRun: run, runtimeId: origin.runtimeId },
      originalHostId: origin.hostId, originalRuntimeId: origin.runtimeId })
    expect(await a.save('durable')).toBe(true)
    const b = createLocalDrafts()
    const phases = (page: typeof b) => [page.questions.get(key)?.phase, page.responses.get(address)?.phase, page.attempts.get(prompt)?.phase]
    expect(phases(b)).toEqual(['unknown', 'unknown', 'unknown'])
    const observed = async () => {
      if (order !== 'display only') {
        // A new observation replaces the cold projection, and may actually be stored as unknown.
        b.questions.set(key, { ...b.questions.get(key)!, phase: 'unknown' })
        b.responses.set(address, { ...b.responses.get(address)!, phase: 'unknown' })
        b.attempts.set(prompt, { ...b.attempts.get(prompt)!, phase: 'unknown' })
      }
      b.drafts.set('unrelated', 'different page')
      expect(await b.save('durable')).toBe(true)
    }
    if (order !== 'later observation') {
      await observed()
      const interim = readDeviceWorkface().conversation
      const phase = order === 'display only' ? 'sending' : 'unknown'
      expect(interim.questions?.[0]?.[1].phase).toBe(phase)
      expect(interim.responses[0]?.[1].phase).toBe(phase)
      expect(interim.attempts[0]?.[1].phase).toBe(phase)
      expect(getDeviceWorkface().parseBackup(b.exportBackup()).conversation.questions).toEqual(interim.questions)
      expect(phases(b)).toEqual(['unknown', 'unknown', 'unknown'])
    }
    a.questions.get(key)!.phase = 'submitted'
    a.responses.get(address)!.phase = 'confirmed'
    a.attempts.get(prompt)!.phase = 'confirmed'
    expect(await a.saveReply('questions', key)).toBe(true)
    expect(await a.saveReply('responses', address)).toBe(true)
    expect(await a.savePrompt('durable')).toBe(true)
    if (order === 'later observation') await observed()
    const cold = createLocalDrafts()
    expect(phases(cold)).toEqual(['submitted', 'confirmed', 'confirmed'])
    expect(cold.drafts.get('unrelated')).toBe('different page')
    expect(cold.questions.get(key)?.input).toEqual(question('async').input)
    expect(cold.responses.get(address)?.original).toEqual(original)
    expect(cold.attempts.get(prompt)?.draft).toBe('captured')
    expect(cold.conflicts).toEqual([])
  })

it('does not transfer delivery to a different frozen answer with the same operation ID', async () => {
  const a = createLocalDrafts()
  a.questions.set(key, question('same-id'))
  expect(await a.saveReply('questions', key)).toBe(true)
  const b = createLocalDrafts(), foreign = question('same-id')
  foreign.input.answers = answers('different answer')
  foreign.phase = 'unknown'
  b.questions.set(key, foreign)
  expect(await b.saveReply('questions', key)).toBe(true)
  a.questions.get(key)!.phase = 'submitted'
  expect(await a.saveReply('questions', key)).toBe(true)
  const cold = createLocalDrafts()
  expect(cold.questions.get(key)).toEqual(foreign)
  expect(cold.conflicts).toEqual([{ bucket: 'questions', key, value: { ...question('same-id'), phase: 'submitted' } }])
})

it('keeps equal first edits independent when the second keystroke precedes the first receipt', async () => {
  const a = createLocalDrafts(), b = createLocalDrafts()
  expect(await a.saveQuestionDraft(key, answers('shared prefix'))).toBe(true)
  const first = b.saveQuestionDraft(key, answers('shared prefix'))
  const second = b.saveQuestionDraft(key, answers('shared prefix B'))
  expect(await Promise.all([first, second])).toEqual([true, true])
  expect(b.questionDraft(key)).toEqual(answers('shared prefix B'))
  expect(await a.saveQuestionDraft(key, answers('shared prefix A'))).toBe(true)
  const cold = createLocalDrafts()
  expect(cold.questionDraft(key)).toEqual(answers('shared prefix A'))
  expect(cold.conflicts).toEqual([{ bucket: 'questionDrafts', key, value: answers('shared prefix B') }])
})

it('preserves independent same-text answer copies in three pages when either peer continues typing', async () => {
  const [a, b, c] = [createLocalDrafts(), createLocalDrafts(), createLocalDrafts()] as const
  const save = async (page: typeof a, text: string) => expect(await page.saveQuestionDraft(key, answers(text))).toBe(true)
  await save(a, 'first')
  await save(b, 'same')
  await save(c, 'same')
  await save(c, 'third')
  const copies = () => createLocalDrafts().conflicts.map(item => item.value)
  expect(copies()).toEqual([answers('same'), answers('third')])
  await save(b, 'third')
  await save(c, 'third continued')
  await save(b, 'second continued')
  expect(copies()).toEqual([answers('second continued'), answers('third continued')])
  expect(createLocalDrafts().questionDraft(key)).toEqual(answers('first'))
})

it('retains a second page’s identical first answer if the primary moves before another edit', async () => {
  const a = createLocalDrafts(), b = createLocalDrafts()
  expect(await a.saveQuestionDraft(key, answers('first'))).toBe(true)
  expect(await b.saveQuestionDraft(key, answers('first'))).toBe(true)
  expect(await a.saveQuestionDraft(key, answers('first continued'))).toBe(true)
  const cold = createLocalDrafts()
  expect(cold.questionDraft(key)).toEqual(answers('first continued'))
  expect(cold.conflicts).toEqual([{ bucket: 'questionDrafts', key, value: answers('first') }])
})

async function promptPeers(kind: 'manual' | 'main') {
  const address = JSON.stringify(['draft', sid]), operationId = 'input-operation', draft = 'original'
  const a = createLocalDrafts(), original: PromptAttempt = {
    operationId, draft, phase: 'unknown', message: '', explicit: true, inputRequested: true,
    originalHostId: origin.hostId, originalRuntimeId: origin.runtimeId,
    ...(kind === 'manual' ? { runId: run.runId, manualInput: { agentSessionId: sid, expectedRun: run, runtimeId: origin.runtimeId } }
      : { runId: null, mainThread: { identity: { hostId: origin.hostId, moteId: 'primary' },
        target: { spaceId: 'space', zoneId: 'zone',
          expectedResource: { hostId: origin.hostId, workspaceId: 'workspace', workspacePath: fixturePath('saved-thread') } } } })
  }
  a.attempts.set(address, original)
  expect(await a.savePrompt('durable')).toBe(true)
  const b = createLocalDrafts(), peer = b.attempts.get(address)!
  const key = { kind: 'prompt' as const, agentSessionId: sid, expectedRun: run, submissionId: operationId }
  const ref = { key, waitGeneration: 1 }, stop = { ref, cancelOperationId: 'cancel-original' }
  const gateId = 'gate', plan = { kind: 'native-rpc', operation: 'start-or-steer', protocolId: 'protocol',
    sourceId: 'source', actorId: 'actor', threadId: 'thread' } as const
  const admitted: AgentInputSubmissionReceipt = { key, ref, persistence: 'confirmed', observation: 'closed', status: 'admitted',
    control: { ref, gateId, state: 'dispatch-authorized', at: 1 },
    admission: { agentSessionId: sid, run, admission: { operationId, submissionId: operationId, inputKey: key,
      inputDispatch: { ref, gateId }, transport: 'native', acknowledged: true, native: { plan, outcome: 'admitted', turnId: 'turn' },
      intent: { run, ownerInstanceId: 'owner', prompt: draft, execution: 'immediate', plan,
        admissionIntent: { kind: 'manual-actor', expectedRun: run } } } } }
  const admit = async () => {
    original.inputReceipt = admitted
    original.phase = 'confirmed'
    expect(await a.savePrompt('durable')).toBe(true)
    expect(a.attempts.get(address)).toBe(original)
    expect(original.inputReceipt).toBe(admitted)
  }
  const control = (input: PromptAttempt) => input.manualInput ?? input.mainThread!
  return { a, b, original, peer, address, stop, admit, control }
}

it.each(['manual', 'main'] as const)('retains both receipts when pages learn admission and stop in either order (%s)', async kind => {
  for (const first of ['admission', 'stop'] as const) {
    await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
    const { b, original, peer, address, stop, admit, control } = await promptPeers(kind)
    const waiting = control(peer)
    waiting.stopIntent = stop
    expect(await b.savePrompt('durable', peer)).toBe(true)
    if (first === 'admission') await admit()
    const settled = { ...stop, outcome: 'already-settled' as const, at: 2 }
    waiting.stopReceipt = settled
    expect(await b.savePrompt('durable')).toBe(true)
    if (first === 'stop') await admit()
    expect(control(original).stopIntent).toEqual(stop)
    expect(b.attempts.get(address)).toBe(peer)
    expect(control(peer)).toBe(waiting)
    expect(waiting.stopIntent).toBe(stop)
    expect(waiting.stopReceipt).toBe(settled)
    const cold = createLocalDrafts(), reopened = cold.attempts.get(address)!
    expect(cold.conflicts).toEqual([])
    expect(reopened.phase).toBe('confirmed')
    expect(reopened.inputReceipt).toBeUndefined()
    expect(control(reopened)).toMatchObject({ stopIntent: stop, stopReceipt: settled })
  }
})

it('adopts an admission that predates the other page’s durable stop check', async () => {
  const { b, peer, stop, address, admit, control } = await promptPeers('manual')
  await admit()
  control(peer).stopIntent = stop
  expect(await b.savePrompt('durable', peer)).toBe(true)
  expect(peer.phase).toBe('confirmed')
  expect(b.attempts.get(address)).toBe(peer)
  const cold = createLocalDrafts()
  expect(cold.conflicts).toEqual([])
  expect(cold.attempts.get(address)).toMatchObject({ phase: 'confirmed', manualInput: { stopIntent: stop } })
})

it.each(['identifier', 'generation'] as const)('preserves a different stop %s without transferring its receipt to the winner', async mismatch => {
  const { b, original, peer, stop, admit, control, address } = await promptPeers('manual')
  control(peer).stopIntent = stop
  expect(await b.savePrompt('durable', peer)).toBe(true)
  const other = mismatch === 'identifier' ? { ...stop, cancelOperationId: 'different' }
    : { ...stop, ref: { ...stop.ref, waitGeneration: 2 } }
  const receipt = { ...other, outcome: 'stale-generation' as const, at: 3 }
  control(original).stopIntent = other
  control(original).stopReceipt = receipt
  await admit()
  const cold = createLocalDrafts(), winner = cold.attempts.get(address)!
  expect(winner.phase).toBe('confirmed')
  expect(control(winner).stopIntent).toEqual(stop)
  expect(control(winner).stopReceipt).toBeUndefined()
  expect(cold.conflicts).toMatchObject([{ bucket: 'attempts', key: address,
    value: { manualInput: { stopIntent: other, stopReceipt: receipt } } }])
})
