import * as Menu from '@radix-ui/react-context-menu'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const Agent = semanticIconComponent('object.agent')
const Back = semanticIconComponent('navigation.back')
const Next = semanticIconComponent('navigation.submenu')

type MenuReturn = (event: { preventDefault(): void }) => void
type MenuPages = { tools: ReactNode; identity: ReactNode; layout: ReactNode; actions: ReactNode }

/** Both views use the Region's original content, anchor and focus scope. */
export function AgentRegionContextMenu({ regionId, sessionId, onCloseAutoFocus, ...pages }: MenuPages & {
  regionId: string | undefined
  sessionId: string
  onCloseAutoFocus(event: Event): void
}) {
  const popup = useRef<HTMLDivElement>(null)
  const returnToTerminal = useRef<MenuReturn | null>(null)
  return <DocumentOverlayPortal component={Menu.Portal}>
    <Menu.Content ref={popup} className="tab-context-menu agent-region-menu" data-menu-entry="context"
      data-owner-region-id={regionId} data-agent-session-id={sessionId} collisionPadding={8}
      onPointerDown={event => event.stopPropagation()} onCloseAutoFocus={onCloseAutoFocus}
      onEscapeKeyDown={event => { if (!event.defaultPrevented) returnToTerminal.current?.(event) }}
      onKeyDown={event => {
        const target = event.target as HTMLElement
        if (event.key === 'ArrowLeft' && !event.defaultPrevented && event.currentTarget.contains(target)
          && !target.closest('input, textarea, [contenteditable], [role="textbox"]')) returnToTerminal.current?.(event)
      }}>
      <TerminalMenuPages {...pages} popup={popup} returnToTerminal={returnToTerminal} />
    </Menu.Content>
  </DocumentOverlayPortal>
}

function TerminalMenuPages({ tools, identity, layout, actions, popup, returnToTerminal }: MenuPages & {
  popup: RefObject<HTMLDivElement | null>
  returnToTerminal: RefObject<MenuReturn | null>
}) {
  // Keep the invocation's entry point if its exact terminal tools become unavailable while open.
  const [fromTerminal] = useState(() => tools != null)
  const [agentPage, setAgentPage] = useState(false)
  const disclosure = useRef<HTMLDivElement>(null), backEntry = useRef<HTMLDivElement>(null)
  const terminalScroll = useRef(0), pendingFocus = useRef<Element | null>(null)

  function showActions(event: { preventDefault(): void }) {
    event.preventDefault()
    const menu = popup.current
    terminalScroll.current = menu?.scrollTop ?? 0
    pendingFocus.current = menu?.ownerDocument.activeElement ?? null
    setAgentPage(true)
  }
  useLayoutEffect(() => {
    const menu = popup.current
    returnToTerminal.current = agentPage ? event => {
      event.preventDefault()
      pendingFocus.current = popup.current?.ownerDocument.activeElement ?? null
      setAgentPage(false)
    } : null
    const previous = pendingFocus.current
    pendingFocus.current = null
    if (menu && previous) {
      menu.scrollTop = agentPage ? 0 : terminalScroll.current
      const { activeElement, body } = menu.ownerDocument
      if (activeElement === previous || activeElement === body || activeElement === menu) {
        (agentPage ? backEntry : disclosure).current?.focus({ preventScroll: true })
      }
    }
    return () => { returnToTerminal.current = null }
  }, [agentPage, popup, returnToTerminal])

  if (!fromTerminal) return actions
  return agentPage ? <>
    <Menu.Item ref={backEntry} className="tab-context-menu__item" onSelect={event => returnToTerminal.current?.(event)}>
      <Back size={14} /><span>Back to terminal actions</span>
    </Menu.Item>
    <Menu.Separator className="tab-context-menu__separator" />
    {actions}
  </> : <>
    {tools}
    {tools ? <Menu.Separator className="tab-context-menu__separator" /> : null}
    {identity}
    {layout}
    <Menu.Separator className="tab-context-menu__separator" />
    <Menu.Item ref={disclosure} className="tab-context-menu__item" onSelect={showActions}
      onKeyDown={event => { if (event.key === 'ArrowRight') showActions(event) }}>
      <Agent size={14} /><span>Agent actions</span>
      <span className="tab-context-menu__chevron"><Next size={12} /></span>
    </Menu.Item>
  </>
}
