import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { AgentSessionHistoryDescriptor } from '@agentmux/core'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useAppStore, type AppState } from '../store'
import type { AgentFocusHistoryEntry } from '../lib/agent-focus'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import type { FocusSearchLocation } from '../lib/focus-search'
import { focusHistorySourceNames, focusSearchLocations, type FocusSearchPlaces, type FocusSearchResult } from '../lib/focus-search-presentation'
import { useFocusHistorySearch } from '../lib/use-focus-history-search'
import { useFocusSearchNavigation, type FocusSearchOption, type FocusSearchSegment } from '../lib/use-focus-search-navigation'
import { CollaborationMapSearchInput, type MapSearchOption } from './CollaborationMapSearchInput'
import { FocusHistorySearch } from './FocusHistorySearch'
import { FocusSearchLocations } from './FocusSearchLocations'

const SearchIcon = semanticIconComponent('action.search')
const ClearIcon = semanticIconComponent('action.close')
const HistoryIcon = semanticIconComponent('object.conversation')
const segments = [
  { id: 'contexts', label: 'Contexts', title: undefined },
  { id: 'locations', label: 'Locations', title: 'Open locations and objects, independent of context filters' },
  { id: 'history', label: 'History', title: 'Recorded conversations and conversation body search' },
] as const
const copyLink = (uri: string) => copyTextToClipboard(uri, error => useAppStore.getState().reportError(error))

type TaskSearch = {
  input: RefObject<HTMLInputElement | null>
  query: string
  onQuery(value: string): void
  visible: boolean
  workfaceScan: boolean
  result: FocusSearchResult | null
  places: FocusSearchPlaces
  sources: readonly AgentSessionHistoryDescriptor[]
  visits: readonly AgentFocusHistoryEntry[]
  contextCount: number
  editing: boolean
  map: { choices: readonly MapSearchOption[]; target: AppState['collaborationMapTarget']; locate(id: string): void } | null
  tasks(): FocusSearchOption[]
  openMote(id: string): void
  openLocation(location: FocusSearchLocation): void
}

/** Own the active panel, its cursor and return focus. Switching panels keeps
 * the reader mounted. Only an explicit history action starts a body read. */
