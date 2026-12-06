import { ComposerTextarea, Switch, TextInput } from '@agentmux/client-ui/input'
import { useId, useRef } from 'react'
import { DEFAULT_GOAL_LOOP, GOALS_VIEW_IDS, isGoalFreshnessPreferences, isGoalLoopDefaults, resolveGoalFreshness, resolveGoalsPreferences, type GoalFreshnessPreferences, type GoalLoopDefaults, type GoalsPreferences, type ResolvedGoalsPreferences } from '@agentmux/host/goals-preferences'
import { GoalLoopIcon } from '../GoalLoopPresentation'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { useSettingDraft, useSettingDraftRecord } from './use-setting-draft'
import { GoalsIntroduction } from './SettingsConceptIntro'
import type { AppConfig } from '../../../../shared/contracts'
import { useGoalsPrompts } from './GoalsPromptDrafts'
import { GoalsCommonActionsSettings } from './GoalsCommonActionsSettings'
import '../../styles/settings-workflows.css'

const freshnessFields = [
  ['agingDays', 'Aging after'],
  ['staleDays', 'Stale after'],
  ['historyDays', 'Move finished to history after'],
  ['daysPerDoubling', 'Extra days per doubling of Tickets'],
] as const

function FreshnessSettings({ preferences, onSave }: {
  preferences?: GoalFreshnessPreferences | undefined
  onSave(value: GoalFreshnessPreferences, expected: GoalFreshnessPreferences): Promise<void>
}) {
  const draft = useSettingDraftRecord(resolveGoalFreshness(preferences))
  const save = useSettingsSave()
  const valid = isGoalFreshnessPreferences(draft.value)
  async function submit() {
    if (!valid) return
    const submitted = draft.beginSave()
    submitted.finish(await save.run(() => onSave(submitted.value, submitted.expected)))
  }
  return <section className="settings-group" data-settings-field="goal-freshness">
    <header><span>Goal freshness</span><small>Days</small></header>
    <p className="settings-workflows__note">Older active goals stay visible. Closed, accepted and finished, or cancelled goals move to History after their retention period.</p>
    <div className="settings-goals-freshness">
      {freshnessFields.map(([field, label]) => <label key={field}>{label}
        <input type="number" aria-label={label} min={field === 'daysPerDoubling' ? 0 : 1} max={3650} step={1}
          value={Number.isNaN(draft.value[field]) ? '' : draft.value[field]} onChange={event => draft.setField(field, event.currentTarget.valueAsNumber)} />
      </label>)}
    </div>
    <p className="settings-workflows__note">Use 0 extra days for fixed thresholds. With 2 extra days, a four-Ticket Goal gets 4 more days at every threshold.</p>
    <SettingsSaveBar save={save} dirty={draft.dirty} resolution={draft} scopeLabel="Goal freshness" label="Save freshness"
      blocked={valid ? undefined : 'Use whole days up to 3,650. Aging must be at least one day and earlier than stale; history must retain at least one day.'} onSave={() => void submit()} />
  </section>
}

function LoopDefaultsSettings({ preferences, onSave }: { preferences?: GoalLoopDefaults | undefined; onSave(value: GoalLoopDefaults, expected: GoalLoopDefaults): Promise<void> }) {
  const draft = useSettingDraftRecord(preferences ?? DEFAULT_GOAL_LOOP), save = useSettingsSave()
  const valid = isGoalLoopDefaults(draft.value)
  async function submit() {
    if (!valid) return
    const submitted = draft.beginSave()
    submitted.finish(await save.run(() => onSave(submitted.value, submitted.expected)))
  }
  return <section className="settings-group" data-settings-field="goal-loop">
    <header><span className="goal-loop-mark"><GoalLoopIcon size={16} aria-hidden="true" />Goal Loop defaults</span></header>
    <p className="settings-workflows__note">Applies when a new Goal Loop is enabled.</p>
    <div className="goal-loop-fields">
      <label>Minutes between checks<TextInput type="number" min="1" value={Number.isNaN(draft.value.intervalMs) ? '' : draft.value.intervalMs / 60_000}
        onChange={event => draft.setField('intervalMs', event.currentTarget.valueAsNumber * 60_000)} /></label>
      <label>Additional instruction<ComposerTextarea syntax="markdown" value={draft.value.instruction} onValueChange={value => draft.setField('instruction', value)} /></label>
    </div>
    <SettingsSaveBar save={save} dirty={draft.dirty} resolution={draft} scopeLabel="Loop defaults" label="Save Loop defaults" blocked={valid ? undefined : 'Enter a positive interval.'} onSave={() => void submit()} />
  </section>
}

