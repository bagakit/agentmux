import { createContext, useContext, useId, useMemo, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import { Root as DismissableLayer } from '@radix-ui/react-dismissable-layer'
import { noteAuthorRows, savedBlockAuthors, type AuthorEntry } from './note-author-rows.js'
import type { NoteBlockAuthorship } from '../note/note-provenance.js'
import { useModalOverlayContainer } from './Modal.js'
import { SemanticIcon, createSemanticIconElement, semanticIconComponent } from '../theme/icons.js'

type AgentNames = Readonly<Record<string, string>>
// Standalone previews have no page toolbar. Keep a compact, focusable margin there.
export const NoteAuthorVisibility = createContext<boolean | undefined>(undefined)

const AuthorIcon = semanticIconComponent('object.user')
export function NoteAuthorToggle({ visible, onToggle, label }: { visible: boolean; onToggle(): void; label?: string }) {
  return <button type="button" className="note-text-button note-author-toggle" aria-label={label ?? 'Show authors'} aria-pressed={visible}
    title={label ?? (visible ? 'Hide authors' : 'Show authors')} onMouseDown={event => event.preventDefault()} onClick={onToggle}>
    <AuthorIcon size={14} /><span>{label ?? 'Authors'}</span>
  </button>
}

type OpenAuthor = { anchor: HTMLButtonElement; entries: AuthorEntry[] }
const EMPTY_NAMES: AgentNames = {}
const authorsKey = new PluginKey<DecorationSet>('noteBlockAuthors')
const agentName = (id: string, names: AgentNames) => names[id] || (id.length > 12 ? id.slice(0, 8) + '…' : id)
const authorName = (entry: NoteBlockAuthorship | null | undefined, names: AgentNames) => !entry ? 'Author unconfirmed'
  : entry.actor.kind === 'agent' ? `Agent · ${agentName(entry.actor.id, names)}`
    : entry.actor.kind === 'device' ? 'Person on device' : 'Person'

/** Saved attribution is a reading decoration, never part of copied or edited Markdown. */
export function NoteBlockAuthors({ editor, agentNames: names }: { editor: Editor | null; agentNames?: AgentNames | undefined }) {
  const [opened, open] = useState<OpenAuthor | null>(null), panel = useRef<HTMLDivElement>(null), id = useId()
  const visible = useContext(NoteAuthorVisibility)
  const agentNames = visible === false ? EMPTY_NAMES : names ?? EMPTY_NAMES
  const source = useMemo(() => editor && { read: savedBlockAuthors(editor.state.doc) }, [editor])
  const container = useModalOverlayContainer(opened?.anchor.ownerDocument.body)
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || !source) return
    const decorate = (doc: typeof editor.state.doc) => {
      if (visible === false) return DecorationSet.empty
      const decorations = noteAuthorRows(doc, source.read).map(({ position, inline, entries, continuation, continues }) => {
        const labels = entries.map(({ scope, provenance }) => {
          const partial = Boolean(provenance?.created) !== Boolean(provenance?.lastEdited)
          const creator = !provenance?.lastEdited && provenance?.created ? ' · created by ' + authorName(provenance.created, agentNames) : ''
          return `${scope} authors: ${authorName(provenance?.lastEdited, agentNames)}${partial ? ' · some attribution is unconfirmed' : ''}${creator}`
        })
        const latest = entries.at(-1)!.provenance?.lastEdited
        const agent = latest?.actor.kind === 'agent'
        const mixed = entries.some(entry => entry.provenance?.lastEdited?.actor.id !== latest?.actor.id ||
          entry.provenance?.lastEdited?.actor.kind !== latest?.actor.kind)
        const name = mixed ? 'Mixed' : agent ? agentName(latest.actor.id, agentNames)
          : latest?.actor.kind === 'device' ? 'Device' : latest ? 'Person' : 'Unknown'
        return Decoration.widget(position, view => {
          const document = view.dom.ownerDocument, button = document.createElement('button')
          button.type = 'button'; button.contentEditable = 'false'; button.className = 'note-block-author nodrag nopan'
          button.dataset.authorBlock = entries[0]!.blockId
          button.dataset.authorBlocks = JSON.stringify(entries.map(entry => entry.blockId))
          const badge = document.createElement('span')
          badge.dataset.authorName = name
          button.append(badge)
          if (continuation) button.dataset.continuation = ''
          if (continues) button.dataset.continues = ''
          if (entries.some(entry => entry.scope === 'Item')) button.dataset.authorScope = 'item'
          if (latest && !mixed && !agent) button.dataset.humanOnly = ''
          if (entries.some(entry => !entry.provenance?.created || !entry.provenance.lastEdited)) button.dataset.incomplete = ''
          badge.append(createSemanticIconElement(mixed ? 'object.team' : agent ? 'object.agent' : !latest ? 'status.unknown' : 'object.user', document, { size: 13 }))
          button.title = labels.join('; ')
          button.setAttribute('aria-label', button.title)
          button.setAttribute('aria-haspopup', 'dialog'); button.setAttribute('aria-expanded', 'false')
          button.addEventListener('mousedown', event => event.preventDefault())
          button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); open({ anchor: button, entries }) })
          if (inline) return button
          const anchor = document.createElement('span')
          anchor.className = 'note-block-author-anchor'; anchor.contentEditable = 'false'; anchor.append(button)
          return anchor
        }, { key: JSON.stringify([entries, labels, continuation, continues, inline]), side: -1, marks: [], stopEvent: () => true, ignoreSelection: true })
      })
      return DecorationSet.create(doc, decorations)
    }
    editor.registerPlugin(new Plugin<DecorationSet>({ key: authorsKey,
      state: { init: (_, state) => decorate(state.doc), apply: (transaction, previous) => {
        if (!transaction.docChanged) return previous
        if (transaction.getMeta('noteRemoteSnapshot')) source.read = savedBlockAuthors(transaction.doc)
        return decorate(transaction.doc)
      } },
      props: {
        attributes: visible === false ? {} : { 'data-note-authors': visible ? 'expanded' : 'compact' },
        decorations: state => authorsKey.getState(state)
      },
      view: () => ({ update: (view, before) => { if (view.state.doc !== before.doc) open(null) } })
    }))
    return () => { open(null); if (!editor.isDestroyed) editor.unregisterPlugin(authorsKey) }
  }, [editor, agentNames, source, visible])
  useLayoutEffect(() => {
    if (!opened || !panel.current || !container) return
    const anchor = opened.anchor, floating = panel.current
    const badge = anchor.querySelector<HTMLElement>('[data-author-name]') ?? anchor
    anchor.setAttribute('aria-expanded', 'true'); anchor.setAttribute('aria-controls', id)
    floating.focus({ preventScroll: true })
    let current = true
    const update = async () => {
      if (!anchor.isConnected || anchor.closest('[hidden], [inert], [aria-hidden="true"]')) { open(null); return }
      const short = badge.ownerDocument.documentElement.clientHeight < 560
      const result = await computePosition(badge, floating, { strategy: 'fixed', placement: short ? 'right-start' : 'bottom-end', middleware: [
        offset(6), flip({ padding: 12, fallbackAxisSideDirection: 'end', crossAxis: false }), shift({ padding: 12 }),
        size({ padding: 12, apply: ({ availableHeight, availableWidth }) => {
        floating.style.maxHeight = `${Math.max(0, availableHeight)}px`; floating.style.maxWidth = `${Math.max(0, availableWidth)}px`
      } })] })
      if (current) Object.assign(floating.style, { left: `${result.x}px`, top: `${result.y}px`, visibility: 'visible' })
    }
    const stop = autoUpdate(badge, floating, () => { void update() })
    return () => { current = false; stop(); anchor.setAttribute('aria-expanded', 'false'); anchor.removeAttribute('aria-controls') }
  }, [opened, container, id])
  const close = (restoreFocus = false) => { if (restoreFocus) opened?.anchor.focus({ preventScroll: true }); open(null) }
  return opened && container ? createPortal(<DismissableLayer asChild onEscapeKeyDown={event => { event.preventDefault(); close(true) }} onPointerDownOutside={() => close()} onFocusOutside={() => close()}>
    <div ref={panel} id={id} role="dialog" aria-label="Block authors" tabIndex={-1} className="note-authorship" style={{ visibility: 'hidden' }}>
      <header><strong>{opened.entries.length > 1 ? 'Authors' : `${opened.entries[0]!.scope} authors`}</strong><button type="button" aria-label="Close block authors" onClick={() => close(true)}><SemanticIcon name="action.close" size={13} /></button></header>
      {opened.entries.map(record => <section key={record.blockId} data-author-record={record.blockId}>
        {opened.entries.length > 1 ? <h4>{record.scope} authors</h4> : null}
        <p>{record.scope === 'Item' ? 'Recorded for this saved list item, including its structure and checked state.' : record.scope === 'Quote' ? 'Recorded for this saved quotation structure.' : record.scope === 'Reference' ? 'Recorded for this saved reference occurrence.' : 'Recorded for the saved content.'}</p>
        <dl>{(['created', 'lastEdited'] as const).map(kind => {
          const entry = record.provenance?.[kind]
          return <div key={kind}><dt>{kind === 'created' ? 'Created by' : 'Last edited by'}</dt><dd>
            <span>{authorName(entry, agentNames)}</span>
            {entry ? <><time dateTime={new Date(entry.at).toJSON() ?? undefined}>{new Date(entry.at).toLocaleString()}</time><details><summary>Full identity</summary><code>{entry.actor.kind} · {entry.actor.id}</code></details></> : <small>No confirmed author record.</small>}
          </dd></div>
        })}</dl>
      </section>)}
    </div>
  </DismissableLayer>, container) : null
}
