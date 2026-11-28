import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer } from '@agentmux/core'
import { DemandStore, goalAdvancement } from '@agentmux/demand'
import { crossHostOwner, type CrossHostCleanup } from './helpers/goal-cross-host-fixture.js'
import { GoalAdvanceObserver } from '../src/goal-advance-observer.js'
import { GoalDelegationOwner } from '../src/goal-delegation-owner.js'
import { agentPromptCondition } from '../../../packages/core/src/agent-prompt-condition.js'
import { DurableAgentMuxMessageQueue } from '../../../packages/core/src/agent-global-message-queue.js'

const cleanup: CrossHostCleanup = []
afterEach(async () => { vi.useRealTimers(); for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

async function submitReport(h: Awaited<ReturnType<typeof crossHostOwner>>) {
  const goalId = (await h.call('supervisor', ['goal', 'create', '--title', 'Check retained result', '--session', 'supervisor',
    '--assignees', '["supervisor","worker"]', '--supervisor', 'supervisor', '--risk', 'low', '--confirm', 'user', '--operation-id', 'create-goal'])).goal.id
  const aligned = await h.call(null, ['goal', 'update', '--goal', goalId, '--alignment', '{"summary":"Scope","criteria":[{"id":"criterion","text":"Deliver evidence"}],"openQuestions":[]}'])
  const alignmentRevision = aligned.goal.alignment.revision
  const source = { operationId: 'delegation', sourceMessageId: 'source', hostId: 'local', ownerAgentSessionId: 'supervisor', workerAgentSessionId: 'worker',
    ownerRunId: 'run-supervisor', workerRunId: 'run-worker', threadId: 'thread', text: 'Deliver evidence.', alignmentRevision, criterionIds: ['criterion'] }
  await h.call('supervisor', ['goal', 'delegate', '--input', '-'], { goalId, intent: source })
  await h.call('worker', ['goal', 'report', '--input', '-'], { goalId, operationId: source.operationId, report: {
    operationId: 'report', replyMessageId: 'reply', authorAgentSessionId: 'worker', grounding: { alignmentRevision, summary: 'Evidence delivered.',
      checks: [{ criterionId: 'criterion', outcome: 'met', evidence: ['checks/result.log'], note: '' }] },
  } })
  return { goalId, operationId: source.operationId }
}

it('collects the original report through the CLI, retires only its unclaimed batch, and preserves peer mail across Core restart', async () => {
  const h = await crossHostOwner(cleanup, 'collected-mail', ['supervisor', 'worker'])
  const { goalId, operationId } = await submitReport(h)
  await h.call('worker', ['agent', 'send', '--to-session', 'supervisor', '--operation-id', 'neighbor-op', '--message-id', 'neighbor', '--text', 'An independent request.'])

  const journal = new DurableAgentMuxMessageQueue(h.client().agentMessageQueuePath())
  const condition = agentPromptCondition((await h.original.store.readMetadata('supervisor'))!)
  const automatic = { agentSessionId: 'supervisor', condition, idle: { completionId: 'completion', inputByte: 0 } }
  const notice = (await journal.prepareNotification({ ...automatic, notificationId: 'first-idle' }))!
  expect(notice.messageIds).toEqual(['reply', 'neighbor'])
  const collect = { goalId, operationId, collection: { operationId: 'collect', replyMessageId: 'reply' } }
  const receipt = await h.call('supervisor', ['goal', 'collect', '--input', '-'], collect)
  expect(receipt.notificationSettlement).toEqual({ operationId: 'collect', messageId: 'reply', state: 'confirmed' })
  expect(await journal.readNotification(notice.notificationId)).toMatchObject({ state: 'not-applied', wire: notice.wire })
  const send = vi.fn(async () => undefined)
  await expect(journal.withUncontrolledInputClaim(notice.key, send, undefined, notice.notificationId)).rejects.toMatchObject({ code: 'A2A_NOTIFICATION_CONFLICT' })
  expect(send).not.toHaveBeenCalled()

  const read = async () => (await h.call('supervisor', ['message', 'read', '--message-id', 'reply', '--host', 'local'])).message
  const saved = await read()
  expect(saved.envelope.replyTo).toBe('source')
  expect(saved.notification.state).toBe('automatic-settled')
  await h.stop(); await h.start()
  const replay = await h.call('supervisor', ['goal', 'collect', '--input', '-'], collect)
  expect(replay.notificationSettlement).toEqual(receipt.notificationSettlement)
  expect((await read()).envelope).toEqual(saved.envelope)
  expect((await journal.prepareNotification({ ...automatic, notificationId: 'remaining-idle' }))?.messageIds).toEqual(['neighbor'])
  expect((await journal.prepareNotification({ agentSessionId: 'supervisor', condition, notificationId: 'explicit', messageIds: ['reply'] }))?.messageIds).toEqual(['reply'])
})

it('reconsiders an unplanned delegation when the original Inbox notice is declined', async () => {
  const h = await crossHostOwner(cleanup, 'delegation-notice', ['supervisor', 'worker'])
  const core = h.client(), journal = new DurableAgentMuxMessageQueue(core.agentMessageQueuePath())
  const condition = agentPromptCondition((await h.original.store.readMetadata('supervisor'))!)
  const reply = core.replyToMessage.bind(core)
  vi.spyOn(core, 'replyToMessage').mockImplementationOnce(async (...args) => {
    const receipt = await reply(...args)
    const prepared = await journal.prepareNotification({ agentSessionId: 'supervisor', condition, notificationId: 'notice',
      turnEnd: { nativeTurnId: 'turn', hookReceiptId: 'hook' } })
    expect(prepared?.messageIds).toEqual(['reply'])
    await journal.recordNotificationResult('notice', 'unconfirmed')
    return receipt
  })
  const { goalId } = await submitReport(h)
  const inspect = async () => (await h.call('supervisor', ['goal', 'inspect', '--goal', goalId])).goal.delegations[0]
  expect((await inspect()).attention).toBeUndefined()
  await journal.recordNotificationResult('notice', 'not-applied')
  await vi.waitFor(async () => expect((await inspect()).attention).toMatchObject({
    supervisorAgentSessionId: 'supervisor', supervisorRunId: 'run-supervisor',
  }), { timeout: 8_000, interval: 50 })
})

it('returns collection before a separate hosted Inbox settles, then recovers its lost acknowledgement', async () => {
  const goals = await crossHostOwner(cleanup, 'goal-store', ['unrelated'])
  const inbox = await crossHostOwner(cleanup, 'inbox-owner', ['supervisor', 'worker'])
  const hostId = 'original-inbox'
  const connect = () => goals.routes([{ hostId, client: inbox.reader }])
  connect()
  const agentCall = async (agent: string, args: string[], input?: unknown) => {
    const reply = await goals.cli(agent, args, input, inbox.original.capability)
    expect(reply.code, reply.stderr || reply.stdout).toBe(0)
    return JSON.parse(reply.stdout).result
  }
  const { goal } = await goals.call(null, ['goal', 'create', '--title', 'Check the original remote report', '--session', 'supervisor',
    '--assignees', '["supervisor","worker"]', '--supervisor', 'supervisor', '--risk', 'low', '--confirm', 'user', '--operation-id', 'create-goal'])
  const aligned = await goals.call(null, ['goal', 'update', '--goal', goal.id, '--alignment', '{"summary":"Scope","criteria":[{"id":"criterion","text":"Deliver evidence"}],"openQuestions":[]}'])
  const alignmentRevision = aligned.goal.alignment.revision
  const intent = { operationId: 'delegation', sourceMessageId: 'source', hostId, ownerAgentSessionId: 'supervisor', workerAgentSessionId: 'worker',
    ownerRunId: 'run-supervisor', workerRunId: 'run-worker', threadId: 'thread', text: 'Deliver evidence.', alignmentRevision, criterionIds: ['criterion'] }
  await agentCall('supervisor', ['goal', 'delegate', '--input', '-'], { goalId: goal.id, intent })
  await agentCall('worker', ['goal', 'report', '--input', '-'], { goalId: goal.id, operationId: intent.operationId, report: {
    operationId: 'report', replyMessageId: 'reply', authorAgentSessionId: 'worker', grounding: { alignmentRevision, summary: 'Evidence delivered.',
      checks: [{ criterionId: 'criterion', outcome: 'met', evidence: ['checks/result.log'], note: '' }] },
  } })
  await inbox.call('worker', ['agent', 'send', '--to-session', 'supervisor', '--operation-id', 'neighbor-op', '--message-id', 'neighbor', '--text', 'An independent request.'])
  const journal = new DurableAgentMuxMessageQueue(inbox.client().agentMessageQueuePath())
  const condition = agentPromptCondition((await inbox.original.store.readMetadata('supervisor'))!)
  const automatic = { agentSessionId: 'supervisor', condition, idle: { completionId: 'completion', inputByte: 0 } }
  expect((await journal.prepareNotification({ ...automatic, notificationId: 'first-idle' }))?.messageIds).toEqual(['reply', 'neighbor'])
  const target = { expectedRuntimeId: inbox.identity.runtimeId, messageId: 'reply', recipientSessionId: 'supervisor', sourceMessageId: 'source', operationId: 'collect' }
  await expect(inbox.reader.settleAutomaticMessageReference({ ...target, expectedRuntimeId: goals.identity.runtimeId })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  await expect(inbox.reader.settleAutomaticMessageReference({ ...target, messageId: 'neighbor' })).rejects.toMatchObject({ code: 'MESSAGE_RECIPIENT_MISMATCH' })
  const { runtimeId, ownerInstanceId } = inbox.identity
  await expect(inbox.rpc.call('runtime.invoke', { consumerId: 'managed-collector', fence: { runtimeId, ownerInstanceId },
    invocation: { method: 'settleAutomaticMessageReference', args: [target] } }, { credentials: { agentSessionId: 'supervisor', capability: inbox.original.capability } }))
    .rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
  expect(await journal.readNotification('first-idle')).toMatchObject({ state: 'pending' })

  const settle = inbox.reader.settleAutomaticMessageReference.bind(inbox.reader)
  const releaseInbox = Promise.withResolvers<void>()
  const inboxCommit = Promise.withResolvers<void>()
  const settlement = vi.spyOn(inbox.reader, 'settleAutomaticMessageReference').mockImplementationOnce(async input => {
    await releaseInbox.promise
    await settle(input)
    inboxCommit.resolve()
    throw Error('The isolated transport lost the reply after commit.')
  })
  const collection = { operationId: target.operationId, replyMessageId: target.messageId }
  const collect = { goalId: goal.id, operationId: intent.operationId, collection }
  const collectOriginal = () => agentCall('supervisor', ['goal', 'collect', '--input', '-'], collect)
  const read = () => agentCall('supervisor', ['goal', 'plan', '--goal', goal.id])
  const unconfirmed = { messageId: 'reply', operationId: 'collect', state: 'unconfirmed' }
  const first = await collectOriginal().then(async receipt => {
    expect(receipt.diskDurability).toBe('confirmed')
    expect(receipt.notificationSettlement).toMatchObject(unconfirmed)
    expect(await journal.readNotification('first-idle')).toMatchObject({ state: 'pending' })
    const repeat = await collectOriginal()
    expect(repeat.notificationSettlement).toMatchObject(unconfirmed)
    expect(repeat.delegations[0].collection).toEqual(receipt.delegations[0].collection)
    expect(settlement).toHaveBeenCalledExactlyOnceWith(target)
    return receipt
  }).finally(releaseInbox.resolve)
  expect(first.delegations[0].collection).toMatchObject({ ...collection, inboxRuntimeId: inbox.identity.runtimeId })
  await inboxCommit.promise
  expect(await journal.readByMessageId('reply')).toMatchObject({ notification: { state: 'automatic-settled' } })
  expect(await journal.readNotification('first-idle')).toMatchObject({ state: 'not-applied' })
  expect((await journal.prepareNotification({ ...automatic, notificationId: 'remaining-idle' }))?.messageIds).toEqual(['neighbor'])
  expect((await read()).delegations[0].collection).toEqual(first.delegations[0].collection)
  await goals.stop(); await inbox.stop(); await inbox.start(); await goals.start(); connect()
  expect((await collectOriginal()).notificationSettlement).toMatchObject(unconfirmed)
  await vi.waitFor(async () => expect((await read()).delegations[0].collection).toEqual({
    ...first.delegations[0].collection, inboxSettledAt: expect.any(Number),
  }), { timeout: 8_000, interval: 100 })
  await goals.stop(); await goals.start(); connect()
  const afterRestart = vi.spyOn(inbox.reader, 'settleAutomaticMessageReference')
  expect((await collectOriginal()).notificationSettlement).toEqual({ messageId: 'reply', operationId: 'collect', state: 'confirmed' })
  expect(afterRestart).not.toHaveBeenCalled()
})

it('returns the durable progress receipt separately from live Goal observations', async () => {
  const h = await crossHostOwner(cleanup, 'progress-receipt', ['supervisor', 'worker'])
  const { goalId, operationId } = await submitReport(h)
  const read = () => h.call('supervisor', ['goal', 'delegations', '--goal', goalId])
  const before = await read()
  const progress = { operationId: 'record-progress', expectedScope: before.responsibility.scope,
    execution: { kind: 'delegation', operationId, hostId: 'local', agentSessionId: 'worker', runId: 'run-worker' },
    phase: 'executing', summary: 'Checking the original work.', evidence: [], nextAction: 'Read the retained evidence.' }
  const args = ['goal', 'progress', '--input', '-']
  const receipt = await h.call('worker', args, { goalId, progress })
  expect(receipt.diskDurability).toBe('confirmed')
  expect(receipt.progressUpdates).toMatchObject([progress])
  for (const field of ['observations', 'startObservations', 'patrolObservations', 'responsibility']) expect(receipt).not.toHaveProperty(field)
  const current = await read()
  expect(current.progressUpdates).toEqual(receipt.progressUpdates)
  expect(current.observations).toMatchObject([{ operationId }])
  expect(current.responsibility.executions).toHaveLength(1)
  expect((await h.call('worker', args, { goalId, progress })).progressUpdates).toEqual(receipt.progressUpdates)
})

it('keeps an already claimed automatic input and suppresses only a later automatic retry of the original reference', async () => {
  const h = await crossHostOwner(cleanup, 'claimed-mail', ['supervisor', 'worker'])
  await h.call('supervisor', ['agent', 'send', '--to-session', 'worker', '--operation-id', 'source-op', '--message-id', 'source', '--text', 'Question.'])
  await h.call('worker', ['agent', 'send', '--reply-source', 'source', '--operation-id', 'reply-op', '--message-id', 'reply', '--text', 'Answer.'])
  const journal = new DurableAgentMuxMessageQueue(h.client().agentMessageQueuePath())
  const condition = agentPromptCondition((await h.original.store.readMetadata('supervisor'))!)
  const notice = (await journal.prepareNotification({ agentSessionId: 'supervisor', condition, notificationId: 'turn-end',
    turnEnd: { nativeTurnId: 'turn', hookReceiptId: 'hook' } }))!
  const send = vi.fn()
  expect(await journal.startTurnEndNotification(notice.notificationId, send)).toBe(true)
  expect(send).toHaveBeenCalledTimes(1)
  await journal.settleAutomaticReference({ messageId: 'reply', recipientSessionId: 'supervisor', sourceMessageId: 'source', operationId: 'collect' }, async () => true)
  expect(await journal.readNotification(notice.notificationId)).toMatchObject({ state: 'pending', wire: notice.wire })
  await journal.recordNotificationResult(notice.notificationId, 'not-applied', 'Native owner declined the original notice.')
  expect(await journal.prepareNotification({ agentSessionId: 'supervisor', condition, notificationId: 'later',
    turnEnd: { nativeTurnId: 'later-turn', hookReceiptId: 'later-hook' } })).toBeNull()
  expect(await journal.readByMessageId('reply')).toMatchObject({ notification: { state: 'automatic-settled' }, envelope: { body: 'Answer.' } })
})

it.each(['already covered', 'covered after preparation', 'later declined', 'idle queue declined', 'declined after independent Ticket'] as const)('selects Goal work when the Inbox report is %s', async timing => {
  const declined = timing === 'later declined' || timing === 'idle queue declined'
  const h = await crossHostOwner(cleanup, 'covered-report', ['supervisor', 'worker'])
  const observations = vi.fn()
  const desktop = new AgentMuxControlServer({ socketPath: join(h.original.root, 'absent-desktop.sock'), coreClients: () => [],
    execute: async request => {
      if (request.operation !== 'message.pending.ls') throw Error('Expected the original input occupation read.')
      observations(request)
      return { operation: request.operation, agentSessionId: request.agentSessionId, messages: [], occupation: { runId: request.closeoutRunId!, state: 'clear' } }
    } })
  await desktop.start(); cleanup.push(() => desktop.stop())
  const goalId = (await h.call('supervisor', ['goal', 'create', '--title', 'Check the original plan', '--status', 'in_progress', '--session', 'supervisor',
    '--assignees', '["supervisor","worker"]', '--supervisor', 'supervisor', '--risk', 'low', '--confirm', 'user', '--operation-id', 'create-goal'])).goal.id
  await h.call(null, ['goal', 'update', '--goal', goalId, '--alignment', '{"summary":"Scope","criteria":[{"id":"criterion","text":"Deliver evidence"}],"openQuestions":[]}'])
  const node = { title: 'Reported work', outcome: 'Deliver evidence', dependsOn: [], criterionIds: ['criterion'], check: 'Inspect retained evidence', executor: { hostId: 'local', agentSessionId: 'worker' } }
  const planned = await h.call('supervisor', ['goal', 'plan', 'revise', '--input', '-'], { goalId, revision: {
    operationId: 'plan', expectedRevision: 0, alignmentRevision: 1,
    nodes: [{ id: 'reported', ...node }, ...(declined ? [] : [{ id: 'ready', ...node, title: 'Independent work', executor: null }])],
  } })
  await h.call('supervisor', ['goal', 'confirm', '--goal', goalId, '--revision', '1'])
  await h.call('supervisor', ['goal', 'delegate', '--input', '-'], { goalId, intent: {
    operationId: 'delegation', sourceMessageId: 'source', hostId: 'local', ownerAgentSessionId: 'supervisor', workerAgentSessionId: 'worker',
    ownerRunId: 'run-supervisor', workerRunId: 'run-worker', threadId: 'thread', text: 'Deliver evidence.', alignmentRevision: 1,
    criterionIds: ['criterion'], planNodeId: planned.plan.nodes[0].id,
  } })
  const core = h.client(), journal = new DurableAgentMuxMessageQueue(core.agentMessageQueuePath())
  const previous = (await h.original.store.readMetadata('supervisor'))!
  const condition = agentPromptCondition(previous), originalReply = core.replyToMessage.bind(core)
  const completionAt = Date.now() + 10_000
  if (timing === 'idle queue declined') {
    // Keep the normal Claude hook active. Control the Provider observation used by the
    // alternate idle queue so this test determines exactly when the replacement claims.
    vi.spyOn(core as unknown as { messageReminderOpportunity(): Promise<Parameters<DurableAgentMuxMessageQueue['readMessageReminderCoverage']>[1]> },
      'messageReminderOpportunity').mockResolvedValue({ automatic: 'idle-queue', sourceRuns: ['run-supervisor'],
      idle: { completionId: JSON.stringify(['run-supervisor', completionAt]), inputByte: 0 } })
  }
  const notifyReport = async () => {
    const notice = (await journal.prepareNotification({ agentSessionId: 'supervisor', condition, notificationId: 'already-notified',
      ...(timing === 'idle queue declined' ? { idle: { completionId: JSON.stringify(['run-supervisor', completionAt]), inputByte: 0 } }
        : { turnEnd: { nativeTurnId: 'prior-turn', hookReceiptId: 'prior-hook' } }) }))!
    expect(notice.messageIds).toEqual(['reply'])
    await journal.recordNotificationResult(notice.notificationId, declined || timing === 'declined after independent Ticket' ? 'unconfirmed' : 'submitted')
  }
  if (timing !== 'covered after preparation') {
    vi.spyOn(core, 'replyToMessage').mockImplementationOnce(async (...args) => {
      const receipt = await originalReply(...args)
      await notifyReport()
      return receipt
    })
  } else {
    // In this ordering the Goal records the report before its separate recovery observer sees it.
    const observe = GoalDelegationOwner.prototype.observeDelegation
    vi.spyOn(GoalDelegationOwner.prototype, 'observeDelegation').mockImplementation(async function (this: GoalDelegationOwner, ...args) {
      const result = await observe.apply(this, args)
      if (args[0] === goalId && !args[1].report && result) return { ...result, recoverableReport: undefined }
      return result
    })
    const prepare = DemandStore.prototype.preparePatrol
    vi.spyOn(DemandStore.prototype, 'preparePatrol').mockImplementation(async function (this: DemandStore, id, request) {
      const receipt = await prepare.call(this, id, request)
      if (id === goalId && request.purpose === 'advance' && JSON.parse(request.context).action === 'collect') await notifyReport()
      return receipt
    })
  }
  await h.call('worker', ['goal', 'report', '--input', '-'], { goalId, operationId: 'delegation', report: {
    operationId: 'report', replyMessageId: 'reply', authorAgentSessionId: 'worker', grounding: { alignmentRevision: 1, summary: 'Evidence delivered.',
      checks: [{ criterionId: 'criterion', outcome: 'met', evidence: ['checks/result.log'], note: '' }] },
  } })
  const originalGoal = (await h.call('supervisor', ['goal', 'inspect', '--goal', goalId])).goal
  expect(goalAdvancement(originalGoal)?.first, JSON.stringify(originalGoal.delegations[0])).toMatchObject({ kind: 'collect', attempt: 'delegation' })
  const originalSubmit = core.submitAgentPrompt.bind(core)
  const submitted = vi.spyOn(core, 'submitAgentPrompt')
  if (timing === 'declined after independent Ticket') {
    // B owns one Goal attempt, but does not consume the Runtime idle window in this order.
    submitted.mockResolvedValueOnce(undefined)
    submitted.mockImplementationOnce(async (input, context) => {
      const reservation = await journal.readNotification(input.operationId)
      expect(reservation).toMatchObject({ state: 'pending', messageIds: ['reply'], futureIntent: input.expectedFutureIntent })
      const competing = await journal.prepareNotification({ agentSessionId: 'supervisor', condition,
        notificationId: 'late-auto', turnEnd: { nativeTurnId: 'competing-turn', hookReceiptId: 'competing-hook' } })
      expect(competing).toBeNull()
      return originalSubmit(input, context)
    })
  }
  const timers = vi.spyOn(GoalAdvanceObserver.prototype as unknown as {
    scheduleAdvance(goalId: string, candidate: unknown, delay: number): void
  }, 'scheduleAdvance')
  vi.spyOn((core as unknown as { screenEvidence: { wait(): Promise<number> } }).screenEvidence, 'wait').mockResolvedValue(0)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  if (timing === 'idle queue declined') vi.setSystemTime(completionAt)
  const at = Date.now()
  await h.original.store.compareAndSwapMetadata(previous, { ...previous, updatedAt: at,
    semanticStatus: { state: 'done', source: 'native-hook', observedAt: at, stateEnteredAt: at, nativeTurnId: 'new-idle' },
  })
  const internal = core as unknown as { registry: { load(hostId: string): Promise<void> }; publisher: { publish(event: import('@agentmux/core').AgentMuxClientEvent): void } }
  await internal.registry.load('local')
  internal.publisher.publish({ type: 'agent-status', agentSessionId: 'supervisor', state: 'done', evidence: { source: 'native-hook', observedAt: at } })
  await vi.waitFor(() => expect(observations).toHaveBeenCalled(), { timeout: 8_000, interval: 20 })
  await vi.waitFor(() => expect(timers.mock.calls.some(([id, , delay]) => id === goalId && delay > 28_000)).toBe(true),
    { timeout: 8_000, interval: 20 })
  timers.mockClear()
  const preparation = vi.spyOn(GoalAdvanceObserver.prototype as unknown as {
    prepareAdvance(...args: unknown[]): Promise<void>
  }, 'prepareAdvance')
  await vi.advanceTimersByTimeAsync(31_000)
  if (declined) {
    await vi.waitFor(() => expect(preparation.mock.settledResults.some(result => result.type === 'fulfilled')).toBe(true),
      { timeout: 8_000, interval: 20 })
    expect(submitted).not.toHaveBeenCalled()
    expect(await journal.readNotification('already-notified')).toMatchObject({ state: 'unconfirmed' })
    const patrols = vi.spyOn(DemandStore.prototype, 'preparePatrol')
    if (timing === 'idle queue declined') {
      const readCoverage = core.readMessageReminderCoverage.bind(core)
      vi.spyOn(core, 'readMessageReminderCoverage').mockImplementationOnce(async target => {
        expect(target.messageId).toBe('reply')
        expect(await readCoverage(target)).toBe('available')
        const replacement = await journal.prepareNotification({ agentSessionId: 'supervisor', condition,
          notificationId: 'replacement', messageIds: ['reply'] })
        expect(replacement?.messageIds).toEqual(['reply'])
        await journal.recordNotificationResult('replacement', 'unconfirmed')
        return await readCoverage(target)
      })
    }
    preparation.mockClear()
    await journal.recordNotificationResult('already-notified', 'not-applied', 'The original input was declined.')
    if (timing === 'idle queue declined') {
      await vi.waitFor(() => expect(preparation.mock.settledResults.some(result => result.type === 'fulfilled')).toBe(true),
        { timeout: 8_000, interval: 20 })
      expect(await journal.readNotification('replacement')).toMatchObject({ state: 'unconfirmed' })
      expect(patrols.mock.calls.filter(([id, request]) => id === goalId && request.purpose === 'advance')).toHaveLength(0)
      expect(submitted).not.toHaveBeenCalled()
      await journal.recordNotificationResult('replacement', 'not-applied')
    }
    await vi.waitFor(() => expect(submitted).toHaveBeenCalledOnce(), { timeout: 8_000, interval: 20 })
    expect(submitted.mock.calls[0]![0].agentMuxNote).toContain(planned.ticketLinks[0])
    expect(submitted.mock.calls[0]![0].agentMuxNote).toContain('amux goal collect')
    return
  }
  if (timing === 'covered after preparation') {
    await vi.waitFor(async () => expect(await journal.readNotification('already-notified')).toMatchObject({ state: 'submitted' }), { timeout: 8_000, interval: 20 })
    await vi.waitFor(() => expect(timers.mock.calls.some(([id, , delay]) => id === goalId && delay > 28_000)).toBe(true),
      { timeout: 8_000, interval: 20 })
    await vi.advanceTimersByTimeAsync(31_000)
  }
  await vi.waitFor(() => expect(submitted).toHaveBeenCalledOnce(), { timeout: 8_000, interval: 20 })
  expect(submitted.mock.calls[0]![0].agentMuxNote?.split('\n')[0]).toBe('Assign Ticket · Independent work')
  expect(submitted.mock.calls[0]![0].agentMuxNote).toContain(planned.ticketLinks[1])
  expect(submitted.mock.calls[0]![0].agentMuxNote).toContain('name an executor or open claim')
  if (timing === 'covered after preparation') {
    const { goal } = await h.call('supervisor', ['goal', 'inspect', '--goal', goalId])
    const advances = goal.patrols.filter((patrol: { purpose: string }) => patrol.purpose === 'advance')
    expect(advances).toHaveLength(2)
    expect(advances[0].attempts[0].attemptedAt).toBeUndefined()
    expect(advances[1].attempts[0].attemptedAt).toEqual(expect.any(Number))
  }
  if (timing === 'declined after independent Ticket') {
    expect(await journal.readNotification('already-notified')).toMatchObject({ state: 'unconfirmed', messageIds: ['reply'] })
    await journal.recordNotificationResult('already-notified', 'not-applied')
    await vi.waitFor(() => expect(submitted).toHaveBeenCalledTimes(2), { timeout: 8_000, interval: 20 })
    expect(submitted.mock.calls[1]![0].agentMuxNote?.split('\n')[0]).toBe('Collect report · Reported work')
    expect(submitted.mock.calls[1]![0].agentMuxNote).toContain(planned.ticketLinks[0])
    expect(submitted.mock.calls[1]![0].agentMuxNote).toContain('amux goal collect')
    const { goal } = await h.call('supervisor', ['goal', 'inspect', '--goal', goalId])
    const advances = goal.patrols.filter((patrol: { purpose: string }) => patrol.purpose === 'advance')
    expect(advances).toHaveLength(2)
    expect(advances.every((patrol: { attempts: [{ attemptedAt?: number }] }) => patrol.attempts[0].attemptedAt !== undefined)).toBe(true)
  } else {
    expect(await journal.readNotification('already-notified')).toMatchObject({ state: 'submitted', messageIds: ['reply'] })
  }
})
