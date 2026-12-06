import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { AgentMuxRuntimeFence } from '@agentmux/core'
import workbenchArt from '@agentmux/client-ui/brand/illustrations/concepts/recall-fold.png'
import type { WorkbenchRecoveryDiagnostic, WorkbenchRecoveryResult, WorkbenchRecoveryRequest, WorkbenchRebuildResult } from '../../../../shared/workbench-recovery'
import { api } from '../../lib/api'
import { retryOriginalWorkbenchStorage } from '../../store'
import { ConfirmationDialog } from '../ConfirmationDialog'
import { RecoveryRetentionSettings } from './RecoveryRetentionSettings'
import { AgentSigningRecoverySettings } from './AgentSigningRecoverySettings'
import type { SettingsPaneProps } from './settings-catalog'
import './general-settings.css'
import './workbench-recovery-settings.css'

const describe = (error: unknown) => error instanceof Error ? error.message : String(error)
const pointTime = (createdAt: number) => new Date(createdAt).toLocaleString()
type RecoveryAction = 'inspect' | 'preview' | 'apply' | 'check' | 'adopt' | 'copy' | 'rebuild'

function canApply(result: WorkbenchRecoveryResult | undefined): boolean {
  return result?.state === 'prepared' && result.item?.state === 'missing' && !result.issue
}

