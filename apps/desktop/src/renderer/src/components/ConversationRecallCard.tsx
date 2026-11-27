import { NativeSelect } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { notebookPageArchiveRoot } from '@agentmux/core/notebook-catalog'
import { recallCardHref, type RecallCard } from '@agentmux/core/notebook-observation'
import { useAppStore } from '../store'
import { checkRecallCard, saveRecallCard } from '../lib/recall-card-capture'
import { openRecallCardNote, type RecallBacklinks, type RecallDestination } from '../lib/recall-card-navigation'
import { recallIntentKey } from '../lib/recall-card-intent'
import { refreshNotebookLibrary, useNotebookLibrary } from '../lib/notebook-library'
import { RecallCardLinkCopy, RecallCardReference, RecallKnowledgeCard } from './RecallKnowledgeCard'
import { SavedRecallCardBody } from './SavedRecallCardBody'

const Chevron = semanticIconComponent('navigation.down')

export function ConversationRecallCard({ card, backlinks, inNamedRow = false }: { card: RecallCard; inNamedRow?: boolean; backlinks?: RecallBacklinks | null }) {
  const pending = useAppStore(state => {
    const intent = state.recallCardIntents[recallIntentKey(card)]
    return intent?.phase === 'checking' ? intent : undefined
  })
  const library = useNotebookLibrary(state => state.state)
  const [selected, setSelected] = useState('')
  const [saving, setSaving] = useState<'save' | 'check' | null>(null)
  const [issue, setIssue] = useState<string | null>(null)
  const [saved, setSaved] = useState<{ destination: RecallDestination; observation: RecallBacklinks | null | undefined } | null>(null)
  const pages = Object.values(library?.pages ?? {}).filter(page => !notebookPageArchiveRoot(library!.pages, page.noteId))
  const href = recallCardHref(card)
  const links = [...(backlinks?.byCard.get(href) ?? [])]
  if (saved && (backlinks === saved.observation || !backlinks?.complete) &&
    !links.some(link => link.page.noteId === saved.destination.page.noteId && link.blockId === saved.destination.blockId)) {
    links.push(saved.destination)
  }
  async function capture(destinationId = '') {
    setIssue(null)
    setSaving(pending ? 'check' : 'save')
    try {
      const chosen = destinationId ? library?.pages[destinationId] : null
      if (destinationId && !chosen) throw new Error('原笔记暂不可用，请重新选择。')
      const destination = pending ? await checkRecallCard(card, pending.operationId) : await saveRecallCard(card, chosen ?? null)
      setSaved({ destination, observation: backlinks })
      if (destination.text === 'link-only') setIssue('已保存原消息链接。正文暂时无法读取。')
      else if (destination.text === 'partial') setIssue('已保存可读取的正文。其余内容可在原消息中查看。')
    } catch (error) { setIssue(presentError(error)) }
    finally { setSaving(null) }
  }
  return <div className="recall-card-capture">
    {links.map(destination => {
      const { page, blockId } = destination
      const title = destination.title ?? card.title
      return <RecallKnowledgeCard key={JSON.stringify([href, page.noteId, blockId, page.resource])} title={title} showTitle={!inNamedRow || title !== card.title} reference={<div className="recall-card-reference-actions">
        <RecallCardReference label={page.title} openLabel={`打开笔记「${page.title}」`} onOpen={document => { void openRecallCardNote(page, blockId, document).catch(error => setIssue(presentError(error))) }} />
        <RecallCardLinkCopy noteId={page.noteId} blockId={blockId} resource={page.resource} />
      </div>}><SavedRecallCardBody destination={destination} href={href} /></RecallKnowledgeCard>
    })}
    {pending ? <div className="recall-card-capture__save">
      <p>{pending.location.resource.path}</p>
      <Button type="button" disabled={Boolean(saving)} onClick={() => void capture()}>{saving === 'check' ? '正在检查…' : saving ? '正在保存…' : '检查上次保存'}</Button>
    </div> : <>
    {!links.length ? <Button type="button" disabled={Boolean(saving)} onClick={() => void capture()}>{saving ? '正在保存…' : '保存到今日日记'}</Button> : null}
    <details className="recall-card-capture__save" onToggle={event => {
      if (event.currentTarget.open) void refreshNotebookLibrary().catch(error => setIssue(presentError(error)))
    }}>
      <summary><Chevron size={12} aria-hidden="true" />保存到其他笔记</summary>
      <form onSubmit={event => { event.preventDefault(); if (!saving && selected) void capture(selected) }}>
        <label>目标笔记
          <NativeSelect value={selected} onChange={event => setSelected(event.target.value)} disabled={Boolean(saving)}>
            <option value="">选择笔记</option>
            {pages.map(page => <option key={page.noteId} value={page.noteId}>{page.title} · {library?.notebooks[page.notebookId]?.name} · {page.resource.path}</option>)}
          </NativeSelect>
        </label>
        <Button type="submit" disabled={Boolean(saving) || !selected}>{saving ? '正在保存…' : '保存到笔记'}</Button>
      </form>
    </details></>}
    {issue ? <p role="status">{issue}</p> : null}
  </div>
}
