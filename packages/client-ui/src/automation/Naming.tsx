import { useRef, useState } from 'react'
import { AUTOMATION_PAGE_LIMIT, normalizeAutomationTitle, type Row } from '@agentmux/automation'
import { mintObjectId } from '@agentmux/core/object-id'
import { Button } from '../components/Button.js'
import { SemanticIcon as Icon } from '../theme/semantic-icon.js'
import { Sheet } from './Sheet.js'
import { automationRuleLabel, kindOf, repeatedTitles, rowKey, ruleReference, type Display } from './display.js'
import type { AutomationNameChange, AutomationNameOffer, AutomationNameStatus, AutomationNamingController } from './index.js'

type Candidate = { row: Row; offer: AutomationNameOffer; draft: string; checked: boolean }
type Attempt = AutomationNameChange & { status?: AutomationNameStatus }
type Scope = { rows: readonly Row[]; hostName(row: Row): string; partial: boolean }
type Page = { scope: Scope & { repeated: Set<string> }; offset: number; candidates: Candidate[]; undo: boolean }
type Stage = 'reading' | 'edit' | 'review' | 'saving' | 'receipt'

function proposed({ offer, draft }: Candidate) {
  return offer.status === 'undoable' ? offer.defaultTitle : normalizeAutomationTitle(draft)
}

function eligible(item: Candidate) {
  const title = proposed(item)
  return item.offer.status === 'undoable' || (item.offer.status === 'ready' && !!title && title !== item.row.title)
}

/** One preview page owns its selected rows and original owner references. Keep an
 * uncertain write, including its exact operation IDs, while the sheet is hidden. */
