import { memo, type ReactNode } from 'react'
import type { Row } from '@agentmux/automation'
import { isAutomationAttention } from '@agentmux/automation'
import { SemanticIcon as Icon } from '../theme/semantic-icon.js'
import { kindOf, symbols, type Display } from './display.js'
import { Button } from '../components/Button.js'

interface Summary {
  row: Row
  host: string
  display: Display
  now: number
}
function Sigil({ row }: { row: Row }) {
  return (
    <span className="aw-sigil" data-kind={kindOf(row)}>
      <Icon name={symbols[kindOf(row)]} size={19} />
    </span>
  )
}

export const RuleButton = memo(function RuleButton({
  row,
  host,
  display,
  now,
  selected,
  onChoose,
}: Summary & { selected: boolean; onChoose(row: Row): void }) {
  const { t, states, stamp, next, decision, types } = display
  const review = isAutomationAttention(row)
  const state = row.state !== 'active'
  const tone = review ? 'warn' : state ? 'neutral' : row.last?.kind === 'delivered' ? 'good' : 'info'
  const when = next(row, now)
  const previous = row.last ? stamp(row.last.at, now) : ''
  const summary = display.issue(row) ?? (state ? states[row.state] : decision(row))
  const last = state && !row.issue ? decision(row) : previous
  const nextEvent = row.ref.kind === 'event' || row.ref.kind === 'recording'
  return (
    <button
      type="button"
      className="aw-rule"
      aria-pressed={selected}
      onClick={() => onChoose(row)}
      title={[row.title, row.target.label, host, row.ruleLabel, summary, when].join(' · ')}
    >
      <Sigil row={row} />
      <span className="aw-identity">
        <b>{row.title}</b>
        <small>
          {row.target.kind !== 'legacy' && (
            <Icon
              name={
                row.target.kind === 'agent'
                  ? 'object.agent'
                  : row.target.kind === 'thread'
                    ? 'object.conversation'
                    : 'object.mote'
              }
            />
          )}
          {row.target.label} · {host}
        </small>
      </span>
      <span className="aw-rule-label">
        {row.ruleLabel}
        <small>{types[kindOf(row)]}</small>
      </span>
      <span className="aw-outcome">
        <span data-tone={tone}>
          <Icon
            name={
              review ? 'status.warning' : state ? 'status.paused' : tone === 'good' ? 'status.completed' : 'status.info'
            }
          />
          {summary}
        </span>
        {last && (
          <small className={state ? '' : 'aw-last'}>
            {t('Last', '上次')} · {last}
          </small>
        )}
        {!state && (
          <small className="aw-short">
            {nextEvent ? '' : t('Next ', '下次 ')}
            {when}
          </small>
        )}
      </span>
      <span className="aw-eta">
        <small>{t('Next', '下次')}</small>
        {when}
      </span>
      <Icon name="navigation.next" />
    </button>
  )
})

export function RuleDetail({
  row,
  host,
  display,
  now,
  onBack,
  onManage,
  children,
}: Summary & {
  onBack(): void
  onManage(): void
  children: ReactNode
}) {
  const { t, stamp, next, decision, states, types } = display
  const kind = types[kindOf(row)]
  return (
    <aside className="aw-detail" aria-label={row.title}>
      <div className="aw-detail-back">
        <button type="button" onClick={onBack}>
          <Icon name="navigation.back" />
          {t('Back', '返回安排')}
        </button>
        <small>{host}</small>
      </div>
      <section>
        <Sigil row={row} />
        <small>
          {kind} · {states[row.state]}
        </small>
        <h2>{row.title}</h2>
        <p>{row.target.label}</p>
        {row.issue && <p data-tone="warn">{display.issue(row)}</p>}
        <dl>
          <dt>{t('Trigger', '触发条件')}</dt>
          <dd>{row.ruleLabel}</dd>
          <dt>{t('Next', '下次')}</dt>
          <dd>{next(row, now)}</dd>
          <dt>{t('Time zone', '显示时区')}</dt>
          <dd>{display.timeZone}</dd>
        </dl>
      </section>
      <section>
        <h3>{t('Last check', '最近一次')}</h3>
        <p data-tone={isAutomationAttention(row) ? 'warn' : 'neutral'}>
          {decision(row)}
          {row.last && ' · ' + stamp(row.last.at, now)}
        </p>
        {row.last?.reasonCode && <small>{row.last.reasonCode}</small>}
        <Button onClick={onManage}>
          {t('Manage at source', '在原目标管理')}
          <Icon name="navigation.next" />
        </Button>
      </section>
      {children}
    </aside>
  )
}
