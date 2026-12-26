import { useRef, useState } from 'react'
import type { HumanSource, UserContextResultMap } from '@agentmux/core'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../lib/api'
import type { Message } from './inboxPages'
import type { useSavedTopic } from './savedTopic'

type Topic = ReturnType<typeof useSavedTopic>
type Receipt = UserContextResultMap['context.collect']['topicPage']

/** Browsing saved replies stays offline. Each explicit import asks for one
 * platform page and has its own receipt, separate from normal collection. */
function ImportReplies({ item, row, reload }: {item: HumanSource;row:Message;reload():void}) {
  const [page, save] = useState<Receipt>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const running = useRef(false)
  async function collect(restart = false) {
    if (running.current) return
    running.current = true
    wait(true)
    fail('')
    try {
      const result = await api.userContext.call('context.collect',{
        source:item.source,expectedRevision:item.revision,topic:{anchor:row.sequence,...(restart && {restart:true})}
      })
      if (!result.topicPage) throw Error('Could not confirm the thread import. Refresh saved replies.')
      save(result.topicPage)
      reload()
    } catch (cause) {
      fail(presentError(cause) || 'Could not import the thread. Check the source and try again.')
    } finally { wait(false);running.current = false }
  }
  return <>
    <button className="hi-link" disabled={busy} onClick={()=>void collect()}
      title="Save one page of replies from this account. Regular collection keeps its place.">
      {busy ? 'Importing replies…' : error ? 'Retry import' : page?.more ? 'Import next replies' : 'Import replies'}
    </button>
    {error ? <span role="alert">{error} <button className="hi-link" onClick={()=>void collect(true)}>Restart thread import</button></span>
      : page && <span role="status">{page.received} received · {page.written} new or updated</span>}
  </>
}

function ParentHistory({ lookup, selected, refresh }: { lookup: Topic; selected: string | undefined; refresh(): void }) {
  const reply = selected && lookup.timeline.byId.get(selected)
  if (!reply || !reply.parentId) return null
  const parent = lookup.parent(reply)
  if (reply.deleted) return <p className="hi-info" role="status">This reply was deleted.</p>
  if (parent?.deleted) return <p className="hi-info" role="status">The parent message was deleted.</p>
  if (parent?.retained) return <p className="hi-info" role="status">Only the parent message details were saved.</p>
  const { references } = lookup
  if (parent || !references) return null
  if (references.busy) return <p className="hi-info" role="status">Reading saved parent message…</p>
  return <p className="hi-info" role={references.error ? 'alert' : 'status'}>
    {references.error || 'Parent message not found in saved history.'}
    <button className="hi-link" onClick={references.invalid ? refresh : references.retry}>
      {references.invalid ? 'Refresh messages' : 'Retry parent'}
    </button>
  </p>
}

export function ThreadHistory({ item, lookup, selected, canBrowse, stop, refresh }: {
  item:HumanSource;lookup:Topic;selected:string | undefined;canBrowse:boolean;stop():void;refresh():void
}) {
  const { pageRows, current, topicId, read, reload } = lookup
  const parent = (item.canReadRichHistory === 'detailed' || item.canReadRichHistory === 'structured') && <ParentHistory lookup={lookup} selected={selected} refresh={refresh} />
  if (!topicId || !pageRows) return parent
  const anchor = pageRows.find(row=>row.id === selected && row.threadId === topicId) ??
    pageRows.find(row=>row.threadId === topicId && !row.deleted)
  const ordinary = lookup.topic?.kind === 'reply'
  const label = ordinary ? 'replies' : 'thread'
  const canImport = !ordinary && item.enabled && item.retention === 'full' &&
    item.canCollectTopic && anchor && !anchor.deleted
  if (!canBrowse && !canImport && !current) return parent
  return <><div className="hi-topic-lookup">
    {current?.error && <span role="alert">{current.error}</span>}
    {(current || canBrowse) && (!current || current.cursor || current.error || current.busy ?
      <button className="hi-link" disabled={current?.busy} onClick={() => {stop();read()}}>
        {current?.busy ? 'Reading ' + label + '…' : current?.error ? 'Retry ' + label :
          current ? ordinary ? 'Earlier replies' : 'Earlier thread messages' : 'Browse saved ' + label}
      </button> : <span>End of saved {label}</span>)}
    {canImport && anchor && <ImportReplies key={anchor.sequence} item={item} row={anchor} reload={reload}/>}
  </div>{parent}</>
}
