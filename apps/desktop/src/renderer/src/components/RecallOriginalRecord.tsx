import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { RecallCard } from '@agentmux/core/notebook-observation'
import { ActivityView } from './ActivityView'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import type { ConversationRevealRequest } from '../lib/mailbox-message-navigation'
import { openRecallCardRecord } from '../lib/recall-card-navigation'
import { presentError } from '@agentmux/client-ui/error-presentation'

const Close = semanticIconComponent('action.close')

export function useRecallSourceNavigation(identity: string, active: boolean) {
  const [record, setRecord] = useState<RecallCard | null>(null)
  const [issue, setIssue] = useState<string | null>(null)
  const request = useRef(0)
  useEffect(() => {
    setRecord(null)
    setIssue(null)
    return () => { request.current++ }
  }, [identity, active])
  const open = useCallback((card: RecallCard) => {
    const current = ++request.current
    setIssue(null)
    void openRecallCardRecord(card).then(opened => {
      if (!opened && current === request.current) setRecord(card)
    }).catch(error => { if (current === request.current) setIssue(presentError(error)) })
  }, [])
  return { open, issue, dialog: active && record ? <RecallOriginalRecord key={record.id} card={record} onClose={() => setRecord(null)} /> : null }
}

/** Reopen the same original reader when there is no confirmed current Session workface. */
export function RecallOriginalRecord({ card, onClose }: { card: RecallCard; onClose: () => void }) {
  return <OriginalConversationRecord reference={card.reference} routeHostId={card.routeHostId} title={card.title}
    identity={JSON.stringify(['recall-card', card.id, card.reference])} onClose={onClose} />
}

export function OriginalConversationRecord({ reference, routeHostId, title, identity, onClose, returnFocus, findText }: {
  reference: RecallCard['reference']; routeHostId: string; title: string; identity: string; onClose(): void; returnFocus?: HTMLElement; findText?: string
}) {
  const [issue, setIssue] = useState<string | null>(null)
  const [located, setLocated] = useState(false)
  const [controller, setController] = useState<AbortController | null>(null)
  useEffect(() => {
    const current = new AbortController()
    setController(current)
    return () => current.abort()
  }, [identity])
  const request = useMemo<ConversationRevealRequest | null>(() => controller && ({
    generation: 1, record: reference, signal: controller.signal,
    ...(findText ? { findText } : {}),
    sourceKey: conversationMessageSourceKey(reference.agentSessionId, reference.source) ?? '',
    isCurrent: () => !controller.signal.aborted,
    present: () => !controller.signal.aborted,
    complete(found, error) {
      if (controller.signal.aborted) return
      if (found) setLocated(true)
      setIssue(found ? null : error ?? 'The exact original message could not be located.')
    }
  }), [reference, controller, findText])
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="dialog-surface recall-original-record" aria-describedby={undefined} onCloseAutoFocus={event => {
        if (returnFocus?.isConnected) { event.preventDefault(); returnFocus.focus({ preventScroll: true }) }
      }}>
        <header>
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close type="button" className="icon-button" aria-label="Close original conversation"><Close size={15}/></Dialog.Close>
        </header>
        {issue ? <p role="status">{issue}</p> : null}
        <ActivityView
          sessionId={reference.agentSessionId}
          executionHostId={routeHostId}
          capability="complete-events"
          compactUnavailable
          revealRequest={located ? null : request}
          conversationReading={{ reference: { hostId: routeHostId, agentSessionId: reference.agentSessionId },
            identity, initialRecord: reference, enabled: true, opened: true, readCaptured: true }}
        />
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
