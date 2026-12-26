import { useEffect, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import type { HostCreationTrustSnapshot, SshHostConfig } from '../../../../shared/contracts'
import { configValuesEqual } from '../../../../shared/config-edit'
import { api } from '../../lib/api'

const ThemeStatusAuthorizedIcon = semanticIconComponent('status.authorized')
const ThemeStatusCompletedIcon = semanticIconComponent('status.completed')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')


function route({ label: _label, ...host }: SshHostConfig): Omit<SshHostConfig, 'label'> { return host }
const same = (a: SshHostConfig | undefined, b: SshHostConfig | undefined) =>
  a !== undefined && b !== undefined && configValuesEqual(route(a), route(b))
type TrustState = {
  input?: SshHostConfig
  snapshot?: HostCreationTrustSnapshot | undefined
  busy?: boolean
  error?: { message: string } | undefined
  unconfirmedApproval?: { message: string } | undefined
}

export function HostCreationTrustPanel({ host, committed, active, onApproved }: {
  onApproved?: () => void
  host: SshHostConfig; committed: SshHostConfig | undefined; active: boolean
}) {
  const [state, setState] = useState<TrustState>({})
  const [verified, setVerified] = useState(false)
  const epoch = useRef(0)
  const current = useRef({ host, committed })
  current.current = { host, committed }
  const saved = same(host, committed)
  const snapshot = same(state.input, host) && saved ? state.snapshot : undefined
  const pin = snapshot?.target.sources.find(item => item.sourceRuntimeId === snapshot.source.runtimeId)
  const conflict = pin !== undefined && pin.publicKey !== snapshot?.source.publicKey
  const needsApproval = !pin || conflict
  const busy = state.busy === true
  const error = same(state.input, host) && saved ? state.error : undefined
  const unconfirmedApproval = same(state.input, host) && saved ? state.unconfirmedApproval : undefined

  async function refresh(approve = false, entering = false): Promise<void> {
    if (!active || !saved || !entering && busy || approve && (!verified || !snapshot || !needsApproval)) return
    const input = structuredClone(host), request = ++epoch.current
    const expected = snapshot
    setState(previous => ({ ...previous, input, busy: true }))
    try {
      const next = approve
        ? await api.hosts.trustCreationSource(input, expected!)
        : await api.hosts.creationTrust(input)
      if (request !== epoch.current || !same(input, current.current.host) || !same(input, current.current.committed)) return
      setState({ input, snapshot: next })
      if (approve) onApproved?.()
      setVerified(false)
    } catch (failure) {
      if (request !== epoch.current || !same(input, current.current.host) || !same(input, current.current.committed)) return
      // A lost approval response is unknown. Reading pins is safe; approval is never replayed automatically.
      const message = failure instanceof Error ? failure.message : String(failure)
      setState(previous => ({ ...previous, input, busy: false,
        ...(approve ? { unconfirmedApproval: { message } } : { error: { message } }) }))
      setVerified(false)
    }
  }

  const key = JSON.stringify(route(host)), committedKey = committed && JSON.stringify(route(committed))
  useEffect(() => {
    ++epoch.current; setVerified(false); setState({})
    return () => { ++epoch.current }
  }, [key, committedKey])
  useEffect(() => {
    if (!active) setVerified(false)
    if (active && saved && !same(state.input, host)) void refresh(false, true)
  }, [active, key, committedKey])

  return <section className="host-creation-trust" aria-label="Agent source trust">
    <header><ThemeStatusAuthorizedIcon size={16} /><div><strong>Agents from this computer</strong><p>Let Agents here start Agents on {host.label}. This also verifies this computer for messages unless you turn them off.</p></div></header>
    {!saved ? <p className="field-hint">Save this connection before reviewing source trust.</p> : null}
    {snapshot ? <>
      <div className="host-creation-trust__identities">
        <div><strong>Source · This computer</strong><span>Service ID</span><code>{snapshot.source.runtimeId}</code>
          {conflict ? <><span>Previously approved fingerprint</span><code>{pin.fingerprint}</code></> : null}
          <span>{conflict ? 'Current source fingerprint' : 'Key fingerprint'}</span><code>{snapshot.source.fingerprint}</code>
        </div>
        <div><strong>Target · {host.label}</strong><span>Service ID</span><code>{snapshot.target.authority.runtimeId}</code>
          <span>Key fingerprint</span><code>{snapshot.target.authority.fingerprint}</code>
        </div>
      </div>
      <p role="status" className="field-hint">{conflict ? 'Review the source key change.' : pin ? <><ThemeStatusCompletedIcon size={13} /> This source is trusted on {host.label}.</> : 'This source is not yet trusted on this target.'}</p>
      {needsApproval ? <label className="host-creation-trust__verify"><input type="checkbox" checked={verified} disabled={busy} onChange={event => setVerified(event.target.checked)} />{conflict ? 'I verified the old and new source fingerprints and the target fingerprint.' : 'I have verified the source and target fingerprints.'}</label> : null}
    </> : null}
    {unconfirmedApproval ? <p className="field-error" role="alert">Approval result unconfirmed. Review the saved trust before trying again. {unconfirmedApproval.message}</p> : null}
    {error ? <p className="field-error" role="alert">{error.message}</p> : null}
    <div className="host-creation-trust__actions">
      <Button type="button" disabled={!saved || busy} onClick={() => void refresh()}>{busy ? <ThemeStatusLoadingIcon animation="spin" size={13} /> : null} Review source trust</Button>
      {snapshot && needsApproval && !error && !unconfirmedApproval ? <Button type="button" variant="primary" disabled={!verified || busy} onClick={() => void refresh(true)}>{conflict ? 'Replace trusted source key' : 'Trust this computer'}</Button> : null}
    </div>
  </section>
}
