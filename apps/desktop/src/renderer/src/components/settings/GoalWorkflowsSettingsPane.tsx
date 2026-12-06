import { useLayoutEffect, useRef, useState } from 'react'
import { NativeSelect, TextInput } from '@agentmux/client-ui/input'
import {
  GOAL_WORKFLOW_TEMPLATE_IDS, GOAL_WORKFLOW_TEMPLATES, isGoalWorkflowAddressPart, resolveGoalWorkflowPreferences,
  resolveGoalWorkflowReviewer, type GoalWorkflowTemplateId, type ResolvedGoalWorkflowPreferences
} from '@agentmux/host/goals-preferences'
import type { AppConfig } from '../../../../shared/contracts'
import { configValuesEqual } from '../../../../shared/config-edit'
import { api } from '../../lib/api'
import { goalAgentPresentation } from '../../lib/goal-agent-selection'
import { originalSessionNameMetadata } from '../../lib/session-name-metadata'
import { agentDisplayName } from '../../lib/workbench-tabs'
import { useAppStore } from '../../store'
import { SelectionField } from '../SelectionField'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { useSettingDraftRecord } from './use-setting-draft'
import './goal-workflows-settings.css'

const edit = (value: ResolvedGoalWorkflowPreferences) =>
  ({ ...value, maxConcurrent: String(value.maxConcurrent), maxAttempts: String(value.maxAttempts) })
type WorkflowDraft = ReturnType<typeof edit>
function reapplyWorkflow(edited: WorkflowDraft, original: WorkflowDraft, latest: WorkflowDraft) {
  const { reviewerHostId, reviewerRuntimeId, reviewerSessionId } =
    edited.reviewerHostId !== original.reviewerHostId || edited.reviewerRuntimeId !== original.reviewerRuntimeId ||
    edited.reviewerSessionId !== original.reviewerSessionId ? edited : latest
  return {
    reviewerHostId, reviewerRuntimeId, reviewerSessionId,
    template: edited.template === original.template ? latest.template : edited.template,
    maxConcurrent: edited.maxConcurrent === original.maxConcurrent ? latest.maxConcurrent : edited.maxConcurrent,
    maxAttempts: edited.maxAttempts === original.maxAttempts ? latest.maxAttempts : edited.maxAttempts
  }
}

function workflowSummary(value: WorkflowDraft) {
  const reviewer = value.reviewerRuntimeId || value.reviewerSessionId
    ? [value.reviewerHostId, value.reviewerRuntimeId, value.reviewerSessionId].join(' / ') : 'Manual review'
  return `${GOAL_WORKFLOW_TEMPLATES[value.template].title} · ${reviewer} · ${value.maxConcurrent} concurrent · ${value.maxAttempts} new attempts`
}

const count = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined
const setting = (draft: WorkflowDraft, maxConcurrent: number, maxAttempts: number): ResolvedGoalWorkflowPreferences =>
  ({ ...draft, maxConcurrent, maxAttempts })

// Read on entry and on disclosure. Never subscribe a retained Settings pane to terminal activity.
function reviewerChoices(hosts: AppConfig['hosts']) {
  const { sessions, hostTransports, agentNames, sessionNameMetadata } = useAppStore.getState()
  const devices = new Map(hosts.map(host => [host.id, host]))
  const groups = new Map<string, Extract<typeof sessions[number], { kind: 'agent' }>[]>()
  for (const session of sessions) {
    if (session.kind !== 'agent' || session.hostId !== session.control.hostId || !devices.has(session.hostId)) continue
    const key = JSON.stringify([session.hostId, session.control.agentSessionId])
    const group = groups.get(key)
    if (group) group.push(session)
    else groups.set(key, [session])
  }
  return [...groups].flatMap(([value, group]) => {
    const session = goalAgentPresentation(group)
    if (!session) return []
    const { hostId, agentSessionId, run } = session.control
    const host = devices.get(hostId)!
    const runtime = hostTransports?.[hostId]?.runtimeId
    const pinned = host.kind === 'ssh' ? host.runtimeId : undefined
    const label = agentDisplayName({ userName: agentNames[session.id],
      promptTitle: originalSessionNameMetadata(sessionNameMetadata, session.control)?.promptTitle,
      fallbackLabel: session.label, providerLabel: session.providerId })
    return [{ value, label, hostId, agentSessionId, runId: run.runId, runtimeId: pinned ?? runtime,
      description: `${host.label} · ${agentSessionId}`, device: host.label }]
  }).sort((a, b) => a.label.localeCompare(b.label) || a.description.localeCompare(b.description))
}