export function Naming({ controller, display, rows, partial, hostName, open, onOpenChange }: Scope & {
  controller: AutomationNamingController
  display: Display
  open: boolean
  onOpenChange(open: boolean): void
}) {
  const { t } = display
  const [page, setPage] = useState<Page>()
  const [stage, setStage] = useState<Stage>('reading')
  const [attempts, setAttempts] = useState<Attempt[]>([])
  const read = useRef(0)
  const edits = useRef(new Map<Row, Candidate>())
  const unresolved = attempts.filter(item => item.status === 'unknown')
  const retained = stage === 'saving' || unresolved.length > 0
  const label = retained ? t('Naming results', '命名结果') : t('Name rules', '批量命名')

  async function preview(scope: Page['scope'], offset = 0, undoOf?: readonly Attempt[]) {
    const generation = ++read.current
    const slice = scope.rows.slice(offset, offset + AUTOMATION_PAGE_LIMIT)
    setStage('reading')
    setAttempts([])
    const offers = await controller.preview(slice).catch(() => slice.map(() => ({ status: 'unavailable' } as const)))
    if (generation !== read.current) return
    const candidates = slice.map((row, index) => {
      const result = offers[index]!
      // Do not turn a later same-text save into an undo of this receipt.
      const operation = undoOf?.[index]?.request.operationId
      const offer = operation && (result.status === 'undoable' && result.appliedOperationId !== operation || result.status === 'ready')
        ? { status: 'conflict' as const, ref: row.ref, basis: row.basis, expectedTitle: row.title }
        : result
      const previous = edits.current.get(row)
      const prior = previous?.offer
      if (previous && prior?.status === 'ready' && offer.status === 'ready') {
        return { ...previous, offer, checked: previous.checked && prior.suggestedTitle === offer.suggestedTitle }
      }
      const checked = !!previous?.checked && prior?.status === 'undoable' && offer.status === 'undoable'
        && prior.appliedOperationId === offer.appliedOperationId && prior.defaultTitle === offer.defaultTitle
      return { row, offer, checked, draft: offer.status === 'ready' ? offer.suggestedTitle ?? '' : '' }
    })
    setPage({ scope, offset, candidates, undo: !!undoOf || !offers.some(o => o.status === 'ready') && offers.some(o => o.status === 'undoable') })
    setStage('edit')
  }

  function dismiss() {
    ++read.current
    setPage(undefined)
    setAttempts([])
    edits.current.clear()
    onOpenChange(false)
  }

  function close() {
    if (retained) onOpenChange(false)
    else dismiss()
  }

  async function publish(changes: Attempt[]) {
    setStage('saving')
    const results = await controller.publish(changes).catch(() => changes.map(() => 'unknown' as const))
    const resolved = new Map(changes.map(({ request }, i) => [request.operationId, results[i]!]))
    setAttempts(prior => prior.map(item => {
      const status = resolved.get(item.request.operationId)
      // A lost connection during a retry tells us nothing about the earlier write.
      if (!status || item.status === 'unknown' && status === 'denied') return item
      return { ...item, status }
    }))
    setStage('receipt')
  }

  function content({ scope, candidates, offset, undo }: Page) {
    const ready = candidates.filter(item => item.offer.status === 'ready')
    const saved = candidates.filter(item => item.offer.status === 'undoable')
    const options = undo ? saved : ready
    const selected = options.filter(item => item.checked)
    const editing = stage === 'edit'
    const complete = stage === 'receipt'
    const shown = editing ? options : selected
    const skipped = candidates.filter(({ offer }) => offer.status !== 'ready' && offer.status !== 'undoable')
    function turnPage(next: number) {
      for (const item of candidates) edits.current.set(item.row, item)
      void preview(scope, next)
    }
    const repeated = scope.repeated
    const update = (fn: (item: Candidate) => Candidate) =>
      setPage({ scope, offset, undo, candidates: candidates.map(item => item.offer.status === (undo ? 'undoable' : 'ready') ? fn(item) : item) })
    const reason = {
      protected: t('Existing title protected', '已有标题，已保护'),
      conflict: t('Rule changed. Refresh to check.', '规则已变动，请刷新核对'),
      unsupported: t('Host support or permission missing', '主机不支持或未授权'),
      unavailable: t('Unable to verify the original rule', '无法确认原规则'),
    }
    const unsupported = skipped.filter(item => item.offer.status === 'unsupported').length
    const result = {
      confirmed: undo ? t('Restored', '已恢复') : t('Saved', '已保存'),
      unchanged: t('No change', '未更改'),
      denied: t('Original Host or permission unavailable', '原主机或权限不可用'),
      conflict: t('Rule changed. Check the latest name.', '规则已变动，请核对最新名称'),
      unknown: t('Unconfirmed', '结果未确认'),
    }
    function review() {
      setAttempts(selected.map(item => ({
        row: item.row,
        request: item.offer.status === 'undoable'
          ? { operationId: mintObjectId(), appliedOperationId: item.offer.appliedOperationId, defaultTitle: item.offer.defaultTitle }
          : { operationId: mintObjectId(), title: proposed(item)! },
      })))
      setStage('review')
    }
    const confirmed = attempts.filter(item => item.status === 'confirmed')
    const valid = options.filter(eligible)
    const all = valid.length > 0 && valid.every(item => item.checked)
    const total = scope.rows.length
    return <>
      {editing ? <>
        <p>{scope.partial ? t('Loaded matches only', '仅已读取的匹配项') : t('Matching rules', '匹配规则')} · {total}
          {' · '}{t('Includes checks and other dates. Changes apply to the entire rule.', '含监督规则和其他日期。更名对整条规则生效。')}
          {total > AUTOMATION_PAGE_LIMIT && t(' Review one page at a time.', ' 每次仅确认当前页。')}</p>
        <div className="aw-naming-tools">
          <div role="group" aria-label={t('Naming action', '命名操作')}>
            <button type="button" aria-pressed={!undo} onClick={() => setPage({ scope, offset, candidates, undo: false })}>
              {t('Suggestions', '命名建议')} {ready.length}
            </button>
            <button type="button" aria-pressed={undo} onClick={() => setPage({ scope, offset, candidates, undo: true })}>
              {t('Restore defaults', '恢复默认名')} {saved.length}
            </button>
          </div>
          {valid.length > 0 && <button type="button" className="aw-name-select" onClick={() =>
            update(item => ({ ...item, checked: !all && eligible(item) }))}>
            {all ? t('Clear selection', '清除选择') : t('Select valid names', '全选有效名称')}
          </button>}
        </div>
      </> : <p role="status">{complete
        ? t('Confirmed', '已确认') + ' ' + confirmed.length + ' / ' + attempts.length
        : stage === 'saving' ? t('Waiting for receipts…', '正在等待回执…')
        : undo ? t('Remove these saved names and use the current defaults. Future changes to default names will follow automatically.',
          '移除以下已保存的名称并恢复当前默认名，以后继续跟随默认名变化。')
        : t('Save these public names for every date. Messages and timing stay unchanged. You can restore defaults later.',
          '为所有日期保存以下公开名称。消息和时间不变。之后可恢复默认名。')}</p>}
      <div className="aw-naming-list" key={stage + offset + String(undo)}>
        {!shown.length && <p>{undo ? t('No batch names to restore on this page.', '本页没有可撤回的批量名称。')
          : t('No default names to edit on this page.', '本页没有可编辑的默认名。')}</p>}
        {shown.map((item, index) => {
          const { row, offer, checked, draft } = item
          const status = attempts[index]?.status
          const title = proposed(item)
          const invalid = !undo && !title && (!!draft || checked)
          const same = !undo && title === row.title
          const identify = row.title + ' · ' + row.target.label + ' · ' + scope.hostName(row)
          return <div key={rowKey(row)} className="aw-naming-item" data-selected={editing && checked || undefined}>
            {editing && <input type="checkbox" checked={checked} aria-label={t('Select ', '选择 ') + identify}
              onChange={() => update(c => c === item ? { ...c, checked: !checked } : c)} />}
            <div>
              <small>{row.target.label} · {scope.hostName(row)} · {display.types[kindOf(row)]} · {automationRuleLabel(row)}</small>
              <b>{row.title}</b>
              {repeated.has(row.title) && <small>{ruleReference(row)}</small>}
              {editing && offer.status === 'ready' ? <>
                <input type="text" value={draft} aria-invalid={invalid || same} aria-label={t('New name for ', '新名称 ') + identify}
                  placeholder={t('Add the public purpose', '填写公开用途')}
                  onChange={event => {
                    const value = event.currentTarget.value
                    update(c => c === item ? { ...c, checked: true, draft: value } : c)
                  }} />
                <small data-tone={invalid ? 'warn' : undefined}>{invalid ? t('Use 1–80 characters on one line.', '请输入 1–80 个字符的单行名称。')
                  : same ? t('Already shown. Edit it to save a different name.', '与当前名称相同，修改后才可保存。')
                  : offer.reason === 'target-time' ? t('Based on target and time', '依据原对象和时间')
                  : offer.reason === 'target-kind' ? t('Based on target and task type', '依据原对象和任务类型')
                  : t('Purpose needed. Do not include private instructions.', '请补充用途，不要包含私密指令。')}</small>
              </> : <p className="aw-naming-next">→ {title}</p>}
              {complete && status && <small data-tone={status === 'confirmed' ? 'good' : status === 'unchanged' ? undefined : 'warn'}>
                {result[status]}</small>}
            </div>
          </div>
        })}
        {editing && !!skipped.length && <details open={!options.length}>
          <summary>{t('Skipped', '已跳过')} · {skipped.length}
            {unsupported > 0 && ' · ' + unsupported + ' ' + t('unsupported or not authorized', '条主机不支持或未授权')}</summary>
          {skipped.map(({ row, offer }) => <p key={rowKey(row)}>{row.title} · {scope.hostName(row)}
            {' · '}{offer.status !== 'ready' && offer.status !== 'undoable' && reason[offer.status]}</p>)}
        </details>}
      </div>
      {editing && total > AUTOMATION_PAGE_LIMIT && <div className="aw-naming-tools aw-naming-pages">
        <Button disabled={!offset} onClick={() => turnPage(offset - AUTOMATION_PAGE_LIMIT)}>{t('Previous', '上一页')}</Button>
        <small>{offset + 1}–{offset + candidates.length} / {total}</small>
        <Button disabled={offset + candidates.length >= total} onClick={() => turnPage(offset + AUTOMATION_PAGE_LIMIT)}>{t('Next', '下一页')}</Button>
      </div>}
      {complete && !!unresolved.length && <p data-tone="warn" role="status">
        {t('Retry sends only unconfirmed requests. Close keeps them here. Dismiss clears them. Verify on the original Host before submitting again.',
          '重试只发送未确认的原请求。关闭可保留，放弃重试会清除这些请求。再次提交前请先到原主机核实。')}</p>}
      <div className="aw-naming-tools">
        {editing ? <>
          <Button onClick={close}>{t('Cancel', '取消')}</Button>
          <Button className="aw-name-review" variant="primary" disabled={!selected.length || selected.some(item => !eligible(item))} onClick={review}>
            {t('Review changes', '核对更改')} · {selected.length}
          </Button>
        </> : complete ? <>
          <Button onClick={close}>{t('Close', '关闭')}</Button>
          {!!unresolved.length && <Button className="aw-name-dismiss" onClick={dismiss}>{t('Dismiss results', '放弃重试')}</Button>}
          {unresolved.length ? <Button className="aw-name-retry" variant="primary" onClick={() => void publish(unresolved)}>
            {t('Retry unconfirmed', '重试未确认项')} · {unresolved.length}
          </Button> : !undo && !!confirmed.length && <Button className="aw-name-undo" onClick={() => void preview({
            ...scope, partial: false, rows: confirmed.map(({ row, request }) => ({ ...row, title: 'title' in request ? request.title : row.title })),
          }, 0, confirmed)}>{t('Review undo', '预览撤回')}</Button>}
        </> : stage === 'review' && <>
          <Button className="aw-name-back" onClick={() => setStage('edit')}>{t('Back', '返回')}</Button>
          <Button className="aw-name-confirm" variant="primary" onClick={() => void publish(attempts)}>
            {undo ? t('Confirm restore', '确认恢复') : t('Save names', '保存名称')} · {selected.length}
          </Button>
        </>}
      </div>
    </>
  }

  return <>
    <button type="button" className="aw-name-trigger" aria-label={label} title={label} disabled={!retained && !rows.length}
      onClick={() => {
        onOpenChange(true)
        if (!retained) void preview({ rows, hostName, partial, repeated: repeatedTitles(rows) })
      }}>
      <Icon name="action.edit" size={16} /><span>{label}</span>
    </button>
    {open && <Sheet display={display} title={stage === 'receipt' ? t('Naming results', '命名结果') : label} onClose={close}>
      {stage === 'reading' || !page ? <p role="status">{t('Reading public names…', '正在读取公开名称…')}</p>
        : content(page)}
    </Sheet>}
  </>
}
