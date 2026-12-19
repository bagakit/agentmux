import { useId, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { SearchInput } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { DocumentOverlayPortal } from '../components/WindowOverlayHost'
import { currentCoreSpatialGraph, saveInputHistoryBlockRule, useAppStore } from '../store'
import { mainRegionReference, workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { workbenchNavigationTabs } from '../lib/workbench-navigation-catalog'
import { sameWorkbenchProjectionSelection, type WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { focusPrompts } from '../lib/focus-launch-input'
import { useLauncherState } from '../lib/launcher-state'
import { localRetainedInputs } from '../lib/local-retained-inputs'
import { useWorkbenchInputArchive } from '../lib/use-workbench-input-archive'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { useWorkbenchDocumentVisibility } from '../lib/workbench-window-registry'
import { describeInputHistoryRecord, filterBlockedInputHistory, inputHistoryFeed, type InputHistoryFilter, type InputHistoryRecord } from './input-history-feed'
import { inputHistoryContext, inputHistoryMotes } from './input-history-context'
import { useInputHistory } from './use-input-history'
import { InputHistoryCard } from './InputHistoryCard'
import './input-history.css'

const CloseIcon = semanticIconComponent('action.close')
const BlockedPhrasesIcon = semanticIconComponent('object.blocked-phrases')
const pageSize = 36
const metrics: readonly { id: InputHistoryFilter; title: string }[] = [
  { id: 'all', title: 'All inputs' }, { id: 'draft', title: 'Drafts' }, { id: 'pending', title: 'Pending' },
  { id: 'confirmed', title: 'Confirmed' }, { id: 'other', title: 'Other' },
]
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' })

function draftLocations(tabs: ReturnType<typeof workbenchNavigationTabs>, catalog: ReturnType<typeof workbenchSelectionCatalog>) {
  const exact = new Map<string, WorkbenchProjectionSelection | null>()
  for (const location of catalog.locations) {
    const region = tabs[location.tabId]?.regions[location.regionId]
    if (region?.kind !== 'agent' && region?.kind !== 'launcher') continue
    const keys = region.kind === 'agent' ? [region.regionId, region.sessionId] : [region.regionId]
    for (const key of keys) {
      const previous = exact.get(key)
      exact.set(key, previous === undefined || sameWorkbenchProjectionSelection(previous, location) ? location : null)
    }
  }
  return exact
}

function groupByDate(records: readonly InputHistoryRecord[]) {
  const days = new Map<string, InputHistoryRecord[]>()
  for (const record of records) {
    const date = record.at === undefined ? null : new Date(record.at)
    const key = date && Number.isFinite(date.getTime()) ? dateLabel.format(date) : 'Time unknown'
    const group = days.get(key)
    if (group) group.push(record)
    else days.set(key, [record])
  }
  return days
}

type OpenLocation = ((reference: WorkbenchProjectionSelection) => boolean | void) | undefined

function InputHistory({ initialFilter, onOpenLocation, onNavigated }: {
  initialFilter: InputHistoryFilter; onOpenLocation: OpenLocation; onNavigated(): void
}) {
  const [drafts, queues, graph] = useAppStore(useShallow(state => [state.agentComposerDrafts, state.agentSteerQueues, currentCoreSpatialGraph()] as const))
  const blockRules = useAppStore(state => state.inputHistoryBlockedPhrases)
  const [sessions, agentNames, localHostId] = useAppStore(useShallow(state => [state.sessions, state.agentNames, state.config?.hosts.find(host => host.kind === 'local')?.id] as const))
  const visibility = useWorkbenchDocumentVisibility(useWorkbenchDocument())
  const archive = useWorkbenchInputArchive(undefined, visibility)
  const history = useInputHistory(visibility)
  const metricId = useId()
  const rulesId = useId()
  const rulesButton = useRef<HTMLButtonElement>(null)
  const [manage, setManage] = useState(false)
  const [ruleIssue, setRuleIssue] = useState<string | null>(null)
  const ruleWrite = useRef(0)
  const phrases = useMemo(() => Object.keys(blockRules), [blockRules])
  const [filter, setFilter] = useState(initialFilter)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const [issue, setIssue] = useState<string | null>(null)
  const launches = useLauncherState(state => state.drafts)
  const local = useMemo(() => [...localRetainedInputs(drafts, queues, graph), ...focusPrompts(launches)],
    [drafts, queues, graph, launches])
  const records = useMemo(() => inputHistoryFeed(local, archive.entries, history.records), [local, archive.entries, history.records])
  const tabs = useAppStore(state => workbenchNavigationTabs(state.tabs))
  const catalog = useAppStore(workbenchSelectionCatalog)
  const draftTargets = useMemo(() => draftLocations(tabs, catalog), [tabs, catalog])
  const motes = useMemo(() => inputHistoryMotes(graph), [graph])
  const { visible, hidden } = useMemo(() => filterBlockedInputHistory(records, blockRules), [records, blockRules])
  const counts = useMemo(() => {
    const values = { all: visible.length, draft: 0, pending: 0, confirmed: 0, other: 0 }
    for (const record of visible) values[record.status.filter]++
    return values
  }, [visible])
  const search = query.trim().toLocaleLowerCase()
  const searching = Boolean(search)
  const eligible = useMemo(() => filter === 'all' ? visible : visible.filter(record => record.status.filter === filter), [visible, filter])
  const searchBodies = useMemo(() => searching ? eligible.map(record => {
    const { searchText, attachments } = describeInputHistoryRecord(record, { search: true })
    return [searchText, ...attachments.map(name => name.toLocaleLowerCase())]
  }) : null, [eligible, searching])
  const searchContext = useMemo(() => searching ? eligible.map(record => {
    const context = inputHistoryContext(record, { sessions, agentNames }, motes, localHostId)
    return [context.agentName, context.moteName, context.providerName, record.source, record.status.label]
      .map(value => value?.toLocaleLowerCase())
  }) : null, [eligible, sessions, agentNames, motes, localHostId, searching])
  const matching = useMemo(() => searchBodies ? eligible.filter((_, index) =>
    searchBodies[index]?.some(value => value.includes(search)) ||
    searchContext?.[index]?.some(value => value?.includes(search))) : eligible, [eligible, searchBodies, searchContext, search])
  const shown = Math.min(matching.length, limit)
  const groups = useMemo(() => groupByDate(matching.slice(0, shown)), [matching, shown])
  const incomplete = Boolean(history.nextCursor || archive.nextCursor)
  const loading = archive.loading || history.loading
  const unavailable = history.coverage?.unavailableCount ?? 0
  const failed = history.error || archive.error || unavailable
  async function saveRule(change?: { phrase: string; blocked: boolean }) {
    const write = ++ruleWrite.current
    if (change) rulesButton.current?.focus()
    try {
      await saveInputHistoryBlockRule(change)
      if (write === ruleWrite.current) setRuleIssue(null)
    } catch (cause) {
      if (write === ruleWrite.current) setRuleIssue(presentError(cause))
    }
  }
  function continueDraft(key: string) {
    const state = useAppStore.getState()
    const reference = draftLocations(state.tabs, workbenchSelectionCatalog(state)).get(key)
    if (state.agentComposerDrafts[key] && reference && onOpenLocation && onOpenLocation(reference) !== false &&
      sameWorkbenchProjectionSelection(mainRegionReference(useAppStore.getState().workbenchSpaceSelection), reference)) onNavigated()
    else setIssue('The original draft location could not be opened. You can still read and copy its contents.')
  }

  return <>
    <div className="focus-input-history__toolbar">
      <div className="focus-input-history__metrics" role="group" aria-label="Filter by input status">
        {metrics.map(metric => <button type="button" key={metric.id} aria-label={metric.title} aria-describedby={metricId + metric.id}
          title={metric.id === 'confirmed' ? 'Agent acceptance confirmed' : undefined} aria-pressed={filter === metric.id} data-filter={metric.id}
          onClick={() => { setFilter(metric.id); setLimit(pageSize) }}>
          <span>{metric.title}</span><strong id={metricId + metric.id}>{counts[metric.id].toLocaleString()}</strong>
        </button>)}
      </div>
      {visible.length ? <div className="focus-input-history__distribution" aria-hidden="true">
        {metrics.slice(1).filter(metric => counts[metric.id] > 0).map(metric => <span key={metric.id} data-filter={metric.id} style={{ flexGrow: counts[metric.id] }} />)}
      </div> : null}
      <div className="focus-input-history__tools">
        <SearchInput className="focus-input-history__search" aria-label="Search input history" clearLabel="Clear input history search"
          aria-description="Search loaded messages, Agents, Motes and attachments"
          placeholder="Search input history…" value={query} onValueChange={value => { setQuery(value); setLimit(pageSize) }} />
        <Button ref={rulesButton} type="button" className="focus-input-history__manage" aria-expanded={manage}
          aria-controls={manage ? rulesId : undefined} onClick={() => setManage(value => !value)}>
          <BlockedPhrasesIcon size={14} aria-hidden="true" /> Blocked phrases{phrases.length ? <span>{phrases.length}</span> : null}
        </Button>
      </div>
      {manage ? <section className="focus-input-history__rules" id={rulesId} aria-label="Blocked phrases">
        <p>Matching uses the full message text. Drafts, pending inputs and messages with attachments stay visible.</p>
        {phrases.length ? <ul>{phrases.map(phrase => <li key={phrase}>
          <span dir="auto">{phrase}</span>
          <Button type="button" aria-label={`Unblock ${phrase}`} onClick={() => void saveRule({ phrase, blocked: false })}>Unblock</Button>
        </li>)}</ul> : <p>No blocked phrases.</p>}
      </section> : null}
      <div className="focus-input-history__scope">
        <span role="status">{shown} shown · {records.length} loaded
          {hidden ? ' · ' + hidden + ' hidden' : null}
          {loading ? ' · Reading sources…' : incomplete ? ' · More history to read' : null}
          {unavailable > 0 ? ' · ' + unavailable + (unavailable === 1 ? ' source incomplete' : ' sources incomplete') : null}
          {history.previouslyRead.size > 0 ? ' · Includes previously read records' : null}
        </span>
        <Button type="button" disabled={loading || !visibility} onClick={() => { void archive.refresh(); void history.refresh() }}>Refresh</Button>
      </div>
    </div>
    <div className="focus-input-history__scroll" tabIndex={0} role="region" aria-label="Input activity">
      {issue || failed || ruleIssue ? <div className="focus-input-history__issues">
        {issue ? <p role="status">{issue}</p> : null}
        {ruleIssue ? <div role="status"><p>Blocked phrases are active here. Saving is unconfirmed. {ruleIssue}</p>
          <Button type="button" onClick={() => void saveRule()}>Retry saving blocked phrases</Button></div> : null}
        {archive.error ? <div role="status"><p>{archive.error}</p><Button type="button" onClick={() => void archive.refresh()}>Retry local inputs</Button></div> : null}
        {history.error ? <div role="status"><p>{history.error}</p><Button type="button" onClick={() => void history.retry()}>Retry history</Button></div> : null}
        {unavailable > 0 ? <details><summary>{unavailable} {unavailable === 1 ? 'source is' : 'sources are'} incomplete or unavailable</summary>
          <ul>{history.coverage?.unavailable.map((item, index) => <li key={index}>{item.hostId ? item.hostId + ' · ' : ''}{item.source} · {item.message}</li>)}</ul>
        </details> : null}
      </div> : null}
      {!matching.length && !loading ? <p className="focus-input-history__empty">
        {hidden && !visible.length ? 'All loaded messages are hidden. Restore them in Blocked phrases.' :
          search || filter !== 'all' ? 'No matching visible inputs.' :
          incomplete || failed ? 'No inputs loaded from the available sources yet.' : 'No recorded inputs yet.'}
      </p> : null}
      {[...groups].map(([date, group]) => <section className="focus-input-history__day" key={date}>
        <h3>{date}<span>{group.length}</span></h3>
        {group.map(record => {
          const key = record.draftKey
          return <InputHistoryCard key={record.id} record={record} active={visibility} onTextRead={history.rememberText}
            previouslyRead={record.historyEvidenceIds?.some(id => history.previouslyRead.has(id)) ?? history.previouslyRead.has(record.id)}
            context={inputHistoryContext(record, { sessions, agentNames }, motes, localHostId)}
            onBlock={phrase => void saveRule({ phrase, blocked: true })}
            onContinue={key && onOpenLocation && draftTargets.get(key) ? () => continueDraft(key) : undefined} />
        })}
      </section>)}
      {matching.length > limit || incomplete ? <div className="focus-input-history__pagination">
        {matching.length > limit ? <Button type="button" onClick={() => setLimit(value => value + pageSize)}>Show more loaded inputs</Button> : null}
        {history.nextCursor ? <Button type="button" disabled={history.loading || !visibility} onClick={() => void history.loadMore()}>Load more history</Button> : null}
        {archive.nextCursor ? <Button type="button" disabled={archive.loading || !visibility} onClick={archive.loadEarlier}>Load earlier local inputs</Button> : null}
      </div> : null}
    </div>
  </>
}

export function InputHistoryPanel({ open, initialFilter, onOpenChange, onOpenLocation, onClose }: {
  open: boolean; initialFilter: InputHistoryFilter
  onOpenChange(open: boolean): void; onOpenLocation?: OpenLocation; onClose(restoreFocus: boolean): void
}) {
  const navigated = useRef(false)
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="dialog-surface focus-input-history" aria-describedby={undefined}
        onPointerDownCapture={event => event.stopPropagation()}
        onCloseAutoFocus={event => { event.preventDefault(); onClose(!navigated.current); navigated.current = false }}>
        <header className="focus-input-history__header">
          <div><Dialog.Title>Input history</Dialog.Title></div>
          <Dialog.Close asChild><IconButton type="button" aria-label="Close input history" title="Close"><CloseIcon size={16} /></IconButton></Dialog.Close></header>
        {open ? <InputHistory initialFilter={initialFilter} onOpenLocation={onOpenLocation}
          onNavigated={() => { navigated.current = true; onOpenChange(false) }} /> : null}
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
