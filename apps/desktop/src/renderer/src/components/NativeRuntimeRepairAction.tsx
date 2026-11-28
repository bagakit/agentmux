import { useEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { NativeRuntimeRepairTarget, NativeRuntimeRepairView } from '../../../shared/native-runtime-repair'
import { api } from '../lib/api'

export function NativeRuntimeRepairAction({ tabId, regionId, agentSessionId, receiptOnly, observationVersion }:
  NativeRuntimeRepairTarget & { receiptOnly?: true; observationVersion?: string }) {
  const [view, setView] = useState<NativeRuntimeRepairView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    const target = { tabId, regionId, agentSessionId }
    const observation = receiptOnly ? api.ui.readNativeRuntimeRepair(target, true) : api.ui.readNativeRuntimeRepair(target)
    void observation.then(value => {
      if (current) {
        setView(value)
        setError(null)
      }
    }, cause => {
      if (current && !receiptOnly) setError(presentError(cause))
    })
    return () => { current = false }
  }, [tabId, regionId, agentSessionId, receiptOnly, observationVersion])

  if (!view) return error ? <div className="session-recovery-actions__notice session-recovery-actions__runtime-detail" role="status">
    Runtime repair eligibility is unconfirmed. {error}
  </div> : null
  const operation = view.state === 'operation' ? view : null
  const previousOperationId = view.state !== 'operation' ? view.previousOperationId : undefined
  const unavailable = view.state === 'unavailable'
  const inspect = receiptOnly || operation?.native === 'unknown' || operation?.native === 'committed'
  async function act(action?: 'review-file' | 'retire-unstarted') {
    setBusy(true)
    setError(null)
    const target = { tabId, regionId, agentSessionId }
    try {
      const result = action === 'retire-unstarted' ? await api.ui.retireUnstartedNativeRuntimeRepair(target)
        : inspect ? await (receiptOnly ? api.ui.readNativeRuntimeRepair(target, true) : api.ui.readNativeRuntimeRepair(target))
          : await (action === 'review-file' ? api.ui.requestNativeRuntimeRepair(target, true) : api.ui.requestNativeRuntimeRepair(target))
      if (result) setView(result)
    } catch (cause) {
      setError(presentError(cause))
      const current = await api.ui.readNativeRuntimeRepair(target).catch(() => null)
      if (current) setView(current)
    } finally { setBusy(false) }
  }

  const detail = error ?? (unavailable ? view.detail : operation?.detail)
  return <div className="session-recovery-actions" data-native-runtime-repair>
    <span className="session-recovery-actions__runtime">
      <Button type="button" disabled={busy} onClick={() => void act()}>
        {busy ? inspect ? 'Checking…' : 'Preparing review…' : inspect ? 'Check Runtime repair'
          : unavailable ? 'Select migration review…' : 'Review local Runtime repair…'}
      </Button>
      {view.state !== 'operation' && view.sourceSchema !== undefined ? <span>Runtime state schema {view.sourceSchema}</span> : null}
    </span>
    {error && view.state === 'available' ? <Button type="button" disabled={busy} onClick={() => void act('review-file')}>Select migration review…</Button> : null}
    {operation?.canRetireUnstarted ? <Button type="button" disabled={busy} onClick={() => void act('retire-unstarted')}>End unclaimed repair</Button> : null}
    {operation || detail || previousOperationId ? <div className="session-recovery-actions__notice session-recovery-actions__runtime-detail" role="status">
      {operation ? <>
        {operation.native === 'committed' ? 'Runtime repaired.' : operation.native === 'unchanged'
          ? 'Repair did not change the original Runtime.' : 'Runtime repair result is unconfirmed.'}{' '}
        {operation.ui === 'unknown' && operation.native === 'committed' ? 'Workspace recovery is unconfirmed. ' : ''}
        <code>{operation.operationId}</code>
      </> : null}
      {previousOperationId ? <>Previous repair <code>{previousOperationId}</code></> : null}
      {detail ? <div>{detail}</div> : null}
    </div> : null}
  </div>
}
