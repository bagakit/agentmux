import { useMemo, useRef, useState, type ReactNode } from 'react'
import { AUTOMATION_PAGE_LIMIT, type Row } from '@agentmux/automation'
import { Button } from '../components/Button.js'
import { automationRuleLabel, repeatedTitles, ruleReference, rowKey, type Display } from './display.js'
import { Sheet } from './Sheet.js'
import type { AutomationBatchAction, AutomationBatchController, AutomationPreview, AutomationReceipt } from './index.js'

export type BatchStart = { kind: 'select'; candidates: readonly Row[] } | { kind: 'history' }
type Stage =
  | BatchStart
  | { kind: 'preview'; plan: AutomationPreview }
  | { kind: 'receipt'; receipt: AutomationReceipt }
  | { kind: 'unknown'; id: string }

function Item({
  row,
  host,
  repeated,
  children,
  outcome,
}: {
  repeated: ReadonlySet<string> | undefined
  host: string
  row: Row
  children?: ReactNode
  outcome?: ReactNode
}) {
  return (
    <span className="aw-item">
      {children}
      <span>
        <b>{row.title}</b>
        <small>
          {row.target.label} · {host}
        </small>
        <small>{automationRuleLabel(row)}</small>
        {(!repeated || repeated.has(row.title)) && <small>{ruleReference(row)}</small>}
      </span>
      {outcome}
    </span>
  )
}

