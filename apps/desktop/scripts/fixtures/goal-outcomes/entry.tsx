import '../goals-surface/entry'
import { flushSync } from 'react-dom'
import { updateThemeSelection } from '@agentmux/client-ui/theme'
import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import type { DemandRecord } from '../../../src/renderer/src/lib/global-demand-board'
import { goalDiscussionRequestKey } from '../../../src/renderer/src/lib/goal-discussion-request'

const original = useAppStore.getState()
const agent = original.sessions.find(session => session.kind === 'agent')!
function member(id: string, label: string, exited: boolean) {
  return { ...agent, id, hostId: 'local', label, control: { kind: 'agent' as const, hostId: 'local', agentSessionId: id, run: { runId: id + '-run' } },
    status: { ...agent.status, state: exited ? 'exited' as const : 'working' as const }, processState: exited ? 'exited' as const : 'running' as const }
}
function scene(mode: string, theme: 'light' | 'dark', chinese: boolean) {
  const owner = member('original-owner', 'Riley', true)
  const verifier = member('original-reviewer', 'Morgan', mode === 'handoff')
  const title = chinese ? '整理项目迁移指南' : 'Publish the project migration guide'
  const summary = chinese ? '让新成员能按步骤迁移项目、核对结果，并在需要时回退。' : 'Help new team members migrate, check their data and roll back safely.'
  const previous = chinese ? '已交付初稿和试跑记录。旧版笔记见 docs/previous/migration-notes.md。' : 'First draft and trial log delivered. Earlier notes at docs/previous/migration-notes.md.'
  const now = Date.now()
  const renew = mode === 'renew'
  const accepted = mode === 'accepted'
  const reporting = accepted || mode === 'review'
  const goal: DemandRecord = { id: 'read-outcome-' + mode + theme, title, source: 'session', priority: 'normal', projectName: 'Atlas', projectId: 'atlas',
    supervisorSessionId: owner.id, assigneeSessionIds: [owner.id], sessionIds: [owner.id, verifier.id], createdAt: now, updatedAt: now, workRound: 2,
    description: [summary, ...Array.from({ length: 6 }, (_, i) => (i + 1) + '. ' + summary), previous].join('\n\n'),
    activities: [{ id: 'previous', kind: 'closure', message: previous, actorId: owner.id, createdAt: now },
      { id: 'confirmed', kind: 'goal-confirmed', message: summary, actorId: null, createdAt: now }],
    alignment: { summary, criteria: [{ id: 'guide', text: summary }], openQuestions: [], revision: 2, confirmedAt: now },
    status: accepted || renew ? 'done' : reporting ? 'in_review' : 'in_progress',
    responsibility: { scope: 'scope', observedAt: now, supervisor: { agentSessionId: owner.id, runId: owner.control.run.runId, hostId: 'local', state: 'ended', reason: 'The original run ended.' }, executions: [] },
    closureBasis: 'basis',
    ...(reporting ? { grounding: { alignmentRevision: 2, submissionId: 'current-report', acceptedAt: accepted ? now : null,
      summary: chinese ? '迁移与回退演练通过，指南已更新。' : 'Migration and rollback passed. The revised guide is ready.',
      checks: [{ criterionId: 'guide', outcome: 'met', note: 'Reproduced on the sample project.', evidence: ['https://example.invalid/migration-guide'] }] } }
      : renew ? {} : { closeoutHandoff: { operationId: 'verify', basis: 'basis', hostId: 'local', agentSessionId: verifier.id, delivery: mode === 'busy' ? 'confirmed' : 'unconfirmed' } }) }
  Object.defineProperty(navigator, 'language', { configurable: true, value: chinese ? 'zh-CN' : 'en-US' })
  Object.assign(api.goals, { execute: async ({ operation }: { operation: string }) => {
    if (operation !== 'demand.show') throw new Error('Read-only preview')
    return { operation, demand: { ...goal, executorId: null, plannedStartAt: null, targetAt: null, parentDemandId: null,
      decisions: [], tags: [], participations: [] }, goalContinuations: [] }
  } })
  Object.assign(api.sessions, { creation: async () => verifier.control, refresh: async () => verifier })
  Object.assign(api.demands, { delegation: async () => ({ goalId: goal.id, goalUpdatedAt: now, responsibility: goal.responsibility, delegations: [], observations: [] }) })
  flushSync(() => useAppStore.setState({ config: { ...original.config!, appearance: { ...original.config!.appearance, appAppearance: theme } },
    mainSurface: 'board', demands: { [goal.id]: goal }, selectedDemandId: goal.id, sessions: [owner, verifier],
    agentNames: { [owner.id]: owner.label, [verifier.id]: verifier.label },
    goalDiscussionRequests: renew ? { [goalDiscussionRequestKey(goal.id, 'closeout')]: {
      goalId: goal.id, mode: 'closeout', requestId: 'earlier-request', expectedCloseoutBasis: 'earlier-scope'
    } } : reporting ? {} : { [goalDiscussionRequestKey(goal.id, 'grounding')]: { goalId: goal.id, mode: 'grounding', requestId: 'separate-check' } } }))
  updateThemeSelection({ appAppearance: theme })
  document.querySelector('.goals-detail')?.scrollTo(0, 0)
}
Object.assign(window, { referenceSurfaceFixture: { scene } })
scene('handoff', 'dark', true)