export function useFocusTaskSearch({
  input, query, onQuery, visible, workfaceScan, result, places, sources, visits, contextCount, editing, map, tasks, openMote, openLocation,
}: TaskSearch) {
  const term = query.trim(), mapMode = map !== null
  const history = useFocusHistorySearch(query, visible, sources)
  const [manualSegment, setManualSegment] = useState<FocusSearchSegment | null>(null)
  useEffect(() => { setManualSegment(mapMode ? 'contexts' : null) }, [term, workfaceScan, mapMode, map?.target])
  const sourceCount = result?.sources.length ?? 0
  const counts = {
    contexts: map?.choices.length ?? contextCount,
    locations: (result?.locations.length ?? 0) + (result?.unplaced.length ?? 0),
    history: sourceCount + (history.result?.hits.length ?? 0),
  }
  const preferred = editing ? 'contexts' : history.result ? 'history' : segments.find(({ id }) => counts[id] > 0)?.id
  const segment = term ? manualSegment ?? preferred ?? 'contexts' : 'contexts'
  const showingContexts = segment === 'contexts'
  const historyHidden = Boolean(term) && segment !== 'history'
  const reading = Boolean(history.result) && !historyHidden
  const locations = useMemo(() => segment === 'locations' && result ? focusSearchLocations(result, places) : null,
    [segment, result, places.catalog, places.rows, places.config, places.layouts, places.tabs])
  const names = useMemo(() => segment === 'history' && sourceCount ? focusHistorySourceNames(visits) : null,
    [segment, sourceCount, visits])
  const nameSource = (source: AgentSessionHistoryDescriptor) => names?.get(focusContextIdentityKey(source.hostId, source.agentSessionId))

  const origin = useRef<HTMLButtonElement | null>(null)
  const restoring = useRef(false)
  function startHistory(trigger?: HTMLButtonElement, source?: AgentSessionHistoryDescriptor) {
    origin.current = trigger ?? null
    if (term) setManualSegment('history')
    history.start(source, source && nameSource(source))
  }
  function closeHistory() {
    restoring.current = true
    history.close()
    if (manualSegment === 'history' && !history.result?.input.agentSessionId && !sourceCount) setManualSegment(null)
  }
  useLayoutEffect(() => {
    if (history.result || !restoring.current) return
    restoring.current = false
    const trigger = origin.current
    origin.current = null
    const target = trigger?.isConnected && !trigger.closest('[hidden], [inert]') ? trigger : input.current
    target?.focus({ preventScroll: true })
  }, [history.result, input])

  const navigation = useFocusSearchNavigation({
    input, query: term, manualSegment, mapMode, searchHistory: startHistory,
    enabled: visible && Boolean(term) && !reading,
    options() {
      if (showingContexts) return map ? [] : tasks()
      if (locations) return locations.groups.flatMap(group => group.items.map(location =>
        ({ kind: 'location' as const, key: location.address, location })))
      if (segment !== 'history' || !result) return []
      return result.sources.filter(source => source.state !== 'deleted')
        .map(source => ({ kind: 'source', key: focusContextIdentityKey(source.hostId, source.agentSessionId), source }))
    },
    activate(item, target) {
      switch (item.kind) {
        case 'location': return openLocation(item.location)
        case 'source': return startHistory(undefined, item.source)
        case 'mote': return openMote(item.id)
        case 'execution':
          // A result index can be reused. Only the highlighted occurrence owns this move and route.
          if (target && target.closest<HTMLElement>('[data-focus-card-key]')?.dataset.focusCardKey === item.key) target.click()
          return
      }
    },
  })
  const { active, optionId } = navigation
  const field = <>
    <label className="global-board-search"><SearchIcon size={13} />
      <CollaborationMapSearchInput inputRef={input} choices={visible && showingContexts ? map?.choices : undefined}
        onLocate={id => map?.locate(id)} aria-label="Search contexts" aria-activedescendant={optionId}
        placeholder="Find agents, IDs or links" title="Filter names, activity, paths and original object IDs or links. Use ↑/↓ and Enter to open a match, or ⌘Enter to search conversation history."
        value={query} onChange={event => onQuery(event.target.value)} onKeyDown={event => {
          navigation.onKeyDown(event)
          if (event.key !== 'Escape') return
          event.preventDefault(); event.stopPropagation()
          if (reading) closeHistory()
          else if (query) onQuery('')
          else input.current?.blur()
        }} />
      {query ? <button type="button" className="focus-search-clear" aria-label="Clear search" title="Clear search · Esc"
        onClick={event => { event.preventDefault(); event.stopPropagation(); onQuery(''); input.current?.focus({ preventScroll: true }) }}>
        <ClearIcon size={12} aria-hidden="true" />
      </button> : null}
    </label>
    {term ? <button type="button" className="focus-search-history-trigger" aria-label="Search retained conversation text"
      title="Search conversations · ⌘↵" onClick={event => startHistory(event.currentTarget)}>
      <HistoryIcon size={13} aria-hidden="true" /><span className="focus-search-history-trigger__label">History</span>
    </button> : null}
  </>
  const panels = <>
    {term ? <div className="focus-search-segments" role="tablist" aria-label="Search result views">
      {segments.map(({ id, label, title }) => <button key={id} type="button" role="tab" className="focus-search-segment"
        data-focus-search-segment={id} aria-selected={segment === id} title={title} onClick={() => setManualSegment(id)}>
        <span>{label}</span><span className="focus-search-segment__count">{counts[id]}</span>
      </button>)}
    </div> : null}
    {result?.issue ? <p role="status" className="focus-search-results__issue">{result.issue}</p> : null}
    {result && locations ? (counts.locations ? <FocusSearchLocations embedded hideIssue query={term} sections="locations" result={result}
      {...locations} onCopyLink={copyLink} activeAddress={active?.kind === 'location' ? active.key : null}
      activeIdForAddress={address => address === active?.key ? optionId : undefined} onSelect={openLocation} />
      : <p className="focus-project-lanes__empty"><span>No open locations or spatial objects match “{term}”.</span></p>) : null}
    <FocusHistorySearch embedded={segment === 'history'} hidden={historyHidden} search={history} active={visible && !historyHidden} onClose={closeHistory} />
    {segment === 'history' ? <div className="focus-search-history-view" hidden={reading}>
      <div className="focus-search-history-banner">
        <span>Search retained conversation text for “{term}”</span>
        <Button type="button" onClick={event => startHistory(event.currentTarget)}>Search history</Button>
      </div>
      {result && sourceCount ? <FocusSearchLocations embedded hideIssue hidden={reading} query={term} sections="history" result={result}
        onCopyLink={copyLink} activeSourceKey={active?.kind === 'source' ? active.key : null}
        activeIdForSource={key => key === active?.key ? optionId : undefined}
        onRead={(source, trigger) => startHistory(trigger, source)} nameSource={nameSource}
        describeLocation={() => 'Original location'} onSelect={openLocation} />
        : <p className="focus-project-lanes__empty"><span>No recorded conversation names match “{term}”. Search history to scan full conversation text.</span></p>}
    </div> : null}
  </>
  const alternatives = term && <>
    {counts.locations > 0 ? <button type="button" className="focus-project-lanes__switch" onClick={() => setManualSegment('locations')}>View {counts.locations} {counts.locations === 1 ? 'location' : 'locations'}</button> : null}
    {counts.history > 0 ? <button type="button" className="focus-project-lanes__switch" onClick={() => setManualSegment('history')}>View History ({counts.history})</button> : null}
  </>
  return { field, panels, alternatives, startHistory, showingContexts, navigation,
    clearQuery() { history.retainForLocalQuery(''); onQuery(''); input.current?.focus() },
  }
}
