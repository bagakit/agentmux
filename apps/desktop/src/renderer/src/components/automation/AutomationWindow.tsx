import { useContext, useLayoutEffect, useRef, useState } from 'react'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { ServiceWindowNotice } from '../ServiceWindowNotice'
import type { OriginalAutomationSource } from './AutomationEntry'
import { DocumentOverlayPortal } from '../WindowOverlayHost'
import { ContinuousProgressControl, type ContinuousProgressSession, type ContinuousProgressStatus } from '../ContinuousProgressControl'
import { AutomationOverview } from './AutomationOverview'
import { CreateArrangement } from './CreateArrangement'
import { SettingsNavigation } from '../SettingsNavigation'
import './automation-window.css'

const Close = semanticIconComponent('action.close')
const automationStatusText: Record<ContinuousProgressStatus, string> = {
  checking: 'Checking…',
  'not-configured': 'Not set up',
  inactive: 'Not enabled',
  active: 'Running',
  paused: 'Paused',
  unconfirmed: 'Status unknown',
  'save-unconfirmed': 'Save unconfirmed'
}

function OriginalAutomation({ source }: { source: OriginalAutomationSource }) {
  const { scope, original, onRefresh } = source
  return original ? <ContinuousProgressControl key={original.identity} original={original} targetName={original.label} />
    : <ServiceWindowNotice title="Automation details unconfirmed"
      disclosure={{ scope, id: 'original-automation-target', occurrence: scope, visible: true }}
      notice={{ kind: 'indeterminate', notice: { step: 'Original automation target unconfirmed',
        mode: 'The original Session Provider and workspace metadata are unconfirmed. Existing arrangements and your draft are kept.',
        restore: 'Refresh the original Session observation to read its metadata. No other Agent is substituted.' } }}
      inlineActions={onRefresh ? <Button type="button" aria-label="Refresh original Session" title="Refresh original Session" onClick={onRefresh}>Refresh</Button> : undefined} />
}

export default function AutomationWindow({ session, source, name, draft, opener, onClose }: {
  source?: OriginalAutomationSource | undefined
  session: ContinuousProgressSession | undefined
  name: string | undefined
  draft: string | undefined
  opener: HTMLButtonElement | null
  onClose(): void
}) {
  const [global, setGlobal] = useState(!session && !source)
  const [status, setStatus] = useState<ContinuousProgressStatus>('checking')
  const [copySaved, setCopySaved] = useState(false)
  const settings = useContext(SettingsNavigation)
  const content = useRef<HTMLDivElement>(null)
  const overviewTrigger = useRef<HTMLButtonElement>(null)
  const navigated = useRef(false)
  const wasGlobal = useRef(global)
  useLayoutEffect(() => {
    if (wasGlobal.current && !global) overviewTrigger.current?.focus({ preventScroll: true })
    wasGlobal.current = global
  }, [global])
  const local = !global
  const label = name || session?.label
  const copying = draft !== undefined && !copySaved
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
          if (navigated.current) event.preventDefault()
          else if (opener?.isConnected) { event.preventDefault(); opener.focus({ preventScroll: true }) }
        }}>
        <Dialog.Title className="automation-window__sr">Automation</Dialog.Title>
        <Dialog.Description className="automation-window__sr">Review rules and upcoming checks, inspect the original task or schedule a message.</Dialog.Description>
        {(session || source) && <div className="automation-window__target" hidden={!local}>
          <header>
            <strong title={label}>{label}</strong>
            {session && !copying && <span className="automation-window__status" role="status" data-status={status}>{automationStatusText[status]}</span>}
            {session && <button type="button" ref={overviewTrigger} className="automation-button" onClick={() => setGlobal(true)}>All automations</button>}
            <Dialog.Close className="icon-button" aria-label="Close Automation"><Close size={16} aria-hidden /></Dialog.Close>
          </header>
          <div className="automation-window__body">
            {source ? <OriginalAutomation source={source} /> : session && (copying
              ? <CreateArrangement fixed={session} draft={draft} active={local} onSaved={() => setCopySaved(true)} />
              : <ContinuousProgressControl session={session} targetName={label} onStatusChange={setStatus} visible={local} />)}
          </div>
        </div>}
        {global && <AutomationOverview onNavigate={() => { navigated.current = true; onClose() }} onBack={session ? () => setGlobal(false) : undefined} onClose={onClose}
          onOpenHooks={field => {
            if (!settings) throw new Error('Open Automation hooks in Settings on the original Host.')
            onClose()
            settings.open('automation-hooks', undefined, field)
          }} />}
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
