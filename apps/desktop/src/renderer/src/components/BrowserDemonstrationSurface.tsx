import { type MouseEvent, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { BrowserDemonstrationDraft, BrowserDemonstrationHistory, BrowserDemonstrationReference } from '../../../shared/browser-demonstration'
import type { BrowserDemonstrationSuggestion as Suggestion } from '../../../shared/browser-demonstration-semantics'
import { api } from '../lib/api'
import { BrowserDemonstrationSuggestion } from './BrowserDemonstrationSuggestion'

const ThemeActionRecordIcon = semanticIconComponent('action.record')
const ThemeStatusWarningIcon = semanticIconComponent('status.warning')
const ThemeActionStopIcon = semanticIconComponent('action.stop')


type Props = {
  draft: BrowserDemonstrationDraft | null
  suggestions?: Suggestion[] | undefined
  warning?: string
  busy?: boolean
  collapseSteps?: boolean
  onStart: (event: MouseEvent<HTMLButtonElement>) => void
  onStop: (event: MouseEvent<HTMLButtonElement>) => void
}

/** Draft review lives in the Browser's existing details surface; it never runs recorded actions. */
export function BrowserDemonstrationSurface({ draft, suggestions, warning, busy = false, collapseSteps = false, onStart, onStop }: Props) {
  const recording = draft?.status === 'recording'
  if (!draft) return <section className="browser-demonstration-entry" aria-label="Human demonstration draft">
    <button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy}
      aria-label="Start recording demonstration" onClick={onStart}><ThemeActionRecordIcon size={11} aria-hidden="true" />Record demonstration</button>
    <RecordingHistory />
    {warning ? <p className="browser-rsi-timeline__warning" role="status"><ThemeStatusWarningIcon size={12} aria-hidden="true" />{warning}</p> : null}
  </section>
  return <section className="browser-rsi-replay" aria-label="Human demonstration draft" data-demonstration-id={draft?.id}>
    <header className="browser-rsi-replay__header">
      <strong>Demonstration</strong>
      <button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy}
        aria-label={recording ? 'Stop recording demonstration' : 'Start recording demonstration'}
        onClick={recording ? onStop : onStart}>
        {recording ? <ThemeActionStopIcon size={11} aria-hidden="true" /> : <ThemeActionRecordIcon size={11} aria-hidden="true" />}
        {recording ? 'Stop' : 'Record'}
      </button>
    </header>
    <p className="browser-rsi-replay__origin" role="status">
      {recording ? 'Recording human input · main document' : draft?.status === 'interrupted' ? 'Interrupted · review before recording again' : draft ? 'Draft saved for review' : 'Record a demonstration to create a reviewable draft'}
    </p>
    {warning || draft?.warning ? <p className="browser-rsi-timeline__warning" role="status"><ThemeStatusWarningIcon size={12} aria-hidden="true" />{warning ?? draft?.warning}</p> : null}
    <RecordedSteps draft={draft} suggestions={suggestions} open={recording || !collapseSteps} />
    <RecordingHistory />
  </section>
}

function RecordedSteps({ draft, suggestions, open }: { draft: BrowserDemonstrationDraft; suggestions?: Suggestion[] | undefined; open: boolean }) {
  return <details className="browser-demonstration__steps" open={open}>
      <summary aria-label="Recorded demonstration steps">{draft.steps.length} recorded {draft.steps.length === 1 ? 'step' : 'steps'}</summary>
      <ol className="browser-rsi-replay__steps">
      {draft.steps.length === 0 ? <li className="browser-rsi-timeline__empty">No demonstrated steps yet</li> : draft.steps.map(step => <li key={step.id} className="browser-rsi-replay__step" data-sequence={step.sequence}>
        <span className="browser-rsi-replay__step-number">{step.sequence}</span>
        <span className="browser-rsi-replay__step-copy"><strong>{step.method === 'fillInput' ? 'Fill' : step.method === 'gotoUrl' ? 'Navigate' : 'Click'}</strong>
          <span>{step.target?.name ?? (step.method === 'gotoUrl' ? step.url : 'Target needs location')}</span>
          {step.inputKey ? <small>Parameter: {step.inputKey} · value not recorded</small> : null}
          <BrowserDemonstrationSuggestion suggestion={suggestions?.find(item => item.stepId === step.id)} />
          {step.blockedReason ? <small className="browser-rsi-replay__blocked">{step.blockedReason}</small> : null}
        </span>
      </li>)}
      </ol>
    </details>
}

function reference({ id, browserId, revision }: BrowserDemonstrationReference): BrowserDemonstrationReference {
  return { id, browserId, revision }
}

/** Inspect only on demand. History never selects a recording for task creation or execution. */
function RecordingHistory() {
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState<BrowserDemonstrationHistory>()
  const [selected, setSelected] = useState<BrowserDemonstrationDraft>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  async function read() {
    setSelected(undefined)
    setHistory(await api.browser.listDemonstrations())
  }
  async function run(action: () => Promise<void>) {
    setError(undefined)
    setBusy(true)
    try { await action() }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Recording history could not be updated. Refresh to check the original draft.') }
    finally { setBusy(false) }
  }
  const warning = error || history?.warning || selected?.warning
  return <>
    <button type="button" className="browser-rsi-button browser-rsi-button--quiet" aria-expanded={open}
      disabled={busy} onClick={() => {
        setOpen(!open)
        if (!open) void run(read)
      }}>Recording history</button>
    {open ? <section className="browser-rsi-history" aria-label="Recording history" aria-busy={busy}>
      <header className="browser-rsi-replay__header">
        <button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy}
          onClick={() => void run(read)}>{selected ? 'All recordings' : 'Refresh history'}</button>
        {selected && selected.status !== 'recording' ? <button type="button" className="browser-rsi-button browser-rsi-button--quiet"
          disabled={busy} onClick={() => void run(async () => {
            if (await api.browser.discardDemonstration(reference(selected))) {
              setHistory(undefined)
              await read()
            }
          })}>Remove draft…</button> : null}
      </header>
      {warning ? <p className="browser-rsi-history__error" role="status">{warning}</p> : null}
      {selected ? <>
        <div className="browser-operation-menu__identity">
          <strong>{new Date(selected.startedAt).toLocaleString()} · {selected.status}</strong>
          <small>Recording {selected.id} · Browser {selected.browserId}</small>
        </div>
        <RecordedSteps draft={selected} open />
      </> : history?.drafts.length ? <ol className="browser-rsi-history__list">
        {history.drafts.map(row => <li key={row.id}>
          <button type="button" className="browser-rsi-history__item" disabled={busy}
            onClick={() => void run(async () => setSelected(await api.browser.inspectDemonstration(reference(row))))}>
            <span className="browser-rsi-history__item-icon"><ThemeActionRecordIcon size={12} aria-hidden="true" /></span>
            <span className="browser-rsi-history__item-copy">
              <strong>{new Date(row.startedAt).toLocaleString()} · {row.status}</strong>
              <small>Recording {row.id} · Browser {row.browserId}</small>
            </span>
            <small>{row.stepCount} {row.stepCount === 1 ? 'step' : 'steps'}</small>
          </button>
        </li>)}
      </ol> : history && !busy && !warning ? <p className="browser-rsi-history__empty">No saved recordings</p> : null}
    </section> : null}
  </>
}
