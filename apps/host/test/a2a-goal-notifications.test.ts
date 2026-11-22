import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { crossHostOwner, type CrossHostCleanup } from './helpers/goal-cross-host-fixture.js'
import { agentPromptCondition } from '../../../packages/core/src/agent-prompt-condition.js'
import { DurableAgentMuxMessageQueue } from '../../../packages/core/src/agent-global-message-queue.js'

vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>()
  return { ...actual, fork: ((path: string | URL, args: readonly string[], options: import('node:child_process').ForkOptions) =>
    actual.fork(String(path).endsWith('/control-endpoint-listener-worker.js')
      ? fileURLToPath(new URL('../../../packages/core/src/control-endpoint-listener-worker.ts', import.meta.url)) : path, args, options)) as typeof actual.fork }
})

const cleanup: CrossHostCleanup = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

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