export function WorkbenchRecoverySettingsPane({ active, onClose, onReturnToEdit, navigationRequest }: SettingsPaneProps) {
  const [diagnostic, setDiagnostic] = useState<WorkbenchRecoveryDiagnostic>()
  const [inspectionIssue, setInspectionIssue] = useState('')
  const inspectionUnconfirmed = Boolean(inspectionIssue)
  const [applySent, setApplySent] = useState(false)
  const [issue, setIssue] = useState('')
  const [action, setAction] = useState<RecoveryAction>()
  const [operation, setOperation] = useState<WorkbenchRecoveryRequest>()
  const [receipt, setReceipt] = useState<WorkbenchRecoveryResult>()
  const [confirming, setConfirming] = useState<'restore' | AgentMuxRuntimeFence>()
  const [creation, setCreation] = useState<WorkbenchRebuildResult>()
  const [adopted, setAdopted] = useState(false)
  const [copied, setCopied] = useState(false)
  const [retentionOpen, setRetentionOpen] = useState(false)
  const retention = useRef<HTMLDetailsElement>(null)
  const confirmButton = useRef<HTMLButtonElement>(null)
  const rebuildButton = useRef<HTMLButtonElement>(null)
  const running = useRef(false)
  const busy = action !== undefined

  async function inspect() {
    try {
      setDiagnostic(await api.workbenchRecovery.inspect())
      setInspectionIssue('')
      return true
    } catch (error) {
      setInspectionIssue(describe(error) || 'The inspection did not return a result.')
      return false
    }
  }

  async function run(activity: RecoveryAction, operation: () => Promise<unknown>) {
    if (running.current) return
    running.current = true
    setAction(activity)
    setIssue('')
    setCopied(false)
    try { await operation() }
    catch (error) { setIssue(describe(error)) }
    finally { running.current = false; setAction(undefined) }
  }

  useEffect(() => {
    if (active && !operation) void run('inspect', inspect)
    // Observe on entry or explicit recheck. An open operation keeps its exact receipts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])
  useLayoutEffect(() => {
    if (active && navigationRequest?.field === 'recovery-point-retention' && retention.current) {
      retention.current.open = true
      setRetentionOpen(true)
    }
  }, [active, navigationRequest])

  async function adopt() {
    await retryOriginalWorkbenchStorage()
    setAdopted(true)
    await inspect()
  }

  async function finish(result: WorkbenchRecoveryResult) {
    setReceipt(result)
    if (result.state === 'complete' && result.readback.state === 'confirmed') await adopt()
  }

  async function preview(request: WorkbenchRecoveryRequest) {
    setApplySent(false)
    setOperation(request)
    setReceipt(undefined)
    setCreation(undefined)
    setAdopted(false)
    const prepared = await api.workbenchRecovery.prepare(request)
    setReceipt(prepared)
    if (canApply(prepared)) setConfirming('restore')
  }

  async function apply() {
    if (!operation || !canApply(receipt)) return
    setConfirming(undefined)
    setReceipt(undefined)
    setApplySent(true)
    await finish(await api.workbenchRecovery.apply(operation))
  }

  async function rebuild(owner: AgentMuxRuntimeFence) {
    setConfirming(undefined)
    setAdopted(false)
    const result = await api.workbenchRecovery.rebuild(owner).catch((): WorkbenchRebuildResult =>
      ({ state: 'unconfirmed', issue: 'DESKTOP_REBUILD_RESULT_UNCONFIRMED' }))
    setCreation(result)
    if (result.state === 'created') await adopt()
    else await inspect()
  }

  const source = diagnostic?.document
  const inventory = diagnostic?.inventory
  const candidates = inventory?.state === 'available' ? inventory.candidates : []
  const selectedPoint = candidates.find(candidate => candidate.generationId === operation?.generationId && candidate.manifestHash === operation.manifestHash)
  const recoverable = !inspectionUnconfirmed && source?.canRestore === true
  const canRebuild = recoverable && source.canRebuild && inventory?.state === 'available' && inventory.complete && !candidates.length && !operation
  const rebuilding = confirming !== undefined && confirming !== 'restore'
  const prepared = canApply(receipt)
  const pending = operation && (!receipt || receipt.state === 'applying' || receipt.state === 'unknown')
  const readable = !inspectionUnconfirmed && source?.availability === 'present' && source.state === 'admitted'
  const ready = adopted && readable
  const healthyEmpty = !inspectionUnconfirmed && source?.availability === 'missing' && source.state === 'empty'
  const readyTitle = creation?.state === 'created' ? 'New workbench is ready' : operation ? 'Original workbench is ready' : 'Saved workbench is ready'
  const title = ready ? readyTitle : inspectionUnconfirmed ? 'Couldn’t check the original workbench' :
    !source ? 'Check this Mac’s workbench' : readable ? 'Saved workbench is readable' : healthyEmpty
      ? 'This Mac has no saved workbench yet' : 'Original workbench could not be restored'
  const scope = ready && creation?.state === 'created' ? 'A new workbench was created on this Mac. Your current edits are ready to save.' : source && !readable && !healthyEmpty
    ? 'Mesh settings, Launcher input, and Agent bookmarks use this document. Current edits stay in this window.'
    : 'Check the original document and the recovery points available on this Mac.'

  return <div className="workbench-recovery-settings" data-settings-field="original-workbench-recovery">
    <section className="workbench-recovery-header" aria-label="This Mac’s workbench">
      <div>
        <div className="workbench-recovery-device"><SemanticIcon name="object.disk" size={18} aria-hidden="true" />This Mac</div>
        <h3>{title}</h3>
        <p>{scope}</p>
        <div className="workbench-recovery-actions">
          {ready ? <Button type="button" variant="primary" onClick={onReturnToEdit ?? onClose}>Return to your work</Button> : null}
          <Button type="button" disabled={busy} onClick={() => void run('inspect', inspect)}>{action === 'inspect' ? 'Checking…' : 'Check again'}</Button>
          {!inspectionUnconfirmed && source?.availability === 'present' && !ready && !pending ? <Button type="button" disabled={busy} onClick={() => void run('adopt', adopt)}>Read saved workbench again</Button> : null}
        </div>
      </div>
      <img src={workbenchArt} alt="" draggable={false} />
    </section>

    {inspectionIssue ? <p className="workbench-recovery-issue" role="alert">{inspectionIssue} {source ? `Showing the last check from ${pointTime(source.checkedAt)}.` : 'Choose Check again to retry.'}</p> : null}
    {issue ? <p className="workbench-recovery-issue" role="alert">{issue}</p> : null}
    {action === 'rebuild' ? <p role="status">Creating the new workbench…</p> : creation?.state === 'unavailable' ? <p role="status">
      {creation.issue === 'DESKTOP_REBUILD_RECOVERY_POINT_AVAILABLE' ? 'A recovery point became available. Review it below.' :
        creation.issue === 'DESKTOP_RECOVERY_TARGET_PRESENT' ? 'The saved workbench appeared. Read it again to continue.' :
          creation.issue === 'STORAGE_RECOVERY_BUSY' ? 'The backup service is busy. Check again before creating a workbench.' :
          'Couldn’t create a new workbench. Review the current document and backup status.'}
    </p> : creation?.state === 'unconfirmed' ? <p role="status">Creation could not be confirmed. Review the latest saved workbench status before trying again.</p> :
      creation?.state === 'created' && !ready ? <p role="status">The new workbench was created. This window still needs to read it.</p> : null}
    {operation ? <section className="settings-group workbench-recovery-operation" aria-label="Original recovery operation">
      <header><span>Original recovery operation</span></header>
      <p>Recovery point <code>{operation.generationId}</code></p>
      <p role="status">{ready ? 'The workbench was read back. Current edits are ready to save.' : adopted ? 'The recovery finished. The latest check could not confirm the workbench.' : action === 'preview' ? 'Checking this recovery point…' :
        action === 'apply' && !receipt ? 'Restoring the original workbench…' : action === 'check' ? 'Checking the original recovery result…' :
        receipt?.issue === 'RUNTIME_OWNER_CHANGED' ? 'The local backup service restarted. Check a recovery point again.' :
        receipt?.state === 'prepared' && prepared ? 'Recovery point checked. Review before restoring.' :
        receipt?.state === 'complete' ? receipt.readback.state === 'confirmed' ? 'The original file was read back. This window still needs to adopt it.' : 'The operation completed. The original workbench readback is unconfirmed.' :
        receipt?.state === 'unavailable' || receipt?.item?.state === 'retained-current' ? 'This recovery point is unavailable for the current document.' : 'The result of the original request is unconfirmed.'}</p>
      <div className="workbench-recovery-actions">
        {!applySent && (!receipt || receipt.state === 'unknown') ? <Button type="button" disabled={busy} onClick={() => void run('preview', () => preview(operation))}>Retry original check</Button> : null}
        {prepared ? <Button ref={confirmButton} type="button" variant="primary" disabled={busy} onClick={() => setConfirming('restore')}>Review restore</Button> : null}
        {!adopted && action !== 'apply' && action !== 'preview' ? <Button type="button" disabled={busy} onClick={() => void run('check', async () => finish(await api.workbenchRecovery.check(operation)))}>Check original result</Button> : null}
        {!applySent && (!receipt || receipt.state === 'unknown') || receipt?.state === 'prepared' || receipt?.state === 'unavailable' ? <Button type="button" disabled={busy} onClick={() => void run('inspect', async () => {
          if (!await inspect()) return
          setOperation(undefined)
          setReceipt(undefined)
        })}>Choose another point</Button> : null}
      </div>
    </section> : null}

    <section className="settings-group workbench-recovery-points" aria-label="Recovery points">
      <header><span>Workbench recovery points</span></header>
      {inspectionUnconfirmed && source ? <p>Last checked {pointTime(source.checkedAt)}. Current coverage is unknown.</p> : null}
      {inventory?.state === 'unavailable' ? <p role="status">Couldn’t check this Mac’s backups. Choose Check again to retry.</p> : inventory?.state === 'available' && !inventory.complete ?
        <p role="status">Some recovery points could not be checked.</p> : inventory?.state === 'available' && !candidates.length ?
        <p role="status">No retained recovery point covers this workbench.</p> : !inventory && busy ? <p role="status">Checking backup coverage…</p> : null}
      {canRebuild ? <Button ref={rebuildButton} type="button" disabled={busy} onClick={() => setConfirming(inventory.owner)}>Rebuild this Mac’s workbench</Button> : null}
      {source?.issue === 'DESKTOP_REBUILD_JOURNAL_RETAINED' ? <p role="status">Work in the original document’s journal could not be checked. The journal is kept on this Mac.</p> : null}
      {inventory?.state === 'available' && candidates.length ? <ul>
        {candidates.map(candidate => <li key={candidate.generationId}>
          <div><strong>{pointTime(candidate.createdAt)}</strong><code>{candidate.generationId}</code><span>{candidate.verification === 'members' ? 'Workbench copy verified' : 'Workbench copy listed in this recovery point'}</span></div>
          {recoverable && !operation ? <Button type="button" disabled={busy} onClick={() => void run('preview', () => preview({ owner: inventory.owner,
            generationId: candidate.generationId, manifestHash: candidate.manifestHash, operationId: crypto.randomUUID() }))}>Check recovery point</Button> : null}
        </li>)}
      </ul> : null}
    </section>

    {diagnostic || inspectionUnconfirmed ? <details className="workbench-recovery-details">
      <summary>Technical details</summary>
      <dl>
        {source ? <div><dt>Last checked</dt><dd>{pointTime(source.checkedAt)}</dd></div> : null}
        {operation ? <div><dt>Manifest hash</dt><dd><code>{operation.manifestHash}</code></dd></div> : null}
        <div><dt>Original document</dt><dd>{source?.fileName ? <><code>{source.fileName}</code> · </> : null}{source?.availability ?? 'Unconfirmed'}</dd></div>
        {source?.issue ? <div><dt>Read result</dt><dd><code>{source.issue}</code></dd></div> : null}
        {inventory?.state === 'unavailable' ? <div><dt>Backup owner</dt><dd><code>{inventory.issue}</code></dd></div> : null}
        {operation ? <div><dt>Operation</dt><dd><code>{operation.operationId}</code></dd></div> : null}
        {receipt?.issue || receipt?.item?.code ? <div><dt>Recovery result</dt><dd><code>{receipt.issue ?? receipt.item?.code}</code></dd></div> : null}
        {creation && creation.state !== 'created' ? <div><dt>Creation result</dt><dd><code>{creation.issue}</code></dd></div> : null}
      </dl>
      <Button type="button" disabled={busy} onClick={() => void run('copy', async () => {
        await api.ui.writeClipboardText(JSON.stringify({
          inspection: { state: inspectionUnconfirmed ? 'unconfirmed' : 'observed', issue: inspectionIssue || null, lastCheckedAt: source?.checkedAt ?? null },
          document: source, backup: inventory?.state === 'available' ? {
          owner: inventory.owner, generationIds: candidates.map(candidate => candidate.generationId), complete: inventory.complete
        } : inventory, operation, receipt, creation }, null, 2))
        setCopied(true)
      })}>{copied ? 'Diagnostics copied' : 'Copy diagnostics'}</Button>
    </details> : null}

    <details ref={retention} className="workbench-recovery-details" onToggle={event => setRetentionOpen(event.currentTarget.open)}>
      <summary>Recovery point retention</summary>
      <RecoveryRetentionSettings active={active && retentionOpen} />
    </details>
    <AgentSigningRecoverySettings active={active} />
    <ConfirmationDialog open={active && confirming !== undefined} title={rebuilding ? 'Create a new workbench on this Mac?' : 'Restore the original workbench?'}
      returnFocusRef={rebuilding ? rebuildButton : confirmButton} intent="neutral"
      subject={!rebuilding && operation ? [selectedPoint && pointTime(selectedPoint.createdAt), operation.generationId].filter(Boolean).join(' · ') : undefined}
      description={rebuilding ? 'Saved workbench preferences, Launcher input and Agent bookmarks start fresh. Your Agent sessions, running work and current edits are kept.' :
        'Recover the missing workbench from the checked point. Your current edits stay in this window.'}
      confirmLabel={rebuilding ? 'Create new workbench' : 'Restore original workbench'} cancelLabel="Cancel" busy={busy}
      onCancel={() => setConfirming(undefined)} onConfirm={() => {
        if (rebuilding) void run('rebuild', () => rebuild(confirming))
        else void run('apply', apply)
      }} />
  </div>
}
