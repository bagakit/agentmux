import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { TextInput } from '@agentmux/client-ui/input'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { surveyTaskTitle, surveyTaskTitleLimit } from '../../../shared/survey-derive-history'
import type { Task, Workspace } from './SurveyDeriveWorkspace'

const Edit = semanticIconComponent('action.edit')

type NameDraft = { scope: string; value: string; phase: 'idle' | 'saving' | 'failed' | 'invalid' }

// Rows disappear when the list is filtered. The edit stays with the original
// task until it is saved, canceled, or that task leaves this Profile.
export function useTaskNameState({ scope, local }: Workspace) {
  const [edits, update] = useState(new Map<string, NameDraft>())
  useEffect(() => {
    if (!edits.size) return
    const retired = [...edits].filter(([id, edit]) => edit.scope === scope && !local.some(task => task.id === id))
    if (retired.length) update(all => {
      const next = new Map(all)
      for (const [id] of retired) next.delete(id)
      return next
    })
  }, [scope, local, edits])
  function set(task: Task, draft?: NameDraft) {
    update(all => {
      const next = new Map(all)
      if (draft) next.set(task.id, draft)
      else next.delete(task.id)
      return next
    })
  }
  return { edits, set }
}
export const TaskNameState = createContext<ReturnType<typeof useTaskNameState> | null>(null)

export function TaskNameEditor({ work, task, saved }: { work: Workspace; task: Task; saved?(): void }) {
  const { edits, set } = useContext(TaskNameState)!
  const stored = edits.get(task.id)
  const draft = stored?.scope === task.scope ? stored : undefined
  const value = draft?.value, phase = draft?.phase
  const edit = (text: string, state: NameDraft['phase'] = 'idle') => set(task, { scope: task.scope, value: text, phase: state })
  const trigger = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const editing = value !== undefined
  const pending = phase === 'saving'
  const status = work.history.status(task.id)
  const busy = status === 'saving' || status === 'failed' && !work.savedNameConflict(task) || status === 'removing' || status === 'remove-failed'
  const fallback = task.record?.label ?? task.submission?.label ?? 'Continue draft'
  const returnFocus = useRef(false)
  const requested = useRef(false)
  useLayoutEffect(() => {
    if (editing && requested.current) { input.current?.focus(); input.current?.select() }
    else if (returnFocus.current) trigger.current?.focus({ preventScroll: true })
    returnFocus.current = false
    requested.current = false
  }, [editing])
  function close() {
    returnFocus.current = true
    set(task)
  }
  async function save() {
    if (value === undefined || pending || busy) return
    const title = surveyTaskTitle(value)
    if (title === undefined) { edit(value, 'invalid'); return }
    if (!work.savedNameConflict(task) && title === (task.title ?? '')) { close(); return }
    edit(value, 'saving')
    if (!await work.rename(task, title)) { edit(value, 'failed'); return }
    close()
    saved?.()
  }
  if (!editing) return <button type="button" ref={trigger} className="survey-icon-button survey-task-edit"
    title={busy ? 'Resolve the history update before renaming' : 'Rename task'} aria-label="Rename task"
    disabled={busy} onClick={() => { requested.current = true; edit(task.title ?? '') }}><Edit size={14} /></button>
  return <div className="survey-task-name" onKeyDown={event => {
    if (isImeOwnedKeyboardEvent(event.nativeEvent)) { event.stopPropagation(); return }
    if (event.key === 'Escape') {
      event.stopPropagation(); event.preventDefault()
      if (!pending) close()
    } else if (event.key === 'Enter' && event.target === input.current) {
      event.stopPropagation(); event.preventDefault(); void save()
    }
  }}>
    <TextInput ref={input} aria-label="Task name" autoComplete="off" spellCheck={false} value={value}
      placeholder={fallback} readOnly={pending} maxLength={surveyTaskTitleLimit}
      onChange={event => edit(event.currentTarget.value)} />
    {phase === 'invalid' && <span role="alert">Use one line, up to {surveyTaskTitleLimit} characters.</span>}
    {phase === 'failed' && <span role="alert">Name not saved. Check the current name and try again.</span>}
    <div>
      <small>{value.trim() ? value.length + ' / ' + surveyTaskTitleLimit : 'Blank uses the default name'}</small>
      <button type="button" className="survey-tab-view" onClick={close} disabled={pending}>Cancel</button>
      <Button type="button" variant="secondary" aria-label="Save task name" disabled={pending || busy} onClick={() => void save()}>
        {pending ? 'Saving…' : phase === 'failed' ? 'Retry' : !value.trim() && task.title ? 'Reset' : 'Save'}
      </Button>
    </div>
  </div>
}
