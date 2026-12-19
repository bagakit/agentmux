import { semanticIconComponent, type SemanticIconId } from '@agentmux/client-ui/icons'
import { ComposerTextarea, Switch, TextInput } from '@agentmux/client-ui/input'
import { getAmuxProtocolTemplate } from '@agentmux/core/amux-protocol'
import {
  AGENT_BUILT_IN_DERIVED_ACTIONS, AGENT_DERIVED_ACTION_LIMITS, AGENT_MATERIAL_PRESETS, agentDeriveDefinition, agentDeriveRoutes, allowsAgentDerivedExecutor, parseAgentDerivedActionFields, resolveAgentDeriveCatalog,
  type AgentDeriveDefinition,
  type AgentBuiltInDerivedActionId, type AgentDerivedAction, type AgentDerivedActionsConfig
} from '@agentmux/core/agent-derived-actions'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { AppConfig } from '../../../../shared/contracts'
import { configValuesEqual } from '../../../../shared/config-edit'
import { configuredExecutors, executorsForHost, type ExecutorChoice } from '../../lib/executors'
import { agentDeriveMenu } from '../../lib/agent-derive-menu'
import { DerivedActionInputs, DerivedInputExamples, inputSummary } from './DerivedActionInputs'
import { DerivedActionMatrix } from './DerivedActionMatrix'
import { agentTaskPresetIcon, agentTaskPresetPrompt } from '../../lib/agent-task-presets'
import { AgentExecutorPicker, ExecutorScopePicker } from '../AgentExecutorPicker'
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
const MaterialIcon = semanticIconComponent('object.derived-actions')
const MatrixIcon = semanticIconComponent('object.list')
const AddIcon = semanticIconComponent('action.create')
const RemoveIcon = semanticIconComponent('action.remove')
const CancelIcon = semanticIconComponent('action.cancel')
const BackIcon = semanticIconComponent('navigation.back')
const SelectedIcon = semanticIconComponent('status.selected')

const OFFICIAL_ICONS = { 'take-over': TakeOverIcon, fork: ForkIcon, 'pass-on-experience': PassOnIcon } as const
/** What starting each official action asks for. Behavior stays with each action's own owner. */
const OFFICIAL_FACTS: Record<AgentBuiltInDerivedActionId, readonly [string, string][]> = {
  'take-over': [['You choose', 'A new Agent or an existing conversation to continue the work'], ['It reads', 'The original conversation, records and diagnostics'], ['Also offered', 'After a Session cannot resume, even when hidden here']],
  fork: [['You choose', 'A new Tab or a split beside the original'], ['Needs', 'A Provider that can fork its current conversation'], ['Keeps', 'The same Provider, folder and full conversation']],
  'pass-on-experience': [['You choose', 'The Agent that drafts it and the Mote or Topic that learns'], ['You review', 'The draft before anything is learned'], ['Keeps', 'The original Session and its work unchanged']]
}
const BASES = [
  { value: 'new-agent', label: 'An Agent reads the selected work', detail: 'Send an instruction and selected inputs to one recipient.' },
  { value: 'fork', label: 'Fork the current conversation', detail: 'The same Provider continues a copy of the conversation and receives this instruction first.' }
] as const
/** Unsaved examples; saving makes them ordinary actions the user owns. */
const STARTING_POINTS = [
  { label: 'Review this work', base: 'new-agent', instruction: 'Review the original Agent’s changes. Find concrete bugs and regressions, cite files and explain why each matters. Do not edit files.' },
  { label: 'Try another approach', base: 'fork', instruction: 'Set the current approach aside. Propose a different way to reach the same goal, then try it and compare the results.' },
  { label: 'Explain in plain words', base: 'new-agent', instruction: 'Read the original work and explain what was done, why, and what is left, in plain words for someone new to it.' }
] as const

type Draft = AgentDerivedAction

