import { useMemo, useState } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { SearchInput } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { HumanSource } from '@agentmux/core'
import { api } from '../../lib/api'
import { HumanConnectorIcon, humanConnectorName, larkDocument } from '../settings/context/HumanConnectorCatalog'
import { sourceKey } from '../settings/context/ContextConversation'
import { FindConversation } from './FindConversation'
import { MessageTimeline } from './MessageTimeline'
import { preview, readSources, shortDate, useInboxPages, type Conversation } from './inboxPages'
import './HumanInbox.css'

function ConversationRow({ row, selected, choose }: { row: Conversation; selected: boolean; choose(): void }) {
  const { latest, displayName, source } = row
  const adapter = humanConnectorName(source.adapterId)
  return <button className="hi-row" aria-current={selected ? 'true' : undefined} onClick={choose}
    title={[adapter, source.accountId, source.channelId].join(' · ')}>
    <HumanConnectorIcon adapterId={source.adapterId} size={28} />
    <span className="hi-label">
      <span><bdi>{displayName || source.channelId}</bdi>{latest && <time title={new Date(latest.at).toLocaleString()}>{shortDate(latest.at)}</time>}</span>
      <small>{adapter} · <bdi>{source.accountId}</bdi></small>
      <span dir="auto">{latest ? preview(latest) : row.collectedAt === null ? 'Not collected yet' : 'No saved records'}</span>
    </span>
  </button>
}

type Receipt = { item: Conversation; message: string; state: 'collecting' | 'failed' | 'saved' | 'opened' }

export function HumanInbox() {
  const list = useInboxPages(readSources)
  const [filter, search] = useState('')
  const [selected, choose] = useState<HumanSource>()
  const [find, discover] = useState(false)
  const [receipts, report] = useState(new Map<string, Receipt>())
  const rows = useMemo(() => {
    const loaded = new Map(list.items.map(row => [sourceKey(row.source), row]))
    for (const [key, { item }] of receipts) loaded.set(key, item)
    return [...loaded.values()].sort((a, b) => (b.latest?.sequence ?? 0) - (a.latest?.sequence ?? 0))
  }, [list.items, receipts])
  const needle = filter.trim().toLowerCase()
  const visible = rows.filter(({ source, displayName, latest }) => !needle ||
    [displayName, source.accountId, source.channelId, humanConnectorName(source.adapterId), latest && preview(latest)]
      .some(value => value?.toLowerCase().includes(needle)))
  const key = selected && sourceKey(selected.source)
  const status = key ? receipts.get(key) : undefined
  const current = rows.find(item => sourceKey(item.source) === key) ?? selected
  const collecting = !!status && status.state === 'collecting'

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

  async function collectPage(item: Conversation) {
    if (!item.enabled || receipts.get(sourceKey(item.source))?.state === 'collecting') return
    remember({ item, message: '', state: 'collecting' })
    try {
      const { page, ...updated } = await api.userContext.call('context.collect', {
        source: item.source, expectedRevision: item.revision
      })
      const message = page ? !page.received ? 'No records returned'
        : page.received + ' received · ' + (page.written ? page.written + ' new or updated' : 'No changes')
        : 'Source checked. No page counts available.'
      remember({ item: updated, message, state: 'saved' })
    } catch (error) {
      remember({ item, message: presentError(error) || 'Collection unconfirmed. Check the original source.', state: 'failed' })
    }
  }

  if (find) return <FindConversation collecting={source => receipts.get(sourceKey(source))?.state === 'collecting'} onBack={() => discover(false)} onOpen={(item, collect) => {
    search('')
    discover(false)
    choose(item)
    if (collect) void collectPage(item)
    else if (receipts.get(sourceKey(item.source))?.state !== 'collecting') {
      remember({ item, state: 'opened', message: 'Opened saved history only. Existing collection settings were kept.' })
    }
  }} />
  return <div className="human-inbox" data-reading={!!current}>
    <aside aria-label="Saved conversations" className="hi-rail">
      <div className="hi-tools">
        <h3>Conversations</h3>
        <button type="button" aria-label="Refresh conversations" title="Refresh local history" className="icon-button"
          disabled={list.busy} onClick={() => {
            report(last => new Map([...last].filter(([, receipt]) => receipt.state === 'collecting')))
            list.refresh()
          }}>
          <SemanticIcon name="action.refresh" size={15} />
        </button>
      </div>
      <SearchInput aria-label="Search loaded conversations" clearLabel="Clear conversation search"
        placeholder="Name, account or preview" value={filter} onValueChange={search} />
      <div className="hi-rows">
        {visible.map(row => <ConversationRow key={sourceKey(row.source)} row={row}
          selected={key === sourceKey(row.source)} choose={() => choose(row)} />)}
        {list.error && <p role="alert">{list.error} <Button onClick={list.retry}>Retry</Button></p>}
        {!list.busy && !list.error && !visible.length && <p>{needle ? 'No matches in loaded conversations.' : 'No saved conversations yet.'}</p>}
        {list.busy ? <p role="status">Reading conversations… <Button onClick={list.retry}>Retry</Button></p> :
          list.next && !list.error && <Button onClick={list.more}>Load more conversations</Button>}
      </div>
      <Button className="hi-find" onClick={() => discover(true)}>
        <SemanticIcon name="action.search" size={15} />Find a conversation
      </Button>
    </aside>
    {current && key ? <section className="hi-room" aria-label="Conversation">
      <div className="hi-tools hi-room-head">
        <button className="icon-button hi-back" aria-label="Back to conversations" onClick={() => choose(undefined)}>
          <SemanticIcon name="navigation.back" size={16} />
        </button>
        <HumanConnectorIcon adapterId={current.source.adapterId} size={25} />
        <div className="hi-room-title">
          <h3><bdi>{current.displayName || current.source.channelId}</bdi></h3>
          <small>{humanConnectorName(current.source.adapterId)} · <bdi>{current.source.accountId}</bdi>
            {current.displayName && <> · <bdi>{current.source.channelId}</bdi></>}</small>
        </div>
        {current.enabled && <Button variant="primary" onClick={() => void collectPage(current)} disabled={collecting}>
          {collecting ? 'Collecting…' : current.more ? 'Collect next page'
            : current.range && current.coverage === 'partial' ? 'Resume backfill' : 'Collect now'}
        </Button>}
      </div>
      <div className="hi-scope">
        <span>{!current.enabled ? 'Collection off' : current.continuous ? 'Background' : 'On demand'}</span>
        <span>{current.source.adapterId === larkDocument.id ? 'Latest edit only' :
          current.retention === 'metadata' ? 'New records · metadata only' : 'Full messages'}</span>
        {current.collectedAt !== null && <span>Checked {new Date(current.collectedAt).toLocaleString()}</span>}
      </div>
      {status && status.message && <p className="hi-receipt" role={status.state === 'failed' ? 'alert' : 'status'}>{status.message}</p>}
      {current.issue && <p className="hi-receipt" role="alert">{current.issue}</p>}
      <MessageTimeline key={key} item={current} collected={!!status && status.state === 'saved'} />
    </section> : <div className="hi-welcome">
      <SemanticIcon name="object.session-messages" size={32} />
      <h3>Read your saved messages</h3>
      <p>Choose a conversation to see local history and Hook activity. Opening it won’t mark anything as read on the platform.</p>
      <Button variant="primary" onClick={() => discover(true)}>Find a conversation</Button>
    </div>}
  </div>
}
