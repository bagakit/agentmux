import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { openTopicDirectory } from '../../lib/topic-directory-navigation'
import { useAppStore } from '../../store'
import type { SettingsPaneProps } from './settings-catalog'
import { TOPIC_DIRECTORY_INITIAL_VIEW_DEFAULT, TOPIC_DIRECTORY_INITIAL_VIEW_IDS, type TopicDirectoryInitialView } from '../../../../shared/contracts'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { useSettingDraft } from './use-setting-draft'
import topicArt from '@agentmux/client-ui/brand/illustrations/concepts/topic-atlas.png'
import './settings-concept-intro.css'
import '../../styles/settings-workflows.css'
import './settings-topic.css'
import { saveConfigSlice } from './save-config-slice'

function TopicInitialViewSettings({ config }: Pick<SettingsPaneProps, 'config'>) {
  const saved = config.topicDirectoryInitialView ?? TOPIC_DIRECTORY_INITIAL_VIEW_DEFAULT
  const draft = useSettingDraft<TopicDirectoryInitialView>(saved), save = useSettingsSave()
  async function commit(): Promise<void> {
    const submitted = draft.beginSave()
    submitted.finish(await save.run(async () => {
      await saveConfigSlice((current, value: TopicDirectoryInitialView) => ({ ...current, topicDirectoryInitialView: value }), submitted.value, submitted.expected)
    }))
  }
  return <section className="settings-group settings-topic-default" data-settings-field="topic-directory-initial-view">
    <header><span>Initial directory view</span><small>Saved: {saved === 'knowledge' ? 'Knowledge' : 'Topics'}</small></header>
    <fieldset className="settings-topic-default__choices" aria-label="Initial Topic directory view">
      {TOPIC_DIRECTORY_INITIAL_VIEW_IDS.map(value => <label key={value} data-selected={draft.value === value}>
        <input type="radio" name="topic-directory-initial-view" value={value} checked={draft.value === value} onChange={() => draft.setValue(value)} />
        <span><strong>{value === 'topics' ? 'Topics' : 'Knowledge'}</strong><small>{value === 'topics' ? 'Browse categories and discussions' : 'Search and read saved knowledge'}</small></span>
      </label>)}
    </fieldset>
    <p className="settings-workflows__note">Applies when a new Topic directory panel opens. Your current view, selection and reading position stay as you left them.</p>
    <SettingsSaveBar save={save} dirty={draft.dirty} resolution={draft} label="Save Topic default" onSave={() => void commit()} />
  </section>
}

export function TopicDirectoryAction({ config, onClose }: Pick<SettingsPaneProps, 'config' | 'onClose'>) {
  const workspace = config.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
  return workspace ? <button type="button" className="small-button" data-open-topic-directory onClick={() => {
    onClose()
    void openTopicDirectory(workspace).catch(useAppStore.getState().reportError)
  }}>Open Topic directory</button> : <>
    <p className="settings-workflows__note" role="status">The Topic directory is not ready. Your existing work is available in Space.</p>
    <button type="button" className="small-button" onClick={() => { onClose(); useAppStore.getState().setMainSurface('workbench') }}>Open Space</button>
  </>
}

export function TopicDirectorySettingsPane({ config, onClose }: Pick<SettingsPaneProps, 'config' | 'onClose'>) {
  return <div className="settings-pane-stack">
    <section className="settings-concept-intro" aria-label="Topic">
      <div className="settings-concept-intro__copy">
        <h3 className="settings-concept-intro__title">Build knowledge around a Topic.</h3>
        <p className="settings-concept-intro__description">Bring related discussions, sources and discoveries into one Topic, with context you can return to.</p>
      </div>
      <div className="settings-concept-intro__art" aria-hidden="true"><img src={topicArt} alt="" loading="lazy" decoding="async" draggable={false} /></div>
    </section>
    <TopicInitialViewSettings config={config} />
    <section className="settings-group" data-settings-field="topic-directory">
      <header><span>Topic directory</span></header>
      <p className="settings-workflows__note">Manage categories and Topics, continue discussions, organize knowledge or open related files.</p>
      <TopicDirectoryAction config={config} onClose={onClose} />
    </section>
  </div>
}
