import { useLayoutEffect, useState } from 'react'
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { focusTopicContextKey } from '../lib/focus-collection-lanes'
import { FOCUS_BUCKETS, focusNeutralGroupSummary, type FocusBucket, type FocusContext } from '../lib/focus-context'
import { FOCUS_BUCKET_PRESENTATION, FocusContextStateMark } from './FocusContextState'
import { DocumentOverlayPortal } from './WindowOverlayHost'

/** Reading this list never opens a Session or consumes a card's change marker. */
export function FocusGroupDetails({ id, anchor, scope, groups, changed, changeLabel, name, onDismiss }: {
  id: string; anchor: HTMLButtonElement; scope: FocusBucket | 'all'; name: string
  groups: Record<FocusBucket, readonly FocusContext[]>; changed: ReadonlySet<string>; changeLabel: string | undefined; onDismiss(): void
}) {
  const [panel, setPanel] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    if (!panel) return
    const previousFocus = panel.ownerDocument.activeElement
    let current = true, positioned = false
    const update = async () => {
      const { x, y } = await computePosition(anchor, panel, { strategy: 'fixed', placement: 'bottom-end', middleware: [offset(4), flip(), shift({ padding: 8, crossAxis: true })] })
      if (current) {
        Object.assign(panel.style, { left: `${x}px`, top: `${y}px`, visibility: 'visible' })
        // A hidden portal cannot accept the default dialog focus until it is positioned.
        if (!positioned && panel.ownerDocument.activeElement === previousFocus) panel.focus({ preventScroll: true })
        positioned = true
      }
    }
    const stop = autoUpdate(anchor, panel, () => { void update() })
    return () => { current = false; stop() }
  }, [anchor, panel])

  // Return focus before the expanded marker disappears, so a pending sort cannot move the keyboard target.
  function restoreFocus() {
    const doc = anchor.ownerDocument
    if (doc.activeElement === doc.body || panel?.contains(doc.activeElement)) anchor.focus({ preventScroll: true })
  }

  const buckets = scope === 'all' ? FOCUS_BUCKETS : [scope]
  return <Dialog.Root modal={false} open onOpenChange={next => { if (!next) onDismiss() }}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Content ref={setPanel} id={id} className="tab-context-menu focus-group-details" data-focus-group-details=""
        aria-describedby={undefined} onOpenAutoFocus={event => event.preventDefault()} onEscapeKeyDown={restoreFocus} onCloseAutoFocus={event => {
          event.preventDefault()
          restoreFocus()
        }}>
        <div className="focus-group-details__title">
          <Dialog.Title>{name}</Dialog.Title>
          <Dialog.Close className="icon-button" aria-label="Close" onClick={restoreFocus}><SemanticIcon name="action.close" size={13} /></Dialog.Close>
        </div>
        {scope === 'all' && changeLabel ? <p>{changeLabel}</p> : null}
        <div className="focus-group-details__list" tabIndex={0}>
          {buckets.map(bucket => {
            const rows = groups[bucket]
            const neutral = bucket === 'idle' && rows.length ? focusNeutralGroupSummary(rows) : null
            return <section key={bucket}>
              <h4>{neutral?.label ?? FOCUS_BUCKET_PRESENTATION[bucket].label} · {rows.length}</h4>
              {neutral ? <small>{neutral.detail}</small> : null}
              {rows.map(context => {
                const key = focusTopicContextKey(context.hostId, context.id)
                const marked = changed.has(key)
                return <div key={key} className="focus-group-member" data-group-changed={marked || undefined}>
                  <FocusContextStateMark context={context} />
                  <span>{context.name}</span>
                  {marked ? <span className="focus-context__group-change" role="img" aria-label="State changed this visit, not opened since" /> : null}
                  <small>{context.stateLabel}</small>
                </div>
              })}
            </section>
          })}
        </div>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
