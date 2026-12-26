import { useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SelectionField } from '../SelectionField'
import type { SshHostConfig } from '../../../../shared/contracts'
import type { SettingsPaneProps } from './settings-catalog'
import { HostMessageTrustPanel } from './HostMessageTrustPanel'
import { HostCreationTrustPanel } from './HostCreationTrustPanel'

export function HostPermissions({ hosts, request, active, onNavigate }: {
  hosts: SettingsPaneProps['config']['hosts']
  request: SettingsPaneProps['navigationRequest']
} & Pick<SettingsPaneProps, 'active' | 'onNavigate'>) {
  const [visited, visit] = useState<string[]>([])
  const connections = hosts.filter(host => host.kind === 'ssh')
  const [selection, select] = useState({ request, id: request?.hostId })
  if (selection.request !== request) select({ request, id: request?.field === 'host-access' ? request.hostId : selection.id })
  const host = connections.find(item => item.id === selection.id)
  // Keep unconfirmed decisions on their original connection across navigation.
  if (host && !visited.includes(host.id)) visit([...visited, host.id])
  return <section className="agent-permissions" data-settings-field="host-access" data-settings-reveal-scope>
    <h3>Cross-Host collaboration</h3>
    <p>Verified Hosts can exchange signed messages. Direct replies stay with the original conversation. Creating an Agent has its own permission.</p>
    {connections.length > 0 ? <SelectionField label="Choose a saved Host" value={host?.id ?? null}
      options={connections.map(item => ({ value: item.id, label: item.label, description: item.hostname }))}
      placeholder="Choose a saved Host" onValueChange={id => select({ request, id })} />
      : <Button onClick={() => onNavigate('network-node', 'connection')}>Set up a Host</Button>}
    {selection.id && !host && <p role="status">This Host is no longer saved. Choose another connection.</p>}
    {connections.filter(item => visited.includes(item.id)).map(item =>
      <div key={item.id} hidden={item !== host} inert={item !== host} data-settings-host={item.id}>
        <ConnectionPermissions host={item} active={active && item === host} />
      </div>)}
  </section>
}

function ConnectionPermissions({ host, active }: { host: SshHostConfig; active: boolean }) {
  const [revision, setRevision] = useState(0)
  return <div className="settings-pane-stack">
    <HostMessageTrustPanel creationRevision={revision} host={host} committed={host} active={active} />
    <HostCreationTrustPanel onApproved={() => setRevision(value => value + 1)} host={host} committed={host} active={active} />
  </div>
}
