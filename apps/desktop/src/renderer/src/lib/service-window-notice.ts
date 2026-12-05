import type { AgentMuxRunState } from '@agentmux/core'
import type { SessionSnapshot, TerminalSessionSnapshot } from '../../../shared/contracts'
import { CONNECTION_UNRECOVERABLE_DETAIL, CONNECTION_RETRYING_DETAIL } from './session-state'
import { runEndedByRuntimeRestart } from './session-recovery-banner'

/**
 * 服务窗（AGENTS.md《健康能力与未知状态》）的判定层：一处失败在阻断用户之前，先分清它是哪一种。
 *
 * 这一层是纯函数，因为要害不是渲染，是**分类**——判据是「Agent 还能干活吗」，不是「我们的检查
 * 过了吗」。同一次超时，进程还活着就是我们的流程坏了（放行 + 提醒），进程退了才是 Agent 坏了
 * （阻断诚实）；分不清时如实说分不清，绝不猜一个再照着做。这些取舍写在 useEffect 里没有断言够
 * 得着（本仓库测试用 renderToStaticMarkup，不跑 effect），拎成纯函数后每一条都能被直接断言。
 */

/**
 * Agent 自身的存活判定——**这才是判据**，与「我们的步骤过没过」分开。
 *
 * `unknown` 是一等状态，不是缺省：分不清是 Agent 死了还是我们的流程断了时，必须如实报 unknown，
 * 由类型强制它不能被 `default` 悄悄折进「完全好的」。
 */
type AgentViability = 'alive' | 'dead' | 'unknown'

/**
 * 从进程事实映出 Agent 的存活判定——**唯一一处**，四个渲染点共用。
 *
 * 判据是「进程还在跑吗」，不是「我们的连接/步骤过了吗」：`running` 是活着（第 2 类，放行 + 提醒），
 * `exited` 是死了（第 1 类，交给恢复横幅），`interrupted`（连接断了、进程既非明确在跑也非明确退出）
 * 是分不清——`unknown` 是一等状态，绝不折进 alive 或 dead。
 *
 * 用 `Record<AgentMuxRunState, …>` 总映射而不是 switch/ternary，是因为这**就是验收判据**：给
 * `AgentMuxRunState` 加一个成员，这张表少一格会让 tsc 变红，而不是安静落进某个 `default`/末尾三元
 * 分支被当成 `unknown`。此前这段映射在四处手抄，任何一处写错都无编译器、无测试拦得住。
 */
const AGENT_VIABILITY_BY_PROCESS_STATE: Record<AgentMuxRunState, AgentViability> = {
  running: 'alive',
  exited: 'dead',
  interrupted: 'unknown'
}

export function agentViabilityFromProcessState(processState: AgentMuxRunState, observationAvailable = true): AgentViability {
  const last = AGENT_VIABILITY_BY_PROCESS_STATE[processState]
  return !observationAvailable && last === 'alive' ? 'unknown' : last
}

/**
 * 我们的一个中间步骤。三段文案就是服务窗要说清的三件事：哪一步没走通、现在按什么状态在跑、
 * 要恢复完整能力该做什么。
 */
type ProcessStep = {
  /** 步骤名（名词短语），分类器据此拼出「X didn't complete」。 */
  label: string
  /** 放行之后 Session 以什么状态在跑（第 2 类用）。 */
  degradedMode: string
  /** 恢复完整能力的具体动作。 */
  restore: string
}

/**
 * 一个步骤的结局。步骤走通了就没有可分类的失败；没走通才进入分类，且必须带上 Agent 的存活判定。
 * 用 discriminated union 让「走通了」这一支根本不需要提供文案——没有失败就没有服务窗。
 *
 * 导出是因为消费方不止一个（握手降级、终端揭示超时……），它们各自把自己那一步映成这个类型，
 * 再共用下面的分类器。让每个消费方自带一份等价定义，等于让「什么算一次失败」有第二个说法。
 */
export type StepOutcome =
  | { completed: true }
  | { completed: false; step: ProcessStep; agentViability: AgentViability }

