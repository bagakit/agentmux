import { useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { AgentMuxRpcParams, AgentMuxRpcResult } from '@agentmux/core'
import { mintObjectId } from '@agentmux/core/object-id'
import { api } from '../../lib/api'
import { ConfirmationDialog } from '../ConfirmationDialog'

type View = AgentMuxRpcResult<'storage.signing.inspect'>
type Request = AgentMuxRpcParams<'storage.signing.replace'>
const status: Record<View['state'], string> = {
  available: 'Agent signing is available on this Mac.',
  missing: 'The original key is missing and no matching recovery copy was found.',
  recoverable: 'A copy of the original key is available. Recover it to keep the current fingerprint.',
  unconfirmed: 'The original key or its recovery sources could not be verified.',
  replacing: 'A signing replacement is in progress. Check or continue the original operation.'
}

export function AgentSigningRecoverySettings({ active }: { active: boolean }) {
  const [view, setView] = useState<View>()
  const [confirm, setConfirm] = useState<Request>()
  const [request, setRequest] = useState<Request>()
  const [issue, setIssue] = useState('')
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const reviewButton = useRef<HTMLButtonElement>(null)
  const pending = view?.operation?.state === 'pending' ? {
    operationId: view.operation.operationId, runtimeId: view.runtimeId, expectedFingerprint: view.operation.previousFingerprint
  } : request
  const completed = view?.operation?.state === 'complete'

  async function run(action: () => Promise<View>) {
    if (running.current) return
    running.current = true
    setBusy(true)
    setIssue('')
    try { setView(await action()) }
    catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { running.current = false; setBusy(false) }
  }

  async function replace(input: Request) {
    setConfirm(undefined)
    setRequest(input)
    await run(() => api.workbenchRecovery.signingReplace(input))
  }

  return <section className="workbench-recovery-details" aria-label="Agent signing key" data-settings-field="agent-signing-key">
    <header><h4>Agent signing key</h4></header>
    <p role="status">{completed && view?.state === 'available'
      ? 'The new key is active. Review its fingerprint on each peer where you use Agent access.'
      : view ? status[view.state] : 'Check the key this Mac uses for Agent access across devices.'}</p>
    {view ? <dl>
      <div><dt>Runtime</dt><dd><code>{view.runtimeId}</code></dd></div>
      {view.fingerprint ? <div><dt>Fingerprint</dt><dd><code>{view.fingerprint}</code></dd></div> : null}
      {view.operation ? <div><dt>Operation</dt><dd><code>{view.operation.operationId}</code></dd></div> : null}
      {view.recoveryGenerationIds.length ? <div><dt>Recovery points</dt><dd>{view.recoveryGenerationIds.join(', ')}</dd></div> : null}
    </dl> : null}
    {issue ? <p role="alert" className="field-error">{issue}</p> : null}
    <div className="workbench-recovery-actions">
      <Button type="button" disabled={busy} onClick={() => void run(() => api.workbenchRecovery.signingInspect(pending ? { operationId: pending.operationId } : {}))}>
        {pending ? 'Check signing operation' : 'Check signing key'}</Button>
      {view?.state === 'missing' && !pending ? <Button ref={reviewButton} type="button" disabled={busy} variant="primary"
        onClick={() => setConfirm({ operationId: mintObjectId(), runtimeId: view.runtimeId, expectedFingerprint: view.fingerprint })}>Review new key</Button> : null}
      {pending && !completed ? <Button type="button" disabled={busy} onClick={() => setConfirm(pending)}>Continue replacement</Button> : null}
    </div>
    <ConfirmationDialog open={active && confirm !== undefined} title="Create a new Agent signing key?" subject={confirm?.runtimeId}
      description="Your Runtime, sessions and running work stay on this Mac. Peers that trusted the old key need to approve the new fingerprint."
      returnFocusRef={reviewButton} confirmLabel="Create new signing key" busy={busy}
      onCancel={() => setConfirm(undefined)} onConfirm={() => { if (confirm) void replace(confirm) }} />
  </section>
}
