import { useEffect, useState } from 'react'
import type { ConnectionRecord } from '@agentmux/core/connections'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { sameHostConnectionConfiguration } from '@agentmux/host/host-configuration'
import type { ConnectionHostingTarget, HostConfig } from '../../../../shared/contracts'
import { api } from '../../lib/api'
import { connectionSettingsPort, useConnectionSettingsPort } from '../../lib/connection-settings-port'
import { isLegacyLarkConnection } from './legacy-lark-connection'
import { connectionSummary } from './ConnectionSetupResult'
import { ConnectorInstanceList, ConnectorTypeGrid } from './ConnectorDirectory'
import { useSavedBots } from './useSavedBots'
import { settingsCatalog } from './settings-modules'
import type { SettingsPaneProps } from './settings-catalog'

const empty: ConnectionRecord[] = []
const Bot = semanticIconComponent('object.agent')
const Refresh = semanticIconComponent('action.refresh')
type Library = { reader: typeof api.connections.call; owner: HostConfig; target: ConnectionHostingTarget; records: ConnectionRecord[] }

/** One list per selected Host. Platform discovery never starts a bot or reads credentials. */
export function AgentConnectorsPane({ active, config, onNavigate }: SettingsPaneProps) {
  const [host, setHost] = useState('local')
  const [snapshot, setLibrary] = useState<Library>()
  const owner = config.hosts.find(item => item.id === host)
  const library = snapshot && sameHostConnectionConfiguration(snapshot.owner, owner) ? snapshot : undefined
  const [issue, setIssue] = useState('')
  const [reading, setReading] = useState(true)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!active || !owner) { setReading(true); return }
    const reader = api.connections.call
    let current = true
    setReading(true)
    setIssue('')
    void api.connections.hostingTarget(host).then(async target => {
      if (!current) return
      if (target.hostId !== host) throw new Error('The requested hosting Host could not be confirmed.')
      const { connections } = await connectionSettingsPort(target).call('connection.ls', {})
      if (current) setLibrary({ reader, owner, target, records: connections })
    }).catch(error => { if (current) setIssue(presentError(error)) })
      .finally(() => { if (current) setReading(false) })
    return () => { current = false }
  }, [active, host, owner, revision, api.connections.call])

  const localHostLabel = 'Background Host on this device'
  const target = library?.target
  const source = useConnectionSettingsPort(target ?? null).call
  const bots = useSavedBots(library?.records ?? empty, source, active && library?.reader === api.connections.call && !reading && !issue)
  const instances = bots.map(({ record, title, detail, avatar }) => {
    const { application, adapterId, connectionId } = record.config
    const platform = settingsCatalog.channelPresentation(application, adapterId)
    const legacy = isLegacyLarkConnection(record.config)
    const section = legacy ? 'lark' : platform?.section
    return {
      id: connectionId, title, avatar, icon: platform?.icon ?? Bot,
      description: [platform?.title ?? application.domain, application.appId, application.issuer, detail].filter(Boolean).join(' · '),
      status: legacy ? 'Legacy Lark · name only' : platform ? connectionSummary(record) : 'No settings page for this platform',
      ...(section && target && { onOpen: () => onNavigate({ section,
        botOrigin: { hostingTarget: target, connection: { application, adapterId, connectionId } } }) })
    }
  })
  const types = settingsCatalog.agentPlatforms.map(({ id, icon, title, description, keywords }) =>
    ({ id, icon, title, description, keywords, onOpen: () => onNavigate({ section: id, hostId: host }) }))
  return <div className="settings-pane-stack agent-connector-library">
    <section className="settings-group" aria-label="Saved bots">
      <header className="settings-pane-toolbar">
        <h3>Saved bots</h3>
        <NativeSelect aria-label="Bot hosting Host" value={host} onChange={event => {
          setLibrary(undefined)
          setHost(event.target.value)
        }}>
          {!owner && host !== 'local' && <option value={host}>{host} · unavailable</option>}
          <option value="local">{localHostLabel}</option>
          {config.hosts.filter(host => host.id !== 'local').map(host => <option key={host.id} value={host.id}>{host.label}</option>)}
        </NativeSelect>
        <Button type="button" onClick={() => setRevision(value => value + 1)}><Refresh size={14} />Refresh</Button>
      </header>
      {!owner && <p className="settings-inline-error" role="status">Host {host} is unavailable. Choose another Host or restore its configuration.</p>}
      {owner && reading && <p className="settings-group-note" role="status">Reading saved bots…</p>}
      {owner && issue && <p className="settings-inline-error" role="status">Could not refresh saved bots. {library ? 'Showing the last saved list. ' : ''}{issue}</p>}
      {owner && !reading && !issue && !instances.length && <p className="settings-group-note">No saved bots on this Host. Choose a platform below to get started.</p>}
      <ConnectorInstanceList items={instances} />
    </section>
    <section className="settings-group" aria-label="Platforms">
      <header><h3>Platforms</h3></header>
      <p className="settings-group-note">Bot hosting · {host === 'local' ? localHostLabel : owner?.label ?? host}</p>
      <ConnectorTypeGrid items={types} />
    </section>
  </div>
}
