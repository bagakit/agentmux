import { goalText } from '../lib/goal-text'
import { memo, useMemo, useState } from 'react'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { Button } from '@agentmux/client-ui/components/Button'
import { agentRegionExecution, useAppStore } from '../store'
import { retainedFocusContext } from '../lib/focus-context'
import type { GoalTeamIdentity } from '../lib/goal-team'
import type { GoalAgentRole } from '../lib/goal-agent-selection'
import type { IdentityRead } from '../lib/use-collaboration-identities'
import { AgentContextContent } from './AgentContextContent'
import { AgentSessionReadingSurface } from './AgentSessionReadingSurface'

const sourceLabels = {
  get create() { return goalText('Original requester', '原请求人') },
  get discussion() { return goalText('Original discussion', '原讨论') },
  get requirements() { return goalText('Requirements discussion', '需求讨论') },
  get execution() { return goalText('Execution', '执行') },
  get continuation() { return goalText('Original continuation', '原续接记录') },
  get 'delegation-owner'() { return goalText('Delegation owner', '委派方') },
  get 'delegation-worker'() { return goalText('Delegated work', '受派工作') },
  get 'execution-progress'() { return goalText('Execution progress', '执行进展') },
  get 'execution-handoff'() { return goalText('Execution handoff', '执行交接') },
  get 'planned-executor'() { return goalText('Planned executor', '计划执行人') },
  get supervisor() { return goalText('Supervisor notice', '负责人通知') },
  get assignee() { return goalText('Executor', '执行人') },
  get related() { return goalText('Related', '相关会话') }
}
const roleNames = {
  get supervisor() { return goalText('Supervisor', '负责人') },
  get assignees() { return goalText('Executor', '执行人') },
  get related() { return goalText('Related', '相关会话') }
}
export const goalTeamSourceLabels = (identity: GoalTeamIdentity) => [...new Set(identity.roles.flatMap(role =>
  role === 'supervisor' && identity.currentSupervisor ? [] : [sourceLabels[role]]))]

/** Known retained identity content has no current control. Reading is an exact
 * original-source action; a missing Run never creates a substitute Session. */
export const GoalTeamReference = memo(function GoalTeamReference({ identity, read, roles, onRetry }: {
  identity: GoalTeamIdentity; read: IdentityRead | undefined
  roles: readonly GoalAgentRole[]; onRetry(): void
}) {
  const source = read?.source, { subject } = identity
  const originalName = useAppStore(state => {
    const location = source?.history?.creation?.spatialIntent
    return location && agentRegionExecution({ tabId: location.tabId, regionId: location.regionId, agentSessionId: subject.agentSessionId })?.hostId === subject.hostId
      ? state.agentNames[subject.agentSessionId] : undefined
  })
  const name = originalName ?? (source?.history?.providerId ? goalText(`${agentProviderLabel(source.history.providerId)} session`, `${agentProviderLabel(source.history.providerId)} 会话`) : goalText('Original Agent reference', '原 Agent 引用'))
  const context = useMemo(() => source ? retainedFocusContext(source, name) : undefined, [source, name])
  const [reading, setReading] = useState<HTMLElement | null>(null)
  return <div className="goal-team__retained" data-goal-team-identity={JSON.stringify([subject.hostId, subject.agentSessionId])}>
    <div className="goal-team__roles">{roles.length ? roles.map(role => <span key={role} data-goal-team-role={role}>{roleNames[role]}</span>)
      : goalTeamSourceLabels(identity).map(label => <span key={label}>{label}</span>)}</div>
    {context ? <div className="goal-team__retained-content"><AgentContextContent context={context} presentation="card" /></div>
      : <div><strong>{name}</strong><p className="goals-caption">{read?.loading ? goalText('Reading its original identity…', '正在读取原身份…') : goalText('Original metadata is not yet confirmed.', '原始元数据待确认。')}</p></div>}
    <p className="goal-team__source" title={`${subject.hostId}${source?.history?.workspacePath ? ` · ${source.history.workspacePath}` : ''}`}>{subject.hostId}{source?.history?.workspacePath ? ` · ${source.history.workspacePath}` : ''}</p>
    <div className="goal-team__reference-actions">
      {source?.history && source.state !== 'deleted' ? <Button type="button" onClick={event => setReading(event.currentTarget)}>{goalText('Read original conversation', '查看原对话')}</Button> : null}
      <details className="goal-team__identity-details"><summary>{goalText('Reference details', '引用详情')}</summary><dl>
        <div><dt>{goalText('Session', '会话')}</dt><dd><code>{subject.agentSessionId}</code></dd></div><div><dt>{goalText('Host', '主机')}</dt><dd>{subject.hostId}</dd></div>
        {source?.history ? <><div><dt>{goalText('Agent configuration', 'Agent 配置')}</dt><dd>{source.history.executorId}</dd></div>
          <div><dt>{goalText('Original workspace', '原工作区')}</dt><dd>{source.history.workspacePath}</dd></div>
          {source.history.nativeHandle ? <div><dt>{goalText('Native conversation', '原生对话')}</dt><dd><code>{source.history.nativeHandle.sessionId}</code></dd></div> : null}</> : null}
      </dl></details>
    </div>
    {read?.issue ? <div className="goals-service" role="status"><span>{read.issue}</span><Button type="button" onClick={onRetry}>{goalText('Read original identity again', '重新读取原身份')}</Button></div> : null}
    {reading ? <AgentSessionReadingSurface source={subject} label={name} returnTrigger={reading} onClose={() => setReading(null)} /> : null}
  </div>
})
