import { useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, SearchInput } from '@agentmux/client-ui/input'
import type { HumanSource } from '@agentmux/core'
import reader from '@agentmux/client-ui/brand/illustrations/concepts/human-route-reader.webp'
import { SettingsNavigation } from '../SettingsNavigation'
import { HumanConnectorIcon, humanConnectorName, sourceCapabilities } from '../settings/context/HumanConnectorCatalog'
import { observeContext, useContextSyncUnavailable } from '../../lib/context-observation'
import { ContextSyncStatus } from '../ContextSyncStatus'
import { checkDetails, shortCheck } from '../settings/context/SourceCheck'
import { collectionTiming, hasPendingBackfill, sourceKey } from '../../lib/context-source'
import { savedSpanLabel } from '../settings/context/CollectionRange'
import { ConversationCollection, type DateDraft } from './ConversationCollection'
import { ConversationChoice, ConversationList } from './ConversationList'
import { ConversationAvatar } from './ConversationAvatar'
import { FindConversation, type OpenConversation } from './FindConversation'
import { useConversationCollection } from './useConversationCollection'
import { useEarlierPages } from './earlierPages'
import { bindHumanLinkRoom, receiveHumanLinks, type HumanLinkReading } from '../../lib/human-context-links'
import { CopyContextLink } from './CopyContextLink'
import { createReadingMemory, MessageTimeline, LocatedMessages } from './MessageTimeline'
import { MessageMediaSession } from './MessageContent'
import { SavedChatSearch } from './SavedChatSearch'
import { preview, readConversation, readSources, shortDate, useInboxPages, type Conversation } from './inboxPages'
import './HumanInbox.css'

function shortId(id: string) {
  return id.length > 24 ? id.slice(0, 9) + '…' + id.slice(-8) : id
}

function conversationTitle({ displayName, source }: HumanSource) {
  return displayName || shortId(source.channelId)
}

// A write receipt may omit decoration and a directory page has a shared
// thumbnail budget. Keep only these two fields from the same exact source.
function withKnownProfile(row: Conversation, prior?: Conversation): Conversation {
  if (!prior || sourceKey(row.source) !== sourceKey(prior.source)) return row
  const displayName = !row.displayName?.trim() && prior.displayName
  const avatarDataUrl = !row.avatarDataUrl && prior.avatarDataUrl
  return displayName || avatarDataUrl ? { ...row, ...(displayName && { displayName }), ...(avatarDataUrl && { avatarDataUrl }) } : row
}

function ConversationMark({ row }: { row: Conversation }) {
  return <span className="hi-mark" aria-hidden="true">
    <ConversationAvatar name={row.displayName} avatarDataUrl={row.avatarDataUrl} />
    <HumanConnectorIcon adapterId={row.source.adapterId} size={14} />
  </span>
}

function previewAuthor({ latest, selfSenderId }: Conversation) {
  if (!latest || latest.retained || latest.deleted || latest.kind === 'document') return
  return latest.senderId === selfSenderId ? 'You' : latest.senderName?.trim()
}

function ConversationRow({ row, selected, disambiguate, account, choose, collecting }: {
  row: Conversation; selected: boolean; disambiguate: boolean; account: string; choose(): void; collecting: boolean
}) {
  const { latest, source } = row
  const adapter = humanConnectorName(source.adapterId)
  const identity = [row.displayName, adapter, source.accountId, source.channelId].filter(Boolean).join(' · ')
  const author = previewAuthor(row)
  return <ConversationChoice row={row} label={disambiguate ? identity : conversationTitle(row)}>
    <button className="hi-row" type="button" aria-keyshortcuts="Shift+F10" aria-current={selected ? 'true' : undefined} onClick={choose}
      title={identity} aria-label={disambiguate ? identity : undefined}>
      <ConversationMark row={row} />
      <span className="hi-label">
        <span><bdi>{conversationTitle(row)}</bdi>{latest && <time title={new Date(latest.at).toLocaleString()}>{shortDate(latest.at)}</time>}</span>
        {disambiguate && <small>{adapter} · <bdi>{account}</bdi></small>}
        <span className="hi-preview">
          {collecting ? 'Collecting…' : <>
            {row.checkStatus?.issue ? <strong className="hi-retry-mark" title={row.checkStatus.issue}>Auto check failed · </strong> :
              row.issue ? <strong className="hi-retry-mark" title={row.issue}>Retry · </strong> :
              author && author !== row.displayName && <><bdi title={author}>{author}</bdi> · </>}
            <span dir="auto">{latest ? preview(latest) : row.collectedAt === null ? 'Not collected yet' : 'No saved records'}</span>
          </>}
        </span>
      </span>
    </button>
  </ConversationChoice>
}

