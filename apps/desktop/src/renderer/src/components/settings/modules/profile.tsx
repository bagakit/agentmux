import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { resolveUserProfile, type UserProfile } from '@agentmux/host/mote-model'
import { ProfileSettingsPane } from '../ProfileSettingsPane'
import type { SettingsModule } from '../settings-catalog'
import { saveConfigSlice } from '../save-config-slice'

const HumanIcon = semanticIconComponent('object.human')


async function saveProfile(profile: UserProfile, expected: UserProfile): Promise<void> {
  await saveConfigSlice((current, value: UserProfile) => ({ ...current, profile: value }), profile, expected)
}

export const profileSettingsModule = {
  id: 'profile', archetype: 'preference', group: 'human-context', title: 'About Me',
  description: 'Your identity on this Mac and what you share with agents.', icon: HumanIcon,
  keywords: 'user human person avatar photo name about background collaboration identity profile context mote soul my profile 关于我 个人资料 我的资料',
  searchTargets: [
    { id: 'display-name', title: 'Display name', keywords: 'name identity nickname 显示名称 昵称' },
    { id: 'profile-photo', title: 'Profile photo', keywords: 'avatar change photo image 个人头像' },
    { id: 'profile-about', title: 'About you and how you work', keywords: 'background collaboration context' },
    { id: 'profile-sharing', title: 'Share with new agents and Motes', keywords: 'profile sharing name about introduction context Main subscriptions 分享个人介绍 新智能体 主对话 订阅' },
  ],
  savedSummary(config) {
    const profile = resolveUserProfile(config.profile)
    return profile.displayName || 'Name, photo and introduction'
  },
  Pane({ config, onNavigate }) { return <ProfileSettingsPane onNavigate={onNavigate} profile={config.profile} onSave={saveProfile} /> }
} as const satisfies SettingsModule
