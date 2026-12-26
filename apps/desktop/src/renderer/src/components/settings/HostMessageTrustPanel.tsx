import { useEffect, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Switch } from '@agentmux/client-ui/input'
import { Button } from '@agentmux/client-ui/components/Button'
import type { HostMessageTrustDirection, HostMessageTrustSnapshot, SshHostConfig } from '../../../../shared/contracts'
import { configValuesEqual } from '../../../../shared/config-edit'
import { api } from '../../lib/api'

const MessageIcon = semanticIconComponent('object.agent-messaging')
const CompletedIcon = semanticIconComponent('status.completed')
const LoadingIcon = semanticIconComponent('status.loading')
function route({ label: _label, ...host }: SshHostConfig): Omit<SshHostConfig, 'label'> { return host }
const same = (a: SshHostConfig | undefined, b: SshHostConfig | undefined) =>
  a !== undefined && b !== undefined && configValuesEqual(route(a), route(b))
type State = { input?: SshHostConfig; snapshot?: HostMessageTrustSnapshot; busy?: boolean; error?: string; unconfirmed?: string }

export function HostMessageTrustPanel({ host, committed, active, creationRevision = 0 }: {
  creationRevision?: number
  host: SshHostConfig; committed: SshHostConfig | undefined; active: boolean
}) {
  const [state, setState] = useState<State>({})
  const [verified, setVerified] = useState<Partial<Record<HostMessageTrustDirection, boolean>>>({})
  const epoch = useRef(0), current = useRef({ host, committed })
  current.current = { host, committed }
  const saved = same(host, committed), applicable = same(state.input, host) && saved
  const snapshot = applicable ? state.snapshot : undefined
  const busy = state.busy === true
  const key = JSON.stringify(route(host)), committedKey = committed && JSON.stringify(route(committed))

  async function refresh(direction?: HostMessageTrustDirection, entering = false, disabled?: boolean): Promise<void> {
    if (!active || !saved || !entering && busy || direction && ((disabled === undefined && !verified[direction]) || !snapshot || state.unconfirmed || state.error)) return
    const input = structuredClone(host), expected = snapshot, request = ++epoch.current
    setState(previous => ({ ...previous, input, busy: true }))
    try {
      const next = !direction ? await api.hosts.messageTrust(input)
        : disabled === undefined ? await api.hosts.trustMessageSource(input, expected!, direction)
          : await api.hosts.trustMessageSource(input, expected!, direction, disabled)
      if (request !== epoch.current || !same(input, current.current.host) || !same(input, current.current.committed)) return
      setState({ input, snapshot: next }); setVerified({})
    } catch (failure) {
      if (request !== epoch.current || !same(input, current.current.host) || !same(input, current.current.committed)) return
      const message = failure instanceof Error ? failure.message : String(failure)
      // A failed approval response may have committed. Only a read reconciles it; never repeat it automatically.
      setState(previous => ({ ...previous, input, busy: false, ...(direction ? { unconfirmed: message } : { error: message }) }))
      setVerified({})
    }
  }
  useEffect(() => { ++epoch.current; setState({}); setVerified({}); return () => { ++epoch.current } }, [key, committedKey])
  useEffect(() => {
    if (!active) setVerified({})
    if (active && saved && !same(state.input, host)) void refresh(undefined, true)
  }, [active, key, committedKey])

  const observed = useRef(creationRevision)
  useEffect(() => {
    if (active && !busy && !state.unconfirmed && observed.current !== creationRevision) {
      observed.current = creationRevision
      void refresh()
    }
  }, [active, busy, creationRevision, state.unconfirmed])

  return <section className="host-creation-trust host-message-trust" aria-label="Agent message trust">
    <header><MessageIcon size={16} /><div><strong>Agent messages</strong><p>Changes apply immediately. Turning a direction off also blocks replies from that Host.</p></div></header>
    {!saved ? <p className="field-hint">Save this connection before reviewing message trust.</p> : null}
    {snapshot ? <>
      <details className="host-message-trust__identities"><summary>Runtime identities and fingerprints</summary>
        <div className="host-creation-trust__identities">{([['This computer', snapshot.local.authority], [host.label, snapshot.remote.authority]] as const).map(([label, identity], index) =>
          <div key={index}><strong>{label}</strong><span>Runtime</span><code>{identity.runtimeId}</code><span>Key fingerprint</span><code>{identity.fingerprint}</code></div>)}</div>
      </details>
      {(['outbound', 'inbound'] as const).map(direction => {
        const from = direction === 'outbound' ? 'This computer' : host.label
        const to = direction === 'outbound' ? host.label : 'This computer'
        const source = direction === 'outbound' ? snapshot.local.authority : snapshot.remote.authority
        const target = direction === 'outbound' ? snapshot.remote : snapshot.local
        const pin = target.sources.find(item => item.sourceRuntimeId === source.runtimeId)
        const known = target.knownSources?.find(item => item.sourceRuntimeId === source.runtimeId)
        const identity = pin ?? known
        const conflict = identity !== undefined && identity.publicKey !== source.publicKey
        const enabled = pin?.disabled !== true
        return <div className="host-message-trust__direction" key={direction}>
          <div className="context-line"><strong>{from} → {to}</strong>
            {identity && !conflict && <Switch aria-label={`Messages from ${from} to ${to}`} checked={enabled}
              disabled={busy || !!state.unconfirmed || !!state.error} onChange={() => void refresh(direction, false, enabled)} />}
          </div>
          {conflict ? <div className="host-creation-trust__identities" aria-label="Source key change">
            <div><span>Previously approved fingerprint</span><code>{identity.fingerprint}</code></div>
            <div><span>Current source fingerprint</span><code>{source.fingerprint}</code></div>
          </div> : <p role="status" className="field-hint">{!enabled ? 'Off for new messages and direct replies.' : pin ? <><CompletedIcon size={13} /> Messages from this source are trusted.</>
            : known ? 'On by default for this verified Host.' : 'Message source approval required for new conversations. Direct replies to confirmed messages are allowed.'}</p>}
          {(!identity || conflict) && !state.unconfirmed ? <>
            <label className="host-creation-trust__verify"><input type="checkbox" checked={verified[direction] === true} disabled={busy} onChange={event => setVerified(previous => ({ ...previous, [direction]: event.target.checked }))} />{conflict ? 'I verified the old and new source fingerprints for this direction.' : 'I verified both fingerprints for this direction.'}</label>
            <div className="host-creation-trust__actions"><Button type="button" disabled={!verified[direction] || busy || Boolean(state.error)} onClick={() => void refresh(direction, false, pin?.disabled ? false : undefined)}>{conflict ? 'Replace trusted message key' : 'Allow new conversations'}</Button>
              {!identity && <Button disabled={busy || !!state.error} onClick={() => void refresh(direction, false, true)}>Block all messages</Button>}
            </div>
          </> : null}
        </div>
      })}
    </> : null}
    {applicable && state.unconfirmed ? <p className="field-error" role="alert">Approval result unconfirmed. Read saved trust before trying again. {state.unconfirmed}</p> : null}
    {applicable && state.error ? <p className="field-error" role="alert">{state.error}</p> : null}
    <div className="host-creation-trust__actions"><Button type="button" disabled={!saved || busy} onClick={() => void refresh()}>{busy ? <LoadingIcon animation="spin" size={13} /> : null} Review message trust</Button></div>
  </section>
}
