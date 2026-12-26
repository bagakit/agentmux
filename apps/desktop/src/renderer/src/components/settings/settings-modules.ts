import { agentConnectorsSettingsModule } from './modules/agent-connectors'
import { slackSettingsModule } from './modules/slack'
import { telegramSettingsModule } from './modules/telegram'
import { discordSettingsModule } from './modules/discord'
import { larkSettingsModule } from './modules/lark'
import { createSettingsCatalog } from './settings-catalog'
import { appearanceSettingsModule } from './modules/appearance'
import { notificationsSettingsModule } from './modules/notifications'
import { browserSettingsModule } from './modules/browser'
import { browserProfilesSettingsModule } from './modules/browser-profiles'
import { capsuleSettingsModule } from './modules/capsule'
import { browserAgentControlSettingsModule } from './modules/browser-agent-control'
import { generalSettingsModule } from './modules/general'
import { diagnosticsRecoverySettingsModule } from './modules/diagnostics-recovery'
import { keyboardShortcutsSettingsModule } from './modules/keyboard-shortcuts'
import { agentsSettingsModule } from './modules/agents'
import { promptsSettingsModule } from './modules/prompts'
import { messageToolSettingsModule } from './modules/message-tool'
import { a2aSettingsModule } from './modules/a2a'
import { schedulesSettingsModule, hooksSettingsModule, mattersSettingsModule, progressSettingsModule, continuationSettingsModule, checkInSettingsModule } from './modules/automation'
import { profileSettingsModule } from './modules/profile'
import { humanConnectorsSettingsModule, humanAdapterSettingsModules, contextSourcesSettingsModule, contextSharingSettingsModule, contextAccessSettingsModule, contextSubscriptionsSettingsModule } from './modules/context'
import { focusSettingsModule } from './modules/focus'
import { networkNodeSettingsModule } from './modules/network-node'
import { devicesSettingsModule } from './modules/devices'
import { hostsSettingsModule } from './modules/hosts'
import { remoteExecutionSettingsModule } from './modules/remote-execution'
import { mobileSettingsModule } from './modules/mobile'
import { conversationSettingsModule } from './modules/conversation'
import { performanceSettingsModule, mobileConnectionSettingsModule, agentObservationSettingsModule, customToolkitSettingsModule } from './modules/toolkit'
import { spaceSettingsModule } from './modules/space'
import { goalsSettingsModule } from './modules/goals'
import { topicSettingsModule, motePromotionSettingsModule } from './modules/topic'
import { moteSettingsModule } from './modules/mote'
import { moteThreadsSettingsModule } from './modules/mote-threads'
import { surveySettingsModule } from './modules/survey'
import { notesSettingsModule } from './modules/notes'
import { continuitySettingsModule } from './modules/continuity'
import { derivedActionsSettingsModule } from './modules/derived-actions'

/** The only Renderer composition point. Registration preserves order within each group. */
export const settingsModules = [
  generalSettingsModule,
  appearanceSettingsModule,
  notificationsSettingsModule,
  keyboardShortcutsSettingsModule,
  diagnosticsRecoverySettingsModule,
  messageToolSettingsModule,
  conversationSettingsModule,
  promptsSettingsModule,
  capsuleSettingsModule,
  performanceSettingsModule,
  mobileConnectionSettingsModule,
  agentObservationSettingsModule,
  schedulesSettingsModule,
  hooksSettingsModule,
  mattersSettingsModule,
  progressSettingsModule,
  continuationSettingsModule,
  checkInSettingsModule,
  customToolkitSettingsModule,
  mobileSettingsModule,
  agentsSettingsModule,
  continuitySettingsModule,
  a2aSettingsModule,
  derivedActionsSettingsModule,
  profileSettingsModule,
  contextSourcesSettingsModule,
  contextSharingSettingsModule,
  contextAccessSettingsModule,
  moteSettingsModule,
  moteThreadsSettingsModule,
  motePromotionSettingsModule,
  contextSubscriptionsSettingsModule,
  agentConnectorsSettingsModule,
  humanConnectorsSettingsModule,
  larkSettingsModule,
  discordSettingsModule,
  telegramSettingsModule,
  slackSettingsModule,
  ...humanAdapterSettingsModules,
  focusSettingsModule,
  surveySettingsModule,
  goalsSettingsModule,
  notesSettingsModule,
  spaceSettingsModule,
  topicSettingsModule,
  browserSettingsModule,
  browserProfilesSettingsModule,
  browserAgentControlSettingsModule,
  remoteExecutionSettingsModule,
  hostsSettingsModule,
  devicesSettingsModule,
  networkNodeSettingsModule
] as const

export type SettingsSectionId = typeof settingsModules[number]['id']
export type SettingsPageId = 'overview' | SettingsSectionId

export const settingsCatalog = createSettingsCatalog(settingsModules)
export const visibleSettingsSections = settingsCatalog.visibleSections
export const settingsNavGroups = settingsCatalog.navGroups
