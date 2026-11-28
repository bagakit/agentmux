import type { SessionSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import type { MoteWorkfaceScope } from './mote-workface'
import { attentionAccentFor, type AttentionCategory } from './attention-event'
import type { AgentDisplayState } from '@agentmux/core'
import {
  scratchTopicIdFromWorkspacePath,
  scratchTopicStorageRoots,
  SCRATCH_WORKSPACE_ID,
  workspaceOwnsSessionPath,
  type ScratchTopicSnapshot
} from '@agentmux/host/mote-model'
import { sessionPresentationChildPaths, sessionPresentationsAtPath } from './session-presentation'

export const TOOL_DOCK_DEFAULT_WIDTH = 300
export const TOOL_DOCK_MIN_WIDTH = 236
// 180px compact window chrome + 4px grid gap + three 28px workspace-tool
// buttons and the Agent create action + two 1px gaps + 4px end padding.
export const TOOL_DOCK_COLLAPSED_RAIL_MIN_WIDTH = 302
export const TOOL_DOCK_MAX_WIDTH = 440

export const WORKSPACE_TOOL_IDS = [
  'files-branches',
  'agents',
  'git'
] as const

export type WorkspaceTool = (typeof WORKSPACE_TOOL_IDS)[number]

/**
 * Which workspace tools the dock offers, and which one is effectively active, for a given
 * workspace. Every workspace — Scratch included — gets the same content / Agents slots;
 * the stored `workspaceTool` is shared across workspaces, so we never mutate
 * it here. Scratch is NOT a hidden empty folder: it is a wiki-first workspace whose content slot
 * holds real topic / outcome / refs / .agents content, so the file view is meaningful and Scratch
 * lands on the content slot by default (the store default is already `files-branches`). What
 * changes for Scratch is only the content slot's *presentation* — see `contentSlotPresentation`.
 */
export function resolveWorkspaceTools(input: {
  workspaceTool: WorkspaceTool
  isScratch: boolean
  moteScope?: MoteWorkfaceScope | null
}): { tools: readonly WorkspaceTool[]; effective: WorkspaceTool } {
  // Scratch keeps `files-branches` as the stored enum value (zero side-effect when switching back
  // to a real project); it is re-skinned as `Files + Topics`, not removed. `isScratch` is retained
  // in the signature so callers keep a single source of truth for the flag even though the tool
  // set no longer diverges.
  const tools: readonly WorkspaceTool[] = input.isScratch || input.moteScope ? WORKSPACE_TOOL_IDS.filter(tool => tool !== 'git') : WORKSPACE_TOOL_IDS
  const effective = tools.includes(input.workspaceTool) ? input.workspaceTool : tools[0]!
  return { tools, effective }
}

/**
 * Presentation of the content slot (the `files-branches` role). A real project shows
 * `Files + Branches`; Scratch re-skins the same slot as `Files + Topics`, because its backing dir
 * is a multi-agent collaboration wiki (topic.md + outcome/ + refs/ + .agents/) rather than a git
 * worktree. The internal enum value stays `files-branches` in both cases — only label, icon and
 * the bottom-half panel change. Kept pure and separate from `resolveWorkspaceTools` so both are
 * unit-testable without rendering.
 */
export type ContentSlotPresentation = {
  /** Label shown in the tool rail and header. */
  label: string
  /** Whether the bottom half is the Topics (wiki) panel instead of the Branches panel. */
  showTopics: boolean
  /** Vertical split: the file tree's default percentage (Topics takes the larger remainder). */
  fileTreeDefaultSize: number
  /** Vertical split: the file tree's minimum percentage. */
  fileTreeMinSize: number
  /**
   * Whether the Explorer starts fully collapsed, leaving only the bottom-half list. Scratch is
   * wiki-first — Topics is the view the user came for — so it collapses to show Topics alone; a
   * real Project keeps the file tree open because Branches is the secondary view there. This is
   * the single place that answers the per-kind default: a second `isScratch` test in the
   * component would be the defect (one question, one answering site).
   */
  explorerCollapsedByDefault: boolean
}

/**
 * 解析 Explorer 的折叠态：显式覆盖优先，缺席才回落到本 workspace 的 kind 默认（见 store 的
 * `explorerCollapsed` 与本文件的 `explorerCollapsedByDefault`）。缺席在这里**绝不**读成「展开」——
 * `?? false` 会把默认折叠的 Scratch 又弹回展开，把「按 kind 默认」这一档抹掉。抽成纯函数是为了
 * 让「读与写同一次解析」有一个可复用、可单测、可变异的落点：组件算一次 const 复用，写入点直接
 * 取反它，不另算一遍。
 */
export function resolveExplorerCollapsed(override: boolean | undefined, defaultCollapsed: boolean): boolean {
  return override ?? defaultCollapsed
}

export function contentSlotPresentation(isScratch: boolean, moteScope: MoteWorkfaceScope | null = null): ContentSlotPresentation {
  const label = moteScope ? 'Files + Mote' : isScratch ? 'Files + Topics' : 'Files + Zones'
  if (isScratch) {
    // Topics (the wiki) is the primary view in Scratch, so the file tree shrinks to the smaller
    // share and Topics takes the larger remainder — wiki-first: filesystem is the substrate,
    // the topic is the first-class view.
    return { label, showTopics: !moteScope, fileTreeDefaultSize: 38, fileTreeMinSize: 20, explorerCollapsedByDefault: true }
  }
  return { label, showTopics: false, fileTreeDefaultSize: 68, fileTreeMinSize: 34, explorerCollapsedByDefault: false }
}

export type AgentSessionSnapshot = Extract<SessionSnapshot, { kind: 'agent' }>

/** Space owns membership; Focus's execution/PMO filtering is deliberately absent. */
export function workspaceAgentSessions(
  sessions: readonly SessionSnapshot[],
  workspace: Pick<WorkspaceRecord, 'id' | 'hostId' | 'path'>,
  topics?: readonly ScratchTopicSnapshot[] | null
): AgentSessionSnapshot[] {
  return sessions.filter((session): session is AgentSessionSnapshot => session.kind === 'agent' && workspaceOwnsSessionPath(workspace, session, topics))
}

/** Disposable local projection over the shared immutable directory index, never another membership store. */
export function createWorkspaceAgentSessionsSelector() {
  let inputs: readonly unknown[] = []
  let selected: readonly AgentSessionSnapshot[] = []
  return (sessions: readonly SessionSnapshot[], workspace: Pick<WorkspaceRecord, 'id' | 'hostId' | 'path'>,
    topics?: readonly ScratchTopicSnapshot[] | null): readonly AgentSessionSnapshot[] => {
    const nextInputs = [sessions, workspace.id, workspace.hostId, workspace.path, topics]
    if (nextInputs.every((value, index) => value === inputs[index])) return selected
    const directories = new Set([workspace.path])
    if (workspace.id === SCRATCH_WORKSPACE_ID) {
      for (const root of Object.values(scratchTopicStorageRoots(workspace.path))) {
        for (const path of sessionPresentationChildPaths(sessions, workspace.hostId, root)) directories.add(path)
      }
      for (const topic of topics ?? []) {
        if (topic.identityDirectoryPath) directories.add(topic.identityDirectoryPath)
        if (topic.physicalDirectoryPath) directories.add(topic.physicalDirectoryPath)
        for (const path of topic.confirmedDirectoryPaths ?? []) directories.add(path)
      }
    }
    const candidates = [...directories].flatMap(path => sessionPresentationsAtPath(sessions, workspace.hostId, path))
    const next = workspaceAgentSessions(candidates, workspace, topics)
    if (next.length !== selected.length || next.some((session, index) => session !== selected[index])) selected = next
    inputs = nextInputs
    return selected
  }
}

// One Agent as it appears under a Topic. `sessionId` is the stable identity used to dedupe the
// on-disk collaborator record against a live Session projection; `live` is present only when a
// running Session currently projects into this Topic.
export type TopicAgent = {
  sessionId: string
  providerId: string
  live: AgentSessionSnapshot | null
}

export type TopicWithAgents = ScratchTopicSnapshot & { agents: TopicAgent[] }

// Projects each filesystem Topic's Agents as the union of its on-disk collaborators (durable
// short memory in `.agents/`) and the live Agent Sessions whose cwd currently resolves to that
// Topic directory. The Topic list is authoritative and comes straight from the filesystem
// snapshot — Sessions are only *matched onto* it by their own workspace path, never used to
// invent or reverse-derive a Topic. A Topic with zero Agents keeps an empty list rather than
// disappearing.
export function topicsWithAgents(
  topics: readonly ScratchTopicSnapshot[],
  sessions: readonly SessionSnapshot[],
  workspace: Pick<WorkspaceRecord, 'id' | 'hostId' | 'path'>
): TopicWithAgents[] {
  const liveByTopic = new Map<string, Map<string, AgentSessionSnapshot>>()
  for (const session of sessions) {
    if (session.kind !== 'agent' || !workspaceOwnsSessionPath(workspace, session, topics)) continue
    const topicId = scratchTopicIdFromWorkspacePath(workspace.path, session.workspacePath, topics)
    if (!topicId) continue
    const bucket = liveByTopic.get(topicId) ?? new Map<string, AgentSessionSnapshot>()
    bucket.set(session.id, session)
    liveByTopic.set(topicId, bucket)
  }
  return topics.map((topic) => {
    const live = liveByTopic.get(topic.id) ?? new Map<string, AgentSessionSnapshot>()
    const seen = new Set<string>()
    const agents: TopicAgent[] = []
    for (const collaborator of topic.collaborators) {
      seen.add(collaborator.sessionId)
      agents.push({
        sessionId: collaborator.sessionId,
        providerId: live.get(collaborator.sessionId)?.providerId ?? collaborator.providerId,
        live: live.get(collaborator.sessionId) ?? null
      })
    }
    for (const [sessionId, session] of live) {
      if (seen.has(sessionId)) continue
      agents.push({ sessionId, providerId: session.providerId, live: session })
    }
    return { ...topic, agents }
  })
}

export function clampToolDockWidth(width: number): number {
  return Math.min(TOOL_DOCK_MAX_WIDTH, Math.max(TOOL_DOCK_MIN_WIDTH, width))
}

export function getToolDockMinimumWidth(chromeOutsideDock: boolean): number {
  return chromeOutsideDock ? TOOL_DOCK_MIN_WIDTH : TOOL_DOCK_COLLAPSED_RAIL_MIN_WIDTH
}

export function getRenderedToolDockWidth(width: number, chromeOutsideDock: boolean): number {
  return Math.min(
    TOOL_DOCK_MAX_WIDTH,
    Math.max(width, getToolDockMinimumWidth(chromeOutsideDock))
  )
}

/**
 * 一个 Topic 里某个 Agent 现在怎么样了。
 *
 * Topic 行要回答的是状态，不是把每个 Agent 的全名平铺出来——名字用户已经知道，
 * 他想知道的是"有没有在等我"。状态语汇复用窗口里那一套（`attentionAccentFor` + `status--<state>`），
 * 使这里的一个点与 Tab 角、名册行、注意力栏含义完全一致，不发明第三套。
 *
 * 没有 live Session 的协作者如实报 `disconnected`——它在磁盘上留了记录，但此刻没在跑，
 * 假装它在运行会让整行的状态失去意义。
 *
 * #473：这里报 `disconnected` 是对的，不该改。那个磁盘记录（`.agents/` 里的 identity）被设计成
 * durable 短记忆而非 Run-state（见 scratch-topics.ts `identityContent`），所以「关掉 Agent 后它还在行上」
 * 是特性不是 bug——**退掉的是「该删那个文件、行只读 live Session」这条方案**。真正的缺陷在显示层：
 * `disconnected` 此前与「live 但 done/exited」的头像逐像素同款，把「曾在」画成了「跑完了还在」。
 * 修法是给 `disconnected` 头像一圈虚线描边（dock.css），让「不在场」与「在场」看得出区别，而不是
 * 动这里的取值或删用户数据。
 */
export function topicAgentPresentation(agent: TopicAgent): {
  state: AgentDisplayState
  attention: AttentionCategory | null
} {
  if (!agent.live) return { state: 'disconnected', attention: null }
  const state = agent.live.status.state
  // `attentionAccentFor`（= categoryFor 减掉 done）而不是 categoryFor：这个取值的唯一消费者是头像
  // 的 `data-attention`，而那是一个**上色**决定。`done` 值得一条通知却不值得抢琥珀/红——理由写在
  // attention-event.ts 那两个函数的注释里，这里只是别再把它算出来。用 categoryFor 的后果不是画错色，
  // 是把一个没有任何规则接的值送进 DOM：不响、不报错，只是让"这个属性的取值域"与"样式表画得出的
  // 取值域"悄悄分岔，而分岔本身就是下一个不可见状态的入口。
  return { state, attention: attentionAccentFor(state) }
}
