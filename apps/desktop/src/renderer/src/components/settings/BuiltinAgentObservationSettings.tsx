import { Switch } from '@agentmux/client-ui/input'
import { useSettingDraft } from './use-setting-draft'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'

export function BuiltinAgentObservationSettings({ enabled, onSave }: { enabled: boolean; onSave(value: boolean, expected: boolean): Promise<void> }) {
  const draft = useSettingDraft(enabled)
  const save = useSettingsSave()
  async function submit() {
    const input = draft.beginSave()
    input.finish(await save.run(() => onSave(input.value, input.expected)))
  }
  return <div className="settings-pane-stack toolkit-settings">
    <section className="toolkit-settings__tool" aria-label="Agent observation">
      <label className="toolkit-settings__toggle">
        <span><strong>Show Agent observation</strong><small>Display output tokens per second for the selected Agent’s last completed turn when its native history reports both output tokens and elapsed time.</small></span>
        <Switch checked={draft.value} onChange={event => draft.setValue(event.currentTarget.checked)} />
      </label>
    </section>
    <SettingsSaveBar save={save} dirty={draft.dirty} resolution={draft} label="Save toolkit" onSave={() => void submit()} />
  </div>
}
