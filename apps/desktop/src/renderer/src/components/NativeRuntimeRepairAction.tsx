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
      if (current) setView(value)
    }, () => {})
    return () => { current = false }
  }, [tabId, regionId, agentSessionId, receiptOnly, observationVersion])

  if (!view) return null
  const operation = view.state === 'operation' ? view : null
  const unavailable = view.state === 'unavailable'
  const inspect = receiptOnly || operation?.native === 'unknown' || operation?.native === 'committed'
  async function act(chooseReview = false) {
    setBusy(true)
    setError(null)
    const target = { tabId, regionId, agentSessionId }
    try {
      const result = inspect ? await (receiptOnly ? api.ui.readNativeRuntimeRepair(target, true) : api.ui.readNativeRuntimeRepair(target))
        : await (chooseReview ? api.ui.requestNativeRuntimeRepair(target, true) : api.ui.requestNativeRuntimeRepair(target))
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
        {busy ? inspect ? 'Checking…' : 'Preparing repair…' : inspect ? 'Check Runtime repair'
          : unavailable ? 'Select migration review…' : 'Repair local Runtime…'}
      </Button>
      {view.state !== 'operation' && view.sourceSchema !== undefined ? <span>Runtime state schema {view.sourceSchema}</span> : null}
    </span>
    {error && view.state === 'available' ? <Button type="button" disabled={busy} onClick={() => void act(true)}>Select migration review…</Button> : null}
    {operation || detail ? <div className="session-recovery-actions__notice session-recovery-actions__runtime-detail" role="status">
      {operation ? <>
        {operation.native === 'committed' ? 'Runtime repaired.' : operation.native === 'unchanged'
          ? 'Repair did not change the original Runtime.' : 'Runtime repair result is unconfirmed.'}{' '}
        {operation.ui === 'unknown' && operation.native === 'committed' ? 'Workspace recovery is unconfirmed. ' : ''}
        <code>{operation.operationId}</code>
      </> : null}
      {detail ? <div>{detail}</div> : null}
    </div> : null}
  </div>
}
