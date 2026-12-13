import '../goals-surface/entry'
import { api } from '../../../src/renderer/src/lib/api'
import { demandResponsibilityScope } from '@agentmux/demand/responsibility'
import { flushSync } from 'react-dom'
import { useAppStore } from '../../../src/renderer/src/store'
import { updateThemeSelection } from '@agentmux/client-ui/theme'
import { fixtureEpoch } from '../../../../../test/fixture-values.mjs'
import type { GoalDecisionRequest } from '@agentmux/demand/goals'
import type { DemandRecord } from '../../../src/renderer/src/lib/global-demand-board'

const state = useAppStore.getState()
const first = Object.values(state.demands)[0]!
const actor = state.sessions.find(session => session.kind === 'agent')!.control
const request: GoalDecisionRequest = {
  id: 'decision-ownership', basis: 'review', askedAt: fixtureEpoch(1),
  askedBy: { agentSessionId: actor.agentSessionId, hostId: actor.hostId, runtimeId: 'preview' },
  question: 'Who should follow up on the remaining checks?',
  context: 'The repair is complete. Three gaps and one unverified result still need review before the Goal can close.',
  recommendedId: 'reviewer', options: [
    { id: 'reviewer', label: 'Hand off to review', consequence: 'The reviewer checks the four open items. The repair Agent waits for new work.' },
    { id: 'continue', label: 'Keep the repair Agent on it', consequence: 'The repair Agent collects the missing evidence before requesting another review.' }
  ]
}
const goal: DemandRecord = { ...first, title: 'Restore the workspace after an update', status: 'in_review',
  description: 'Keep every open Session and unsaved draft in place when the app restarts.',
  alignment: { revision: 1, summary: 'Restore the original workspace.', openQuestions: [], confirmedAt: fixtureEpoch(0, 1),
    criteria: [{ id: 'session', text: 'Sessions reconnect with their original drafts.' }] },
  supervisorSessionId: actor.agentSessionId, decisionRequests: [request] }
goal.responsibility = { scope: demandResponsibilityScope({ ...goal, supervisorSessionId: actor.agentSessionId, assigneeSessionIds: [] }),
  observedAt: goal.updatedAt, executions: [], supervisor: { agentSessionId: actor.agentSessionId,
    hostId: actor.hostId, runId: actor.run.runId, state: 'available', reason: 'Ready for review.' } }
const original = api.demands.delegation
api.demands.delegation = async (operation, input) => operation === 'goal.delegations' && input.goalId === goal.id
  ? { goalId: goal.id, goalUpdatedAt: goal.updatedAt, diskDurability: 'confirmed', delegations: [], observations: [],
    responsibility: goal.responsibility! }
  : original(operation, input)
flushSync(() => useAppStore.setState({ mainSurface: 'board', demands: { [goal.id]: goal }, selectedDemandId: goal.id }))
Object.assign(window, { referenceSurfaceFixture: {
  theme(mode: 'light' | 'dark') {
    flushSync(() => useAppStore.setState(current => ({ config: { ...current.config!, appearance: { ...current.config!.appearance, appAppearance: mode } } })))
    updateThemeSelection({ appAppearance: mode })
  },
  focus() { flushSync(() => useAppStore.setState({ mainSurface: 'agents', focusView: 'list', selectedDemandId: null })) },
  interruptReply() {
    useAppStore.setState({ answerGoalDecision: async () => { throw new Error('Could not reach the original Host.') } })
  },
  mismatchedReceipt() {
    useAppStore.setState({ answerGoalDecision: state.answerGoalDecision })
    const execute = api.goals.execute
    api.goals.execute = async input => {
      if (input.operation !== 'demand.decision') return execute(input)
      api.goals.execute = execute
      return { operation: 'demand.decision', receipt: { requestId: input.requestId,
        demandId: goal.id, decisionId: 'different-question' }, demand: goal } as never
    }
  },
  localized() {
    const localized = { ...request, id: 'review-checks', question: '修复已经提交，剩下四项检查交给谁继续？',
      context: '69 张工单都已通过，还有 3 项差距和 1 项未核实。验收前还需要补齐这些证据。',
      options: [{ id: 'reviewer', label: '交给评审者', consequence: '由评审者核对这四项。修复 Agent 保留当前会话，等有新问题再接手。' },
        { id: 'continue', label: '由修复 Agent 继续核对', consequence: '修复 Agent 先补齐证据，再请求评审。记录保存在 reports/workspace/restore-after-restart/checks-to-review.json。' },
        { id: 'wait', label: '等下次更新后再复核', consequence: '先保留现有记录。下一版安装完成后，再用实机验证这四项。' }] }
    flushSync(() => useAppStore.setState({ demands: { [goal.id]: { ...goal, decisionRequests: [localized] } } }))
  },
  answered(delivered = true) {
    const resolution = { kind: 'answer' as const, at: fixtureEpoch(2), operationId: 'save', optionId: 'reviewer', by: { kind: 'user' as const, id: 'reader' } }
    flushSync(() => useAppStore.setState({ mainSurface: 'board', selectedDemandId: goal.id, demands: {
      [goal.id]: { ...goal, decisionRequests: [{ ...request, resolution }], patrolObservations: delivered
        ? [{ operationId: 'save', state: 'delivered', reason: 'Input acknowledged.' }] : [] }
    } }))
  }
} })
