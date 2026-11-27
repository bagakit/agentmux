import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { ConversationAnnotationSelection } from '../lib/conversation-annotation.js'
import type { SemanticIconId } from '../theme/icon-catalog.js'
import { SemanticIcon } from '../theme/icons.js'
import { ConversationDetailPopover } from './ConversationDetailPopover.js'

type Section = 'knowledge' | 'replies'
type OpenMenu = { panel: HTMLDivElement; choose(action: (trigger: HTMLButtonElement) => void): void }
const OpenMessageMenu = createContext<OpenMenu | null>(null)

/** The existing owner contributes commands only while its own message menu is open. */
export function ConversationMenuContribution({ section, children }: { section: Section; children(): ReactNode }) {
  const menu = useContext(OpenMessageMenu)
  const target = menu?.panel.querySelector('[data-menu-section="' + section + '"]')
  return target ? createPortal(children(), target) : null
}

export function ConversationMenuCommand({ label, icon, hint, next, disabled, onSelect }: {
  label: string; icon: SemanticIconId; hint?: string; next?: boolean; disabled?: boolean; onSelect(trigger: HTMLButtonElement): void
}) {
  const menu = useContext(OpenMessageMenu)
  return <button type="button" role="menuitem" className="conversation-command" disabled={disabled}
    onClick={event => menu ? menu.choose(onSelect) : onSelect(event.currentTarget)}>
    <SemanticIcon name={icon} size={14} aria-hidden="true" /><span>{label}</span>
    {hint ? <small>{hint}</small> : null}{next ? <SemanticIcon name="navigation.disclosure" size={11} aria-hidden="true" /> : null}
  </button>
}

function enabledCommands(panel: HTMLElement) {
  return [...panel.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')].filter(button => !button.closest('[hidden]'))
}

function renderedPassages(body: HTMLElement | null) {
  if (!body || body.closest('[hidden], [inert]')) return []
  const nodes = body.querySelectorAll<HTMLElement>('.log-turn__text :is(.md-paragraph, .md p, .md li, .md h1, .md h2, .md h3, .md h4, .md h5, .md h6, .md pre code)')
  return [...nodes].filter(node => node.closest('.log-turn') === body.closest('.log-turn') &&
    !node.closest('[hidden], [inert], details:not([open]), [data-reading-find-exclude]') &&
    !body.contains(node.closest('[role="dialog"]')) &&
    !node.querySelector('.md-paragraph, p, li') && /\S/u.test(node.textContent ?? ''))
}

export function ConversationActionMenu({ active, children, onCopy, copied, annotation }: {
  active: boolean; children: ReactNode; onCopy(): void; copied: boolean
  annotation?: { action: 'annotate' | 'quote'; messageId: string; body: RefObject<HTMLDivElement | null>; selected(): ConversationAnnotationSelection | undefined; edit(target: ConversationAnnotationSelection): void } | undefined
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const [panel, setPanel] = useState<HTMLDivElement | null>(null)
  const [passages, setPassages] = useState<HTMLElement[] | null>(null)
  const selected = useRef<ConversationAnnotationSelection | undefined>(undefined)
  const keyboard = useRef(false)
  const id = useId()
  function close() {
    setAnchor(null)
    setPassages(null)
  }
  function choose(action: (trigger: HTMLButtonElement) => void) {
    if (!anchor) return
    close()
    anchor.focus({ preventScroll: true })
    action(anchor)
  }
  useLayoutEffect(() => { if (!active) close() }, [active])
  useLayoutEffect(() => {
    if (keyboard.current && panel && panel.contains(panel.ownerDocument.activeElement)) enabledCommands(panel)[0]?.focus({ preventScroll: true })
  }, [panel, passages])
  function annotate(node: HTMLElement) {
    const part = node.closest<HTMLElement>('.log-turn__text')
    if (annotation && part && annotation.body.current?.contains(part)) {
      const range = node.ownerDocument.createRange()
      range.selectNodeContents(node)
      node.scrollIntoView?.({ block: 'nearest' })
      annotation.edit({ messageId: annotation.messageId, contextElement: part, range, quote: range.toString(), intent: 'edit' })
    }
  }
  function selectText() {
    if (!annotation) return
    const target = selected.current
    if (target && annotation.body.current?.contains(target.contextElement) && target.range.toString() === target.quote) {
      choose(() => annotation.edit({ ...target, intent: 'edit' }))
    } else {
      const choices = renderedPassages(annotation.body.current)
      if (choices.length === 1) choose(() => annotate(choices[0]!))
      else setPassages(choices)
    }
  }
  const quoteToDraft = annotation?.action === 'quote'
  const passageTitle = quoteToDraft ? '选择要引用的段落' : '选择要批注的段落'
  const menu = panel ? { panel, choose } : null
  return <OpenMessageMenu.Provider value={menu}>{children}
    <button type="button" className="log-turn__action conversation-actions-trigger" title="更多消息操作" aria-label="更多消息操作"
      aria-haspopup="dialog" aria-controls={anchor ? id : undefined} aria-expanded={Boolean(anchor)}
      onPointerDown={() => { selected.current = annotation?.selected() }}
      onClick={event => {
        if (anchor) close()
        else {
          keyboard.current = event.detail === 0
          if (keyboard.current) selected.current = annotation?.selected()
          setAnchor(event.currentTarget)
        }
      }}><SemanticIcon name="action.more" size={15} aria-hidden="true" /></button>
    {active && anchor ? <ConversationDetailPopover anchor={anchor} id={id} title={passages ? passageTitle : '消息操作'} onClose={close}
      initialFocus={surface => enabledCommands(surface)[0] ?? null}>
      <div className="conversation-commands" role="menu" aria-label={passages ? passageTitle : '消息操作'} ref={setPanel}
        onKeyDown={event => {
          const buttons = enabledCommands(event.currentTarget)
          if (!buttons.length || !['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return
          const i = buttons.indexOf(event.target as HTMLButtonElement), last = buttons.length - 1
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : (i + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length
          event.preventDefault(); buttons[next]?.focus()
        }}>
        {passages ? <><button type="button" role="menuitem" className="conversation-command" onClick={() => setPassages(null)}>返回消息操作</button>
          {passages.length ? passages.map((node, index) => <button type="button" role="menuitem" className="conversation-command conversation-command--passage"
            key={index} onClick={() => choose(() => annotate(node))}>{(node.textContent ?? '').trim().slice(0, 160)}</button>)
            : <p>展开消息后，选中原文。</p>}</> : null}<div hidden={Boolean(passages)}>
          <div className="conversation-command-group"><ConversationMenuCommand label={copied ? '已复制完整消息' : '复制完整消息'} icon="action.copy" onSelect={onCopy} />
            {annotation ? <button type="button" role="menuitem" className="conversation-command" onClick={selectText}>
              <SemanticIcon name={quoteToDraft ? 'action.quote' : 'action.edit'} size={14} aria-hidden="true"/>
              <span>{quoteToDraft ? '引用到草稿' : selected.current ? '批注选中文字' : '批注一段文字'}</span><SemanticIcon name="navigation.disclosure" size={11} aria-hidden="true"/>
            </button> : null}</div>
          <div className="conversation-command-group" data-menu-section="knowledge"/>
          <div className="conversation-command-group conversation-command-group--replies" data-menu-section="replies" role="group" aria-label="快捷回复" />
        </div>
      </div>
    </ConversationDetailPopover> : null}
  </OpenMessageMenu.Provider>
}
