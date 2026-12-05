import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { AGENT_BUILT_IN_DERIVED_ACTIONS, type AgentDerivedActionsConfig } from '@agentmux/core/agent-derived-actions'
import { DerivedActionsSettingsPane } from '../DerivedActionsSettingsPane'
import type { SettingsModule } from '../settings-catalog'
import { saveConfigSlice } from '../save-config-slice'

const DerivedActionsIcon = semanticIconComponent('object.derived-actions')

// Absent keys stay absent: no custom actions and every official action visible is the default.
async function saveDerivedActions(next: AgentDerivedActionsConfig, expected: AgentDerivedActionsConfig): Promise<void> {
  await saveConfigSlice((current, value: AgentDerivedActionsConfig) => {
    const { agentDerivedActions: _drop, ...rest } = current
    return value.actions || value.hidden || value.handoffDefaults ? { ...rest, agentDerivedActions: value } : rest
  }, next, expected)
}

export const derivedActionsSettingsModule = {
  id: 'derived-actions', archetype: 'library',
  wideContent: true,
  group: 'agents',
  title: 'Derived actions',
  description: 'Manage actions for handing off work, forking conversations and passing on experience.',
  icon: DerivedActionsIcon,
  keywords: 'derive support matrix 支持矩阵 派生动作 工作交接 接手工作 接管工作 分叉对话 传递经验 自定义动作 derived action take over takeover fork current conversation pass on experience learning review second agent menu custom instruction handover handoff',
  savedSummary(config) {
    const shown = AGENT_BUILT_IN_DERIVED_ACTIONS.length - (config.agentDerivedActions?.hidden?.length ?? 0)
    const own = config.agentDerivedActions?.actions?.length ?? 0
    return `${shown} official · ${own} custom`
  },
  Pane({ config, active }) {
    return <DerivedActionsSettingsPane config={config} active={active} onSave={saveDerivedActions} />
  }
} as const satisfies SettingsModule
