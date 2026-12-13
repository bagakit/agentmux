import { useContext, useMemo, useState, useEffect, useRef } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, SearchInput } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { HumanSource } from '@agentmux/core'
import chart from '@agentmux/client-ui/brand/illustrations/concepts/human-source-map.avif'
import { SettingsNavigation } from '../SettingsNavigation'
import { api } from '../../lib/api'
import { HumanConnectorIcon, humanConnectorName, larkDocument } from '../settings/context/HumanConnectorCatalog'
import { sourceKey } from '../settings/context/ContextConversation'
import { savedSpanLabel } from '../settings/context/CollectionRange'
import { ConversationCollection, type CollectionChoice } from './ConversationCollection'
import { FindConversation } from './FindConversation'
import { MessageTimeline } from './MessageTimeline'
import { preview, readSources, shortDate, useInboxPages, type Conversation } from './inboxPages'
import './HumanInbox.css'

function shortId(id: string) {
  return id.length > 24 ? id.slice(0, 9) + '…' + id.slice(-8) : id
}

function conversationTitle({ displayName, source }: HumanSource) {
  return displayName || shortId(source.channelId)
}

function ConversationMark({ row }: { row: Conversation }) {
  const [broken, fail] = useState<string>()
  const name = conversationTitle(row).trim()
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? []
  const initials = words.length > 1 && /^[a-z]/i.test(words[0]!)
    ? words.slice(0, 2).map(word => Array.from(word)[0]).join('')
    : Array.from(words[0] ?? name).slice(0, 2).join('')
  return <span className="hi-mark" aria-hidden="true" data-tint={(name.charCodeAt(0) + name.length) % 5}>
    {row.avatarDataUrl && row.avatarDataUrl !== broken
      ? <img alt="" draggable={false} className="hi-avatar" src={row.avatarDataUrl} onError={() => fail(row.avatarDataUrl)} />
      : row.displayName ? initials.toUpperCase() : <SemanticIcon name="object.human-context" size={19} />}
    <HumanConnectorIcon adapterId={row.source.adapterId} size={14} />
  </span>
}

function ConversationRow({ row, selected, disambiguate, choose }: {
  row: Conversation; selected: boolean; disambiguate: boolean; choose(): void
}) {
  const { latest, source } = row
  const adapter = humanConnectorName(source.adapterId)
  const identity = [row.displayName, adapter, source.accountId, source.channelId].filter(Boolean).join(' · ')
  return <button className="hi-row" aria-current={selected ? 'true' : undefined} onClick={choose}
    title={identity} aria-label={disambiguate ? identity : undefined}>
    <ConversationMark row={row} />
    <span className="hi-label">
      <span><bdi>{conversationTitle(row)}</bdi>{latest && <time title={new Date(latest.at).toLocaleString()}>{shortDate(latest.at)}</time>}</span>
      {disambiguate && <small>{adapter} · <bdi>{shortId(source.accountId)}</bdi> · <bdi>{shortId(source.channelId)}</bdi></small>}
      <span dir="auto">{latest ? preview(latest) : row.collectedAt === null ? 'Not collected yet' : 'No saved records'}</span>
    </span>
  </button>
}

type Receipt = { item: Conversation; message: string; state: 'collecting' | 'failed' | 'saved' | 'opened' }