function useReviewerPicker({ hosts, value, patch }: {
  hosts: AppConfig['hosts']; value: WorkflowDraft; patch(fields: Partial<WorkflowDraft>): void
}) {
  const [choices, setChoices] = useState(() => reviewerChoices(hosts))
  const [verified, setVerified] = useState<{ value: string; runId: string; runtimeId: string }>()
  const [status, setStatus] = useState('')
  const [checking, setChecking] = useState('')
  const generation = useRef(0)
  // A late identity read must neither overwrite a newer reviewer nor roll back unrelated edits.
  const latest = useRef({ hosts, patch })
  useLayoutEffect(() => { latest.current = { hosts, patch } })
  useLayoutEffect(() => {
    setStatus('')
    setChecking('')
    return () => { generation.current++ }
  }, [value.reviewerHostId, value.reviewerRuntimeId, value.reviewerSessionId])
  const hasIds = Boolean(value.reviewerSessionId || value.reviewerRuntimeId)
  const selected = choices.find(item => item.hostId === value.reviewerHostId &&
    item.agentSessionId === value.reviewerSessionId && (item.runtimeId ??
      (verified?.value === item.value && verified.runId === item.runId ? verified.runtimeId : undefined)) === value.reviewerRuntimeId)
  const hostLabel = hosts.find(host => host.id === value.reviewerHostId)?.label ?? value.reviewerHostId

  async function choose(key: string) {
    const request = ++generation.current
    if (key === 'manual') {
      patch({ reviewerHostId: 'local', reviewerSessionId: '', reviewerRuntimeId: '' })
      return
    }
    const choice = choices.find(item => item.value === key)
    if (!choice) return
    const { hostId, agentSessionId, runtimeId, runId } = choice
    setChecking(`Checking ${choice.label} on ${choice.device}…`)
    try {
      // The creation receipt has the canonical Session and Run but no semantic Runtime.
      // Fence this one selected Session on both sides with the same Core owner.
      const { owner } = await api.sessions.owner(hostId, runtimeId)
      if (request !== generation.current) return
      const session = await api.sessions.creation(hostId, agentSessionId)
      if (request !== generation.current) return
      const current = await api.sessions.owner(hostId, owner.runtimeId)
      if (request !== generation.current) return
      if (session.kind !== 'agent' || session.hostId !== hostId || session.agentSessionId !== agentSessionId ||
          session.run.runId !== runId || !isGoalWorkflowAddressPart(owner.runtimeId) ||
          (runtimeId && runtimeId !== owner.runtimeId) || current.owner.runtimeId !== owner.runtimeId ||
          current.owner.ownerInstanceId !== owner.ownerInstanceId ||
          !configValuesEqual(hosts.find(host => host.id === hostId), latest.current.hosts.find(host => host.id === hostId))) {
        setStatus('The Agent or device changed. Your selection is unchanged. Reopen the list to refresh it.')
        return
      }
      setVerified({ value: key, runId, runtimeId: owner.runtimeId })
      latest.current.patch({ reviewerHostId: hostId, reviewerRuntimeId: owner.runtimeId, reviewerSessionId: agentSessionId })
    } catch {
      if (request === generation.current) setStatus('Could not verify this Agent. Your selection is unchanged. Choose again or enter the exact IDs.')
    } finally {
      if (request === generation.current) setChecking('')
    }
  }

  const picker = <>
    <div className="goal-workflow-row">
      <span><strong>Reviewer</strong><small>Choose a separate Agent to check each delivery.</small></span>
      <SelectionField label="Independent reviewer" searchable searchPlaceholder="Agent or device…"
        value={hasIds ? selected?.value ?? null : 'manual'}
        triggerLabel={selected ? `${selected.label} · ${selected.device}` : undefined}
        placeholder={`${value.reviewerSessionId || 'Incomplete identity'} · ${hostLabel}`}
        options={[{ value: 'manual', label: 'Manual review' }, ...choices]}
        onOpenChange={open => {
          if (open) {
            generation.current++
            setStatus('')
            setChecking('')
            setChoices(reviewerChoices(hosts))
          }
        }}
        onValueChange={key => void choose(key)} />
    </div>
    {checking || status ? <p className="settings-workflows__note" role="status">{checking || status}</p> :
      hasIds && !selected && resolveGoalWorkflowReviewer(value) ?
        <p className="settings-workflows__note">No verified match in this list. The exact reviewer IDs are retained.</p> : null}
  </>
  return { picker, checking }
}

