import { useState } from 'react'
import { Switch } from '@agentmux/client-ui/input'
import type { AppPageAction, HumanContextPageDefaults } from '@agentmux/core/control'
import { saveConfigSlice } from '../save-config-slice'

const labels = {
  focus: 'Open Human Context and saved conversations',
  scroll: 'Scroll visible conversations and threads',
  capture: 'Take screenshots of visible messages'
} satisfies Record<AppPageAction, string>

export function AgentPageAccess({ defaults }: { defaults: HumanContextPageDefaults | undefined }) {
  const [saving, setSaving] = useState<AppPageAction>()
  const [issue, setIssue] = useState('')
  async function change(action: AppPageAction, current: boolean) {
    setSaving(action)
    setIssue('')
    try {
      await saveConfigSlice((config, value: boolean) => ({
        ...config, humanContext: { ...config.humanContext, agentPage: { ...config.humanContext?.agentPage, [action]: value } }
      }), !current, current)
    } catch (error) {
      setIssue(`Could not confirm “${labels[action]}”. ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setSaving(undefined)
    }
  }
  return <section data-settings-field="agent-page" aria-label="Local Agent page access">
    <h3>Local Agent page access</h3>
    <p>These defaults apply to all local Agents. Screenshots may include private messages. Each screenshot triggers a notification.</p>
    <div className="grant-options">
      {(Object.keys(labels) as AppPageAction[]).map(action => {
        const checked = defaults?.[action] ?? true
        return <div key={action} className="context-line">
          <span>{labels[action]}</span>
          {saving === action && <span role="status">Saving…</span>}
          <Switch aria-label={labels[action]} checked={checked} disabled={!!saving} onChange={() => void change(action, checked)} />
        </div>
      })}
    </div>
    {issue && <p role="alert">{issue}</p>}
  </section>
}
