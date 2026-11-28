import { semanticIconComponent, type SemanticIconId } from '@agentmux/client-ui/icons'
import { ComposerTextarea, Switch, TextInput } from '@agentmux/client-ui/input'
import {
  AGENT_BUILT_IN_DERIVED_ACTIONS, AGENT_DERIVED_ACTION_LIMITS, agentDeriveHandoffChoices, allowsAgentDerivedExecutor, parseAgentDerivedActionFields, resolveAgentDerivedActions, supportsAgentDerivedActionSources,
  type AgentBuiltInDerivedActionId, type AgentDerivedAction, type AgentDerivedActionsConfig, type AgentDerivedActionSourceCount
} from '@agentmux/core/agent-derived-actions'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { AppConfig } from '../../../../shared/contracts'
import { configValuesEqual } from '../../../../shared/config-edit'
import { configuredExecutors, executorsForHost, type ExecutorChoice } from '../../lib/executors'
import { FOCUS_GROUP_TASKS, focusGroupTaskPrompt } from '../../lib/focus-group-task'
import { AgentExecutorPicker } from '../AgentExecutorPicker'
import { DERIVE_OFFICIAL_ICONS, DeriveActionLabel, deriveTriggerProps, DeriveHeading, DeriveInstruction, DerivePanel } from '../DerivePanel'
import { LiquidSelectionSurface } from '../LiquidSelectionSurface'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { useResourceDrafts } from './use-resource-drafts'
import { useSettingDraftRecord } from './use-setting-draft'
import { useSettingsDetailHeading } from './use-settings-detail-heading'
import { useSettingsLibraryView } from './use-settings-library-view'
import { useAppStore } from '../../store'
import '../../styles/settings-prompts.css'
import './settings-derived-actions.css'

const TakeOverIcon = semanticIconComponent(DERIVE_OFFICIAL_ICONS['take-over'])
const ForkIcon = semanticIconComponent(DERIVE_OFFICIAL_ICONS.fork)
const PassOnIcon = semanticIconComponent(DERIVE_OFFICIAL_ICONS['pass-on-experience'])
const DerivedIcon = semanticIconComponent('action.derived-action')
const AddIcon = semanticIconComponent('action.create')
const RemoveIcon = semanticIconComponent('action.remove')
const CancelIcon = semanticIconComponent('action.cancel')
const BackIcon = semanticIconComponent('navigation.back')
const SelectedIcon = semanticIconComponent('status.selected')

const OFFICIAL_ICONS = { 'take-over': TakeOverIcon, fork: ForkIcon, 'pass-on-experience': PassOnIcon } as const
/** What starting each official action asks for. Behavior stays with each action's own owner. */
const OFFICIAL_FACTS: Record<AgentBuiltInDerivedActionId, readonly [string, string][]> = {
  'take-over': [['You choose', 'Which Agent continues; where it opens only when the original has no single location'], ['It reads', 'The original conversation, records and diagnostics'], ['Also offered', 'After a Session cannot resume, even when hidden here']],
  fork: [['You choose', 'A new Tab or a split beside the original'], ['Needs', 'A Provider that can fork its current conversation'], ['Keeps', 'The same Provider, folder and full conversation']],
  'pass-on-experience': [['You choose', 'The Agent that drafts it and the Mote or Topic that learns'], ['You review', 'The draft before anything is learned'], ['Keeps', 'The original Session and its work unchanged']]
}
const BASES = [
  { value: 'new-agent', label: 'An Agent reads the selected work', detail: 'Choose one destination Agent. It receives your instruction and the references it needs.' },
  { value: 'fork', label: 'Fork the current conversation', detail: 'The same Provider continues a copy of the conversation and receives this instruction first.' }
] as const
const SOURCE_COUNTS: readonly { value: AgentDerivedActionSourceCount; label: string }[] = [
  { value: 'single', label: 'One Agent' },
  { value: 'multiple', label: 'Multiple Agents' },
  { value: 'both', label: 'One or multiple Agents' }
]
/** Unsaved examples; saving makes them ordinary actions the user owns. */
const STARTING_POINTS = [
  { label: 'Review this work', base: 'new-agent', instruction: 'Review the original Agent’s changes. Find concrete bugs and regressions, cite files and explain why each matters. Do not edit files.' },
  { label: 'Try another approach', base: 'fork', instruction: 'Set the current approach aside. Propose a different way to reach the same goal, then try it and compare the results.' },
  { label: 'Explain in plain words', base: 'new-agent', instruction: 'Read the original work and explain what was done, why, and what is left, in plain words for someone new to it.' }
] as const

