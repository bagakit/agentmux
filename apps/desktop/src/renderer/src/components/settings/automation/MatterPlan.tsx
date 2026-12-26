import type { AutomationCommitment as Commitment, AutomationMatter as Matter, AutomationMatterPlan as Plan } from '@agentmux/core'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, TextInput, Textarea } from '@agentmux/client-ui/input'
import { localDateTime } from '../context/ContextRange'

export const stages = { open: 'To do', working: 'In progress', waiting: 'Waiting', closed: 'Closed' }
const owners = { me: 'You', mote: 'Mote', other: 'Someone else' }
const outcomes = { open: 'Open', kept: 'Kept', cancelled: 'Cancelled' }

export function moment(at: number) {
  return new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

export function PlanSummary({ plan, proposal = false }: { plan: Plan; proposal?: boolean }) {
  return <div className="matter-plan">
    <div className="matter-title">
      <h3 dir="auto">{plan.title}</h3>
      <span className="matter-stage" data-stage={plan.state}>{stages[plan.state]}</span>
    </div>
    {plan.nextStep && <p className="matter-next"><strong>Next</strong> <bdi>{plan.nextStep}</bdi></p>}
    {plan.commitments.length > 0 && <ul className="matter-promises" aria-label={proposal ? 'Suggested commitments' : 'Commitments'}>
      {plan.commitments.map(item => {
        const late = !proposal && item.state === 'open' && item.dueAt !== undefined && item.dueAt <= Date.now()
        return <li key={item.id}>
          <strong>{owners[item.owner]}</strong>
          <bdi>{item.text}</bdi>
          <span data-overdue={late}>
            {item.state !== 'open' ? outcomes[item.state] : item.dueAt === undefined ? 'No due date' : late ? 'Overdue' : 'Due'}
            {item.dueAt !== undefined && <> · <time>{moment(item.dueAt)}</time></>}
          </span>
        </li>
      })}
    </ul>}
  </div>
}

// Existing commitments must remain individually addressable, even if Main or an older draft omitted them.
export function missingCommitments(base: Matter, plan: Plan) {
  return base.plan?.commitments.filter(saved => !plan.commitments.some(item => item.id === saved.id)) ?? []
}

export function includeSaved(base: Matter, plan: Plan): Plan {
  return { ...plan, commitments: [...plan.commitments, ...missingCommitments(base, plan)] }
}

export function validateDraft(plan: Plan) {
  if (!plan.title.trim()) return 'Give this follow-up a title.'
  if (plan.commitments.length > 20) return 'Keep at most 20 commitments. Remove an unsaved item to continue.'
  if (plan.commitments.some(item => !item.text.trim())) return 'Describe each commitment or remove the empty item.'
  if (plan.commitments.some(item => /[\x00-\x1f\x7f]/u.test(item.text))) return 'Keep each commitment on one line.'
  if (plan.commitments.some(item => item.dueAt !== undefined && !(item.dueAt > 0)))
    return 'Choose a valid local due time after 1970.'
  if (plan.state === 'closed' && plan.commitments.some(item => item.state === 'open'))
    return 'Mark every commitment kept or cancelled before closing.'
}

function options(labels: Record<string, string>) {
  return Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)
}

function dueTime(input: string) {
  const value = Date.parse(input)
  return Number.isFinite(value) && localDateTime(value).startsWith(input) ? value : NaN
}

export function PlanFields({ base, plan, onChange }: { base: Matter; plan: Plan; onChange(plan: Plan): void }) {
  const write = (next: Commitment) => onChange({ ...plan, commitments: plan.commitments.map(row => row.id === next.id ? next : row) })
  return <>
    <div className="matter-heading-fields">
      <label>Title<TextInput value={plan.title} maxLength={160} onChange={e => onChange({ ...plan, title: e.target.value })} /></label>
      <label>Progress<NativeSelect value={plan.state}
        onChange={e => onChange({ ...plan, state: e.target.value as Plan['state'] })}>{options(stages)}</NativeSelect></label>
    </div>
    <label>Next step<Textarea value={plan.nextStep ?? ''} maxLength={1000} rows={2}
      onChange={e => onChange({ ...plan, nextStep: e.target.value })} /></label>
    {plan.commitments.map((item, index) => {
      const editable = !base.plan?.commitments.some(row => row.id === item.id)
      const due = item.dueAt
      return <div className="matter-promise-fields" key={item.id}>
        <div className="context-line">
          <strong>Commitment {index + 1}</strong>
          {editable && <Button aria-label={'Remove commitment ' + (index + 1)}
            onClick={() => onChange({ ...plan, commitments: plan.commitments.filter(row => row.id !== item.id) })}>Remove</Button>}
        </div>
        <label>What will be done<Textarea rows={2} value={item.text} maxLength={500}
          onChange={e => write({ ...item, text: e.target.value })} /></label>
        <div className="matter-terms">
          <label>Owner<NativeSelect value={item.owner}
            onChange={e => write({ ...item, owner: e.target.value as Commitment['owner'] })}>{options(owners)}</NativeSelect></label>
          <label>Due (local time)<TextInput type="datetime-local" step="any"
            value={due && Number.isFinite(due) && due < 253402214400000 ? localDateTime(due).slice(0, 16) : ''}
            onChange={e => {
              const { dueAt: _, ...current } = item
              write(e.target.value ? { ...current, dueAt: dueTime(e.target.value) } : current)
            }} /></label>
          <label>Outcome<NativeSelect value={item.state}
            onChange={e => write({ ...item, state: e.target.value as Commitment['state'] })}>{options(outcomes)}</NativeSelect></label>
        </div>
      </div>
    })}
    <div className="context-actions">
      <Button disabled={plan.commitments.length >= 20} onClick={() => onChange({ ...plan, commitments: [
        ...plan.commitments, { id: crypto.randomUUID(), owner: 'me', text: '', state: 'open' }
      ] })}>Add commitment</Button>
      {plan.commitments.length > 0 && <span>Due times use {Intl.DateTimeFormat().resolvedOptions().timeZone}.</span>}
    </div>
  </>
}
