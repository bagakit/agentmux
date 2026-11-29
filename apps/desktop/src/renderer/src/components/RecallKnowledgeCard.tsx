import type { NoteResource } from '@agentmux/core/notebook-catalog'
import { useState, type ReactNode } from 'react'
import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { copyRecallLink } from '../lib/recall-object-links'
import '../styles/recall-knowledge-card.css'

const Reference = semanticIconComponent('object.link')
const Forward = semanticIconComponent('navigation.forward')

/** Shared presentation for a saved knowledge card. Consumers supply exact navigation. */
export function RecallKnowledgeCard({ title, reference, children, showTitle = true, showsBookmark }: { title: string; showTitle?: boolean; showsBookmark?: boolean; reference: ReactNode; children?: ReactNode }) {
  return <article className="recall-knowledge-card" aria-label={title} data-shows-bookmark={showsBookmark || undefined}>
    {showTitle ? <strong className="recall-knowledge-card__title">{title}</strong> : null}
    {reference}
    {children}
  </article>
}

export function RecallCardReference({ label, openLabel, onOpen }: { label: string; openLabel: string; onOpen: (document: Document) => void }) {
  return <button type="button" className="recall-knowledge-card__reference" aria-label={openLabel} onClick={event => onOpen(event.currentTarget.ownerDocument)}>
    <Reference size={14} aria-hidden="true" />
    <span>{label}</span>
    <Forward size={13} aria-hidden="true" />
  </button>
}

export function RecallCardLinkCopy({ noteId, blockId, resource }: { noteId: string; blockId: string; resource: NoteResource }) {
  const [copied, setCopied] = useState(false)
  return <button type="button" className="recall-card-link-copy" title={copied ? '已复制卡片链接' : '复制卡片链接'}
    aria-label={copied ? '已复制卡片链接' : '复制卡片链接'} onClick={() => void copyRecallLink(noteId, blockId, resource).then(setCopied)}>
    <SemanticIcon name={copied ? 'action.confirm' : 'action.copy'} size={14} aria-hidden="true" />
  </button>
}