type Draft = AgentDerivedAction
const nameOf = (action: Pick<Draft, 'label'>) => action.label.trim() || 'Untitled action'

function DerivedExecutorSettings({ action, config, update }: {
  action: Draft; config: AppConfig; update(patch: Partial<Draft>): void
}) {
  const inventories = useAppStore(state => state.hostExecutorInventories)
  const executors = useMemo(() => {
    const candidates = new Map<string, ExecutorChoice>(configuredExecutors(config).map(executor => [executor.id, executor]))
    for (const host of config.hosts) {
      if (host.kind !== 'ssh') continue
      for (const executor of executorsForHost(config, host.id, {}, inventories[host.id])) {
        if (!candidates.has(executor.id)) candidates.set(executor.id, executor)
      }
    }
    return candidates
  }, [config, inventories])
  const allowed = action.allowedExecutorIds
  const eligible = [...executors.values()].filter(executor => allowsAgentDerivedExecutor(action, executor.id))
  const defaultEligible = action.executorId !== undefined && eligible.some(executor => executor.id === action.executorId)
  return <fieldset className="derived-actions__agent"><legend>Executors</legend>
    <label className="derived-actions__toggle"><Switch checked={allowed === undefined}
      onChange={event => update({ allowedExecutorIds: event.target.checked ? undefined : action.executorId ? [action.executorId] : [] })} />
      <span><strong>Allow all Executors</strong><small>Use the available configurations on the destination Host.</small></span>
    </label>
    {allowed ? <div className="derived-actions__executor-scope" role="group" aria-label="Allowed Executors">
      {[...new Set([...executors.keys(), ...allowed])].map(id => <label key={id}>
        <input type="checkbox" checked={allowed.includes(id)} onChange={event => update({
          allowedExecutorIds: event.target.checked ? [...allowed, id] : allowed.filter(current => current !== id)
        })} />{executors.get(id)?.label ?? id}
        {executors.has(id) ? null : <small>Configuration unavailable</small>}
      </label>)}
    </div> : null}
    <div className="derived-actions__agent">
      <span aria-hidden="true">Default Executor</span>
      <AgentExecutorPicker presentation="field" label="Default Executor" unsetLabel="Ask each time"
        executors={eligible} selected={action.executorId ?? null} onSelect={id => update({ executorId: id || undefined })} />
    </div>
    {defaultEligible || action.skipDerivePage ? <label className="derived-actions__toggle"><Switch checked={action.skipDerivePage ?? false}
      onChange={event => update({ skipDerivePage: event.target.checked || undefined })} />
      <span><strong>Skip Derive page</strong><small>{defaultEligible
        ? 'Start with the saved default when the original source, destination and Executor are confirmed.'
        : 'The saved default is unavailable. Open Derive to review the current choices.'}</small></span>
    </label> : null}
  </fieldset>
}

type PreviewEntry = { id: string; label: string; menuLabel?: string; body: string; icon: SemanticIconId }

function SettingsDeriveMenuPreview({ current, count, config }: { current: string; count: 1 | 2; config: AgentDerivedActionsConfig }) {
  const entries: PreviewEntry[] = count === 1 ? [] : FOCUS_GROUP_TASKS.map(task => ({
    ...task, body: focusGroupTaskPrompt(task.id, 'new-agent')
  }))
  entries.push(...resolveAgentDerivedActions(config).flatMap((item): PreviewEntry[] => {
    if (item.kind === 'built-in') return count === 1 ? [{ id: item.id, label: item.label, menuLabel: item.id === 'fork' ? `${item.label}…` : item.label,
      body: item.description, icon: DERIVE_OFFICIAL_ICONS[item.id] }] : []
    const action = item.action
    if (!supportsAgentDerivedActionSources(action, count)) return []
    const label = nameOf(action)
    return [{ id: `custom:${action.id}`, label, menuLabel: count === 1 ? `${label}…` : label,
      body: action.instruction, icon: 'action.derived-action' }]
  }))
  if (!entries.length) return <p className="derived-actions__preview-empty">No actions are shown in this menu.</p>
  return <div className="derived-actions__menu-preview">
    <DeriveHeading />
    <DerivePanel label={count === 1 ? 'Single Agent menu preview' : 'Focus selection menu preview'} sampleId={current}
      entries={entries.map(entry => ({
        ...entry,
        control: <button type="button" className="tab-context-menu__item" {...deriveTriggerProps}>
          <DeriveActionLabel icon={entry.icon}>{entry.menuLabel ?? entry.label}</DeriveActionLabel>
        </button>,
        preview: () => <DeriveInstruction tabIndex={-1} role="region" data-derive-preview-focus=""
          aria-label={`Instruction · ${entry.label}`}>{entry.body}</DeriveInstruction>
      }))} />
  </div>
}
function newId(label: string, taken: Set<string>) {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 48) || 'action'
  let id = base, index = 2
  while (taken.has(id) || AGENT_BUILT_IN_DERIVED_ACTIONS.some(action => action.id === id)) id = `${base}-${index++}`
  return id
}

