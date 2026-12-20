import { Fragment, useCallback, useMemo, useRef, useState, useLayoutEffect, type KeyboardEvent } from 'react'
import { matchesAutomationQuery, type Query, type Row } from '@agentmux/automation'
import { Button } from '../components/Button.js'
import { IconButton } from '../components/IconButton.js'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import { SemanticIcon as Icon } from '../theme/semantic-icon.js'
import { Targets, targetIndex, targetKey } from './Targets.js'
import { agenda, localDay } from './agenda.js'
import { Batch, type BatchStart } from './Batch.js'
import { RuleButton, RuleDetail } from './Rule.js'
import { Sheet } from './Sheet.js'
import { Timeline, useDisplayTime } from './Timeline.js'
import { repeatedTitles, ruleReference, hasTime, kindOf, rowKey, views, presentation } from './display.js'
import type { AutomationWorkbenchProps, AutomationHostView, AutomationOccurrence } from './index.js'

function incomplete(host: AutomationHostView) {
  return (
    !host.page || !!host.issue || !host.page.coverage.length || host.page.coverage.some((c) => c.state !== 'complete')
  )
}
function hostNames(hosts: readonly AutomationHostView[]) {
  const counts = new Map<string, number>()
  for (const h of hosts) counts.set(h.label, (counts.get(h.label) ?? 0) + 1)
  return new Map(hosts.map((h) => [h.hostId, counts.get(h.label) === 1 ? h.label : h.label + ' · ' + h.hostId]))
}

type View = Query['view']

