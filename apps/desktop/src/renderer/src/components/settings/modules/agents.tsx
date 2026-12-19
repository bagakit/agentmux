import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { BUILT_IN_AGENT_PROVIDER_IDS } from '@agentmux/core/provider-id'
import type { AgentExecutorConfig } from '../../../../../shared/contracts'
import { AgentSettingsPane } from '../AgentSettingsPane'
import type { SettingsModule } from '../settings-catalog'
import { saveConfigSlice } from '../save-config-slice'

const ThemeObjectAgentIcon = semanticIconComponent('object.agent')


// Provider search terms follow the Core source of truth.
const AGENT_PROVIDER_KEYWORDS = BUILT_IN_AGENT_PROVIDER_IDS.map((id) => id.toLowerCase()).join(' ')

async function saveExecutors(executors: Record<string, AgentExecutorConfig>, expected: Record<string, AgentExecutorConfig>) {
  const committed = await saveConfigSlice((current, value: Record<string, AgentExecutorConfig>) => ({ ...current, executors: value }), executors, expected)
  return committed.executors
}

export const agentsSettingsModule = {
  id: 'agents', archetype: 'library',
  wideContent: true,
  group: 'agents',
  title: 'Runtime',
  overviewShortcut: 2,
  description: 'Check Agent CLI capabilities on a Host and configure how new sessions launch.',
  subpages: [{ field: 'providers', title: 'Providers', description: 'Compare CLI capabilities and inspect Provider hooks on a Host.' }, { field: 'executors', title: 'Executors', description: 'Choose a global template or a Host executor to configure how new Sessions launch.' }],
  searchTargets: [
    { id: 'providers', title: 'Provider capabilities and Hooks', keywords: 'compare history streaming follow-up suggestions permissions resume adapter check update hook configuration workspace scope 供应商能力 模型提供商 钩子配置', kind: 'info' },
    { id: 'host-executors', title: 'Host Executors', keywords: 'register command configuration availability 主机执行器 命令可用性', kind: 'info' }
  ],
  icon: ThemeObjectAgentIcon,
  keywords: `${AGENT_PROVIDER_KEYWORDS} agent clis agents cli executor launch startup command launch profiles rotation fallback round robin least active 轮转 启动方式 回退 args env installed provider 运行时 命令行 执行器 启动参数 环境变量`,
  savedSummary(config) {
    const count = Object.keys(config.executors).length
    return `${count} ${count === 1 ? 'executor' : 'executors'}`
  },
  Pane({ config, active, executorId, navigationRequest, onSubpageChange }) {
    return <AgentSettingsPane config={config} onSave={saveExecutors} active={active} executorId={executorId} navigationRequest={navigationRequest} onSubpageChange={onSubpageChange} />
  }
} as const satisfies SettingsModule