export function HumanInbox({ active = true }: { active?: boolean }) {
  const navigation = useContext(SettingsNavigation)
  const [find, discover] = useState(false)
  const wasActive = useRef(active)
  const returning = active && !wasActive.current
  const hidden = !active || returning || find
  const list = useInboxPages(readSources, hidden)
  // Reattaching the local watch requests a read. Its initial frame alone
  // cannot make the old Host snapshot's running or scheduled state current.
  const interrupted = useContextSyncUnavailable()
  const [stale, retire] = useState<Conversation[]>()
  useLayoutEffect(() => {
    if (interrupted) retire(list.items)
    else if (stale && stale !== list.items) retire(undefined)
  }, [interrupted, list.items, stale])
  const [filter, search] = useState('')
  const [selected, choose] = useState<Conversation>()
  const [link, setLink] = useState<HumanLinkReading>()
  const room = useRef<HTMLElement>(null)
  const [linkVersion, reopen] = useState(0)
  const key = selected && sourceKey(selected.source)
  const [manage, settings] = useState<string>()
  const [across, searchChats] = useState<{ query: string; origin: HTMLElement }>()
  const { receipts, remember, linkedPreview, confirmPreview, collectPage, pause, refresh } = useConversationCollection()
  const [refreshKey, recheck] = useState(0)
  const [lookup, check] = useState<{ row: Conversation; failed?: boolean }>()
  const pinned = selected && list.next && !list.items.some(row => sourceKey(row.source) === key) ? selected : undefined
  const pending = useRef<{ previous: Conversation[]; accept(): void } | undefined>(undefined)
  function refreshLocal(mode: 'manual' | 'live') {
    pending.current = { previous: list.items, accept: () => refresh(mode) }
    // A collection receipt may be newer than the row first selected.
    choose(current)
    check(undefined)
    list.refresh()
    recheck(key => key + 1)
  }
  const [liveKey, advance] = useState(0)
  const pendingHistory = useRef<string | undefined>(undefined)
  // Record the reader at delivery. A collection may finish before the batch
  // timer fires, and switching conversations already opens a fresh reader.
  const noteChange = useEffectEvent((id?: string) => {
    if (key && (!id || id === key)) pendingHistory.current = key
    // The final receipt also reads this exact source, including on failure.
    return id !== undefined && id === key && collecting
  })
  const flushHistory = useEffectEvent((completed: boolean) => {
    if (collecting) return
    if (key && pendingHistory.current === key && !(completed && collected)) advance(n => n + 1)
    pendingHistory.current = undefined
  })
  const updateDirectory = useEffectEvent(() => {
    pending.current ??= { previous: list.items, accept: () => refresh('live') }
    choose(current)
    check(undefined)
    list.recheck()
  })
  useEffect(() => {
    if (!active) return
    let directory = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const release = observeContext(change => {
      if (change && change.kind !== 'source' && change.kind !== 'collection' && change.kind !== 'activity') return
      if (noteChange(change && sourceKey(change.source))) return
      if (change?.kind !== 'activity') directory = true
      timer ??= setTimeout(() => {
        timer = undefined
        if (directory) updateDirectory()
        directory = false
        flushHistory(false)
      }, 80)
    })
    return () => { release(); clearTimeout(timer) }
  }, [active])
  // Resume the visible task after scheduling its single refresh. Returning
  // to this surface does not dismiss a receipt that arrived while away.
  useLayoutEffect(() => {
    if (returning) refreshLocal('live')
    wasActive.current = active
  }, [active])
  useEffect(() => {
    const request = pending.current
    if (!request || request.previous === list.items) return
    pending.current = undefined
    request.accept()
    check(pinned && { row: pinned })
  }, [list.items, pinned])
  // The exact source owns this read. Other pages can finish in parallel
  // without retiring it. A directory row for this source supersedes it.
  useEffect(() => {
    if (hidden || !pinned || lookup?.row !== pinned || lookup.failed) return
    let current = true
    void readConversation(pinned.source).catch(() => undefined).then(item => {
      if (!current) return
      if (item) choose(withKnownProfile(item, pinned))
      check(item ? undefined : { row: pinned, failed: true })
    })
    return () => { current = false }
  }, [hidden, lookup, pinned])
  const [memory] = useState(createReadingMemory)
  const drafts = useRef(new Map<string, DateDraft>())
  const rows = useMemo(() => {
    const loaded = new Map(list.items.map(row => [sourceKey(row.source), row]))
    if (pinned && key) loaded.set(key, pinned)
    else if (key && loaded.has(key)) loaded.set(key, withKnownProfile(loaded.get(key)!, selected))
    for (const [key, receipt] of receipts) {
      const item = receipt.refreshed ?? receipt.item
      if (!item) continue
      const previous = loaded.get(key)
      // A write receipt describes collection, without the list's local preview.
      loaded.set(key, withKnownProfile({
        ...item,
        ...(!receipt.refreshed && previous?.capabilities && { capabilities: previous.capabilities }),
        ...(!receipt.refreshed && previous?.canPreviewImages && { canPreviewImages:true as const }),
        ...(!receipt.refreshed && previous?.canReadRichHistory && { canReadRichHistory:previous.canReadRichHistory }),
        ...(!receipt.refreshed && !item.latest && previous?.latest && previous.retention === item.retention && { latest: previous.latest })
      }, previous))
    }
    if (linkedPreview) {
      const linkedKey = sourceKey(linkedPreview.source)
      loaded.set(linkedKey, withKnownProfile(linkedPreview, loaded.get(linkedKey)))
    }
    return [...loaded.values()].sort((a, b) =>
      (b.latest?.at ?? -1) - (a.latest?.at ?? -1) || (b.latest?.sequence ?? 0) - (a.latest?.sequence ?? 0))
  }, [list.items, pinned, key, selected, receipts, linkedPreview])
  // Disambiguate names across the loaded directory, including filtered-out accounts.
  const { titleCounts, accountLabel, accountCaption } = useMemo(() => {
    const titleCounts = new Map<string, number>()
    const accounts = new Map<string, string | null>()
    const accountTitles = new Map<string, number>()
    const nameKey = (row: Conversation) => JSON.stringify([row.source.adapterId, row.source.accountId, conversationTitle(row)])
    for (const row of rows) {
      const title = conversationTitle(row)
      titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1)
      const name = nameKey(row)
      accountTitles.set(name, (accountTitles.get(name) ?? 0) + 1)
      const { accountId } = row.source
      const compact = shortId(accountId)
      if (!accounts.has(compact)) accounts.set(compact, accountId)
      else if (accounts.get(compact) !== accountId) accounts.set(compact, null)
    }
    const accountLabel = (id: string) => accounts.get(shortId(id)) === null ? id : shortId(id)
    function accountCaption(row: Conversation) {
      const label = accountLabel(row.source.accountId)
      return (accountTitles.get(nameKey(row)) ?? 0) > 1 ? label + ' · ' + shortId(row.source.channelId) : label
    }
    return { titleCounts, accountLabel, accountCaption }
  }, [rows])
  const [platform, filterBy] = useState('')
  const platforms = [...new Set(rows.map(row => row.source.adapterId))]
  const needle = filter.trim().toLowerCase()
  const visible = rows.filter(row => {
    const { source, displayName, latest } = row
    if (platform && platform !== source.adapterId) return false
    return !needle || [displayName, source.accountId, source.channelId, humanConnectorName(source.adapterId),
      previewAuthor(row), latest && preview(latest)].some(value => value?.toLowerCase().includes(needle))
  })
  const scope = needle || platform ? JSON.stringify([platform, needle]) : ''
  const scan = useEarlierPages(list, { scope, count: visible.length, limit: 5 }, hidden)
  // One automatic walk per settled filter. Paging, retry and stop never rearm it.
  const tried = useRef('')
  const begin = useEffectEvent(() => {
    tried.current = scope
    scan.start()
  })
  useEffect(() => { tried.current = '' }, [scope])
  const ready = !hidden && !!scope && !visible.length && !!list.next && !list.busy && !list.error
  useEffect(() => {
    if (!ready || tried.current === scope) return
    const timer = setTimeout(begin, 250)
    return () => clearTimeout(timer)
  }, [ready, scope])
  const status = key ? receipts.get(key) : undefined
  const current = rows.find(item => sourceKey(item.source) === key) ?? selected
  const collecting = status?.state === 'collecting'
  // A receipt may keep its feedback after the directory takes over the row.
  const receipt = status?.item
  const collected = !!receipt && !collecting && (status.state === 'saved' || receipt.revision !== selected?.revision)
  const readingRevision = collected ? receipt.revision : status?.readingRevision
  useEffect(() => { flushHistory(true) }, [key, collecting])
  const { document: isDocument, canBackfill } = sourceCapabilities(current?.source.adapterId, current?.capabilities)
  const failedPage = current?.enabled && current.issue
  // An operation receipt can outlive its retention setting. Only the current
  // source can describe what will be saved on the next check.
  const policyNote = status?.policyConfirmed && current?.retention === 'full'
    ? current.issue ? 'Saving message text is on. ' : 'Full messages enabled. '
    : ''
  const mode = current && collectionTiming(current)
  const pendingDates = current && hasPendingBackfill(current)
  const timingId = useId()
  const progress = mode === 'background' ? current?.checkStatus : undefined
  const outdated = interrupted || stale === list.items || !!list.error || !!lookup && lookup.row === current || status?.refreshed === null
  const automaticDetails = mode !== 'background' ? undefined : progress ? checkDetails(progress, outdated)
    : 'Automatic checks are configured. Current status unavailable.'
  const automatic = outdated ? 'Status unknown' : !progress ? undefined :
    progress.startedAt !== undefined ? 'Checking…' : progress.issue ? 'Check failed' :
    progress.lastSuccessAt !== undefined ? 'Checked ' + shortCheck(progress.lastSuccessAt) : 'Scheduled'
  const timing = mode === 'off' ? 'Collection off' : mode === 'on' ? 'On demand'
    : automatic ? 'Background · ' + automatic : failedPage ? 'Check source' : 'Background'
  const canImport = current?.enabled && canBackfill && (!failedPage || !current.more && !pendingDates)
  const needsText = canImport && current.retention === 'metadata'

  const returnTo = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    returnTo.current?.focus({ preventScroll: true })
    returnTo.current = null
  }, [key, across])

  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    const target = event.target
    const typing = target instanceof HTMLInputElement
    if (!typing && !(target instanceof HTMLButtonElement && target.matches('.hi-row'))) return
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.hi-row')]
    if (!buttons.length) return
    const index = buttons.findIndex(button => button === target)
    if (typing && event.key === 'Enter') buttons[0]!.click()
    else if (event.key === 'ArrowDown') buttons[Math.min(index + 1, buttons.length - 1)]!.focus()
    else if (event.key === 'ArrowUp') {
      if (index < 1) event.currentTarget.querySelector('input')?.focus()
      else buttons[index - 1]!.focus()
    } else return
    event.preventDefault()
  }

  const linked = link && key === sourceKey(link.item.source) ? link : undefined
  const openLink = useEffectEvent((reading: HumanLinkReading) => {
    const id = sourceKey(reading.item.source)
    if (!returning && receipts.get(id)?.state !== 'collecting') confirmPreview(reading.item)
    // A different chat mounts its own page. Exact messages already carry a
    // verified window, and resuming this surface already refreshes the reader.
    if (!returning && !reading.location && !linked?.location && id === key) {
      noteChange(id)
      flushHistory(false)
    }
    search('')
    filterBy('')
    settings(undefined)
    searchChats(undefined)
    discover(false)
    choose(reading.item)
    setLink(reading)
    reopen(n => n + 1)
  })
  useLayoutEffect(() => {
    if (active) return receiveHumanLinks(reading => openLink(reading))
  }, [active])
  useLayoutEffect(() => {
    if (active && linked && room.current && !across && !find && !manage) return bindHumanLinkRoom(linked, room.current)
  }, [active, linked, across, find, manage])

  function openSource(item: HumanSource, action: OpenConversation) {
    setLink(undefined)
    const id = sourceKey(item.source)
    search('')
    filterBy('')
    settings(action === 'review-text' ? id : undefined)
    searchChats(undefined)
    discover(false)
    choose(item)
    if (action === 'collect') void collectPage(item)
    else if (receipts.get(id)?.state !== 'collecting') {
      const message = action === 'scheduled' ? 'Saved. This Host will collect messages automatically.'
        : action === 'read' ? 'Opened saved history only. Existing collection settings were kept.' : ''
      remember({ item, state: 'opened', message })
    }
  }

  // Keep the reader and its unsaved date edit mounted while browsing the directory.
  const finder = find && <FindConversation collecting={source => receipts.get(sourceKey(source))?.state === 'collecting'}
    onBack={() => discover(false)} onOpen={openSource} />
  const inbox = <div className="human-inbox" data-reading={!!current || !!across} hidden={find}>
    <aside aria-label="Saved conversations" className="hi-rail" onKeyDown={navigate}>
      <header className="hi-tools hi-titlebar">
        <h2><SemanticIcon name="object.human-context" size={18} aria-hidden="true" />Human Context</h2>
        <button type="button" aria-label="Refresh conversations" title="Refresh local history" className="icon-button"
          disabled={list.busy} onClick={() => refreshLocal('manual')}>
          <SemanticIcon name="action.refresh" size={15} />
        </button>
      </header>
      {(!current || across) && <ContextSyncStatus />}
      <SearchInput aria-label="Search saved conversations" clearLabel="Clear conversation search"
        placeholder="Search saved chats" value={filter} onValueChange={search} />
      <div className="hi-filters">
        {platforms.length > 1 || platform ? <NativeSelect aria-label="Filter by connector" value={platform} onChange={e => filterBy(e.target.value)}>
          <option value="">All connectors</option>
          {platforms.map(id => <option key={id} value={id}>{humanConnectorName(id)}</option>)}
        </NativeSelect> : <h3>Conversations</h3>}
        <span>{visible.length} {needle || platform ? 'matched' : 'loaded'}</span>
      </div>
      {list.legacy && <small>Older Host · previews by last change</small>}
      <ConversationList rows={visible} caption={accountCaption} active={!hidden} open={(row, details) => {
        setLink(undefined)
        searchChats(undefined)
        choose(row)
        settings(details ? sourceKey(row.source) : undefined)
      }}>
        {visible.map(row => <ConversationRow key={sourceKey(row.source)} row={row} account={accountCaption(row)}
          disambiguate={(titleCounts.get(conversationTitle(row)) ?? 0) > 1} selected={!across && key === sourceKey(row.source)}
          collecting={receipts.get(sourceKey(row.source))?.state === 'collecting'}
          choose={() => {
            setLink(undefined)
            searchChats(undefined)
            if (key !== sourceKey(row.source)) { settings(undefined); choose(row) }
          }} />)}
        {list.error && <p role="alert">{list.error} <Button onClick={list.retry}>Retry</Button></p>}
        {!list.busy && !list.error && !visible.length && <p>{needle || platform ? <>
          {list.next ? 'No matches in loaded conversations.' : 'No matching saved conversations.'}
          <Button onClick={() => { search(''); filterBy('') }}>Clear filters</Button>
        </> : 'No saved conversations yet.'}</p>}
        {scan.running ? <p role="status">Searching saved conversations… <Button onClick={scan.stop}>Stop</Button></p> :
          list.busy ? <p role="status">Reading conversations… <Button onClick={list.retry}>Retry</Button></p> :
          list.next && !list.error && (scope
            ? <Button onClick={() => { tried.current = scope; scan.start() }}>Search more conversations</Button>
            : <Button onClick={list.more}>Load more conversations</Button>)}
      </ConversationList>
      <button className="hi-link hi-search-all" aria-pressed={!!across} onClick={event => {
        if (across) searchChats(undefined)
        else searchChats({ query: filter, origin: event.currentTarget })
      }}>
        <SemanticIcon name="action.search" size={14} aria-hidden="true" />Search all saved messages
      </button>
      <div className="hi-tools hi-rail-actions">
        <Button className="hi-find" onClick={() => discover(true)}>
          <SemanticIcon name="action.search" size={14} aria-hidden="true" />Find a conversation
        </Button>
        {navigation && <Button aria-label="Manage sources" title="Manage sources"
          onClick={() => navigation.open('context-sources')}>
          <SemanticIcon name="object.settings" size={14} aria-hidden="true" />Sources
        </Button>}
      </div>
    </aside>
    {across && <SavedChatSearch initial={across.query} conversations={rows} active={!hidden}
      backLabel={current ? 'Back to chat' : 'Back to conversations'} close={() => {
        returnTo.current = across.origin
        searchChats(undefined)
      }} />}
    {current && key ? <section ref={room} className="hi-room" aria-label="Conversation" hidden={!!across} onKeyDown={event => {
      if (manage === key && event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) settings(undefined)
    }}>
      <div className="hi-tools hi-room-head">
        <button className="hi-link hi-back" data-to-chat={manage === key || undefined} aria-label={manage === key ? 'Back to chat' : 'Back to conversations'}
          onClick={event => {
            if (manage === key) return settings(undefined)
            const inbox = event.currentTarget.closest('.human-inbox')
            returnTo.current = inbox?.querySelector<HTMLElement>('.hi-row[aria-current]') ?? inbox?.querySelector('input') ?? null
            setLink(undefined)
            choose(undefined)
          }}>
          <SemanticIcon name="navigation.back" size={16} aria-hidden="true" />{manage === key ? 'Back to chat' : 'Conversations'}
        </button>
        <div className="hi-room-heading">
          <ConversationMark row={current} />
          <div className="hi-room-title">
            <div className="hi-room-name">
              <h3 title={current.displayName || current.source.channelId}><bdi>{conversationTitle(current)}</bdi></h3>
              <CopyContextLink source={current.source} />
            </div>
            <button className="hi-identity" aria-label="Conversation information and collection settings" aria-describedby={timingId}
              title={[humanConnectorName(current.source.adapterId), current.source.accountId, current.source.channelId, automaticDetails, !progress && current.collectedAt !== null &&
                'Checked ' + new Date(current.collectedAt).toLocaleString()].filter(Boolean).join(' · ')} aria-expanded={manage === key}
              onClick={() => settings(manage === key ? undefined : key)}>
              <span className="hi-scope">
                <span title={current.source.accountId}>{humanConnectorName(current.source.adapterId)} · <bdi>{accountLabel(current.source.accountId)}</bdi></span>
                <span id={timingId} className="hi-timing" data-warning={outdated || !!progress?.issue || undefined}>{timing}</span>
                <span>{isDocument ? 'Latest edit only' :
                  current.retention === 'metadata' ? 'Text saving off' : 'Text saving on'}</span>
                {(manage !== key || isDocument) && current.savedSpan !== undefined && <span title="Earliest and latest saved records may have gaps between them.">
                  {current.savedSpan && 'Saved span · '}{savedSpanLabel(current.savedSpan, true)}
                </span>}
              </span>
              <SemanticIcon name="status.info" size={13} aria-hidden="true" />
            </button>
          </div>
        </div>
        {current.enabled && manage !== key && <div className="hi-collect-actions">
          {!collecting && !isDocument && (pendingDates || canImport && (needsText || !current.more)) &&
            <Button disabled={collecting} onClick={() => settings(key)}>
              <SemanticIcon name={needsText ? 'action.download' : 'control.date-open'} size={14} aria-hidden="true" />
              {pendingDates ? 'Review dates' : needsText ? 'Import text…' : 'Choose dates'}
            </Button>}
          {!collecting && failedPage && current.more && !isDocument &&
            <Button onClick={() => void collectPage(current, { restartWindow: true })}
              title="Read this same period again from its first page. Saved messages stay in place.">Restart this window</Button>}
          {collecting ? <Button onClick={() => pause(key)} title="Pause after this page">Pause</Button> :
          !failedPage && <Button onClick={() => void collectPage(current)}
            title={needsText ? 'Check for new message details without saving text' : 'Continue from the current collection position'}>
            {current.more ? 'Collect next page'
              : pendingDates ? 'Resume backfill'
              : needsText ? 'Collect details' : 'Collect now'}
          </Button>}
        </div>}
      </div>
      {interrupted && <p className="hi-receipt" role="status">Reconnecting to local history. This view may be out of date.</p>}
      {progress?.issue && progress.issue !== current.issue && <div className="hi-collection-error">
        <p className="hi-receipt" role="alert"><strong>Automatic check · </strong>{progress.issue}</p>
      </div>}
      {(lookup?.failed && lookup.row === current || status?.refreshed === null && current !== linkedPreview) && <p className="hi-receipt" role="alert">
        Could not refresh this conversation’s settings. <Button onClick={() => {
          if (status?.item) remember({ ...status, item: status.item })
          else check({ row: current })
        }}>Retry</Button>
      </p>}
      {collecting ? <p className="hi-receipt" role="status">Collecting… {status.message}</p> : <>
        {status?.message && status.state !== 'failed' &&
          <p className="hi-receipt" data-saved={status.state === 'saved'} role="status">{policyNote}{status.message}</p>}
        {(status?.state === 'failed' || current.issue) && <div className="hi-collection-error">
          <p className="hi-receipt" role="alert">{status?.state === 'failed'
            ? policyNote + status.message
            : <><strong>{current.range ? 'Date backfill' : progress?.issue === current.issue ? 'Automatic check' : 'Regular check'} · </strong>{current.issue}</>}</p>
          {failedPage && manage !== key && <Button onClick={() => void collectPage(current)}>Retry page</Button>}
        </div>}
      </>}
      {manage === key && <ConversationCollection key={key} item={current} busy={collecting} automaticDetails={automaticDetails}
        draft={drafts.current.get(key)} onEdit={draft => drafts.current.set(key, draft)}
        collect={choice => {
          const draft = drafts.current.get(key)
          settings(undefined)
          void collectPage(current, choice).then(unconfirmed => {
            if (drafts.current.get(key) !== draft) return
            if (unconfirmed && draft) drafts.current.set(key, { ...draft, revision: unconfirmed })
            else drafts.current.delete(key)
          })
        }} />}
      <div className="hi-reading-pane" hidden={manage === key}>
        {linked?.location ? <LocatedMessages key={linkVersion}
            item={current} anchor={linked.location.anchor} initial={linked.location.initial} linked
            back={() => setLink(undefined)} refreshKey={refreshKey} liveKey={liveKey}
            hidden={hidden || !!across || manage === key} collected={collected} collecting={collecting} />
          : <MessageTimeline key={key} memory={memory} item={current} refreshKey={refreshKey} liveKey={liveKey} readingRevision={readingRevision}
            hidden={hidden || !!across || manage === key}
            searchAll={(query, origin) => searchChats({ query, origin })}
            collected={collected} collecting={collecting}
            onImport={canImport ? () => settings(key) : undefined} />}
      </div>
    </section> : <div className="hi-welcome" hidden={!!across}>
      <img src={reader} alt="" draggable={false} />
      <h3>{rows.length ? 'Select a conversation' : 'Read your saved chats here'}</h3>
      <p>{rows.length ? 'Reading saved messages here won’t mark them as read on the platform.'
        : 'Choose conversations to save on this device. You decide what to share.'}</p>
      {!rows.length && <Button variant="primary" onClick={() => discover(true)}>Find a conversation</Button>}
    </div>}
  </div>
  return <>{finder}<MessageMediaSession source={current?.source}>{inbox}</MessageMediaSession></>
}
