import { useContext, useState, type ReactElement } from 'react'
import { ChannelProfileAvatar } from '@agentmux/client-ui/components/ChannelProfileAvatar'
import { useSavedBots } from './useSavedBots'
import type { ConnectionSettingsPort } from '../../lib/connection-settings-port'
import { SearchInput } from '@agentmux/client-ui/input'
import type { ConnectionRecord } from '@agentmux/core/connections'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { SettingsNavigation } from '../SettingsNavigation'
import { connectionInitialSetupLabel } from '../../lib/mote-connection-default'
import { isLegacyLarkConnection } from './legacy-lark-connection'
import { connectionSummary } from './ConnectionSetupResult'
import { ConnectionIdentityFacts } from './ConnectionIdentityFacts'
import type { MoteIdentityReadings } from './MoteIdentityCards'

const BotIcon = semanticIconComponent('object.conversations')
const ConnectionIcon = semanticIconComponent('object.connection')
const NextIcon = semanticIconComponent('navigation.forward')

/** A view of the original library. Selection passes the exact record to its existing owner. */
export function ConnectionBotList({ records, readings, listIssue, onManage, source, active = true }: {
  source?: ConnectionSettingsPort['call']
  active?: boolean
  records: ConnectionRecord[]; readings: MoteIdentityReadings | null; listIssue: string
  onManage(record: ConnectionRecord): void
}) {
  const navigation = useContext(SettingsNavigation)
  const bots = useSavedBots(records, source, active)
  if (!records.length) return listIssue ? null : <div className="connector-library-empty">
    <ConnectionIcon size={22} />
    <p>After setup, connect a bot to an Agent’s conversation. A Mote is optional.</p>
  </div>
  const cards = bots.map(({ record, title, detail, avatar }) => {
    const presentation = navigation?.channelPresentation(record.config.application, record.config.adapterId)
    const legacy = isLegacyLarkConnection(record.config)
    const Icon = presentation?.icon ?? BotIcon
    const card = <article className="connector-record" key={record.config.connectionId} data-connection={record.config.connectionId}>
      <button type="button" className="connector-record__open" aria-label={`${legacy ? 'View legacy Lark record' : 'Manage'} ${title}${detail ? ' · ' + detail : ''} · ${record.config.application.appId}${record.config.application.issuer === undefined ? '' : ' · ' + record.config.application.issuer}`} onClick={() => onManage(record)}>
        <span className="connector-record__heading">
          <span className="connector-record__mark">
            <ChannelProfileAvatar key={avatar?.key} url={avatar?.url} size={32}><Icon size={22} /></ChannelProfileAvatar>
          </span>
          <span><strong className="connector-record__name">{title}</strong>
            <small>{legacy && 'Legacy Lark · '}{presentation?.title ?? record.config.application.domain}{detail && ' · ' + detail}</small>
          </span>
        </span>
        {readings ? <ConnectionIdentityFacts record={record} readings={readings} compact /> : <span className="connector-record__facts">
          <span className="connector-record__app"><code>{record.config.application.appId}</code></span>
          {record.config.application.issuer ? <span className="connector-record__app"><code>{record.config.application.issuer}</code></span> : null}
          <span data-identity-setup={record.initialSetup?.state ?? 'not-recorded'}><small>Setup</small>{connectionInitialSetupLabel(record)}</span>
          <span data-identity-sync><small>Connection</small>{connectionSummary(record)}</span>
        </span>}
        <span className="connector-record__action">{legacy ? 'View saved name' : 'Manage bot'} <NextIcon size={12} /></span>
      </button>
    </article>
    return { config: record.config, title, card }
  })
  return cards.length === 1 ? <div className="connector-bot-list">{cards[0]!.card}</div> : <FilteredBots cards={cards} />
}

/** Keep typing local to the already rendered cards, including the original Manage action. */
function FilteredBots({ cards }: { cards: { config: ConnectionRecord['config']; title: string; card: ReactElement }[] }) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const shown = needle ? cards.filter(({ title, config: { label, application } }) =>
    [title, label, application.appId, application.issuer].some(value => value?.toLowerCase().includes(needle))) : cards
  return <>
    <div className="connector-bot-filter">
      <SearchInput aria-label="Find saved bots" placeholder="Bot name, App ID or service instance" clearLabel="Clear bot search"
        value={query} onValueChange={setQuery} onKeyDown={event => {
          if (event.key === 'Escape' && query) {
            event.preventDefault()
            event.stopPropagation()
            setQuery('')
          }
        }} />
      {needle && shown.length > 0 ? <span role="status">{shown.length} of {cards.length}</span> : null}
    </div>
    {shown.length ? <div className="connector-bot-list">{shown.map(item => item.card)}</div>
      : <p className="settings-group-note" role="status">No matching saved bots. Try another name, App ID or service instance.</p>}
  </>
}
