import { useContext, useMemo, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ContextSource, UserContextResultMap } from '@agentmux/core'
import { sameMotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { api } from '../../../lib/api'
import { hookLabels } from '../../../lib/mote-automation'
import type { SettingsPaneProps } from '../settings-catalog'
import { useSettingsSave } from '../SettingsSaveBar'
import { HookActivity } from '../automation/HookActivity'
import { repeatedNames } from './ContextConversation'
import { ContextDeliverySwitch } from './ContextDeliverySwitch'
import { ContextHome } from './ContextHome'
import { ReadingScope } from './GrantControls'
import { HumanConnectorIcon, humanConnectorName } from './HumanConnectorCatalog'
import { useLocalMoteHomes } from './LocalMotePane'
import { useInlinePanel } from './useInlinePanel'
import { useDeliveryPage } from './useDeliveryPage'

type Sharing = UserContextResultMap['context.sharing']['items'][number]
const suffix = (id: string) => '…' + id.slice(-Math.min(6, Math.max(1, Math.floor(id.length / 2))))
const time = (at: number) => new Date(at).toLocaleString()

function SharingDetails({ item, archived }: { item: Sharing; archived?: boolean | undefined }) {
  const { personal, subscription: sub, hook, latest } = item
  const range = sub.scope?.range
  const retention = hook.context?.retention ?? personal?.retention
  const rules = hook.rules?.filter(rule => rule.enabled) ?? []
  const hold = range ? 'History only' : sub.receiving === false ? 'Paused' : archived ? 'Archived' :
    archived === undefined || !hook.context ? 'Status unknown' : !hook.executable ? 'Unavailable' : ''
  return <>
    <div className="sharing-limit">
      <ReadingScope item={sub} />
    </div>
    <details className="sharing-detail">
      <summary>Collection &amp; activity{(personal?.issue || sub.issue || rules.some(rule => rule.issue)) && ' · Check settings'}</summary>
      <dl className="context-sharing-facts">
        <div><dt>Personal collection</dt><dd>{!personal ? 'No personal archive' : !personal.enabled ? 'Off' :
          personal.continuous ? 'Background' : 'On demand'}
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
    </details>
  </>
}

export function ContextSharingPane({ active, onNavigate }: SettingsPaneProps) {
  const { homes, directory } = useLocalMoteHomes(active)
  const byZone = useMemo(() => new Map(homes.map(home => [home.target.zoneId, home])), [homes])
  const [, select] = useContext(ContextHome)!
  const [source, filter] = useState<ContextSource>()
  const [after, move] = useState<string>()
  const [revealed, reveal] = useState<Sharing>()
  const { panel, trigger } = useInlinePanel()
  const [revoking, confirm] = useState<string>()
  const action = useSettingsSave()
  const [uncertain, setUncertain] = useState<Set<Sharing>>(new Set())
  const { page, error, reload, change } = useDeliveryPage(active, 'context.sharing', {
    ...(source && { source }), ...(after && { after })
  })

  const rows = (page?.items ?? []).map(item => {
    const { target, source: chat } = item.subscription
    const candidate = byZone.get(target.zoneId)
    const home = candidate && sameMotePreferencesTarget(candidate.target, target) ? candidate : undefined
    const name = home?.name ?? (directory.reading ? 'Loading home…' : 'Home unavailable')
    const title = item.personal?.displayName
    const compact = JSON.stringify([name, title, chat.adapterId, suffix(chat.channelId), suffix(chat.accountId)])
    return { item, home, name, title, compact, channelKey: JSON.stringify([compact, chat.channelId]),
      accountKey: JSON.stringify([compact, chat.channelId, chat.accountId]) }
  })
  const collisions = repeatedNames(rows.map(row => row.compact))
  const sameChannel = repeatedNames(rows.map(row => row.channelKey))
  const sameAccount = repeatedNames(rows.map(row => row.accountKey))

  function show(chat?: ContextSource, cursor?: string) {
    confirm(undefined)
    action.resolve()
    setUncertain(new Set())
    filter(chat)
    move(cursor)
    if (source === chat && after === cursor) reload()
  }

  const refresh = <Button disabled={action.saving} onClick={() => show(source, after)}>Refresh</Button>
  return <div className="settings-pane-stack context-settings">
    <section>
      <div className="context-line">
        <h3>{source ? humanConnectorName(source.adapterId) + ' · ' + suffix(source.channelId) : 'Conversations shared with Motes'}</h3>
        <div className="context-actions">
          {source && <Button onClick={() => show()}>All conversations</Button>}
          <Button onClick={() => onNavigate('context-sources')}>Grant access</Button>
          <Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button>
          {!error && refresh}
        </div>
      </div>
      {page && !error && <p>This snapshot shows saved settings and activity at last refresh. Live connection status is unknown.</p>}
      {directory.error && <p role="alert">Could not verify Mote homes. Check Mote availability in the directory.</p>}
      {action.error && <p role="alert">Revocation unconfirmed. Refresh to check access.</p>}
      {error ? <div role="alert" className="context-line context-notice"><p>Sharing status unknown. Refresh to check access.</p>{refresh}</div> :
        !page ? <p role="status">Loading shared conversations…</p> :
          !page.items.length ? <p>{after ? 'No more grants.' : source ? 'No grants for this conversation.' : 'No conversations shared yet.'}</p> :
            <ul>{rows.map(({ item, home, name, title, compact, channelKey, accountKey }) => {
              const { subscription: sub } = item
              const { target, subscriptionId, source: chat } = sub
              const distinguish = collisions.has(compact)
              const channel = distinguish ? chat.channelId : suffix(chat.channelId)
              const account = sameChannel.has(channelKey) ? chat.accountId : suffix(chat.accountId)
              const reference = sameAccount.has(accountKey) ? ' · Grant ' + subscriptionId : ''
              const identified = revealed === item
              const navigate = (section: 'context-subscriptions' | 'context-access' | 'automation-hooks') => {
                if (home) select(home.id)
                onNavigate(section, JSON.stringify({ target, subscriptionId }))
              }
              return <li key={subscriptionId} className="sharing-row">
                <div className="context-line">
                  <div>
                    <h3><HumanConnectorIcon adapterId={chat.adapterId} /><bdi>{title || humanConnectorName(chat.adapterId)}</bdi> → {name}</h3>
                    <div className="context-home">{title && humanConnectorName(chat.adapterId) + ' · '}{channel} · Account {account}
                      {reference}
                      {home?.archived && ' · Archived'}
                      <Button aria-expanded={identified} onClick={() => reveal(identified ? undefined : item)}>{identified ? 'Hide IDs' : 'Show IDs'}</Button>
                    </div>
                    {identified && <p>Source <code>{chat.channelId}</code><br />Account <code>{chat.accountId}</code><br />Grant <code>{subscriptionId}</code></p>}
                  </div>
                  <ContextDeliverySwitch subscription={sub} disabled={action.saving || (!home || home.archived) && sub.receiving === false}
                    label={(sub.scope?.range ? 'Read archive ' : 'Receive ') + (title || humanConnectorName(chat.adapterId)) + ' for ' + name + ' · ' + channel + ' · ' + account + reference}
                    change={change(sub)} />
                </div>
                {(!home || home.archived) && sub.receiving === false && <p>Restore this Mote’s original home to resume.</p>}
                <SharingDetails item={item} archived={home?.archived} />
                {active && home && item.latest && <HookActivity name={name} target={target} source={chat} subscriptionId={subscriptionId} />}
                <div className="context-actions sharing-tools">
                  {home && <Button onClick={() => navigate('context-subscriptions')}>Subscriptions</Button>}
                  <details>
                    <summary>More actions</summary>
                    <div className="context-actions">
                      {!source && <Button onClick={() => show(chat)}>Same conversation</Button>}
                      {home ? <>
                        <Button onClick={() => navigate('automation-hooks')}>Hooks</Button>
                        <Button onClick={() => navigate('context-access')}>Permissions</Button>
                      </> : <Button onClick={() => onNavigate('mote')}>Mote settings</Button>}
                      <Button disabled={action.saving || uncertain.has(item)} aria-expanded={revoking === subscriptionId}
                        onClick={event => { trigger.current = event.currentTarget; confirm(subscriptionId) }}>Revoke…</Button>
                    </div>
                  </details>
                </div>
                {revoking === subscriptionId && <div ref={panel} className="context-detail">
                  <p>Revoke this grant for <strong>{name}</strong>{title && <> · <bdi>{title}</bdi></>}?</p>
                  <dl className="context-sharing-facts">
                    <div><dt>Account</dt><dd><code>{chat.accountId}</code></dd></div>
                    <div><dt>Conversation</dt><dd><code>{chat.channelId}</code></dd></div>
                    <div><dt>Grant</dt><dd><code>{subscriptionId}</code></dd></div>
                    <div><dt>Reading limit</dt><dd><ReadingScope item={sub} /></dd></div>
                  </dl>
                  <details><summary>Home identifiers</summary>
                    <code>{target.expectedResource.workspacePath} · {target.spaceId} / {target.zoneId}</code>
                  </details>
                  <p>This cancels unused approvals and disclosures and disables this grant’s hook.</p>
                  <div className="context-actions">
                    <Button disabled={action.saving} onClick={() => confirm(undefined)}>Cancel</Button>
                    <Button disabled={action.saving || uncertain.has(item)} variant="danger" onClick={() => void action.run(async () => {
                      try { await api.userContext.call('context.revoke', { subscriptionId }) }
                      catch (error) { setUncertain(current => new Set(current).add(item)); throw error }
                      show(source, after)
                    })}>Revoke access</Button>
                  </div>
                </div>}
              </li>
            })}</ul>}
      <div className="context-actions">
        {after && <Button onClick={() => show(source)}>First page</Button>}
        {page?.next && <Button onClick={() => show(source, page.next!)}>Next page</Button>}
      </div>
    </section>
    <section aria-label="Sharing rules">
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
    </section>
  </div>
}
