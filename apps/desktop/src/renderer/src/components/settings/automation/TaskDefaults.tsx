import { ComposerTextarea, NativeSelect, TextInput } from '@agentmux/client-ui/input'
import { useId, useState } from 'react'
import { AutomationFlow } from './AutomationFlow'
import { automationCalendarTimezone, DEFAULT_AUTOMATION_PREFERENCES, resolveAutomationPreferences, validateAutomationPreferences, type AutomationDefaults, type AutomationPreferences } from '../../../../../shared/automation-preferences'
import { SettingsSaveBar, useSettingsSave } from '../SettingsSaveBar'
import { useSettingDraftRecord } from '../use-setting-draft'
import { saveConfigSlice } from '../save-config-slice'
import type { SettingsPaneProps } from '../settings-catalog'
import { readableSettingsDuration } from '../settings-duration'
import '../settings-automation.css'

const units = { progressIntervalMs: 60_000, checkInSilenceMs: 3_600_000, checkInMinIntervalMs: 3_600_000 } as const
function duration(key: keyof typeof units, value: string) {
  return /^\d+(\.\d+)?$/.test(value) ? Math.round(Number(value) * units[key]) : NaN
}

// Switching units is presentation only. Keep incomplete text while the saved contract stays in milliseconds.
function FollowUpDuration({ id, label, hours, onChange }: {
  id: string; label: string; hours: string; onChange(value: string): void
}) {
  const [minutes, setMinutes] = useState(false)
  const [entry, setEntry] = useState<{ hours: string; text: string }>()
  const numeric = /^\d+(\.\d+)?$/
  const value = minutes && entry?.hours === hours ? entry.text : minutes && numeric.test(hours) ? String(Number(hours) * 60) : hours
  return <div className="continuity-number">
    <TextInput id={id} aria-label={label} aria-describedby={id + '-hint'} inputMode="decimal" value={value} onChange={event => {
      const text = event.target.value
      const next = minutes && numeric.test(text) ? String(Number(text) / 60) : text
      setEntry(minutes ? { hours: next, text } : undefined)
      onChange(next)
    }} />
    <NativeSelect aria-label={label + ' unit'} value={minutes ? 'minutes' : 'hours'} onChange={event => setMinutes(event.target.value === 'minutes')}>
      <option value="hours">hours</option><option value="minutes">minutes</option>
    </NativeSelect>
  </div>
}

// Each page owns only the fields it displays, including their original expectations.
function useTaskDefaults<K extends keyof AutomationDefaults, Policy extends AutomationPreferences>(
  saved: Record<K, string>, parse: (values: Record<K, string>) => Policy, label: string
) {
  const draft = useSettingDraftRecord(saved), save = useSettingsSave(), id = useId()
  let issue = '', parsed: Policy | undefined
  function policyValue(value: Record<K, string>) {
    const policy = parse(value)
    validateAutomationPreferences(policy)
    return policy
  }
  try { parsed = policyValue(draft.value) } catch (error) { issue = error instanceof Error ? error.message : 'Review your task defaults.' }
  const number = (key: K & (keyof typeof units | 'checkInDailyBudget'), label: string, unit: string, hint: string) => <div className="continuity-setting-row" data-settings-field={key}>
    <label htmlFor={`${id}-${key}`}><strong>{label}</strong><small id={`${id}-${key}-hint`}>{hint}</small></label>
    {unit === 'hours' ? <FollowUpDuration id={`${id}-${key}`} label={label} hours={draft.value[key]} onChange={value => draft.setField(key, value)} />
      : <div className="continuity-number"><TextInput id={`${id}-${key}`} aria-label={label} aria-describedby={`${id}-${key}-hint`} inputMode={key === 'checkInDailyBudget' ? 'numeric' : 'decimal'}
        value={draft.value[key]} onChange={event => draft.setField(key, event.target.value)} /><span>{unit}</span></div>}
  </div>
  async function commit() {
    const submitted = draft.beginSave()
    submitted.finish(await save.run(async () => {
      await saveConfigSlice((current, defaults: AutomationPreferences) => ({ ...current, automation: { ...current.automation, ...defaults } }),
        policyValue(submitted.value), policyValue(submitted.expected))
    }))
  }
  const saveBar = <>
    {!!issue && <p className="settings-inline-error" role="alert">{issue}</p>}
    <SettingsSaveBar save={save} dirty={draft.dirty} resolution={draft} blocked={issue ? 'Review the highlighted message above.' : undefined} label={label} onSave={() => void commit()} />
  </>
  return { draft, id, number, parsed, saveBar }
}

