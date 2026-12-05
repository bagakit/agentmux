import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { WorkbenchRecoverySettingsPane } from '../WorkbenchRecoverySettingsPane'
import type { SettingsModule } from '../settings-catalog'

export const diagnosticsRecoverySettingsModule = {
  id: 'diagnostics-recovery', archetype: 'console', group: 'preferences',
  title: 'Diagnostics & recovery',
  description: 'Restore the local workbench, manage backup retention and inspect the Agent signing key.',
  icon: semanticIconComponent('object.session-recovery'),
  keywords: 'local data storage restore backup repair workbench sqlite diagnostics launcher bookmarks mesh 诊断 恢复 存储 修复 恢复数据 数据恢复 备份 恢复点',
  searchTargets: [
    { id: 'original-workbench-recovery', title: 'Recover the original workbench' },
    { id: 'agent-signing-key', title: 'Agent signing key', keywords: 'fingerprint route trust replace 签名 指纹 换钥' },
    { id: 'recovery-point-retention', title: 'Recovery point retention', keywords: 'backups ordinary restore window disk space 保留 恢复点 存储' },
  ],
  savedSummary: () => 'This Mac',
  Pane: WorkbenchRecoverySettingsPane
} as const satisfies SettingsModule
