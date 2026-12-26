import { goalLanguage } from '../lib/goal-text'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { isCurrentGroundingAccepted, type DemandGrounding } from '@agentmux/demand/goals'
import type { DemandRecord } from '../lib/global-demand-board'
import { goalSupervisorPresentationHosts } from '../lib/goal-agent-selection'
import { useGoalAgentPresentation } from '../lib/goal-discussion-recipient'
import { refreshGoalDelegations } from '../lib/goal-delegation-work'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { useAppStore } from '../store'
import { recoveryPresentation } from '../lib/session-presentation'
import { canOpenGoalEvidence, GoalEvidence } from './GoalEvidence'

function PreviousReports({ reports }: { reports: DemandGrounding[] }) {
  const [read, setRead] = useState(false)
  const zh = goalLanguage() === 'zh'
  return <details onToggle={event => { if (event.currentTarget.open) setRead(true) }}>
    <summary>{zh ? '往期验收报告' : 'Previously accepted reports'} ({reports.length})</summary>
    {read && reports.map(report => <details key={report.submissionId}>
      <summary>{report.summary}</summary>
      {report.checks.map(check => <div key={check.criterionId}><p>{check.note}</p>
        <GoalEvidence evidence={check.evidence} criterion={check.criterionId} /></div>)}
    </details>)}
  </details>
}

/** Read the responsibility owner even for a Goal without a single dispatch. */
export function GoalOwner({ goal }: { goal: DemandRecord }) {
  const zh = goalLanguage() === 'zh'
  const active = useWorkbenchPresentationActive()
  const hosts = goalSupervisorPresentationHosts(goal)
  const owner = goal.supervisorSessionId
  const observed = goal.responsibility?.supervisor
  const host = hosts.length === 1 ? hosts[0] : undefined
  const { name } = useGoalAgentPresentation(owner, host)
  const offline = useAppStore(state => typeof owner === 'string' && !!host &&
    recoveryPresentation(state.sessions, host, owner)?.status.state === 'disconnected')
  const hasExecution = !!goal.delegations?.length || !!goal.dispatches?.some(item => item.execution === 'finite')
  useEffect(() => {
    if (active && !hasExecution && typeof owner === 'string') void refreshGoalDelegations(goal.id)
  }, [active, goal.id, owner, hasExecution])
  const state = !owner ? 'missing' : offline ? 'offline' : !host || observed?.hostId !== host || observed.agentSessionId !== owner ||
    goal.delegationObservationIssue ? 'unknown' : observed.state
  const status = zh ? { offline: '连接已断开', ended: '已退出', unknown: '状态待核实', busy: '忙碌中', blocked: '遇到阻碍', available: '在线', missing: '尚未指定' }
    : { offline: 'Disconnected', ended: 'Exited', unknown: 'Status unknown', busy: 'Busy', blocked: 'Blocked', available: 'Available', missing: 'Unassigned' }
  return <div className="goal-outcome__person" data-goal-owner-state={state}>
    <span>{zh ? '负责人' : 'Owner'}</span>
    {owner && <strong title={typeof owner === 'string' ? owner : undefined}>{name ?? (zh ? '原负责会话' : 'Original owner')}</strong>}
    <span>{status[state]}</span>
  </div>
}

function firstEvidence(report: DemandGrounding) {
  for (const check of report.checks) {
    const source = check.evidence.find(canOpenGoalEvidence)
    if (source) return source
  }
}

export function GoalOutcome({ goal, embedded, primary, reportAction, onReport, onBrief, onHistory }: {
  goal: DemandRecord; embedded: boolean; primary: boolean; reportAction: string | undefined; onReport(): void; onBrief(): void; onHistory(): void
}) {
  const zh = goalLanguage() === 'zh'
  const { grounding, alignment } = goal
  const current = grounding && alignment && grounding.alignmentRevision === alignment.revision
  const accepted = isCurrentGroundingAccepted(alignment, grounding)
  const previous = useMemo(() => {
    const entries = goal.activities
    if (entries) for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index]!
      if (entry.kind === 'closure') return entry
    }
  }, [goal.activities])
  const note = previous?.message ?? goal.closures?.at(-1)?.reason
  const evidence = current && firstEvidence(grounding)
  const reportName = goal.workRound ? '成果报告' : '本轮报告'
  const label = !current ? zh ? '本轮暂无报告' : 'No report for this round'
    : !accepted ? zh ? `${reportName} · 尚未验收` : 'Current report · Not accepted'
    : grounding.unknownDecision ? zh ? '已结案 · 部分结果未核实' : 'Closed with unverified results'
    : grounding.checks.some(check => check.outcome === 'gap') ? zh ? '已验收 · 有缺口' : 'Accepted with gaps'
    : zh ? goal.workRound ? '已验收' : '本轮已验收' : 'Accepted results'
  return <section className="goal-outcome" aria-label={zh ? '成果' : 'Results'}>
    <div className="goal-outcome__result">
      <div className="goal-outcome__line">
        {!embedded && <strong>{label}</strong>}
        {!current && alignment?.confirmedAt != null && <span>{zh ? '目标已确认' : 'Goal confirmed'}</span>}
        {grounding && <Button type="button" variant={primary ? 'primary' : 'secondary'} onClick={onReport} data-goal-open-report>
          {reportAction ?? (current ? zh ? '查看报告和证据' : 'Report and evidence' : zh ? '查看旧报告' : 'Previous report')}
        </Button>}
        {!current && goal.description.trim() && <Button type="button" onClick={onBrief} data-goal-open-brief>
          {zh ? '查看完整说明' : 'Read full brief'}
        </Button>}
      </div>
      {!embedded && current && <p className="goal-outcome__excerpt">{grounding.summary}</p>}
      {grounding && evidence && <GoalEvidence key={grounding.submissionId} evidence={[evidence]} criterion={zh ? reportName : 'current report'} />}
      {goal.acceptedResults?.length ? <PreviousReports reports={goal.acceptedResults} /> : null}
      {!current && note && <div className="goal-outcome__record">
        <span>{zh ? '历史结案记录 · 本轮未核实' : 'Earlier closure · Unverified this round'}</span>
        <p>{note}</p>
        {previous && <Button type="button" onClick={onHistory}>{zh ? '查看历史' : 'View history'}</Button>}
      </div>}
      {!current && !note && goal.activities?.length ? <Button type="button" onClick={onHistory}>
        {zh ? '查看过往记录' : 'Review earlier activity'}
      </Button> : null}
    </div>
  </section>
}
