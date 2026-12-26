import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { Tabs } from '@agentmux/client-ui/components/Tabs'
import type { AppConfig, HostConfig, WorkspaceRecord } from '../../../../shared/contracts'
import { HostSettingsPane, type HostAddRequest } from './HostSettingsPane'
import { LocalIncomingConnections } from './LocalIncomingConnections'
import { MeshNetworkSettings } from './MeshNetworkSettings'
import { LocalNodeRecovery } from './LocalNodeRecovery'
import { useLocalRuntimeRecovery } from '../../lib/use-local-runtime-recovery'
import { desktopPresentationCommitted } from '../../lib/desktop-presentation'
import { MeshLocalDiagnosticsButton } from './MeshLocalDiagnosticsButton'
import { NetworkNodeSettingsPane } from './NetworkNodeSettingsPane'
import { saveConfigSlice } from './save-config-slice'
import type { SettingsPaneProps } from './settings-catalog'
import { gatewaySettingsField, meshAddNetworkField, meshDomainSettingsField, meshDomainSettingsPrefix, meshDomainSettingsTarget, separateGatewayPrefix, separateNodePublicationPrefix } from '../SettingsNavigation'
import './cluster-settings.css'

const tabs = [
  { id: 'publishing', title: 'Sharing & access' },
  { id: 'mesh-configuration', title: 'Gateway' },
  { id: 'incoming', title: 'Tailcat' },
  { id: 'mesh-devices', title: 'Connections' },
] as const

type NodeTab = typeof tabs[number]['id']
const gatewayFields = new Set(['mesh-configuration', 'mesh-link', 'mesh-device-approval', 'mesh-separate-gateway'])

function nodeTab(field?: string): NodeTab {
  if (!field || field === 'publishing' || field === 'monitoring' || field.startsWith(separateNodePublicationPrefix)) return 'publishing'
  if (gatewayFields.has(field) || field.startsWith(separateGatewayPrefix) || field.startsWith(meshDomainSettingsPrefix)) return 'mesh-configuration'
  if (field === 'incoming') return 'incoming'
  return 'mesh-devices'
}

async function saveHosts(hosts: HostConfig[], workspaces: WorkspaceRecord[], expected: Pick<AppConfig, 'hosts' | 'workspaces'>) {
  await saveConfigSlice((current, value: Pick<AppConfig, 'hosts' | 'workspaces'>) => ({ ...current, ...value }), { hosts, workspaces }, expected)
}

