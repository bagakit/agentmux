import { useEffect, useRef, useState } from 'react'
import type { AgentSessionHistoryDescriptor } from '@agentmux/core'
import { formatAmuxObjectLink } from '@agentmux/core/sharing'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { searchFocus, FocusSearchLocation, FocusSearchMatch } from '../lib/focus-search'
import { highlightSearchText } from '../lib/focus-search-highlight'

type SearchResult = ReturnType<typeof searchFocus>
type UnplacedObject = SearchResult['unplaced'][number]
const kindName = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1)
const DisclosureIcon = semanticIconComponent('navigation.disclosure')
const AgentIcon = semanticIconComponent('object.agent')
const TerminalIcon = semanticIconComponent('object.terminal')
const BrowserIcon = semanticIconComponent('object.browser')
const FileIcon = semanticIconComponent('object.file')
const TabIcon = semanticIconComponent('object.tab')
const FolderIcon = semanticIconComponent('object.folder')
const HistoryIcon = semanticIconComponent('object.history')
const CopyLinkIcon = semanticIconComponent('action.copy-address')
const CopiedIcon = semanticIconComponent('status.completed')

const resultKindIcon = (kind: string) => {
 if (kind === 'agent') return AgentIcon
 if (kind === 'terminal') return TerminalIcon
 if (kind === 'browser') return BrowserIcon
 if (kind === 'file') return FileIcon
 if (kind === 'space' || kind === 'zone') return FolderIcon
 return TabIcon
}

/** Known identity equality only demotes a display fallback; it never changes matching. */
export const focusSearchResultName = (name: string | undefined, ids: readonly (string | null)[]) => name?.trim() && !ids.includes(name) ? name : undefined

function matchCueText(match: FocusSearchMatch | undefined): string | null {
 if (!match || match.field === 'title') return null
 if (match.label?.trim()) return match.label.trim()
 if (match.field === 'activity') return 'Activity'
 if (match.field === 'identity') return 'ID'
 return 'Context'
}

function textContainsQuery(text: string | undefined, query: string | undefined): boolean {
 const needle = query?.trim()
 return Boolean(needle && text && text.toLocaleLowerCase().includes(needle.toLocaleLowerCase()))
}

function effectiveLocationCue(location: FocusSearchLocation, title: string, query: string | undefined): string | null {
 const direct = matchCueText(location.match)
 if (direct) return direct
 if (location.match?.field === 'title' && query?.trim() && !textContainsQuery(title, query)) {
  const originalTitle = focusSearchResultName(location.name, [location.reference.regionId, location.reference.tabId, location.sessionId])
  if (originalTitle && textContainsQuery(originalTitle, query)) return `Tab: ${originalTitle}`
  return 'Matched name'
 }
 return null
}

function locationLink(location: FocusSearchLocation, preferRegion = false): string {
 if (!preferRegion && location.kind === 'agent' && location.sessionId) {
  return formatAmuxObjectLink({ kind: 'agent', agentSessionId: location.sessionId })
 }
 return formatAmuxObjectLink({ kind: 'region', regionId: location.reference.regionId })
}

function unplacedLink(object: UnplacedObject): string {
 if (object.kind === 'space') return formatAmuxObjectLink({ kind: 'space', spaceId: object.id })
 if (object.kind === 'zone') return formatAmuxObjectLink({ kind: 'zone', zoneId: object.id })
 if (object.kind === 'tab') return formatAmuxObjectLink({ kind: 'tab', tabId: object.id })
 return formatAmuxObjectLink({ kind: 'region', regionId: object.id })
}

export function groupFocusSearchLocations(locations: readonly FocusSearchLocation[], groupKeyFor: (location: FocusSearchLocation) => string | null) {
 const groups: { key: string | null; items: FocusSearchLocation[] }[] = []
 const byKey = new Map<string, { key: string; items: FocusSearchLocation[] }>()
 for (const location of locations) {
  const key = groupKeyFor(location)
  if (!key) { groups.push({ key: null, items: [location] }); continue }
  const existing = byKey.get(key)
  if (existing) { existing.items.push(location); continue }
  const bucket = { key, items: [location] }
  byKey.set(key, bucket)
  groups.push(bucket)
 }
 return groups
}

