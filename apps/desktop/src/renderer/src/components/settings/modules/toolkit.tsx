import { mintObjectId } from '@agentmux/core/object-id'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { api } from '../../../lib/api'
import {
  resolvePerformancePreferences, resolveMobileConnectionPreferences, resolveAgentObservationPreferences,
  type AgentObservationPreferences, type MobileConnectionPreferences, type PerformancePreferences
} from '../../../../../shared/toolkit-preferences'
import { ToolkitSettingsPane, type ReviewedTool } from '../ToolkitSettingsPane'
import type { SettingsModule } from '../settings-catalog'
import { saveConfigSlice } from '../save-config-slice'

const ThemeObjectToolsIcon = semanticIconComponent('object.tool-library')


async function savePerformance(performance: PerformancePreferences, expected: PerformancePreferences): Promise<void> {
  await saveConfigSlice((current, value: PerformancePreferences) => ({ ...current, toolkit: { ...current.toolkit, performance: value } }), performance, expected)
}

async function saveMobileConnection(mobileConnection: MobileConnectionPreferences, expected: MobileConnectionPreferences): Promise<void> {
  await saveConfigSlice((current, value: MobileConnectionPreferences) => ({ ...current, toolkit: { ...current.toolkit, mobileConnection: value } }), mobileConnection, expected)
}

async function saveAgentObservation(preferences: AgentObservationPreferences, expected: AgentObservationPreferences): Promise<void> {
  await saveConfigSlice((current, value: AgentObservationPreferences) => ({ ...current, toolkit: { ...current.toolkit, agentObservation: value } }), preferences, expected)
}

function userToolCount(count: number) {
  return `${count} ${count === 1 ? 'user tool' : 'user tools'}`
}

export const toolkitSettingsModule = {
  id: 'toolkit', archetype: 'library', group: 'toolkit', title: 'Toolkit Library', icon: ThemeObjectToolsIcon,
  wideContent: true,
  description: 'Manage status bar tools, local scripts and extension packages.',
  keywords: 'mods extensions packages 工具库 状态栏 扩展包 自定义工具 脚本 性能 performance cpu memory rss process resource toolkit tool built in tui terminal shell script javascript directory arguments status bar icon label phone mobile connection device 手机 连接 设备 状态 auth account usage quota reset 账号 账户 鉴权 用量 额度 重置 agent observation fleet session decode tps output speed 观测 吞吐 解码 速度',
  compactSummary: config => userToolCount(config.toolkit?.tools?.length ?? 0),
  savedSummary(config) {
    const preferences = resolvePerformancePreferences(config)
    const mobile = resolveMobileConnectionPreferences(config)
    const observation = resolveAgentObservationPreferences(config)
    const count = config.toolkit?.tools?.length ?? 0
    return `${userToolCount(count)} · ${preferences.enabled ? 'Performance available' : 'Performance hidden'} · ${mobile.enabled ? 'Phone connection available' : 'Phone connection hidden'} · ${observation.enabled ? 'Agent observation available' : 'Agent observation hidden'}`
  },
  Pane({ config, active, toolId, navigationRequest }) {
    return <ToolkitSettingsPane mobileConnection={resolveMobileConnectionPreferences(config)} onSaveMobileConnection={saveMobileConnection} performance={resolvePerformancePreferences(config)} agentObservation={resolveAgentObservationPreferences(config)} onSaveAgentObservation={saveAgentObservation} tools={config.toolkit?.tools ?? []} toolId={toolId} navigationRequest={navigationRequest} active={active} onSave={savePerformance}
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
