import { useLayoutEffect, useRef, useState } from 'react'
import type { HumanSource, UserContextResultMap } from '@agentmux/core'
import { Button } from '@agentmux/client-ui/components/Button'
import { SegmentedControl } from '@agentmux/client-ui/components/SegmentedControl'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { api } from '../../lib/api'
import { hasPendingBackfill } from '../../lib/context-source'
import { useSettingsSave } from '../settings/SettingsSaveBar'
import { AccountPicker, useHumanConnectors } from '../settings/context/HumanConnectors'
import { validChannelId } from '../settings/context/HumanConnectorCatalog'
import { ConversationPicker, conversationId, useConversationPicker, type ConversationChoice } from '../settings/context/ConversationPicker'
import './FindConversation.css'

export type OpenConversation = 'collect' | 'review-text' | 'read'

type FindProps = {
  collecting(source: HumanSource['source']): boolean
  onBack(): void
  onOpen(item: HumanSource, action: OpenConversation): void
}

/** The personal directory stores a target, never a grant. Only the reader starts collection. */
export function FindConversation({ collecting, onBack, onOpen }: FindProps) {
  const [account, verify] = useState<UserContextResultMap['context.account']>()
  const [choice, choose] = useState<ConversationChoice>()
  const [retention, retain] = useState<HumanSource['retention']>('full')
  const { connectors, error, reload } = useHumanConnectors(!!account)
  const picker = useConversationPicker(account, connectors?.find(item => item.adapterId === account?.adapterId)?.capabilities)
  const action = useSettingsSave()
  const channelId = conversationId(choice)
  const ready = account && validChannelId(account.adapterId, channelId)
  const busy = !!ready && collecting({ ...account, channelId })
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  function select(next: ConversationChoice) {
    choose(next)
    action.resolve()
  }
  function save() {
    if (!account || !ready || busy || picker.open) return
    const name = typeof choice === 'object' && choice.name
    void action.run(async () => {
      const { existing, ...item } = await api.userContext.call('context.source', {
        source: { ...account, channelId }, createOnly: true, enabled: true, continuous: false, retention,
        ...(name && { displayName: name })
      })
      // An existing source can be paused, use a different retention policy or have a dated backfill in flight.
      if (!mounted.current) return
      if (existing && item.enabled && item.retention === 'metadata' && retention === 'full') {
        onOpen(item, 'review-text')
        return
      }
      const collect = !existing || (item.enabled && item.retention === retention && !hasPendingBackfill(item))
      onOpen(item, collect ? 'collect' : 'read')
    })
  }

  return <div className="inbox-find">
    <div className="context-settings">
      <Button onClick={onBack}><SemanticIcon name="navigation.back" size={14} aria-hidden="true" />Back to messages</Button>
      <h2>Find a conversation</h2>
      <fieldset disabled={action.saving}>
        <AccountPicker active initialAccount={account?.accountId}
          onReset={() => { verify(undefined); select(undefined) }}
          onVerified={(adapterId, accountId) => verify({ adapterId, accountId })} />
        {account && <>
          {error && <div role="alert">{error} <Button onClick={reload}>Retry capabilities</Button></div>}
          <ConversationPicker picker={picker} choice={choice} onSelect={select}>
            {ready && <div className="inbox-find__save">
              <p>Account <bdi>{account.accountId}</bdi> · Collect on this Host until caught up or paused. New sources are on demand. No access is granted to a Mote.</p>
              <SegmentedControl aria-label="Keep from new messages" value={retention}
                options={[{ value: 'full', label: 'Full messages' }, { value: 'metadata', label: 'Details only' }]}
                onValueChange={value => { retain(value); action.resolve() }} />
              <p>{retention === 'full' ? 'Keep message text for this and future collections.' :
                'Keep sender, time, ID and type without message text.'}</p>
              <p>Existing sources keep their settings. You’ll review any change to full messages first. Paused chats and unfinished imports won’t start automatically.</p>
              {action.state === 'error' && <p role="alert">{action.error || 'Could not confirm the saved source. Try again.'}</p>}
              <Button variant="primary" onClick={save} disabled={busy || action.saving}>
                {busy ? 'Collecting…' : action.saving ? 'Saving…' : 'Save and collect'}
              </Button>
            </div>}
          </ConversationPicker>
        </>}
      </fieldset>
    </div>
  </div>
}
