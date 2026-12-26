import { useContext, useMemo } from 'react'
import { ClientUiProvider, useClientUiPlatform } from '@agentmux/client-ui/platform'
import { semanticIconComponent, SemanticIcon } from '@agentmux/client-ui/icons'
import { ConversationMessage } from '@agentmux/client-ui/components/ConversationMessage'
import { resolveComposerInputConfig } from '@agentmux/client-ui/composer-input-config'
import { DEFAULT_THEME_ID, getThemeCatalog } from '@agentmux/client-ui/theme'
import { Button } from '@agentmux/client-ui/components/Button'
import { APP_APPEARANCE_DEFAULT, MESSAGE_TOOL_INITIAL_LAYOUT_DEFAULT } from '../../../../../shared/contracts'
import type { SettingsModule } from '../settings-catalog'
import { DocumentationNavigation } from '../../documentation/DocumentationNavigation'
import { CONVERSATION_DETAIL_LABELS, resolveConversationDetailLevel } from '@agentmux/client-ui/conversation-detail-level'
import { useSettingDraftRecord } from '../use-setting-draft'
import { SettingsSaveBar, useSettingsSave } from '../SettingsSaveBar'
import { saveConfigSlice } from '../save-config-slice'
import { configValuesEqual } from '../../../../../shared/config-edit'
import { ConversationImageTemplates } from '../ConversationImageTemplates'
import { ConversationPreferences, type ConversationValues } from '../ConversationPreferences'
import '../conversation-settings.css'