/** 服务窗要显示的三行。 */
type ServiceNotice = {
  /** 哪一步没走通。 */
  step: string
  /** 现在按什么状态在跑。 */
  mode: string
  /** 要恢复完整能力该做什么。 */
  restore: string
}

/**
 * 四种归类。前三种是原则里的「完全坏了 / 我们的流程坏了 / 完全好的」，第四种「分不清」是原则
 * 明令必须显式存在、不能当成好的那一类。只有会渲染服务窗的两类带 `notice`。
 */
type ServiceNoticeClass =
  | { kind: 'agent-broken' } // 完全坏了：Agent 本身不行了，阻断是诚实的——服务窗不接手（既有恢复横幅承载）。
  | { kind: 'process-degraded'; notice: ServiceNotice } // 我们的流程坏了：放行 + 提醒。
  | { kind: 'indeterminate'; notice: ServiceNotice } // 分不清：不阻断、不静默，如实说分不清。
  | { kind: 'healthy' } // 完全好的：不打扰。

export type ServiceNoticeKind = ServiceNoticeClass['kind']

/** 会渲染成服务窗的那两类——它们各自带一条 notice。 */
export type RenderableServiceNotice = Extract<ServiceNoticeClass, { notice: ServiceNotice }>

/**
 * 把一个步骤结局分成四类。
 *
 * `agentViability` 的 switch **没有 default**：这是原则「不许把未知当成好的」的类型级兑现——
 * 少写一个分支会编译不过，而不是安静地漏成 healthy。
 */
export function classifyServiceNotice(outcome: StepOutcome, observationAvailable = true): ServiceNoticeClass {
  // 步骤走通了：我们没有制造任何失败，不打扰。
  if (outcome.completed) return { kind: 'healthy' }

  const { step } = outcome
  const agentViability = !observationAvailable && outcome.agentViability === 'alive' ? 'unknown' : outcome.agentViability
  switch (agentViability) {
    case 'dead':
      // 完全坏了。服务窗不接手：一个死掉的 Agent，阻断本身就是诚实的，由既有恢复横幅承载。
      return { kind: 'agent-broken' }
    case 'alive':
      // Agent 活得好好的，是我们的流程坏了。绝不阻断——放行，同时把状态说清楚。
      return {
        kind: 'process-degraded',
        notice: {
          step: `${step.label} didn’t complete`,
          mode: step.degradedMode,
          restore: step.restore
        }
      }
    case 'unknown':
      // 分不清是哪一类。不阻断（没证据说 Agent 死了），也不静默（没证据说它好着）——如实说分不清。
      return {
        kind: 'indeterminate',
        notice: {
          step: `${step.label} didn’t complete`,
          mode: `${outcome.agentViability === 'unknown' ? `${step.degradedMode} ` : ''}Current Agent availability is unconfirmed; the original Session and available controls are kept.`,
          restore: step.restore
        }
      }
  }
}

/**
 * 从归类里取出要渲染的服务窗，healthy 与 agent-broken 得到 null。
 *
 * 「哪些类要渲染」是一个判定，所以留在这一层被断言，而不是散在组件的 JSX 里：第 2 类与分不清
 * 都必须非 null（绝不静默），完全好的与完全坏了都为 null（前者不打扰，后者由恢复横幅承载）。
 */
export function serviceNoticeToRender(classification: ServiceNoticeClass): RenderableServiceNotice | null {
  return 'notice' in classification ? classification : null
}

