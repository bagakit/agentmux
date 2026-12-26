import { agentInteractionObservation } from '@agentmux/core/agent-interaction-state'
import { msUntilSemanticStatusStale, observeAgent, type AgentObservation } from '@agentmux/core/agent-status'
import type { SessionSnapshot } from '../../../shared/contracts'
import { nativeActivityConflicted } from '../../../shared/agent-native-source'

type AgentSnapshot = Extract<SessionSnapshot, { kind: 'agent' }>

/** The original structured Run can publish Activity. Freshness still comes from its observations. */
export function activityCapability(session: Pick<AgentSnapshot, 'capabilities' | 'structuredPromptInput'>): AgentSnapshot['capabilities']['timeline'] {
  return session.structuredPromptInput ? 'streaming' : session.capabilities.timeline
}

/** Only Core can disqualify a native source for activity attribution. */
export function activitySourceConflict(session: SessionSnapshot) {
  if (session.kind !== 'agent' || !nativeActivityConflicted(session)) return
  const state = session.nativeSourceObservation?.state
  return state === 'unknown' ? undefined : state
}

/** Child evidence belongs only to the original provider session in this exact Run. */
export function observedNativeSubagents(session: AgentSnapshot): AgentSnapshot['nativeSubagents'] {
  const roster = session.nativeSubagents, handle = session.nativeHandle
  const nativeId = handle ? handle.kind === 'provider' && handle.providerId === session.providerId ? handle.sessionId : undefined : session.nativeSessionId
  return roster && roster.providerId === session.providerId && roster.run.runId === session.control.run.runId &&
    roster.nativeSessionId === nativeId && !nativeActivityConflicted(session) ? roster : undefined
}

export function canObserveCurrentSubagents(session: AgentSnapshot): boolean {
  return session.processState === 'running' && !session.runUnobserved && session.status.state !== 'disconnected'
}

/** Wake the existing presentation clocks at the first individual working expiry. */
export function nativeSubagentRefreshDelay(session: AgentSnapshot, now: number): number {
  return canObserveCurrentSubagents(session) ? workingSubagentRefreshDelay(observedNativeSubagents(session), now) : 0
}

export function workingSubagentRefreshDelay(roster: AgentSnapshot['nativeSubagents'], now: number): number {
  let next = 0
  for (const child of roster?.sessions ?? []) {
    if (child.phase !== 'running' || child.state !== 'working') continue
    const delay = msUntilSemanticStatusStale({ state: child.state, observedAt: child.observedAt }, now)
    if (delay > 0 && (!next || delay < next)) next = delay
  }
  return next
}

/**
 * 桌面侧读同一份 Provider 观察合同——**不新建第二套判定**。
 *
 * 三条轴（进程活性 / 语义活性 / 就绪性）的收敛逻辑住在 Core 的 {@link observeAgent}（node-free 子路径
 * `@agentmux/core/agent-status`，与主进程、CLI 读的是同一个函数）。这里只做一件事：把渲染侧的
 * `SessionSnapshot` 归一到那个函数要的三条原始事实。若在渲染层自己再拼一份 `busy` 布尔，就正是本
 * Feature 要消灭的「声明了却各造一套」——同一个问题两处各判一次，加成员那天分岔。
 *
 * 输入形状刻意收成一个 agent Session：终端 Session 没有语义活性这层概念，调用方在传入前已按 kind 收窄。
 */
export function agentObservationInput(session: AgentSnapshot): Parameters<typeof observeAgent>[0] {
  const subagents = observedNativeSubagents(session)
  return {
    process: session.processState,
    status: session.status,
    retainedStatus: session.semanticStatus,
    nativeSourceConflict: nativeActivityConflicted(session),
    nativeMemberActivity: session.nativeMemberActivity,
    currentActivity: session.currentActivity,
    mainSessionActivity: session.mainSessionActivity,
    ...(subagents ? { subagentSessions: subagents } : {}),
    timelineCapability: activityCapability(session),
    ...agentInteractionObservation(session.pendingInteraction),
    terminalCapabilityUnverified: session.terminalCapability !== undefined
  }
}

export function observeAgentSession(session: AgentSnapshot, now: number): AgentObservation {
  return observeAgent(agentObservationInput(session), now)
}

/**
 * 一行状态点的 title/aria 说明——把三条轴各自的读数拼成一句人话，谁也不冒充谁。
 *
 * 这是"三轴不折叠"在用户可见文本上的落点：读到的是 `running · idle · ready` 这种三段式，而不是一个
 * 塌成一体的 `busy`。unsupported 与 unknown 在这里也如实分开显示。
 */
export function observationSummary(observation: AgentObservation): string {
  return `${observation.process} · ${observation.semantic} · ${observation.readiness}`
}
