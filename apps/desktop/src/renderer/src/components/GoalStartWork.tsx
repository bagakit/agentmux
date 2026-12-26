import { goalText } from '../lib/goal-text'
import { compactReferenceId } from '@agentmux/client-ui/display-name'
import type { GoalResponsibilityRow } from '@agentmux/core/goal-responsibility'
import { demandAgentReferenceLabel, type DemandAgentReference } from '@agentmux/demand/relations'
import { Button } from '@agentmux/client-ui/components/Button'
import type { GoalNextStepSource } from '../lib/goal-presentation'
import { GoalExecutionResponsibility } from './GoalResponsibilitySummary'
import { GoalRequestReader } from './GoalRequestReader'
import { GoalEvidence } from './GoalEvidence'
import type { GoalStartRow } from '../lib/goal-start-presentation'
import { GoalContinuationAgent } from './GoalContinuationControl'

/** Shares the Goal's original observation, navigation and result review; never invents an A2A report. */
export function GoalStartWork({ rows, supervisorSessionId, active, openAgent, review, responsibilities, focus, primary, embedded = false }: {
  responsibilities?: ReadonlyMap<string, GoalResponsibilityRow> | undefined; focus?: GoalNextStepSource | undefined; primary?: boolean; embedded?: boolean;
  rows: GoalStartRow[]; supervisorSessionId: DemandAgentReference | null | undefined; active: boolean
  openAgent: (sessionId: string, hostId?: string) => Promise<void>; review: () => Promise<void>
}) {
  function reminderLabel(state: 'prepared' | 'unknown' | 'confirmed') {
    if (state === 'confirmed') return goalText('Supervisor reminder confirmed.', '已确认负责人收到提醒。')
    return state === 'prepared' ? goalText('Supervisor reminder prepared.', '已准备好给负责人的提醒。')
      : goalText('Supervisor reminder unknown.', '尚未确认负责人是否收到提醒。')
  }
  return rows.map(({ start, observation, next, issue }) => <article className="goal-delegation__item" key={start.operationId} tabIndex={-1} aria-label={next} data-goal-work-operation={start.operationId} data-goal-work-kind="start">
    <strong data-goal-current-conclusion={focus?.kind === 'start' && focus.operationId === start.operationId ? true : undefined} data-goal-current-source={focus?.kind === 'start' && focus.operationId === start.operationId ? 'start' : undefined}>{next}</strong>
    <p className="goal-delegation__identity">{goalText('Agent', '执行人')} <span>{'target' in start ? <strong title={demandAgentReferenceLabel(start.target)}>{compactReferenceId(start.target.execution.agentSessionId)} {goalText('· Runtime', '· 运行环境')} {compactReferenceId(start.target.execution.runtimeId)}</strong> : <GoalContinuationAgent agentSessionId={start.agentSessionId} hostId={start.hostId} active={active} size={14} />}</span>{!embedded ? <> {goalText('· Follow-up', '· 跟进人')} {supervisorSessionId
      ? <span>{typeof supervisorSessionId === 'string' ? <GoalContinuationAgent agentSessionId={supervisorSessionId} active={active} size={14} /> : <strong title={demandAgentReferenceLabel(supervisorSessionId)}>{compactReferenceId(supervisorSessionId.execution.agentSessionId)} @ {compactReferenceId(supervisorSessionId.execution.runtimeId)}</strong>}</span> : goalText('needs an assigned Supervisor', '待指定负责人')}</> : null}</p>
    <GoalExecutionResponsibility row={responsibilities?.get(`start:${start.operationId}`)} />
    {issue && issue !== responsibilities?.get(`start:${start.operationId}`)?.reason && (observation?.attention?.state === 'confirmed' || issue !== observation?.attention?.reason) ? <p className="goals-service" role="status">{issue}</p> : null}
    {embedded && observation?.input.state !== 'confirmed' && (!responsibilities?.get(`start:${start.operationId}`) || responsibilities.get(`start:${start.operationId}`)?.binding === 'confirmed') ? <p className="goals-caption">{goalText('Original input unconfirmed', '原输入未确认')}</p> : null}
    {observation?.goalResult ? <p className={embedded ? 'goals-caption' : 'goals-service'}>{goalText('Goal-level results are available. Their association with this Start is unknown.', '目标已有成果，尚不确定是否来自这次任务。')}</p> : null}
    {embedded && observation?.attention ? <p className="goals-caption">{observation.attention.state === 'confirmed' ? goalText('Supervisor reminder received.', '负责人已收到提醒。') : reminderLabel(observation.attention.state)}
      {start.attention && observation.attention.state !== 'confirmed' ? <Button type="button" onClick={() => void openAgent(start.attention!.supervisorAgentSessionId, start.attention!.hostId)}>{goalText('Open original Supervisor', '打开原负责人的会话')}</Button> : null}
    </p> : !embedded && observation?.attention?.state === 'confirmed' ? <details className="goal-delegation__notice"><summary>{goalText('Supervisor reminder received', '负责人已收到提醒')}</summary><p>{observation.attention.reason} {goalText('Goal results and human review remain separate.', '目标成果仍需人工审核。')}</p></details> : !embedded && observation?.attention ? <p className="goals-service" role="status">{reminderLabel(observation.attention.state)} {observation.attention.reason} {goalText('Reminder receipt does not accept this Goal.', '收到提醒不代表目标已验收。')}
      {start.attention ? <Button type="button"
        onClick={() => void openAgent(start.attention!.supervisorAgentSessionId, start.attention!.hostId)}>{goalText('Open original Supervisor', '打开原负责人的会话')}</Button> : null}
    </p> : null}
    <div className="goal-delegation__actions">
      {'target' in start ? <span className="goals-caption">{goalText('Original Source member · current execution needs its exact Source entry', '原空间成员 · 请从原空间入口查看当前执行记录')}</span> : <button type="button" className={primary !== false && focus?.kind === 'start' && focus.operationId === start.operationId && !observation?.goalResult ? 'primary-button' : 'small-button'} title={goalText(`Host ${start.hostId} · Session ${start.agentSessionId}`, `主机 ${start.hostId} · 会话 ${start.agentSessionId}`)}
        onClick={() => void openAgent(start.agentSessionId, start.hostId)}>{goalText('Open original Agent', '打开原执行人的会话')}</button>}
      {observation?.goalResult ? <button type="button" className={primary !== false && (focus === undefined || focus.kind === 'start' && focus.operationId === start.operationId) ? 'primary-button' : 'small-button'} onClick={() => void review()}>{goalText('Review results', '查看成果')}</button> : null}
    </div>
    <GoalRequestReader text={start.stage === 'rejected' ? undefined : start.prompt}
      unavailable={start.stage === 'rejected' ? start.rejection.kind === 'goal-start-version-conflict'
        ? goalText('The Goal changed before this task was accepted. No input was saved.', '接收任务前目标已变更，未保存输入。')
        : goalText('The Agent was unassigned when this task was requested. No input was saved.', '请求任务时该 Agent 已不再负责此任务，未保存输入。') : undefined}
      details={<>
      {embedded && observation?.attention ? <p>{reminderLabel(observation.attention.state)} {observation.attention.reason} {goalText('Reminder receipt does not accept this Goal.', '收到提醒不代表目标已验收。')}</p> : null}
      <dl>{embedded ? <><dt>{goalText('Follow-up', '后续跟进')}</dt><dd>{supervisorSessionId ? demandAgentReferenceLabel(supervisorSessionId) : goalText('Needs an assigned Supervisor', '待指定负责人')}</dd></> : null}{'target' in start ? <>
          <dt>{goalText('Source Runtime', '来源运行环境')}</dt><dd>{start.target.source.runtimeId}</dd>
          <dt>{goalText('Space', '空间')}</dt><dd>{start.target.source.spaceId}</dd><dt>{goalText('Region', '区域')}</dt><dd>{start.target.source.regionId}</dd>
          <dt>{goalText('Admission', '接入记录')}</dt><dd>{start.target.source.admission.kind} · {start.target.source.admission.operationId}</dd>
          <dt>{goalText('Execution Runtime', '执行环境')}</dt><dd>{start.target.execution.runtimeId}</dd><dt>{goalText('Worker', '执行人')}</dt><dd>{start.target.execution.agentSessionId}</dd>
        </> : <><dt>{goalText('Host', '主机')}</dt><dd>{start.hostId}</dd><dt>{goalText('Worker', '执行人')}</dt><dd>{start.agentSessionId}</dd></>}<dt>{goalText('Original Run', '原运行记录')}</dt><dd>{start.runId ?? goalText('Not prepared', '尚未准备')}</dd>
        {start.request ? <><dt>{goalText('Requested by', '发起人')}</dt><dd>{start.request.requestedBy
          ? `${start.request.requestedBy.kind === 'user' ? goalText('User', '用户') : goalText('Device', '设备')} ${start.request.requestedBy.id}`
          : goalText('Unknown author', '发起人未知')}</dd>
          <dt>{goalText('Requested at', '发起时间')}</dt><dd><time dateTime={new Date(start.request.requestedAt).toISOString()}>{new Date(start.request.requestedAt).toLocaleString()}</time></dd></> : null}
        <dt>{goalText('Start operation', '启动操作')}</dt><dd>{start.operationId}</dd><dt>{goalText('Input observation', '输入状态')}</dt><dd>{observation?.input.state ?? 'unknown'}</dd>
        {start.receipt ? <><dt>{goalText('Retained Core receipt', '已保存的 Core 回执')}</dt><dd>{start.receipt.kind === 'core-input' ? start.receipt.inputKey.submissionId : start.receipt.itemId}</dd></> : null}
        <dt>{goalText('Result basis', '成果依据')}</dt><dd>{start.resultBasis ? goalText('Captured at this Start', '已在启动时记录') : goalText('Unknown for this original Start', '本次启动时的依据未知')}</dd></dl>
      </>}>
      {observation?.goalResult ? <div className="goal-delegation__checks"><p>{observation.goalResult.grounding.summary}</p>
        {observation.goalResult.grounding.checks.map(check => <div key={check.criterionId}><strong>{check.criterionId} · {check.outcome}</strong>
          {check.note ? <p>{check.note}</p> : null}<GoalEvidence evidence={check.evidence} criterion={check.criterionId} /></div>)}
      </div> : null}
    </GoalRequestReader>
  </article>)
}
