import { Activity, createContext, useContext, useId, useLayoutEffect, useState, type ReactNode } from 'react'
import { conversationReceiptMarkAttributes, ConversationReceiptMarkContent, type ConversationReceiptMark } from './ConversationReceiptMark.js'
import { ConversationDetailPopover } from './ConversationDetailPopover.js'

const InsideReceiptPopover = createContext(false)

/** Keep inspected originals and their reading state while the top-layer panel is dismissed. */
export function ConversationReceiptDisclosure({ title, summary, mark, className, reveal, children }: {
  title: string
  summary?: ReactNode
  mark?: ConversationReceiptMark | undefined
  className: string
  reveal?: string | null | undefined
  children(open: boolean): ReactNode
}) {
  const nested = useContext(InsideReceiptPopover)
  const id = useId()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [open, setOpen] = useState(Boolean(reveal))
  const [presented, setPresented] = useState(Boolean(reveal))
  // An explicit source navigation can target a loaded notice outside the viewport.
  // Bring its trigger into view before the floating owner measures its clipping boundary.
  useLayoutEffect(() => {
    if (reveal && anchor) {
      anchor.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      setOpen(true)
      setPresented(true)
    }
  }, [reveal, anchor])
  return <details className={className} open={open} onToggle={event => {
    if (event.target !== event.currentTarget) return
    const next = event.currentTarget.open
    setOpen(next)
    if (next) setPresented(true)
  }}>
    <summary {...(mark && conversationReceiptMarkAttributes(mark))} ref={setAnchor} aria-haspopup={nested ? undefined : 'dialog'} aria-expanded={open} aria-controls={id}>{mark ? <ConversationReceiptMarkContent mark={mark} /> : summary}</summary>
    {presented && anchor && (nested ? <div id={id}>{children(open)}</div> : <Activity mode={open ? 'visible' : 'hidden'}>
      <ConversationDetailPopover anchor={anchor} title={title} id={id} onClose={() => setOpen(false)}>
        <InsideReceiptPopover.Provider value>{children(open)}</InsideReceiptPopover.Provider>
      </ConversationDetailPopover>
    </Activity>)}
  </details>
}
