import { useContext, useRef, useState } from 'react'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { DocumentOverlayPortal } from '../WindowOverlayHost'
import { ContinuousProgressControl, type ContinuousProgressSession } from '../ContinuousProgressControl'
import { AutomationOverview } from './AutomationOverview'
import { CreateArrangement } from './CreateArrangement'
import { SettingsNavigation } from '../SettingsNavigation'
import './automation-window.css'

const Close = semanticIconComponent('action.close')
export default function AutomationWindow({ session, name, draft, opener, onClose }: {
  session: ContinuousProgressSession | undefined
  name: string | undefined
  draft: string | undefined
  opener: HTMLButtonElement | null
  onClose(): void
}) {
  const [global, setGlobal] = useState(!session)
  const [copySaved, setCopySaved] = useState(false)
  const settings = useContext(SettingsNavigation)
  const content = useRef<HTMLDivElement>(null)
  const local = session && !global
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="dialog-scrim automation-window-scrim" />
      <Dialog.Content ref={content} className="dialog-surface automation-window" data-mode={local ? 'session' : 'global'}
        onEscapeKeyDown={event => {
          const editorBack = local && content.current?.querySelector<HTMLButtonElement>('[data-automation-editor-back]')
          if (editorBack) {
            event.preventDefault()
            editorBack.click()
          } else if (content.current?.querySelector('[data-automation-back]')) event.preventDefault()
        }}
        onCloseAutoFocus={event => {
          if (opener?.isConnected) { event.preventDefault(); opener.focus({ preventScroll: true }) }
        }}>
        <Dialog.Title className="automation-window__sr">Automation</Dialog.Title>
        <Dialog.Description className="automation-window__sr">Check upcoming arrangements, inspect the original task or create an arrangement.</Dialog.Description>
        {session && <div className="automation-window__target" hidden={!local}>
          <header>
            <strong title={name || session.label}>{name || session.label}</strong>
            <button type="button" className="automation-button" onClick={() => setGlobal(true)}>All automations</button>
            <Dialog.Close className="icon-button" aria-label="Close Automation"><Close size={16} aria-hidden /></Dialog.Close>
          </header>
          <div className="automation-window__body">
            {draft === undefined || copySaved
              ? <ContinuousProgressControl session={session} targetName={name ?? session.label} presented={!!local} />
              : <CreateArrangement fixed={session} draft={draft} active={!!local} onSaved={() => setCopySaved(true)} />}
          </div>
        </div>}
        {global && <AutomationOverview onBack={session ? () => setGlobal(false) : undefined} onClose={onClose}
          onOpenHooks={field => {
            if (!settings) throw new Error('Open Automation hooks in Settings on the original Host.')
            onClose()
            settings.open('automation-hooks', undefined, field)
          }} />}
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
