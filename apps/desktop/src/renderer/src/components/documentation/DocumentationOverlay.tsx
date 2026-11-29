import { Button } from '@agentmux/client-ui/components/Button'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { useLayoutEffect, useRef, useState } from 'react'
import type { DocumentationTarget } from './DocumentationNavigation'
import { DocumentOverlayPortal, markWindowOverlayDismissal } from '../WindowOverlayHost'
import { useDeferredSurface } from '../../hooks/useDeferredSurface'
import './documentation.css'

const loadDocumentation = () => import('./DocumentationContent').then(module => module.DocumentationContent)

/** The original pane stays mounted below this read-only document. */
export function DocumentationOverlay({ opener, onClose, target = 'protocols' }: { opener: HTMLElement | null; onClose(): void; target?: DocumentationTarget }) {
  const remote = target === 'remote-execution'
  const [commands, setCommands] = useState(false)
  const switcher = useRef<HTMLButtonElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const entry = useDeferredSurface('documentation', true, loadDocumentation)
  useLayoutEffect(() => {
    const dialog = content.current
    if (!dialog || entry?.status !== 'loaded' || (dialog.ownerDocument.activeElement !== close.current && dialog.ownerDocument.activeElement !== switcher.current)) return
    dialog.querySelector<HTMLInputElement>(commands ? '[data-cli-search]' : '[data-documentation-search]')?.focus()
  }, [entry, commands])
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="dialog-scrim" />
      <Dialog.Content ref={content} className="documentation-dialog dialog-surface"
        onOpenAutoFocus={event => {
          const search = content.current?.querySelector<HTMLInputElement>(commands ? '[data-cli-search]' : '[data-documentation-search]')
          if (search) { event.preventDefault(); search.focus() }
        }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          const document = opener?.ownerDocument, active = document?.activeElement
          if (opener?.isConnected && (active === document?.body || active === opener || !active?.isConnected || content.current?.contains(active))) opener.focus({ preventScroll: true })
        }}
        onEscapeKeyDown={markWindowOverlayDismissal}>
        <header className="documentation-dialog__header">
          <span className="documentation-dialog__symbol"><SemanticIcon name={remote ? 'object.document' : commands ? 'object.terminal' : 'object.amux-protocols'} size={22} aria-hidden="true" /></span>
          <div><span className="documentation-dialog__eyebrow">Documentation</span><Dialog.Title>{remote ? 'Remote work guide' : commands ? 'amux Commands' : 'amux Protocols'}</Dialog.Title>
            <Dialog.Description>{remote ? 'Project, Agent device and continuing original work. From this app version’s Core guide.' : commands ? 'Browse this version’s CLI and copy commands. Nothing runs here.' : 'Original text and readable cards from this app version’s protocol definitions.'}</Dialog.Description></div>
          {!remote && <button type="button" ref={switcher} className="small-button documentation-switch"
            onClick={() => setCommands(current => !current)}>
            <SemanticIcon name={commands ? 'object.amux-protocols' : 'object.terminal'} size={14} aria-hidden="true" />
            {commands ? 'Protocols' : 'CLI commands'}
          </button>}
          <Dialog.Close ref={close} className="icon-button" aria-label="Close documentation" title="Close documentation"><SemanticIcon name="action.close" size={16} /></Dialog.Close>
        </header>
        {entry?.status === 'loaded' ? <entry.Component target={target} commands={commands && !remote} />
          : entry?.status === 'failed' ? <div className="documentation-guide" role="alert">Could not open documentation. <Button onClick={() => {
            close.current?.focus()
            entry.retry()
          }}>Retry</Button></div>
            : <div className="documentation-guide" role="status">Opening documentation…</div>}
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
