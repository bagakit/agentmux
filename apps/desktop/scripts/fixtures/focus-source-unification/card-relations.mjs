/** @param {{ api: typeof import('../../../src/renderer/src/lib/api').api, useAppStore: typeof import('../../../src/renderer/src/store').useAppStore, now: number, runtimeId: string }} fixture */
export function prepareCardRelations({ api, useAppStore, now, runtimeId }) {
  /** @type {[string, string, string | null, string[], import('@agentmux/demand/goal-plan').GoalPlanNodeState, number][]} */
  const tasks = [
    ['brief', '确认发布范围', null, [], 'done', 0],
    ['release-data', '核对与发布版本对应的业务数据', 'working', ['brief'], 'ready', 1],
    ['coverage-data', '补齐缺失渠道的周报覆盖率', 'coverage', ['brief'], 'ready', 1],
    ['outliers', '定位异常并复查原始交易记录', 'working', ['release-data'], 'waiting', 2],
    ['result', '汇总独立检查结果', null, ['coverage-data', 'outliers'], 'waiting', 3],
  ]
  /** @type {import('@agentmux/demand/goal-plan').GoalPlan} */
  const plan = {
    revision: 1, alignmentRevision: 1, history: [], reviews: [],
    nodes: tasks.map(([id, title, agentSessionId, dependsOn]) => ({
      id, title, outcome: title, dependsOn, criterionIds: ['source-evidence'], check: '核对原始发布资料',
      executor: agentSessionId ? { hostId: 'local', agentSessionId } : null,
    })),
  }
  /** @type {import('@agentmux/demand/goal-plan').GoalPlanState} */
  const planState = {
    revision: 1, done: 1, total: tasks.length, next: ['release-data', 'coverage-data'],
    nodes: tasks.map(([id, , , , state, column]) => ({ id, state, column, attempts: 0, staleCriteria: [], unknown: [], attempt: null })),
  }
  const goal = {
    id: 'release-evidence', title: '完成发布质量核验与业务数据复查', description: '', status: 'in_progress', priority: 'normal',
    projectId: null, projectName: null, sessionIds: [], source: 'default-topic', createdAt: now, updatedAt: now, plan, planState,
  }
  useAppStore.setState({ demands: { [goal.id]: goal } })

  const message = (messageId, senderSessionId, recipientSessionId, replyTo = null) => ({
    messageId, senderSessionId, recipientSessionId, senderRuntimeId: runtimeId, recipientRuntimeId: runtimeId,
    threadId: 'release-evidence', replyTo,
  })
  const outgoing = message('coverage-request', 'working', 'coverage')
  const incoming = message('coverage-receipt', 'coverage', 'working', outgoing.messageId)
  const followup = message('coverage-followup', 'working', 'coverage', incoming.messageId)
  /** @type {import('@agentmux/core').AgentMuxMessageEvent[]} */
  const events = [
    { sequence: 20, kind: 'message', at: now - 9000, messages: [outgoing] },
    { sequence: 21, kind: 'message', at: now - 8000, messages: [incoming] },
    { sequence: 22, kind: 'delivery', at: now - 7000, messages: [outgoing] },
    { sequence: 23, kind: 'message', at: now - 6000, messages: [followup] },
  ]
  const reads = []
  let coordinatorReads = 0
  api.sessions.executionCoordinatorTarget = async () => {
    coordinatorReads++
    return { hostId: 'local', runtimeId }
  }
  api.sessions.messageEvents = async ({ hostId, agentSessionId }, options) => {
    reads.push({ hostId, agentSessionId, options })
    const selected = events.filter(event => event.messages.some(ref =>
      ref.senderSessionId === agentSessionId || ref.recipientSessionId === agentSessionId))
    return {
      hostId, participantSessionId: agentSessionId, afterSequence: 0, beforeSequence: null, latest: true,
      incarnation: 'original-messages', throughSequence: 23, messageId: null, broadcastOperationId: null,
      nextAfterSequence: null, nextBeforeSequence: selected.length ? 20 : null, events: selected,
    }
  }
  window.cardRelationsProof = {
    reads: () => reads,
    coordinatorReads: () => coordinatorReads,
    withIncompletePlan() {
      const pending = { ...goal, id: 'release-followup', title: '复查下一轮发布资料', planState: undefined }
      useAppStore.setState({ demands: { [goal.id]: goal, [pending.id]: pending } })
    }
  }
}