/**
 * 每一类通报的音量。**档位是分类的派生值**——不由调用点各自挑，也不另起第二个枚举：kind 已 1:1 承载
 * 存活判定（`process-degraded`⟸alive、`indeterminate`⟸unknown、`agent-broken`⟸dead），按 kind 映射
 * 就是「由 agentViability 推导」。用 `Record` 总映射的理由同 `AGENT_VIABILITY_BY_PROCESS_STATE`（见上）：
 * 新增一类会让 tsc 变红。`assertive` 只给 dead，alive/unknown 都 `polite`——降级轻声说，不喊狼来了。
 *
 * 服务窗只渲染流程降级与未知；统一 NotificationItem 和窗口内新事件公告也消费本映射。
 * 原 Session 订阅仅将 Core 已确认的当前 Run 崩溃标为 agent-broken，Store 保留该元数据。
 * 通用 reportError 默认 indeterminate，流程失败、用户停止和未知退出不能因错误展示被升为崩溃。
 *
 * f-25n8fzxzw 的处置：它的诊断（重连失败后字进沉默终端）成立，但它开的方子（status==='error' 时
 * canSubmit=false）是 RED-LINES.md 的红线，已由 8a62269b 反向钉死。它的真实残值是「把降级如实告知」
 * 那一半（T-002），并入本 feature，不单独立项，也不在此重演那个被否决的置灰。
 */
type ServiceNoticeAriaLive = 'polite' | 'assertive'

const SERVICE_NOTICE_ARIA_LIVE: Record<ServiceNoticeClass['kind'], ServiceNoticeAriaLive> = {
  healthy: 'polite',
  'process-degraded': 'polite',
  indeterminate: 'polite',
  'agent-broken': 'assertive'
}

/** 通报音量：由 kind（承载存活判定）派生，组件消费而非自行重算。 */
export function serviceNoticeAriaLive(kind: ServiceNoticeClass['kind']): ServiceNoticeAriaLive {
  return SERVICE_NOTICE_ARIA_LIVE[kind]
}

const serviceNoticeTones = { healthy: 'info', 'process-degraded': 'warning', indeterminate: 'unknown', 'agent-broken': 'error' } as const
export const serviceNoticeTone = (kind: ServiceNoticeKind) => serviceNoticeTones[kind]

/**
 * 一个真实渲染点用到的映射：把 Agent Session 的诚实事实映成一个步骤结局。
 *
 * 先读 Core 落下的 durable marker（下面的 handshake-timeout、reattach-failed 分支——它们比推断出的
 * status 更权威，且挺过快照刷新），再退到 status：Agent 报 `disconnected`——我们与它的连接断了。它自己
 * 还活着吗？**看进程，不看我们的连接**：进程在跑就是第 2 类（连接断了、Agent 没坏），进程退了才是第 1 类，
 * 既非在跑也非退出（interrupted）就是分不清。非 Agent、或没有任何失败信号的，都是走通了——不打扰。
 *
 * 「重启后会话恢复」是唯一还没接线的消费者：它落地后会在这里多加一个自己的 marker 分支，共用同一存活判定。
 */
/** Revisions and byte counters are diagnostics, not a new notice cause. */
export function nativeSessionServiceCause(session: TerminalSessionSnapshot, service = session.nativeService): string {
  return JSON.stringify([service?.owner, service?.output, service?.input.phase, service?.terminalFault?.stage])
}

export function nativeSessionServiceOutcome(session: TerminalSessionSnapshot, service = session.nativeService, observationAvailable = true): StepOutcome {
  if (!service) return { completed: true }
  const unavailable = [
    service.owner.type === 'stopped' && service.owner.reason !== 'historical' ? 'owner stopped' : null,
    service.output.type === 'unavailable' && service.output.reason !== 'historical' ? 'original output unavailable' : null,
    service.input.phase.type === 'unavailable' && service.input.phase.reason !== 'historical' ? 'input unavailable' : null,
    service.terminalFault ? `terminal view ${service.terminalFault.stage} at byte ${service.terminalFault.throughByte}` : null
  ].filter((value): value is string => value !== null)
  if (!unavailable.length && service.output.type === 'backpressured') return {
    completed: false, agentViability: agentViabilityFromProcessState(session.processState, observationAvailable && session.status.state !== 'disconnected'), step: {
      label: 'Serving output under resource pressure',
      degradedMode: `${observationAvailable && session.status.state !== 'disconnected' ? 'Output progress is paused by resource pressure.' : 'Last Native output observation reported backpressure.'} The Run was last observed ${session.processState}; input was last observed ${service.input.phase.type}. This does not confirm saved output or input delivery.`,
      restore: 'Check Runtime storage and resource status and release constrained resources. This notice clears when output serves again. Keep this Session and do not resend unconfirmed input.'
    }
  }
  if (!unavailable.length) return { completed: true }
  return { completed: false, agentViability: agentViabilityFromProcessState(session.processState, observationAvailable && session.status.state !== 'disconnected'), step: {
    label: service.output.type === 'backpressured' ? 'Native terminal service under output resource pressure' : 'Native terminal service',
    degradedMode: `${unavailable.join('; ')}${service.output.type === 'backpressured' ? '; original output under resource pressure' : ''}. The child was last observed ${session.processState}. Original output, input delivery and terminal rendering remain separate facts.`,
    restore: 'Keep this Session and refresh its original service observation. Restore the unavailable lane before using it; do not resend unconfirmed input.'
  } }
}

