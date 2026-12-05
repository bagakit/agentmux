import type { SettingsPaneProps } from './settings-catalog'
import { TOPIC_DIRECTORY_INITIAL_VIEW_DEFAULT, TOPIC_DIRECTORY_INITIAL_VIEW_IDS, type TopicDirectoryInitialView } from '../../../../shared/contracts'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { useSettingDraft } from './use-setting-draft'
import topicArt from '@agentmux/client-ui/brand/illustrations/concepts/topic-atlas.png'
import './settings-concept-intro.css'
import '../../styles/settings-workflows.css'
import './settings-topic.css'
import { saveConfigSlice } from './save-config-slice'
import { TopicDirectoryAction } from './TopicDirectoryAction'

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
    <header><span>Default view for new panels</span><small>Saved: {saved === 'knowledge' ? 'Knowledge' : 'Topics'}</small></header>
    <fieldset className="settings-topic-default__choices" aria-label="Initial Topic directory view">
      {TOPIC_DIRECTORY_INITIAL_VIEW_IDS.map(value => <label key={value} data-selected={draft.value === value}>
        <input type="radio" name="topic-directory-initial-view" value={value} checked={draft.value === value} onChange={() => draft.setValue(value)} />
        <span><strong>{value === 'topics' ? 'Topics' : 'Knowledge'}</strong><small>{value === 'topics' ? 'Browse categories and discussions' : 'Search and read saved knowledge'}</small></span>
      </label>)}
    </fieldset>
    <p className="settings-workflows__note">Open panels keep their view, selection and reading position.</p>
    <SettingsSaveBar save={save} dirty={draft.dirty} resolution={draft} label="Save Topic default" onSave={() => void commit()} />
  </section>
}

export function TopicDirectorySettingsPane({ config, onClose }: Pick<SettingsPaneProps, 'config' | 'onClose'>) {
  return <div className="settings-pane-stack">
    <section className="settings-concept-intro" aria-label="Topic">
      <div className="settings-concept-intro__copy">
        <h3 className="settings-concept-intro__title">Organize discussions by Topic.</h3>
        <p className="settings-concept-intro__description">Group Topics by category, then save discoveries alongside the discussion. You can start without choosing a Project.</p>
      </div>
      <div className="settings-concept-intro__art" aria-hidden="true"><img src={topicArt} alt="" loading="lazy" decoding="async" draggable={false} /></div>
    </section>
    <TopicInitialViewSettings config={config} />
    <section className="settings-group" data-settings-field="topic-directory">
      <p className="settings-workflows__note">Open the directory to manage categories, continue a discussion or browse related files.</p>
      <TopicDirectoryAction config={config} onClose={onClose} />
    </section>
  </div>
}
