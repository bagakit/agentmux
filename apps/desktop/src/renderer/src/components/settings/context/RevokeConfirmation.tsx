import type { KeyboardEvent, Ref } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import type { ContextSubscription } from '@agentmux/core'
import { GrantTarget } from './ContextConversation'
import { ReadingScope } from './GrantControls'
import { useInlinePanel } from './useInlinePanel'

export function useRevokePanel(close: () => void) {
  const { trigger, panel } = useInlinePanel()
  function cancel() {
    close()
    trigger.current?.focus()
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.defaultPrevented || isImeOwnedKeyboardEvent(event)) return
    event.preventDefault()
    cancel()
  }
  return { trigger, panel, cancel, onKeyDown }
}

export function RevokeConfirmation({ panel, item, name, displayName, busy, cancel, confirm }: {
  panel: Ref<HTMLDivElement>
  item: ContextSubscription
  name: string
  displayName: string | undefined
  busy: boolean
  cancel(): void
  confirm(): void
}) {
  const { target, subscriptionId, source } = item
  return <div ref={panel} className="context-detail grant-confirm">
    <GrantTarget name={name} source={source} displayName={displayName} />
    <ReadingScope item={item} label="Reading limit" />
    <details>
      <summary>Grant <code>{subscriptionId}</code></summary>
      <code>{target.expectedResource.workspacePath} · {target.spaceId} / {target.zoneId}</code>
    </details>
    <p>Revoking access cancels unused disclosures and approvals for this conversation and disables its event hook.</p>
    <div className="context-actions">
      <Button disabled={busy} onClick={cancel}>Cancel</Button>
      <Button disabled={busy} variant="danger" onClick={confirm}>Revoke access</Button>
    </div>
  </div>
}