export function hookIngressServiceOutcome(session: TerminalSessionSnapshot): StepOutcome {
  const failure = session.kind === 'agent' ? session.hookIngressObservation : undefined
  if (!failure || failure.run.runId !== session.control.run.runId) return { completed: true }
  return { completed: false, agentViability: agentViabilityFromProcessState(session.processState, session.status.state !== 'disconnected'), step: {
    label: `Native Hook observation (${failure.phase === 'listen' ? 'listener' : 'Run binding'}, ${failure.code})`,
    degradedMode: `${failure.message} The original Run was last observed ${session.processState}; its terminal input and output remain separate capabilities.`,
    restore: 'Refresh this Session observation to retry the original Hook binding. Keep the existing Session and do not resend unconfirmed input.'
  } }
}

/**
 * This Run's Hook observations are being lost on their way in. What still works comes first, then
 * what is uncertain, then how it resolves. It resolves by itself: the Agent's next delivered Hook
 * observation clears it, so there is nothing for the person to retry or resend.
 */
export function hookDeliveryServiceOutcome(session: TerminalSessionSnapshot): StepOutcome {
  const loss = session.kind === 'agent' ? session.hookDeliveryObservation : undefined
  if (!loss || loss.run.runId !== session.control.run.runId) return { completed: true }
  // This owner knows only that observations were lost; the Run state and input keep their own owners.
  return { completed: false, agentViability: agentViabilityFromProcessState(session.processState, session.status.state !== 'disconnected'), step: {
    label: `Native Hook observations (${loss.code})`,
    degradedMode: `Losing these observations does not stop the Agent, its terminal or input. ${loss.accepted === false
      ? 'Recent Hook observations were refused before AgentMux processed them, so the status shown here may lag behind the Agent.'
      : 'Whether AgentMux recorded a recent Hook observation is unconfirmed, so the status shown here may lag behind the Agent.'}${loss.reason ? ` Rejected: ${loss.reason}` : ''}`,
    restore: 'This clears when the next Hook observation from this Run is delivered. Nothing is replayed; you do not need to resend input.'
  } }
}

