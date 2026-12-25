import { memo, type ReactNode } from 'react'
import type { Row } from '@agentmux/automation'
import { SemanticIcon as Icon } from '../theme/semantic-icon.js'
import { automationRuleLabel, kindOf, needsReview, progressCheckDue, symbols, type Display } from './display.js'
import type { CheckGroup } from './agenda.js'
import { ScheduleListItem } from '../components/ScheduleListItem.js'
import { Button } from '../components/Button.js'
import { RuleTitle, type RenameEditor } from './RuleTitle.js'

interface Summary {
  renderAgentLink?: ((row: Row) => ReactNode) | undefined
  row: Row
  host: string
  display: Display
  now: number
  observedAt?: number | undefined
}
function Sigil({ row }: { row: Row }) {
  return (
    <span className="aw-sigil" data-kind={kindOf(row)}>
      <Icon name={symbols[kindOf(row)]} size={19} />
    </span>
  )
}

export function CheckHeading({ group }: { group: CheckGroup }) {
  return <h3 className="aw-check-group" data-tone={group.kind === 'review' ? 'warn' : undefined}>
    <Icon name={group.kind === 'review' ? 'status.warning' : symbols[group.kind]} size={16} />
    {group.title} <small>{group.count}</small>
  </h3>
}

export const RuleButton = memo(function RuleButton({
  supervised,
  observedAt,
  row,
  host,
  display,
  now,
  renderAgentLink,
  reference,
  selected,
  onChoose,
}: Summary & { supervised: boolean; reference: string | undefined; selected: boolean; onChoose(row: Row): void }) {
  const { t, stamp, next, decision, types } = display
  const issue = display.issue(row)
  const attention = needsReview(row)
  const when = next(row, now)
  const due = progressCheckDue(row, observedAt) ? t('Check due', '已到检查时间') : undefined
  const last = row.last ? stamp(row.last.at, now) : ''
  const tone = attention ? 'warn' : row.last?.kind === 'delivered' ? 'good' : 'neutral'
  const kind = kindOf(row)
  const type = types[kind]
  // The mixed review and event groups do not identify the rule's purpose.
  const showType = !supervised || attention || kind === 'event' || kind === 'recording'
  const link = renderAgentLink?.(row)
  const target = link ?? (renderAgentLink && <span className="aw-rule-target" title={row.target.label}>
    <Icon name={row.target.kind === 'mote' ? 'object.mote' : row.target.kind === 'thread' ? 'object.conversation'
      : row.target.kind === 'agent' ? 'object.agent' : 'object.automation'} size={14} />
    <span>{row.target.label}</span>
  </span>)
  const trigger = automationRuleLabel(row)
  const rule = (
    <ScheduleListItem
      className="aw-rule"
      aria-pressed={selected}
      aria-description={[target && row.target.label, !showType && type].filter(Boolean).join(' · ') || undefined}
      onClick={() => onChoose(row)}
      title={[row.title, reference, row.target.label, host, type, trigger, issue, decision(row), when, due]
        .filter(Boolean)
        .join(' · ')}
      when={
        <span className="aw-eta" data-state={row.state}>
          {row.state === 'paused' && <Icon name="status.paused" />}
          {when}
          {due && <small data-tone="info">{due}</small>}
          {showType && <small>{type}</small>}
        </span>
      }
      heading={
        <>
          {showType && <Icon name={symbols[kind]} size={14} />}
          {row.title}
        </>
      }
      description={
        <>
          <span className="aw-identity">
            {!target && row.target.label + ' · '}{host} · {trigger}
          </span>
          {reference && <span className="aw-reference">{reference}</span>}
        </>
      }
      trailing={
        <span className="aw-outcome" data-empty={!row.last && !issue || undefined}>
          <span data-tone={tone}>
            {attention && <Icon name="status.warning" size={14} />}
            {issue ?? decision(row)}
          </span>
          {last && (
            <small>
              {t('Last', '上次')} · {issue && decision(row) + ' · '}{last}
            </small>
          )}
        </span>
      }
    />
  )
  return target ? <div className="aw-rule-pair">{target}{rule}</div> : rule
})