export function ScheduleDefaultsPane({ config }: SettingsPaneProps) {
  const saved = resolveAutomationPreferences(config.automation)
  const { draft, id, parsed, saveBar } = useTaskDefaults({ calendarTimezone: saved.calendarTimezone }, value => value, 'Save timezone')
  return <div className="settings-pane-stack continuity-settings automation-defaults">
    <section className="settings-group"><header><span>Default timezone for new schedules</span><small>Saved: {saved.calendarTimezone || 'System timezone'}</small></header>
      <div className="continuity-setting-row" data-settings-field="calendarTimezone"><label htmlFor={`${id}-timezone`}><strong>Default arrangement timezone</strong><small id={`${id}-timezone-hint`}>Blank uses the system timezone when a new form opens. Or enter an IANA name, such as Asia/Shanghai.</small></label>
        <TextInput id={`${id}-timezone`} aria-label="Default arrangement timezone" aria-describedby={`${id}-timezone-hint`} placeholder="System timezone" value={draft.value.calendarTimezone} onChange={event => draft.setField('calendarTimezone', event.target.value)} /></div>
      {parsed && <p className="continuity-hint" aria-live="polite">New form preview · <strong>{automationCalendarTimezone(resolveAutomationPreferences(parsed))}</strong></p>}
    </section>
    <p className="automation-save-scope">Existing schedules and open drafts keep their timezone.</p>
    {saveBar}
    <section className="settings-group">
      <header><span>Where to manage schedules</span></header>
      <p className="continuity-hint">For an Agent, open Progress in its Session. For a Mote, open its Calendar.</p>
    </section>
  </div>
}

export function ProgressDefaultsPane({ config }: SettingsPaneProps) {
  const saved = resolveAutomationPreferences(config.automation)
  const { draft, id, number, parsed, saveBar } = useTaskDefaults({
    progressIntervalMs: String(saved.progressIntervalMs / units.progressIntervalMs), progressPrompt: saved.progressPrompt
  }, value => ({ progressIntervalMs: duration('progressIntervalMs', value.progressIntervalMs), progressPrompt: value.progressPrompt }), 'Save progress defaults')
  return <div className="settings-pane-stack continuity-settings automation-defaults">
    <section className="settings-group"><header><span>New progress tasks</span><small>Saved: {saved.progressIntervalMs / 60_000} minutes</small></header>
      {number('progressIntervalMs', 'Default progress interval', 'minutes', 'Built-in default: 30 minutes. At least one minute.')}
      {parsed && <AutomationFlow label="New progress task preview" steps={[
        ['New task', 'Review the defaults'],
        ['Repeat interval', readableSettingsDuration(parsed.progressIntervalMs)],
        ['Instruction', parsed.progressPrompt.trim() ? 'Custom prompt' : 'Starts blank']
      ]} />}
      <details className="continuity-disclosure automation-prompt-disclosure" data-settings-field="progressPrompt">
        <summary><span>Default progress prompt<small>{draft.value.progressPrompt.trim() ? 'Custom instruction for new progress tasks' : 'Optional · starts blank'}</small></span></summary>
        <div className="automation-defaults-prompt">
          <p id={`${id}-prompt-hint`} className="continuity-hint">Review this instruction when creating each task.</p>
          <ComposerTextarea variant="compact" syntax="markdown" id={`${id}-prompt`} aria-label="Default progress prompt" aria-describedby={`${id}-prompt-hint`} value={draft.value.progressPrompt} onValueChange={value => draft.setField('progressPrompt', value)} />
        </div>
      </details>
    </section>
    <p className="automation-save-scope">Saves progress defaults for new tasks. Existing tasks and open drafts keep their settings. Saving sends no message.</p>
    {saveBar}
  </div>
}

// Show validated wall-clock times in one schedule day, including intervals that cross midnight.
function QuietClock({ start, end }: { start: string; end: string }) {
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
  const from = minutes(start), to = minutes(end)
  const day = 24 * 60
  const segment = (left: number, right: number) => <span style={{ left: `${left / day * 100}%`, width: `${(right - left) / day * 100}%` }} />
  return <figure className="automation-quiet-clock">
    <figcaption>Quiet period · {start}–{end}{from > to && ' next day'}</figcaption>
    <div className="automation-quiet-clock__track" aria-hidden="true">
      {from < to ? segment(from, to) : <>{segment(0, to)}{segment(from, day)}</>}
    </div>
    <div className="automation-quiet-clock__ticks" aria-hidden="true">{[0, 6, 12, 18, 24].map(hour => <span key={hour}>{String(hour).padStart(2, '0')}:00</span>)}</div>
  </figure>
}

