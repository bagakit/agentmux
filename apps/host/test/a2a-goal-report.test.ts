import { afterEach, expect, it, vi } from 'vitest'
import { crossHostOwner, type CrossHostCleanup } from './helpers/goal-cross-host-fixture.js'

const cleanup: CrossHostCleanup = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

type Host = Awaited<ReturnType<typeof crossHostOwner>>
async function delegate(owner: Host, workerHostId = 'local') {
  const goalId = (await owner.call('supervisor', ['goal', 'create', '--title', 'Review the refresh result', '--status', 'in_progress',
    '--session', 'supervisor', '--assignees', JSON.stringify(['supervisor', 'worker']),
    '--supervisor', 'supervisor', '--risk', 'low', '--confirm', 'user', '--operation-id', 'create-refresh-goal'])).goal.id
  const alignment = { summary: 'Verify the independent refresh.', criteria: [{ id: 'refresh', text: 'The refresh preserves input.' }], openQuestions: [] }
  const updated = await owner.call(null, ['goal', 'update', '--goal', goalId, '--alignment', JSON.stringify(alignment)])
  const alignmentRevision = updated.goal.alignment.revision
  const intent = { operationId: 'delegation', sourceMessageId: 'original-task', hostId: 'local', workerHostId, ownerAgentSessionId: 'supervisor', workerAgentSessionId: 'worker',
    ownerRunId: 'run-supervisor', workerRunId: 'run-worker', threadId: 'original-thread', text: 'Verify the refresh preserves input.', alignmentRevision, criterionIds: ['refresh'] }
  const report = { operationId: 'original-report', replyMessageId: 'original-reply', authorAgentSessionId: 'worker', grounding: { alignmentRevision,
    summary: '刷新后，原输入和阅读位置仍可恢复。', checks: [{ criterionId: 'refresh', outcome: 'met', evidence: ['evidence/refresh.log'], note: 'Observed the same input.' }] } }
  return { goalId, intent, report }
}

function reportApplication(task: Awaited<ReturnType<typeof delegate>>) {
  return { schema: 'agentmux.goal-report.v1', data: { goalId: task.goalId, delegationOperationId: task.intent.operationId, report: task.report } }
}

it('delivers a readable local Goal report through the public CLI and collects its structured evidence', async () => {
  const h = await crossHostOwner(cleanup, 'readable-report', ['supervisor', 'worker'])
  const { goalId, intent, report } = await delegate(h)
  await h.call('supervisor', ['goal', 'delegate', '--input', '-'], { goalId, intent })
  await h.call('worker', ['goal', 'report', '--input', '-'], { goalId, operationId: intent.operationId, report })
  const original = await h.call('supervisor', ['message', 'read', '--host', 'local', '--message-id', report.replyMessageId])
  expect(original.message.envelope.body).toBe(`${report.grounding.summary}\n\nReview the original results and evidence for Goal ${goalId}. Use amux goal collect for delegation delegation and reply original-reply.`)
  expect(original.message.envelope.application).toEqual(reportApplication({ goalId, intent, report }))
  const collected = await h.call('supervisor', ['goal', 'collect', '--input', '-'], { goalId, operationId: intent.operationId,
    collection: { operationId: 'collect-original-report', replyMessageId: report.replyMessageId } })
  expect(collected.delegations[0]).toMatchObject({ report, collection: { replyMessageId: report.replyMessageId } })
})

it('will not collect report evidence supplied only by new message prose', async () => {
  const h = await crossHostOwner(cleanup, 'untyped-report', ['supervisor', 'worker'])
  const { goalId, intent, report } = await delegate(h)
  await h.call('supervisor', ['goal', 'delegate', '--input', '-'], { goalId, intent })
  await h.call('worker', ['agent', 'send', '--reply-source', intent.sourceMessageId, '--message-id', report.replyMessageId,
    '--operation-id', report.operationId, '--text', report.grounding.summary])
  const refused = await h.cli('supervisor', ['goal', 'collect', '--input', '-'], { goalId, operationId: intent.operationId,
    collection: { operationId: 'collect-original-report', replyMessageId: report.replyMessageId } })
  expect(refused.code).toBe(1)
  expect(refused.stderr).toContain('The original reply has no structured Goal report')
  const original = await h.call('supervisor', ['message', 'read', '--host', 'local', '--message-id', report.replyMessageId])
  expect(original.message.envelope.body).toBe(report.grounding.summary)
})

it('returns the exact retained wire when a remote worker retries a signed Goal report from the earlier formatter', async () => {
  const owner = await crossHostOwner(cleanup, 'legacy-a', ['supervisor'])
  const worker = await crossHostOwner(cleanup, 'legacy-b', ['worker'])
  for (const [source, target] of [[owner, worker], [worker, owner]] as const) {
    const a = await source.client().agentMessageAuthority(), b = await target.client().agentMessageAuthority()
    await target.client().trustMessageSource({ sourceRuntimeId: a.runtimeId, publicKey: a.publicKey,
      targetRuntimeId: b.runtimeId, targetKeyFingerprint: b.fingerprint }, { kind: 'user', id: 'test-person' })
  }
  owner.routes([{ hostId: 'worker-host', client: worker.reader }])
  const task = await delegate(owner, 'worker-host'), { goalId, intent, report } = task
  await owner.call('supervisor', ['goal', 'delegate', '--input', '-'], { goalId, intent })
  const application = reportApplication(task)
  const originalBody = JSON.stringify({ schema: application.schema, ...application.data })
  const retained = await worker.rpc.call('agent.send', { target: { kind: 'reply', sourceMessageId: intent.sourceMessageId },
    operationId: report.operationId, messageId: report.replyMessageId, text: originalBody, sourceChannel: 'api', application },
  { credentials: { agentSessionId: 'worker', capability: worker.original.capability } })
  const retry = await worker.call('worker', ['goal', 'report', '--input', '-'], { goalId, operationId: intent.operationId, sourceMessageId: intent.sourceMessageId, report })
  expect(retry.submission.envelope).toEqual(retained.envelope)
  expect(retry.submission.provenance).toEqual(retained.provenance)
  expect(retry.submission.sequence).toBe(retained.sequence)
  const collected = await owner.call('supervisor', ['goal', 'collect', '--input', '-'], { goalId, operationId: intent.operationId,
    collection: { operationId: 'collect-retained-report', replyMessageId: report.replyMessageId } })
  expect(collected.delegations[0]).toMatchObject({ report, collection: { replyMessageId: report.replyMessageId } })
})
