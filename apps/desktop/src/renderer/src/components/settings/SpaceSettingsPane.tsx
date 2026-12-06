import { Switch } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { PROJECT_RAIL_DENSITY_DEFAULT, PROJECT_RAIL_DENSITY_IDS, type ProjectRailDensity } from '../../../../shared/contracts'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { useSettingDraftRecord } from './use-setting-draft'
import { SettingsDisclosure } from './SettingsDisclosure'
import { SpaceIntroduction } from './SettingsConceptIntro'
import { TopicDirectoryAction } from './TopicDirectoryAction'
import type { SettingsPaneProps } from './settings-catalog'
import '../../styles/settings-workflows.css'
import './settings-space.css'

const ThemeObjectFolderOpenIcon = semanticIconComponent('object.folder-open')

const MeshIcon = semanticIconComponent('object.relationships')

const DENSITY_LABELS = { default: 'Comfortable', compact: 'Compact', dense: 'Dense' } as const
export const projectRailDensityLabel = (value: ProjectRailDensity | undefined): string => DENSITY_LABELS[value ?? PROJECT_RAIL_DENSITY_DEFAULT]

export type SpacePreferences = { projectRailDensity: ProjectRailDensity; gitHistoryShowTime: boolean }

export function SpaceSettingsPane({ config, onClose, onSave, onNavigate }: Pick<SettingsPaneProps, 'config' | 'onClose' | 'onNavigate'> & {
  onSave(value: SpacePreferences, expected: SpacePreferences): Promise<void>
}) {
  const { projectRailDensity: density, gitHistoryShowTime: showHistoryTime } = config
  const saved = density ?? PROJECT_RAIL_DENSITY_DEFAULT
  const draft = useSettingDraftRecord({ projectRailDensity: saved, gitHistoryShowTime: showHistoryTime !== false }), saveState = useSettingsSave()
  async function save(): Promise<void> {
    const submitted = draft.beginSave()
    submitted.finish(await saveState.run(() => onSave(submitted.value, submitted.expected)))
  }
  return <div className="settings-pane-stack settings-space">
    <SpaceIntroduction />
    <div className="settings-workflows__destinations">
        <button type="button" data-settings-field="project-hosts" onClick={() => onNavigate('network-node', 'mesh-devices')}>
          <ThemeObjectFolderOpenIcon size={17} aria-hidden="true" /><span><strong>Find projects by Host</strong><small>In Node → Connections, select a Host and open Projects to see its folders and worktrees.</small></span>
        </button>
    </div>
    <section className="settings-group" data-settings-field="project-rail">
      <header><span>Project sidebar</span><small>Saved: {projectRailDensityLabel(saved)}</small></header>
      <fieldset className="settings-workflows__density"><legend>Project rail density</legend>
        {PROJECT_RAIL_DENSITY_IDS.map(value => <label key={value} data-selected={draft.value.projectRailDensity === value}>
          <span className="settings-workflows__rail-preview" data-density={value} aria-hidden="true">
            {['Workspace', 'Research', 'Tools'].map(name => <span key={name}><ThemeObjectFolderOpenIcon size={11} /><span>{name}</span></span>)}
          </span>
          <span className="settings-workflows__choice"><input type="radio" name="space-rail-density" value={value} checked={draft.value.projectRailDensity === value} onChange={() => draft.setField('projectRailDensity', value)} />{projectRailDensityLabel(value)}</span>
        </label>)}
      </fieldset>
      <p className="settings-workflows__note">Density changes row spacing. Projects, Topics and layouts stay in place.</p>
    </section>
    <section className="settings-group" data-settings-field="git-history-time">
      <header><span>Git History</span><small>Saved: {showHistoryTime !== false ? 'Time shown' : 'Time hidden'}</small></header>
      <label className="browser-automation-toggle">
        <Switch aria-label="Show commit time" checked={draft.value.gitHistoryShowTime} onChange={event => draft.setField('gitHistoryShowTime', event.target.checked)} />
        <span><strong>Show commit time</strong><small>Show recorded author time beside each commit in the history tree.</small></span>
      </label>
      <div className="settings-space__commit" aria-label="Git History display preview">
        <span>Example history</span>
        {[
          { hash: 'a1b2c3d', message: 'Refine project navigation', time: [10, 42] },
          { hash: 'f6e5d4c', message: 'Update sidebar spacing', time: [9, 58] }
        ].map(({ hash, message, time }) => <div key={hash}>
          <code>{hash}</code><strong>{message}</strong>
          {draft.value.gitHistoryShowTime && <time>{time.map(value => String(value).padStart(2, '0')).join(':')}</time>}
        </div>)}
      </div>
    </section>
    <SettingsSaveBar save={saveState} dirty={draft.dirty} resolution={draft} label="Save project display" onSave={() => void save()} />
    <SettingsDisclosure title="Project guide" description="Worktrees, branches and project knowledge">
      <p className="settings-workflows__note" data-settings-field="project-worktrees"><strong>Worktrees &amp; Branches.</strong> Open the project’s Git tools to switch branches or create a worktree.</p>
      <p className="settings-workflows__note" data-settings-field="project-knowledge"><strong>Project Knowledge.</strong> Open Markdown in Files to read or edit the original document. Use the Topic directory for discussions and saved knowledge.</p>
    </SettingsDisclosure>
    <section className="settings-group">
      <header><span>Related destinations</span></header>
      <div className="settings-workflows__destinations">
        <TopicDirectoryAction config={config} onClose={onClose} destination />
        <button type="button" data-workflows-manage="projects" onClick={() => onNavigate('hosts')}>
          <MeshIcon size={17} aria-hidden="true" /><span><strong>View Mesh</strong><small>Inspect network paths and devices.</small></span>
        </button>
      </div>
    </section>
  </div>
}
