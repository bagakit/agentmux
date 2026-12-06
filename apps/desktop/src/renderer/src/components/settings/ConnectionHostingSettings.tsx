import { NativeSelect } from '@agentmux/client-ui/input'
import { useEffect, useMemo, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ConnectionHostingTarget } from '../../../../shared/contracts'
import type { SettingsNavigationRequest } from '../SettingsNavigation'
import { selectManualConnectionOwner, useAppStore } from '../../store'
import { api } from '../../lib/api'
import { selectConnectorServiceObservation } from '../../lib/connector-service-observation'
import { connectionSettingsPort } from '../../lib/connection-settings-port'
import { botTaskSelectionKey, readBotTaskLocator, restoredManagementTask } from '../../lib/bot-task-selection'
import { ChannelHeaderControl } from './ChannelHeaderControl'
import { ConnectorServiceControl } from './ConnectorServiceControl'
import { ExternalConnectionsSettings } from './ExternalConnectionsSettings'
import type { SettingsModule } from './settings-catalog'

const HostIcon = semanticIconComponent('object.host')

/** An explicit route on the existing configured Hosts, separate from Agent execution. */
export function ConnectionHostingSettings(props: { active: boolean; platform: { adapterId: string; title: string }; platformIcon?: SettingsModule['icon']; channel?: string; onClose?: (() => void) | undefined; navigationRequest?: SettingsNavigationRequest | undefined }) {
  const channel = props.channel ?? 'lark', hosts = useAppStore(state => state.config?.hosts)
  const intents = useAppStore(state => state.manualConnectionIntents)
  const requestedHost = props.navigationRequest?.hostId
  const origin = props.navigationRequest?.botOrigin ?? props.navigationRequest?.channelOrigin ?? props.navigationRequest?.moteConnectionOrigin
  const [target, setTarget] = useState<ConnectionHostingTarget | null | undefined>(() => {
    if (origin) return origin.hostingTarget ?? null
    if (requestedHost) return undefined
    const state = useAppStore.getState(), retained = channel === 'lark' ? restoredManagementTask(state.botTaskSelections) ?? readBotTaskLocator(state.botTaskSelections[botTaskSelectionKey({ kind: 'enrollment' })]) : null
    return retained ? retained.hostingTarget : Object.hasOwn(state.manualConnectionSelections, channel) ? state.manualConnectionSelections[channel] : undefined
  })
  const globalService = useAppStore(state => selectConnectorServiceObservation(state.connectorServiceObservation, target))
  const globalSummary = !globalService?.state || globalService.issue ? 'sync unconfirmed' : globalService.state.enabled ? 'sync on' : 'sync off'
  const [navigation, setNavigation] = useState(props.navigationRequest)
  const [issue, setIssue] = useState(''), [failedHost, setFailedHost] = useState('')
  const [request, setRequest] = useState<string | null>(() => target === undefined ? requestedHost ?? 'local' : null)
  if (navigation !== props.navigationRequest) {
    setNavigation(props.navigationRequest)
    setFailedHost('')
    if (origin) { setRequest(null); setTarget(origin.hostingTarget ?? null); setIssue('') }
    else if (requestedHost) { setTarget(undefined); setRequest(requestedHost); setIssue('') }
  }
  useEffect(() => {
    if (!props.active || request === null) return
    const abort = new AbortController()
    setFailedHost(''); setIssue('')
    void api.connections.hostingTarget(request).then(original => {
      if (abort.signal.aborted) return
      if (original.hostId !== request) throw new Error('The requested hosting Host could not be confirmed. Check its configuration.')
      selectManualConnectionOwner(channel, original); setTarget(original)
    }).catch(error => { if (!abort.signal.aborted) { setFailedHost(request); setIssue(presentError(error)) } })
      .finally(() => { if (!abort.signal.aborted) setRequest(null) })
    return () => abort.abort()
  }, [request, props.active, channel])
  const unresolved = request ?? (failedHost || requestedHost || 'local')
  const key = JSON.stringify([channel, target]), connections = useMemo(() => connectionSettingsPort(target ?? null), [key])
  return <div className="settings-pane-stack channel-settings">
    <ChannelHeaderControl key={props.platform.adapterId} platform={props.platform} />
    <div className="channel-environment">
    <section className="channel-hosting" data-connection-hosting>
      <label className="channel-hosting__selection"><span><HostIcon size={15} />Bot hosting</span>
        <NativeSelect aria-label="Connector hosting Host" value={target ? 'original' : target === null ? 'unconfirmed' : unresolved === 'local' ? 'local' : 'host:' + unresolved} onChange={event => {
          if (event.target.value === 'local') setRequest('local')
          else if (event.target.value.startsWith('host:')) setRequest(event.target.value.slice(5))
        }}>
          {target?.hostId !== 'local' ? <option value="local">Background Host on this device</option> : null}
          {target === undefined && unresolved !== 'local' && !hosts?.some(host => host.id === unresolved) && <option value={'host:' + unresolved}>{unresolved} · unavailable</option>}
          {target === null ? <option value="unconfirmed">Original Host not recorded</option> : null}
          {target ? <option value="original">{target.hostId === 'local' ? 'Background Host on this device' : hosts?.find(host => host.id === target.hostId)?.label ?? target.hostId}</option> : null}
          {hosts?.filter(host => host.id !== 'local').map(host => <option key={host.id} value={'host:' + host.id}>{host.label}</option>)}
        </NativeSelect>
      </label>
      {Object.values(intents).filter(item => item.channel === channel && item.pending && JSON.stringify(item.target) !== JSON.stringify(target)).map(item => <button key={item.pending!.operationId + JSON.stringify(item.target)} className="small-button" onClick={() => {
        setRequest(null); setFailedHost(''); selectManualConnectionOwner(channel, item.target); setTarget(item.target); setIssue('')
      }}>{item.target ? 'Resume original save' : 'Review original save'} · {item.target ? hosts?.find(host => host.id === item.target!.hostId)?.label ?? item.target.hostId : 'Host not recorded'}</button>)}
      {target ? <details className="connector-diagnostics"><summary>Hosting details</summary><p className="settings-group-note">This Host runs your bots in the background and stores their credentials and profiles. Your Agents can run elsewhere.</p><p><code>{target.hostId}</code> · <code>{target.runtimeId}</code></p></details> : null}
      {request ? <p role="status" aria-busy="true">Reading the original Host identity…</p> : issue ? <p role="status" className="connector-issue">{failedHost} · {issue}{target ? ' The previous Host is still selected.' : ''}</p> : null}
      {(target === undefined || failedHost) && !request ? <Button type="button" onClick={() => setRequest(unresolved)}>Read hosting Host</Button> : null}
    </section>
    {target !== undefined ? <div className="channel-environment__policy">
      <ConnectorServiceControl active={props.active} hostingTarget={target} platform={props.platform} />
      <p className="settings-group-note">{globalSummary === 'sync off' ? 'Host sync is off. Automatic messages are paused for every platform.' :
        globalSummary === 'sync unconfirmed' ? 'Host sync is unconfirmed. The platform switch shows its own preference.' :
          'Host sync is on. Automatic messages also require the platform and bot to be enabled.'}</p>
      <details className="channel-environment__global"><summary>All channels on this Host · {globalSummary}</summary>
        <ConnectorServiceControl active={props.active} hostingTarget={target} />
      </details>
    </div> : null}
    </div>
    {target !== undefined ? <ExternalConnectionsSettings key={key} {...props} connections={connections} hostingTarget={target} onOpenOriginalHost={original => { setRequest(null); setFailedHost(''); selectManualConnectionOwner(channel, original); setTarget(original); setIssue('') }} /> : null}
  </div>
}