export function GoalWorkflowsSettingsPane({ config, onSave }: {
  config: AppConfig
  onSave(value: ResolvedGoalWorkflowPreferences, expected: ResolvedGoalWorkflowPreferences): Promise<void>
}) {
  const saved = resolveGoalWorkflowPreferences(config.goals?.workflow)
  const draft = useSettingDraftRecord({ workflow: edit(saved) }, configValuesEqual), saveState = useSettingsSave()
  const value = draft.value.workflow
  const patch = (fields: Partial<WorkflowDraft>) => draft.setField('workflow', { ...value, ...fields })
  const reapplied = reapplyWorkflow(value, draft.expected.workflow, edit(saved))
  function keepMine() {
    draft.keepMine()
    draft.setField('workflow', reapplied)
  }
  const hosts = config.hosts
  const { picker, checking } = useReviewerPicker({ hosts, value, patch })
  const savedReviewer = resolveGoalWorkflowReviewer(saved)
  const reviewer = Boolean(value.reviewerRuntimeId || value.reviewerSessionId)
  const concurrent = count(value.maxConcurrent), attempts = count(value.maxAttempts)
  const reviewerInvalid = reviewer && !resolveGoalWorkflowReviewer(value)
  const blocked = checking ? 'Checking the reviewer. Reopen the list to cancel.'
    : reviewerInvalid ? 'Enter the exact Host, Runtime and Session IDs, or clear both reviewer IDs.'
    : concurrent === undefined || attempts === undefined ? 'Enter whole numbers for both limits. Use 0 for unlimited.' : undefined
  const template = GOAL_WORKFLOW_TEMPLATES[value.template]

  async function save() {
    if (blocked || concurrent === undefined || attempts === undefined) return
    const submitted = draft.beginSave()
    const baseline = submitted.expected.workflow
    submitted.finish(await saveState.run(() => onSave(setting(submitted.value.workflow, concurrent, attempts),
      setting(baseline, Number(baseline.maxConcurrent), Number(baseline.maxAttempts)))))
  }

  return <div className="settings-pane-stack goal-workflows-settings" data-settings-field="goal-workflows">
    <section className="settings-group">
      <header><span>Planning template</span><small>Saved: {GOAL_WORKFLOW_TEMPLATES[saved.template].title}</small></header>
      <label className="goal-workflow-row" data-settings-field="goal-workflow-template">
        <span><strong>Default template</strong><small>{template.description}</small></span>
        <NativeSelect aria-label="Default workflow template" value={value.template} onChange={event => patch({ template: event.target.value as GoalWorkflowTemplateId })}>
          {GOAL_WORKFLOW_TEMPLATE_IDS.map(id => <option key={id} value={id}>{GOAL_WORKFLOW_TEMPLATES[id].title}</option>)}
        </NativeSelect>
      </label>
      <p className="settings-workflows__note">Used when preparing a new plan. The Supervisor still publishes the plan in the Goal.</p>
    </section>
    <section className="settings-group" data-settings-field="goal-workflow-reviewer">
      <header><span>Independent review</span><small>{savedReviewer && saved.template !== 'off' ? 'Reviewer saved' : 'Saved: Manual review'}</small></header>
      {picker}
      <details className="goal-workflow-details"><summary>Exact reviewer IDs</summary>
        <label className="goal-workflow-row"><span><strong>Reviewer Host</strong></span>
          <NativeSelect aria-label="Reviewer Host" value={value.reviewerHostId}
            onChange={event => patch({ reviewerHostId: event.target.value, reviewerRuntimeId: '', reviewerSessionId: '' })}>
            {!hosts.some(host => host.id === value.reviewerHostId) ? <option value={value.reviewerHostId}>{value.reviewerHostId}</option> : null}
            {hosts.map(host => <option key={host.id} value={host.id}>{host.label}</option>)}
          </NativeSelect>
        </label>
        <label className="goal-workflow-row"><span><strong>Reviewer Runtime ID</strong></span>
          <TextInput className="goal-workflow-identity" aria-label="Reviewer Runtime ID" value={value.reviewerRuntimeId} placeholder="Original Runtime ID"
            onChange={event => patch({ reviewerRuntimeId: event.target.value })} aria-invalid={reviewer && !isGoalWorkflowAddressPart(value.reviewerRuntimeId)} />
        </label>
        <label className="goal-workflow-row"><span><strong>Reviewer Session ID</strong></span>
          <TextInput className="goal-workflow-identity" aria-label="Reviewer Session ID" value={value.reviewerSessionId} placeholder="Original Agent Session ID"
            onChange={event => patch({ reviewerSessionId: event.target.value })} aria-invalid={reviewer && !isGoalWorkflowAddressPart(value.reviewerSessionId)} />
        </label>
      </details>
      <p className="settings-workflows__note">{value.template === 'off' && reviewer ? 'Choose a template to enable automatic review. ' : ''}Prepared reviews stay with their original Agent.</p>
    </section>
    <section className="settings-group" data-settings-field="goal-workflow-budget">
      <header><span>Automatic dispatch limits</span><small>0 means unlimited</small></header>
      <label className="goal-workflow-row goal-workflow-row--number">
        <span><strong>Concurrent dispatches</strong><small>Maximum Ticket attempts awaiting a report in one Goal continuation.</small></span>
        <TextInput aria-label="Concurrent dispatches" inputMode="numeric" value={value.maxConcurrent} aria-invalid={concurrent === undefined}
          onChange={event => patch({ maxConcurrent: event.target.value })} />
      </label>
      <label className="goal-workflow-row goal-workflow-row--number">
        <span><strong>New attempts</strong><small>Maximum new Ticket attempts admitted in one Goal continuation.</small></span>
        <TextInput aria-label="New attempts" inputMode="numeric" value={value.maxAttempts} aria-invalid={attempts === undefined}
          onChange={event => patch({ maxAttempts: event.target.value })} />
      </label>
    </section>
    {saveState.conflict && <div className="settings-workflows__note" style={{ overflowWrap: 'anywhere' }}>
      <p>Saved: {workflowSummary(edit(saved))}</p>
      <p>Draft: {workflowSummary(value)}</p>
      <p>Keep mine reapplies only your edits. Check before saving: {workflowSummary(reapplied)}</p>
    </div>}
    <SettingsSaveBar save={saveState} dirty={draft.dirty} blocked={blocked} resolution={{ useSaved: draft.useSaved, keepMine }}
      scopeLabel="Workflow settings" label="Save workflow settings" onSave={() => void save()} />
  </div>
}
