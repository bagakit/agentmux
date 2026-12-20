import { SegmentedControl } from '@agentmux/client-ui/components/SegmentedControl'
import { PhoneGatewayConnection } from './PhoneGatewayConnection'
import { mintObjectId } from '@agentmux/core/object-id'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
const ThemeObjectPhoneIcon = semanticIconComponent('object.phone')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeActionCopyIcon = semanticIconComponent('action.copy')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeObjectConnectionCodeIcon = semanticIconComponent('object.connection-code')
const ThemeObjectSettingsIcon = semanticIconComponent('object.settings')
import { useContext, useEffect, useRef, useState } from 'react'
import type { ToolkitConfirmedResult, ToolkitRunInput } from '@agentmux/core/control'
import { Button } from '@agentmux/client-ui/components/Button'
import { MOBILE_CONNECTION_TOOL_ID } from '../../../../shared/toolkit-preferences'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../lib/api'
import { SettingsNavigation } from '../SettingsNavigation'
import { DevicePresence, PhoneConnectionCard, PhoneLinkDetails } from './PhoneConnectionVisuals'
import { OpenInSurveyButton } from './ToolkitResultLink'
import { continueToolkitRequest, CONTINUE_TOOLKIT_NOTICE } from './continue-toolkit-request'
import { useToolkitScriptObservation } from './use-toolkit-script-observation'

type Connection = { url: string; result: ToolkitConfirmedResult; current: boolean }
type CopyRequest = ToolkitRunInput & { workspacePath: string; executionId: string | null; phase: 'reading' | 'clipboard' }

