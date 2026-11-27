import { gatewaySettingsField } from '../SettingsNavigation'
import { Button } from '@agentmux/client-ui/components/Button'
import { MeshPathsPane } from './MeshPathsPane'
import { MeshLocalDiagnosticsButton } from './MeshLocalDiagnosticsButton'
import { savedDeviceSettingsField } from '../../lib/saved-mesh-devices'
import type { SettingsPaneProps } from './settings-catalog'
import { useAppStore } from '../../store'
import './cluster-settings.css'

export function MeshSettingsPane({ config, active, onNavigate }: SettingsPaneProps) {
  const separateRuntimeId = useAppStore(state => state.meshGatewayRuntimeId) ?? undefined
  return <div className="cluster-workspace cluster-overview" data-cluster-page="mesh">
    <div className="cluster-actions cluster-overview-header">
      <Button type="button" className="mesh-gateway-join-action" onClick={() => onNavigate('remote-execution', 'mesh-join')}>Connect to a Relay Gateway</Button>
      <Button type="button" className="mesh-devices-action" onClick={() => onNavigate('devices')}>View devices</Button>
      <MeshLocalDiagnosticsButton />
    </div>
    <MeshPathsPane key={separateRuntimeId ?? 'original'} separateRuntimeId={separateRuntimeId} active={active}
      hosts={config.hosts} locations={config.meshMapLocations} onDevice={hostId => onNavigate('network-node', 'connection', hostId)}
      onSavedDevice={id => onNavigate('devices', savedDeviceSettingsField(id))}
      onGateway={() => onNavigate('network-node', gatewaySettingsField(separateRuntimeId))} />
  </div>
}
