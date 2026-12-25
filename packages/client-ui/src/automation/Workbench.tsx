import { Fragment, useCallback, useMemo, useRef, useState, useLayoutEffect, type KeyboardEvent } from 'react'
import { matchesAutomationQuery, type Query, type Row } from '@agentmux/automation'
import { Button } from '../components/Button.js'
import { IconButton } from '../components/IconButton.js'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import { SemanticIcon as Icon } from '../theme/semantic-icon.js'
import { Targets, targetIndex, targetKey } from './Targets.js'
import { agenda, supervision } from './agenda.js'
import { automationTargetRole, filterOwner, liveFilterOwner, savedScope, type FilterKeys, type FilterRole } from './filters.js'
import { FilterChoice } from './FilterChoice.js'
import { Batch, type BatchStart } from './Batch.js'
import { CheckHeading, RuleButton, RuleDetail } from './Rule.js'
import { Naming } from './Naming.js'
import { Sheet } from './Sheet.js'
import { useRuleRename } from './RuleTitle.js'
import { Timeline, useDisplayTime } from './Timeline.js'
import { automationRuleLabel, repeatedTitles, ruleReference, hasTime, kindOf, rowKey, views, presentation } from './display.js'
import type { AutomationFilters, AutomationWorkbenchProps, AutomationHostView, AutomationOccurrence } from './index.js'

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
type Workspace = View | 'calendar' | 'checks'
type FilterGroup = 'query' | 'host' | 'kind' | 'role' | 'day'
const onlyChecks = (kinds: readonly string[]) => kinds.length > 0 && !kinds.includes('heartbeat') && !kinds.includes('schedule')
const onlySchedules = (kinds: readonly string[]) => kinds.length === 1 && kinds[0] === 'schedule'

