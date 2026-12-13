import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useContext, type ReactNode } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { RovingToolbar, RovingToolbarItem } from '@agentmux/client-ui/components/RovingToolbar'
import { AutomationEntry } from './automation/AutomationEntry'
import { SettingsNavigation } from './SettingsNavigation'
import { DocumentationNavigation } from './documentation/DocumentationNavigation'

const ThemeObjectKeyboardIcon = semanticIconComponent('object.keyboard')
const ThemeObjectDocumentationIcon = semanticIconComponent('object.document')

export function WindowUtilityBar({ toolkit }: {
  toolkit?: ReactNode
}) {
  const settings = useContext(SettingsNavigation)!
  const documentation = useContext(DocumentationNavigation)!
  return (
    <div className="window-status-bar__utilities">
      <RovingToolbar className="window-status-bar__help-tools" aria-label="Window tools">
        <AutomationEntry />
        <RovingToolbarItem asChild>
          <IconButton className="window-status-bar__utility-button" aria-label="Keyboard shortcuts"
            data-shortcut-help-open onClick={() => settings.open('keyboard-shortcuts')}>
            <ThemeObjectKeyboardIcon size={14} aria-hidden="true" />
          </IconButton>
        </RovingToolbarItem>
        <RovingToolbarItem asChild>
          <IconButton className="window-status-bar__utility-button" aria-label="Documentation"
            data-documentation-open onClick={() => documentation.open()}>
            <ThemeObjectDocumentationIcon size={14} aria-hidden="true" />
          </IconButton>
        </RovingToolbarItem>
      </RovingToolbar>
      <div className="window-status-bar__toolkits" role="group" aria-label="Toolkit">{toolkit}</div>
    </div>
  )
}