export function GoalsSettingsPane({ config, preferences, onSave, onSaveFreshness, onSaveLoopDefaults, onOpenPrompts }: {
  config: AppConfig
  preferences?: GoalsPreferences | undefined
  onSave(preferences: ResolvedGoalsPreferences, expectedPreferences: ResolvedGoalsPreferences): Promise<void>
  onSaveFreshness(value: GoalFreshnessPreferences, expected: GoalFreshnessPreferences): Promise<void>
  onSaveLoopDefaults(value: GoalLoopDefaults, expected: GoalLoopDefaults): Promise<void>
  onOpenPrompts(): void
}) {
  const owner = useGoalsPrompts(), disclosure = useRef<HTMLDetailsElement>(null)
  const saveState = useSettingsSave()
  const savedView = resolveGoalsPreferences(preferences)
  const view = useSettingDraft(savedView.defaultView), finished = useSettingDraft(savedView.showFinished), viewGroup = useId()
  const supervisor = useSettingDraft(savedView.requesterAsSupervisor)
  async function save(): Promise<void> {
    const submittedView = view.beginSave(), submittedFinished = finished.beginSave()
    const submittedSupervisor = supervisor.beginSave()
    const committed = await saveState.run(() => onSave({ defaultView: submittedView.value, showFinished: submittedFinished.value, requesterAsSupervisor: submittedSupervisor.value },
      { defaultView: submittedView.expected, showFinished: submittedFinished.expected, requesterAsSupervisor: submittedSupervisor.expected }))
    submittedView.finish(committed); submittedFinished.finish(committed); submittedSupervisor.finish(committed)
  }
  return <div className="settings-pane-stack settings-goals">
    <GoalsIntroduction />
    <section className="settings-group" data-settings-field="starting-view">
      <header><span>Starting view</span><small>Saved: {savedView.defaultView === 'board' ? 'Board' : 'List'}</small></header>
      <p className="settings-workflows__note">Used when you open a new Goals view. You can still switch views while working.</p>
      <fieldset className="settings-goals-view"><legend>Default Goals view</legend>
        {GOALS_VIEW_IDS.map(choice => <label key={choice} data-selected={view.value === choice}>
          <input type="radio" name={viewGroup} checked={view.value === choice} onChange={() => view.setValue(choice)} />
          <span className="settings-goals-view__preview" aria-hidden="true" data-view={choice}>
            {choice === 'list'
              ? [0, 1, 2].map(item => <span key={item}><i /><b /></span>)
              : [2, 1, 2].map((cards, column) => <span key={column}><b />{Array.from({ length: cards }, (_, card) => <i key={card} />)}</span>)}
          </span>
          <span>{choice === 'list' ? 'List' : 'Board'}</span>
        </label>)}
      </fieldset>
      <label className="browser-automation-toggle" data-settings-field="finished-goals"><Switch checked={finished.value} onChange={event => finished.setValue(event.target.checked)} aria-label="Expand history by default" />
        <span><strong>Expand history by default</strong><small>Open the Goals view with the first page of older finished goals already visible.</small></span>
      </label>
    </section>
    <section className="settings-group" data-settings-field="goal-supervisor">
      <header><span>Supervisor for new goals</span><small>Saved: {savedView.requesterAsSupervisor ? 'Requester' : 'Choose manually'}</small></header>
      <label className="browser-automation-toggle"><Switch checked={supervisor.value} onChange={event => supervisor.setValue(event.target.checked)} aria-label="Use the requesting Agent as Supervisor" />
        <span><strong>Use the requesting Agent as Supervisor</strong><small>The original Agent or PMO becomes Supervisor, assignee and related Session for a new goal. Continue starts separately.</small></span>
      </label>
      <p className="settings-workflows__note">Existing goals and your manual choices stay as saved. Without a confirmed source, choose a Supervisor in the goal.</p>
    </section>
    <SettingsSaveBar scopeLabel="Goals preferences" label="Save Goals preferences" save={saveState} dirty={view.dirty || finished.dirty || supervisor.dirty} resolution={{ useSaved: () => { for (const field of [view, finished, supervisor]) field.useSaved() }, keepMine: () => { for (const field of [view, finished, supervisor]) field.keepMine() } }} onSave={() => void save()} />
    <GoalsCommonActionsSettings config={config} prompts={Object.values(owner.resource.value)} directory={owner.common} saving={owner.saveState.saving || owner.resource.saving} disclosureRef={disclosure}
      onItemsChange={owner.changeItems} onCollapsedChange={value => owner.directory.setField('collapsed', value === (owner.directory.expected.collapsed ?? false) ? owner.directory.expected.collapsed : value)}
      onAdd={() => { owner.addCommon(); onOpenPrompts() }} onEdit={id => { owner.requestEdit(id); onOpenPrompts() }} />
    <div className="settings-goals-actions__save">
      <p>Saves these shortcuts and their edited instructions. Other prompt drafts and all library deletions stay in Prompts.</p>
      {owner.commonProblems.length ? <div className="prompt-validation" role="status">
        {owner.commonProblems.map(problem => {
          const prompt = owner.resource.value[problem.id]!
          return <button type="button" key={problem.id + problem.message} onClick={() => {
            owner.requestEdit(problem.id, problem.field)
            onOpenPrompts()
          }}>{prompt.label || prompt.keyword || 'New prompt'} · {prompt.id} · {problem.field} — {problem.message}</button>
        })}
      </div> : null}
      <SettingsSaveBar save={owner.saveState} dirty={owner.commonDirty} resolution={owner.commonResolution} scopeLabel="Common actions" label="Save common actions"
        blocked={owner.commonProblems.length ? 'Referenced prompts need attention. Open their instruction to edit.' : undefined} onSave={() => void owner.saveCommon()} />
    </div>
    <FreshnessSettings preferences={preferences?.freshness} onSave={onSaveFreshness} />
    <LoopDefaultsSettings preferences={preferences?.loop} onSave={onSaveLoopDefaults} />
  </div>
}
