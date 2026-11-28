import type { AgentTimelineSnapshot } from '@agentmux/core'
import { deriveNameFromPrompt, directoryPromptText } from '@agentmux/core/session-directory'
/** Display-only abbreviation. Original identity and addressing keys keep their full bytes. */
export function compactReferenceId(value: string): string {
  return value.length > 20 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value
}
/**
 * 显示名的唯一求值处。
 *
 * 设计合同《显示名与身份》立下两条：名字只用于显示、绝不进入 id/寻址 key/持久化路径；名字有一条
 * 统一的优先级链，任何展示名字的地方都经它求值，仓库里不出现第二份拼名逻辑。这个模块就是那"一处"。
 *
 * 优先级链（自高到低）：
 *   用户手改  >  启动时指定  >  从成员/首条 prompt 派生  >  Provider·Workspace 派生
 *
 * 最低一档「Provider·Workspace 派生」由 Host 的原配置投影构建，Desktop 的 `session.label` 也消费
 * 同一求值处。本链把它当作 `fallback` 消费，而**不**在展示端再拼一份：
 * 再拼一份正是本合同禁止的"第二份拼名逻辑"，且两份会在 Provider 改名或 workspace 改名时各自漂移。
 *
 * `deriveNameFromPrompt`、`tabFamilyName` 是这条链的内部环节，不单独导出；各端统一通过完整链求值。
 */

/** 名字最终落在哪一档。它是求值结果的一部分（结构化返回），调用方按结构读 `.source`，不按名导入。 */
type DisplayNameSource = 'user' | 'launch' | 'derived' | 'fallback'

type ResolvedDisplayName = {
  name: string
  source: DisplayNameSource
}

/** 空白即视为未指定：空串、纯空格、undefined、null 一律不占据它那一档。 */
function present(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Agent 显示名：走完整优先级链。
 *
 * `fallback` 是最低一档，通常是 `session.label`（Host 构建的 Provider·Workspace 事实）。它不会缺席——
 * 缺席意味着这个 Agent 连最基本的身份都没有，那是上游的 bug，不该由这里编一个占位掩盖。
 */
export function resolveAgentName(input: {
  /** 用户手改（最高档）。 */
  userName?: string | null | undefined
  /** 启动对话框里指定的名字。 */
  launchName?: string | null | undefined
  /** 首条 prompt / 成员派生。 */
  firstPrompt?: string | null | undefined
  /** The original first input's title, even when the opened window starts later. */
  promptTitle?: string | null | undefined
  /** Provider·Workspace 派生，通常是 session.label。 */
  fallback: string
}): ResolvedDisplayName {
  const user = present(input.userName)
  if (user) return { name: user, source: 'user' }
  const launch = present(input.launchName)
  if (launch) return { name: launch, source: 'launch' }
  const derived = present(input.promptTitle) ?? deriveNameFromPrompt(input.firstPrompt)
  if (derived) return { name: derived, source: 'derived' }
  return { name: input.fallback, source: 'fallback' }
}

export type AgentPresentationNameSource = 'manual' | 'launch' | 'derived' | 'retained' | 'prompt' | 'fallback'
export type AgentDisplayLabelProvenance = {
  value: string | null
  source: 'manual' | 'launch' | 'derived' | 'retained'
}

/**
 * Single evaluation entry for an Agent's displayed name and read-only public `nameSource`.
 * Reuses `resolveAgentName` and leaves `nameSource` omitted when a displayed override lacks
 * matching durable provenance, rather than fabricating `'manual'`.
 */
export function resolveAgentPresentationName(input: {
  userName?: string | null | undefined
  durableLabel?: AgentDisplayLabelProvenance | null | undefined
  launchName?: string | null | undefined
  firstPrompt?: string | null | undefined
  promptTitle?: string | null | undefined
  fallback: string
}): { name: string; nameSource?: AgentPresentationNameSource } {
  const userName = Object.hasOwn(input, 'userName') ? input.userName : input.durableLabel?.value
  const resolved = resolveAgentName({
    userName,
    launchName: input.launchName,
    firstPrompt: input.firstPrompt,
    promptTitle: input.promptTitle,
    fallback: input.fallback
  })
  if (resolved.source === 'fallback') return { name: resolved.name, nameSource: 'fallback' }
  if (resolved.source === 'derived') return { name: resolved.name, nameSource: 'prompt' }
  if (resolved.source === 'launch') return { name: resolved.name, nameSource: 'launch' }
  if (input.durableLabel && present(input.durableLabel.value) === resolved.name) {
    return { name: resolved.name, nameSource: input.durableLabel.source }
  }
  return { name: resolved.name }
}

/** 一张 View 里的一个 Agent 成员，供 Tab 家族名派生。只带派生所需的两项，不泄露 id 或寻址身份。 */
export type TabAgentMember = {
  /** 这个 Agent 自己经链求值后的显示名。 */
  name: string
  /** Provider 的展示标签（如 "Codex"），用于家族名分组。 */
  providerLabel: string
}

/**
 * Tab 家族名：多个 Agent 共处一张 View 时体现"这是一组 Agent"，而**不显示其中任一个成员名**。
 *
 * 按 Provider 分组计数（`Codex ×2 · Claude`），因此：
 *   - 绝不冒充某一个成员——名字里没有任何成员的显示名；
 *   - 不随哪个 Region 是 title region 而跳变——它对全体成员对称，与顺序无关（按 providerLabel 排序）。
 */
function tabFamilyName(agents: readonly TabAgentMember[]): string {
  const countByProvider = new Map<string, number>()
  for (const agent of agents) {
    countByProvider.set(agent.providerLabel, (countByProvider.get(agent.providerLabel) ?? 0) + 1)
  }
  return [...countByProvider.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([label, count]) => (count > 1 ? `${label} ×${count}` : label))
    .join(' · ')
}

/**
 * Tab 显示名：默认策略随 Agent 成员数量变化，用户手改后永久停手。
 *
 *   - 用户手改过（`userName` 存在）→ 用它，两条自动策略对这张 Tab 永久停手；
 *   - 启动时指定 → 用它；
 *   - 恰好一个 Agent 成员 → 对齐该 Agent 的名字（两级身份此刻指向同一件事，用户填一次就够）；
 *   - 两个及以上 Agent 成员 → 家族名（见 tabFamilyName）；
 *   - 没有 Agent 成员 → 落到 `fallback`（文件名、"New Tab"、浏览器标题等既有的表面派生）。
 */
export function resolveTabName(input: {
  userName?: string | null | undefined
  launchName?: string | null | undefined
  agents: readonly TabAgentMember[]
  fallback: string
}): ResolvedDisplayName {
  const user = present(input.userName)
  if (user) return { name: user, source: 'user' }
  const launch = present(input.launchName)
  if (launch) return { name: launch, source: 'launch' }
  if (input.agents.length === 1) return { name: input.agents[0]!.name, source: 'derived' }
  if (input.agents.length >= 2) return { name: tabFamilyName(input.agents), source: 'derived' }
  return { name: input.fallback, source: 'fallback' }
}

/** Reads only the Core owner's accepted bounded conversation projection. */
export function firstPromptFromTimeline(timeline: {
  items: readonly (AgentTimelineSnapshot['items'][number] & { displayPrompt?: string })[]
} | undefined): string | null {
  const first = timeline?.items.find(item => item.kind === 'user_message')
  return first?.displayPrompt ?? directoryPromptText(first)
}