export function CheckInDefaultsPane({ config }: SettingsPaneProps) {
  const saved = resolveAutomationPreferences(config.automation)
  const { draft, id, number, parsed, saveBar } = useTaskDefaults({
    checkInQuietStart: saved.checkInQuietStart, checkInQuietEnd: saved.checkInQuietEnd,
    checkInSilenceMs: String(saved.checkInSilenceMs / units.checkInSilenceMs),
    checkInMinIntervalMs: String(saved.checkInMinIntervalMs / units.checkInMinIntervalMs),
    checkInDailyBudget: String(saved.checkInDailyBudget)
  }, value => ({
    ...value, checkInSilenceMs: duration('checkInSilenceMs', value.checkInSilenceMs),
    checkInMinIntervalMs: duration('checkInMinIntervalMs', value.checkInMinIntervalMs),
    checkInDailyBudget: /^\d+$/.test(value.checkInDailyBudget) ? Number(value.checkInDailyBudget) : NaN
  }), 'Save check-in defaults')
  return <div className="settings-pane-stack continuity-settings automation-defaults">
    <section className="settings-group" data-automation-quiet-defaults>
      <header><span>Quiet hours</span><small>Saved: {saved.checkInQuietStart}–{saved.checkInQuietEnd}</small></header>
      <p className="continuity-hint">Used only when you enable quiet follow-up on a new arrangement. Quiet hours use that arrangement’s timezone.</p>
      {(['checkInQuietStart', 'checkInQuietEnd'] as const).map(key => <div className="continuity-setting-row" data-settings-field={key} key={key}><label htmlFor={`${id}-${key}`}><strong>{key === 'checkInQuietStart' ? 'Quiet period starts' : 'Quiet period ends'}</strong><small id={`${id}-${key}-hint`}>Built-in default: {DEFAULT_AUTOMATION_PREFERENCES[key]}.</small></label>
        <TextInput id={`${id}-${key}`} aria-label={key === 'checkInQuietStart' ? 'Quiet period starts' : 'Quiet period ends'} type="time" aria-describedby={`${id}-${key}-hint`} value={draft.value[key]} onChange={event => draft.setField(key, event.target.value)} /></div>)}
      {parsed && <QuietClock start={parsed.checkInQuietStart} end={parsed.checkInQuietEnd} />}
    </section>
    <section className="settings-group">
      <header><span>Follow-up limits</span><small>Saved: {saved.checkInDailyBudget} per day</small></header>
      {number('checkInSilenceMs', 'Minimum silence before follow-up', 'hours', 'Built-in default: 18 hours. Choose a duration from 5 minutes to 30 days.')}
      {number('checkInMinIntervalMs', 'Minimum follow-up interval', 'hours', 'Built-in default: 20 hours. Choose a duration from 5 minutes to 30 days.')}
      {number('checkInDailyBudget', 'Daily follow-up budget', Number(draft.value.checkInDailyBudget) === 1 ? 'attempt' : 'attempts', 'Built-in default: 1 attempt per local day. Choose 1 to 3.')}
      {parsed && <aside className="automation-policy-example" aria-label="Quiet follow-up example">
        <header><strong>When a follow-up can happen</strong><small>Draft example</small></header>
        <p>All conditions must hold at the scheduled check.</p>
        <dl>
          <div><dt>Silence</dt><dd>At least <strong>{readableSettingsDuration(parsed.checkInSilenceMs)}</strong> since your confirmed message.</dd></div>
          <div><dt>Quiet hours</dt><dd>No question from <strong>{parsed.checkInQuietStart} to {parsed.checkInQuietEnd}</strong>, in the arrangement’s timezone.</dd></div>
          <div><dt>Attempts</dt><dd>At least <strong>{readableSettingsDuration(parsed.checkInMinIntervalMs)}</strong> apart · at most <strong>{parsed.checkInDailyBudget} {parsed.checkInDailyBudget === 1 ? 'attempt' : 'attempts'} per local day</strong>.</dd></div>
        </dl>
        <p className="continuity-hint">Another question also needs a confirmed reply from you. This example schedules and sends nothing.</p>
      </aside>}
    </section>
    <p className="automation-save-scope">Saving these defaults does not enable follow-up or change existing schedules.</p>
    {saveBar}
  </div>
}
