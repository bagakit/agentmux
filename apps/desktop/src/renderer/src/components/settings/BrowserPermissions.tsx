import { useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../lib/api'
import { browserProfiles, useBrowserProfiles } from '../../lib/browser-profiles'
import { SettingsDisclosure } from './SettingsDisclosure'
import { Switch } from '@agentmux/client-ui/input'
import { Button } from '@agentmux/client-ui/components/Button'
import type { BrowserConfig } from '../../../../shared/contracts'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { saveConfigSlice } from './save-config-slice'
import { useSettingDraftRecord } from './use-setting-draft'
import './browser-settings.css'

export function BrowserPermissions({ active, browser, onProfiles }: { active: boolean; browser: BrowserConfig; onProfiles(): void }) {
  const [expanded, setExpanded] = useState(false)
  const saved = { agentAutomation: browser.agentAutomation === true, agentScreenshots: browser.agentScreenshots ?? browser.agentAutomation !== false }
  const draft = useSettingDraftRecord(saved)
  const saveState = useSettingsSave()
  async function save() {
    const submitted = draft.beginSave()
    submitted.finish(await saveState.run(async () => {
      await saveConfigSlice((current, value: typeof saved) => ({ ...current, browser: { ...current.browser, ...value } }),
        submitted.value, submitted.expected)
    }))
  }
  return (
      <section className="agent-permissions" data-settings-reveal-scope>
        <h3>Browser Use</h3>
        <label className="settings-browser__toggle" data-settings-field="agent-screenshots">
          <span><strong>Allow page screenshots</strong>
            <small>Capture visible content on signed-in pages where the Profile allows Agent access.</small>
            <small>Saved: {saved.agentScreenshots ? 'On' : 'Off'}
              {draft.value.agentScreenshots !== saved.agentScreenshots && <strong> → {draft.value.agentScreenshots ? 'On' : 'Off'} on save</strong>}
            </small></span>
          <Switch aria-label="Allow page screenshots" checked={draft.value.agentScreenshots}
            onChange={event => draft.setField('agentScreenshots', event.target.checked)} />
        </label>
        <label className="settings-browser__toggle" data-settings-field="agent-automation">
          <span><strong>Let agents interact with browser pages</strong>
            <small>Agents can use signed-in accounts to read pages, submit forms and make purchases.</small>
            <small>{draft.value.agentAutomation ? 'Scripts can also capture content on allowed Profiles.' : 'Screenshots work independently of this switch.'}</small>
            <small>Saved: {saved.agentAutomation ? 'On' : 'Off'}
              {draft.value.agentAutomation !== saved.agentAutomation && <strong> → {draft.value.agentAutomation ? 'On' : 'Off'} on save</strong>}
            </small></span>
          <Switch aria-label="Let agents interact with browser pages" checked={draft.value.agentAutomation}
            onChange={event => draft.setField('agentAutomation', event.target.checked)} />
        </label>
        <SettingsSaveBar save={saveState} dirty={draft.dirty} resolution={draft} scopeLabel="Browser permissions"
          label="Save browser permissions" onSave={() => void save()} />
        <SettingsDisclosure title="Access by Profile" description="Applies to screenshots and page interaction. Changes save immediately." onOpenChange={setExpanded}>
          <ProfilePermissions active={active && expanded} />
          <div className="context-actions"><Button onClick={onProfiles}>Open Browser Profiles</Button></div>
        </SettingsDisclosure>
      </section>
  )
}

function ProfilePermissions({ active }: { active: boolean }) {
  const list = useBrowserProfiles(active)
  const [saving, setSaving] = useState<string>()
  const [issue, setIssue] = useState('')
  async function change(profile: import('../../../../shared/contracts').BrowserProfileSummary, agentAccess: boolean) {
    setSaving(profile.id)
    setIssue('')
    try {
      await api.browser.updateProfile(profile.id, { agentAccess }, profile.revision)
      await browserProfiles.refresh()
    } catch (error) {
      setIssue(profile.label + ' — ' + presentError(error))
    } finally {
      setSaving(undefined)
    }
  }
  return <>
    {list.reading && <p role="status">Reading Profiles…</p>}
    {list.profiles?.map(profile => <div className="context-line" key={profile.id}>
      <span>{profile.label}</span>
      {saving === profile.id && <span role="status">Saving…</span>}
      <Switch aria-label={`Agent access to ${profile.label}`} checked={profile.agentAccess !== false} disabled={!!saving}
        onChange={event => void change(profile, event.target.checked)} />
    </div>)}
    {(list.error || issue) && <p role="alert">{issue || list.error} <Button onClick={() => { setIssue(''); void browserProfiles.refresh() }}>Refresh Profiles</Button></p>}
  </>
}
