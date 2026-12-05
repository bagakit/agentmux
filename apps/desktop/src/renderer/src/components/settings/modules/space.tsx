import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { SpaceSettingsPane, projectRailDensityLabel, type SpacePreferences } from '../SpaceSettingsPane'
import type { SettingsModule } from '../settings-catalog'
import { saveConfigSlice } from '../save-config-slice'

const ProjectIcon = semanticIconComponent('object.project')

async function savePreferences(value: SpacePreferences, expected: SpacePreferences): Promise<void> {
  await saveConfigSlice((current, preferences: SpacePreferences) => ({ ...current, ...preferences }), value, expected)
}

export const spaceSettingsModule = {
  id: 'space', archetype: 'preference', group: 'space', title: 'Project', icon: ProjectIcon,
  selectionAnimation: true,
  description: 'Set project rail density and Git history timestamps. Find folders and worktrees by Host.',
  keywords: 'work topic topics project projects density rail compact dense git history commit time date 项目 工作空间 文件夹',
  searchTargets: [
    { id: 'project-rail', title: 'Project rail density', keywords: 'comfortable compact dense sidebar 项目栏密度 侧栏密度' },
    { id: 'git-history-time', title: 'Show commit time', description: 'Show recorded author time in the Git History tree.', keywords: 'git history date timestamp 提交时间 提交历史' },
    { id: 'project-worktrees', title: 'Worktrees & Branches', keywords: 'worktree branch checkout 工作树 分支', kind: 'info' },
    { id: 'project-knowledge', title: 'Project Knowledge', keywords: 'markdown files 项目知识 文档', kind: 'info' },
    { id: 'project-hosts', title: 'Find projects by Host', keywords: 'connections 主机项目 已登记目录', kind: 'action' },
  ],
  savedSummary: config => `${projectRailDensityLabel(config.projectRailDensity)} project rail · Commit time ${config.gitHistoryShowTime !== false ? 'shown' : 'hidden'}`,
  Pane({ config, onClose, onNavigate }) {
    return <SpaceSettingsPane config={config} onClose={onClose} onSave={savePreferences} onNavigate={onNavigate} />
  }
} as const satisfies SettingsModule