export const conversationSettingsModule = {
  id: 'inapp-conversation', archetype: 'preference',
  group: 'messages',
  title: 'Conversation',
  description: 'Choose conversation details, send receipts and a template for exported images.',
  icon: semanticIconComponent('object.conversations'),
  keywords: 'inapp in-app conversation activity terminal view reading input messages 对话 应用内 阅读 消息',
  searchTargets: [
    { id: 'reading-detail', title: 'Conversation detail', keywords: 'detail simple snapshot subagent system usage 对话详情 简洁 快照 协作 系统 用量' },
    { id: 'send-receipts', title: 'Send receipts', keywords: 'sending confirmed received compact keep hide 发送回执 消息回执 发消息 接收 核实 弱化 隐藏' },
    { id: 'image-template', title: 'Image template', keywords: 'image style PNG copy save export table code Mermaid 图片模板 图片模版 视觉模板 视觉模版 样式 表格 代码 复制图片 保存图片 导出 水印' },
    { id: 'conversation-view', title: 'Conversation view', keywords: 'activity terminal switch mode 对话视图 终端视图', kind: 'info' },
    { id: 'input-preferences', title: 'User Input', keywords: 'layout shortcut input prefixes', kind: 'action' },
    { id: 'appearance-preferences', title: 'Appearance', keywords: 'theme application typography', kind: 'action' },
    { id: 'references', title: 'Keyboard shortcuts and amux Protocols', keywords: 'read-only reference message format', kind: 'action' },
  ],
  savedSummary: config => {
    const level = resolveConversationDetailLevel(config.appearance.conversationDetailLevel)
    const label = CONVERSATION_DETAIL_LABELS[level]
    return level === 'simple' ? label.description : label.title
  },
  Pane({ config, onNavigate, active }) {
    const documentation = useContext(DocumentationNavigation)!
    const host = useClientUiPlatform()
    const platform = useMemo(() => ({ ...host, renderMessageAvatar: () => <SemanticIcon name="object.conversations" size={13} aria-hidden="true" /> }), [host])
    const completion = resolveComposerInputConfig(config.messageToolCompletion)
    const layout = config.messageToolInitialLayout ?? MESSAGE_TOOL_INITIAL_LAYOUT_DEFAULT
    const appearance = config.appearance.appAppearance ?? APP_APPEARANCE_DEFAULT
    const theme = getThemeCatalog(config.appearance.customThemes).items.find(item => item.id === (config.appearance.themeId ?? DEFAULT_THEME_ID))
    const question = 'Summarize the proposed changes.'
    const answer = 'The input keeps your draft while you switch views. **Review the changes** before sending the next message.'
    const draft = useSettingDraftRecord<ConversationValues>({ level: config.appearance.conversationDetailLevel,
      imageTemplate: config.appearance.conversationImageTemplate,
      showReceipts: config.appearance.conversationShowSendReceipts, confirmedReceipt: config.appearance.conversationConfirmedSendReceipt }, configValuesEqual)
    const save = useSettingsSave()
    async function commit() {
      const submitted = draft.beginSave()
      const committed = await save.run(async () => {
        await saveConfigSlice((current, value: ConversationValues) => ({ ...current, appearance: { ...current.appearance,
          conversationImageTemplate: value.imageTemplate,
          conversationDetailLevel: value.level, conversationShowSendReceipts: value.showReceipts, conversationConfirmedSendReceipt: value.confirmedReceipt } }), submitted.value, submitted.expected)
      })
      submitted.finish(committed)
    }
    return <div className="settings-pane-stack conversation-settings" data-conversation-settings>
      <ConversationPreferences value={draft.value} onChange={draft.setField} active={active} />
      <ConversationImageTemplates value={draft.value.imageTemplate} icon={config.appearance.appIcon} active={active}
        onChange={value => draft.setField('imageTemplate', value)} />
      <details className="conversation-settings__view-guide"><summary>Activity and Terminal share one Session</summary>
      <section className="conversation-settings__intro" data-settings-field="conversation-view">
        <p className="settings-group-note">Switch views with Show Activity or Show Terminal in the Agent’s input toolbar.</p>
        <div className="conversation-settings__session" aria-label="View relationship">
          <SemanticIcon name="object.agent" size={17} aria-hidden="true" />
          <strong>One Agent Session</strong><span>Same conversation · Same input draft</span>
        </div>
        <div className="conversation-settings__views" aria-label="Conversation view examples">
          <figure className="conversation-settings__view" data-example-view="activity"><figcaption><SemanticIcon name="object.conversations" size={15} aria-hidden="true" /><strong>Activity</strong><span>Reading example</span></figcaption>
            <div className="conversation-settings__activity"><ClientUiProvider platform={platform}><ConversationMessage content={question} speaker={{ role: 'human', id: 'conversation-example-human' }} name="You" messageId="conversation-example-question" compact expandedContent detailsOnlyMetadata />
              <ConversationMessage content={answer} speaker={{ role: 'agent', id: 'conversation-example-agent' }} name="Review" messageId="conversation-example-answer" compact expandedContent detailsOnlyMetadata /></ClientUiProvider></div>
          </figure>
          <figure className="conversation-settings__view" data-example-view="terminal"><figcaption><SemanticIcon name="object.terminal" size={15} aria-hidden="true" /><strong>Terminal</strong><span>Text example</span></figcaption>
            <div className="conversation-settings__terminal"><p><b>You</b><span>{question}</span></p><p><b>Review</b><span>{answer}</span></p></div>
          </figure>
        </div>
        <p className="conversation-settings__example-note">Illustrative content, not a live Session. The terminal’s actual display is provided by the Agent CLI.</p>
      </section>
      </details>
      <section className="conversation-settings__destination" data-settings-field="input-preferences">
        <div><h3>User Input</h3>
        <p className="settings-group-note">Shared by every view using the same message input.</p>
        <div className="conversation-settings__saved" data-conversation-input-summary><span>{layout === 'one-line' ? 'One line' : 'Two lines'}</span><span>Commands <kbd>{completion.command ?? 'Off'}</kbd></span><span>Skills <kbd>{completion.skill ?? 'Off'}</kbd></span><span>Mentions <kbd>{completion.reference ?? 'Off'}</kbd></span><span>References <kbd>{completion.material ?? 'Off'}</kbd></span></div></div>
        <Button type="button" onClick={() => onNavigate('message-tool')}>Open User Input</Button>
      </section>
      <section className="conversation-settings__destination" data-settings-field="appearance-preferences">
        <div><h3>Appearance</h3>
        <p className="settings-group-note">Shared app colors, typography and reading density.</p>
        <div className="conversation-settings__saved" data-conversation-appearance-summary><span>{theme?.value.name ?? 'Unavailable theme'}</span><span>{appearance[0]!.toUpperCase() + appearance.slice(1)} appearance</span></div></div>
        <Button type="button" onClick={() => onNavigate('appearance')}>Open Appearance</Button>
      </section>
      <section className="conversation-settings__references" data-settings-field="references">
        <h3>Reading & controls</h3>
        <p className="settings-group-note">Read the existing keyboard bindings and supported message formats.</p>
        <div className="settings-workflows__inline-action">
          <Button type="button" onClick={() => onNavigate('keyboard-shortcuts')}>Open Keyboard shortcuts</Button>
          <Button type="button" onClick={() => documentation.open()}>Open amux Protocols</Button>
        </div>
      </section>
      <SettingsSaveBar save={save} dirty={draft.dirty} resolution={draft} onSave={() => void commit()} />
    </div>
  }
} as const satisfies SettingsModule