export function ClusterNodeSettingsPane(props: SettingsPaneProps) {
  const { config, active, onNavigate, navigationRequest, onSubpageChange } = props
  const recovery = useLocalRuntimeRecovery(active)
  const applied = useRef(navigationRequest)
  const request = active ? navigationRequest : applied.current
  const processedAdd = useRef<SettingsPaneProps['navigationRequest']>(undefined)
  const addCount = useRef(0)
  const [addHost, setAddHost] = useState<HostAddRequest>()
  const [tab, setTab] = useState(() => nodeTab(request?.field))
  const selected = applied.current !== request && request ? nodeTab(request.field) : tab
  const [visited, setVisited] = useState<ReadonlySet<NodeTab>>(() => new Set([selected]))
  const id = useId()
  const locals = config.hosts.filter(host => host.kind === 'local')
  const local = locals.length === 1 ? locals[0] : undefined
  const tailcatUnavailable = request?.field === 'incoming' && request.hostId !== undefined && request.hostId !== local?.id
  const sshRequest = nodeTab(request?.field) === 'mesh-devices' ? request : undefined

  useLayoutEffect(() => {
    if (!active) return
    if (applied.current !== request) {
      applied.current = request
      if (request) setTab(nodeTab(request.field))
      setAddHost(undefined)
    }
    if ((request?.field === 'add-ssh' || request?.field === 'add-tailcat') && processedAdd.current !== request) {
      processedAdd.current = request
      addCount.current += 1
      setAddHost({ intentId: `${id}/${addCount.current}`, transport: request.field === 'add-tailcat' ? 'tailcat' : 'ssh' })
    }
  }, [active, request, id])

  useLayoutEffect(() => {
    onSubpageChange?.(selected)
    setVisited(current => current.has(selected) ? current : new Set([...current, selected]))
  }, [onSubpageChange, selected])
  useLayoutEffect(() => {
    if (active) desktopPresentationCommitted()
  }, [active, selected, tailcatUnavailable, local?.id])

  return <div className="cluster-workspace cluster-node" data-cluster-page="node">
    <div className="cluster-actions cluster-node-toolbar">
      <Tabs aria-label="Node settings" className="cluster-node-tabs" value={selected} onValueChange={next => { setTab(next); setAddHost(undefined) }}
        options={tabs.map(({ id: value, title }) => ({ value, label: title, panelId: `${id}-${value}`, button: { id: `${id}-tab-${value}` } }))} />
      <MeshLocalDiagnosticsButton />
    </div>
    <LocalNodeRecovery recovery={recovery} />
    {tabs.map(({ id: value }) => {
      const shown = value === selected
      return <section key={value} id={`${id}-${value}`} role="tabpanel" aria-labelledby={`${id}-tab-${value}`} hidden={!shown} inert={!shown}
        className="cluster-panel" data-cluster-node-panel={value}>
        {shown || visited.has(value) ? {
          publishing: <NetworkNodeSettingsPane {...props} active={active && shown} navigationRequest={request} />,
          'mesh-configuration': <div data-settings-field={request?.field?.startsWith(separateGatewayPrefix) || request?.field?.startsWith(meshDomainSettingsPrefix) ? request.field : 'mesh-separate-gateway'}>
            <MeshNetworkSettings active={active && shown} operatorRequest={request} recoveryInNode
              onStorageRecovery={() => onNavigate('diagnostics-recovery', nodeTab(request?.field) === 'mesh-configuration' ? request?.field : 'mesh-configuration')}
              onManage={domain => onNavigate('network-node', domain ? meshDomainSettingsField(domain) : 'mesh-configuration', request?.hostId)}
              onSelectDevice={(hostId, separateRuntimeId) => onNavigate('network-node', gatewaySettingsField(separateRuntimeId), hostId)}
              onConnections={() => onNavigate('network-node', 'mesh-devices')}
              onJoin={() => {
                const scoped = meshDomainSettingsTarget(request?.field)
                onNavigate('remote-execution', scoped && !scoped.separateRuntimeId ? meshAddNetworkField : 'mesh-join')
              }}
              onShare={() => onNavigate('remote-execution', 'mesh-share')} />
          </div>,
          incoming: <>
            <div className="cluster-section-heading"><div><h3>Receive Tailcat connections</h3><p>Give approved clients access to the service on this Mac.</p></div>
              <Button type="button" onClick={() => onNavigate('network-node', 'mesh-devices')}>Saved connections</Button></div>
            {tailcatUnavailable || !local ? <p data-settings-field="incoming" role="status">The requested local Host is unavailable. Select This Mac to check the local listener.</p> : null}
            {tailcatUnavailable && local ? <Button type="button" onClick={() => onNavigate('network-node', 'incoming', local.id)}>Open this Mac’s listener</Button> : null}
            {!tailcatUnavailable && local ? <LocalIncomingConnections config={config} active={active && shown} /> : null}
          </>,
          'mesh-devices': <div data-settings-field={sshRequest?.field ?? 'mesh-devices'}>
            <div className="cluster-section-heading">
              <div><h3>Saved SSH and Tailcat connections</h3><p>Add a connection to another machine or select a Host to manage its projects.</p></div>
              {local ? <Button type="button" onClick={() => onNavigate('network-node', 'resources', local.id)}>Inspect this Mac</Button> : null}
            </div>
            <HostSettingsPane {...props} navigationRequest={sshRequest} active={active && shown} onSave={saveHosts}
              addHostRequest={applied.current === request ? addHost : undefined}
              onRemoteWork={() => onNavigate('remote-execution', 'prepare')}
              onPermissions={hostId => onNavigate('context-access', 'host-access', hostId)}
              onIncoming={hostId => onNavigate('network-node', 'incoming', hostId)} />
          </div>,
        }[value] : null}
      </section>
    })}
  </div>
}
