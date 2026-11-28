import { useCallback, useRef } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { AppWindowTarget } from '@agentmux/core/control'
import { workbenchReturnLabel } from '../../../shared/workbench-windows'
import { useWorkbenchPlacementDocument, type WorkbenchWindowPlacement } from '../lib/workbench-window-registry'
import { focusWorkbenchWindow, openWorkbenchWindow, returnWorkbenchWindow } from '../lib/workbench-windows'
import { BrandIcon } from './BrandIcon'

export function WorkbenchWindowPlaceholder({ target, placement }: { target: AppWindowTarget; placement: WorkbenchWindowPlacement }) {
  const name = target.kind === 'surface' ? (target.surface === 'survey' ? 'Survey' : 'Recall') : target.kind === 'tab' ? 'This Tab' : 'This Region'
  const returnLabel = target.kind === 'surface' ? 'Return to main window' : workbenchReturnLabel(placement.returnContext)
  const documentState = useWorkbenchPlacementDocument(placement)
  const recovery = useRef<HTMLButtonElement>(null)
  const preserveActionFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    const doc = button.ownerDocument
    return () => {
      if (doc.activeElement === button && doc.hasFocus()) queueMicrotask(() => {
        if (!button.isConnected && doc.activeElement === doc.body && doc.hasFocus()) recovery.current?.focus({ preventScroll: true })
      })
    }
  }, [])
  const status = documentState === 'retired' ? 'The separate window document ended.'
    : documentState === 'unconfirmed' ? 'Connection to the separate window is unconfirmed.'
    : name + ' is in a separate window.'
  return <div className="detached-workface">
    <div className="detached-workface__content">
      <div aria-hidden="true" className="detached-workface__art">
        <div className="detached-workface__origin" />
        <div className="detached-workface__window"><BrandIcon size={32} /></div>
      </div>
      <div className="detached-workface__details">
        <p className="detached-workface__title" role="status">{status}</p>
        <div className="detached-workface__actions">
          {documentState !== 'retired' && <>
            <Button ref={preserveActionFocus} variant="primary" onClick={() => void focusWorkbenchWindow(placement.window)}>
              <SemanticIcon name="action.open-external" size={14} aria-hidden="true" />Show window
            </Button>
            <Button ref={preserveActionFocus} onClick={() => void returnWorkbenchWindow(placement.window)}>
              <SemanticIcon name="navigation.return" size={14} aria-hidden="true" />{returnLabel}
            </Button>
          </>}
          {documentState !== 'connected' ? <Button ref={documentState === 'retired' ? recovery : undefined} variant={documentState === 'retired' ? 'primary' : 'secondary'} onClick={() => void openWorkbenchWindow(target)}>Recover original window</Button> : null}
        </div>
      </div>
    </div>
  </div>
}
