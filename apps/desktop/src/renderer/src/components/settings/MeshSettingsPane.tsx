import { useCallback, useRef, useState } from 'react'
import { gatewaySettingsField, meshAddNetworkField, meshDomainSettingsField } from '../SettingsNavigation'
import { Button } from '@agentmux/client-ui/components/Button'
import { MeshPathsPane } from './MeshPathsPane'
import { MeshLocalDiagnosticsButton } from './MeshLocalDiagnosticsButton'
import { savedDeviceSettingsField } from '../../lib/saved-mesh-devices'
import type { SettingsPaneProps } from './settings-catalog'
import { useAppStore } from '../../store'
import { meshDirectNeighborLabels } from './mesh-topology'
import { observeMeshDomains, retainDomainObservations, type MeshDomainDirectory } from './mesh-domain-observation'
import { MeshDomainsDiagram } from './MeshDomainsDiagram'
import { useSettingsObservation, useSettingsObservationActive } from './SettingsObservation'
import './cluster-settings.css'

export function MeshSettingsPane({ config, active, onNavigate }: SettingsPaneProps) {
  const separateRuntimeId = useAppStore(state => state.meshGatewayRuntimeId) ?? undefined
  const [directory, setDirectory] = useState<{ runtimeId: string | undefined; value: MeshDomainDirectory }>()
  const [issue, setIssue] = useState('')
  const [selected, select] = useState<{ domain: string; peerId?: string }>()
  const detail = useRef<HTMLDivElement>(null)
  const observing = useSettingsObservationActive(active)
  const observe = useCallback(async (signal: AbortSignal) => {
    try {
      const value = await observeMeshDomains(signal, separateRuntimeId)
      if (signal.aborted) return
      setDirectory(previous => ({ runtimeId: separateRuntimeId,
        value: retainDomainObservations(previous?.runtimeId === separateRuntimeId ? previous?.value : undefined, value) }))
      setIssue('')
    } catch (cause) {
      if (!signal.aborted) setIssue(cause instanceof Error ? cause.message : String(cause))
    }
  }, [separateRuntimeId])
  const { reading, refresh } = useSettingsObservation(observing, observe)
  const current = directory?.runtimeId === separateRuntimeId ? directory?.value : undefined
  const domains = current?.domains ?? []
  const multiple = domains.length > 1
  const inspected = multiple ? domains.find(domain => domain.summary.domain === selected?.domain) : domains[0]
  const configure = (domain?: string) => onNavigate('network-node', domain && domain !== current?.originalDomain ? meshDomainSettingsField(domain, separateRuntimeId) : gatewaySettingsField(separateRuntimeId))
  const inspect = (domain: string, peerId?: string) => {
    select({ domain, ...(peerId ? { peerId } : {}) })
    requestAnimationFrame(() => detail.current?.scrollIntoView({ block: 'start' }))
  }
  return <div className="cluster-workspace cluster-overview" data-cluster-page="mesh">
    <div className="cluster-actions cluster-overview-header">
      <Button type="button" className="mesh-gateway-join-action" onClick={() => onNavigate('remote-execution', domains.length ? meshAddNetworkField : 'mesh-join')}>{domains.length ? 'Add Mesh network' : 'Connect to a Relay Gateway'}</Button>
      <Button type="button" className="mesh-devices-action" onClick={() => onNavigate('devices')}>View devices</Button>
      <MeshLocalDiagnosticsButton />
    </div>
    {issue ? <details className="field-hint"><summary>Mesh network list unavailable</summary>{issue}</details> : null}
    {current?.issues?.length ? <details className="field-hint"><summary>Some Mesh settings could not be confirmed</summary><ul>{current.issues.map((item, index) => <li key={index}>{item}</li>)}</ul></details> : null}
    {domains.length ? <section aria-label="Joined Mesh networks" className="mesh-domain-list">
      {domains.map(({ summary, snapshot, issue: domainIssue }) => {
        const entries = meshDirectNeighborLabels(snapshot)
        const role = { gateway: 'This Mac is a gateway', participant: 'This Mac is a participant', disabled: 'Participation off' }[summary.role]
        return <article key={summary.domain} className="mesh-domain-list__entry">
          <div><strong>{summary.domain}</strong><small>{summary.mode === 'signed' ? 'Signed group' : 'Manual peers'} · {role}</small></div>
          <div><strong>{domainIssue ? 'Observation unavailable' : summary.apply.state === 'active' ? 'Active' : summary.apply.state === 'starting' ? 'Starting' : summary.apply.state === 'disabled' ? 'Disabled' : 'Unavailable'}</strong>
            {entries.length ? <small>{domainIssue ? 'Last observed' : 'Direct neighbors'} · {entries.join(', ')}</small> : null}</div>
          <Button type="button" onClick={() => configure(summary.domain)} aria-label={`Configure ${summary.domain}`}>Configure</Button>
        </article>
      })}
    </section> : null}
    {multiple ? <MeshDomainsDiagram domains={domains} hosts={config.hosts} selectedDomain={inspected?.summary.domain}
      onInspect={inspect} onOpenDevices={() => onNavigate('devices')} refresh={refresh} reading={reading} /> : null}
    {!multiple || inspected ? <div ref={detail}>
      <MeshPathsPane key={JSON.stringify([inspected?.summary.domain, selected?.peerId, separateRuntimeId])} separateRuntimeId={separateRuntimeId} active={active}
        observed={inspected} initialPeerId={inspected?.summary.domain === selected?.domain ? selected?.peerId : undefined}
        onRefreshDirectory={inspected ? refresh : undefined} directoryReading={reading}
        hosts={config.hosts} locations={config.meshMapLocations} onDevice={hostId => onNavigate('network-node', 'connection', hostId)}
        onSavedDevice={id => onNavigate('devices', savedDeviceSettingsField(id))} onGateway={() => configure(inspected?.summary.domain)} />
    </div> : null}
  </div>
}
