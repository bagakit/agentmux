import { useEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { FormRow } from '@agentmux/client-ui/components/FormRow'
import { TextInput } from '@agentmux/client-ui/input'
import { formatFileBytes } from '@agentmux/editor-extensions/format-file-bytes'
import type { AgentMuxRuntimeFence, RecoveryRetentionPlan, RecoveryRetentionResult } from '@agentmux/core'
import { api } from '../../lib/api'
import { ConfirmationDialog } from '../ConfirmationDialog'

type RetentionRead = Awaited<ReturnType<typeof api.storageRetention.inspect>>
type Review = { owner: AgentMuxRuntimeFence; plan: RecoveryRetentionPlan }
type RetentionPoint = RecoveryRetentionPlan['removeGenerations'][number]
type KeptPoint = RecoveryRetentionPlan['extraRetainedGenerations'][number]
const reasonLabels: Record<KeptPoint['reasons'][number], string> = {
  'restore-operation': 'Used by a restore operation', 'latest-complete': 'Latest complete recovery point',
  'source-coverage': 'Keeps a backup source available', 'member-coverage': 'Keeps specific recovery data available'
}

const sourceNames: Record<string, string> = {
  'core.sessions': 'Agent sessions', 'core.message-intents': 'Message inputs', 'provider.native': 'Native conversation history'
}

function retentionDetails(point: KeptPoint): string[] {
  const sources = point.sources ?? []
  const otherReasons = point.reasons.filter(reason =>
    !(reason === 'source-coverage' && sources.some(source => source.latestComplete)) &&
    !(reason === 'member-coverage' && sources.some(source => source.memberCount)))
  return [...sources.map(source => {
    const details = []
    if (source.latestComplete) details.push('Latest complete backup')
    if (source.memberCount) details.push(`Latest available backup of ${source.memberCount} ${source.memberCount === 1 ? 'file' : 'files'}`)
    return (Object.hasOwn(sourceNames, source.sourceId) ? sourceNames[source.sourceId] : source.sourceId) + ' · ' + details.join(' · ')
  }), ...otherReasons.map(reason => reasonLabels[reason])]
}

function retentionSummary({ configuration, ordinaryGenerations, defaultOrdinaryGenerations }: RetentionRead['policy']) {
  if (configuration === 'default') return `Default limit ${defaultOrdinaryGenerations}`
  const label = configuration === 'confirmed' ? 'Saved limit' : 'Current limit'
  return `${label} ${ordinaryGenerations} · Default ${defaultOrdinaryGenerations}`
}

function message(cause: unknown): string { return cause instanceof Error ? cause.message : String(cause) }

function RecoveryPointList({ title, points }: { title: string; points: readonly (RetentionPoint | KeptPoint)[] }) {
  return <div>
    <h3>{title} <small>{points.length}</small></h3>
    {points.length ? <ul>{points.map(point => <li key={point.generationId}>
      <span>{new Date(point.createdAt).toLocaleString()}{'proposed' in point && point.proposed ? ' · Proposed point' : ''}</span>
      {'reasons' in point ? retentionDetails(point).map(detail => <small key={detail}>{detail}</small>) : null}
      <code>{point.generationId}</code>
    </li>)}</ul> : null}
  </div>
}

export function RecoveryRetentionSettings({ active }: { active: boolean }) {
  const [saved, setSaved] = useState<RetentionRead | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const [kept, setKept] = useState<readonly KeptPoint[] | null>(null)
  const [receipt, setReceipt] = useState<RecoveryRetentionResult | null>(null)
  const [pending, setPending] = useState<'reading' | 'reading-kept' | 'previewing' | 'applying' | null>(null)
  const [issue, setIssue] = useState<string | null>(null)
  const [unconfirmed, setUnconfirmed] = useState<{ owner: AgentMuxRuntimeFence; ordinaryGenerations: number } | null>(null)
  const [checkedWindow, setCheckedWindow] = useState<number | null>(null)
  const opened = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)

  async function read(owner?: AgentMuxRuntimeFence) {
    setPending('reading')
    try {
      const read = await api.storageRetention.inspect(owner)
      setSaved(read)
      setKept(null)
      if (unconfirmed && read.owner.runtimeId === unconfirmed.owner.runtimeId) setCheckedWindow(unconfirmed.ordinaryGenerations)
      setUnconfirmed(null)
      setIssue(unconfirmed || checkedWindow !== null ? 'Saved retention checked. The earlier removal result is still unconfirmed.' : null)
    } catch (cause) {
      setIssue(unconfirmed ? `Removal result unconfirmed. ${message(cause)}` : message(cause))
    } finally { setPending(null) }
  }

  useEffect(() => {
    if (active && !opened.current) { opened.current = true; void read() }
  }, [active])

  const text = draft ?? (saved ? String(saved.policy.ordinaryGenerations) : '')
  const requested = Number(text)
  const valid = /^\d+$/u.test(text) && Number.isSafeInteger(requested) && requested > 0
  const checkCleanup = checkedWindow !== null && requested === checkedWindow && requested === saved?.policy.ordinaryGenerations
  const canReview = saved && !pending && !unconfirmed && valid && (requested !== saved.policy.ordinaryGenerations || checkCleanup)

  async function showKeptPoints() {
    if (kept) { setKept(null); return }
    if (!saved || pending) return
    setPending('reading-kept')
    try {
      const plan = await api.storageRetention.preview(saved.owner, { ordinaryGenerations: saved.policy.ordinaryGenerations })
      setSaved({ owner: saved.owner, policy: plan.policy })
      if (plan.ordinaryGenerations === plan.policy.ordinaryGenerations) setKept(plan.extraRetainedGenerations)
      else setIssue('The saved window changed. Show extra points again to read the current window.')
    } catch (cause) { setIssue(message(cause)) }
    finally { setPending(null) }
  }

  async function apply({ owner, plan }: Review) {
    setPending('applying')
    try {
      const result = await api.storageRetention.apply(owner, { ordinaryGenerations: plan.ordinaryGenerations, planHash: plan.planHash })
      setSaved({ owner, policy: result.policy })
      setDraft(null)
      setKept(null)
      setCheckedWindow(null)
      setReceipt(result)
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
      if (code === 'RECOVERY_RETENTION_PLAN_STALE') setIssue('The recovery points changed. Review the impact again before saving.')
      else if (code === 'STORAGE_RECOVERY_BUSY') setIssue('The backup service is busy. Review the change again when it is ready.')
      else {
        setUnconfirmed({ owner, ordinaryGenerations: plan.ordinaryGenerations })
        setIssue(`Retention change unconfirmed. ${message(cause)}`)
      }
    } finally {
      setReview(null)
      setPending(null)
    }
  }

  async function reviewChange() {
    if (!canReview) return
    setIssue(null)
    setReceipt(null)
    setPending('previewing')
    try {
      const plan = await api.storageRetention.preview(saved.owner, { ordinaryGenerations: requested })
      const reviewed = { owner: saved.owner, plan }
      setSaved({ owner: saved.owner, policy: plan.policy })
      if (plan.removeGenerations.length) setReview(reviewed)
      else await apply(reviewed)
    } catch (cause) { setIssue(message(cause)) }
    finally { setPending(null) }
  }

  const changeLabel = checkCleanup ? 'Review remaining cleanup' : saved && requested < saved.policy.ordinaryGenerations ? 'Review change' : 'Save retention'
  return <section className="general-settings__retention" aria-label="Recovery point retention" data-settings-field="recovery-point-retention">
    <div className="general-settings__retention-controls">
      <FormRow className="general-settings__retention-field" label="Ordinary recovery point limit"
        description={<>Changing this limit doesn’t create a backup. To create one, run <code>amux storage backup create</code> in a local terminal.</>}
        invalid={draft !== null && !valid} error={draft !== null && !valid ? 'Enter a whole number of 1 or more.' : null}>
        {attributes => <TextInput {...attributes} type="number" min="1" step="1" value={text} disabled={!saved || !!pending || !!unconfirmed}
          onChange={event => { setDraft(event.target.value); setReceipt(null) }} />}
      </FormRow>
      <Button ref={trigger} type="button" disabled={!canReview}
        onClick={() => void reviewChange()}>{pending === 'previewing' ? 'Checking…' : pending === 'applying' ? 'Saving…' : changeLabel}</Button>
    </div>
    {saved ? <div className="general-settings__retention-current">
      <p className="general-settings__retention-status">{retentionSummary(saved.policy)}</p>
      <Button type="button" aria-expanded={kept !== null} disabled={!!pending || !!unconfirmed} onClick={() => void showKeptPoints()}>
        {pending === 'reading-kept' ? 'Checking…' : kept ? 'Hide extra points' : 'Show extra points'}
      </Button>
    </div> : pending === 'reading' ? <p role="status">Reading the saved window…</p> : null}
    {kept ? <div className="recovery-retention-review"><RecoveryPointList title="Extra points this window would keep" points={kept} /></div> : null}
    {issue ? <div role="status" className="general-settings__retention-status">
      <p>{issue}</p>
      <Button type="button" disabled={!!pending} onClick={() => void read(unconfirmed?.owner)}>{unconfirmed ? 'Check original retention' : 'Refresh retention'}</Button>
      {unconfirmed ? <Button type="button" disabled={!!pending} onClick={() => void read()}>Read current retention</Button> : null}
    </div> : null}
    {receipt ? <p role="status" className="general-settings__retention-status">Retention saved.
      {receipt.removedGenerationIds.length ? ` Removed ${receipt.removedGenerationIds.length} recovery ${receipt.removedGenerationIds.length === 1 ? 'point' : 'points'}.` : ''}
      {receipt.reclaimedObjectCount ? ` Reclaimed ${formatFileBytes(receipt.reclaimedBytes)} of backup files.` : ''}</p> : null}
    <ConfirmationDialog open={active && !!review} title={review && review.plan.ordinaryGenerations >= review.plan.policy.ordinaryGenerations ? 'Remove these recovery points?' : 'Shorten the recovery window?'} returnFocusRef={trigger}
      description={review ? `Keep ${review.plan.ordinaryGenerations} ordinary recovery ${review.plan.ordinaryGenerations === 1 ? 'point' : 'points'}. You’ll lose the ability to restore from the points listed under “Recovery points to remove”.` : ''}
      confirmLabel="Save and remove points" busy={pending === 'applying'} dismissWhileBusy cancelLabel={pending === 'applying' ? 'Close' : 'Cancel'} onCancel={() => setReview(null)}
      onConfirm={() => { if (review) void apply(review) }}
      feedback={review ? <div className="recovery-retention-review">
        <p><strong>{formatFileBytes(review.plan.reclaimableBytes)}</strong> in backup files estimated to be reclaimed.</p>
        <RecoveryPointList title="Recovery points to remove" points={review.plan.removeGenerations} />
        <RecoveryPointList title="Extra points this window would keep" points={review.plan.extraRetainedGenerations} />
      </div> : null} />
  </section>
}