// Keep inactive options in the draft until save, but exclude them from menus, validation and the wire.
function activeOptions(action: Draft): Draft {
  const next = { ...action }
  const { configurableSources, configurableExecutors } = agentDeriveDefinition(next)
  if (!configurableExecutors) {
    delete next.executorId
    delete next.allowedExecutorIds
    delete next.skipDerivePage
  }
  if (!configurableSources) {
    if (next.sourceCount !== 'single') delete next.sourceCount
    delete next.inputConditions
  } else if (next.inputConditions && next.inputConditions.scope !== 'excerpts') {
    const { citations: _, ...conditions } = next.inputConditions
    if (conditions.scope === 'references' && Object.keys(conditions).length === 1) delete next.inputConditions
    else next.inputConditions = conditions
  }
  return next
}
const nameOf = (action: Pick<Draft, 'label'>) => action.label.trim() || 'Untitled action'

function DerivedExecutorSettings({ definition, config, update }: {
  definition: AgentDeriveDefinition & { kind: 'custom' }; config: AppConfig; update(patch: Partial<Draft>): void
}) {
  const { action } = definition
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
  const canLaunch = [...definition.single, ...definition.multiple].some(route => route.target === 'new-agent')
  const allowed = action.allowedExecutorIds
  const eligible = [...executors.values()].filter(executor => allowsAgentDerivedExecutor(action, executor.id))
  const defaultEligible = action.executorId !== undefined && eligible.some(executor => executor.id === action.executorId)
  return <fieldset className="derived-actions__agent"><legend>Executors</legend>
    <label className="derived-actions__toggle"><Switch checked={allowed === undefined}
      onChange={event => update({ allowedExecutorIds: event.target.checked ? undefined : action.executorId ? [action.executorId] : [] })} />
      <span><strong>Allow all Executors</strong><small>Use the available configurations on the destination Host.</small></span>
    </label>
    {allowed ? <div className="derived-actions__agent">
      <span aria-hidden="true">Allowed Executors</span>
      <ExecutorScopePicker executors={[...executors.values()]} value={allowed} onValueChange={allowedExecutorIds => update({ allowedExecutorIds })} />
    </div> : null}
    {canLaunch || action.executorId ? <div className="derived-actions__agent">
      <span aria-hidden="true">Default Executor</span>
      <AgentExecutorPicker presentation="field" appearance="compact" label="Default Executor" unsetLabel="Ask each time"
        executors={eligible} selected={action.executorId ?? null} onSelect={id => update({ executorId: id || undefined })} />
    </div> : null}
    {!canLaunch ? <small>These inputs go to an existing Agent. New Agent defaults stay inactive.</small> : null}
    {canLaunch && (defaultEligible || action.skipDerivePage) ? <label className="derived-actions__toggle"><Switch checked={action.skipDerivePage ?? false}
      onChange={event => update({ skipDerivePage: event.target.checked || undefined })} />
      <span><strong>Skip Derive page</strong><small>{!definition.single.length
        ? 'This setting applies only to a single source. With multiple sources, choose a recipient and confirm new Agents in the Launcher.'
        : defaultEligible
        ? 'For a single source, start with the saved default once the destination and Executor are confirmed.'
        : 'The saved default is unavailable. Open Derive to review the current choices.'}</small></span>
    </label> : null}
  </fieldset>
}

type PreviewEntry = { id: string; label: string; menuLabel?: string; direct?: boolean; body: string; icon: SemanticIconId }