export function AutomationWorkbench({
  hosts,
  onCreate,
  onBack,
  onClose,
  onManage,
  onRename,
  naming,
  onInspect,
  renderTarget,
  renderTargetAction,
  renderAgentLink,
  renderCalendar,
  renderSavedFilters,
  calendarTimeZone,
  renderDetail,
  onRefresh,
  onMore,
  locale,
  batch,
}: AutomationWorkbenchProps) {
  const [view, setView] = useState<Workspace>(renderCalendar ? 'calendar' : 'all')
  const calendar = view === 'calendar' && !!renderCalendar
  const checks = view === 'checks'
  const zone = calendarTimeZone
  const display = useMemo(() => presentation(locale, zone), [locale, zone])
  const { t, types, tabs } = display
  const createLabel = t('Schedule message', '定时消息')
  const searchLabel = t('Search rules or targets', '搜索规则或目标')
  const [query, setQuery] = useState('')
  const [selectedHosts, setHosts] = useState<FilterKeys>(() => new Map())
  const [kinds, setKinds] = useState<readonly string[]>([])
  const [selectedRoles, setRoles] = useState<readonly FilterRole[]>([])
  const roles = { receiver: t('Receives', '接收安排'), assigned: t('Assigns', '发出指派') }
  const [filters, setFilters] = useState<FilterGroup>()
  const [compact, setCompact] = useState(true)
  const [targets, setTargets] = useState<FilterKeys>(() => new Map())
  const [ruleDay, setDay] = useState('')
  const day = calendar || checks ? '' : ruleDay
  const [selected, setSelected] = useState<{ key: string; title: string; query: string }>()
  const [occurrence, setOccurrence] = useState<AutomationOccurrence>()
  const [sheet, setSheet] = useState<BatchStart | 'coverage' | 'naming'>()
  const board = useRef<HTMLDivElement>(null)
  const filterButton = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const date = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const now = useDisplayTime()
  const filtered = !!(selectedHosts.size || query || kinds.length || day || selectedRoles.length)
  const names = useMemo(() => hostNames(hosts), [hosts])
  const scope = useMemo(() => hosts.filter(host => {
    if (!selectedHosts.size) return true
    const owner = selectedHosts.get(host.hostId)
    return selectedHosts.has(host.hostId) && (!owner || filterOwner(host) === owner)
  }), [hosts, selectedHosts])
  const missingOwner = scope.length < selectedHosts.size
  const pages = scope.filter((h) => h.page?.nextCursor)
  const partial = missingOwner || !scope.length || scope.some(incomplete) || !!pages.length
  const unavailable = hosts.filter((h) => h.issue || (!h.page && !h.loading))
  const loading = scope.some((h) => h.loading)
  // Host and target are independent predicates. Changing one must not drop a selection in the other.
  const scopedIds = useMemo(() => new Set(scope.map(host => host.hostId)), [scope])
  const outsideHosts = useMemo(() => selectedHosts.size > 0 && targets.size > 0 &&
    Array.from(targets.values()).every(id => !!id && !selectedHosts.has(id)), [selectedHosts, targets])
  const directory = useMemo(() => {
    const keys = new Map(hosts.map((host) => [host.hostId, liveFilterOwner(host)]))
    const observed = new Map(hosts.map(host => [host.hostId, host.issue ? undefined : host.page?.asOf]))
    const all = hosts.flatMap((host) => host.page?.rows ?? [])
    const keyFor = (row: Row) => targetKey(row, keys.get(row.ref.hostId))
    return {
      all,
      observed,
      keyFor,
      index: targetIndex(all, keyFor),
      repeated: repeatedTitles(all),
      selectionKey: (row: Row) => rowKey(row) + keyFor(row),
    }
  }, [hosts])
  const soleTarget = targets.size === 1 ? targets.keys().next().value : undefined
  const destination = soleTarget ? directory.index.targets.get(soleTarget)?.row : undefined
  const saved = useMemo(() => filters && renderSavedFilters ? savedScope(hosts) : undefined,
    [filters, renderSavedFilters, hosts])
  const matching = useMemo(() => {
    const search: Query = { scope: { kind: 'authorized' }, view: 'all', query }
    const needle = query.trim().toLowerCase()
    const { all, keyFor } = directory
    return all.filter(row =>
      scopedIds.has(row.ref.hostId) &&
      (!targets.size || targets.has(row.target.kind) || targets.has(keyFor(row))) &&
      (!selectedRoles.length || selectedRoles.some(role => role === automationTargetRole(row))) &&
      (!kinds.length || kinds.includes(kindOf(row))) &&
      (!query || matchesAutomationQuery(search, row) || row.target.id.toLowerCase().includes(needle) ||
        automationRuleLabel(row).toLowerCase().includes(needle))
    )
  }, [directory, scopedIds, targets, kinds, query, selectedRoles])
  // The calendar has its own period. Rule tab counts always describe the list those tabs open.
  const ruleRows = useMemo(() => ruleDay ? matching.filter(row =>
    hasTime(row) && display.dayKey(row.nextEligibleAt) === ruleDay) : matching, [matching, display, ruleDay])
  const groups = useMemo(() => views(ruleRows, now), [ruleRows, now])
  const plan = useMemo(() => view === 'all' ? agenda(groups.all, now, display) : undefined, [view, groups, now, display])
  const watch = useMemo(() => checks ? supervision(matching, display) : undefined, [checks, matching, display])
  const rows: readonly Row[] = view === 'calendar' ? matching : view === 'checks' ? watch!.rows
    : view === 'all' ? plan!.rows : groups[view]
  const inView = selected && rows.find(row => directory.selectionKey(row) === selected.key)
  // An edit can remove its own match. Keep the original detail available without
  // inserting a nonmatching rule into the calendar or changing the saved search.
  const renamed = !inView && selected && query && query === selected.query
    ? directory.all.find(row => row.title !== selected.title && directory.selectionKey(row) === selected.key) : undefined
  const current = inView ?? renamed
  // Reconnection closes the detail. Only an explicit selection on the verified
  // original owner and receiver may recover an outstanding rename.
  const owner = current && hosts.find(host => host.hostId === current.ref.hostId)
  const editor = useRuleRename(current && owner
    ? rowKey(current) + targetKey(current, filterOwner(owner) ?? liveFilterOwner(owner)) : undefined, onRename)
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
    if (filters === 'query') search.current?.focus()
    if (filters === 'day') date.current?.focus()
  }, [filters])
  useLayoutEffect(() => {
    if (!selected) return
    board.current?.querySelector<HTMLButtonElement>('.aw-detail-back button')?.focus({ preventScroll: true })
  }, [selected])

  const choose = useCallback(
    (row: Row, slot?: AutomationOccurrence) => {
      setOccurrence(slot)
      opener.current = board.current?.ownerDocument.activeElement as HTMLElement | null
      setSelected({ key: directory.selectionKey(row), title: row.title, query })
      onInspect?.(row)
    },
    [onInspect, directory, query]
  )
  function back() {
    setSelected(undefined)
    const target = opener.current
    board.current?.ownerDocument.defaultView?.requestAnimationFrame(() => {
      if (target?.isConnected && target.offsetWidth) target.focus({ preventScroll: true })
      else if (renamed) (search.current ?? filterButton.current)?.focus({ preventScroll: true })
      else list.current?.querySelector('button')?.focus({ preventScroll: true })
    })
  }
  const switchView = useCallback((next: Workspace) => {
    setSelected(undefined)
    setView(next)
    if (list.current) list.current.scrollTop = 0
  }, [])
  const changeTarget = useCallback(
    (key: string, multiple = false) => {
      const owner = directory.index.targets.get(key)?.row.ref.hostId
      setTargets(prior => {
        if (!key) return new Map()
        if (!multiple) return new Map([[key, owner]])
        const next = new Map(prior)
        if (!next.delete(key)) next.set(key, owner)
        return next
      })
      setSelected(undefined)
      if (list.current) list.current.scrollTop = 0
    },
    [directory.index]
  )
  function changeHosts(ids: string[]) {
    const current = new Map(hosts.map(host => [host.hostId, filterOwner(host)]))
    const next = new Map(ids.map(id => [id, selectedHosts.get(id) ?? current.get(id)]))
    setHosts(next)
  }
  function filterKinds(next: string[], reset = false) {
    setKinds(next)
    if (calendar && onlyChecks(next)) switchView('checks')
    else if (checks && onlySchedules(next)) switchView('calendar')
    else if (reset) switchView(view)
  }
  function clearFilters() {
    setRoles([])
    setDay('')
    setHosts(new Map())
    setQuery('')
    setKinds([])
  }
  function applySaved(value: AutomationFilters) {
    const resolved = saved?.resolve(value)
    if (!resolved) return
    setTargets(resolved.targets)
    setQuery(value.query)
    setHosts(resolved.selectedHosts)
    setRoles(resolved.roles)
    setDay('')
    filterKinds(resolved.kinds, true)
    setFilters(undefined)
    filterButton.current?.focus()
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
    if (target.closest('.aw-filter-options')) return
    if (e.key === 'Escape' && calendar && !enableBack) {
      const backToPeriod = list.current?.querySelector<HTMLButtonElement>('[data-automation-calendar-back]')
      if (backToPeriod) {
        e.preventDefault()
        e.stopPropagation()
        backToPeriod.click()
      }
    }
    if (e.key === 'Escape' && enableBack) {
      e.preventDefault()
      e.stopPropagation()
      if (current) back()
      else if (query && target === search.current) setQuery('')
      else {
        setFilters(undefined)
        filterButton.current?.focus()
      }
    }
    if (e.key === '/' && !current && !target.closest('input,textarea,select,[contenteditable]')) {
      e.preventDefault()
      setFilters('query')
      search.current?.focus()
    }
    if (target.matches('.aw-rule') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      const direction = e.key === 'ArrowDown' ? 'nextElementSibling' : 'previousElementSibling'
      let next = (target.closest('.aw-rule-pair') ?? target)[direction]
      while (next && !next.matches('.aw-rule,.aw-rule-pair')) next = next[direction]
      const button = next?.matches('.aw-rule-pair') ? next.querySelector('.aw-rule') : next
      if (button) (button as HTMLButtonElement).focus()
    }
  }
  function activeFilter(group: FilterGroup, label: string, value: string, clear: () => void) {
    if (!value) return null
    const description = label + ' · ' + value
    return <span className="aw-active-filter" data-filter={group}>
      <button type="button" className="aw-filter-edit" title={description}
        aria-label={t('Edit ', '编辑') + description} onClick={() => {
          // The dialog reclaims focus if we remove the focused summary before mounting its menu.
          filterButton.current?.focus({ preventScroll: true })
          setFilters(group)
        }}>
        <span>{label}</span> <strong>{value}</strong>
      </button>
      <button type="button" className="aw-filter-clear" aria-label={t('Clear ', '清除') + label}
        onClick={() => { clear(); filterButton.current?.focus() }}>
        <Icon name="action.close" size={14} />
      </button>
    </span>
  }
  const calendarOnly = checks && onlySchedules(kinds)
  const empty = loading
    ? t('Reading rules…', '正在读取规则…')
    : partial
      ? t('No matches in the loaded range.', '已读取范围内没有匹配的规则。')
      : filtered || targets.size || view !== 'all'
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
        {naming && (
          <Naming controller={naming} display={display} rows={rows} partial={partial} hostName={hostName}
            open={sheet === 'naming'} onOpenChange={show => setSheet(show ? 'naming' : undefined)} />
        )}
        <Button
          variant="primary"
          className="aw-create"
          aria-label={createLabel}
          title={createLabel}
          onClick={() => onCreate(destination && scopedIds.has(destination.ref.hostId) ? destination : undefined)}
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
          renderTargetAction={renderTargetAction}
          selected={targets}
          onSelect={changeTarget}
          display={display}
          partial={hosts.some(host => incomplete(host) || !!host.page?.nextCursor)}
          hosts={names}
        />
        <div className="aw-main">
          {!calendar && !checks && !compact && (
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
                <button type="button" data-view="calendar" aria-pressed={calendar} onClick={() => switchView('calendar')}>
                  {t('Team calendar', '团队日历')}
                </button>
              )}
              {renderCalendar && (
                <button type="button" data-view="checks" aria-pressed={checks} onClick={() => switchView('checks')}>
                  {t('Checks', '监督与检查')}
                </button>
              )}
              {tabNames.filter(key => (!calendar && !checks) || key === 'all' || key === 'attention').map((key) => (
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
              <button
                type="button"
                ref={filterButton}
                className="aw-filter-button"
                aria-label={t('Search and filter', '搜索与筛选')}
                aria-expanded={!!filters}
                data-active={filtered}
                onClick={() => setFilters(filters ? undefined : 'query')}
              >
                <Icon name="action.search" size={17} />
                <span>{t('Filters', '筛选')}</span>
              </button>
              {!calendar && !checks && batch && (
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
              {!calendar && !checks && <IconButton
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
              <FilterChoice defaultOpen={filters === 'host'} label={t('Host', '主机')} all={t('All hosts', '全部主机')}
                options={Array.from(new Set([...names.keys(), ...selectedHosts.keys()]), value =>
                  ({ value, label: names.get(value) ?? value }))}
                selected={[...selectedHosts.keys()]} onChange={changeHosts} />
              <FilterChoice defaultOpen={filters === 'kind'} label={t('Type', '类型')} all={t('All types', '全部类型')}
                options={Object.entries(types).map(([value, label]) => ({ value, label }))}
                selected={kinds} onChange={filterKinds} />
              {renderCalendar && (
                <FilterChoice defaultOpen={filters === 'role'} label={t('Target role', '对象角色')} all={t('All roles', '全部角色')}
                  options={(Object.keys(roles) as FilterRole[]).map(value => ({ value, label: roles[value] }))}
                  selected={selectedRoles} onChange={setRoles} />
              )}
              {!calendar && !checks && <label className="aw-date">
                {t('Next check', '下次检查')}
                <input ref={date} type="date" value={day} onChange={(event) => setDay(event.currentTarget.value)} />
              </label>}
              <button type="button" onClick={() => { clearFilters(); setTargets(new Map()) }} disabled={!filtered && !ruleDay && !targets.size}>
                {t('Clear all', '清除全部条件')}
              </button>
              {saved && renderSavedFilters?.({
                value: saved.capture(query, selectedHosts, targets, kinds, selectedRoles),
                available: value => !!saved.resolve(value),
                onApply: applySaved,
              })}
            </div>
          )}
          <div className="aw-results" data-calendar={calendar || undefined} ref={list} aria-busy={loading}>
            {filtered && !filters && (
              <div className="aw-active-filters" role="group" aria-label={t('Active filters', '已用筛选')}>
                {activeFilter('query', t('Search', '搜索'), query, () => setQuery(''))}
                {activeFilter('host', t('Host', '主机'), Array.from(selectedHosts.keys(), id => names.get(id) ?? id).join(', '), () => setHosts(new Map()))}
                {activeFilter('kind', t('Type', '类型'), kinds.map(kind => types[kind as keyof typeof types]).join(', '), () => setKinds([]))}
                {activeFilter('role', t('Target role', '对象角色'), selectedRoles.map(role => roles[role]).join(', '), () => setRoles([]))}
                {activeFilter('day', t('Next check', '下次检查'), day, () => setDay(''))}
              </div>
            )}
            {outsideHosts && <div className="aw-excluded" role="status">
              {t('Selected targets are outside these hosts.', '所选对象不属于所选主机。')}
              <button type="button" onClick={() => setHosts(new Map())}>{t('Clear host filter', '清除主机筛选')}</button>
            </div>}
            {missingOwner && <div className="aw-empty" role="status">
              {t('Original host unavailable. Clear filters to choose another host.', '原主机暂不可用。清除筛选后可重新选择主机。')}
            </div>}
            {checks && <div className="aw-check-heading">
              <h3>{t('Next check', '下次检查')} · {display.timeZone}</h3>
              <span>{t('Latest result', '最近结果')}</span>
            </div>}
            {calendar ? renderCalendar({
              typeFilter: kinds.length === 1 ? kinds[0]! : '', typeFilters: kinds,
              isSelected: (row, slot) => current === row && slot?.at === occurrence?.at &&
                slot?.kind === occurrence?.kind && slot?.revision === occurrence?.revision && slot?.originalAt === occurrence?.originalAt,
              onViewChecks: () => {
                switchView('checks')
                board.current?.querySelector<HTMLButtonElement>('.aw-tabs [data-view="checks"]')?.focus()
              },
              rows, partial, loading, now, hostName, onChoose: choose,
              missingCalendars: scope.filter(h => h.calendarUnavailable).map(h => h.hostId),
              onViewRules: next => {
                if (next === 'event') setDay('')
                if (next) setKinds([next])
                switchView('all')
                board.current?.querySelector<HTMLButtonElement>('.aw-tabs [data-view="all"]')?.focus()
              }
            }) : rows.map((row) => (
              <Fragment key={rowKey(row)}>
                {watch?.headings.has(row) && <CheckHeading group={watch.headings.get(row)!} />}
                {plan?.headings.has(row) && <h3 className="aw-day">{plan.headings.get(row)}</h3>}
                <RuleButton
                  supervised={checks}
                  observedAt={checks ? directory.observed.get(row.ref.hostId) : undefined}
                  renderAgentLink={renderAgentLink}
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
                <p>{calendarOnly ? t('Scheduled messages appear on the team calendar.', '定时消息显示在团队日历中。') : empty}</p>
                {calendarOnly ? (
                  <Button onClick={() => {
                    switchView('calendar')
                    board.current?.querySelector<HTMLButtonElement>('.aw-tabs [data-view="calendar"]')?.focus()
                  }}>{t('View team calendar', '查看团队日历')}</Button>
                ) : (filtered || targets.size || view !== 'all') && (
                  <Button
                    onClick={() => {
                      clearFilters()
                      changeTarget('')
                      switchView('all')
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
              {calendar ? t(rows.length === 1 ? ' rule' : ' rules', ' 条规则') : t(' shown', ' 项')}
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
            renderAgentLink={renderAgentLink}
            observedAt={checks ? directory.observed.get(current.ref.hostId) : undefined}
            refreshChecks={checks ? onRefresh : undefined}
            key={selected?.key}
            editor={current.actions.includes('rename') ? editor : undefined}
            outsideQuery={!!renamed}
            occurrence={!!occurrence}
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
                      {t('Earliest read ', '最早读取于 ')}
                      {display.stamp(h.page.asOf, now)}
                    </small>
                  )}
                  {h.page?.coverage.map((c) => (
                    <span key={c.source} data-tone={c.state === 'complete' ? 'good' : 'warn'}>
                      {c.source === 'agent-names' ? t('Agent names', 'Agent 名称') : c.source === 'titles' ? t('Rule names', '规则名称') : c.source} ·{' '}
                      {c.state === 'complete'
                        ? t('Complete', '已读取')
                        : c.state === 'partial'
                          ? t('Partial', '未读全')
                          : t('Unavailable', '暂不可用')}
                      {c.issue === 'agent-names-unconfirmed' || c.issue === 'automation-titles-unconfirmed'
                        ? t(' · Refresh to search by the latest names.', ' · 刷新后可按最新名称搜索。')
                        : c.issue && ' · ' + c.issue}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <Button onClick={onRefresh}>{t('Refresh', '刷新')}</Button>
        </Sheet>
      )}
      {sheet && sheet !== 'coverage' && sheet !== 'naming' && batch && (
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
