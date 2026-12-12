import { useContext, useEffect, useState } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { Button } from '@agentmux/client-ui/components/Button'
import { DocumentOverlayPortal, markWindowOverlayDismissal } from '../WindowOverlayHost'
import { SettingsNavigation } from '../SettingsNavigation'
import './HumanContextLauncher.css'

type Reader = typeof import('./HumanInbox').HumanInbox

// The footer itself never reads personal records or contacts a connector.
export function HumanContextLauncher() {
  const navigation = useContext(SettingsNavigation)
  const [open, show] = useState(false)
  const [Reader, setReader] = useState<Reader>()
  const [failed, fail] = useState(false)
  useEffect(() => {
    if (!open || Reader || failed) return
    let current = true
    void import('./HumanInbox').then(module => {
      if (current) setReader(() => module.HumanInbox)
    }, () => { if (current) fail(true) })
    return () => { current = false }
  }, [open, failed, Reader])

  return <Dialog.Root open={open} onOpenChange={show}>
    <Dialog.Trigger className="surface-navigation__slot" title="Human Context" aria-label="Human Context">
      <SemanticIcon className="surface-navigation__icon" name="object.human-context" size={14} aria-hidden="true" />
    </Dialog.Trigger>
    {open && <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="dialog-scrim" />
      <Dialog.Content className="human-context-dialog dialog-surface" onEscapeKeyDown={markWindowOverlayDismissal}>
        <header className="human-context-heading">
          <SemanticIcon name="object.human-context" size={18} aria-hidden="true" />
          <Dialog.Title>Human Context</Dialog.Title>
          <Dialog.Description>Local history</Dialog.Description>
          {navigation && <Button onClick={() => { show(false); navigation.open('context-sources') }}>Manage sources</Button>}
          <Dialog.Close className="icon-button" title="Close" aria-label="Close Human Context">
            <SemanticIcon name="action.close" size={16} />
          </Dialog.Close>
        </header>
        {Reader ? <Reader /> : failed ? <p role="alert">Could not open local history. <Button onClick={() => fail(false)}>Try again</Button></p>
          : <p role="status">Opening local history…</p>}
      </Dialog.Content>
    </DocumentOverlayPortal>}
  </Dialog.Root>
}