function SettingsDeriveMenuPreview({ current, count, catalog }: {
  current: string; count: number; catalog: ReturnType<typeof resolveAgentDeriveCatalog>
}) {
  const entries = agentDeriveMenu(catalog, count, count === 1 ? 'agent' : 'tasks').map((item): PreviewEntry => {
    const { id, label } = item
    if (item.kind === 'preset') return { id: `preset:${id}`, label, body: agentTaskPresetPrompt(item.id, 'new-agent'), icon: agentTaskPresetIcon(item.id) }
    if (item.kind === 'built-in') return { id, label, menuLabel: item.flow === 'fork' ? `${label}…` : label,
      body: item.description, icon: DERIVE_OFFICIAL_ICONS[item.id] }
    const title = nameOf(item.action)
    return { id: `custom:${id}`, label: title, direct: item.direct, menuLabel: count === 1 && !item.direct ? `${title}…` : title,
      body: item.action.instruction, icon: 'action.derived-action' }
  })
  if (!entries.length) return <p className="derived-actions__preview-empty">No actions are shown in this menu.</p>
  return <div className="derived-actions__menu-preview">
    <DeriveHeading />
    <DerivePanel label={count === 1 ? 'Single Agent menu preview' : 'Multiple Agent menu preview'} sampleId={current}
      entries={entries.map(entry => ({
        ...entry,
        control: <button type="button" className="tab-context-menu__item" {...deriveTriggerProps}>
          <DeriveActionLabel icon={entry.icon}>{entry.menuLabel ?? entry.label}</DeriveActionLabel>
          {entry.direct ? <small className="derive-panel__shortcut">Run if ready</small> : null}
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

function PresetInstruction({ agentText, moteText = agentText, atLimit, onCopy, hint }: {
  agentText: string; moteText?: string; atLimit: boolean; onCopy(instruction: string): void; hint: string
}) {
  const [recipient, setRecipient] = useState<'new-agent' | 'mote'>('new-agent')
  const instruction = recipient === 'mote' ? moteText : agentText
  return <section className="derived-actions__block" aria-label="Preset instruction">
    <div className="derived-actions__preset-heading">
      <h4>Instruction</h4>
      {agentText !== moteText ? <div role="group" aria-label="Preview recipient">
        <Button type="button" aria-pressed={recipient === 'new-agent'} onClick={() => setRecipient('new-agent')}>Agent</Button>
        <Button type="button" aria-pressed={recipient === 'mote'} onClick={() => setRecipient('mote')}>Mote</Button>
      </div> : null}
    </div>
    <div className="derived-actions__preset-text" tabIndex={0} key={recipient}>{instruction}</div>
    <div className="derived-actions__actions">
      <Button type="button" disabled={atLimit} onClick={() => onCopy(instruction)}>
        <DerivedIcon size={13} /> Customize a copy</Button>
      <small>{hint}</small>
    </div>
  </section>
}

/** Presets enter the editable config only as independent copies. */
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
  const drafts = Object.values(resource.value).map(activeOptions)
  const atLimit = drafts.length >= AGENT_DERIVED_ACTION_LIMITS.actions
  const [selected, setSelected] = useState<string>(() => AGENT_BUILT_IN_DERIVED_ACTIONS[0].id)
  const { view, narrow, host, editor, rememberFocus, openEditor, returnToLibrary } = useSettingsLibraryView(active)
  const library = useRef<HTMLElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const focusName = useRef(false)
  const describedBy = useId()
  const saveState = useSettingsSave()
  const [matrix, setMatrix] = useState(false)
  const returning = useRef(false)
  function focusOnReturn(node: HTMLButtonElement | null) {
    if (node && returning.current) {
      node.focus()
      returning.current = false
    }
  }
  const catalog = resolveAgentDeriveCatalog({ actions: drafts, hidden: [...hidden.value] })
  const officials = catalog.filter(item => item.kind === 'built-in')
  const presets = catalog.filter(item => item.kind === 'preset')
  const preset = presets.find(item => `preset:${item.id}` === selected)
  const material = AGENT_MATERIAL_PRESETS.find(item => `material:${item.id}` === selected)
  const owned = catalog.filter(item => item.kind === 'custom')
  const official = officials.find(item => item.id === selected)
  const handoffChoices = official?.handoffChoices ?? []
  const definition = owned.find(item => item.id === selected)
  const custom = definition?.action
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
    if (official || preset || material || custom) return
    setSelected(AGENT_BUILT_IN_DERIVED_ACTIONS[0].id)
  }, [official, preset, material, custom])
  useEffect(() => {
    if (!focusName.current) return
    focusName.current = false
    if (!narrow) library.current?.querySelector('[data-derived-action-id][aria-pressed="true"]')?.scrollIntoView?.({ block: 'nearest' })
    nameInput.current?.focus()
  }, [selected, narrow])

  function open(id: string, fromRow = false) { setSelected(id); openEditor(fromRow) }
  function showLibrary(id: string) {
    returnToLibrary(() => Array.from(library.current?.querySelectorAll<HTMLButtonElement>('[data-derived-action-id]') ?? [])
      .find(row => row.dataset.derivedActionId === id) ?? null)
  }
  function add(start?: Pick<Draft, 'label' | 'base' | 'instruction' | 'sourceCount' | 'inputConditions'>) {
    if (atLimit) return
    const label = start?.label ?? ''
    const id = newId(label || 'action', new Set([...Object.keys(resource.value), ...Object.keys(resource.expected)]))
    resource.setValue(current => ({ ...current, [id]: { id, label, base: start?.base ?? 'new-agent', instruction: start?.instruction ?? '',
      ...(start?.sourceCount ? { sourceCount: start.sourceCount } : {}),
      ...(start?.inputConditions ? { inputConditions: { ...start.inputConditions } } : {}) } }))
    focusName.current = true
    open(id)
  }
  function update(id: string, patch: Partial<Draft>) {
    resource.setValue(current => {
      const next = { ...current[id]!, ...patch }
      if (!next.executorId) delete next.executorId
      if (next.allowedExecutorIds === undefined) delete next.allowedExecutorIds
      if (!next.executorId || !next.skipDerivePage) delete next.skipDerivePage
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
    const actions = Object.values(submitted.value).map(activeOptions).map(action => ({ ...action, label: action.label.trim() }))
    const next: AgentDerivedActionsConfig = { ...(actions.length || saved.actions ? { actions } : {}), ...(shown.value.hidden.length ? { hidden: [...shown.value.hidden] } : {}),
      ...(Object.keys(defaults.value.defaults).length ? { handoffDefaults: defaults.value.defaults } : {}) }
    const expected: AgentDerivedActionsConfig = { ...(saved.actions ? { actions: Object.values(submitted.expected) } : {}), ...(shown.expected.hidden.length ? { hidden: [...shown.expected.hidden] } : {}),
      ...(Object.keys(defaults.expected.defaults).length ? { handoffDefaults: defaults.expected.defaults } : {}) }
    const committed = await saveState.run(() => onSave(next, expected))
    submitted.finish(committed ? Object.fromEntries(actions.map(action => [action.id, action])) : undefined)
    shown.finish(committed)
    defaults.finish(committed)
  }

  const changed = new Set<string>()
  for (const item of officials) {
    if (item.hidden !== hidden.expected.includes(item.id) ||
      !configValuesEqual(handoff.value.defaults[item.id], handoff.expected.defaults[item.id])) changed.add(`built-in:${item.id}`)
  }
  for (const { action } of owned) {
    if (!configValuesEqual(action, Object.hasOwn(resource.expected, action.id) ? resource.expected[action.id] : undefined)) changed.add(`custom:${action.id}`)
  }
  const row = (id: string, name: string, detail: string, Icon: typeof DerivedIcon, extra?: { hidden?: boolean; status?: 'invalid' | 'hidden' | 'unsaved' }) =>
    <button type="button" className="prompt-library__item derived-actions__item" key={id} data-derived-action-id={id} aria-pressed={selected === id}
      data-hidden={extra?.hidden || undefined} onClick={() => open(id, true)}>
      <span className="prompt-library__name"><span className="derived-actions__glyph" aria-hidden="true"><Icon size={13} /></span><strong>{name}</strong>
        {extra?.status ? <span className="derived-actions__badge" data-status={extra.status}>{extra.status === 'invalid' ? 'Check' : extra.status === 'hidden' ? 'Hidden' : 'Unsaved'}</span> : null}
        {selected === id ? <SelectedIcon size={13} aria-label="Selected action" /> : null}</span>
      <span className="prompt-library__scope derived-actions__detail"><span>{detail}</span></span>
    </button>
  // An action with a minimum of three references still has a multiple-Agent menu.
  const multiCount = Math.max(2, custom?.inputConditions?.minItems ?? 1)
  const previewSingle = definition && agentDeriveRoutes(definition, 1).length > 0
  const previewMultiple = definition && agentDeriveRoutes(definition, multiCount).length > 0
  const preview = (current: string, count: number) => <SettingsDeriveMenuPreview key={current} current={current} count={count} catalog={catalog} />
  const identity = (Icon: typeof DerivedIcon, tag: string, title: ReactNode) => <div className="derived-actions__identity">
    <span className="derived-actions__tile" aria-hidden="true"><Icon size={18} /></span>
    <div>{title}<span className="derived-actions__tag">{tag}</span></div>
  </div>
  const savedAction = Object.hasOwn(resource.expected, selected) ? resource.expected[selected] : undefined
  function closeMatrix() { returning.current = true; setMatrix(false) }
  const titleInPageHeader = useSettingsDetailHeading(active && matrix ? {
    title: 'Support matrix', backLabel: 'Derived actions', onBack: closeMatrix, focusTitle: true,
    description: 'Compare targets and how each action starts. Availability depends on the Provider and destination.'
  } : active && narrow && view === 'editor' && (official || preset || material || custom) ? {
    title: official?.label ?? preset?.label ?? material?.label ?? (savedAction ? nameOf(savedAction) : 'New action'),
    backLabel: 'Derived actions', onBack: () => showLibrary(selected)
  } : null)
  const back = titleInPageHeader ? null : <Button type="button" className="prompt-editor__back" onClick={() => showLibrary(selected)}><BackIcon size={13} /> Back to actions</Button>

  return <div ref={host} className="settings-pane-stack prompt-workbench derived-actions" data-view={view}>
    {matrix ? <>
      {!titleInPageHeader ? <Button type="button" onClick={closeMatrix}><BackIcon size={13} /> Back to actions</Button> : null}
      <DerivedActionMatrix catalog={catalog} defaults={handoff.value.defaults} changed={changed} problems={problems} />
    </> : <div className="settings-pane-toolbar prompt-workbench__toolbar">
      <span className="settings-resource-count">{catalog.length + AGENT_MATERIAL_PRESETS.length} actions</span>
      {atLimit && <span role="status">Limit of {AGENT_DERIVED_ACTION_LIMITS.actions} custom actions. Remove one to add another.</span>}
      <Button ref={focusOnReturn} type="button" data-derived-matrix="" onClick={() => setMatrix(true)}><MatrixIcon size={13} /> Support matrix</Button>
      <Button type="button" variant="primary" onClick={() => add()} disabled={atLimit}><AddIcon size={13} /> Add action</Button>
    </div>}
    <div className="prompt-workbench__body" hidden={matrix}>
      <section ref={library} className="prompt-library" aria-label="Derived actions" onFocusCapture={() => rememberFocus('library')}>
        <div className="prompt-library__items">
          <LiquidSelectionSurface selected={selected} active={active} targetAttribute="data-derived-action-id" />
          <p className="derived-actions__section">Official <span>{officials.length}</span></p>
          {officials.map(action => row(action.id, action.label, action.description, OFFICIAL_ICONS[action.id],
            action.hidden ? { hidden: true, status: 'hidden' } : changed.has(`built-in:${action.id}`) ? { status: 'unsaved' } : {}))}
          <p className="derived-actions__section">Focus presets <span>{presets.length}</span></p>
          {presets.map(item => row(`preset:${item.id}`, item.label, item.description, semanticIconComponent(agentTaskPresetIcon(item.id))))}
          <p className="derived-actions__section">Material presets <span>{AGENT_MATERIAL_PRESETS.length}</span></p>
          {AGENT_MATERIAL_PRESETS.map(item => row(`material:${item.id}`, item.label, inputSummary(item.inputConditions), MaterialIcon))}
          <p className="derived-actions__section">Yours <span>{drafts.length}</span></p>
          {owned.map(({ action: draft, flow }) => row(draft.id, nameOf(draft), flow === 'fork' ? 'Forks with your instruction' : draft.inputConditions ? inputSummary(draft.inputConditions) : 'Your instruction with the original work', DerivedIcon,
            problems.has(draft.id) ? { status: 'invalid' } : changed.has(`custom:${draft.id}`) ? { status: 'unsaved' } : {}))}
          {!drafts.length ? <div className="derived-actions__empty"><p>Turn something you often ask a second Agent to do into one menu action.</p>
            <div>{STARTING_POINTS.map(start => <button type="button" key={start.label} className="derived-actions__start" onClick={() => add(start)}><DerivedIcon size={13} /><span>{start.label}</span></button>)}</div></div> : null}
        </div>
      </section>
      {official ? <section ref={editor} tabIndex={-1} onFocusCapture={() => rememberFocus('editor')} className="prompt-settings-card prompt-editor derived-actions__editor" aria-label={`${official.label} options`} data-derived-editor={official.id}>
        {back ? <div className="prompt-editor__heading">{back}</div> : null}
        {identity(OFFICIAL_ICONS[official.id], 'Official', titleInPageHeader ? null : <h3 className="derived-actions__title">{official.label}</h3>)}
        <p className="derived-actions__lead">{official.description}</p>
        <label className="derived-actions__toggle"><Switch checked={!official.hidden} onChange={() => toggle(official.id)} />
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
        {!official.hidden ? <section className="derived-actions__block" aria-label="Menu placement">
          {official.single.length ? <div><h4>Agent menu preview</h4>{preview(official.id, 1)}</div> : null}
          {official.multiple.length ? <div><h4>Multiple Agents menu preview</h4>{preview(official.id, 2)}</div> : null}
        </section> : null}
        {official.flow === 'takeover' ? <div className="derived-actions__actions"><Button type="button" disabled={atLimit} onClick={() => add({ label: 'Take over with a note', base: 'new-agent', instruction: 'Continue the original work. Before you start, ' })}>
          <DerivedIcon size={13} /> Start your own from this</Button><small>Keeps the full original context; you add the instruction.</small></div> : null}
      </section> : preset ? <section key={selected} ref={editor} tabIndex={-1} onFocusCapture={() => rememberFocus('editor')}
        className="prompt-settings-card prompt-editor derived-actions__editor" aria-label={preset.label} data-derived-editor={selected}>
        {back ? <div className="prompt-editor__heading">{back}</div> : null}
        {identity(semanticIconComponent(agentTaskPresetIcon(preset.id)), 'Focus preset', titleInPageHeader ? null : <h3 className="derived-actions__title">{preset.label}</h3>)}
        <p className="derived-actions__lead">{preset.description}</p>
        <small>In Focus, open a group menu or right-click selected Agents. Choose one recipient to work with the selected context.</small>
        <PresetInstruction agentText={agentTaskPresetPrompt(preset.id, 'new-agent')} moteText={agentTaskPresetPrompt(preset.id, 'mote')}
          hint="Start with this instruction for multiple Agents. The preset stays unchanged." atLimit={atLimit} onCopy={instruction =>
          add({ label: `${preset.label} · Copy`, base: 'new-agent', sourceCount: 'multiple', instruction })} />
      </section> : material ? <section key={selected} ref={editor} tabIndex={-1} onFocusCapture={() => rememberFocus('editor')}
        className="prompt-settings-card prompt-editor derived-actions__editor" aria-label={material.label} data-derived-editor={selected}>
        {back ? <div className="prompt-editor__heading">{back}</div> : null}
        {identity(MaterialIcon, 'Material preset', titleInPageHeader ? null : <h3 className="derived-actions__title">{material.label}</h3>)}
        <p className="derived-actions__lead">{material.description}</p>
        <section className="derive-inputs" aria-label="Input conditions">
          <strong>{inputSummary(material.inputConditions)} · {material.sourceCount === 'multiple' ? 'Multiple Agents' : material.sourceCount === 'single' ? 'One Agent' : 'One or more Agents'}</strong>
          <DerivedInputExamples action={material} />
        </section>
        <PresetInstruction agentText={getAmuxProtocolTemplate('focus-task', material.id)} atLimit={atLimit}
          hint="Copy the conditions and instruction. The preset stays unchanged." onCopy={instruction =>
            add({ ...material, label: `${material.label} · Copy`, instruction })} />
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
          {definition.configurableSources ? <DerivedActionInputs action={custom}
            conditions={resource.value[custom.id]?.inputConditions} update={patch => update(custom.id, patch)} /> : null}
          <label className="prompt-editor__instruction"><span>Instruction</span>
            <ComposerTextarea variant="compact" syntax="markdown" value={custom.instruction} aria-describedby={`${describedBy}-instruction`} placeholder="Review the changes and list concrete bugs. Do not edit files."
              onValueChange={value => update(custom.id, { instruction: value })} />
            <small id={`${describedBy}-instruction`}>{definition.flow === 'fork'
              ? 'Sent first to the forked conversation, exactly as written.'
              : custom.inputConditions?.scope === 'excerpts' ? 'The recipient also gets the selected text with its source labels.'
              : custom.inputConditions?.scope === 'mixed' ? 'The recipient also gets the selected references and excerpts.'
              : 'The recipient also gets a reference to the selected work and how to read it.'}</small></label>
          {definition.configurableExecutors ? <DerivedExecutorSettings definition={definition} config={config} update={patch => update(custom.id, patch)} /> : null}
          {previewSingle || previewMultiple ? <section className="derived-actions__block derived-actions__preview-grid" aria-label="Menu placement">
            {previewSingle ? <div><h4>Agent menu preview</h4>{preview(`custom:${custom.id}`, 1)}</div> : null}
            {previewMultiple ? <div><h4>Multiple Agents menu preview</h4>{preview(`custom:${custom.id}`, multiCount)}</div> : null}
          </section> : null}
          <div className="prompt-editor__remove"><Button type="button" onClick={() => remove(custom.id)}>{Object.hasOwn(resource.expected, custom.id)
            ? <><RemoveIcon size={13} /> Delete action</> : <><CancelIcon size={13} /> Cancel new action</>}</Button></div>
        </div>
      </section> : null}
    </div>
    <footer className="prompt-save-footer">
      {dirty ? <p className="prompt-save-summary" role="status">{`${changed.size} changed${deleted ? ` · ${deleted} pending ${deleted === 1 ? 'deletion' : 'deletions'}` : ''}`}</p> : null}
      <SettingsSaveBar save={saveState} dirty={dirty} resolution={{ useSaved: () => { resource.useSaved(); visibility.useSaved(); handoff.useSaved() }, keepMine: () => { resource.keepMine(); visibility.keepMine(); handoff.keepMine() } }} blocked={drafts.length > AGENT_DERIVED_ACTION_LIMITS.actions ? `keep at most ${AGENT_DERIVED_ACTION_LIMITS.actions} custom actions.` : problems.size ? `${problems.size === 1 ? 'one action needs' : `${problems.size} actions need`} attention.` : undefined} label="Save actions" onSave={() => void save()} />
    </footer>
  </div>
}
