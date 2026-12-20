import { useContext, useEffect, useState } from 'react'
import { meshMobileLinks, type MeshMobileLink } from '@agentmux/core/mesh-mobile-links'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../lib/api'
import { meshDomainSettingsField, SettingsNavigation } from '../SettingsNavigation'
import { observeMeshDomains } from '../settings/mesh-domain-observation'
import { PhoneConnectionCard, PhoneLinkDetails } from './PhoneConnectionVisuals'
import { OpenInSurveyButton } from './ToolkitResultLink'

type Choice = MeshMobileLink & { id: string }
type Reading = { choices: Choice[]; selected?: Choice | undefined; issue: string }

async function readGateways(signal: AbortSignal) {
  const { domains, owner, issues } = await observeMeshDomains(signal)
  const failures = [...(issues ?? [])]
  const choices: Choice[] = []
  for (const { summary, snapshot, issue } of domains) {
    if (issue) failures.push(`${summary.domain} · ${issue}`)
    if (!snapshot) continue
    const problem = snapshot.endpoint.state === 'available' ? undefined : snapshot.endpoint.issue
    if (problem) failures.push(`${summary.domain} · ${problem.message}`)
    if (snapshot.apply.issue) failures.push(`${summary.domain} · ${snapshot.apply.issue.message}`)
    for (const link of meshMobileLinks(snapshot)) {
      // A reused hostname is not enough to replace a previously shown offer.
      const id = JSON.stringify([owner.runtimeId, owner.ownerInstanceId, link.domain, link.gatewayPeerId, link.url])
      choices.push({ ...link, id })
    }
  }
  return { choices, issue: failures.join(' · ') }
}

/** Observe only while visible. Keep the explicitly chosen route across tab changes. */
export function PhoneGatewayConnection({ active, close }: { active: boolean; close(): void }) {
  const navigation = useContext(SettingsNavigation)
  const [reading, setReading] = useState<Reading>({ choices: [], issue: '' })
  const [revision, refresh] = useState(0)
  const [pending, setPending] = useState(true)
  useEffect(() => {
    setPending(true)
    if (!active) return
    const controller = new AbortController()
    void readGateways(controller.signal).then(result => {
      if (controller.signal.aborted) return
      setReading(previous => ({ ...result,
        selected: result.choices.find(item => item.id === previous.selected?.id) ?? previous.selected }))
    }, cause => {
      if (!controller.signal.aborted) setReading(previous => ({ selected: previous.selected, choices: [], issue: presentError(cause) }))
    }).finally(() => { if (!controller.signal.aborted) setPending(false) })
    return () => controller.abort()
  }, [active, revision])
  if (!active) return null
  const { selected, choices, issue } = reading
  const index = selected ? choices.indexOf(selected) : -1
  const stale = !!selected && index < 0
  function settings() {
    close()
    navigation?.open('network-node', undefined, selected ? meshDomainSettingsField(selected.domain) : 'mesh-configuration')
  }
  const actions = <div className="phone-connection__buttons">
    <Button type="button" variant={stale ? 'primary' : 'secondary'} disabled={pending} onClick={() => refresh(value => value + 1)}>{pending ? 'Checking…' : 'Refresh gateways'}</Button>
    <Button type="button" onClick={settings}>Mesh settings</Button>
  </div>
  return <>
    {choices.length > 0 || selected ? <NativeSelect className="phone-connection__gateways" aria-label="HTTPS gateway"
      disabled={pending} value={index} onChange={event => setReading({ ...reading, selected: choices[Number(event.target.value)] })}>
      {index < 0 && <option value={-1} disabled>{selected ? `${selected.endpoint} · saved` : 'Select a trusted HTTPS site'}</option>}
      {choices.map((link, i) => <option key={link.id} value={i}>{link.endpoint} · {link.domain}</option>)}
    </NativeSelect> : null}
    {selected ? <>
      {stale && <>
        <p className="phone-connection__hint" role="status">Gateway unconfirmed. Refresh or choose another site.</p>
        {actions}
      </>}
      <GatewayCode key={selected.id} link={selected} stale={stale} pending={pending} />
    </> : <p className="phone-connection__hint" role="status">{pending ? 'Reading this Mac’s gateways…'
      : choices.length ? 'Choose a gateway that serves the mobile page. A relay alone may not host it.'
      : 'Could not confirm an HTTPS gateway link for this Mac.'}</p>}
    {!stale && actions}
    {issue && <details className="phone-connection__device-details"><summary>Gateway diagnostics</summary><p>{issue}</p></details>}
  </>
}

function GatewayCode({ link, pending, stale }: { link: Choice; pending: boolean; stale: boolean }) {
  const saved = stale || pending
  const [feedback, setFeedback] = useState<{ saved: boolean } | { error: string }>()
  async function copy() {
    try {
      await api.ui.writeClipboardText(link.url)
      setFeedback({ saved })
    } catch (cause) {
      setFeedback({ error: presentError(cause) })
    }
  }
  return <>
    <PhoneConnectionCard url={link.url} network={null} state={pending ? 'updating' : stale ? 'saved' : 'current'} />
    <p className="phone-connection__scan">{pending ? 'Checking the saved gateway…'
      : stale ? 'Saved code · gateway unconfirmed' : 'Scan with your phone’s camera'}</p>
    {!saved && <p className="phone-connection__hint">On first use, allow your phone’s public key in Mesh settings on this Mac.</p>}
    <div className="phone-connection__buttons">
      <Button type="button" variant={saved ? 'secondary' : 'primary'} onClick={() => void copy()}>{saved ? 'Copy saved link' : 'Copy link'}</Button>
      <OpenInSurveyButton url={link.url} note="Opens the gateway in Survey as another device." />
    </div>
    {feedback && ('error' in feedback
      ? <p className="phone-connection__feedback" role="alert">Could not copy the link. {feedback.error}</p>
      : feedback.saved === saved && <p className="phone-connection__feedback" role="status">{saved ? 'Saved link copied.' : 'Gateway link copied.'}</p>)}
    <p className="phone-connection__hint">Survey connects this Mac as another device.</p>
    <PhoneLinkDetails url={link.url} at={link.observedAt} label={saved ? 'Saved' : 'Advertised'} copy={copy} />
  </>
}