/** The declared display program owns current phone facts; original actions keep their own receipts. */
export function MobileConnectionResult({ active, close }: { active: boolean; close(): void }) {
  const reading = useToolkitScriptObservation(api.toolkit, MOBILE_CONNECTION_TOOL_ID, active, true)
  const { snapshot } = reading
  const navigation = useContext(SettingsNavigation)
  const [path, setPath] = useState<'local' | 'gateway'>('local')
  const [connection, setConnection] = useState<Connection | null>(null)
  const [devices, setDevices] = useState<ToolkitConfirmedResult | null>(null)
  // A lookup can fail before the display lane emits an update. Keep its original
  // result readable, but only a new display receipt can confirm presence again.
  const [refreshBaseline, setRefreshBaseline] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false), [continuing, setContinuing] = useState(false)
  const [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [copyError, setCopyError] = useState(''), [previousError, setPreviousError] = useState('')
  const [copyRequest, setCopyRequest] = useState<CopyRequest | null>(null)
  const pendingCopy = useRef<CopyRequest | null>(null)
  const current = useRef({ active, snapshot, sourceReason: reading.sourceReason })
  current.current = { active, snapshot, sourceReason: reading.sourceReason }
  const retainCopy = (value: CopyRequest | null) => { pendingCopy.current = value; setCopyRequest(value) }
  const ownsInvocation = (request: CopyRequest) => pendingCopy.current?.invocationId === request.invocationId
  const ownsCopy = (request: CopyRequest) => pendingCopy.current === request && current.current.active && !current.current.sourceReason &&
    current.current.snapshot?.definition.revision === request.expectedRevision && current.current.snapshot.definition.workspacePath === request.workspacePath
  useEffect(() => () => { current.current.active = false; pendingCopy.current = null }, [])
  const display = snapshot?.display
  const admission = snapshot?.admission
  const evaluating = display?.state === 'pending' || display?.state === 'running' || display?.state === 'stopping'
  const canEvaluate = Boolean(snapshot?.definition.enabled && !reading.sourceReason && !evaluating && !refreshing && !copyRequest)
  const name = snapshot?.definition.name ?? 'Phone connection'

  useEffect(() => {
    const displayResult = display?.latestConfirmed?.state === 'succeeded' && display.latestConfirmed.document ? display.latestConfirmed : display?.lastSucceeded
    const result = displayResult ?? snapshot?.latestConfirmed
    if (result?.state !== 'succeeded') return
    const copying = pendingCopy.current
    if (copying && (result.executionId !== copying.executionId || result.invocationId !== copying.invocationId ||
      result.definition.revision !== copying.expectedRevision || result.target.workspacePath !== copying.workspacePath)) return
    const document = result.document
    if (!document) return
    setDevices(result)
    const link = document.links[0]
    if (link) setConnection({ url: link.url, result, current: result === display?.latestConfirmed })
    else setConnection(current => current ? { ...current, current: false } : null)
  }, [display?.latestConfirmed, display?.lastSucceeded, snapshot?.latestConfirmed])

  useEffect(() => {
    if (!copyRequest) return
    if (!ownsCopy(copyRequest)) {
      retainCopy(null)
      if (active) setCopyError('The phone connection source changed. The shown link is kept; refresh to read it again.')
      return
    }
    if (copyRequest.phase !== 'reading' || !copyRequest.executionId) return
    const result = display?.latestConfirmed
    if (result?.executionId === copyRequest.executionId) {
      const exact = result.invocationId === copyRequest.invocationId && result.expectedLatestExecutionId === copyRequest.expectedLatestExecutionId &&
        result.definition.id === MOBILE_CONNECTION_TOOL_ID && result.definition.revision === copyRequest.expectedRevision && result.target.workspacePath === copyRequest.workspacePath
      const link = result.state === 'succeeded' && exact ? result.document?.links[0] : undefined
      if (!link) { retainCopy(null); setCopyError(result.reason || 'This connection lookup did not confirm a link. The shown link is kept; refresh to try again.'); return }
      const copying = { ...copyRequest, phase: 'clipboard' as const }
      retainCopy(copying)
      setError('')
      setConnection({ url: link.url, result, current: true })
      setDevices(result)
      void api.ui.writeClipboardText(link.url).then(() => { if (ownsCopy(copying)) setNotice('Current connection link copied.') }, cause => {
        if (ownsCopy(copying)) setCopyError(`Could not copy the current link. The new code and full link are kept. ${presentError(cause)}`)
      }).finally(() => { if (pendingCopy.current === copying) retainCopy(null) })
    } else if (display?.state === 'unknown' || reading.error || result && result.executionId !== copyRequest.expectedLatestExecutionId && !display?.admission) {
      retainCopy(null); setCopyError(reading.error || display?.reason || 'This connection lookup is unconfirmed. The shown link is kept; check or refresh to try again.')
    }
  }, [snapshot, copyRequest, active, reading.sourceReason, reading.error])

  function selectPath(next: typeof path) {
    if (next === path) return
    retainCopy(null)
    setNotice(''); setCopyError('')
    setPath(next)
  }

  async function refreshAndCopy() {
    if (!snapshot || !canEvaluate || pendingCopy.current) return
    const request: CopyRequest = { invocationId: mintObjectId(), expectedRevision: snapshot.definition.revision,
      expectedLatestExecutionId: display?.latestConfirmed?.executionId ?? null, workspacePath: snapshot.definition.workspacePath, executionId: null, phase: 'reading' }
    setRefreshBaseline(request.expectedLatestExecutionId)
    retainCopy(request); setNotice(''); setCopyError('')
    try {
      const value = await api.toolkit.evaluate(MOBILE_CONNECTION_TOOL_ID, { invocationId: request.invocationId,
        expectedRevision: request.expectedRevision, expectedLatestExecutionId: request.expectedLatestExecutionId })
      if (!ownsCopy(request)) return
      const lane = value.kind === 'script' && value.toolId === MOBILE_CONNECTION_TOOL_ID ? value.display : undefined
      const execution = lane?.admission?.invocationId === request.invocationId ? lane.admission
        : lane?.latestConfirmed?.invocationId === request.invocationId ? lane.latestConfirmed : undefined
      if (!execution || execution.definition.revision !== request.expectedRevision || execution.target.workspacePath !== request.workspacePath ||
        execution.expectedLatestExecutionId !== request.expectedLatestExecutionId) throw new Error('This lookup did not return its original display execution. The shown link is kept.')
      retainCopy({ ...request, executionId: execution.executionId })
      await reading.check()
    } catch (cause) {
      if (ownsInvocation(request)) {
        retainCopy(null)
        if (current.current.active) setCopyError(presentError(cause))
      }
    }
  }

  async function refresh() {
    if (!canEvaluate) return
    setRefreshBaseline(display?.latestConfirmed?.executionId ?? null)
    setRefreshing(true); setError(''); setNotice('')
    try { await api.toolkit.evaluate(MOBILE_CONNECTION_TOOL_ID); await reading.check() }
    catch (cause) { setError(presentError(cause)); await reading.check() }
    finally { setRefreshing(false) }
  }
  async function continueOriginal() {
    if (!admission || continuing) return
    setContinuing(true); setPreviousError('')
    try { await continueToolkitRequest(api.toolkit, MOBILE_CONNECTION_TOOL_ID, admission); await reading.check() }
    catch (cause) { setPreviousError(presentError(cause)); await reading.check() }
    finally { setContinuing(false) }
  }
  async function copy() {
    if (!connection) return
    retainCopy(null)
    setNotice(''); setCopyError('')
    try { await api.ui.writeClipboardText(connection.url); setNotice('Connection link copied.') }
    catch (cause) { setCopyError(`Could not copy the link. Select the full link below. ${presentError(cause)}`) }
  }
  const missingDocument = display?.latestConfirmed?.state === 'succeeded' && !display.latestConfirmed.document?.links.length
  const displayIssue = reading.error || reading.sourceReason || error || (missingDocument ? display.latestConfirmed?.reason || 'The connection lookup finished without a confirmed connection document. Refresh to check current details.' : '') || (display?.state === 'unknown' || display?.state === 'failed' || display?.state === 'stopped' ? display.reason || 'Current connection details could not be confirmed.' : '')
  const oldUnknown = snapshot?.state === 'unknown'
  const oldRunning = Boolean(admission && !oldUnknown)
  const checkedAt = devices?.document && new Date(devices.endedAt)
  const currentDevices = devices && !reading.error && !reading.sourceReason &&
    devices.executionId !== refreshBaseline && devices.definition.revision === snapshot?.definition.revision &&
    devices.target.workspacePath === snapshot.definition.workspacePath &&
    display?.state === 'succeeded' && display.latestConfirmed?.state === 'succeeded' &&
    devices.executionId === display.latestConfirmed.executionId
  const currentCode = connection?.current && display?.state === 'succeeded' && !displayIssue
  return <>
    <header className="performance-header phone-connection__header"><div className="performance-title"><ThemeObjectPhoneIcon size={18} /><h2>{name}</h2></div>
      <button type="button" className="performance-icon-button" data-toolkit-close aria-label={`Close ${name}`} onClick={close}><ThemeActionCloseIcon size={15} /></button></header>
    <div className="performance-body phone-connection">
      <section className="phone-connection__connect" aria-label="Connect your phone">
        <SegmentedControl aria-label="Connection method" className="phone-connection__methods" value={path} onValueChange={selectPath}
          options={[{ value: 'local', label: 'Local network' }, { value: 'gateway', label: 'Gateway' }]} />
        <PhoneGatewayConnection active={active && path === 'gateway'} close={close} />
        {path === 'local' && <>
          <p className="phone-connection__hint">Connect both devices to the same local network.</p>
          {connection ? <>
            {!currentCode ? <p className="phone-connection__code-state">{evaluating || refreshing ? 'Updating connection details…' : 'Saved code · current details not confirmed'}</p> : null}
            <PhoneConnectionCard url={connection.url} network={null} state={evaluating || refreshing ? 'updating' : currentCode ? 'current' : 'saved'} />
            <p className="phone-connection__scan">Scan with your phone’s camera</p>
            <div className="phone-connection__buttons"><Button type="button" variant="primary" disabled={!canEvaluate || Boolean(copyRequest)} onClick={() => void refreshAndCopy()}>{copyRequest ? <ThemeStatusLoadingIcon size={14} animation="spin" /> : <ThemeActionCopyIcon size={14} />} {copyRequest ? 'Reading current link…' : 'Refresh & copy link'}</Button>
              <OpenInSurveyButton url={connection.url} note="Opens your phone page in Survey on this Mac. It connects as another device." />
              <Button type="button" disabled={!canEvaluate} onClick={() => void refresh()}>{evaluating || refreshing ? <ThemeStatusLoadingIcon size={14} animation="spin" /> : <ThemeActionRefreshIcon size={14} />} Refresh</Button></div>
            <p className="phone-connection__hint">Opening in Survey connects this Mac as another device. Choose a different network in Phone settings.</p>
            <PhoneLinkDetails url={connection.url} at={connection.result.endedAt} label={connection.current ? 'Checked' : 'Saved'} copy={copy} />
          </> : <>
            <div className="phone-connection__placeholder"><ThemeObjectConnectionCodeIcon size={48} strokeWidth={1.2} aria-hidden="true" /></div>
            <p className="phone-connection__scan">{evaluating || reading.pending || refreshing ? 'Preparing your connection code…' : 'Connection code is not available yet'}</p>
            {!(evaluating || reading.pending || refreshing) ? <Button type="button" variant="primary" className="phone-connection__generate" disabled={!canEvaluate} onClick={() => void refresh()}><ThemeActionRefreshIcon size={15} /> Refresh connection</Button> : null}
          </>}
          {notice ? <p className="phone-connection__feedback" role="status">{notice}</p> : null}
          {copyError ? <p className="phone-connection__feedback" role="alert">{copyError}</p> : null}
        </>}
      </section>
      {path === 'local' && displayIssue ? <section className="phone-connection__service" role="status">
        <strong>Current connection details are unavailable</strong><p>{displayIssue}</p>
        {connection ? <p>The saved code and its original time are kept. Refresh to check current details.</p> : null}
        <Button type="button" disabled={!canEvaluate} onClick={() => void refresh()}><ThemeActionRefreshIcon size={13} /> Retry connection</Button>
      </section> : null}
      <section className="phone-connection__devices" aria-label="Device status">
        <header>
          <h3>Devices</h3>
          {devices?.document && checkedAt && <>
            <span className="phone-connection__device-summary" role="status">
              {!currentDevices && 'Last check · '}{devices.document.summary}
            </span>
            <time dateTime={checkedAt.toISOString()} title={checkedAt.toLocaleString()}>
              {currentDevices && 'Checked '}{checkedAt.toLocaleTimeString()}
            </time>
          </>}
          <button type="button" className="performance-icon-button" aria-label="Refresh devices" title="Refresh devices" disabled={!canEvaluate} onClick={() => void refresh()}>
            {evaluating || refreshing ? <ThemeStatusLoadingIcon size={14} animation="spin" /> : <ThemeActionRefreshIcon size={14} />}
          </button>
        </header>
        {path === 'gateway' && !currentDevices && displayIssue && <p className="phone-connection__hint" role="status">Device status unconfirmed. {displayIssue}</p>}
        {devices?.document ? <>
          {devices.document.items.length ? <ul>{devices.document.items.map((device, index) => {
            // Elide only the repeated display label. Presence comes from the query receipt.
            const detail = device.value.replace(/^Connected(?: · |$)/u, '')
            return <li key={index}>
              <span className="phone-device-avatar">
                <ThemeObjectPhoneIcon size={16} aria-hidden="true" />
                <DevicePresence online={currentDevices ? true : undefined} />
              </span>
              <span className="phone-connection__device-info">
                <span className="phone-connection__device-name">{device.label}</span>
                {detail && <small>{detail}</small>}
              </span>
            </li>
          })}</ul> : <p className="phone-connection__hint">Your phone appears here while connected.</p>}
          {path === 'local' && devices.document.notice ? <details className="phone-connection__device-details"><summary>Connection information</summary><p>{devices.document.notice}</p></details> : null}
        </> : <p className="phone-connection__hint">{evaluating || reading.pending ? 'Checking connected devices…' : 'Refresh to check your connected devices.'}</p>}
      </section>
      {oldUnknown || oldRunning || snapshot?.state === 'failed' ? <details className="phone-connection__service phone-connection__previous" data-toolkit-previous-request>
        <summary>{oldUnknown ? admission?.action?.id === 'link' ? 'Previous link request is unconfirmed' : 'Previous request is unconfirmed' : oldRunning ? 'Previous request is still in progress' : 'Previous request failed'}</summary>
        <p>This earlier request has its own execution record. Checking the current connection does not confirm or replace it.</p>
        {snapshot?.reason ? <p>{snapshot.reason}</p> : null}
        {previousError ? <p role="alert">{previousError}</p> : null}
        {admission ? <p>Execution · {admission.executionId}</p> : null}
        {oldUnknown && admission?.run === null ? <><p>{CONTINUE_TOOLKIT_NOTICE}</p><Button type="button" disabled={continuing} onClick={() => void continueOriginal()}><ThemeActionRefreshIcon size={13} />{continuing ? 'Continuing…' : 'Continue original request'}</Button></> : null}
        <Button type="button" disabled={reading.pending} onClick={() => void reading.check()}><ThemeActionRefreshIcon size={13} /> Check previous request</Button>
      </details> : null}
    </div>
    <footer className="performance-actions phone-connection__footer"><button type="button" className="phone-connection__settings" data-phone-settings onClick={() => { close(); navigation?.open('mobile') }}><ThemeObjectPhoneIcon size={14} /> Phone settings</button><button type="button" aria-label="Phone connection settings" title="Phone connection settings" onClick={() => { close(); navigation?.open('toolkit-mobile') }}><ThemeObjectSettingsIcon size={14} /></button></footer>
  </>
}