export function RuleDetail({
  row,
  observedAt,
  refreshChecks,
  host,
  display,
  now,
  onBack,
  renderAgentLink,
  onManage,
  children,
  occurrence,
  editor,
  outsideQuery,
}: Summary & {
  editor: RenameEditor | undefined
  outsideQuery: boolean
  onBack(): void
  onManage(): void
  refreshChecks?: (() => void) | undefined
  children: ReactNode
  occurrence?: boolean
}) {
  const { t, stamp, next, decision, states, types } = display
  const kind = types[kindOf(row)]
  const issue = display.issue(row)
  const due = progressCheckDue(row, observedAt)
  const hint = display.reviewHint(row)
  return (
    <aside className="aw-detail" aria-label={row.title}>
      <div className="aw-detail-back">
        <button type="button" onClick={onBack}>
          <Icon name="navigation.back" />
          {t('Back', '返回列表')}
        </button>
        <small>{host}</small>
      </div>
      <section>
        <div className={editor ? 'aw-rule-kind' : undefined}>
          <Sigil row={row} />
          <small>{kind} · {states[row.state]}</small>
        </div>
        {editor ? <RuleTitle row={row} editor={editor} display={display} /> : <h2>{row.title}</h2>}
        {outsideQuery && <small role="status">{t('The new name no longer matches your search.', '新名称已不匹配当前搜索。')}</small>}
        {(!renderAgentLink || children == null) && <p>{renderAgentLink?.(row) ?? row.target.label}</p>}
        {issue && <p data-tone="warn">{issue}</p>}
        {issue && hint && <p>{hint}</p>}
      </section>
      {children}
      <section>
        {occurrence && <h3>{t('Rule details', '所属规则')}</h3>}
        <dl>
          <dt>{t('Trigger', '触发条件')}</dt>
          <dd>{automationRuleLabel(row)}</dd>
          <dt>{row.ref.kind === 'schedule' ? t('Next due', '下次到期') : t('Next check', '下次检查')}</dt>
          <dd>{next(row, now)}</dd>
          <dt>{t('Time zone', '显示时区')}</dt>
          <dd>{display.timeZone}</dd>
        </dl>
        {due && observedAt !== undefined && (
          <p className="aw-check-due">
            <strong>{t('Check due', '已到检查时间')}</strong>
            {t('Eligible as of ', '截至 ') + stamp(observedAt, now) +
              t('. Refresh to see whether a new check was recorded.', ' 已满足时间条件。刷新可查看是否已有新的检查记录。')}
          </p>
        )}
      </section>
      <section>
        <h3>{t('Latest record', '最近记录')}</h3>
        <p data-tone={row.last && ['failed', 'blocked', 'unknown'].includes(row.last.kind) ? 'warn' : 'neutral'}>
          {decision(row)}
          {row.last && ' · ' + stamp(row.last.at, now)}
        </p>
        {!issue && hint && <p>{hint}</p>}
        {row.last?.reasonCode && <small>{row.last.reasonCode}</small>}
        {row.last?.occurrenceRef && <small className="aw-receipt">{t('Reference', '记录标识')} · {row.last.occurrenceRef}</small>}
        <div className="aw-check-actions">
          {refreshChecks && (due || needsReview(row)) && (
            <Button onClick={refreshChecks}>{t('Refresh checks', '刷新检查记录')}</Button>
          )}
          <Button onClick={onManage}>
            {refreshChecks && !row.actions.includes('manage') ? t('View source', '查看原目标') : t('Manage at source', '在原目标管理')}
            <Icon name="navigation.next" />
          </Button>
        </div>
      </section>
    </aside>
  )
}
