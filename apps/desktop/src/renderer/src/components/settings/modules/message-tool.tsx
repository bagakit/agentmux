import { type ComposerInputConfig } from '@agentmux/client-ui/composer-input-config'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { MessageToolInitialLayout } from '../../../../../shared/contracts'
import { MESSAGE_TOOL_INITIAL_LAYOUT_DEFAULT } from '../../../../../shared/contracts'
import { MessageToolSettingsPane } from '../MessageToolSettingsPane'
import type { SettingsModule } from '../settings-catalog'
import { saveConfigSlice } from '../save-config-slice'

async function saveInitialLayout(messageToolInitialLayout: MessageToolInitialLayout, expected: MessageToolInitialLayout): Promise<void> {
  await saveConfigSlice((current, value: MessageToolInitialLayout) => ({ ...current, messageToolInitialLayout: value }), messageToolInitialLayout, expected)
}

async function saveCollapseLongPastes(enabled: boolean, expected: boolean): Promise<void> {
  await saveConfigSlice((current, value: boolean) => ({ ...current, messageToolCollapseLongPastes: value }), enabled, expected)
}

async function saveCompletion(messageToolCompletion: ComposerInputConfig, expected: ComposerInputConfig): Promise<void> {
  await saveConfigSlice((current, value: ComposerInputConfig) => ({ ...current, messageToolCompletion: value }), messageToolCompletion, expected)
}

export const messageToolSettingsModule = {
  id: 'message-tool', archetype: 'preference',
  group: 'messages',
  title: 'User Input',
  description: 'Input layout, long pastes, shortcut prefixes, prompt suggestions and sending shortcuts.',
  icon: semanticIconComponent('object.user-input'),
  keywords: 'message tool composer user input initial layout one line two lines send immediately steer queue keyboard shortcuts enter draft skills commands files agents trigger prefix dollar slash at 技能 指令 文件 引用 快捷输入 用户输入 一行 两行 初始 发送 立即发送 快捷键',
  searchTargets: [
    { id: 'initial-layout', title: 'Initial layout', keywords: 'one line two lines input composer 输入布局 单行 双行' },
    { id: 'collapse-long-pastes', title: 'Collapse long pastes', keywords: 'paste collapse expand fold multiline text 粘贴 折叠 展开 多行 长文' },
    { id: 'completion-command', title: 'Commands prefix', keywords: 'shortcut input trigger symbol slash prompts 命令前缀 指令前缀' },
    { id: 'completion-skill', title: 'Skills prefix', keywords: 'shortcut input trigger symbol dollar 技能前缀' },
    { id: 'completion-reference', title: 'Mentions prefix', keywords: 'shortcut input trigger symbol at @ agents motes 提及前缀' },
    { id: 'completion-material', title: 'References prefix', keywords: 'shortcut input trigger symbol ampersand & files browser capsules recall knowledge 引用前缀 文件前缀' },
    { id: 'completion-keywords', title: 'Suggest saved prompts by keyword', keywords: 'shortcut input suggestions bare keyword 关键词建议 提示词建议' },
    { id: 'message-shortcuts', title: 'Keyboard shortcuts', keywords: 'sending enter steer queue draft 发送快捷键 立即发送 换行', kind: 'info' },
  ],
  savedSummary: config => `${(config.messageToolInitialLayout ?? MESSAGE_TOOL_INITIAL_LAYOUT_DEFAULT) === 'one-line' ? 'One-line' : 'Two-line'} input · Shortcut prefixes`,
  Pane({ config }) {
    return <MessageToolSettingsPane initialLayout={config.messageToolInitialLayout ?? MESSAGE_TOOL_INITIAL_LAYOUT_DEFAULT} onSave={saveInitialLayout}
      collapseLongPastes={config.messageToolCollapseLongPastes !== false} onSaveCollapseLongPastes={saveCollapseLongPastes}
      {...(config.messageToolCompletion ? { completion: config.messageToolCompletion } : {})} onSaveCompletion={saveCompletion} />
  }
} as const satisfies SettingsModule
