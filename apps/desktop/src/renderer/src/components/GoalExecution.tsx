import { goalText } from '../lib/goal-text'
import { Button } from '@agentmux/client-ui/components/Button'
import { GoalContinuationControl } from './GoalContinuationControl'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { memo, useCallback, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '../store'
import type { DemandProjection } from '../lib/global-demand-board'
import { goalCreationDraftKey, type GoalAgentRole } from '../lib/goal-agent-selection'
import { createFirstPromptSelector } from '../lib/session-presentation'
import { createGoalTeamSelector, goalTeamIdentities, type GoalTeamActor } from '../lib/goal-team'
import { useCollaborationIdentities } from '../lib/use-collaboration-identities'
import { agentContextForSession } from '../lib/focus-context'
import { agentDisplayName, topicIdForSession, workspaceForSession } from '../lib/workbench-tabs'
import { scratchTopicsForConfig } from '../lib/scratch-topic-snapshots'
import { AgentTopologySummary } from './AgentTopologySummary'
import { GoalAgentPicker, type GoalRelationSave } from './GoalAgentPicker'
import { FocusContextCardBody } from './FocusContextCardBody'
import { GoalTeamReference, goalTeamSourceLabels } from './GoalTeamReference'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { requestAgentConversationFloatingOpen } from '../lib/pmo-teams-topic-floating'
import { compactReferenceId } from '@agentmux/client-ui/display-name'
import '../styles/goal-team.css'

const ThemeActionChooseAssigneeIcon = semanticIconComponent('action.choose-assignee')
const ThemeObjectAgentIcon = semanticIconComponent('object.agent')
const roleNames = {
  get supervisor() { return goalText('Supervisor', '负责人') },
  get assignees() { return goalText('Assignee', '执行人') },
  get related() { return goalText('Related', '关联会话') }
}


/** The full Agent directory and topology mount only in their explicit editors. */
export function GoalExecution({ demand, onUpdate, onChooseSupervisor }: { demand: DemandProjection; onUpdate: GoalRelationSave; onChooseSupervisor?: () => void }) {
  const active = useWorkbenchPresentationActive()
  const [role, setRole] = useState<GoalAgentRole | null>(null), [arrangementOpen, setArrangementOpen] = useState(false)
  function chooseRole(next: GoalAgentRole) {
    if (next === 'supervisor' && onChooseSupervisor) onChooseSupervisor()
    else setRole(next)
  }
  const [issue, setIssue] = useState<string | null>(null)
  const refs = useMemo(() => goalTeamIdentities(demand), [demand.id, demand.participations, demand.dispatches, demand.delegations,
    demand.progressUpdates, demand.plan, demand.creationOrigin, demand.supervisorSessionId])
  const membership = JSON.stringify([demand.supervisorSessionId, demand.assigneeSessionIds, demand.sessionIds, demand.participations])
  const select = useMemo(() => createGoalTeamSelector(demand, refs), [membership, refs])
  const team = useAppStore(select)
  const known = useMemo(() => new Map(team.actors.map(actor => [actor.key, refs.agents.get(actor.key)!])), [team.actors, refs])
  const hosts = useAppStore(state => state.config?.hosts)
  const owner = useMemo(() => ({ goalId: demand.id, hosts }), [demand.id, hosts])
  const { reads, retry } = useCollaborationIdentities(refs.agents, refs.wanted, known, active, owner)
  const creationDrafts = useAppStore(useShallow(state => (['assignees', 'related'] as const).filter(role => state.goalAgentCreationDrafts[goalCreationDraftKey(demand.id, role)] !== undefined)))
  async function recommend(id: string) {
    setIssue(null)
    try { if (!await onUpdate({ assigneeSessionIds: [...new Set([...demand.assigneeSessionIds ?? [], id])], supervisorSessionId: id }, demand.updatedAt)) setIssue(goalText('Supervisor is not saved. The original selection and Agent remain available.', '未能保存负责人，原选择和原 Agent 仍可用。')) }
    catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
  }
  return <section className="goal-collaboration goal-team" aria-label={goalText('Goal collaboration', '目标协作')}>
    <header className="goal-team__heading"><h2>{goalText('Team', '团队')}</h2><details className="goal-team__edit"><summary>{goalText('Edit relationships', '编辑关系')}</summary><div className="goal-team__editors">
      {!onChooseSupervisor ? <Button type="button" onClick={() => chooseRole('supervisor')} aria-label={goalText('Choose Goal Supervisor', '选择目标负责人')}>{goalText('Supervisor', '负责人')}</Button> : null}
      <Button type="button" onClick={() => setRole('assignees')} aria-label={goalText('Choose Goal assignees', '选择目标执行人')}><ThemeActionChooseAssigneeIcon size={12} />{goalText('Assignees', '执行人')}</Button>
      <Button type="button" onClick={() => setRole('related')} aria-label={goalText('Choose related Goal sessions', '选择目标关联会话')}>{goalText('Related', '关联会话')}</Button>
    </div></details></header>
    <div className="goal-team__actors">{team.groups.map(group => {
      const unresolved = group.identities.length === 0
      const roles = group.unconfirmedRoles.map(role => <span key={role} data-goal-team-role={role} data-role-host="unconfirmed">{roleNames[role]}</span>)
      const review = group.unconfirmedRoles.length ? <Button type="button" onClick={() => chooseRole(group.unconfirmedRoles[0]!)}>{goalText('Review relationship', '核对关系')}</Button> : null
      return <div className="goal-team__group" key={group.id} data-goal-team-reference={group.id}>
        {group.actors.map(actor => <GoalTeamActorCard key={actor.key} actor={actor} onRecommend={recommend} />)}
        {group.identities.filter(identity => !group.actors.some(actor => actor.key === JSON.stringify([identity.subject.hostId, identity.subject.agentSessionId]))).map(identity => {
          const key = JSON.stringify([identity.subject.hostId, identity.subject.agentSessionId])
          return <GoalTeamReference key={key} identity={identity} read={reads.get(key)} roles={identity.currentSupervisor ? ['supervisor'] : []} onRetry={() => retry(key)} />
        })}
        {unresolved ? <div className="goal-team__unresolved" data-goal-team-unconfirmed={group.id}>
          <ThemeObjectAgentIcon size={14} aria-hidden="true" />
          <div><strong>{group.reference ? compactReferenceId(group.reference.execution.agentSessionId) : group.legacySessionId ? goalText(`Session ${compactReferenceId(group.legacySessionId)}`, `会话 ${compactReferenceId(group.legacySessionId)}`) : goalText('Agent reference', 'Agent 引用')}</strong>
            <div className="goal-team__relationship">{roles}<span>{group.reference ? goalText('Current execution not observed', '当前执行情况未确认') : goalText('Host is not confirmed', '主机未确认')}</span></div>
            <div className="goal-team__reference-actions">{review}
              <details className="goal-team__identity-details"><summary>{goalText('Original reference', '原始引用')}</summary>
                {group.reference ? <><p>{goalText('Runtime', '运行环境')} {compactReferenceId(group.reference.execution.runtimeId)} {goalText('· Space', '· 空间')} {compactReferenceId(group.reference.source.spaceId)}</p><code>{JSON.stringify(group.reference)}</code></> : <code>{group.legacySessionId}</code>}
              </details>
            </div>
          </div>
        </div> : review ? <div className="goal-team__unqualified-roles">
          <div className="goal-team__relationship">{roles}<span>{group.reference ? goalText('Current execution not observed', '当前执行情况未确认') : goalText('Host not confirmed', '主机未确认')}</span></div>{review}
        </div> : null}
      </div>
    })}</div>
    {!team.groups.length ? <p className="goals-caption">{goalText('No Agents assigned yet. Use Edit relationships to choose them.', '还没有分配 Agent。点击“编辑关系”即可选择。')}</p> : null}
    {!demand.supervisorSessionId && demand.creationOrigin?.supervisorDefaultPending ? <p className="goals-condition">{goalText('The original requester is not yet confirmed. You can choose a Supervisor explicitly.', '尚未确认原发起人。你可以直接选择负责人。')}</p> : null}
    {creationDrafts.map(role => <p key={role} className="goals-service" role="status">{goalText('Original Agent creation retained.', '已保留原 Agent 创建请求。')}<Button type="button" onClick={() => setRole(role)}>{goalText('Check creation and relationship', '核对创建情况和关系')}</Button></p>)}
    {issue ? <p className="goals-service" role="status">{issue}</p> : null}
    {!onChooseSupervisor ? <GoalContinuationControl demand={demand} active={active} onChooseSupervisor={() => setRole('supervisor')} /> : null}
    {demand.sessionIds.length ? <details className="goals-topology" onToggle={event => { if (event.target === event.currentTarget) setArrangementOpen(event.currentTarget.open) }}><summary>{goalText('Arrangement', '会话布局')}</summary>{arrangementOpen ? <GoalArrangement sessionIds={team.groups.filter(group => group.roles.includes('related')).flatMap(group => group.actors.map(actor => actor.session.id))} /> : null}</details> : null}
    {role ? <GoalAgentPicker key={`${demand.id}:${role}`} demand={demand} role={role} onSave={onUpdate} onClose={() => setRole(null)} /> : null}
  </section>
}
const GoalTeamActorCard = memo(function GoalTeamActorCard({ actor, onRecommend }: { actor: GoalTeamActor; onRecommend(id: string): Promise<void> }) {
  const { session } = actor
  const name = useAppStore(state => state.agentNames[session.id])
  const firstPrompt = useAppStore(useMemo(() => createFirstPromptSelector(session.id), [session.id]))
  const scope = useAppStore(useShallow(state => ({ config: state.config, topics: state.scratchTopicSnapshots })))
  const context = useMemo(() => {
    const topics = scratchTopicsForConfig(scope.config, scope.topics), workspace = workspaceForSession(scope.config, session, topics)
    return { ...agentContextForSession(session, undefined, name, workspace, topicIdForSession(scope.config, session, topics)),
      name: agentDisplayName({ userName: name, firstPrompt, fallbackLabel: session.label, providerLabel: session.providerId }), recap: undefined }
  }, [session, name, firstPrompt, scope])
  const open = useCallback(() => { requestAgentConversationFloatingOpen(session.control.agentSessionId, session.control.hostId) }, [session.control.agentSessionId, session.control.hostId])
  return <div className="goal-team__actor" data-goal-team-actor={actor.key}>
    <div className="goal-team__roles">{actor.roles.length ? actor.roles.map(role => <span key={role} data-goal-team-role={role}>{roleNames[role]}</span>) : goalTeamSourceLabels(actor.identity).map(label => <span key={label}>{label}</span>)}</div>
    <FocusContextCardBody context={context} selected={false} onSelect={open} />
    <p className="goal-team__context">{context.workspaceName} · {session.control.hostId}</p>
    {actor.recommended ? <Button type="button" className="goal-team__recommend" aria-label={goalText(`Assign ${context.name} as Supervisor`, `将 ${context.name} 设为负责人`)} onClick={() => void onRecommend(session.control.agentSessionId)}>{goalText('Assign as Supervisor', '设为负责人')}</Button> : null}
  </div>
})
function GoalArrangement({ sessionIds }: { sessionIds: string[] }) {
  const config = useAppStore(state => state.config), tabs = useAppStore(state => state.tabs), sessions = useAppStore(state => state.sessions)
  return <AgentTopologySummary sessionIds={sessionIds} sessions={sessions} tabs={tabs} config={config} />
}
