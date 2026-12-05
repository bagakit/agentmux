import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { resolveComposerShortcuts } from '../../../../../shared/composer-shortcut-library'
import { ShortcutSettingsPane } from '../ShortcutSettingsPane'
import type { SettingsModule } from '../settings-catalog'

const ThemeObjectPromptIcon = semanticIconComponent('object.prompt')


export const promptsSettingsModule = {
  id: 'prompts', archetype: 'library',
  wideContent: true,
  group: 'messages',
  title: 'Prompts',
  overviewShortcut: 3,
  description: 'Create reusable instructions for all Providers or one Provider, then choose where they appear.',
  icon: ThemeObjectPromptIcon,
  keywords: 'message tool composer prompt preset shortcut keyword slash command snippet template library review changes summarize progress eli5 custom quick replies 提示词库 常用指令 斜杠命令 快捷回复 提示词模板',
  savedSummary(config) {
    const count = resolveComposerShortcuts(config).length
    return `${count} ${count === 1 ? 'prompt' : 'prompts'}`
  },
  Pane({ config, active, onNavigate }) {
    return <ShortcutSettingsPane config={config} active={active} onOpenGoals={() => onNavigate('goals')} />
  }
} as const satisfies SettingsModule
