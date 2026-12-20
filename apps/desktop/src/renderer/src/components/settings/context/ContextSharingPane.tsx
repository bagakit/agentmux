import { useContext, useMemo, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ContextSource, UserContextResultMap } from '@agentmux/core'
import { sameMotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { useSubscriptionOperations } from './grantReview'
import { collectionTiming } from '../../../lib/context-source'
import { hookLabels } from '../../../lib/mote-automation'
import type { SettingsPaneProps } from '../settings-catalog'
import { HookActivity } from '../automation/HookActivity'
import { ConversationIdentity, repeatedNames } from './ContextConversation'
import { ContextDeliverySwitch } from './ContextDeliverySwitch'
import { ContextHome, useGrantWrites } from './ContextHome'
import { GrantAction, ReadingScope } from './GrantControls'
import { humanConnectorName } from './HumanConnectorCatalog'
import { useLocalMoteHomes } from './LocalMotePane'
import { ContextSyncStatus } from '../../ContextSyncStatus'
import { RevokeConfirmation, useRevokePanel } from './RevokeConfirmation'
import { useDeliveryPage } from './useDeliveryPage'

type Sharing = UserContextResultMap['context.sharing']['items'][number]
const suffix = (id: string) => '…' + id.slice(-Math.min(6, Math.max(1, Math.floor(id.length / 2))))
const personalTiming = { off: 'Off', background: 'Background', on: 'On demand' }
const time = (at: number) => new Date(at).toLocaleString()

function SharingDetails({ item, subject, archived, activityFor }: {
  item: Sharing; subject: string; archived: boolean | undefined; activityFor: string | undefined
}) {
  const { personal, subscription: sub, hook, latest } = item
  const range = sub.scope?.range
  const retention = hook.context?.retention ?? personal?.retention
  const rules = hook.rules?.filter(rule => rule.enabled) ?? []
  const hold = range ? 'History only' : sub.receiving === false ? 'Paused' : archived ? 'Archived' :
    archived === undefined || !hook.context ? 'Status unknown' : !hook.executable ? 'Unavailable' : ''
  const summary = 'Collection & activity' + (personal?.issue || sub.issue || rules.some(rule => rule.issue) ? ' · Check settings' : '')
  return <details className="sharing-detail">
    <summary aria-label={summary + ' · ' + subject}>{summary}</summary>
    <dl className="context-sharing-facts">
      <div><dt>Personal collection</dt><dd>{personal ? personalTiming[collectionTiming(personal)] : 'No personal archive'}
        {personal?.issue ? ' · Check source' : personal?.more ? ' · Partial' : ''}</dd></div>
      <div><dt>New records</dt><dd>{retention === 'metadata' ? 'Metadata only' :
        retention === 'full' ? 'Full messages' : 'Retention unknown'}</dd></div>
      <div><dt>Shared source sync</dt><dd>{range ? 'History only' :
        sub.issue ? 'Check subscription' : sub.collectedAt === null ? 'No confirmed sync' :
          time(sub.collectedAt) + (sub.more ? ' · Partial' : '')}</dd></div>
      <div><dt>Wake rules</dt><dd>{hold && hold + ' · '}
        {rules.length ? rules.map(rule => hookLabels[rule.event]).join(', ') : 'None enabled'}
        {hook.enabled && ' · Calendar recording enabled'}
        {rules.some(rule => rule.issue) && ' · Check rules'}</dd></div>
      <div><dt>Last activity</dt><dd>{latest ? <>
        {latest.execution ? hookLabels[latest.execution.event] + ' · ' + latest.execution.status : 'Calendar record'}
        {' · ' + time(latest.at)}</> : 'None recorded'}</dd></div>
    </dl>
    {activityFor && latest && <HookActivity name={activityFor} target={sub.target} source={sub.source} subscriptionId={sub.subscriptionId} />}
  </details>
}

export function ContextSharingPane({ active, onNavigate }: SettingsPaneProps) {
  const { homes, directory } = useLocalMoteHomes(active)
  const byZone = useMemo(() => new Map(homes.map(home => [home.target.zoneId, home])), [homes])
  const [, select] = useContext(ContextHome)!
  const [source, filter] = useState<ContextSource>()
  const [after, move] = useState<string>()
  const [revealed, reveal] = useState<string>()
  const [revoking, confirm] = useState<string>()
  const revoke = useRevokePanel(() => confirm(undefined))
  const writes = useGrantWrites()
  const operations = useSubscriptionOperations(writes)
  const { displayPage: page, refreshing, error, reload, change } = useDeliveryPage(active, 'context.sharing', {
    ...(source && { source }), ...(after && { after })
  })

  const rows = (page?.items ?? []).map(item => {
    const { target, source: chat } = item.subscription
    const candidate = byZone.get(target.zoneId)
    const home = candidate && sameMotePreferencesTarget(candidate.target, target) ? candidate : undefined
    const name = home?.name ?? (directory.reading ? 'Loading home…' : 'Home unavailable')
    const title = item.personal?.displayName
    const summary = title || JSON.stringify([chat.adapterId, suffix(chat.channelId), suffix(chat.accountId)])
    const recipient = JSON.stringify([name, chat.adapterId, chat.channelId, chat.accountId])
    return { item, home, name, title, summary, recipient }
  })
  const collisions = repeatedNames(rows.map(row => row.summary))
  const sameRecipient = repeatedNames(rows.map(row => row.recipient))

  function show(chat?: ContextSource, cursor?: string) {
    confirm(undefined)
    if (source !== chat || after !== cursor) reveal(undefined)
    filter(chat)
    move(cursor)
    if (source === chat && after === cursor) reload()
  }

  const refresh = <Button onClick={() => show(source, after)}>Refresh</Button>
  return <div className="settings-pane-stack context-settings">
    <section>
      <div className="context-line">
        <h3>{source ? humanConnectorName(source.adapterId) + ' · ' + suffix(source.channelId) : 'Shared conversations'}</h3>
        <div className="context-actions">
          {source && <Button onClick={() => show()}>All conversations</Button>}
          <Button onClick={() => onNavigate('context-sources')}>Grant access</Button>
          <Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button>
          {refreshing && <span role="status">Refreshing…</span>}
          {!error && refresh}
        </div>
      </div>
      <ContextSyncStatus />
      {directory.error && <p role="alert">Could not verify Mote homes. Check Mote availability in the directory.</p>}
      {error && <div role="alert" className="context-line context-notice">
        <p>Sharing status unknown. {page && 'Showing the last view. '}Refresh to check access.</p>{refresh}
      </div>}
      {!page ? !error && <p role="status">Loading shared conversations…</p> :
          !page.items.length ? !error && <p>{after ? 'No more grants.' : source ? 'No grants for this conversation.' : 'No conversations shared yet.'}</p> :
            <ul>{rows.map(({ item, home, name, title, summary, recipient }) => {
              const { subscription: sub } = item
              const { target, subscriptionId, source: chat } = sub
              const operation = operations.get(subscriptionId)
              const busy = operation?.kind === 'revoking'
              const distinguish = collisions.has(summary)
              const channel = distinguish ? chat.channelId : suffix(chat.channelId)
              const account = distinguish ? chat.accountId : suffix(chat.accountId)
              const reference = sameRecipient.has(recipient) ? ' · Grant ' + subscriptionId : ''
              const connector = humanConnectorName(chat.adapterId)
              const subject = [title, (!title || distinguish) && connector, name, channel, account].filter(Boolean).join(' · ') + reference
              const identified = revealed === subscriptionId
              const navigate = (section: 'context-subscriptions' | 'context-access' | 'automation-hooks') => {
                if (home) select(home.id)
                onNavigate(section, JSON.stringify({ target, subscriptionId }))
              }
              return <li key={subscriptionId} className="sharing-row" onKeyDown={revoking === subscriptionId ? revoke.onKeyDown : undefined}>
                <div className="context-line">
                  <ConversationIdentity source={chat} title={<><bdi>{title || connector}</bdi> → <bdi>{name}</bdi></>}>
                    <div className="context-home">
                      {title && connector + ' · '}Account {account} · {channel}{reference}
                      {home?.archived && ' · Archived'}
                      <GrantAction subject={subject} aria-expanded={identified} onClick={() => reveal(identified ? undefined : subscriptionId)}>{identified ? 'Hide IDs' : 'Show IDs'}</GrantAction>
                    </div>
                    {identified && <p>Source <code>{chat.channelId}</code><br />Account <code>{chat.accountId}</code><br />Grant <code>{subscriptionId}</code></p>}
                  </ConversationIdentity>
                  <ContextDeliverySwitch refresh={reload} subscription={sub} subject={subject} change={change(sub)}
                    disabled={busy || (!home || home.archived) && sub.receiving === false} />
                </div>
                {(!home || home.archived) && sub.receiving === false && <p>Restore this Mote’s original home to resume.</p>}
                {operation?.kind === 'failed' && <p role="alert">{operation.error}</p>}
                <ReadingScope item={sub} />
                <div className="context-actions sharing-tools">
                  <SharingDetails item={item} subject={subject} archived={home?.archived} activityFor={active && home ? name : undefined} />
                  {home && <GrantAction subject={subject} onClick={() => navigate('context-subscriptions')}>Subscriptions</GrantAction>}
                  <details onToggle={event => { if (!event.currentTarget.open && revoking === subscriptionId) confirm(undefined) }}>
                    <summary aria-label={'More actions · ' + subject}>More actions</summary>
                    <div className="context-actions">
                      {!source && <GrantAction subject={subject} onClick={() => show(chat)}>Same conversation</GrantAction>}
                      {home ? <>
                        <GrantAction subject={subject} onClick={() => navigate('automation-hooks')}>Hooks</GrantAction>
                        <GrantAction subject={subject} onClick={() => navigate('context-access')}>Permissions</GrantAction>
                      </> : <GrantAction subject={subject} onClick={() => onNavigate('mote')}>Mote settings</GrantAction>}
                      <GrantAction subject={subject} disabled={busy} aria-expanded={revoking === subscriptionId}
                        onClick={event => { revoke.trigger.current = event.currentTarget; confirm(subscriptionId) }}>{busy ? 'Revoking…' : 'Revoke…'}</GrantAction>
                    </div>
                  </details>
                </div>
                {revoking === subscriptionId && <RevokeConfirmation item={sub} name={name} displayName={title}
                  panel={revoke.panel} busy={busy} cancel={revoke.cancel} confirm={() => {
                    confirm(undefined)
                    void writes.update(sub, 'context.revoke')
                  }} />}
              </li>
            })}</ul>}
      <div className="context-actions">
        {after && <Button onClick={() => show(source)}>First page</Button>}
        {page?.next && <Button onClick={() => show(source, page.next!)}>Next page</Button>}
      </div>
    </section>
    <section aria-label="Sharing rules">
      <details className="grant-explanation">
        <summary>Pausing and retention</summary>
        <dl className="context-sharing-rules">
          <div>
            <dt>Pause delivery</dt>
            <dd>Pausing keeps the grant but stops reading, sync and new triggers. Other grants, personal collection and delivered work stay unchanged.</dd>
          </div>
          <div>
            <dt>Retention</dt>
            <dd>Retention applies to new records. Older messages may still contain text.</dd>
          </div>
        </dl>
      </details>
    </section>
  </div>
}