/** One library: official actions you can show or hide, and your own actions you edit. Saving writes both together. */
export function DerivedActionsSettingsPane({ config, active, onSave }: {
  config: AppConfig
  active: boolean
  onSave(next: AgentDerivedActionsConfig, expected: AgentDerivedActionsConfig): Promise<void>
}) {
  const saved = config.agentDerivedActions ?? {}
  const resource = useResourceDrafts(useMemo(() => Object.fromEntries((saved.actions ?? []).map(action => [action.id, action])), [saved.actions]))
  // Visibility is one authored field: a clean draft follows committed changes, a dirty one keeps the
  // baseline it was edited from, so a concurrent change surfaces as a conflict instead of being overwritten.
  const savedHidden = useMemo(() => ({ hidden: [...(saved.hidden ?? [])].sort() as readonly AgentBuiltInDerivedActionId[] }), [saved.hidden])
  const visibility = useSettingDraftRecord(savedHidden, configValuesEqual)
  const savedDefaults = useMemo(() => ({ defaults: saved.handoffDefaults ?? {} }), [saved.handoffDefaults])
  const handoff = useSettingDraftRecord(savedDefaults, configValuesEqual)
  const hidden = { value: visibility.value.hidden, expected: visibility.expected.hidden }
  const drafts = Object.values(resource.value)
  const [selected, setSelected] = useState<string>(() => AGENT_BUILT_IN_DERIVED_ACTIONS[0].id)
  const { view, narrow, host, editor, rememberFocus, openEditor, returnToLibrary } = useSettingsLibraryView(active)
  const library = useRef<HTMLElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const focusName = useRef(false)
  const describedBy = useId()
  const saveState = useSettingsSave()
  const official = AGENT_BUILT_IN_DERIVED_ACTIONS.find(action => action.id === selected)
  const handoffChoices = official ? agentDeriveHandoffChoices(official.id) : []
  const custom = Object.hasOwn(resource.value, selected) ? resource.value[selected] : undefined
  const problems = new Map(drafts.flatMap(draft => {
    const { id, ...fields } = draft
    try { parseAgentDerivedActionFields(fields); return [] }
    catch (error) { return [[id, error instanceof Error ? error.message : String(error)] as const] }
  }))
  const activeProblem = custom ? problems.get(custom.id) : undefined
  const hiddenDirty = visibility.dirty
  const dirty = resource.dirty || hiddenDirty || handoff.dirty
  const deleted = Object.keys(resource.expected).filter(id => !Object.hasOwn(resource.value, id)).length

  useEffect(() => {
    if (official || custom) return
    setSelected(AGENT_BUILT_IN_DERIVED_ACTIONS[0].id)
  }, [official, custom])
  useEffect(() => { if (focusName.current) { nameInput.current?.focus(); focusName.current = false } }, [selected])

  function open(id: string, fromRow = false) { setSelected(id); openEditor(fromRow) }
  function showLibrary(id: string) {
    returnToLibrary(() => Array.from(library.current?.querySelectorAll<HTMLButtonElement>('[data-derived-action-id]') ?? [])
      .find(row => row.dataset.derivedActionId === id) ?? null)
  }
  function add(start?: Pick<Draft, 'label' | 'base' | 'instruction'>) {
    const label = start?.label ?? ''
    const id = newId(label || 'action', new Set([...Object.keys(resource.value), ...Object.keys(resource.expected)]))
    resource.setValue(current => ({ ...current, [id]: { id, label, base: start?.base ?? 'new-agent', instruction: start?.instruction ?? '' } }))
    focusName.current = true
    open(id)
  }
  function update(id: string, patch: Partial<Draft>) {
    resource.setValue(current => {
      const next = { ...current[id]!, ...patch }
      // A fork continues its own Provider, so it never keeps a default Agent; "Ask each time" clears it.
      if (next.base === 'fork' || !next.executorId) delete next.executorId
      if (next.base === 'fork' || next.allowedExecutorIds === undefined) delete next.allowedExecutorIds
      if (!next.executorId || !next.skipDerivePage) delete next.skipDerivePage
      if (next.base === 'fork' && next.sourceCount !== 'single') delete next.sourceCount
      return { ...current, [id]: next }
    })
  }
  function remove(id: string) {
    resource.setValue(current => { const next = { ...current }; delete next[id]; return next })
    const first = AGENT_BUILT_IN_DERIVED_ACTIONS[0].id
    setSelected(first)
    showLibrary(first)
  }
  function toggle(id: AgentBuiltInDerivedActionId) {
    const current = visibility.value.hidden
    visibility.setField('hidden', current.includes(id) ? current.filter(value => value !== id) : AGENT_BUILT_IN_DERIVED_ACTIONS.map(action => action.id).filter(value => value === id || current.includes(value)).sort())
  }
  async function save() {
    const submitted = resource.beginSave(), shown = visibility.beginSave(), defaults = handoff.beginSave()
    const actions = Object.values(submitted.value).map(action => ({ ...action, label: action.label.trim() }))
    const next: AgentDerivedActionsConfig = { ...(actions.length || saved.actions ? { actions } : {}), ...(shown.value.hidden.length ? { hidden: [...shown.value.hidden] } : {}),
      ...(Object.keys(defaults.value.defaults).length ? { handoffDefaults: defaults.value.defaults } : {}) }
    const expected: AgentDerivedActionsConfig = { ...(saved.actions ? { actions: Object.values(submitted.expected) } : {}), ...(shown.expected.hidden.length ? { hidden: [...shown.expected.hidden] } : {}),
      ...(Object.keys(defaults.expected.defaults).length ? { handoffDefaults: defaults.expected.defaults } : {}) }
    const committed = await saveState.run(() => onSave(next, expected))
    submitted.finish(committed ? Object.fromEntries(actions.map(action => [action.id, action])) : undefined)
    shown.finish(committed)
    defaults.finish(committed)
  }

  const changedCount = drafts.filter(draft => !configValuesEqual(draft, Object.hasOwn(resource.expected, draft.id) ? resource.expected[draft.id] : undefined)).length + Number(hiddenDirty) + Number(handoff.dirty)
  const row = (id: string, name: string, detail: string, Icon: typeof DerivedIcon, extra?: { hidden?: boolean; status?: 'invalid' | 'hidden' | 'unsaved' }) =>
    <button type="button" className="prompt-library__item derived-actions__item" key={id} data-derived-action-id={id} aria-pressed={selected === id}
      data-hidden={extra?.hidden || undefined} onClick={() => open(id, true)}>
      <span className="prompt-library__name"><span className="derived-actions__glyph" aria-hidden="true"><Icon size={13} /></span><strong>{name}</strong>
        {extra?.status ? <span className="derived-actions__badge" data-status={extra.status}>{extra.status === 'invalid' ? 'Check' : extra.status === 'hidden' ? 'Hidden' : 'Unsaved'}</span> : null}
        {selected === id ? <SelectedIcon size={13} aria-label="Selected action" /> : null}</span>
      <span className="prompt-library__scope derived-actions__detail"><span>{detail}</span></span>
    </button>
  const menuConfig = { actions: drafts, hidden: [...hidden.value] }
  const preview = (current: string, count: 1 | 2) => <SettingsDeriveMenuPreview key={current} current={current} count={count} config={menuConfig} />
  const identity = (Icon: typeof DerivedIcon, tag: string, title: ReactNode) => <div className="derived-actions__identity">
    <span className="derived-actions__tile" aria-hidden="true"><Icon size={18} /></span>
    <div>{title}<span className="derived-actions__tag">{tag}</span></div>
  </div>
  const savedAction = Object.hasOwn(resource.expected, selected) ? resource.expected[selected] : undefined
  const titleInPageHeader = useSettingsDetailHeading(active && narrow && view === 'editor' && (official || custom) ? {
    title: official?.label ?? (savedAction ? nameOf(savedAction) : 'New action'),
    backLabel: 'Derived actions', onBack: () => showLibrary(selected)
  } : null)
  const back = titleInPageHeader ? null : <Button type="button" className="prompt-editor__back" onClick={() => showLibrary(selected)}><BackIcon size={13} /> Back to actions</Button>

  return <div ref={host} className="settings-pane-stack prompt-workbench derived-actions" data-view={view}>
    <div className="settings-pane-toolbar prompt-workbench__toolbar">
      <span className="settings-resource-count">{AGENT_BUILT_IN_DERIVED_ACTIONS.length - hidden.value.length + drafts.length} actions shown in Derive</span>
      <Button type="button" onClick={() => add()} disabled={drafts.length >= AGENT_DERIVED_ACTION_LIMITS.actions}><AddIcon size={13} /> Add action</Button>
    </div>
    <div className="prompt-workbench__body">
      <section ref={library} className="prompt-library" aria-label="Derived actions" onFocusCapture={() => rememberFocus('library')}>
        <div className="prompt-library__items">
          <LiquidSelectionSurface selected={selected} active={active} targetAttribute="data-derived-action-id" />
          <p className="derived-actions__section">Official <span>{AGENT_BUILT_IN_DERIVED_ACTIONS.length}</span></p>
          {AGENT_BUILT_IN_DERIVED_ACTIONS.map(action => row(action.id, action.label, action.description, OFFICIAL_ICONS[action.id],
            hidden.value.includes(action.id) ? { hidden: true, status: 'hidden' } : {}))}
          <p className="derived-actions__section">Yours <span>{drafts.length}</span></p>
          {drafts.map(draft => row(draft.id, nameOf(draft), draft.base === 'fork' ? 'Forks with your instruction' : 'New Agent with your instruction', DerivedIcon,
            problems.has(draft.id) ? { status: 'invalid' } : !configValuesEqual(draft, Object.hasOwn(resource.expected, draft.id) ? resource.expected[draft.id] : undefined) ? { status: 'unsaved' } : {}))}
          {!drafts.length ? <div className="derived-actions__empty"><p>Turn something you often ask a second Agent to do into one menu action.</p>
            <div>{STARTING_POINTS.map(start => <button type="button" key={start.label} className="derived-actions__start" onClick={() => add(start)}><DerivedIcon size={13} /><span>{start.label}</span></button>)}</div></div> : null}
        </div>
      </section>
      {official ? <section ref={editor} tabIndex={-1} onFocusCapture={() => rememberFocus('editor')} className="prompt-settings-card prompt-editor derived-actions__editor" aria-label={`${official.label} options`} data-derived-editor={official.id}>
        {back ? <div className="prompt-editor__heading">{back}</div> : null}
        {identity(OFFICIAL_ICONS[official.id], 'Official', titleInPageHeader ? null : <h3 className="derived-actions__title">{official.label}</h3>)}
        <p className="derived-actions__lead">{official.description}</p>
        <label className="derived-actions__toggle"><Switch checked={!hidden.value.includes(official.id)} onChange={() => toggle(official.id)} />
          <span><strong>Show in the Agent menu</strong><small>Hiding only affects the menu. Recovery options, such as Take over after a Session cannot resume, stay available.</small></span></label>
        {handoffChoices.length ? <section className="derived-actions__block" aria-label="Default handoff choices">
          <h4>Default handoff choices</h4>
          {handoffChoices.map(choice => <label className="derived-actions__toggle" key={choice.id}>
            <Switch checked={handoff.value.defaults[official.id]?.includes(choice.id) ?? false} onChange={event => {
              const next = { ...handoff.value.defaults }
              const previous = next[official.id] ?? []
              const choices = handoffChoices.filter(item => item.id === choice.id ? event.target.checked : previous.includes(item.id)).map(item => item.id)
              if (choices.length) next[official.id] = choices
              else delete next[official.id]
              handoff.setField('defaults', next)
            }} />
            <span><strong>{choice.label}</strong></span>
          </label>)}
        </section> : null}
        <dl className="derived-actions__facts">{OFFICIAL_FACTS[official.id].map(([term, detail]) => <div key={term}><dt>{term}</dt><dd>{detail}</dd></div>)}</dl>
        <section className="derived-actions__block" aria-label="Menu placement"><h4>In the Agent menu</h4>{preview(official.id, 1)}</section>
        {official.id === 'take-over' ? <div className="derived-actions__actions"><Button type="button" onClick={() => add({ label: 'Take over with a note', base: 'new-agent', instruction: 'Continue the original work. Before you start, ' })}>
          <DerivedIcon size={13} /> Start your own from this</Button><small>Keeps the full original context; you add the instruction.</small></div> : null}
      </section> : custom ? <section ref={editor} tabIndex={-1} onFocusCapture={() => rememberFocus('editor')} className="prompt-settings-card prompt-editor derived-actions__editor" aria-label={`Edit ${nameOf(custom)}`}
        aria-describedby={activeProblem ? `${describedBy}-problem` : undefined} data-derived-editor={custom.id}>
        {back ? <div className="prompt-editor__heading">{back}</div> : null}
        <div className="prompt-editor__fields">
          {activeProblem ? <p id={`${describedBy}-problem`} className="settings-inline-error" role="status">{activeProblem}</p> : null}
          {identity(DerivedIcon, 'Yours', <label className="prompt-editor__name derived-actions__name"><span>Name in the menu</span><TextInput ref={nameInput} value={custom.label} maxLength={AGENT_DERIVED_ACTION_LIMITS.label} placeholder="Review this work" onChange={event => update(custom.id, { label: event.target.value })} /></label>)}
          <fieldset className="derived-actions__base"><legend>Starts from</legend><div className="derived-actions__bases" role="radiogroup" aria-label="Starts from">{BASES.map(base => {
            const BaseIcon = base.value === 'fork' ? ForkIcon : TakeOverIcon
            return <label key={base.value} className="derived-actions__base-choice" data-selected={custom.base === base.value || undefined}>
              <input className="settings-choice-radio" type="radio" name={`${describedBy}-base`} value={base.value} checked={custom.base === base.value} onChange={() => update(custom.id, { base: base.value })} />
              <BaseIcon size={16} aria-hidden="true" /><span><strong>{base.label}</strong><small>{base.detail}</small></span>
              {custom.base === base.value ? <SelectedIcon size={13} className="derived-actions__base-check" /> : null}
            </label>
          })}</div></fieldset>
          {custom.base === 'new-agent' ? <fieldset className="derived-actions__base"><legend>Source Agents</legend>
            <div className="derived-actions__scope-choices">{SOURCE_COUNTS.map(({ value, label }) => {
              const checked = (custom.sourceCount ?? 'single') === value
              return <label className="derived-actions__base-choice derived-actions__scope-choice" key={value} data-selected={checked || undefined}>
                <input className="settings-choice-radio" type="radio" name={`${describedBy}-sources`} value={value} checked={checked}
                  onChange={() => update(custom.id, { sourceCount: value })} />
                {label}
              </label>
            })}</div>
          </fieldset> : null}
          <label className="prompt-editor__instruction"><span>Instruction</span>
            <ComposerTextarea variant="compact" syntax="markdown" value={custom.instruction} aria-describedby={`${describedBy}-instruction`} placeholder="Review the changes and list concrete bugs. Do not edit files."
              onValueChange={value => update(custom.id, { instruction: value })} />
            <small id={`${describedBy}-instruction`}>{custom.base === 'fork'
              ? 'Sent first to the forked conversation, exactly as written.' : 'The recipient also gets a reference to the selected work and how to read it.'}</small></label>
          {custom.base === 'new-agent' ? <DerivedExecutorSettings action={custom} config={config} update={patch => update(custom.id, patch)} /> : null}
          <section className="derived-actions__block derived-actions__preview-grid" aria-label="Menu placement">
            {supportsAgentDerivedActionSources(custom, 1) ? <div><h4>Agent menu</h4>{preview(`custom:${custom.id}`, 1)}</div> : null}
            {supportsAgentDerivedActionSources(custom, 2) ? <div><h4>Focus with multiple Agents selected</h4>{preview(`custom:${custom.id}`, 2)}</div> : null}
          </section>
          <div className="prompt-editor__remove"><Button type="button" onClick={() => remove(custom.id)}>{Object.hasOwn(resource.expected, custom.id)
            ? <><RemoveIcon size={13} /> Delete action</> : <><CancelIcon size={13} /> Cancel new action</>}</Button></div>
        </div>
      </section> : null}
    </div>
    <footer className="prompt-save-footer">
      {dirty ? <p className="prompt-save-summary" role="status">{`${changedCount} changed${deleted ? ` · ${deleted} pending ${deleted === 1 ? 'deletion' : 'deletions'}` : ''}`}</p> : null}
      <SettingsSaveBar save={saveState} dirty={dirty} resolution={{ useSaved: () => { resource.useSaved(); visibility.useSaved(); handoff.useSaved() }, keepMine: () => { resource.keepMine(); visibility.keepMine(); handoff.keepMine() } }} blocked={problems.size ? `${problems.size === 1 ? 'one action needs' : `${problems.size} actions need`} attention.` : undefined} label="Save actions" onSave={() => void save()} />
    </footer>
  </div>
}