/** Original object results share one reading area; details never change their targets. */
export function FocusSearchLocations({ result, query: rawQuery, sections = 'all', embedded = false, hideIssue = false, onSelect, onRead, onCopyLink, describeLocation, nameLocation, nameSource, nameUnplaced, groupKeyLocation, activeAddress, activeIdForAddress, activeSourceKey, activeIdForSource, hidden }: {
 describeLocation(location: FocusSearchLocation): string
 nameLocation?(location: FocusSearchLocation): string | undefined
 nameSource?(source: AgentSessionHistoryDescriptor): string | undefined
 nameUnplaced?(object: UnplacedObject): string | undefined
 groupKeyLocation?(location: FocusSearchLocation): string | null
 result: SearchResult
 query?: string | undefined
 sections?: 'all' | 'locations' | 'history'
 embedded?: boolean
 hideIssue?: boolean
 onSelect(location: FocusSearchLocation): void
 onRead?: (source: AgentSessionHistoryDescriptor, trigger: HTMLButtonElement, name?: string) => void
 onCopyLink?: (uri: string) => Promise<boolean> | boolean
 activeAddress?: string | null | undefined
 activeIdForAddress?: ((address: string) => string | undefined) | undefined
 activeSourceKey?: string | null | undefined
 activeIdForSource?: ((sourceKey: string) => string | undefined) | undefined
 hidden?: boolean
}) {
 const query = rawQuery?.trim()
 const [collapsed, setCollapsed] = useState(false)
 const [copiedKey, setCopiedKey] = useState<string | null>(null)
 const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
 useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current) }, [])

 const triggerCopy = async (key: string, uri: string) => {
  if (!onCopyLink) return
  const ok = await onCopyLink(uri)
  if (!ok) return
  setCopiedKey(key)
  if (copyTimer.current) clearTimeout(copyTimer.current)
  copyTimer.current = setTimeout(() => setCopiedKey(current => current === key ? null : current), 1600)
 }

 const showLocations = sections === 'all' || sections === 'locations'
 const showHistory = sections === 'all' || sections === 'history'
 const locations = showLocations ? result.locations : []
 const unplaced = showLocations ? result.unplaced : []
 const sources = showHistory ? result.sources : []
 const issue = hideIssue ? null : result.issue
 const count = locations.length + unplaced.length + sources.length
 if (!count && !issue) return null

 const groupedLocations = groupFocusSearchLocations(locations, location =>
  groupKeyLocation ? groupKeyLocation(location) : (location.kind === 'agent' && location.sessionId ? location.sessionId : null))

 const renderCopyButton = (key: string, uri: string, label: string) => onCopyLink ? (
  <button type="button" className="focus-search-copy-link" data-focus-search-copy={uri} data-copied={copiedKey === key || undefined}
   aria-label={copiedKey === key ? `Copied ${label}` : `Copy ${label}`}
   title={copiedKey === key ? `Copied ${uri}` : `Copy ${uri}`}
   onClick={event => { event.stopPropagation(); void triggerCopy(key, uri) }}>
   {copiedKey === key ? <CopiedIcon size={13} aria-hidden="true" /> : <CopyLinkIcon size={13} aria-hidden="true" />}
  </button>
 ) : null

 const renderLocationRow = (location: FocusSearchLocation, grouped: boolean) => {
  const KindIcon = resultKindIcon(location.kind), label = kindName(location.kind)
  const title = focusSearchResultName(nameLocation?.(location), [location.reference.regionId, location.reference.tabId, location.sessionId])
   ?? focusSearchResultName(location.name, [location.reference.regionId, location.reference.tabId, location.sessionId]) ?? label
  const locationMeta = describeLocation(location)
  const cue = grouped ? null : effectiveLocationCue(location, title, query)
  const titleMatched = !grouped && location.match?.field === 'title' && textContainsQuery(title, query)
  const highlightTitle = titleMatched ? highlightSearchText(title, query) : title
  const metaText = grouped ? label : title === label ? locationMeta : `${locationMeta} · ${label}`
  const renderedMeta = !grouped && !titleMatched && textContainsQuery(metaText, query) ? highlightSearchText(metaText, query) : metaText
  const uri = locationLink(location, grouped)
  const isActive = Boolean(activeAddress && activeAddress === location.address)
  return <article className={`focus-search-result${grouped ? ' focus-search-result--grouped' : ''}${onCopyLink ? ' focus-search-result--with-copy' : ''}`}
   data-focus-search-result="location" data-focus-search-address={location.address} data-search-active={isActive || undefined} key={location.address}>
   <button type="button" id={activeIdForAddress?.(location.address)} className="focus-location-choice" data-search-active={isActive || undefined} onClick={() => onSelect(location)}>
    {!grouped ? <span className="focus-search-result__icon" aria-hidden="true"><KindIcon size={14} /></span> : null}
    <span className="focus-search-result__copy">
     <span className="focus-search-result__title-row">
      <strong>{grouped ? locationMeta : highlightTitle}</strong>
      {cue ? <span className="focus-search-match-cue" data-focus-search-match={location.match?.field}>{cue}</span> : null}
     </span>
     <small>{renderedMeta}</small>
    </span>
    <span className="focus-search-result__action">Open</span>
   </button>
   {renderCopyButton(`loc:${location.address}`, uri, grouped ? 'location link' : 'link')}
   <details className="focus-search-details"><summary className="focus-search-details__summary" aria-label="Location details"><DisclosureIcon size={11} aria-hidden="true" /><span>Details</span></summary><dl>
    <div><dt>Original name</dt><dd>{location.name}</dd></div><div><dt>Address</dt><dd>{location.address}</dd></div>
    <div><dt>Workspace</dt><dd>{location.reference.displayWorkspaceId}</dd></div><div><dt>Group</dt><dd>{location.reference.groupId}</dd></div>
    <div><dt>Tab</dt><dd>{location.reference.tabId}</dd></div><div><dt>Region</dt><dd>{location.reference.regionId}</dd></div>
    {location.sessionId ? <div><dt>Session</dt><dd>{location.sessionId}</dd></div> : null}
   </dl></details>
  </article>
 }

 return <section className={`focus-search-results${embedded ? ' focus-search-results--embedded' : ''}`} aria-label="Search results" hidden={hidden}>
  {!embedded ? <header>
   <button type="button" className="focus-search-results__toggle" aria-expanded={!collapsed} aria-label={collapsed ? 'Expand search results' : 'Collapse search results'} onClick={() => setCollapsed(value => !value)}>
    <DisclosureIcon size={12} aria-hidden="true" /><strong>Search results</strong><span>{count}</span>
   </button>
   <small>Independent of context filters</small>
  </header> : null}
  {issue ? <p role="status" className="focus-search-results__issue">{issue}</p> : null}
  {count && (embedded || !collapsed) ? <div className="focus-search-locations">
   {locations.length ? <section className="focus-search-section" aria-label="Matching original locations">
    <h3>Open locations <span>{locations.length}</span>{embedded ? <small className="focus-search-section__note">Independent of context filters</small> : null}</h3>
    {groupedLocations.map(group => {
     if (group.items.length < 2) return renderLocationRow(group.items[0]!, false)
     const primary = group.items[0]!
     const KindIcon = resultKindIcon(primary.kind), label = kindName(primary.kind)
     const groupTitle = focusSearchResultName(nameLocation?.(primary), [primary.reference.regionId, primary.reference.tabId, primary.sessionId])
      ?? focusSearchResultName(primary.name, [primary.reference.regionId, primary.reference.tabId, primary.sessionId]) ?? label
     const cue = effectiveLocationCue(primary, groupTitle, query)
     const highlighted = primary.match?.field === 'title' && textContainsQuery(groupTitle, query) ? highlightSearchText(groupTitle, query) : groupTitle
     const uri = locationLink(primary, false)
     return <div className="focus-search-location-group" data-focus-search-group={group.key!} key={group.key!}>
      <div className="focus-search-location-group__header">
       <span className="focus-search-result__icon" aria-hidden="true"><KindIcon size={14} /></span>
       <strong className="focus-search-location-group__title">{highlighted}</strong>
       {cue ? <span className="focus-search-match-cue" data-focus-search-match={primary.match?.field}>{cue}</span> : null}
       <span className="focus-search-location-group__count">{group.items.length} locations</span>
       {renderCopyButton(`grp:${group.key!}`, uri, 'agent link')}
      </div>
      <div className="focus-search-location-group__items">
       {group.items.map(item => renderLocationRow(item, true))}
      </div>
     </div>
    })}
   </section> : null}
   {unplaced.length ? <section className="focus-search-section" aria-label="Objects without confirmed locations"><h3>No confirmed location <span>{unplaced.length}</span></h3>{unplaced.map(object => {
    const KindIcon = resultKindIcon(object.kind), label = kindName(object.kind)
    const title = focusSearchResultName(nameUnplaced?.(object) ?? object.name, [object.id]) ?? label
    const uri = unplacedLink(object)
    return <article className={`focus-search-result${onCopyLink ? ' focus-search-result--with-copy' : ''}`} data-focus-search-result="unplaced" key={`${object.kind}:${object.id}`}>
    <div className="focus-search-result__identity"><span className="focus-search-result__icon" aria-hidden="true"><KindIcon size={14} /></span><span className="focus-search-result__copy"><strong>{highlightSearchText(title, query)}</strong><small>{title === label ? 'No confirmed open location' : `${label} · No confirmed open location`}</small></span></div>
    {renderCopyButton(`unp:${object.kind}:${object.id}`, uri, 'link')}
    <details className="focus-search-details"><summary className="focus-search-details__summary" aria-label="Object details"><DisclosureIcon size={11} aria-hidden="true" /><span>Details</span></summary><dl><div><dt>Original name</dt><dd>{object.name}</dd></div><div><dt>Kind</dt><dd>{object.kind}</dd></div><div><dt>Original ID</dt><dd>{object.id}</dd></div></dl></details>
   </article>
   })}</section> : null}
   {sources.length ? <section className="focus-search-section" aria-label="Matching retained conversations"><h3>Recorded conversations <span>{sources.length}</span></h3>{sources.map(source => {
    const sourceKey = JSON.stringify([source.hostId, source.agentSessionId])
    const displayName = focusSearchResultName(nameSource?.(source), [source.agentSessionId])
    const title = displayName ?? 'Recorded conversation'
    const uri = formatAmuxObjectLink({ kind: 'agent', agentSessionId: source.agentSessionId })
    const isActive = Boolean(activeSourceKey && activeSourceKey === sourceKey)
    return <article className={`focus-search-result${onCopyLink ? ' focus-search-result--with-copy' : ''}`} data-focus-search-result="conversation" data-focus-search-source={sourceKey} data-search-active={isActive || undefined} key={sourceKey}>
    <div className="focus-search-result__identity"><span className="focus-search-result__icon" aria-hidden="true"><HistoryIcon size={14} /></span><span className="focus-search-result__copy"><strong>{displayName ? highlightSearchText(title, query) : title}</strong><small>{source.hostId} · {source.state}</small></span></div>
    {onRead && source.state !== 'deleted' ? <Button type="button" id={activeIdForSource?.(sourceKey)} className="focus-search-result__read" onClick={event => onRead(source, event.currentTarget, displayName)}>Read conversation</Button> : null}
    {renderCopyButton(`src:${sourceKey}`, uri, 'agent link')}
    <details className="focus-search-details"><summary className="focus-search-details__summary" aria-label="Source details"><DisclosureIcon size={11} aria-hidden="true" /><span>Details</span></summary><dl>
     <div><dt>Host</dt><dd>{source.hostId}</dd></div><div><dt>Session</dt><dd>{source.agentSessionId}</dd></div>
     <div><dt>Workspace</dt><dd>{source.history?.workspacePath ?? 'Unrecorded'}</dd></div>
     <div><dt>Current native</dt><dd>{source.history?.nativeHandle?.sessionId ?? 'Unavailable'}</dd></div>
     {source.history?.observedNativeHandle ? <div><dt>Observed native</dt><dd>{source.history.observedNativeHandle.sessionId}</dd></div> : null}
     {source.history?.previousNativeHandle ? <div><dt>Previous native</dt><dd>{source.history.previousNativeHandle.sessionId}</dd></div> : null}
    </dl></details>
   </article>
   })}</section> : null}
  </div> : null}
 </section>
}
