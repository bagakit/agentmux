import { useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { SurveyDeriveRecord, SurveyTaskAction } from '../../../shared/survey-derive-history'
import type { Workspace } from './SurveyDeriveWorkspace'

type Batch = {
  selected: Set<SurveyDeriveRecord>
  confirming?: boolean
  pending?: SurveyTaskAction
  failed?: SurveyTaskAction
  feedback?: { text: string; action: SurveyTaskAction }
}
const empty: Batch = { selected: new Set() }
const verbs = { pin: 'Pinned', unpin: 'Unpinned', archive: 'Archived', restore: 'Restored', remove: 'Removed' }
const count = (n: number) => n + (n === 1 ? ' task' : ' tasks')

// Keep unconfirmed writes with their original Profile even when the panel is hidden.
// A new index reuses unchanged records. A replacement invalidates the whole selection.
export function useTaskBatches({ scope, manage }: Workspace) {
  const [batches, setBatches] = useState(new Map<string, Batch>())
  const batch = batches.get(scope) ?? empty
  function set(next: Batch) {
    setBatches(all => new Map(all).set(scope, next))
  }
  function select(selected: Set<SurveyDeriveRecord>) {
    if (!batch.pending) set({ selected })
  }
  async function apply(action: SurveyTaskAction, target?: SurveyDeriveRecord) {
    const selected = target ? new Set([target]) : batch.selected
    if (batch.pending || !selected.size) return
    set({ selected, pending: action })
    const items = [...selected]
    const ok = await manage(items, action)
    const label = items.length === 1 ? '“' + (items[0]!.title || items[0]!.label) + '”' : count(items.length)
    set(ok ? { ...empty, feedback: { action, text: verbs[action] + ' ' + label } }
      : { selected, failed: action, confirming: action === 'remove' })
  }
  function cancel() {
    if (!batch.pending) set(batch.confirming && !batch.failed ? { selected: batch.selected } : empty)
  }
  return { batch, select, apply, cancel, confirm: () => set({ selected: batch.selected, confirming: true }) }
}

export type TaskBatches = ReturnType<typeof useTaskBatches>

const Pin = semanticIconComponent('action.pin')
const Unpin = semanticIconComponent('action.unpin')
const Archive = semanticIconComponent('action.archive')
const Restore = semanticIconComponent('action.restore')

export function TaskShortcuts({ state, record }: { state: TaskBatches; record: SurveyDeriveRecord }) {
  const pinned = record.organization === 'pinned'
  const disabled = !!state.batch.selected.size
  if (record.organization === 'archived') return <button type="button" className="survey-tab-view" disabled={disabled}
    onClick={() => { void state.apply('restore', record) }}><Restore size={13} />Restore</button>
  return <>
    <button type="button" className="survey-tab-view" disabled={disabled}
      onClick={() => { void state.apply(pinned ? 'unpin' : 'pin', record) }}>
      {pinned ? <><Unpin size={13} />Unpin</> : <><Pin size={13} />Pin</>}
    </button>
    <button type="button" className="survey-tab-view" disabled={disabled}
      title={pinned ? 'Archive and unpin' : 'Move to Archived'}
      onClick={() => { void state.apply('archive', record) }}><Archive size={13} />Archive</button>
  </>
}

export function SurveyTaskBatch({ state, available, archived, view }: {
  state: TaskBatches; available: Set<SurveyDeriveRecord>; archived: boolean; view(archive: boolean): void
}) {
  const { batch: { selected, confirming, pending, failed, feedback }, cancel, confirm, select, apply } = state
  if (pending) return <div className="survey-task-feedback" role="status">Updating {count(selected.size)}…</div>
  if (!selected.size) return feedback ? <div className="survey-task-feedback survey-task-done" role="status">
    <span title={feedback.text}>{feedback.text}</span>
    {feedback.action === 'archive' && !archived && <button type="button" className="survey-tab-view" onClick={() => view(true)}>View archived</button>}
    {feedback.action === 'restore' && archived && <button type="button" className="survey-tab-view" onClick={() => view(false)}>View active</button>}
  </div> : null
  const items = [...selected]
  if (!items.every(record => available.has(record))) return <div className="survey-task-feedback" role="alert">
    Tasks changed. Review the list and select again. <button type="button" className="survey-tab-view" onClick={() => select(new Set())}>Clear selection</button>
  </div>
  const pinned = items.filter(record => record.organization === 'pinned').length
  const all = selected.size === available.size
  function action(label: string, kind: SurveyTaskAction) {
    return <button type="button" className="survey-tab-view" data-action={kind}
      onClick={() => { void apply(kind) }}>{label}</button>
  }
  return <div className="survey-task-bulk" role="group" aria-label="Manage selected tasks">
    {failed && <div role="alert">Update unconfirmed. Check the selection and retry.</div>}
    {confirming ? <>
      <div>Remove {count(selected.size)} from Derive tasks? This can’t be undone. Original messages stay in their conversations.</div>
      <div className="survey-task-confirm">
        <button type="button" className="survey-tab-view" onClick={cancel}>Cancel</button>
        {action('Remove ' + count(selected.size), 'remove')}
      </div>
    </> : <>
      <label title="Select all saved tasks in these results">
        <input type="checkbox" aria-label="Select all matching saved tasks" checked={all}
          ref={node => { if (node) node.indeterminate = !all }}
          onChange={event => select(new Set(event.target.checked ? available : []))} />
        <span role="status">{selected.size} of {available.size} saved tasks selected</span>
      </label>
      <button type="button" className="survey-tab-view" onClick={cancel}>Cancel</button>
      <div className="survey-task-choices">
        {archived ? action('Restore', 'restore') : <>
          {pinned < selected.size && action('Pin', 'pin')}
          {pinned > 0 && action('Unpin', 'unpin')}
          {action('Archive', 'archive')}
        </>}
        <button type="button" className="survey-tab-view" onClick={confirm}>Remove…</button>
      </div>
      {pinned > 0 && <small>Archiving also unpins {count(pinned)}.</small>}
    </>}
  </div>
}
