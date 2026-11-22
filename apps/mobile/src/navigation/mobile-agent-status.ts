import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'

export type MobileAgentPresentation = NonNullable<AgentMuxSpaceCatalog['agentPresentation']>[number]
/** Bare legacy rows are usable only when the original spatial directory has one possible subject. */
export function mobilePresentationIndex(rows: readonly MobileAgentPresentation[] | undefined, regions: AgentMuxSpaceCatalog['regions'] = []) {
  const subjects = new Map<string, Set<string | null>>()
  for (const region of regions) if (region.agentSessionId) {
    const hosts = subjects.get(region.agentSessionId) ?? new Set()
    hosts.add(region.execution?.hostId ?? null); subjects.set(region.agentSessionId, hosts)
  }
  const byHost = new Map<string, MobileAgentPresentation>(), unique = new Map<string, MobileAgentPresentation | null>()
  for (const row of rows ?? []) {
    const id = row.agentSessionId
    if (row.hostId !== undefined) byHost.set(JSON.stringify([row.hostId, id]), row)
    unique.set(id, unique.has(id) ? null : row)
  }
  return {
    get(id: string | null | undefined, hostId?: string | null) {
      if (!id) return undefined
      const row = unique.get(id), hosts = subjects.get(id)
      if (hostId === undefined) return hosts && hosts.size > 1 ? undefined : row ?? undefined
      const exact = byHost.get(JSON.stringify([hostId, id]))
      if (exact) return exact
      return hostId !== null && row && row.hostId === undefined && (!hosts?.size || hosts.size === 1 && hosts.has(hostId)) ? row : undefined
    }
  }
}

/** Display density only. This never qualifies input, recovery, or Runtime health. */
export function ordinaryUnknownAgentStatus(presentation: MobileAgentPresentation | undefined, hasRequest = false): boolean {
  if (hasRequest || presentation?.group === 'attention' || presentation?.stateMark === 'attention' || presentation?.stateMark === 'error' ||
    presentation?.state === 'error' || presentation?.state === 'waiting' || presentation?.state === 'blocked') return false
  if (presentation?.group === 'working' || presentation?.group === 'results' || presentation?.stateMark === 'working' ||
    presentation?.stateMark === 'results' || presentation?.stateMark === 'interrupted' || presentation?.stateMark === 'recovery' ||
    presentation?.state === 'working' || presentation?.state === 'starting' || presentation?.state === 'exited') return false
  return !presentation || presentation.stateMark === 'unknown' || presentation.presenceUnknown === true ||
    presentation.state === 'unknown' || presentation.state === 'running' && !presentation.stateMark
}

const MARK_LABELS: Readonly<Record<NonNullable<MobileAgentPresentation['stateMark']>, string>> = {
  error: '出错', attention: '需要你', working: '执行中', results: '有新结果', unknown: '状态未确认',
  interrupted: '已中断', recovery: '可恢复', idle: '空闲'
}
const STATE_LABELS: Readonly<Record<string, string>> = {
  working: '执行中', waiting: '等待输入', blocked: '需要处理', done: '已完成', error: '出错', exited: '已结束',
  starting: '启动中', running: '状态未确认', disconnected: '断开'
}

/**
 * The phone's own words for a row's state, from the typed mark and state. The shared presentation
 * label is written for Desktop; phone rows and status details use the same local vocabulary.
 */
export function mobileAgentStateLabel(presentation: MobileAgentPresentation | undefined): string {
  if (!presentation) return '状态未确认'
  if (presentation.state === 'waiting' || presentation.state === 'blocked') return STATE_LABELS[presentation.state]!
  if (presentation.state === 'done' && presentation.stateMark !== 'results') return STATE_LABELS.done!
  return presentation.stateMark ? MARK_LABELS[presentation.stateMark] : STATE_LABELS[presentation.state] ?? '状态未确认'
}