export function agentSessionServiceOutcome(session: TerminalSessionSnapshot | undefined): StepOutcome {
  if (!session || session.kind !== 'agent') return { completed: true }
  // Recovery owns a confirmed ended Run; reconnecting that old Run cannot succeed.
  if (runEndedByRuntimeRestart(session)) return { completed: true }

  // This exact Run's auxiliary observation cannot settle its old input transaction or
  // revoke its existing capability. Refresh reads facts; it never replays the handshake.
  const capability = session.terminalCapability
  if (capability && capability.run.runId === session.control.run.runId) {
    const diagnostic = capability.reason === 'handshake-unconfirmed' ? capability.diagnostic : undefined
    const step: ProcessStep = {
      label: 'Checking terminal capabilities',
      degradedMode: (session.status.state === 'disconnected'
        ? `The Run was last observed ${session.processState}; current availability is unconfirmed and original prompt controls are kept`
        : 'The Agent is still usable; terminal capability is unknown and prompts remain available')
        + (diagnostic ? `. ${diagnostic.code}: ${diagnostic.message}` : ''),
      restore: capability.reason === 'handshake-unconfirmed'
        ? 'Use Refresh observation to re-read this Session. Earlier handshake input remains unconfirmed and is not replayed; the next Run probes again'
        : 'Nothing to do here — this Run keeps running, and the next one probes again'
    }
    return { completed: false, step, agentViability: agentViabilityFromProcessState(session.processState, session.status.state !== 'disconnected') }
  }

  // A failed output observation confirms that step only. It is not an Input receipt or owner-health proof.
  if (session.terminalOutputChannel?.reason === 'reattach-failed') {
    const step: ProcessStep = {
      label: 'Reattaching this window’s output',
      degradedMode: 'The output connection could not be reopened. The last Run observation is kept; current availability and input delivery are unconfirmed',
      restore: 'Use Refresh observation in this Region to re-read its Session and reopen output. Unknown Input is not replayed'
    }
    return { completed: false, step, agentViability: agentViabilityFromProcessState(session.processState, session.status.state !== 'disconnected') }
  }

  if (session.status.state !== 'disconnected') return { completed: true }

  // Fast recovery, quiet low-frequency recovery and explicit intervention have distinct actions.
  // A connection phase does not establish whether its original Agent is alive.
  const step: ProcessStep = session.status.detail === CONNECTION_UNRECOVERABLE_DETAIL
    ? {
        label: 'Automatic recovery on this host',
        degradedMode: 'Automatic recovery has stopped — waiting will not clear this',
        restore: 'Resume this session to reattach; your Agent may still be alive on that host'
      }
    : session.status.detail === CONNECTION_RETRYING_DETAIL
      ? { label: 'Automatic recovery on this host',
          degradedMode: 'Recovery continues at one attempt every 30 seconds',
          restore: 'Resume the session to retry immediately on its original identity' }
      : {
        label: 'Reconnecting to this Agent',
        degradedMode: `The Run was last observed ${session.processState}; its current availability and input delivery are unconfirmed`,
        restore: 'Refresh the original Session observation to reconnect; keep unknown input on its original operation'
      }
  // A saved running observation cannot confirm present viability across a connection gap.
  // A confirmed terminal exit remains final; retain capabilities while everything else is unknown.
  return { completed: false, step, agentViability: agentViabilityFromProcessState(session.processState, false) }
}

/** Core owns delivery evidence; this notice survives view switches and snapshot refreshes. */
export function agentPromptDeliveryServiceOutcome(session: SessionSnapshot | undefined): StepOutcome {
  if (!session || session.kind !== 'agent' || !session.terminalPromptDelivery) return { completed: true }
  const steps: Record<NonNullable<typeof session.terminalPromptDelivery>['reason'], string> = {
    'screen-evidence-gap': 'Screen confirmation from retained terminal output',
    'prompt-render-timeout': 'Confirming the prompt on screen',
    'screen-evidence-replaced': 'Screen confirmation was interrupted',
    'turn-end-unconfirmed': 'Confirming the previous turn ended',
    'input-unconfirmed': 'Confirming the original prompt input',
    'immediate-context-unconfirmed': 'Confirming the native execution context'
  }
  return {
    completed: false,
    step: {
      label: steps[session.terminalPromptDelivery.reason],
      degradedMode: session.terminalPromptDelivery.reason === 'immediate-context-unconfirmed'
        ? 'Immediate execution is unconfirmed. The original message is kept; ordinary input and the healthy Run remain available. Review native pending input or draft, then retry this same message.'
        : session.terminalPromptDelivery.reason === 'input-unconfirmed'
        ? 'Delivery is unknown. The original message is kept; retry continues the same input. The terminal remains available.'
        : session.terminalPromptDelivery.reason === 'turn-end-unconfirmed'
        ? 'You chose to submit while the previous turn may still be running. Delivery as a new turn is not confirmed.'
        : session.terminalPromptDelivery.reason === 'screen-evidence-gap'
        ? 'Earlier terminal output is no longer retained. Prompt input continued without full screen confirmation.'
        : 'Prompt input continued without full screen confirmation.',
      restore: 'Check the Agent’s response. You can review this notice in System; a verified prompt clears it.'
    },
    agentViability: agentViabilityFromProcessState(session.processState, session.status.state !== 'disconnected')
  }
}
