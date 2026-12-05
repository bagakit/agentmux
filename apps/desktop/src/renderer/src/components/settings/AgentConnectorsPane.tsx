import { useEffect, useState } from 'react'
import type { ConnectionRecord } from '@agentmux/core/connections'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ConnectionHostingTarget } from '../../../../shared/contracts'
import { api } from '../../lib/api'
import { connectionSettingsPort } from '../../lib/connection-settings-port'
import { connectionSummary } from './ConnectionSetupResult'
import { ConnectorInstanceList, ConnectorTypeGrid } from './ConnectorDirectory'
import { settingsCatalog } from './settings-modules'
import type { SettingsPaneProps } from './settings-catalog'

const Bot = semanticIconComponent('object.agent')
const Refresh = semanticIconComponent('action.refresh')
type Library = { target: ConnectionHostingTarget; records: ConnectionRecord[] }

/** One list per selected Host. Platform discovery never starts a bot or reads credentials. */
export function AgentConnectorsPane({ active, config, onNavigate }: SettingsPaneProps) {
  const [host, setHost] = useState('local')
  const [library, setLibrary] = useState<Library>()
  const [issue, setIssue] = useState('')
  const [reading, setReading] = useState(true)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!active) return
    let current = true
    setReading(true)
    setIssue('')
    void api.connections.hostingTarget(host).then(async target => {
      if (!current) return
      const { connections } = await connectionSettingsPort(target).call('connection.ls', {})
      if (current) setLibrary({ target, records: connections })
    }).catch(error => { if (current) setIssue(presentError(error)) })
      .finally(() => { if (current) setReading(false) })
    return () => { current = false }
  }, [active, host, revision])

  const instances = library?.records.map(record => {
    const { application, adapterId, connectionId, label } = record.config
    const platform = settingsCatalog.channelPresentation(application, adapterId)
    return {
      id: connectionId, title: label, icon: platform?.icon ?? Bot,
      description: [platform?.title ?? application.domain, application.appId, application.issuer].filter(Boolean).join(' · '),
      status: platform ? connectionSummary(record) : 'No settings page for this platform',
      ...(platform && { onOpen: () => onNavigate({ section: platform.section,
        botOrigin: { hostingTarget: library.target, connection: { application, adapterId, connectionId } } }) })
    }
  }) ?? []
  const types = settingsCatalog.agentPlatforms.map(({ id, icon, title, description, keywords }) =>
    ({ id, icon, title, description, keywords, onOpen: () => onNavigate(id) }))
  return <div className="settings-pane-stack agent-connector-library">
    <section className="settings-group" aria-label="Saved bots">
      <header className="settings-pane-toolbar">
        <h3>Saved bots</h3>
        <NativeSelect aria-label="Bot hosting Host" value={host} onChange={event => {
          setLibrary(undefined)
          setHost(event.target.value)
        }}>
          <option value="local">Background Host on this device</option>
          {config.hosts.filter(host => host.id !== 'local').map(host => <option key={host.id} value={host.id}>{host.label}</option>)}
        </NativeSelect>
        <Button type="button" onClick={() => setRevision(value => value + 1)}><Refresh size={14} />Refresh</Button>
      </header>
      {reading && <p className="settings-group-note" role="status">Reading saved bots…</p>}
      {issue && <p className="settings-inline-error" role="status">Could not refresh saved bots. {library ? 'Showing the last saved list. ' : ''}{issue}</p>}
      {!reading && !issue && !instances.length && <p className="settings-group-note">No saved bots on this Host. Choose a platform below to get started.</p>}
      <ConnectorInstanceList items={instances} />
    </section>
    <section className="settings-group" aria-label="Platforms">
      <header><h3>Platforms</h3></header>
      <p className="settings-group-note">Choose a platform, then check Bot hosting before setting up a connection.</p>
      <ConnectorTypeGrid items={types} />
    </section>
  </div>
}
