export const crossHostMutations = {
  'lose-delegation-reading-source': {
    path: 'apps/host/src/goal-delegation-owner.ts',
    anchor: 'goalId: input.goalId, sourceMessageId: intent.sourceMessageId\n            })',
    replacement: "goalId: input.goalId, sourceMessageId: 'unrelated-source'\n            })",
    test: 'takes a remote worker'
  },
  'serialize-goal-report-as-body': {
    path: 'packages/core/src/goal-delegation-source.ts',
    anchor: "return renderAmuxProtocol('goal-task', 'delegation-report', { summary: report.grounding.summary, work: ticketLink ?? `Goal ${goalId}`,\n    delegation: operationId, reply: report.replyMessageId })",
    replacement: 'return JSON.stringify(goalReportApplication(goalId, operationId, report))',
    test: 'delivers a readable local Goal report'
  },
  'reformat-retained-goal-report': {
    path: 'apps/host/src/goal-source-report.ts',
    anchor: 'text: retained?.envelope.body ?? formatGoalDelegationReportMessage',
    replacement: 'text: formatGoalDelegationReportMessage',
    test: 'returns the exact retained wire'
  },
  'require-signature-for-local-reply': {
    path: 'packages/core/src/client.ts',
    anchor: 'if (source.provenance || original.senderRuntimeId !== undefined || original.recipientRuntimeId !== undefined)',
    replacement: 'if (true)',
    test: 'the same-Core CLI saves an original-source reply'
  },
  'goal-rebuilds-local-reply-route': {
    path: 'apps/host/src/goal-delegation-owner.ts',
    anchor: "if (saved.hostId === 'local' && delegationWorkerHostId(saved) === 'local') {",
    replacement: 'if (false) {',
    test: 'the local Goal owner validates both original Core recovery chains'
  },
  signature: {
    path: 'packages/core/src/agent-creation-authority.ts',
    anchor: "if (bytes.toString('base64url') !== signature || !verify(null, Buffer.from(JSON.stringify(payload)), publicKey(trust.publicKey).key, bytes)) failure('The original message source signature is invalid.', 'AGENT_MESSAGE_AUTHORITY_INVALID')",
    replacement: "if (false) failure('The original message source signature is invalid.', 'AGENT_MESSAGE_AUTHORITY_INVALID')",
    test: 'requires message-purpose'
  },
  'remote-report-owner': {
    path: 'apps/host/src/goal-delegation-owner.ts',
    anchor: 'if (source.provenance || source.envelope.senderRuntimeId !== undefined || source.envelope.recipientRuntimeId !== undefined)',
    replacement: 'if (false)',
    test: 'takes a remote worker'
  },
  'signed-pull': {
    path: 'apps/host/src/goal-delegation-owner.ts',
    anchor: 'if (delegationWorkerHostId(saved) !== saved.hostId) {',
    replacement: 'if (false) {',
    test: 'takes a remote worker'
  },
  'plan-dependency': {
    path: 'packages/demand/src/goal-plan.ts',
    anchor: "else state = node.dependsOn.every(dependency => stateOf(byId.get(dependency)!) === 'done') ? 'ready' : 'waiting'",
    replacement: "else state = 'ready'",
    test: 'takes a remote worker'
  },
  'worker-handoff-guidance': {
    path: 'packages/core/src/agentmux.ts',
    anchor: "method === 'goal.report' ? goalReportGuidance(result as GoalReportResult, invocation.params as GoalDelegationParamsMap['goal.report'])",
    replacement: "method === 'goal.report' ? undefined",
    test: 'retains the original report through current Supervisor collection'
  },
  'retired-local-reply': {
    path: 'packages/core/src/client.ts',
    anchor: 'if (!retired) return false\n    const author = await this.currentStoredAgentSession(input.caller.agentSessionId)',
    replacement: 'if (true) return false\n    const author = await this.currentStoredAgentSession(input.caller.agentSessionId)',
    test: 'retired original Supervisor'
  },
  'desktop-closeout-proof': {
    path: 'apps/host/src/goal-worker-closeout.ts',
    anchor: 'const readDesktop = () => options.desktopOccupation?.(input.agentSessionId, input.runId, context)',
    replacement: "const readDesktop = () => 'clear'",
    test: 'collection with active original Supervisor unmounted'
  },
  'current-closeout-attempt': {
    path: 'apps/host/src/goal-worker-closeout.ts',
    anchor: "current?.attempt?.delegationOperationId !== attempt.operationId ||\n          (current.state !== 'review' && current.state !== 'done') ||",
    replacement: 'goal?.delegations?.filter(item => item.planNodeId === attempt.planNodeId).at(-1) !== attempt ||',
    test: 'reassignment after collection'
  },
  'closeout-input-admission': {
    path: 'packages/core/src/agent-global-message-queue.ts',
    anchor: 'if (directMessage || this.pendingNotification(agentSessionId, sourceMessageId)) throw new AgentMuxError(',
    replacement: 'if (false) throw new AgentMuxError(',
    test: 'input saved during final Desktop check'
  },
  'desktop-closeout-admission': {
    path: 'apps/host/src/goal-worker-closeout.ts',
    anchor: "const desktop = await options.desktopOccupation?.(input.agentSessionId, input.runId, desktopContext, { action: 'admit', operationId: input.operationId })",
    replacement: "const desktop = 'clear'",
    test: 'Desktop draft before admission'
  },
  'supervisor-closeout-authority': {
    path: 'apps/host/src/goal-worker-closeout.ts',
    anchor: 'if (!goal || !authorized || !attempt ||',
    replacement: 'if (!goal || !attempt ||',
    test: 'with explicit Supervisor stop$'
  },
  'saved-collection-reopens-communication': {
    path: 'apps/host/src/goal-delegation-owner.ts',
    anchor: 'if (saved.collection) {',
    replacement: 'if (false) {',
    test: 'read saved receipts without Core messaging'
  }
}
