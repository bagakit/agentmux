import { Switch } from '@agentmux/client-ui/input'
import { useId, useRef } from 'react'
import { GOALS_VIEW_IDS, isGoalFreshnessPreferences, resolveGoalFreshness, resolveGoalsPreferences, type GoalFreshnessPreferences, type GoalsPreferences, type ResolvedGoalsPreferences } from '@agentmux/host/goals-preferences'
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

export function GoalsSettingsPane({ config, preferences, onSave, onSaveFreshness, onOpenPrompts }: {
  config: AppConfig
  preferences?: GoalsPreferences | undefined
  onSave(preferences: ResolvedGoalsPreferences, expectedPreferences: ResolvedGoalsPreferences): Promise<void>
  onSaveFreshness(value: GoalFreshnessPreferences, expected: GoalFreshnessPreferences): Promise<void>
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
    <GoalsCommonActionsSettings config={config} prompts={Object.values(owner.resource.value)} directory={owner.common} saving={owner.saveState.saving || owner.resource.saving} disclosureRef={disclosure}
      onItemsChange={owner.changeItems} onCollapsedChange={value => owner.directory.setField('collapsed', value === (owner.directory.expected.collapsed ?? false) ? owner.directory.expected.collapsed : value)}
      onAdd={() => { owner.addCommon(); onOpenPrompts() }} onEdit={id => { owner.requestEdit(id); onOpenPrompts() }} />
    <div className="settings-goals-actions__save">
      <p>Saves these shortcuts and their edited instructions. Other prompt drafts and all library deletions stay in Prompts.</p>
      {owner.commonProblems.length ? <p className="settings-inline-error">{owner.commonProblems.map(problem => problem.message).join(' ')}</p> : null}
      <SettingsSaveBar save={owner.saveState} dirty={owner.commonDirty} resolution={owner.commonResolution} label="Save common actions"
        blocked={owner.commonProblems.length ? 'Referenced prompts need attention. Open their instruction to edit.' : undefined} onSave={() => void owner.saveCommon()} />
    </div>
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
    <FreshnessSettings preferences={preferences?.freshness} onSave={onSaveFreshness} />
  </div>
}