export function Batch({
  controller,
  hostName,
  start,
  display,
  onClose,
}: {
  hostName(row: Row): string
  controller: AutomationBatchController
  start: BatchStart
  display: Display
  onClose(): void
}) {
  const { t } = display
  const repeated = useMemo(() => (start.kind === 'select' ? repeatedTitles(start.candidates) : undefined), [start])
  const [view, setStage] = useState<Stage>(start)
  const [action, setAction] = useState<AutomationBatchAction>('pause')
  const [ids, setIds] = useState(new Set<string>())
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const pending = useRef(false)
  const waiting = busy && (view.kind === 'preview' ? view.plan.id : view.kind === 'receipt' ? view.receipt.id :
    view.kind === 'unknown' ? view.id : undefined)
  const live = waiting && controller.receipts?.find(receipt => receipt.id === waiting)
  const stage: Stage = live ? { kind: 'receipt', receipt: live } : view
  const label = (a: AutomationBatchAction) =>
    a === 'pause' ? t('Pause future checks', '暂停未来触发') : t('Resume schedules', '恢复定时安排')
  const title =
    stage.kind === 'history'
      ? t('Batch history', '批次记录')
      : stage.kind === 'select'
        ? t('Manage together', '批量管理')
        : stage.kind === 'preview'
          ? t('Review changes', '预览影响')
          : t('Batch results', '批次结果')
  const inspect = (id: string) => transact(async () => ({ kind: 'receipt', receipt: await controller.inspect(id) }))
  async function transact(work: () => Promise<Stage>, appliedId?: string) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setProblem('')
    try {
      setStage(await work())
    } catch (error) {
      if (appliedId) {
        const notSent = error instanceof Error && 'undispatched' in error && error.undispatched === true
        setStage(notSent ? start : { kind: 'unknown', id: appliedId })
      }
      setProblem(error instanceof Error ? error.message : t('No response received.', '未收到响应。'))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const results = {
    confirmed: t('Confirmed', '已确认'),
    conflict: t('Changed · reselect', '已变更 · 请重新选择'),
    unknown: t('Unconfirmed', '未确认'),
    pending: t('Pending', '受理中'),
    skipped: t('Skipped', '未执行'),
    failed: t('Failed', '失败'),
  }
  const help = (action: AutomationBatchAction) =>
    action === 'pause'
      ? t(
          'Only future checks pause. In-flight deliveries and running Agents continue.',
          '只暂停未来触发。已提交的输入不撤回，Agent 继续运行。'
        )
      : t(
          'Only schedules that can resume without an immediate delivery are eligible.',
          '只恢复已确认不会立即补发的定时安排。'
        )
  function count(n: number) {
    return (
      <p>
        {n}
        {t(' items', ' 项')}
        {n > 5 ? t(' · Scroll to review all', ' · 滚动查看全部') : ''}
      </p>
    )
  }
  function content() {
    switch (stage.kind) {
      case 'select': {
        const rows = stage.candidates
        const all = ids.size === rows.length
        const overLimit = ids.size > AUTOMATION_PAGE_LIMIT
        return (
          <>
            <div className="aw-sheet-tools">
              <select
                aria-label={t('Batch action', '批量动作')}
                disabled={busy}
                value={action}
                onChange={(e) => setAction(e.currentTarget.value as AutomationBatchAction)}
              >
                <option value="pause">{label('pause')}</option>
                <option value="resume-schedule">{label('resume-schedule')}</option>
              </select>
              <Button disabled={busy} onClick={() => setIds(new Set(all ? [] : rows.map(rowKey)))}>
                {all ? t('Deselect all', '取消全选') : t('Select all', '选择全部')}
              </Button>
            </div>
            <p>{help(action)}</p>
            {count(rows.length)}
            <div className="aw-items">
              {rows.map((row) => {
                const key = rowKey(row)
                return (
                  <label key={key}>
                    <Item
                      host={hostName(row)}
                      repeated={repeated}
                      row={row}
                      outcome={<small>{display.states[row.state]}</small>}
                    >
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={ids.has(key)}
                        onChange={(e) => {
                          const next = new Set(ids)
                          if (e.currentTarget.checked) next.add(key)
                          else next.delete(key)
                          setIds(next)
                        }}
                      />
                    </Item>
                  </label>
                )
              })}
            </div>
            {overLimit && (
              <p role="alert">
                {t('Select up to ', '单次最多选择 ')}
                {AUTOMATION_PAGE_LIMIT}
                {t(' items.', ' 项。')}
              </p>
            )}
            <div className="aw-actions">
              <Button onClick={onClose}>{t('Cancel', '取消')}</Button>
              <Button
                variant="primary"
                disabled={busy || !ids.size || overLimit}
                onClick={() =>
                  transact(async () => ({
                    kind: 'preview',
                    plan: await controller.preview(
                      action,
                      rows.filter((r) => ids.has(rowKey(r)))
                    ),
                  }))
                }
              >
                {t('Preview', '预览影响')} · {ids.size}
              </Button>
            </div>
          </>
        )
      }
      case 'preview': {
        const { plan } = stage
        const ready = plan.items.filter((item) => item.ready).length
        return (
          <>
            <p>{help(plan.action)}</p>
            <strong>
              {ready}
              {t(' eligible', ' 项可执行')} · {plan.items.length - ready}
              {t(' excluded', ' 项不执行')}
            </strong>
            {count(plan.items.length)}
            <div className="aw-items">
              {plan.items.map(({ row, ready, reason }) => (
                <Item
                  host={hostName(row)}
                  repeated={repeated}
                  row={row}
                  key={rowKey(row)}
                  outcome={
                    <small data-tone={ready ? 'good' : 'neutral'}>
                      {ready ? label(plan.action) : reason || t('Not eligible', '不符合条件')}
                    </small>
                  }
                />
              ))}
            </div>
            <div className="aw-actions">
              <Button
                disabled={busy}
                onClick={() => {
                  setProblem('')
                  setStage(start)
                }}
              >
                {t('Revise selection', '调整选择')}
              </Button>
              <Button
                variant="primary"
                disabled={busy || !ready}
                onClick={() => void transact(async () => ({ kind: 'receipt', receipt: await controller.apply(plan) }), plan.id)}
              >
                {label(plan.action)} · {ready}
              </Button>
            </div>
          </>
        )
      }
      case 'history':
        return (
          <div className="aw-items">
            {controller.receipts?.map((receipt) => (
              <Button
                key={receipt.id}
                disabled={busy}
                onClick={() => {
                  setProblem('')
                  setStage({ kind: 'receipt', receipt })
                }}
              >
                {label(receipt.action)} · {receipt.items.length}
                <small>{receipt.id}</small>
              </Button>
            ))}
          </div>
        )
      case 'unknown':
        return (
          <>
            <p>
              {t(
                'The result is unknown. Check this request without sending again.',
                '结果未确认。核对原请求，不会再次执行。'
              )}
            </p>
            <small>{stage.id}</small>
            <Button disabled={busy} onClick={() => inspect(stage.id)}>
              {t('Check request', '核对原请求')}
            </Button>
          </>
        )
      case 'receipt': {
        const { items, id, action } = stage.receipt
        const confirmed = items.filter((i) => i.status === 'confirmed').length
        const unresolved = items.filter((i) => i.status === 'unknown' || i.status === 'pending').length
        return (
          <>
            <strong>
              {label(action)} · {confirmed} / {items.length} {results.confirmed}
            </strong>
            <small>{id}</small>
            {count(items.length)}
            <div className="aw-items">
              {items.map(({ row, status, reason }) => (
                <Item
                  key={rowKey(row)}
                  host={hostName(row)}
                  repeated={repeated}
                  row={row}
                  outcome={
                    <small data-tone={status === 'confirmed' ? 'good' : status === 'skipped' ? 'neutral' : 'warn'}>
                      {results[status]}
                      {reason && <span>{reason}</span>}
                    </small>
                  }
                />
              ))}
            </div>
            <div className="aw-actions">
              <Button onClick={onClose}>{t('Done', '关闭')}</Button>
              {unresolved > 0 && (
                <Button variant="primary" disabled={busy} onClick={() => inspect(id)}>
                  {t('Check request', '核对原请求')} · {unresolved}
                </Button>
              )}
            </div>
          </>
        )
      }
    }
  }
  return (
    <Sheet display={display} title={title} onClose={onClose}>
      {content()}
      {busy && <p role="status">{t('Waiting for the host…', '等待主机响应…')}</p>}
      {problem && <p role="alert">{problem}</p>}
    </Sheet>
  )
}
