import { useId, useState } from 'react'
import type { AgentCatalogEntry, AgentMuxRpcParams, AgentMuxRpcResult } from '@agentmux/core'
import { TextInput } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { AppConfig, HostConfig, HostExecutorInventory } from '../../../../shared/contracts'
import { api } from '../../lib/api'
import './host-executor-probe.css'

type Target = AgentMuxRpcParams<'agent.provider.probe'>
type Observation = AgentMuxRpcResult<'agent.provider.probe'>
type Read = { at: number; observation: Observation } | { error: string } | 'pending'

const reasons = {
  'spawn-failed': 'The command could not start', 'transport-closed': 'The connection closed',
  'response-timeout': 'The reply timed out', 'invalid-response': 'Invalid response',
  'incompatible-protocol': 'Incompatible protocol', 'rpc-error': 'Request failed'
}
const stages = { launch: 'Launch', initialize: 'Handshake', 'session/list': 'Session list' }

function ProbeResult({ observation, at }: { observation: Observation; at: number }) {
  const { handshake, service } = observation
  const sessionMethods = [handshake?.sessions.load && 'Load', handshake?.sessions.resume && 'Resume'].filter(Boolean)
  const list = service.state === 'ready' ? 'Available'
    : service.state === 'authentication-required' ? 'Sign in on this Host'
    : service.state === 'unsupported' ? 'Not declared' : 'Unconfirmed'
  return <>
    <dl className="settings-executor-identity">
      <div><dt>Handshake</dt><dd>{handshake ? `ACP v${handshake.protocolVersion}` : service.state === 'unsupported' ? 'Not supported' : 'Unconfirmed'}</dd></div>
      {handshake ? <>
        <div><dt>Session list</dt><dd>{list}</dd></div>
        <div><dt>Declared methods</dt><dd>{sessionMethods.join(' · ') || 'No load or resume'}</dd></div>
      </> : null}
    </dl>
    {service.state === 'unconfirmed' ? <p className="settings-inline-error">{stages[service.stage]} · {reasons[service.reason]}{service.rpcCode !== undefined ? ` (${service.rpcCode})` : ''}</p> : null}
    <p className="settings-group-note">Received <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleTimeString()}</time> · No Session was resumed.</p>
  </>
}

// Remount the request with the workspace so even a round trip to an old path retires its pending response.
function ProbeAction({ target, providerId }: { target: Target; providerId: string }) {
  const [read, setRead] = useState<Read>()
  async function check() {
    setRead('pending')
    try {
      const result = await api.providers.probe(target)
      if (result.routeHostId !== target.hostId || result.runtimeId !== target.runtimeId ||
          result.configRevision !== target.configRevision || result.executorId !== target.executorId ||
          result.workspacePath !== target.workspacePath || result.providerId !== providerId) {
        setRead({ error: 'This reply belongs to another target. Refresh Host executors and check again.' })
      } else setRead({ at: Date.now(), observation: result })
    } catch (cause) { setRead({ error: presentError(cause) }) }
  }
  return <>
    <button type="button" className="small-button" disabled={read === 'pending' || !target.workspacePath.startsWith('/')}
      onClick={() => void check()}>{read === 'pending' ? 'Checking…' : read ? 'Check again' : 'Check ACP'}</button>
    <div role="status">{read && read !== 'pending' ? 'error' in read
      ? <p className="settings-inline-error">ACP unconfirmed. {read.error}</p>
      : <ProbeResult {...read} /> : null}</div>
  </>
}

export function HostExecutorProbe({ host, runtimeId, executor, provider, workspaces }: {
  host: HostConfig; runtimeId: string; executor: HostExecutorInventory['executors'][number]
  provider: AgentCatalogEntry | undefined; workspaces: AppConfig['workspaces']
}) {
  const [workspacePath, setWorkspacePath] = useState('')
  const paths = useId()
  const { executorId, configRevision, providerId } = executor
  const target = { hostId: host.id, runtimeId, executorId, configRevision, workspacePath }
  return <section className="host-executor-probe" aria-label="Executor capabilities">
    <details>
      <summary>Execution details</summary>
      <dl className="settings-executor-identity">
        <div><dt>Executor</dt><dd><code>{executorId}</code></dd></div>
        <div><dt>Runtime</dt><dd><code>{runtimeId}</code></dd></div>
        <div><dt>Configuration revision</dt><dd><code>{configRevision}</code></dd></div>
      </dl>
    </details>
    {executor.terminalOnly ? <p className="settings-group-note">This configuration uses Terminal only.</p>
      : provider?.acpStrategy.kind === 'none' ? <p className="settings-group-note">No ACP adapter declared for this Provider.</p>
      : <>
        <p className="settings-group-note">Checking ACP runs the saved command and requests the session list. No prompt is sent.</p>
        <div className="host-executor-probe__check">
          <label><span>Workspace on {host.label}</span>
            <TextInput list={paths} placeholder="Absolute directory path" value={workspacePath} onChange={event => setWorkspacePath(event.target.value)} />
          </label>
          <datalist id={paths}>{workspaces.filter(item => item.hostId === host.id && !item.closeout)
            .map(item => <option key={item.id} value={item.path}>{item.name}</option>)}</datalist>
          <ProbeAction key={workspacePath} target={target} providerId={providerId} />
        </div>
      </>}
  </section>
}
