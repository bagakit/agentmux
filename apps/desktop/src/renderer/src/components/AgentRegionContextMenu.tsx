import * as Menu from '@radix-ui/react-context-menu'
import type { ReactNode } from 'react'
import { DocumentOverlayPortal } from './WindowOverlayHost'

export function AgentRegionContextMenu({ regionId, sessionId, onCloseAutoFocus, tools, children }: {
  regionId: string | undefined
  sessionId: string
  onCloseAutoFocus(event: Event): void
  tools?: ReactNode
  children: ReactNode
}) {
  return <DocumentOverlayPortal component={Menu.Portal}>
    <Menu.Content className="tab-context-menu agent-region-menu" data-menu-entry="context"
      data-owner-region-id={regionId} data-agent-session-id={sessionId} collisionPadding={8}
      onPointerDown={event => event.stopPropagation()} onCloseAutoFocus={onCloseAutoFocus}>
      {tools ? <>{tools}<Menu.Separator className="tab-context-menu__separator" /></> : null}
      {children}
    </Menu.Content>
  </DocumentOverlayPortal>
}
