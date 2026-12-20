import { Textarea } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useId, useRef, useState } from 'react'
import type { AgentMuxRpcResult } from '@agentmux/core'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { api } from '../../lib/api'
import { ConfirmationDialog } from '../ConfirmationDialog'
import { NetworkChoice, PhoneConnectionCard, PhoneConnectionSteps, DevicePresence } from '../toolkit/PhoneConnectionVisuals'
import { OpenInSurveyButton } from '../toolkit/ToolkitResultLink'
import { lastDeviceActivity } from './device-activity'
import './mobile-settings.css'

const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionCopyIcon = semanticIconComponent('action.copy')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeObjectPhoneIcon = semanticIconComponent('object.phone')
const ThemeObjectConnectionCodeIcon = semanticIconComponent('object.connection-code')


type DeviceList = AgentMuxRpcResult<'device.ls'>
type Device = DeviceList['devices'][number]
type Review = { hostId: string; device: Device; stale?: boolean }

function deviceTarget(hostId: string, { deviceId, createdAt, keyFingerprint }: Device) {
  return { deviceId, expected: { hostId, createdAt, keyFingerprint: keyFingerprint ?? null } }
}

function recordKey(hostId: string, device: Device) {
  return JSON.stringify(deviceTarget(hostId, device))
}

function stillAuthorized(list: DeviceList, review: Review) {
  const matches = list.devices.filter(device => device.deviceId === review.device.deviceId)
  return matches.length === 1 && matches[0]!.revokedAt === undefined
    && recordKey(list.hostId, matches[0]!) === recordKey(review.hostId, review.device)
}

// Names affect presentation only. Keep matching records together, in their original order.
function groupDevices(devices: readonly Device[]) {
  const groups = new Map<string, Device[]>()
  for (const device of devices) {
    const name = device.name.trim().normalize().toLowerCase()
    const group = groups.get(name)
    if (group) group.push(device)
    else groups.set(name, [device])
  }
  const shared: Device[] = [], other: Device[] = []
  for (const group of groups.values()) {
    if (group.length > 1) shared.push(...group)
    else other.push(...group)
  }
  return { sharedCount: shared.length, ordered: [...shared, ...other] }
}

function DeviceSummary({ device, id }: { device: Device; id: string }) {
  const at = lastDeviceActivity(device)
  const fingerprint = device.keyFingerprint
  return <summary id={id}>
    <span className="phone-device-avatar"><ThemeObjectPhoneIcon size={16} aria-hidden="true" /><DevicePresence online={device.online} /></span>
    <span className="device-management__summary">
      <span><strong><bdi>{device.name}</bdi></strong><span>{device.online === true ? 'Connected' : device.online === false ? 'Disconnected' : 'Connection unconfirmed'}</span></span>
      <span>
        {fingerprint ? <span>Key <code>{fingerprint.slice(7, 15)}…{fingerprint.slice(-8)}</code></span>
          : <span>Key unconfirmed · ID <code>{device.deviceId}</code></span>}
        <span>{at === undefined ? 'No activity recorded' : <>Last active <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleString()}</time></>}</span>
      </span>
    </span>
  </summary>
}