export function HumanInbox() {
  const navigation = useContext(SettingsNavigation)
  const list = useInboxPages(readSources)
  const [filter, search] = useState('')
  const [selected, choose] = useState<HumanSource>()
  const [manage, settings] = useState<string>()
  const [find, discover] = useState(false)
  const [receipts, report] = useState(new Map<string, Receipt>())
  const rows = useMemo(() => {
    const loaded = new Map(list.items.map(row => [sourceKey(row.source), row]))
    for (const [key, { item }] of receipts) loaded.set(key, item)
    return [...loaded.values()].sort((a, b) => (b.latest?.sequence ?? 0) - (a.latest?.sequence ?? 0))
  }, [list.items, receipts])
  // Disambiguate names across the loaded directory, including filtered-out accounts.
  const titleCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of rows) {
      const title = conversationTitle(row)
      counts.set(title, (counts.get(title) ?? 0) + 1)
    }
    return counts
  }, [rows])
  const [platform, filterBy] = useState('')
  const platforms = [...new Set(rows.map(row => row.source.adapterId))]
  const needle = filter.trim().toLowerCase()
  const visible = rows.filter(({ source, displayName, latest }) => (!platform || platform === source.adapterId) && (!needle ||
    [displayName, source.accountId, source.channelId, humanConnectorName(source.adapterId), latest && preview(latest)]
      .some(value => value?.toLowerCase().includes(needle))))
  const key = selected && sourceKey(selected.source)
  const status = key ? receipts.get(key) : undefined
  const current: Conversation | undefined = rows.find(item => sourceKey(item.source) === key) ?? selected
  const collecting = status?.state === 'collecting'
  const isDocument = current?.source.adapterId === larkDocument.id
  const canImport = current?.enabled && !isDocument && !current.issue
  const needsText = canImport && current.retention === 'metadata'

  // Keep the page cursor and every other conversation intact while this source changes.
  function remember(receipt: Receipt) {
    const key = sourceKey(receipt.item.source)
    report(last => new Map(last).set(key, receipt))
    if (receipt.state === 'collecting') return
    void api.userContext.call('context.sources', { source: receipt.item.source, previews: true }).then(({ sources }) => {
      const item = sources[0]
      if (item) report(last => last.get(key) === receipt ? new Map(last).set(key, { ...receipt, item }) : last)
    }, () => { /* The original receipt remains valid even if the optional preview cannot refresh. */ })
  }

  const imports = useRef(new Map<string, AbortController>())
  useEffect(() => {
    const active = imports.current
    return () => { for (const job of active.values()) job.abort() }
  }, [])

  async function collectPage(item: Conversation, choice: CollectionChoice = {}) {
    const { source } = item
    const id = sourceKey(source)
    if (!item.enabled || imports.current.has(id)) return
    const job = new AbortController()
    imports.current.set(id, job)
    remember({ item, message: '', state: 'collecting' })
    let confirmed = item
    let received = 0, written = 0, pages = 0
    const enable = choice.keepText && item.retention === 'metadata'
    try {
      if (enable) {
        confirmed = await api.userContext.call('context.source', {
          source, enabled: true, retention: 'full', expectedRevision: item.revision
        })
      }
      // Each response owns the next revision. Never resubmit dates, retry an uncertain write or
      // start another check beyond the finite window chosen by the user.
      while (!job.signal.aborted) {
        const { page, ...updated } = await api.userContext.call('context.collect', {
          source, expectedRevision: confirmed.revision, ...(!pages && choice.range && { range: choice.range })
        })
        if (updated.issue) {
          remember({ item: updated, message: updated.issue, state: 'failed' })
          return
        }
        if (!page) {
          remember({ item: updated, state: 'opened', message: 'No page receipt. Showing the latest saved messages.' })
          return
        }
        pages++
        received += page.received
        written += page.written
        const counts = !received ? 'No records returned'
          : received + ' received · ' + (written ? written + ' new or updated' : 'No changes')
        const more = updated.more && updated.coverage === 'partial' && updated.revision !== confirmed.revision
        if (!more || job.signal.aborted) {
          remember({ item: updated, message: (more ? 'Paused · ' : '') + counts, state: 'saved' })
          return
        }
        confirmed = updated
        remember({ item: updated, message: pages + (pages === 1 ? ' page · ' : ' pages · ') + counts, state: 'collecting' })
      }
      remember({ item: confirmed, message: 'Import paused.', state: 'opened' })
    } catch (error) {
      const reason = presentError(error) || 'Check the original source.'
      const message = enable && confirmed !== item ? 'Full messages enabled. Import unconfirmed. ' + reason : reason
      remember({ item: confirmed, message, state: 'failed' })
    } finally {
      imports.current.delete(id)
    }
  }

  function openSource(item: HumanSource, collect: boolean) {
    search('')
    filterBy('')
    settings(undefined)
    discover(false)
    choose(item)
    if (collect) void collectPage(item)
    else if (receipts.get(sourceKey(item.source))?.state !== 'collecting') {
      remember({ item, state: 'opened', message: 'Opened saved history only. Existing collection settings were kept.' })
    }
  }

  // Keep the reader and its unsaved date edit mounted while browsing the directory.
  const finder = find && <FindConversation collecting={source => receipts.get(sourceKey(source))?.state === 'collecting'}
    onBack={() => discover(false)} onOpen={openSource} />
  const inbox = <div className="human-inbox" data-reading={!!current} hidden={find}>
    <aside aria-label="Saved conversations" className="hi-rail">
      <header className="hi-tools hi-titlebar">
        <h2><SemanticIcon name="object.human-context" size={18} aria-hidden="true" />Human Context</h2>
        <button type="button" aria-label="Refresh conversations" title="Refresh local history" className="icon-button"
          disabled={list.busy} onClick={() => {
            report(last => new Map([...last].filter(([, receipt]) => receipt.state === 'collecting')))
            list.refresh()
          }}>
          <SemanticIcon name="action.refresh" size={15} />
        </button>
      </header>
      <SearchInput aria-label="Search loaded conversations" clearLabel="Clear conversation search"
        placeholder="Search chats" value={filter} onValueChange={search} />
      <div className="hi-filters">
        {platforms.length > 1 || platform ? <NativeSelect aria-label="Filter by connector" value={platform} onChange={e => filterBy(e.target.value)}>
          <option value="">All connectors</option>
          {platforms.map(id => <option key={id} value={id}>{humanConnectorName(id)}</option>)}
        </NativeSelect> : <h3>Conversations</h3>}
        <span>{visible.length} {needle || platform ? 'matched' : 'loaded'}</span>
      </div>
      <div className="hi-rows">
        {visible.map(row => <ConversationRow key={sourceKey(row.source)} row={row}
          disambiguate={(titleCounts.get(conversationTitle(row)) ?? 0) > 1} selected={key === sourceKey(row.source)}
          choose={() => { if (key !== sourceKey(row.source)) { settings(undefined); choose(row) } }} />)}
        {list.error && <p role="alert">{list.error} <Button onClick={list.retry}>Retry</Button></p>}
        {!list.busy && !list.error && !visible.length && <p>{needle || platform ? 'No matches in loaded conversations.' : 'No saved conversations yet.'}</p>}
        {list.busy ? <p role="status">Reading conversations… <Button onClick={list.retry}>Retry</Button></p> :
          list.next && !list.error && <Button onClick={list.more}>Load more conversations</Button>}
      </div>
      <div className="hi-tools hi-rail-actions">
        <Button className="hi-find" onClick={() => discover(true)}>
          <SemanticIcon name="action.add-item" size={15} />Find a conversation
        </Button>
        {navigation && <button className="icon-button" aria-label="Manage sources" title="Manage sources"
          onClick={() => navigation.open('context-sources')}><SemanticIcon name="object.settings" size={16} /></button>}
      </div>
    </aside>
    {current && key ? <section className="hi-room" aria-label="Conversation">
      <div className="hi-tools hi-room-head">
        <button className="icon-button hi-back" aria-label={manage === key ? 'Back to chat' : 'Back to conversations'}
          onClick={() => manage === key ? settings(undefined) : choose(undefined)}>
          <SemanticIcon name="navigation.back" size={16} />
        </button>
        <ConversationMark row={current} />
        <div className="hi-room-title">
          <h3 title={current.displayName || current.source.channelId}><bdi>{conversationTitle(current)}</bdi></h3>
          <button className="hi-identity" aria-label="Conversation information and collection settings" title={[humanConnectorName(current.source.adapterId), current.source.accountId, current.source.channelId, current.collectedAt !== null &&
              'Checked ' + new Date(current.collectedAt).toLocaleString()].filter(Boolean).join(' · ')} aria-expanded={manage === key}
            onClick={() => settings(manage === key ? undefined : key)}>
            <span className="hi-scope">
              {(titleCounts.get(conversationTitle(current)) ?? 0) > 1 && <span>{shortId(current.source.accountId)}</span>}
              <span data-automatic={current.enabled && !!current.continuous}>{!current.enabled ? 'Collection off' : current.continuous ? 'Background' : 'On demand'}</span>
              <span>{isDocument ? 'Latest edit only' :
                current.retention === 'metadata' ? 'Text off' : 'Text on'}</span>
              {current.savedSpan !== undefined && <span title="Earliest and latest saved records may have gaps between them.">
                {current.savedSpan && 'Saved · '}{savedSpanLabel(current.savedSpan, true)}
              </span>}
            </span>
            <SemanticIcon name="status.info" size={13} aria-hidden="true" />
          </button>
        </div>
        {current.enabled && manage !== key && <div className="hi-collect-actions">
          {canImport && (needsText || current.coverage !== 'partial') &&
            <Button disabled={collecting} onClick={() => settings(key)}>
              <SemanticIcon name={needsText ? 'action.download' : 'control.date-open'} size={14} aria-hidden="true" />
              {needsText ? 'Import text…' : 'Choose dates'}
            </Button>}
          {collecting ? <Button onClick={() => imports.current.get(key)?.abort()} title="Pause after this page">Pause</Button> :
          <Button onClick={() => void collectPage(current)}
            title={needsText ? 'Check for new message details without saving text' : 'Continue from the current collection position'}>
            {current.issue ? 'Retry page' : current.more ? 'Collect next page'
              : current.range && current.coverage === 'partial' ? 'Resume backfill'
              : needsText ? 'Collect details' : 'Collect now'}
          </Button>}
        </div>}
      </div>
      {collecting ? <p className="hi-receipt" role="status">Collecting… {status.message}</p> :
        status?.state === 'failed' || current.issue
          ? <p className="hi-receipt" role="alert">{status?.state === 'failed' ? status.message : current.issue}</p>
          : status?.message && <p className="hi-receipt" data-saved={status.state === 'saved'} role="status">{status.message}</p>}
      {manage === key && <ConversationCollection key={key} item={current} busy={collecting} back={() => settings(undefined)}
        collect={choice => { settings(undefined); void collectPage(current, choice) }} />}
      <div className="hi-reading-pane" hidden={manage === key}>
        <MessageTimeline key={key} item={current} collected={status?.state === 'saved' || !!status && !collecting && status.item.revision !== selected?.revision} collecting={collecting}
          onImport={canImport ? () => settings(key) : undefined} />
      </div>
    </section> : <div className="hi-welcome">
      <img src={chart} alt="" draggable={false} />
      <h3>{rows.length ? 'Open a conversation' : 'Your conversations, together'}</h3>
      <p>{rows.length ? 'Read saved messages, explore threads and see which messages triggered a Hook. Reading here won’t change read status on the platform.'
        : 'Find a conversation to save messages on this device. You choose what to collect and what to share.'}</p>
      {!rows.length && <Button variant="primary" onClick={() => discover(true)}>Find a conversation</Button>}
    </div>}
  </div>
  return <>{finder}{inbox}</>
}
