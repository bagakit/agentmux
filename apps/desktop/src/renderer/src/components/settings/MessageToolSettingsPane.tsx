import { useId } from 'react'
import { Switch, TextInput } from '@agentmux/client-ui/input'
import { resolveComposerInputConfig, composerPrefixErrors, type ComposerInputConfig } from '@agentmux/client-ui/composer-input-config'
import './message-tool-settings.css'
import { MESSAGE_TOOL_INITIAL_LAYOUT_DEFAULT, MESSAGE_TOOL_INITIAL_LAYOUT_IDS, type MessageToolInitialLayout } from '../../../../shared/contracts'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { useSettingDraft, useSettingDraftRecord } from './use-setting-draft'
import { KeyboardShortcutsPane } from './KeyboardShortcutsPane'

const completionFields = [
  { key: 'command', label: 'Commands', detail: 'Agent commands and saved prompts' },
  { key: 'skill', label: 'Skills', detail: 'Available skills' },
  { key: 'reference', label: 'Mentions', detail: 'Agents and Motes' },
  { key: 'material', label: 'References', detail: 'Files, pages, Capsules, Recall and knowledge' }
] as const

export function MessageToolSettingsPane({ initialLayout, collapseLongPastes, completion, onSave, onSaveCollapseLongPastes, onSaveCompletion }: {
  initialLayout?: MessageToolInitialLayout
  collapseLongPastes: boolean
  onSaveCollapseLongPastes(value: boolean, expected: boolean): Promise<void>
  completion?: ComposerInputConfig
  onSaveCompletion(value: ComposerInputConfig, expected: ComposerInputConfig): Promise<void>
  onSave(value: MessageToolInitialLayout, expected: MessageToolInitialLayout): Promise<void>
}) {
  const saved = initialLayout ?? MESSAGE_TOOL_INITIAL_LAYOUT_DEFAULT
  const draft = useSettingDraft(saved)
  const layoutGroup = useId()
  const saveState = useSettingsSave()
  const pasteDraft = useSettingDraft(collapseLongPastes)
  const pasteSave = useSettingsSave()
  const inputConfig = resolveComposerInputConfig(completion)
  const inputDraft = useSettingDraftRecord({ command: inputConfig.command ?? '', skill: inputConfig.skill ?? '', reference: inputConfig.reference ?? '', material: inputConfig.material ?? '', keywords: inputConfig.keywords })
  const completionSave = useSettingsSave()
  const errorId = useId()
  const toConfig = (fields: typeof inputDraft.value): ComposerInputConfig => ({ command: fields.command || null, skill: fields.skill || null, reference: fields.reference || null, material: fields.material || null, keywords: fields.keywords })
  const errors = composerPrefixErrors(toConfig(inputDraft.value))
  const inputError = Object.keys(errors).length > 0

  async function saveCompletion(): Promise<void> {
    if (inputError) return
    const submitted = inputDraft.beginSave()
    submitted.finish(await completionSave.run(() => onSaveCompletion(toConfig(submitted.value), toConfig(submitted.expected))))
  }

  async function save(): Promise<void> {
    const submitted = draft.beginSave()
    submitted.finish(await saveState.run(() => onSave(submitted.value, submitted.expected)))
  }

  async function savePaste(): Promise<void> {
    const submitted = pasteDraft.beginSave()
    submitted.finish(await pasteSave.run(() => onSaveCollapseLongPastes(submitted.value, submitted.expected)))
  }

  return <div className="settings-pane-stack" data-message-tool-settings>
    <div className="message-tool-layout-workspace">
    <section className="settings-group" data-settings-field="initial-layout">
      <header><span>Initial layout</span><small>Saved: {saved === 'one-line' ? 'One line' : 'Two lines'}</small></header>
      <fieldset className="settings-reading-width message-tool-layouts" aria-label="Layout for new inputs">
        {MESSAGE_TOOL_INITIAL_LAYOUT_IDS.map(layout => <label key={layout} data-selected={draft.value === layout}>
          <input type="radio" name={layoutGroup} value={layout} checked={draft.value === layout}
            onChange={() => draft.setValue(layout)} />
          <span className="message-tool-layout-option"><strong>{layout === 'one-line' ? 'One line' : 'Two lines'}</strong><small>{layout === 'one-line' ? 'Tools beside the input' : 'A separate tool row'}</small></span>
        </label>)}
      </fieldset>
      <p className="settings-workflows__note">Applies to newly opened inputs. Your current layout and drafts stay as you left them.</p>
      <SettingsSaveBar save={saveState} dirty={draft.dirty} resolution={draft} label="Save layout" scopeLabel="Layout" onSave={() => void save()} />
    </section>
    <figure className="message-tool-preview" aria-label="Input preview">
      <figcaption><span>Input preview</span><span>{draft.dirty || inputDraft.dirty ? 'Unsaved preview' : 'Saved settings'}</span></figcaption>
      <div className="message-tool-preview__composer" data-layout={draft.value}>
        <span className="message-tool-preview__text">Review these changes<span aria-hidden="true" className="message-tool-preview__caret" /></span>
        <div className="message-tool-preview__tools">
          {completionFields.map(field => <span key={field.key} title={`${field.label}: ${inputDraft.value[field.key] || 'Off'}`} data-preview-prefix={field.key} data-disabled={!inputDraft.value[field.key] || undefined}>
            <kbd>{inputDraft.value[field.key] || 'Off'}</kbd><small>{field.label}</small>
          </span>)}
          <span className="message-tool-preview__send" aria-label="Send example">↑</span>
        </div>
      </div>
      <p>Preview combines layout and shortcut drafts. Save each section separately.</p>
    </figure>
    </div>
    <section className="settings-group" aria-label="Pasted text" data-settings-field="collapse-long-pastes">
      <header><span>Pasted text</span></header>
      <label className="message-tool-keywords"><Switch checked={pasteDraft.value}
        onChange={event => pasteDraft.setValue(event.target.checked)} />Collapse long pastes</label>
      <p className="settings-workflows__note">Show a preview when you paste long text. Turn this off to show the full text. You can still expand or collapse each paste.</p>
      <SettingsSaveBar save={pasteSave} dirty={pasteDraft.dirty} resolution={pasteDraft} label="Save paste settings" scopeLabel="Pasted text" onSave={() => void savePaste()} />
    </section>
    <section className="settings-group" aria-label="Shortcut input" data-message-tool-completion>
      <header><span>Shortcut input</span></header>
      <p className="settings-workflows__note">Choose the symbols that open each menu. Leave a field empty to disable its shortcut. Toolbar menus stay available.</p>
      <div className="message-tool-prefixes">
        {completionFields.map(field => <label key={field.key} data-settings-field={`completion-${field.key}`}>
          <span>{field.label}</span>
          <TextInput aria-label={`${field.label} prefix`} aria-describedby={errors[field.key] ? `${errorId}-${field.key}` : undefined} aria-invalid={Boolean(errors[field.key])}
            value={inputDraft.value[field.key]} placeholder="Off" spellCheck={false} autoComplete="off"
            onChange={event => inputDraft.setField(field.key, event.target.value)} />
          <small id={`${errorId}-${field.key}`} className={errors[field.key] ? 'settings-inline-error' : undefined}>{errors[field.key] ?? field.detail}</small>
        </label>)}
      </div>
      <label className="message-tool-keywords" data-settings-field="completion-keywords"><Switch checked={inputDraft.value.keywords}
        onChange={event => inputDraft.setField('keywords', event.target.checked)} />Suggest saved prompts by keyword</label>
      <SettingsSaveBar save={completionSave} dirty={inputDraft.dirty} resolution={inputDraft} blocked={inputError ? 'review the highlighted prefixes.' : undefined} label="Save shortcut input" scopeLabel="Shortcut input" onSave={() => void saveCompletion()} />
    </section>
    <details className="message-tool-shortcuts" data-settings-field="message-shortcuts">
      <summary>Message Tool keyboard shortcuts <span>Sending, steering and suggestions</span></summary>
      <KeyboardShortcutsPane group="message-tool" />
    </details>
  </div>
}
