import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { requestPmoTeamsTopicFloatingOpen } from '../../../lib/pmo-teams-topic-floating'
import { MOTE_DIRECTORY_AVATAR_SIZE_DEFAULT } from '../../../../../shared/contracts'
import { MoteDirectorySettingsPane, moteDirectoryViewLabel, type MoteDirectoryDisplay } from '../MoteDirectorySettingsPane'
import type { SettingsModule } from '../settings-catalog'
import { saveConfigSlice } from '../save-config-slice'

const MoteIcon = semanticIconComponent('object.mote')


export const moteSettingsModule = {
  id: 'mote', archetype: 'preference', group: 'mote', title: 'Motes', icon: MoteIcon,
  description: 'Choose how the Mote directory looks or open a Mote’s profile.',
  keywords: 'mote collaborator collaborators profile roles soul avatar directory list view size 伙伴名册 伙伴档案 伙伴头像',
  searchTargets: [
    { id: 'mote-directory-view', title: 'Directory view', keywords: 'list collaborators 伙伴名册 目录视图 列表' },
    { id: 'mote-avatar-size', title: 'Avatar size', keywords: 'mote size 伙伴头像尺寸 头像大小' },
    { id: 'mote-profiles', title: 'Open Motes to edit profiles and SOUL', keywords: 'avatar behavior 伙伴档案 人格 角色', kind: 'action' }
  ],
  savedSummary: config => `${moteDirectoryViewLabel(config.moteDirectoryView)} · ${config.moteDirectoryAvatarSize ?? MOTE_DIRECTORY_AVATAR_SIZE_DEFAULT} px`,
  Pane({ config, onClose }) {
    async function saveView(value: MoteDirectoryDisplay, expected: MoteDirectoryDisplay): Promise<void> {
      await saveConfigSlice((current, display: MoteDirectoryDisplay) => ({ ...current, moteDirectoryView: display.view, moteDirectoryAvatarSize: display.avatarSize }), value, expected)
    }
    return <MoteDirectorySettingsPane view={config.moteDirectoryView} avatarSize={config.moteDirectoryAvatarSize} onSave={saveView}
      onOpen={() => { onClose(); requestPmoTeamsTopicFloatingOpen() }} />
  }
} as const satisfies SettingsModule