export function AutomationWorkbench({
  hosts,
  onCreate,
  onBack,
  onClose,
  onManage,
  onInspect,
  renderTarget,
  renderCalendar,
  calendarTimeZone,
  renderDetail,
  onRefresh,
  onMore,
  locale,
  batch,
}: AutomationWorkbenchProps) {
  const [view, setView] = useState<View | 'calendar'>(renderCalendar ? 'calendar' : 'all')
  const calendar = view === 'calendar' && !!renderCalendar
  const zone = calendar ? calendarTimeZone : undefined
  const display = useMemo(() => presentation(locale, zone), [locale, zone])
  const { t, types, tabs } = display
  const createLabel = t('Schedule message', '定时消息')
  const searchLabel = t('Search rules or targets', '搜索规则或目标')
  const [query, setQuery] = useState('')
  const [hostId, setHostId] = useState('')
  const [kind, setKind] = useState('')
  const [filters, setFilters] = useState(false)
  const [compact, setCompact] = useState(true)
  const [recipient, setRecipient] = useState<{ key: string; owner: string | undefined }>()
  const target = recipient?.key ?? ''
  const [day, setDay] = useState('')
  const [selected, setSelected] = useState<string>()
  const [occurrence, setOccurrence] = useState<AutomationOccurrence>()
  const [sheet, setSheet] = useState<BatchStart | 'coverage'>()
  const board = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const now = useDisplayTime()
  const filtered = !!(hostId || query || kind || day)
  const names = useMemo(() => hostNames(hosts), [hosts])
  const scope = useMemo(() => hosts.filter((host) => !hostId || hostId === host.hostId), [hosts, hostId])
  const pages = scope.filter((h) => h.page?.nextCursor)
  const partial = !scope.length || scope.some(incomplete) || !!pages.length
  const unavailable = hosts.filter((h) => h.issue || (!h.page && !h.loading))
  const loading = scope.some((h) => h.loading)
  const directory = useMemo(() => {
    const keys = new Map(scope.map((host) => [host.hostId, host.connectionKey]))
    const all = scope.flatMap((host) => host.page?.rows ?? [])
    const keyFor = (row: Row) => targetKey(row, keys.get(row.ref.hostId))
    return {
      all,
      keyFor,
      index: targetIndex(all, keyFor),
      repeated: repeatedTitles(all),
      selectionKey: (row: Row) => rowKey(row) + keyFor(row),
    }
  }, [scope])
  const groups = useMemo(() => {
    const search: Query = { scope: { kind: 'authorized' }, view: 'all', query }
    const needle = query.trim().toLowerCase()
    const { all, keyFor } = directory
    return views(
      all.filter(
        (row) =>
          (!target || target === row.target.kind || keyFor(row) === target) &&
          (!kind || kindOf(row) === kind) &&
          (!day || (hasTime(row) && localDay(row.nextEligibleAt) === day)) &&
          (!query || matchesAutomationQuery(search, row) || row.target.id.toLowerCase().includes(needle))
      ),
      now
    )
  }, [directory, target, day, kind, query, now])
  const plan = useMemo(() => view === 'all' ? agenda(groups.all, now, display) : undefined, [view, groups, now, display])
  const rows: readonly Row[] = view === 'calendar' ? groups.all : view === 'all' ? plan!.rows : groups[view]
  const current = selected && rows.find((row) => directory.selectionKey(row) === selected)
  const hostName = (row: Row) => names.get(row.ref.hostId) ?? row.ref.hostId
  const review = groups.attention.length
  const tabNames = Object.keys(tabs) as View[]
  const count = (key: View) => (key === 'attention' ? review : key === 'all' ? groups.all.length : undefined)
  const more = !!pages.length && !!onMore
  const continuations = more && pages.map(h => (
    <Button key={h.hostId} disabled={h.loading} onClick={() => onMore(h.hostId)}>
      {t('Load more', '加载更多')} · {names.get(h.hostId)}
    </Button>
  ))
  const enableBack = !sheet && !!(current || filters)

  useLayoutEffect(() => {
    if (selected && !current) setSelected(undefined)
  }, [selected, current])
  useLayoutEffect(() => {
    if (filters) search.current?.focus()
  }, [filters])
  useLayoutEffect(() => {
    if (!selected) return
    board.current?.querySelector<HTMLButtonElement>('.aw-detail-back button')?.focus({ preventScroll: true })
  }, [selected])

  const choose = useCallback(
    (row: Row, slot?: AutomationOccurrence) => {
      setOccurrence(slot)
      opener.current = board.current?.ownerDocument.activeElement as HTMLElement | null
      setSelected(directory.selectionKey(row))
      onInspect?.(row)
    },
    [onInspect, directory]
  )
  function back() {
    setSelected(undefined)
    const target = opener.current
    board.current?.ownerDocument.defaultView?.requestAnimationFrame(() => {
      if (target?.isConnected && target.offsetWidth) target.focus({ preventScroll: true })
      else list.current?.querySelector('button')?.focus({ preventScroll: true })
    })
  }
  const switchView = useCallback((next: View | 'calendar') => {
    setSelected(undefined)
    if (next === 'calendar') setDay('')
    setView(next)
    if (list.current) list.current.scrollTop = 0
  }, [])
  const changeTarget = useCallback(
    (key: string) => {
      const owner = directory.index.targets.get(key)?.row.ref.hostId
      setRecipient((prior) => prior?.key === key ? prior : { key, owner })
      setSelected(undefined)
      if (!calendar) switchView('all')
    },
    [directory.index, switchView, calendar]
  )
  function clearFilters() {
    setDay('')
    setHostId('')
    setQuery('')
    setKind('')
  }
  function keyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (
      sheet ||
      (e.defaultPrevented && e.key !== 'Escape') ||
      e.metaKey ||
      e.altKey ||
      e.ctrlKey ||
      isImeOwnedKeyboardEvent(e)
    )
      return
    const target = e.target as HTMLElement
    if (e.key === 'Escape' && enableBack) {
      e.preventDefault()
      e.stopPropagation()
      if (current) back()
      else if (query && target === search.current) setQuery('')
      else {
        setFilters(false)
        board.current?.querySelector<HTMLButtonElement>('.aw-filter-button')?.focus()
      }
    }
    if (e.key === '/' && !current && !target.closest('input,textarea,select,[contenteditable]')) {
      e.preventDefault()
      setFilters(true)
      search.current?.focus()
    }
    if (target.matches('.aw-rule') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      const direction = e.key === 'ArrowDown' ? 'nextElementSibling' : 'previousElementSibling'
      let next = target[direction]
      while (next && !next.matches('.aw-rule')) next = next[direction]
      if (next) (next as HTMLButtonElement).focus()
    }
  }
  const empty = loading
    ? t('Reading rules…', '正在读取规则…')
    : partial
      ? t('No matches in the loaded range.', '已读取范围内没有匹配的规则。')
      : filtered || target || view !== 'all'
        ? t('No matching rules.', '没有匹配的规则。')
        : t('No rules yet.', '还没有规则。')
  return (
    <div
      className="aw-board"
      ref={board}
      data-automation-back={enableBack || undefined}
      onKeyDown={keyDown}
      aria-label="Automation"
      role="region"
    >
      <header className="aw-header">
        {onBack && (
          <IconButton autoFocus aria-label={t('Back to session', '返回会话')} onClick={onBack}>
            <Icon name="navigation.back" size={17} />
          </IconButton>
        )}
        <h2>
          <Icon name="object.automation" size={24} />
          Automation
        </h2>
        <IconButton aria-label={t('Refresh', '刷新')} onClick={onRefresh}>
          <Icon name="action.refresh" size={17} />
        </IconButton>
        <button
          type="button"
          className="aw-coverage"
          onClick={() => setSheet('coverage')}
          title={t('Host coverage', '主机覆盖范围')}
        >
          <Icon name="object.host" size={16} />
          <span>
            {hosts.filter((h) => h.page && !h.issue).length} / {hosts.length} {t('hosts', '台主机')}
          </span>
          {unavailable.length ? (
            <b>
              {unavailable.length}
              {t(' unavailable', ' 台不可用')}
            </b>
          ) : hosts.some(incomplete) ? (
            <b>{t('Partial', '未读全')}</b>
          ) : null}
          <Icon name="navigation.down" />
        </button>
        <Button
          variant="primary"
          className="aw-create"
          aria-label={createLabel}
          title={createLabel}
          onClick={() => onCreate(directory.index.targets.get(target)?.row)}
        >
          <Icon name="action.create" size={17} />
          <span>{createLabel}</span>
        </Button>
        {onClose && (
          <IconButton aria-label={t('Close', '关闭')} onClick={onClose}>
            <Icon name="action.close" size={17} />
          </IconButton>
        )}
      </header>
      <div className="aw-stage" data-open={!!current}>
        <Targets
          index={directory.index}
          renderTarget={renderTarget}
          selected={target}
          onSelect={changeTarget}
          display={display}
          partial={partial}
          hosts={names}
        />
        <div className="aw-main">
          {!calendar && !compact && (
            <Timeline
              display={display}
              now={now}
              upcoming={groups.upcoming}
              repeated={directory.repeated}
              partial={partial}
              onChoose={(row) => {
                if (!rows.includes(row)) switchView('all')
                choose(row)
              }}
            />
          )}
          <div className="aw-bar">
            <div className="aw-tabs" role="group" aria-label={t('View', '视图')}>
              {renderCalendar && (
                <button type="button" aria-pressed={calendar} onClick={() => switchView('calendar')}>
                  {t('Team calendar', '团队日历')}
                </button>
              )}
              {tabNames.filter(key => !calendar || key === 'all' || key === 'attention').map((key) => (
                <button key={key} type="button" data-view={key} aria-pressed={view === key} onClick={() => switchView(key)}>
                  {key === 'all' && renderCalendar ? t('All rules', '全部规则') : tabs[key]}
                  {count(key) !== undefined && (
                    <small data-tone={key === 'attention' && review ? 'warn' : undefined}>{count(key)}</small>
                  )}
                </button>
              ))}
            </div>
            <div className="aw-tools">
              {!!batch?.receipts?.length && (
                <button type="button" onClick={() => setSheet({ kind: 'history' })}>
                  {t('Batches', '批次')} {batch.receipts.length}
                </button>
              )}
              <IconButton
                className="aw-filter-button"
                aria-label={t('Search and filter', '搜索与筛选')}
                aria-expanded={filters}
                data-active={filtered}
                onClick={() => setFilters(!filters)}
              >
                <Icon name="action.search" size={17} />
              </IconButton>
              {!calendar && batch && (
                <button
                  type="button"
                  className="aw-bulk"
                  disabled={!rows.length}
                  title={t('Batch actions', '批量管理')}
                  aria-label={t('Batch actions', '批量管理')}
                  onClick={() => setSheet({ kind: 'select', candidates: rows })}
                >
                  <Icon name="object.criteria" size={17} />
                  <span>{t('Batch actions', '批量管理')}</span>
                </button>
              )}
              {!calendar && <IconButton
                aria-label={compact ? t('Show timeline', '展开时间区') : t('Hide timeline', '收起时间区')}
                aria-expanded={!compact}
                onClick={() => setCompact(!compact)}
              >
                <Icon name={compact ? 'navigation.down' : 'navigation.up'} size={17} />
              </IconButton>}
            </div>
          </div>
          {filters && (
            <div className="aw-filters">
              <input
                type="search"
                ref={search}
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
                placeholder={searchLabel}
                aria-label={searchLabel}
              />
              <select
                value={hostId}
                onChange={(e) => {
                  const host = e.currentTarget.value
                  setHostId(host)
                  if (host && recipient?.owner && recipient.owner !== host) changeTarget('')
                }}
                aria-label={t('Host', '主机')}
              >
                <option value="">{t('All hosts', '全部主机')}</option>
                {hosts.map((h) => (
                  <option key={h.hostId} value={h.hostId}>
                    {names.get(h.hostId)}
                  </option>
                ))}
                {hostId && !names.has(hostId) && <option value={hostId}>{hostId}</option>}
              </select>
              <select value={kind} onChange={(e) => setKind(e.currentTarget.value)} aria-label={t('Type', '类型')}>
                <option value="">{t('All types', '全部类型')}</option>
                {Object.entries(types).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
              {!calendar && <label className="aw-date">
                {t('Next check', '下次检查')}
                <input type="date" value={day} onChange={(event) => setDay(event.currentTarget.value)} />
              </label>}
              <button type="button" onClick={clearFilters} disabled={!filtered}>
                {t('Clear', '清除筛选')}
              </button>
            </div>
          )}
          <div className="aw-results" data-calendar={calendar || undefined} ref={list} aria-busy={loading}>
            {filtered && !filters && (
              <button
                type="button"
                className="aw-active-filter"
                aria-label={t('Clear filters', '清除筛选')}
                onClick={clearFilters}
              >
                {[query, day, kind && types[kind as keyof typeof types], hostId && (names.get(hostId) ?? hostId)]
                  .filter(Boolean)
                  .join(' · ')}
                <Icon name="action.close" size={14} />
              </button>
            )}
            {calendar ? renderCalendar({
              rows, partial, loading, now, hostName, onChoose: choose,
              missingCalendars: scope.filter(h => h.calendarUnavailable).map(h => h.hostId),
              onViewRules: next => {
                setKind(next ?? '')
                switchView('all')
                board.current?.querySelector<HTMLButtonElement>('.aw-tabs [data-view="all"]')?.focus()
              }
            }) : rows.map((row) => (
              <Fragment key={rowKey(row)}>
                {plan?.headings.has(row) && <h3 className="aw-day">{plan.headings.get(row)}</h3>}
                <RuleButton
                  row={row}
                  reference={directory.repeated.has(row.title) ? ruleReference(row) : undefined}
                  selected={current === row}
                  now={now}
                  display={display}
                  host={hostName(row)}
                  onChoose={choose}
                />
              </Fragment>
            ))}
            {!calendar && !rows.length && (
              <div className="aw-empty">
                <p>{empty}</p>
                {(filtered || target || view !== 'all') && (
                  <Button
                    onClick={() => {
                      clearFilters()
                      changeTarget('')
                    }}
                  >
                    {t('View all', '查看全部')}
                  </Button>
                )}
                {partial && (
                  <Button onClick={() => setSheet('coverage')}>{t('Check host coverage', '查看主机范围')}</Button>
                )}
              </div>
            )}
            {calendar && more ? <div className="aw-calendar-more">{continuations}</div> : continuations}
          </div>
          <div className="aw-footer">
            <span role="status">
              {rows.length}
              {calendar ? t(' rules', ' 条规则') : t(' shown', ' 项')}
              {partial && ' · ' + t('Loaded range only', '仅已读取范围')}
              {loading ? ' · ' + t('Reading…', '读取中…') : more && ' · ' + t('More available', '还有更多')}
            </span>
            {!calendar && <time dateTime={new Date(now).toISOString()} title={display.calendar.format(now)}>
              {display.clock.format(now)} · {display.timeZone}
            </time>}
          </div>
        </div>
        {current && (
          <RuleDetail
            key={rowKey(current)}
            row={current}
            display={display}
            host={hostName(current)}
            now={now}
            onBack={back}
            onManage={() => onManage(current)}
          >
            {renderDetail?.(current, occurrence)}
          </RuleDetail>
        )}
      </div>
      {sheet === 'coverage' && (
        <Sheet display={display} title={t('Host coverage', '主机覆盖范围')} onClose={() => setSheet(undefined)}>
          {!hosts.length && <p>{t('No connected hosts.', '尚未连接主机。')}</p>}
          <div className="aw-items">
            {hosts.map((h) => (
              <div className="aw-item" key={h.hostId}>
                <div>
                  <b>
                    {h.label} · {h.hostId}
                  </b>
                  {h.issue && <span data-tone="warn">{h.issue}</span>}
                  {h.loading && <small>{t('Reading…', '读取中…')}</small>}
                  {!h.page && !h.issue && !h.loading && <span data-tone="warn">{t('Unavailable', '暂不可用')}</span>}
                  {h.page && (
                    <small>
                      {t('Read at ', '读取于 ')}
                      {display.stamp(h.page.asOf, now)}
                    </small>
                  )}
                  {h.page?.coverage.map((c) => (
                    <span key={c.source} data-tone={c.state === 'complete' ? 'good' : 'warn'}>
                      {c.source} ·{' '}
                      {c.state === 'complete'
                        ? t('Complete', '已读取')
                        : c.state === 'partial'
                          ? t('Partial', '未读全')
                          : t('Unavailable', '暂不可用')}
                      {c.issue && ' · ' + c.issue}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <Button onClick={onRefresh}>{t('Refresh', '刷新')}</Button>
        </Sheet>
      )}
      {sheet && sheet !== 'coverage' && batch && (
        <Batch
          hostName={hostName}
          start={sheet}
          controller={batch}
          display={display}
          onClose={() => setSheet(undefined)}
        />
      )}
    </div>
  )
}