export function DeviceManagementSettings({ active }: { active: boolean }) {
  const recordLabel = useId()
  const [list, setList] = useState<DeviceList | null>(null), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false)
  const [displayed, setDisplayed] = useState<{ url: string; address: string; observedAt: number } | null>(null)
  const [linkIssue, setLinkIssue] = useState(''), [readIssue, setReadIssue] = useState('')
  const url = displayed?.url, shown = displayed?.address ?? null
  // The Mac's local-network addresses from the last link read; the chosen one stays until changed.
  const [candidates, setCandidates] = useState<AgentMuxRpcResult<'device.link'>['candidates']>([])
  // `chosen` is the person's explicit pick; `shown` is the address the current link actually uses.
  const [chosen, setChosen] = useState<string | null>(null)
  const [linkAction, setLinkAction] = useState<'scan' | 'copy' | null>(null)
  const [copyFeedback, setCopyFeedback] = useState<{ key: string; text: string } | null>(null)
  const [refreshing, setRefreshing] = useState(false), [observedAt, setObservedAt] = useState<number | null>(null)
  const [review, setReview] = useState<Review>()
  const [revocations, setRevocations] = useState(new Map<string, { hostId: string; deviceId: string; name: string; message: string }>())
  const reading = useRef(false), visible = useRef(false)
  const generation = useRef(0), pending = useRef(false)
  const read = async (): Promise<DeviceList | undefined> => {
    if (reading.current || !visible.current) return
    reading.current = true
    const epoch = generation.current
    setRefreshing(true)
    try {
      const facts = await api.deviceManagement.ls({})
      if (epoch !== generation.current) return
      setList(facts); setReadIssue(''); setObservedAt(Date.now())
      setReview(current => current && !current.stale && !stillAuthorized(facts, current) ? { ...current, stale: true } : current)
      return facts
    } catch (error) { if (epoch === generation.current) setReadIssue(`Device status is unavailable. Previous records are kept. ${presentError(error)}`) }
    finally {
      reading.current = false
      // Coalesce intervening activations or revocations into one fresh observation.
      if (epoch !== generation.current) void read()
      else setRefreshing(false)
    }
  }
  useEffect(() => {
    if (!active) { setReview(undefined); return }
    visible.current = true
    void read()
    const timer = setInterval(() => { void read() }, 5000)
    return () => { visible.current = false; generation.current++; clearInterval(timer) }
  }, [active])
  // Only an address the person picked is requested again; the Host's own preferred address is never
  // pinned, so a network change that removes it does not make every later refresh fail.
  const link = async (action: 'scan' | 'copy', request = chosen) => {
    if (pending.current) return
    pending.current = true; setBusy(true); setLinkAction(action); setNotice('')
    const epoch = generation.current
    try {
      setChosen(request)
      let result: Awaited<ReturnType<typeof api.deviceManagement.link>>
      try { result = await api.deviceManagement.link(request ? { address: request } : {}) }
      catch (error) {
        if (epoch !== generation.current) return
        if (!request) throw error
        // IPC may strip error codes. A fresh candidate list can explain the failure,
        // but its default link does not answer a request for the selected address.
        const { candidates: current } = await api.deviceManagement.link({})
        if (epoch !== generation.current) return
        setCandidates(current)
        if (current.some(candidate => candidate.address === request)) throw error
        setLinkIssue(`${request} is no longer available. ${current.length ? 'Choose another network or refresh when it returns.' : 'Reconnect to the network and refresh.'}`)
        return
      }
      if (epoch !== generation.current) return
      const connectionUrl = result.url, address = new URL(result.pageUrl).hostname
      setCandidates(result.candidates)
      if (request && address !== request) {
        setLinkIssue(`Could not confirm ${request}. Choose a network or refresh to try again.`)
        return
      }
      setDisplayed({ url: connectionUrl, address, observedAt: Date.now() }); setLinkIssue('')
      if (action === 'scan') { setNotice('Scan this code with your phone camera to connect.'); return }
      try { await api.ui.writeClipboardText(connectionUrl); if (epoch === generation.current) setNotice('Link copied. Open it on your phone to connect.') }
      catch { if (epoch === generation.current) setNotice('Could not copy the link. Scan the code or select the full link below.') }
    } catch (error) { if (epoch === generation.current) setLinkIssue(`Could not read the connection link. Try again. ${presentError(error)}`) }
    finally { pending.current = false; setBusy(false); setLinkAction(null) }
  }
  const revoke = async (target: Review) => {
    if (pending.current || target.stale) return
    pending.current = true; setBusy(true)
    // A fresh observation can invalidate this review. The Host checks the same binding at write time.
    const fresh = await read()
    if (!fresh || !stillAuthorized(fresh, target)) {
      pending.current = false; setBusy(false)
      return
    }
    setReview(undefined)
    const { hostId, device } = target, { deviceId, name } = device
    const key = recordKey(hostId, device)
    const report = (message: string) => setRevocations(previous => new Map(previous).set(key, { hostId, deviceId, name, message }))
    try {
      const receipt = await api.deviceManagement.revoke(deviceTarget(hostId, device))
      if (recordKey(receipt.hostId, receipt.device) !== key || receipt.device.revokedAt === undefined) {
        report('Revocation is unconfirmed. Refresh to check this device.')
        return
      }
      setList(current => current && stillAuthorized(current, target)
        ? { ...current, devices: current.devices.map(device => device.deviceId === deviceId ? receipt.device : device) }
        : current)
      report('Device access revoked. Agent sessions are preserved.')
    } catch (error) {
      report(`Revocation is unconfirmed. Refresh to check this device. ${presentError(error)}`)
    }
    finally {
      pending.current = false; setBusy(false)
      generation.current++
      void read()
    }
  }
  const copyFingerprint = async (key: string, fingerprint: string) => {
    try { await api.ui.writeClipboardText(fingerprint); setCopyFeedback({ key, text: 'Key fingerprint copied.' }) }
    catch (error) { setCopyFeedback({ key, text: `Could not copy the fingerprint. Select the full value above. ${presentError(error)}` }) }
  }
  if (!active) return null
  const devices = list?.devices.filter(device => device.revokedAt === undefined) ?? []
  const { sharedCount, ordered } = groupDevices(devices)
  return <section className="settings-group device-management" data-device-view="settings">
    <div className="device-management__connection phone-connect-hero">
      <header className="phone-connect-hero__head">
        <span className="phone-connect-hero__badge"><ThemeObjectPhoneIcon size={22} aria-hidden="true" /></span>
        <div><h3>Connect your phone</h3><p>Pair a phone or browser to use the Agents and terminals on this Mac. The connection is encrypted.</p></div>
      </header>
      <div className="phone-connect-hero__body">
        <div className="phone-connect-hero__code">
          {url ? <PhoneConnectionCard url={url} network={candidates.find(candidate => candidate.address === shown) ?? null} state={linkIssue ? 'previous' : linkAction ? 'updating' : 'current'} />
            : <button type="button" className="phone-connect-hero__reveal" data-device-action="scan" disabled={busy} onClick={() => { void link('scan') }}>
              {linkAction === 'scan' ? <ThemeStatusLoadingIcon size={28} animation="spin" /> : <ThemeObjectConnectionCodeIcon size={32} strokeWidth={1.4} />}
              <strong>{linkAction === 'scan' ? 'Getting code…' : 'Show connection code'}</strong></button>}
        </div>
        <div className="phone-connect-hero__side">
          {linkIssue ? <p className="device-management__feedback phone-connect-hero__ready" role="status">{linkIssue}
            {displayed && <> Last checked at {new Date(displayed.observedAt).toLocaleTimeString()}.</>}</p>
            : !devices.length ? <PhoneConnectionSteps /> : <p className="phone-connect-hero__ready">Scan the code or open the link on another phone to pair it with this Mac.</p>}
          <NetworkChoice candidates={candidates} value={linkIssue ? null : shown} disabled={busy} onChoose={address => { void link('scan', address) }} />
          {candidates.length > 1 ? <p className="phone-connect-hero__hint">Pick the network your phone is on.</p> : null}
          <div className="settings-pane-toolbar device-management__actions">
            {url ? <Button type="button" variant="primary" data-device-action="scan" disabled={busy} onClick={() => { void link('scan') }}>{linkAction === 'scan' ? <ThemeStatusLoadingIcon size={16} animation="spin" /> : <ThemeActionRefreshIcon size={16} />}{linkAction === 'scan' ? 'Getting code…' : 'Refresh code'}</Button> : null}
            <Button type="button" data-device-action="copy" disabled={busy} onClick={() => { void link('copy') }}>{linkAction === 'copy' ? <ThemeStatusLoadingIcon size={16} animation="spin" /> : <ThemeActionCopyIcon size={16} />}{linkAction === 'copy' ? 'Copying…' : 'Copy connection link'}</Button>
            {url ? <OpenInSurveyButton url={url} note="Opens your phone page in Survey on this Mac. It connects as another device." /> : null}
          </div>
          {url && <p className="phone-connect-hero__hint">Opening in Survey connects this Mac as another device.</p>}
          {notice && <p className="device-management__feedback" role="status">{notice}</p>}
          {url && <details className="device-management__link"><summary>View full connection link</summary><Textarea aria-label="Phone connection link" rows={3} readOnly value={url} onFocus={event => event.target.select()} /></details>}
        </div>
      </div>
    </div>
    <div className="device-management__devices">
      <div className="settings-pane-toolbar"><div><h3>Paired devices</h3>{(list || !readIssue) && <p className="device-management__count">{list ? <>{readIssue ? 'Last observed · ' : ''}<strong className="phone-device-count"><DevicePresence online={devices.some(device => device.online === true) || undefined} />{devices.filter(device => device.online === true).length} online</strong><span> · {devices.length} authorized</span></> : 'Device status not yet confirmed'}</p>}</div><button className="small-button" disabled={refreshing} onClick={() => { void read() }}>{refreshing ? <ThemeStatusLoadingIcon size={16} animation="spin" /> : <ThemeActionRefreshIcon size={16} />}{refreshing ? 'Checking…' : 'Refresh'}</button></div>
      {observedAt && <p className="device-management__updated">Last checked {new Date(observedAt).toLocaleTimeString()}</p>}
      {list && <div className="device-management__service">
        <span>Connection service{readIssue ? ' · last observed' : ''}</span><strong>{list.mobileAccess.state === 'connected' ? 'Ready to connect' : list.mobileAccess.state === 'starting' ? 'Starting' : 'Unavailable'}</strong>
        {list.mobileAccess.state !== 'connected' && <details><summary>Connection details</summary><p>{list.mobileAccess.message}</p></details>}
      </div>}
      {readIssue && <div className="device-management__read-issue" role="status">
        <strong>Device status unavailable</strong><p>Previous records are kept. Refresh to check again.</p>
        <details><summary>Observation details</summary><p>{readIssue}</p></details>
      </div>}
      {[...revocations].map(([key, { name, hostId, deviceId, message }]) => <p key={key} role="status" className="device-management__feedback">
        <bdi>{name}</bdi> <code>{deviceId}</code>{hostId !== list?.hostId && <> on Host <code>{hostId}</code></>} · {list?.devices.some(device => device.revokedAt !== undefined && recordKey(list.hostId, device) === key) ? 'Device access revoked. Agent sessions are preserved.' : message}
        <Button type="button" onClick={() => setRevocations(current => { const next = new Map(current); next.delete(key); return next })}>Dismiss</Button>
      </p>)}
      {list && <details className="device-management__records" data-device-records>
        <summary>Device records · {devices.length} authorized{sharedCount > 0 && ` · ${sharedCount} with shared names`}</summary>
        {sharedCount > 0 && <p className="device-management__shared">Devices with the same name are listed first. Compare full key fingerprints before revoking access.</p>}
        {ordered.map((device, index) => {
          const key = recordKey(list.hostId, device)
          const summaryId = `${recordLabel}-${index}`
          return <details className="device-management__record" data-device-record={device.deviceId} key={key}>
            <DeviceSummary device={device} id={summaryId} />
            <div className="device-management__record-body">
              <dl className="device-management__identity">
                <div><dt>Key fingerprint</dt><dd><code>{device.keyFingerprint ?? 'Not yet confirmed'}</code>{device.keyFingerprint && <IconButton type="button" aria-describedby={summaryId} aria-label={`Copy key fingerprint for ${device.name}`} title="Copy key fingerprint" onClick={() => { void copyFingerprint(key, device.keyFingerprint!) }}><ThemeActionCopyIcon size={14} /></IconButton>}</dd></div>
                <div><dt>{device.online === true ? 'Connection IP' : device.online === false ? 'Last connection IP' : 'Recorded connection IP'}</dt><dd><code>{device.connection?.address ?? 'Not recorded'}</code>{device.connection?.address && <small>Recorded {new Date(device.connection.observedAt ?? device.connection.connectedAt).toLocaleString()}</small>}</dd></div>
                <div><dt>Browser (reported)</dt><dd>{device.connection?.userAgent ?? 'Not recorded'}</dd></div>
                <div><dt>Device ID</dt><dd><code>{device.deviceId}</code></dd></div>
                <div><dt>Paired</dt><dd><time dateTime={new Date(device.createdAt).toISOString()}>{new Date(device.createdAt).toLocaleString()}</time></dd></div>
              </dl>
              <div className="device-management__connection-record" aria-label="Latest connection record">
                {device.connection ? <><p>Connected <time dateTime={new Date(device.connection.connectedAt).toISOString()}>{new Date(device.connection.connectedAt).toLocaleString()}</time></p>
                  {device.connection.disconnectedAt !== undefined && <p>Disconnected <time dateTime={new Date(device.connection.disconnectedAt).toISOString()}>{new Date(device.connection.disconnectedAt).toLocaleString()}</time></p>}
                  {device.online === false && device.connection.disconnectedAt === undefined && <p>Disconnect time was not recorded.</p>}</> : <p>No connection times recorded yet.</p>}
              </div>
              {device.connectionIssue && <p className="settings-group-note" role="status">{device.connectionIssue}</p>}
              {device.operationIssue && <p className="settings-group-note" role="status">{device.operationIssue}</p>}
              {copyFeedback?.key === key && <p className="device-management__feedback" role="status">{copyFeedback.text}</p>}
              <Button variant="danger" aria-describedby={summaryId} disabled={busy} onClick={() => setReview({ hostId: list.hostId, device })}>Revoke access</Button>
            </div>
          </details>
        })}
        {!devices.length && <p className="settings-group-note">No devices paired yet. Open the connection link on your phone to get started.</p>}
      </details>}
    </div>
    {review && <ConfirmationDialog open title="Revoke access to this Mac?"
      subject={<><bdi>{review.device.name}</bdi>
        {review.device.keyFingerprint && <> · <code>{review.device.keyFingerprint.slice(7, 15)}…{review.device.keyFingerprint.slice(-8)}</code></>}
        <span className="device-management__target">Host <code>{review.hostId}</code></span>
        <span className="device-management__target">Device ID <code>{review.device.deviceId}</code></span>
        <span className="device-management__target">Key fingerprint <code>{review.device.keyFingerprint ?? 'Not yet confirmed'}</code></span></>}
      description="This device identity will lose access to this Mac across all networks. Its active connections will close. Other devices and Agent sessions are preserved."
      feedback={review.stale ? <p role="status">The Host or device record changed. Cancel and review the current records.</p> :
        readIssue ? <p role="status">Could not verify the device. Confirm again to recheck before revoking.</p> : null}
      confirmLabel="Revoke access" busy={busy} confirmDisabled={refreshing || !!review.stale}
      onCancel={() => setReview(undefined)} onConfirm={() => { void revoke(review) }} />}
  </section>
}
