import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer } from '@agentmux/core'
import { DemandStore, goalAdvancement } from '@agentmux/demand'
import { crossHostOwner, type CrossHostCleanup } from './helpers/goal-cross-host-fixture.js'
import { GoalAdvanceObserver } from '../src/goal-advance-observer.js'
import { GoalDelegationOwner } from '../src/goal-delegation-owner.js'
import { agentPromptCondition } from '../../../packages/core/src/agent-prompt-condition.js'
import { DurableAgentMuxMessageQueue } from '../../../packages/core/src/agent-global-message-queue.js'

vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>()
  return { ...actual, fork: ((path: string | URL, args: readonly string[], options: import('node:child_process').ForkOptions) =>
    actual.fork(String(path).endsWith('/control-endpoint-listener-worker.js')
      ? fileURLToPath(new URL('../../../packages/core/src/control-endpoint-listener-worker.ts', import.meta.url)) : path, args, options)) as typeof actual.fork }
})

const cleanup: CrossHostCleanup = []
afterEach(async () => { vi.useRealTimers(); for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

it('collects the original report through the CLI, retires only its unclaimed batch, and preserves peer mail across Core restart', async () => {
  const h = await crossHostOwner(cleanup, 'collected-mail', ['supervisor', 'worker'])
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
  await h.call('worker', ['agent', 'send', '--to-session', 'supervisor', '--operation-id', 'neighbor-op', '--message-id', 'neighbor', '--text', 'An independent request.'])

  const journal = new DurableAgentMuxMessageQueue(h.client().agentMessageQueuePath())
  const condition = agentPromptCondition((await h.original.store.readMetadata('supervisor'))!)
  const automatic = { agentSessionId: 'supervisor', condition, idle: { completionId: 'completion', inputByte: 0 } }
  const notice = (await journal.prepareNotification({ ...automatic, notificationId: 'first-idle' }))!
  expect(notice.messageIds).toEqual(['reply', 'neighbor'])
  const collect = { goalId, operationId: source.operationId, collection: { operationId: 'collect', replyMessageId: 'reply' } }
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

it.each(['already covered', 'covered after preparation'] as const)('advances another ready Ticket for a report %s by Inbox', async timing => {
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
    nodes: [{ id: 'reported', ...node }, { id: 'ready', ...node, title: 'Independent work', executor: null }],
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
  const notifyReport = async () => {
    const notice = (await journal.prepareNotification({ agentSessionId: 'supervisor', condition, notificationId: 'already-notified',
      turnEnd: { nativeTurnId: 'prior-turn', hookReceiptId: 'prior-hook' } }))!
    expect(notice.messageIds).toEqual(['reply'])
    await journal.recordNotificationResult(notice.notificationId, 'submitted')
  }
  if (timing === 'already covered') {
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
  const submitted = vi.spyOn(core, 'submitAgentPrompt')
  const timers = vi.spyOn(GoalAdvanceObserver.prototype as unknown as {
    scheduleAdvance(goalId: string, candidate: unknown, delay: number): void
  }, 'scheduleAdvance')
  vi.spyOn((core as unknown as { screenEvidence: { wait(): Promise<number> } }).screenEvidence, 'wait').mockResolvedValue(0)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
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
  await vi.advanceTimersByTimeAsync(31_000)
  if (timing === 'covered after preparation') {
    await vi.waitFor(async () => expect(await journal.readNotification('already-notified')).toMatchObject({ state: 'submitted' }), { timeout: 8_000, interval: 20 })
    await vi.waitFor(() => expect(timers.mock.calls.some(([id, , delay]) => id === goalId && delay > 28_000)).toBe(true),
      { timeout: 8_000, interval: 20 })
    await vi.advanceTimersByTimeAsync(31_000)
  }
  await vi.waitFor(() => expect(submitted).toHaveBeenCalledOnce(), { timeout: 8_000, interval: 20 })
  expect(submitted.mock.calls[0]![0].agentMuxNote).toContain(planned.ticketLinks[1])
  expect(submitted.mock.calls[0]![0].agentMuxNote).toContain('name an executor or open claim')
  if (timing === 'covered after preparation') {
    const { goal } = await h.call('supervisor', ['goal', 'inspect', '--goal', goalId])
    const advances = goal.patrols.filter((patrol: { purpose: string }) => patrol.purpose === 'advance')
    expect(advances).toHaveLength(2)
    expect(advances[0].attempts[0].attemptedAt).toBeUndefined()
    expect(advances[1].attempts[0].attemptedAt).toEqual(expect.any(Number))
  }
  expect(await journal.readNotification('already-notified')).toMatchObject({ state: 'submitted', messageIds: ['reply'] })
})
