import { mintObjectId } from '@agentmux/core/object-id'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { api } from '../../../lib/api'
import {
  resolvePerformancePreferences, resolveMobileConnectionPreferences, resolveAgentObservationPreferences,
  type AgentObservationPreferences, type MobileConnectionPreferences, type PerformancePreferences
} from '../../../../../shared/toolkit-preferences'
import { BuiltinPerformanceSettings } from '../BuiltinPerformanceSettings'
import { BuiltinMobileConnectionSettings } from '../BuiltinMobileConnectionSettings'
import { BuiltinAgentObservationSettings } from '../BuiltinAgentObservationSettings'
import { CustomToolkitSettingsPane, type ReviewedTool } from '../CustomToolkitSettingsPane'
import type { SettingsModule } from '../settings-catalog'
import { saveConfigSlice } from '../save-config-slice'

async function savePerformance(performance: PerformancePreferences, expected: PerformancePreferences): Promise<void> {
  await saveConfigSlice((current, value: PerformancePreferences) => ({ ...current, toolkit: { ...current.toolkit, performance: value } }), performance, expected)
}

async function saveMobileConnection(mobileConnection: MobileConnectionPreferences, expected: MobileConnectionPreferences): Promise<void> {
  await saveConfigSlice((current, value: MobileConnectionPreferences) => ({ ...current, toolkit: { ...current.toolkit, mobileConnection: value } }), mobileConnection, expected)
}

async function saveAgentObservation(preferences: AgentObservationPreferences, expected: AgentObservationPreferences): Promise<void> {
  await saveConfigSlice((current, value: AgentObservationPreferences) => ({ ...current, toolkit: { ...current.toolkit, agentObservation: value } }), preferences, expected)
}

const visibility = (enabled: boolean) => enabled ? 'Shown in status bar' : 'Hidden from status bar'

export const performanceSettingsModule = {
  id: 'toolkit-performance', group: 'toolkit', archetype: 'preference',
  title: 'Performance', icon: semanticIconComponent('object.performance'),
  description: 'Choose which system and agent metrics appear in the status bar.',
  keywords: 'cpu memory rss process resource network disk 性能 内存 进程 网络 磁盘 状态栏',
  savedSummary: config => visibility(resolvePerformancePreferences(config).enabled),
  Pane: ({ config, active }) => <BuiltinPerformanceSettings active={active} performance={resolvePerformancePreferences(config)} onSave={savePerformance} />
} as const satisfies SettingsModule

export const mobileConnectionSettingsModule = {
  id: 'toolkit-mobile', group: 'toolkit', archetype: 'preference',
  title: 'Mobile shortcut', icon: semanticIconComponent('object.phone'),
  description: 'Customize the phone shortcut and active device count in the status bar.',
  keywords: 'mobile connection devices phone shortcut 手机 快捷入口 在线设备 状态栏',
  savedSummary: config => visibility(resolveMobileConnectionPreferences(config).enabled),
  Pane: ({ config, active }) => <BuiltinMobileConnectionSettings active={active} preferences={resolveMobileConnectionPreferences(config)} onSave={saveMobileConnection} />
} as const satisfies SettingsModule

export const agentObservationSettingsModule = {
  id: 'toolkit-observation', group: 'toolkit', archetype: 'preference',
  title: 'Agent observation', icon: semanticIconComponent('toolkit.agent'),
  description: 'Choose which agents and token rates to track in the status bar.',
  keywords: 'fleet session decode tps output input speed cache 智能体 观测 吞吐 解码 速度 缓存 状态栏',
  savedSummary: config => visibility(resolveAgentObservationPreferences(config).enabled),
  Pane: ({ config, active }) => <BuiltinAgentObservationSettings active={active} preferences={resolveAgentObservationPreferences(config)} onSave={saveAgentObservation} />
} as const satisfies SettingsModule

export const customToolkitSettingsModule = {
  id: 'toolkit-custom', group: 'toolkit', archetype: 'library',
  title: 'Custom', icon: semanticIconComponent('object.tool-library'), wideContent: true,
  description: 'Create scripts or install local packages for the status bar.',
  keywords: 'tools packages 工具库 状态栏 自定义工具 脚本 tui terminal shell javascript directory arguments icon label auth account usage quota reset 账号 账户 鉴权 用量 额度 重置',
  savedSummary(config) {
    const count = config.toolkit?.tools?.length ?? 0
    return count + (count === 1 ? ' custom tool' : ' custom tools')
  },
  Pane({ config, active, toolId, navigationRequest }) {
    return <CustomToolkitSettingsPane tools={config.toolkit?.tools ?? []} toolId={toolId} navigationRequest={navigationRequest} active={active}
      writer={{ add: async (id, value) => (await api.toolkit.add(id, value)).definition, update: async (id, changes, expected) => (await api.toolkit.update(id, changes, expected)).definition }}
      onRemoveTool={async (id, expected) => { await api.toolkit.remove(id, expected) }} onRunTool={runSavedTool} />
  }
} as const satisfies SettingsModule

async function runSavedTool(id: string, reviewed: ReviewedTool): Promise<string> {
  const snapshot = await api.toolkit.get(id)
  if (snapshot.kind !== 'script') throw new Error(snapshot.kind === 'package-unavailable' ? snapshot.reason : 'This tool is not a user script.')
  // Host captures package files separately. The editor reviewed the package
  // configuration, while run must still use the effective file revision.
  const current = snapshot.definition
  if (reviewed.kind === 'package' ? current.package?.configRevision !== reviewed.revision
    : current.package || current.revision !== reviewed.revision) {
    throw new Error('The saved tool changed. Review the updated tool in the library before running it again.')
  }
  if (snapshot.admission) throw new Error(snapshot.admission.state === 'unknown' ? 'Execution unconfirmed. Check this tool’s status before running again.' : 'This tool already has an execution in progress.')
  const result = await api.toolkit.run(id, { invocationId: mintObjectId(), expectedRevision: current.revision, expectedLatestExecutionId: snapshot.latestConfirmed?.executionId ?? null })
  if (result.kind !== 'script') throw new Error('The execution result could not be confirmed.')
  return result.state === 'unknown' ? 'Execution unconfirmed. Open this tool in the status bar to check its status.' : 'Execution admitted. View its actual result in the status bar.'
}
