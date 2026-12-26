import { goalText } from '../lib/goal-text'
import { compactReferenceId } from '@agentmux/client-ui/display-name'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { demandExecutionKey } from '@agentmux/demand/responsibility'
import { demandAgentReferenceLabel, type DemandAgentReference } from '@agentmux/demand/relations'
import { useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core/control'
import { formatSessionAddress } from '@agentmux/core/sharing'
import type { GoalResponsibilityPhase, GoalResponsibilityRow } from '@agentmux/core/goal-responsibility'
import type { DemandRecord } from '../lib/global-demand-board'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { GoalPatrolControl } from './GoalPatrolControl'
import { GoalContinuationAgent } from './GoalContinuationControl'

const DisclosureIcon = semanticIconComponent('navigation.disclosure')

export const GOAL_RESPONSIBILITY_LABELS: Record<GoalResponsibilityPhase, string> = {
  get executing() { return goalText('Executing', '执行中') },
  get 'idle-grace'() { return goalText('Awaiting report', '等待报告') },
  get stalled() { return goalText('Execution stalled', '执行停滞') },
  get 'needs-input'() { return goalText('Needs a response', '待回复') },
  get blocked() { return goalText('Blocked', '已受阻') },
  get 'waiting-external'() { return goalText('Waiting on external conditions', '等待外部条件') },
  get 'report-review'() { return goalText('Report awaiting collection', '报告待收取') },
  get 'result-review'() { return goalText('Results need verification', '成果待核验') },
  get rework() { return goalText('Changes requested', '已要求修改') },
  get 'handed-off'() { return goalText('Handed off', '已交接') },
  get ended() { return goalText('Original Run ended · Continue original work', '原执行已结束，请恢复原任务') },
  get unknown() { return goalText('Observation unconfirmed', '状态未确认') },
  get closed() { return goalText('Closed', '已关闭') }
}

export type GoalResponsibilityAlert = { label: string; kind: 'unknown' | 'attention' }

export function goalResponsibilityAlert(current: DemandRecord): GoalResponsibilityAlert | null {
  const observed = current.responsibility
  const rows = observed?.executions ?? []
  const attention = rows.filter(row => row.alert !== null)
  const retained = Boolean(current.delegationReadCut && current.delegationReadCut.goalUpdatedAt < current.updatedAt)
  const hasExecutionRecords = Boolean(current.delegations?.length || current.dispatches?.some(item => item.execution === 'finite'))
  if (current.delegationObservationIssue || retained || (!observed && hasExecutionRecords)) return { label: goalText('Observation unconfirmed', '状态未确认'), kind: 'unknown' }
  if (attention.length) return { label: goalText(`${attention.length} ${attention.length === 1 ? 'execution needs' : 'executions need'} attention`, `${attention.length} 项执行需要处理`), kind: attention.every(row => row.phase === 'unknown') ? 'unknown' : 'attention' }
  if (observed && ['unknown', 'missing', 'ended', 'blocked'].includes(observed.supervisor.state)) {
    if (observed.supervisor.state === 'unknown') return { label: goalText('Supervisor unconfirmed', '负责人未确认'), kind: 'unknown' }
    return {
      label: observed.supervisor.state === 'missing' ? goalText('Supervisor unassigned', '未指定负责人') : observed.supervisor.state === 'ended' ? goalText('Supervisor Run ended', '负责人已退出') : goalText('Supervisor needs attention', '负责人需要协助'),
      kind: 'attention'
    }
  }
  return null
}

/** Shared source-qualified responsibility in list, detail and Mote; navigation preserves original input. */
export function GoalResponsibilitySummary({ demand, compact = false, active = true, embedded = false, represented = new Set<string>(), primary }: { demand: DemandRecord; compact?: boolean; active?: boolean; embedded?: boolean; represented?: ReadonlySet<string> | undefined; primary?: boolean | undefined }) {
  const current = useAppStore(state => active ? state.demands[demand.id] ?? demand : demand)
  const [issue, setIssue] = useState<string | null>(null)
  const observed = current.responsibility, rows = (observed?.executions ?? []).filter(row => !represented.has(`${row.execution.kind}:${row.execution.operationId}`))
  const retained = Boolean(current.delegationReadCut && current.delegationReadCut.goalUpdatedAt < current.updatedAt)
  async function openAgent(id: string, hostId?: string) {
    try {
      if (hostId) {
        const result = await useAppStore.getState().executeControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: mintObjectId(),
          operation: 'focus', target: { kind: 'focus-agent', hostId, agentSessionId: id }, inputPolicy: 'preserve' })
        if (result.operation === 'focus' && result.navigation.state === 'rejected') { setIssue(result.issues.map(item => item.message).join(' ')); return }
      } else await api.ui.openObjectLink(formatSessionAddress(id))
      setIssue(null)
    }
    catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
  }
  const identity = (id: DemandAgentReference, hostId?: string) => typeof id !== 'string' ? <strong title={demandAgentReferenceLabel(id)}>{compactReferenceId(id.execution.agentSessionId)} @ {compactReferenceId(id.execution.runtimeId)}</strong> : <button type="button" className="goal-responsibility__agent" onClick={event => { event.stopPropagation(); void openAgent(id, hostId) }} title={goalText(`Session ${id}${hostId ? ' · Host ' + hostId : ''}`, `会话 ${id}${hostId ? ' · 主机 ' + hostId : ''}`)}>
    <GoalContinuationAgent agentSessionId={id} {...(hostId === undefined ? {} : { hostId })} active={active} size={14} />
  </button>
  const attention = rows.filter(row => row.alert !== null)
  const visible = compact ? [...attention, ...rows.filter(row => row.alert === null)].slice(0, 2) : rows
  const hiddenAttention = attention.length - visible.filter(row => row.alert !== null).length
  const hasExecutionRecords = Boolean(current.delegations?.length || current.dispatches?.some(item => item.execution === 'finite'))
  // With nothing observed and nothing dispatched, Collaboration already states the absence; a patrol
  // or a retained issue still needs this block.
  const patrolPresent = !embedded && Boolean(current.patrols?.some(item => item.purpose === undefined))
  if (!observed && !hasExecutionRecords && !patrolPresent && !retained && !issue && !current.delegationObservationIssue) return null
  const body = <div className={`goal-responsibility${compact ? ' goal-responsibility--compact' : ''}`} aria-label={goalText('Execution responsibility', '执行分工')} data-goal-responsibility={current.id}>
    {!compact && !embedded ? <strong className="goal-responsibility__heading">{goalText('Execution responsibility', '执行分工')}</strong> : null}
    {observed && !embedded ? <div className="goal-responsibility__manager"><span>{goalText('Supervisor', '负责人')}</span>{observed.supervisor.agentReference ? identity(observed.supervisor.agentReference) : observed.supervisor.agentSessionId ? identity(observed.supervisor.agentSessionId, observed.supervisor.hostId) : <span>{goalText('Unassigned', '未指定')}</span>}
      {observed.supervisor.state === 'ended' ? <span className="goal-responsibility__notice">{goalText('Supervisor Run ended · Restore original Session', '负责人已退出，请恢复原会话')}</span>
        : observed.supervisor.state === 'blocked' ? <span className="goal-responsibility__notice">{goalText('Supervisor needs attention', '负责人需要协助')}</span>
        : observed.supervisor.state === 'unknown' ? <span className="goal-responsibility__notice">{goalText('Supervisor observation unconfirmed', '负责人状态未确认')}</span>
        : observed.supervisor.state === 'missing' ? <span className="goal-responsibility__notice">{goalText('Supervisor unassigned', '未指定负责人')}</span> : null}
    </div> : null}
    {!observed && (!compact || current.delegations?.length || current.dispatches?.some(item => item.execution === 'finite')) ? <span className="goal-responsibility__pending">{current.delegations?.length || current.dispatches?.some(item => item.execution === 'finite') ? goalText('Reading original execution responsibility…', '正在读取原执行分工…') : goalText('No confirmed execution binding', '未确认执行关系')}</span> : null}
    {visible.map(row => <div className="goal-responsibility__execution" key={demandExecutionKey(row.execution)}>
      <div className="goal-responsibility__line"><span className="goal-responsibility__label">{goalText('Execution', '执行人')}</span>{identity('target' in row.execution ? row.execution.target : row.execution.agentSessionId, 'target' in row.execution ? undefined : row.execution.hostId)}
        <span className={`goal-responsibility__phase${row.alert ? ' goal-responsibility__phase--attention' : ''}`}>{GOAL_RESPONSIBILITY_LABELS[row.phase]}</span>
        {row.binding !== 'confirmed' ? <span className="goal-responsibility__binding">{row.binding === 'ambiguous' ? goalText('Multiple execution sources', '有多个执行来源') : goalText('Original input unconfirmed', '原输入未确认')}</span> : null}
      </div>
      <div className="goal-responsibility__next"><span>{goalText('Next', '下一步')}</span>{row.nextOwner.agentReference ? identity(row.nextOwner.agentReference) : row.nextOwner.agentSessionId ? identity(row.nextOwner.agentSessionId,
        row.nextOwner.kind === 'manager' && row.nextOwner.agentSessionId === observed?.supervisor.agentSessionId ? observed.supervisor.hostId
          : row.nextOwner.kind === 'worker' && !('target' in row.execution) && row.nextOwner.agentSessionId === row.execution.agentSessionId ? row.execution.hostId : undefined) : <span>{row.nextOwner.kind === 'human' ? goalText('Human review', '人工审核') : row.nextOwner.kind === 'external' ? goalText('External conditions', '外部条件') : goalText('Owner unconfirmed', '负责人未确认')}</span>}
        <span className="goal-responsibility__next-action">{row.nextOwner.action}</span>
      </div>
      {!compact || row.alert ? <p className="goal-responsibility__reason" role={row.alert ? 'status' : undefined}>{row.reason}</p> : null}
      {!compact ? <details className="goal-responsibility__source"><summary>{goalText('Responsibility and source', '分工与来源')}</summary>
        <dl><dt>{goalText('Original execution', '原执行记录')}</dt><dd>{row.execution.kind} · {row.execution.operationId}</dd><dt>{goalText('Host / Run', '主机 / 运行记录')}</dt><dd>{'target' in row.execution ? demandAgentReferenceLabel(row.execution.target) : row.execution.hostId} / {row.execution.runId}</dd>
          <dt>{goalText('State since', '状态起始时间')}</dt><dd>{row.stateSince ? new Date(row.stateSince).toLocaleString() : goalText('Unknown', '未知')}</dd><dt>{goalText('Source', '来源')}</dt><dd>{row.observation?.source ?? goalText('Original observation unavailable', '暂时无法读取原状态')}</dd></dl>
        {row.progress ? <p>{row.progress.summary}{row.progress.evidence.map(source => <span className="goal-responsibility__evidence" key={source}>{source}</span>)}</p> : null}
      </details> : null}
    </div>)}
    {compact && rows.length > visible.length ? <span className="goal-responsibility__pending">{rows.length - visible.length} {goalText('more original executions · Read details', '条其他执行记录 · 查看详情')}</span> : null}
    {compact && hiddenAttention > 0 ? <span className="goal-responsibility__notice" role="status">{hiddenAttention} {goalText('more need attention · Read details', '项也需处理 · 查看详情')}</span> : null}
    {observed && !observed.executions.length && !compact ? <span className="goal-responsibility__pending">{hasExecutionRecords ? goalText('Execution binding unconfirmed', '执行关系未确认') : goalText('No execution recorded', '暂无执行记录')}</span> : null}
    {!embedded ? <GoalPatrolControl demand={current} compact={compact} primary={primary} /> : null}
    {retained || issue || !embedded && current.delegationObservationIssue ? <p className="goal-responsibility__reason" role="status">{issue ?? (!embedded ? current.delegationObservationIssue : undefined) ?? goalText('Refreshing responsibility; last confirmed facts remain visible.', '正在刷新执行分工，仍显示最近确认的信息。')}</p> : null}
  </div>
  if (!compact) return body
  const summary = current.delegationObservationIssue || retained || !observed && hasExecutionRecords ? goalText('Observation unconfirmed', '状态未确认')
    : attention.length ? goalText(`${attention.length} ${attention.length === 1 ? 'execution needs' : 'executions need'} attention`, `${attention.length} 项执行需要处理`)
      : observed && ['unknown', 'missing', 'ended', 'blocked'].includes(observed.supervisor.state)
        ? observed.supervisor.state === 'unknown' ? goalText('Supervisor unconfirmed', '负责人未确认') : observed.supervisor.state === 'missing' ? goalText('Supervisor unassigned', '未指定负责人') : observed.supervisor.state === 'ended' ? goalText('Supervisor Run ended', '负责人已退出') : goalText('Supervisor needs attention', '负责人需要协助')
        : rows.length ? goalText(`${rows.length} ${rows.length === 1 ? 'execution' : 'executions'}`, `${rows.length} 条执行记录`) : goalText('Inspection and recovery', '巡查与恢复')
  return <details className="goal-responsibility-preview" data-goal-responsibility-preview={current.id} onClick={event => event.stopPropagation()}
    onKeyDown={event => { if (event.key === 'Escape' && event.currentTarget.open) { event.preventDefault(); event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}>
    <summary><span className="goal-responsibility-preview__state" data-attention={attention.length > 0 || Boolean(current.delegationObservationIssue) || observed?.supervisor.state === 'unknown' || undefined}>{summary}</span><span className="goal-responsibility-preview__more"><span className="goals-visually-hidden">{goalText('Details & recovery', '详情与恢复')}</span><DisclosureIcon size={12} aria-hidden="true" /></span></summary>
    {body}
  </details>
}

/** The exact execution's owner facts, embedded in its one original work record. */
export function GoalExecutionResponsibility({ row }: { row: GoalResponsibilityRow | undefined }) {
  if (!row) return null
  return <div className="goal-work__responsibility" data-goal-execution-responsibility={`${row.execution.kind}:${row.execution.operationId}`}>
    <p><strong>{GOAL_RESPONSIBILITY_LABELS[row.phase]}</strong>{row.binding !== 'confirmed' ? <span> · {row.binding === 'ambiguous' ? goalText('Multiple execution sources', '有多个执行来源') : goalText('Original input unconfirmed', '原输入未确认')}</span> : null}</p>
    <details><summary>{goalText('Responsibility and source', '分工与来源')}</summary>{row.reason ? <p>{row.reason}</p> : null}<p>{row.nextOwner.action}</p><dl><dt>{goalText('Next owner', '下一位处理人')}</dt><dd>{row.nextOwner.agentReference ? demandAgentReferenceLabel(row.nextOwner.agentReference) : row.nextOwner.agentSessionId ?? row.nextOwner.kind}</dd>
      <dt>{goalText('Original operation', '原操作')}</dt><dd>{row.execution.kind} · {row.execution.operationId}</dd><dt>{goalText('Host / Run', '主机 / 运行记录')}</dt><dd>{'target' in row.execution ? demandAgentReferenceLabel(row.execution.target) : row.execution.hostId} / {row.execution.runId}</dd>
      <dt>{goalText('State since', '状态起始时间')}</dt><dd>{row.stateSince ? new Date(row.stateSince).toLocaleString() : goalText('Unknown', '未知')}</dd><dt>{goalText('Source', '来源')}</dt><dd>{row.observation?.source ?? goalText('Unknown', '未知')}</dd></dl>{row.progress ? <p>{row.progress.summary}{row.progress.evidence.map(source => <span key={source}>{source}</span>)}</p> : null}</details>
  </div>
}
