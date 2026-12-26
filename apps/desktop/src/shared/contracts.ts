import type { AutomationMethod, AutomationParamsMap, AutomationResultMap } from '@agentmux/automation'
import type { GoalsCommonActionsConfig } from '@agentmux/host/goals-preferences'
import type { ComposerInputConfig } from '@agentmux/client-ui/composer-input-config'
import type { ThemeDocument } from '@agentmux/client-ui/theme'
import type { WorkbenchWindowDocument } from './workbench-windows'
import type { DeliveryAttempt, DeliveryAttemptLookup } from '@agentmux/core'
import type { PastedImage } from '@agentmux/client-ui/pasted-images'
import type { AgentMuxBrowserTarget, AgentMuxExternalBrowserPairing } from '@agentmux/core'
import type { AgentMuxRpcParams, AgentMuxRpcResult, AutomationHookMethod, AutomationHookParamsMap, AutomationHookResultMap, UserContextChange, UserContextMethod, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { MoteGroupMethod } from '@agentmux/core/mote/group'

export type MoteGroupClientMethod = Exclude<MoteGroupMethod, 'space.mote.group.reply' | 'space.mote.group.discuss'> |
  'space.mote.direct.list' | 'space.mote.direct.inspect' | 'space.mote.direct.image.read'
import type { ToolkitDesktopApi } from './toolkit.js'
import type { BrowserViewport } from './browser-viewport.js'
import type { BrowserPageShortcutAction } from './browser-page-shortcuts.js'
import type { BrowserTaskControlPayload, BrowserTaskControlResult } from '@agentmux/core'
export type { LaunchOptionSelection } from '@agentmux/core'
import type {
  BrowserOutcomeEvaluation,
  BrowserOutcomeFieldRunInput,
  BrowserActivityState,
  BrowserOperator,
  BrowserOperation,
  BrowserReplayPlan,
  BrowserStepEvidenceRead,
  BrowserResultArtifactChunk,
  BrowserResultReadOptions,
  BrowserPng,
  BrowserScreenshotCapture,
  BrowserScriptRunReport,
  BrowserElementRect,
  BrowserElementSelection,
  BrowserAnnotationMarker,
  BrowserPageNode,
  BrowserPageSnapshot,
  BrowserPageFrameFailure
} from '@agentmux/browser/model'
import type { ToolkitPreferences } from './toolkit-preferences'
import type { WorkspaceFilePreviewReadOptions, WorkspaceFilePreviewResult } from './workspace-file-preview'
import type { ContinuousProgressApi } from './continuous-progress'
import type { TerminalByteSnapshot } from '@agentmux/client-ui/terminal/live-output'
import type { AgentCatalogEntry, AgentPromptCondition, AgentPromptExecution, AgentMessageChannel, AgentMuxSessionQuestionReplyInput, AgentSessionQuestionReplyReceipt, AgentMuxAgentCreateInput, AgentMuxAgentSession, AgentMuxAgentCreationInspection, AgentMuxNativeSessionConfirmationInput, AgentMuxNativeSessionConfirmation, AgentCapabilities, AgentDisplayState, AgentStatus, AgentExecutorConfig as CoreAgentExecutorConfig, AgentExecutorId, AgentProviderId, LaunchOptionSelection, AgentMuxClientEvent, AgentMuxNativeService, AgentMuxControlFailure, AgentMuxEvidenceSource, AgentMuxInteractionRequest, AgentMuxInteractionResponse, AgentMuxRunExitReason, AgentMuxRunInputData, AgentMuxAgentWriteInput, AgentMuxRunRef, AgentMuxRunState, AgentTerminalCapabilityState, AgentTerminalPromptDeliveryState, AgentTerminalOutputChannelState, AgentTurnUsage, AgentMuxControlError, AgentMuxControlErrorCode, AgentMuxControlBrowserRunOutcome, AgentMuxControlBrowserOperation, AgentMuxControlRequest, AgentMuxControlResult, AgentMuxControlCrashLogFact, AgentMuxExecutorProbeResult, AgentTimelineItem, AgentTimelineSnapshot, AgentSessionHistoryPage, AgentSessionHistoryResourceRequest, AgentSessionHistoryResourceReadResult, AgentSessionHistoryDescriptor, AgentSessionHistoryPageOptions, AgentSessionHistoryObservation, AgentSessionHistoryObservationHandle } from '@agentmux/core'
import type { AgentMuxAgentContinuityResult, AgentMuxAgentContinuityConflictReason, AgentMuxAgentContinuityUnavailableReason, AgentMuxContinuityOperation, AgentMuxContinuityControlResult } from '@agentmux/core/agent-session-recovery'
export type CrashLogRevealResult = Exclude<AgentMuxControlCrashLogFact, { outcome: 'present' }> | { path: string; outcome: 'requested' }

import type { BrowserDemonstrationState } from './browser-demonstration'
import type { BrowserInputHistoryTarget, BrowserInputHistoryScope, BrowserInputHistorySnapshot, BrowserInputHistoryRecord } from './browser-input-history'
export type { BrowserInputHistoryTarget, BrowserInputHistoryScope, BrowserInputHistoryEntry, BrowserInputHistorySnapshot, BrowserInputHistoryRecord } from './browser-input-history'
import type { BrowserTaskAsset, BrowserTaskAssetRun, BrowserTaskAssetRunInput, BrowserTaskAssetState, BrowserTaskContent, BrowserTaskBatchInput, BrowserTaskBatchRun } from './browser-task-assets'
import type { AgentMuxCreationFailure, BrowserTaskCreateInput, BrowserTaskCreateStatus } from '@agentmux/core/control'
export type { BrowserStepEvidenceRead } from '@agentmux/browser/model'
export type { BrowserActivityState, BrowserOperator } from '@agentmux/browser/model'
export type { BrowserOperation, BrowserReplayPlan } from '@agentmux/browser/model'
import {
  SCRATCH_WORKSPACE_ID,
  SCRATCH_WORKSPACE_NAME,
  type ScratchTopicSnapshot
} from '@agentmux/host/mote-model'
import type {
  CreatePullRequestInput,
  CreatePullRequestResult,
  GitAheadBehind,
  GitBranchComparisonApi,
  GitCommitApi,
  GitHistoryApi,
  GitFileDiff,
  GitPullStrategy,
  GitDiscardReview,
  GitDiscardTarget,
  GitPushOptions,
  GitRemoteOptions,
  GitRemoteResult,
  GitStatusResult,
  PrReadiness
} from './git-contracts'
import type {
  NotificationDelivery,
  NotificationModeId,
  NotificationSettings
} from './notification-presentation'

export { SCRATCH_WORKSPACE_ID, SCRATCH_WORKSPACE_NAME }

/** Renderer can request a page; native invocation belongs to the trusted host. */
export type SessionHistoryPageOptions = Pick<AgentSessionHistoryPageOptions, 'cursor' | 'limit' | 'refreshNativeSource' | 'nativeSource'>
export type SessionHistoryObservationReady =
  | { source: AgentSessionHistoryObservationHandle['source'] }
  | { error: { code: string; message: string } }
export type SessionHistoryObservationEvent = { token: string; observation: AgentSessionHistoryObservation }
export type { RunUsage, UsageSnapshot } from './process-usage'
export type { ScratchTopicSnapshot } from '@agentmux/host/mote-model'
// Only the two names product code imports through the contracts path are re-exported here; the rest of
// the notification vocabulary is imported straight from ./notification-presentation where it is used.
export type { NotificationDelivery, NotificationModeId } from './notification-presentation'

/**
 * The attention-notification payload, as it crosses renderer → preload → main.
 *
 * ONE declaration, because there were four: this contract, `preload/index.ts`'s parameter, `ipc.ts`'s
 * inline handler type, and `AttentionNotifierPorts.notify` in the renderer. Every one of them spelled
 * the same four fields by hand, so adding a fifth meant editing four places — and the failure mode of
 * missing one is silent in the worst way: the extra field is simply dropped at whichever hop still has
 * the old shape, and the feature quietly does not work while every layer type-checks.
 *
 * That is not hypothetical. `sound` is exactly such a field (see below), and the reason it is being
 * added at all is that its predecessor — an optional `silent` on main's request type — existed, was
 * honoured by delivery, and had no caller anywhere in the app.
 *
 * Main's own `NotificationRequest` stays separate on purpose: it is main's internal shape, and it
 * carries nothing the renderer sends. This is the wire, not the implementation.
 */
export type AgentAttentionNotifyInput = {
  sessionId: string
  title: string
  body: string
  mode: NotificationModeId
  /**
   * Whether the user asked for a sound. Resolved from config by the renderer (the side that owns the
   * config projection) and sent as an ANSWER, so main never re-derives a default that could disagree.
   */
  sound: boolean
}

import type { HostConfig, SshHostConfig } from '@agentmux/host/host-configuration'
import { sameHostConnectionConfiguration } from '@agentmux/host/host-configuration'
export type { HostConfig, SshHostConfig } from '@agentmux/host/host-configuration'

export type { AgentExecutorId, AgentTimelineItem, AgentTimelineSnapshot }

/**
 * Every `WorkspaceRecord['kind']`, once, and the single source of truth for it. Iterate this (never a
 * hand-written list) when a test or a consumer needs to walk every kind.
 *
 * Before this tuple existed, `kind` was a bare `'folder' | 'worktree'` union compared by hand at ~7
 * sites (`kind === 'folder'`, `kind !== 'worktree'`, …). Adding a third member was therefore a SILENT
 * change: every one of those comparisons kept compiling and quietly took the pre-existing branch. That
 * is sharper here than for a many-armed union — with only two members, a `kind !== 'worktree'` test
 * literally MEANS "is a folder", so a third kind is silently folded into whichever side the author
 * happened to write. The tuple + `WorkspaceKind` + `assertUnreachableWorkspaceKind` turn that into a
 * compile error at the one place each semantic question is decided (see `isFolderWorkspace` /
 * `isWorktreeWorkspace`).
 */
export const WORKSPACE_KINDS = ['folder', 'worktree'] as const

/**
 * The kind of on-disk backing a Workspace record has. DERIVED from `WORKSPACE_KINDS` so the direction
 * is forced: a member added to the tuple widens this type (and reds every exhaustive switch below),
 * whereas a hand-written union could silently disagree with the tuple. See the two-way exactness proof
 * next to `isScratchWorkspaceId`, which bites if the field is ever re-divorced from the tuple.
 */
export type WorkspaceKind = (typeof WORKSPACE_KINDS)[number]

/**
 * The exhaustiveness backstop for any consumer that switches on `workspace.kind`.
 *
 * `tsconfig` here runs `strict` but NOT `noImplicitReturns`, so a `switch (workspace.kind)` that
 * forgets a case does not fail on its own — tsc just widens the return type to include `undefined` and
 * stays green. Route every such switch's `default` through this: with all kinds handled `kind` is
 * `never` here and it compiles; add a member and `kind` is that member (not `never`), the call fails to
 * type-check, and the omission cannot ship. The throw is only the runtime backstop — the compile error
 * at the call site is the guard.
 */
export function assertUnreachableWorkspaceKind(kind: never): never {
  throw new Error(`Unhandled workspace kind: ${JSON.stringify(kind)}`)
}

export type LocalFolderIdentity = { volume: [number, number]; volumeUuid?: string; inode: string; birthTime: string }
export type WorkspaceFolderCheck =
  | { status: 'current'; workspace?: WorkspaceRecord }
  | { status: 'updated'; workspace: WorkspaceRecord }
  | { status: 'unconfirmed'; message: string }

export type WorkspaceRecord = {
  id: string
  name: string
  hostId: string
  path: string
  kind: WorkspaceKind
  repoPath?: string
  branch?: string
  /** Physical directory witness captured by the local configuration owner. */
  folderIdentity?: LocalFolderIdentity
  /** Original execution/file resource retained after its workface is closed. */
  closeout?: { targetWorkspaceId: string; operationId: string; cleanup: 'pending'; reason: string; retention?: WorktreeRetention }
}

/**
 * Two-way exactness between `WORKSPACE_KINDS` and `WorkspaceKind`. Each conditional is `true` only when
 * its containment holds and `never` otherwise, and `never` is not assignable to a `true` slot — so a
 * break in either direction is a compile error that names which half failed.
 *
 * `satisfies readonly WorkspaceKind[]` alone would prove only ⊆ (the tuple lists nothing that is not a
 * kind); a short tuple would pass it. This proves ⊇ as well (every kind is in the tuple), which is the
 * direction a member addition would break. `void` keeps the proof from reading as dead code.
 */
const _workspaceKindsAreExactlyTheUnion: [
  (typeof WORKSPACE_KINDS)[number] extends WorkspaceKind ? true : never,
  WorkspaceKind extends (typeof WORKSPACE_KINDS)[number] ? true : never
] = [true, true]
void _workspaceKindsAreExactlyTheUnion

/**
 * Whether a Workspace is a plain folder rather than a git worktree. The SSOT for the `kind === 'folder'`
 * test that the rebind, project-grouping and file-explorer paths used to inline. Centralising it in a
 * `switch` routed through `assertUnreachableWorkspaceKind` means a third kind cannot compile until
 * someone decides, HERE, whether it is folder-like — instead of each call site silently answering "yes"
 * (its `=== 'folder'` stays false) or "no" (its `!== 'folder'` stays true) for the new kind.
 *
 * A `switch` (not `kind === 'folder'`) is what makes it exhaustiveness-checked: TypeScript narrows the
 * `true` branch to a folder surface, which keeps the returned type predicate sound, and the `default`
 * reds the day a member is added.
 */
export function isFolderWorkspace(
  workspace: WorkspaceRecord
): workspace is WorkspaceRecord & { kind: 'folder' } {
  switch (workspace.kind) {
    case 'folder':
      return true
    case 'worktree':
      return false
    default:
      return assertUnreachableWorkspaceKind(workspace.kind)
  }
}

/**
 * Whether a Workspace is a git worktree rather than a plain folder. The SSOT for the `kind === 'worktree'`
 * / `kind !== 'worktree'` test that fan-out grouping and worktree removal used to inline. Same
 * exhaustiveness contract as {@link isFolderWorkspace}: a third kind must be classified here before it
 * compiles, rather than being silently swept into the "not a worktree" side at each call site.
 */
export function isWorktreeWorkspace(
  workspace: WorkspaceRecord
): workspace is WorkspaceRecord & { kind: 'worktree' } {
  switch (workspace.kind) {
    case 'worktree':
      return true
    case 'folder':
      return false
    default:
      return assertUnreachableWorkspaceKind(workspace.kind)
  }
}

/**
 * Reserved id for the always-present "no project" scratch workspace. It is a real
 * `kind:'folder'` record backed by a dedicated on-disk directory (so it satisfies the
 * strict config schema and every file/launch path works unchanged), rendered distinctly
 * in the sidebar. See `ConfigStore.get` (main) for provisioning.
 */
export function isScratchWorkspaceId(id: string | null | undefined): boolean {
  return id === SCRATCH_WORKSPACE_ID
}

export { TERMINAL_THEME_IDS, type TerminalThemeId } from '@agentmux/client-ui/theme'
import type { TerminalThemeId } from '@agentmux/client-ui/theme'

/**
 * The terminal font size, in CSS pixels, and the single source of truth for its default and its
 * allowed range. `terminal-theme.ts` READS `TERMINAL_FONT_SIZE_DEFAULT` (it does not re-declare a
 * literal), the persistence layer clamps every stored value through {@link clampTerminalFontSize}, and
 * the Appearance control bounds its input by these constants — one declaration point for a number that
 * would otherwise be copied into four files and silently drift.
 *
 * `DEFAULT` is the value the terminal shipped with before the size was adjustable, so a config that
 * predates the field, or one that never set it, renders exactly as it did before.
 */
export const TERMINAL_FONT_SIZE_MIN = 8
export const TERMINAL_FONT_SIZE_MAX = 32
export const TERMINAL_FONT_SIZE_DEFAULT = 12

/**
 * Force a font size into the allowed range. This is the ONE place a size is clamped — the persistence
 * schema calls it on every parse, so no unclamped value can reach disk or the renderer. It is
 * deliberately not called from the renderer or `terminal-theme.ts`: those trust the persisted value.
 *
 * Rounds first (a hand-edited `12.6` becomes `13`, not a fractional cell metric), and a non-finite
 * input (`NaN`, `Infinity`) falls back to the default rather than to a boundary — `NaN` is not "too
 * small", it is "no value".
 */
export function clampTerminalFontSize(value: number): number {
  if (!Number.isFinite(value)) return TERMINAL_FONT_SIZE_DEFAULT
  const rounded = Math.round(value)
  if (rounded < TERMINAL_FONT_SIZE_MIN) return TERMINAL_FONT_SIZE_MIN
  if (rounded > TERMINAL_FONT_SIZE_MAX) return TERMINAL_FONT_SIZE_MAX
  return rounded
}

// Editor overrides are optional; the inherited size remains the App CSS token, never a stored default.
export const EDITOR_FONT_SIZE_MIN = 8
export const EDITOR_FONT_SIZE_MAX = 32

export { APP_APPEARANCE_IDS, APP_APPEARANCE_DEFAULT } from '@agentmux/client-ui/theme'
import type { AppAppearanceId } from '@agentmux/client-ui/theme'
export type { AppAppearanceId } from '@agentmux/client-ui/theme'

/**
 * 用户对一个应用链接 scheme 记住的两档答案，唯一真源。
 *
 * 为什么是元组而不是裸 union：`config-store.ts` 的 `appLinkSchemes` 要用 `z.enum(...)` 校验磁盘上
 * 的值，而手抄一份 `z.enum(['allow', 'deny'])` 正是 `TERMINAL_THEME_IDS` 那段注释记下的形状——
 * 抄出来的那份今天等价，等到 union 加一档时只有一边跟着走，另一边 `.strict()` 静默丢值。房规由
 * `schema-enum-ssot.test.ts` 守着：枚举成员必须**追溯到一个 import 进来的元组**，不是文本相同。
 *
 * **缺席是第三档**，不在这个元组里：没记过就是没问过，与 `'deny'` 是两件事（见 `appLinkOutcome`）。
 * 这里只列「记下来的答案」有哪几种。
 */
export const APP_LINK_SCHEME_CHOICES = ['allow', 'deny'] as const

/**
 * 用户对某个 scheme 记住的答案。DERIVED 自 {@link APP_LINK_SCHEME_CHOICES}，方向被锁死：往元组里
 * 加一档，这个类型和 `config-store.ts` 的校验一起变宽。
 */
export type AppLinkSchemeChoice = (typeof APP_LINK_SCHEME_CHOICES)[number]

/**
 * 两向精确，同 `_terminalThemeIdsAreExactlyTheUnion`。`satisfies` 只能证 ⊆；加一档会先坏的是 ⊇。
 */
const _appLinkSchemeChoicesAreExactlyTheUnion: [
  (typeof APP_LINK_SCHEME_CHOICES)[number] extends AppLinkSchemeChoice ? true : never,
  AppLinkSchemeChoice extends (typeof APP_LINK_SCHEME_CHOICES)[number] ? true : never
] = [true, true]
void _appLinkSchemeChoicesAreExactlyTheUnion

/**
 * Project Rail 的密度档，唯一真源。用户拥有：控件就地落在 Projects 标题行加号旁，不进设置页。
 *
 * 极少的档位而非无级滑块——三个拨盘（每层缩进 / 行图标 / 行高）一起从缺省移到更紧，只有两三个
 * 好值，滑块只会逼用户自己找一个。缺席即 `default`（DEN「Project Rail 与 Topic 行密度」）。
 *
 * 与 `APP_LINK_SCHEME_CHOICES` 同形：`config-store.ts` 用 `z.enum(...)` 校验磁盘值，成员必须
 * **追溯到一个 import 进来的元组**（`schema-enum-ssot.test.ts`），手抄一份 `z.enum(['default',...])`
 * 会在加档时静默丢值。类型直接派生自元组，加档两处一起变宽。
 */
export const PROJECT_RAIL_DENSITY_IDS = ['default', 'compact', 'dense'] as const
export type ProjectRailDensity = (typeof PROJECT_RAIL_DENSITY_IDS)[number]
export const PROJECT_RAIL_DENSITY_DEFAULT: ProjectRailDensity = 'default'

export const MESSAGE_TOOL_INITIAL_LAYOUT_IDS = ['one-line', 'two-line'] as const
export type MessageToolInitialLayout = (typeof MESSAGE_TOOL_INITIAL_LAYOUT_IDS)[number]
export const MESSAGE_TOOL_INITIAL_LAYOUT_DEFAULT: MessageToolInitialLayout = 'one-line'

/** The original Mote roster has two presentations, independent of its identities. */
export const MOTE_DIRECTORY_VIEW_IDS = ['collaborators', 'list'] as const
export type MoteDirectoryView = (typeof MOTE_DIRECTORY_VIEW_IDS)[number]
export const MOTE_DIRECTORY_VIEW_DEFAULT: MoteDirectoryView = 'collaborators'
/** Presentation seed for newly mounted Topic directory panels; current views keep their choice. */
export const TOPIC_DIRECTORY_INITIAL_VIEW_IDS = ['topics', 'knowledge'] as const
export type TopicDirectoryInitialView = (typeof TOPIC_DIRECTORY_INITIAL_VIEW_IDS)[number]
export const TOPIC_DIRECTORY_INITIAL_VIEW_DEFAULT: TopicDirectoryInitialView = 'topics'
export const MOTE_DIRECTORY_AVATAR_SIZE_DEFAULT = 45
export const MOTE_DIRECTORY_AVATAR_SIZE_MIN = 24
export const MOTE_DIRECTORY_AVATAR_SIZE_MAX = 48

/** Fixed Executor identity marks; arbitrary text does not belong in the avatar surface. */
export const AGENT_AVATAR_BADGE_IDS = ['spark', 'bolt', 'shield', 'flame'] as const
export type AgentAvatarBadge = (typeof AGENT_AVATAR_BADGE_IDS)[number]
export const AGENT_AVATAR_BADGE_LABELS: Record<AgentAvatarBadge, string> = {
  spark: 'Spark',
  bolt: 'Bolt',
  shield: 'Shield',
  flame: 'Flame'
}

/** Desktop identity styling belongs to the executor, not the Provider or Runtime. */
export type AgentAvatarAppearance = { tint?: string; badge?: AgentAvatarBadge }

/** Renderer-only Executor decoration; Core keeps its provider/launch contract UI-free. */
export type AgentExecutorConfig = CoreAgentExecutorConfig & { avatar?: AgentAvatarAppearance }

export type AppearanceConfig = {
  /** Reading-only preference. Unsupported saved JSON is retained and remains fully readable. */
  conversationDetailLevel?: unknown
  /** Presentation only; unsupported authored JSON stays intact and resolves in the client. */
  conversationShowSendReceipts?: unknown
  conversationConfirmedSendReceipt?: unknown
  /** Desktop copy and save share one PNG style. Keep newer choices intact on disk. */
  conversationImageTemplate?: unknown
  /** Application identity; independent of theme and object avatars. Absence uses the shared default. */
  appIcon?: import('@agentmux/client-ui/app-icon-catalog').AppIconId
  /** App header presentation only; absent platform entries are shown. */
  channelHeaderVisibility?: Record<string, boolean>
  /** Client theme identity; omitted retains the built-in default. */
  themeId?: string
  /** Original authored records are retained even when one theme is unsupported. */
  customThemes?: Record<string, unknown>
  /** Main-owned authored Space choices; unreadable records are retained and diagnosed independently. */
  spaceObjectIcons?: Record<string, unknown>
  /** Sidebar presentation only. Neither aliases nor pins register a directory. */
  projectDirectories?: Record<string, { label?: string | undefined; topLevel?: boolean | undefined }>
  /** Original ConfigOwner conflict metadata; callers cannot publish or roll back these nonces. */
  spaceObjectIconRevisions?: Record<string, unknown>
  /** Executor-owned decoration, edited with its template; durable key stays stable. */
  agentAvatars?: Record<string, AgentAvatarAppearance>
  appAppearance?: AppAppearanceId
  terminalTheme: TerminalThemeId
  /**
   * Optional so the field lands without a version bump or a migration (the same path the sibling
   * `notifications` field took): a config written before it existed still parses, and consumers resolve
   * an absent value to `TERMINAL_FONT_SIZE_DEFAULT`. Absence therefore means "the default", never
   * "zero". Persisted values are guaranteed in range because the schema clamps every write.
   */
  terminalFontSize?: number
  /** Optional whole CSS pixels in the Editor range; absence inherits the App body size. */
  editorFontSize?: number
}

export type BrowserToolbarConfig = {
  selectElement: boolean
  screenshot: boolean
  devTools: boolean
  viewport: boolean
  saveBookmark: boolean
  more: boolean
}

export type BrowserConfig = {
  /** Website-created pages; absence uses scene defaults without changing existing pages. */
  newPagePlacement?: Partial<import('./browser-new-page-placement').BrowserNewPagePlacement>
  /** Absence keeps automatic memory release enabled; manual safe actions are independent. */
  automaticMemoryRelease?: boolean
  /** An https address a person chose for checking where a Profile's route reaches; absent means off. */
  exitCheckUrl?: string
  /** Optional presentation-only preferences; absence uses shared effective defaults. */
  agentControl?: Partial<import('./browser-agent-control').BrowserAgentControlPreferences>
  /** Optional start-page presentation consumed by a caller that opts into it. */
  startPage?: Partial<import('./browser-start-page').BrowserStartPageConfig>
  /** Optional navigation density; absence uses shared effective defaults without a write. */
  surveyThumbnails?: Partial<import('./survey-thumbnail-layout').SurveyThumbnailLayout>
  surveyBrowsing?: Partial<import('./survey-browsing').SurveyBrowsingPreferences>
  /** Personal site notes destination across Projects. Absence is off. */
  surveySiteNotes?: string
  /**
   * Agent 驱动浏览器页面的总开关。可选是因为字段是后加的——`ConfigStore.get` 会把缺席补成具体的
   * `false` 并落盘一次（同 scratch/notifications 的补齐），所以缺席从不意味着"开"。
   * 这是一个总开关，不是权限分级：开了就是全套页面能力可用。
   */
  agentAutomation?: boolean
  agentScreenshots?: boolean
  /**
   * 用户对「把某个 scheme 的应用链接交给系统」记住的答案，按 scheme 名存（不带冒号，如 `alphaapp`）。
   *
   * 为什么按 scheme 而不按站点：用户回答的那一问是「准不准这类链接启动本机应用」，那是一个关于
   * **目标应用**的判断，不是关于当前这个页面的。按站点存会让同一个应用链接在文档域和开放平台域
   * 上各问一次，而用户两次想的是同一件事。
   *
   * 缺席即「没问过」，不是「拒绝」——这三档必须分得开（见 `appLinkOutcome`）。同 `agentAutomation`
   * 一样 optional，理由也一样：既有磁盘 config 没有这个字段，写成必需会让 browser 整块判失败。
   * 但这一个**不**回填成 `{}`：空对象与缺席在语义上完全一样（都是「一个都没记过」），补一次盘
   * 只是白写。
   */
  appLinkSchemes?: Record<string, AppLinkSchemeChoice>
  toolbar: BrowserToolbarConfig
}

/**
 * 当前配置形状的版本号，唯一真源。
 *
 * 本仓对配置演进的答案是**版本号 +1 然后重置**，不是往读取路径上叠回填（见测试
 * `resets retired config to current default without migration or fallback`）。凡改动配置形状到
 * 「旧文件读出来在语义上已经不对」的程度，就把这个数字 +1：低于它的磁盘配置被删掉重置成当前默认，
 * 等于它的正常校验，高于它的严格拒绝并保留文件（不猜未来形状）。
 *
 * 落在 contracts 而不是 config-store，是因为这个数字有**五**处消费者：本文件的 `AppConfig.version`
 * 类型、config-store 的 zod 字面量、`DEFAULT_CONFIG.version`、`get()` 里的重置阈值、以及 renderer
 * 那份浏览器预览用的 mock config。它们必须联动，而分居各处的联动常量必然 drift。
 *
 * 值得记下的是**谁在守它**：漏改这里的类型时，2058 条测试全绿（vitest 只转译不查类型），只有
 * `tsc --noEmit` 报错；而 tsc 是逐个挖的——修好类型才暴露出 api.ts 那处，一共两轮。所以这条的守卫是
 * 类型检查而不是测试，落在 `pnpm check` 的第一步（`pnpm typecheck` → 各包 `tsc --noEmit`）。只跑
 * `pnpm test` 验不出这一族漂移。
 */
export const CONFIG_VERSION = 9

/**
 * 用户自己的一条本地 prompt。
 *
 * 这一族此前是渲染层的一个 `as const` 数组（`COMPOSER_SHORTCUT_PRESETS`），于是「快捷指令」有两套：
 * Provider 声明的原生命令，和代码里写死的两条 prompt。用户的判断是「应该只有一套」，且要能自定义
 * ——所以正文搬到配置里，内置那两条降为**可改可删的默认项**。删掉即永久没有：保留一档不可删的
 * 内置就是保留两套数据所有权，只是把重复从界面挪到了数据层。
 *
 * `keyword` 一个字段供两处识别：`/` 候选的补全词，以及正文里的裸词识别（打出 `eli5` 即命中）。
 * 不建第二份注册表——两份清单必然漂移，而漂移时自己不会响。
 *
 * `providerId` 缺席即「对所有 Agent 可见」，不是「对谁都不可见」：一条不绑定的 prompt 是通用的，
 * 那是最常见的情形，所以它必须是缺席的那一档。绑定后只在该 Provider 的 Composer 出现。
 */
export type ComposerShortcut = {
  id: string
  keyword: string
  label: string
  body: string
  providerId?: AgentProviderId
  states?: AgentDisplayState[]
  /** Optional binding on this same saved Prompt; keyword remains the reaction code. */
  reactionIcon?: import('@agentmux/core/prompt-reaction').PromptReactionIcon
}

export type { GoalsCommonActionRef, GoalsCommonActionsConfig } from '@agentmux/host/goals-preferences'

export type AppConfig = {
  version: typeof CONFIG_VERSION
  hosts: HostConfig[]
  meshMapLocations?: import('./mesh-map-locations').MeshMapLocations
  meshNetworkMapLocations?: import('./mesh-map-locations').MeshMapLocations
  executors: Record<AgentExecutorId, AgentExecutorConfig>
  workspaces: WorkspaceRecord[]
  appearance: AppearanceConfig
  browser: BrowserConfig
  toolkit?: ToolkitPreferences
  /** Local human presentation and explicitly shared context for new Agent launches. */
  profile?: import('@agentmux/host/mote-model').UserProfile
  focus?: import('./focus-preferences').FocusPreferences
  notes?: import('./notes-preferences').NotesPreferences
  markdown?: import('./markdown-preferences').MarkdownPreferences
  goals?: import('@agentmux/host/goals-preferences').GoalsPreferences
  /** Authored continuity preferences; Core resolves defaults when a new recovery intent is admitted. */
  continuity?: Partial<import('@agentmux/core/agent-session-recovery').AgentMuxContinuityPolicy>
  /** New-task form defaults only; saving preferences never creates or changes a task. */
  automation?: import('./automation-preferences').AutomationPreferences
  /** Retained historical preference data. Availability observation never gates startup. */
  startup?: { skipAgentAvailabilityCheckWait?: boolean }
  // Optional so the field can land without a version bump or a migration: `ConfigStore.get` fills the
  // explicit default when it is absent (same shape as the scratch-workspace back-fill), and every read
  // goes through resolveNotificationModeId, which also defaults. Absence therefore never means "off".
  notifications?: NotificationSettings
  /** User-facing A2A arrival banners; independent of Agent Inbox reference delivery. */
  a2a?: import('./a2a-preferences').A2APreferences
  /**
   * 用户拥有的本地 prompt 库。可选是因为字段是后加的（同 `appLinkSchemes` 的落地路径），既有磁盘
   * config 没有它，写成必需会让整块配置判失败。
   *
   * 与 `notifications` 不同，这一个**不回填**：缺席就地解析成空列表，不补一次盘。理由同
   * `appLinkSchemes`——空与缺席语义完全一样（都是「一条都没有」），补盘只是白写。更要紧的是它必须
   * 不回填：内置那两条是 `DEFAULT_CONFIG` 里的默认项，用户删光之后配置里就是空列表，任何「缺席即
   * 补上默认」的回填都会把删掉的东西送回来——删了又回来比一开始不能删更糟。
   */
  composerShortcuts?: ComposerShortcut[]
  /**
   * The user's own derived actions and hidden official ones. Official actions live in Core and
   * are never copied here; absence means no custom actions and every official action visible.
   */
  agentDerivedActions?: import('@agentmux/core/agent-derived-actions').AgentDerivedActionsConfig
  /** Absence shows the starter directory. An explicitly empty items list is an authored choice. */
  goalsCommonActions?: GoalsCommonActionsConfig
  /**
   * 用户就地选的 Project Rail 密度档。可选是因为字段后加（同 `appLinkSchemes` 的落地路径）：既有
   * 磁盘 config 没有它，写成必需会让整块判失败。
   *
   * **不回填**（同 `appLinkSchemes`）：缺席即默认档，读的地方一律 `?? 'default'`，落盘只在用户
   * 真的切了档时发生。密度是看法不是数据，补一次盘只是白写。
   */
  projectRailDensity?: ProjectRailDensity
  /** Show recorded author time in Git History rows. Absence means true without backfilling disk. */
  gitHistoryShowTime?: boolean
  moteDirectoryView?: MoteDirectoryView
  moteDirectoryAvatarSize?: number
  /** Absent means Topics; changing this does not retarget an already mounted directory panel. */
  promotion?: { enabled: boolean }
  topicDirectoryInitialView?: TopicDirectoryInitialView
  /**
   * 复制路径时是否给绝对地址。默认（缺席 / `false`）把当前用户家目录缩写成 `~`；`true` 是用户主动
   * 选择的「我要绝对路径」这一档。用户原话：「默认是波浪线，但也可以支持用户配置这种绝对地址」，
   * 所以默认值就是缩写，这个开关是 opt-out。
   *
   * 可选且**不回填**（同 `appLinkSchemes` / `projectRailDensity`）：既有磁盘 config 没有它，缺席
   * 与默认（缩写）语义完全一样，补一次盘只是白写；读处一律 `=== true` 判绝对档。落盘只在用户真的
   * 勾了绝对路径时发生。
   */
  copyPathsAsAbsolute?: boolean
  /** Initial layout of newly mounted Agent message tools; absence uses one line without backfilling. */
  messageToolInitialLayout?: MessageToolInitialLayout
  /** Initial state for new long pastes. Absence keeps automatic folding enabled. */
  humanContext?: { agentPage?: import('@agentmux/core/control').HumanContextPageDefaults }
  messageToolCollapseLongPastes?: boolean
  /** Literal completion prefixes; null disables only that shortcut, absence retains defaults. */
  messageToolCompletion?: ComposerInputConfig
}

/** A live observation response from Main for this Workspace path. */
export type WorkspaceFileObservation = { status: 'unsupported' }

/** The original SSH connection and root captured by the file consumer. */
export type WorkspaceSshFileTarget = { host: SshHostConfig; workspacePath: string }
export function matchesWorkspaceSshFileTarget(
  workspace: Pick<WorkspaceRecord, 'hostId' | 'path'> | undefined, host: HostConfig | undefined, target: WorkspaceSshFileTarget
): boolean {
  return workspace?.hostId === target.host.id && workspace.path === target.workspacePath && sameHostConnectionConfiguration(host, target.host)
}
export const ORIGINAL_FILE_HOST_CHANGED = {
  status: 'error',
  code: 'WORKSPACE_FILE_HOST_CHANGED',
  message: 'The original SSH connection changed. Restore it in Settings to check this file.'
} as const

/** Evidence retained with a recovered Recall draft until its catalog address is confirmed. */
export type RecallLocation = {
  libraryId: string
  noteId: string
  from: import('@agentmux/core/notebook-catalog').NoteResource
  to: import('@agentmux/core/notebook-catalog').NoteResource
  revision: string
}

export type FileDocument = {
  recallLocation?: RecallLocation
  /** The attached Main file can be re-read but cannot receive external-change notifications. */
  manualObservation?: { hostId: string; workspacePath: string; sshTarget?: WorkspaceSshFileTarget }
  /** Original Source binding acquired by a complete read; physical provenance is readIdentity. */
  readSource?: import('./source-files').SourceFileReadLocation
  /** Previously observed Main metadata, never merged into another Source's attribution. */
  legacyMainNote?: { noteId: string; resource: import('@agentmux/core/notebook-catalog').NoteResource;
    provenance?: import('@agentmux/core/note-provenance').NoteProvenanceSnapshot; target?: import('./note-file-editing').NoteFileHistoryTarget }
  readIdentity?: import('@agentmux/core/files').FileReadIdentity
  path: string
  content: string
  revision: string
  /** One-time client content backup; never a canonical Note body or a replay queue. */
  noteConversion?: {
    originalContent: string
    originalRevision: string
    source: import('@agentmux/core/notebook-catalog').NoteResource
    /** Original buffer state at conversion time; absence means it was not recorded. */
    wasDirty?: boolean
    unconfirmedWrite?: { content: string; expectedRevision: string | null; generation: number; resource: { hostId: string; path: string } }
  } | undefined
  /** Original trusted metadata, bound to this exact Markdown body and resource. */
  noteProvenance?: import('@agentmux/core/note-provenance').NoteProvenanceSnapshot
  /** Local last-save observation; never part of the filesystem body or public read DTO. */
  noteWriteAttribution?: import('@agentmux/core').NoteWriteAttribution | undefined
  /** Durable client recovery facts on this original File session, outside Markdown. */
  noteEditing?: import('./note-file-editing').NoteFileEditing
}

export type WorkspaceFileReadResult =
  | { status: 'read'; document: FileDocument }
  /** Raw bytes have binary evidence; no decoded content may enter the editable document owner. */
  | { status: 'binary'; path: string; revision: string; byteLength: number }
  | { status: 'deleted' }
  // The target exists but is a directory. Not an error: the caller reveals it in the file tree
  // instead of opening it as a document. Path detection is pure-string, so a directory path is a
  // valid clickable link; only Main can tell it is a directory, so Main says so here.
  | { status: 'directory' }
  | { status: 'error'; code: string; message: string }

export type WorkspaceFileWriteInput = {
  path: string
  content: string
  expectedRevision: string | null
  baseContent?: string
  operationId?: string
}
export type WorkspaceFileRestoreInput = { path: string; noteId: string; expectedRevision: string; operationId: string; eventId: string }
export type WorkspaceFileUndoInput = Omit<WorkspaceFileRestoreInput, 'eventId'> & { batchId: string; batchLastEventId: string }

export type WorkspaceFileWriteResult =
  ( { status: 'written'; revision: string; fileWitness?: import('@agentmux/core/note-history').NoteFileWitness; content?: string; contentUnavailable?: string; noteAttribution?: import('@agentmux/core').NoteWriteAttribution; noteProvenance?: import('@agentmux/core/note-provenance').NoteProvenanceSnapshot; noteTitleProjection?: import('@agentmux/core/note-title').NoteTitleProjection }
  | { status: 'conflict'; observedRevision: string | null; noteConflict?: import('@agentmux/core/files').NoteWriteConflict; noteConflictUnavailable?: string }
  | { status: 'error'; code: string; message: string }
  | { status: 'unknown'; code: string; message: string }) & { noteHistory?: import('@agentmux/core/note-history').NoteHistoryReceipt }

export type WorkspaceFileInvalidated = {
  workspaceId: string
  path: string
}

export type WorkspaceDirectoryEntry = {
  name: string
  path: string
  isDirectory: boolean
  isSymlink: boolean
  /** Confirmed regular-file modification time, in epoch milliseconds. Absent when unknown. */
  mtimeMs?: number
  ignored?: boolean
  linkTarget?: string
  linkIssue?: 'unavailable'
}

export type CreateWorkspacePathInput = {
  path: string
  kind: 'file' | 'directory'
}

// Not exported: only `MoveWorkspacePathInput` below reads it, as the shape of its two ends.
type WorkspacePathRef = {
  workspaceId: string
  path: string
}

export type MoveWorkspacePathInput = {
  source: WorkspacePathRef
  destination: WorkspacePathRef
}

export type WorkspacePathMoveResult =
  | { status: 'moved' }
  | {
      status: 'error'
      code: string
      message: string
      finalLocation: 'source' | 'unknown'
    }

export type CreateWorkspaceInput = {
  hostId: string
  path: string
  name?: string
  /** Require Main's committed Host to equal the connection reviewed for this operation. */
  expectedHost?: HostConfig
}

export type CreateWorktreeForBranchInput = {
  workspaceId: string
  branch: string
  path: string
  /**
   * Create `branch` from the repository's current HEAD instead of requiring it to already exist.
   *
   * `false` checks out an existing branch, while `true` creates a fresh branch from the repository
   * HEAD. Retained registration uses the separate `registerExisting` intent below.
   */
  createBranch?: boolean
  /** Register the already-confirmed worktree for this branch without running `git worktree add`. */
  registerExisting?: boolean
}

/**
 * One fan-out: the same prompt taken down N lanes, each on its own new branch and worktree.
 *
 * `baseName` is only a stem — the concrete branch names and paths are derived in main by the single
 * planning source, never chosen here, so a re-run of the same request is reproducible and no caller
 * can mint a second naming scheme.
 */
export type RunFanOutInput = {
  workspaceId: string
  prompt: string
  count: number
  baseName: string
  /** Executors to spread the lanes across, reused cyclically when there are fewer than lanes. */
  executorIds: readonly string[]
}

/**
 * What became of one lane. Mirrors the orchestrator's own three states exactly — a partial failure is
 * neither reported as total failure nor dressed up as success, and a lane that built a worktree but
 * could not launch says whether that directory is still on disk, or it becomes an orphan nobody claims.
 *
 * `cleanup` is that answer, and it uses the same vocabulary as every other teardown ({@link
 * WorktreeRetention}) rather than a second one. It was a `worktreeRetained: boolean` until the three
 * retention states were separated, and the boolean got one of them backwards: a removal that deleted the
 * directory and then failed to withdraw the record came back as `retained: true`, i.e. "the directory is
 * still there" about a directory git had just deleted. A boolean cannot carry that distinction, so it is
 * not a boolean.
 *
 * `null` means the lane's worktree was handed back — nothing is left for anyone to decide about.
 */
export type FanOutLaneOutcome =
  | { status: 'launched'; branch: string; path: string; sessionId: string }
  | {
      status: 'launch-failed'
      branch: string
      path: string
      error: string
      cleanup: { retention: WorktreeRetention; reason: string } | null
    }
  | { status: 'worktree-failed'; branch: string; path: string; error: string }

/**
 * `rejected` carries the planner's own reason (a count below one, past the ceiling, or no executors).
 * `single` is not a failure: one lane is not a bake-off, so the caller should take the ordinary launch
 * path rather than pay for orchestration to compare a result with nothing.
 */
export type RunFanOutResult =
  | { kind: 'fanout'; lanes: FanOutLaneOutcome[] }
  | { kind: 'single'; executorId: string }
  | { kind: 'rejected'; reason: string }

export type KeepOneOfFanOutInput = {
  keepWorkspaceId: string
  removeWorkspaceIds: readonly string[]
}

/**
 * Remove one worktree on its own, outside any bake-off.
 *
 * `discardChanges` is the opt-in that says what it is: without it a worktree holding uncommitted work is
 * refused and git's own words come back as the reason. Losing an agent's output is the one outcome this
 * must never produce silently, so the caller has to ask for it in a second, separate act.
 */
export type RemoveWorktreeInput = {
  workspaceId: string
  discardChanges?: boolean
}

/**
 * The sentence shown in the removal confirm dialog about what the branch keeps.
 *
 * A plain string rather than a count, deliberately. The count has three outcomes that are NOT on one
 * scale — a number, zero, and "could not be checked" — and the last one is not a number at all. Handing
 * the renderer `number | null` would make every consumer re-derive the wording, and the wording is the
 * whole point: 0 means "checked, nothing unique, safe", null means "we do not know". A consumer that
 * treats null as 0 tells the user a reassuring lie. The one place that decision is made is
 * `branchRetentionNote`, on the main side, where the count is produced.
 */
export type WorktreeRemovalNotice = {
  note: string
}

/**
 * How far a removal got before it stopped. Three genuinely different states of the world, and the reason
 * this is a field rather than something each consumer infers from the message text.
 *
 * `retained` used to carry only a `reason` string, and every consumer then guessed the cause from its own
 * context. All three guessed differently and one could not be right: the batch banner asserted "they
 * still hold changes" for every retained lane, the removal dialog offered "Discard uncommitted work?"
 * whatever git had actually said, and the fan-out's launch-failure cleanup assumed a failed removal meant
 * the directory survived. That last assumption is false in exactly one case — the one below that says so.
 */
export type WorktreeRetention =
  /**
   * The dirty-tree protection refused. The directory and its record are both intact, git's own words say
   * what is uncommitted, and discarding it explicitly is a real next step the user can take.
   */
  | 'uncommitted-changes'
  /**
   * Git failed, or a precondition did. The directory and its record are both intact and nothing was
   * discarded. There is nothing to discard here, so offering to is a lie — the reason is the whole answer.
   */
  | 'git-failed'
  /**
   * Git removed the worktree and the record could not be withdrawn. **The directory is gone** and the
   * record still points at it. This is the one retention where "still on disk" is false, so saying "it
   * still holds changes" here sends the user to look for work that is deleted.
   *
   * Removing again IS the way out, and it is the caller's next step rather than a dead end — but only
   * because the service now recognizes the state. Verified against real git (2.50.1, one fresh
   * repository per case): a retry after a completed removal exits **128** with `fatal: '<path>' is not
   * a working tree`, for plain and `--force` alike, because our own successful removal already
   * deregistered the entry. Git is telling us its half is done; there was never anything left for it
   * to do. What made this permanent was reading that as a failure — two of ours in a row, first the
   * dirty-tree probe running inside the vanished directory (128) and then the removal itself. The
   * service now skips the probe when the path provably does not exist, and treats that one sentence
   * from git as "already gone" when the directory is likewise gone, so the retry reaches the record.
   */
  | 'record-not-withdrawn'
  /**
   * An Agent launch into this checkout failed without Core confirming that no Agent was created (the
   * reply was lost, or Core reported the creation unknown). The directory and its record are both
   * intact on purpose: an Agent may already be working in it, so nothing removes it automatically. The
   * reason names the original creation operation to inspect.
   */
  | 'creation-unconfirmed'

/**
 * Mirrors the batch teardown's states rather than inventing a second vocabulary: `removed` means git
 * confirmed and the record is withdrawn, `retained` means the removal did not complete, with `retention`
 * saying how far it got and git's reason carried through unedited.
 *
 * A refusal is deliberately NOT a thrown error across this boundary. `retained` is an ordinary answer the
 * surface has to render — the whole point of the protection is that "there is work here" reaches the user.
 */
export type RemoveWorktreeOutcome =
  | { status: 'removed'; removedPath: string; config: AppConfig }
  | { status: 'closed'; config: AppConfig; closeout: import('@agentmux/core').WorktreeCloseoutReceipt }
  | { status: 'retained'; retention: WorktreeRetention; reason: string }

/**
 * One loser's fate in a keep-the-winner teardown. `retention` is required rather than optional so that a
 * new construction site cannot compile without deciding which of the three states it is reporting.
 */
export type FanOutTeardownResult =
  | { status: 'removed'; workspaceId: string; removedPath: string }
  | { status: 'closed'; workspaceId: string; closeout: import('@agentmux/core').WorktreeCloseoutReceipt }
  | { status: 'retained'; workspaceId: string; retention: WorktreeRetention; reason: string }

export type KeepOneOfFanOutOutcome = {
  keptWorkspaceId: string
  outcomes: FanOutTeardownResult[]
}

export type WorkspaceBranchRecord = {
  name: string
  worktreePath: string | null
  workspaceId: string | null
  isCurrent: boolean
}

export type WorkspaceBranchTarget = {
  hostId: string
  workspacePath: string
  repoPath: string
  worktreePath: string
  targetWorkspaceId: string | null
}

export type WorkspaceBranchesSnapshot =
  | {
      kind: 'git-repository'
      hostId: string
      repoPath: string
      branches: WorkspaceBranchRecord[]
    }
  | {
      kind: 'not-a-git-repository'
      hostId: string
      workspacePath: string
    }

export type WorkspaceSelectionResult = {
  config: AppConfig
  workspace: WorkspaceRecord
}

export type AgentLaunchInput = {
  /** Exact original Launcher of this trusted native creation, without changing launch options. */
  launcher?: { tabId: string; regionId: string }
  /** Original explicit execution choice; independent of the displayed Launcher/Zone. */
  executionWorkspaceId?: string
  /** Frozen user-selected tool resource; Main verifies the exact configured Workspace. */
  toolWorkspace?: Pick<WorkspaceRecord, 'id' | 'hostId' | 'path'>
  /** Explicit Reach: this Desktop's original Coordinator uses its own confirmed home.
   * The tool Workspace remains on the separately pinned Source Runtime. */
  sourceCoordinator?: { hostId: string; runtimeId: string; resourceRuntimeId: string; workingDirectory: 'device-home' }
  executorId: AgentExecutorId
  executorRevision?: string
  hostId: string
  workspacePath: string
  scratchTopicId?: string
  /** For same-directory recovery, workspacePath names the container. Pin the resolved Topic separately. */
  expectedTopicPath?: string
  agentSessionId?: string
  createOperationId?: string
  forkSource?: AgentMuxAgentCreateInput['forkSource']
  derivedFrom?: AgentMuxAgentCreateInput['derivedFrom']
  nativeResumeSource?: AgentMuxAgentCreateInput['nativeResumeSource']
  prompt?: string
  /** Namespace epoch frozen by the original new-create producer, never filled on retry. */
  inputEpoch?: string
  inputRuntimeId?: string
  /** Host-generated content, kept separate from the original request. */
  agentMuxNote?: string
  /** Core-authenticated author of the original creation prompt. */
  initialMessage?: AgentMuxAgentCreateInput['initialMessage']
  /** Original authenticated creation caller, including a creation without a first body. */
  creationCaller?: AgentMuxAgentCreateInput['creationCaller']
  /**
   * The choice ids the launcher picked for this Provider's declared launch options (DESCRIBE half in
   * {@link AgentCatalogEntry.launchOptions}). Core resolves each choice's argv at spawn; a choice the
   * Provider does not declare fails closed. Absent/empty leaves the Provider's own defaults untouched.
   */
  launchOptions?: LaunchOptionSelection
  cols?: number
  rows?: number
}

export type NativeAgentSessionsInput = Pick<AgentMuxRpcParams<'agent.native.ls'>, 'hostId' | 'executorId' | 'workspacePath'>
export type NativeAgentSessionsResult = AgentMuxRpcResult<'agent.native.ls'>
export type NativeAgentHistoryInput = AgentMuxRpcParams<'agent.native.history'>
export type NativeAgentHistoryResult = AgentMuxRpcResult<'agent.native.history'>
export type NativeAgentHistoryResourceInput = AgentMuxRpcParams<'agent.native.history.resource'>
export type NativeAgentHistoryResourceResult = AgentMuxRpcResult<'agent.native.history.resource'>

export type TerminalLaunchInput = {
  hostId: string
  workspacePath: string
  createOperationId?: string
  shellCommand?: string
  cols?: number
  rows?: number
}

export type DesktopInteractionResponse = import('@agentmux/core').AgentMuxInteractionOperationReceipt | {
  delivery: 'not-dispatched'
  operationId: string
  issue: string
}

export type AgentSessionControl = {
  kind: 'agent'
  hostId: string
  agentSessionId: string
  run: AgentMuxRunRef
}

/** Strict new input routes. Existing configured controls remain the configured arm
 * until their producer is cut over; both arms use the same Main/Core implementation. */
export type ConfiguredAgentInputTarget = {
  kind: 'configured-control'
  control: AgentSessionControl
}
export type SpaceMemberAgentInputTarget = {
  kind: 'space-member-target'
  target: {
    hostId: string
    target: import('@agentmux/core/space-member').PinnedSpaceMemberIdentity & { expectedRun: AgentMuxRunRef }
  }
}
export type AgentInputTarget = ConfiguredAgentInputTarget | SpaceMemberAgentInputTarget

/** One trusted person-facing transfer, fenced to the original page and exact Core Run. */
export type BrowserControlHandoff = {
  agent: AgentSessionControl
  navigationId: string
  expectedRevision: number
  /** Explicit replacement of this exact association after the person takes control. */
  expectedAgent?: Pick<AgentSessionControl, 'hostId' | 'agentSessionId'> | 'unknown'
} | {
  /** Return to the retained association without requiring a new Run authorization. */
  navigationId: string
  expectedRevision: number
  expectedAgent: Pick<AgentSessionControl, 'hostId' | 'agentSessionId'>
}

/** Reading a retained conversation needs identity, never a live Run lease. */
export type SessionHistoryReference = Pick<AgentSessionControl, 'hostId' | 'agentSessionId'>
export type OriginalOutboxApproval = { messageId: string; operationId: string; provenance: import('@agentmux/core').AgentMuxMessageProvenance }
export type SessionDispatchPageOptions = Pick<AgentMuxRpcParams<'message.dispatch.ls'>, 'afterSourceMessageId' | 'limit'>
export type SessionMessagePageOptions = Pick<AgentMuxRpcParams<'message.ls'>, 'direction' | 'beforeSequence' | 'limit' | 'replyTo'>
export type SessionMessageEventsOptions = Omit<AgentMuxRpcParams<'message.events'>, 'hostId' | 'participantSessionId'>
export type SessionSpawnPageOptions = Omit<AgentMuxRpcParams<'agent.spawn.ls'>, 'hostId' | 'participantSessionId'>

// Not exported, unlike its sibling `AgentSessionControl` (11 external narrowing sites): the two
// consumers are the `SessionControl` union below and the terminal arm of the Session union.
type TerminalSessionControl = {
  kind: 'terminal'
  hostId: string
  runId: string
  run: AgentMuxRunRef
}

export type SessionControl = AgentSessionControl | TerminalSessionControl

export type SessionStatus = {
  state: AgentDisplayState
  source: AgentMuxEvidenceSource
  observedAt: number
  detail?: string
  /** Core-owned request failure; it does not imply that the Run exited or input is unavailable. */
  failure?: NonNullable<AgentStatus['failure']>
  exitCode?: number
  /**
   * WHY an `exited` Run ended, carried verbatim from Core — synthesized there from the stop intent we
   * recorded and the code/signal the kernel observed. Absent unless the Run exited. Lets the surface tell
   * "you stopped it" (`user-stopped`) apart from "it died" (`crashed`) and from a bare 0 with no intent
   * (`unknown`), which we refuse to dress up as a clean finish.
   */
  exitReason?: AgentMuxRunExitReason
  continuity?: 'unavailable' | 'conflict'
  /**
   * WHY a continuity recovery could not happen, carried verbatim from Core.
   *
   * `continuity` alone answers "did it fail", and folding Core's distinct reasons into that single bit
   * is what makes every dead Agent read as one indistinguishable "resume unavailable". The three cases
   * call for different things from the user — a Provider that cannot resume at all is permanent, a
   * missing handle is about this one Session, and a conflict means something else already owns it — so
   * the reason has to survive the trip to the renderer. Absent for `conflict`, whose own two classes
   * ride on `continuityConflict` instead — see there for why they cannot share this field.
   */
  continuityReason?: AgentMuxAgentContinuityUnavailableReason
  /**
   * WHICH of Core's two conflict classes this is, carried verbatim.
   *
   * A separate field rather than another member of `continuityReason`: that field's union is Core's
   * *unavailable* reasons, and widening it would let a conflict value flow into the `unavailable`
   * branch of every existing switch — the compiler would stop objecting exactly where the two
   * concepts must stay apart.
   *
   * Why it must reach the renderer at all: the two classes call for **opposite** actions.
   * `session-run-changed` means this Agent Session is alive on a NEWER Run (something already resumed
   * it), so "wait" is a wrong instruction — waiting never brings back a Run that has been replaced;
   * the surface should re-read the live Session, which `sessions.refresh` does by stable
   * `agentSessionId`. `lifecycle-busy` means another lifecycle operation holds it right now, which is
   * transient — there waiting IS the right answer. Folding them lost that difference and told half the
   * users to wait for something that will never happen.
   */
  continuityConflict?: AgentMuxAgentContinuityConflictReason
}

type SessionSnapshotBase = {
  id: string
  hostId: string
  workspacePath: string
  label: string
  createdAt: number
  updatedAt: number
  processState: AgentMuxRunState
  /** A retained recovery projection has no observed Run; its placeholder state is not a process fact. */
  runUnobserved?: true
  interruptionReason?: string
  status: SessionStatus
  latestOutputBytes: number
  /** Core's coherent Run-local service facts; absence is unobserved, never child exit.
   * Renderer ordinary Sessions retain this membership seed; live revisions belong to runServiceProjection.
   * Main/Core snapshots still carry their current coherent observation. */
  nativeService?: AgentMuxNativeService | null
}

/**
 * 「PTY 为什么消失」那一条事实，从任何带着它的形状里取出来。
 *
 * Core 的 `runExitFacts` 将此事实交给状态投影以解释原因；这里另负责 Session 本体上的字段，
 * 且只有 interrupted 时保留。为什么这个落点也收成一处：这一段
 * `...(state === 'interrupted' && reason ? { interruptionReason: reason } : {})` 此前在三个地方
 * 各抄了一份——主进程的 agent 快照、主进程的 terminal 快照、renderer 的实时事件路径。
 *
 * 漏抄一处没有任何东西会红（字段可选、投影不要求在场），而后果是具体的：SessionPane 靠
 * `interruptionReason === 'daemon_restart'` 决定要不要自动重开一个终端。实时路径丢掉这条事实时，
 * 一个被 daemon 重启打死的终端不会自动恢复，只会摊着一个「Check again」——而按 PTY 已经没了的
 * 事实，那个按钮永远不可能成功。同一族事故已经发生过两次（`exitSignal`、`exitReason` 各一次，
 * 都是「崩溃当下看不到、reload 之后反而看到了」）。
 *
 * 入参收成「带这两条字段的任意对象」而不是具名类型：三个调用方的载体是三个不同的类型
 * （台账里的 run、线上的 process-state 事件），它们只在这两条上同名同义。
 */
export function runInterruptionFact(source: {
  state: AgentMuxRunState
  interruptionReason?: string
}): { interruptionReason?: string } {
  // 两个条件都必需：`interrupted` 之外的状态不该带这条（它只对「PTY 没了」有定义），而理由缺席时
  // 不能落成空串——空串会把「没说原因」伪装成「原因是空的」，也会让 daemon_restart 的判定读到假值。
  return source.state === 'interrupted' && source.interruptionReason
    ? { interruptionReason: source.interruptionReason }
    : {}
}

/** Current Desktop routes for an original binding; never sent back as Core binding authority. */
export type AgentWorkPlacement = { agentHostId: string; resourceHostId: string | null }

/** Retained metadata with the same observer-relative route projection as live Sessions. */
export type SessionHistoryDescriptor = AgentSessionHistoryDescriptor & { workPlacement?: AgentWorkPlacement }

/** The Desktop wire contract admits these existing operation facts. */
export const DESKTOP_CONTINUITY_OPERATION_FIELDS = [
  'inputEpoch', 'workspaceTrust', 'moteMainEntry', 'standingIntent', 'operationId', 'agentSessionId', 'trigger', 'timingOverride',
  'policy', 'intentOperationId', 'supervision', 'previousRun', 'newRun', 'nativeTarget', 'admittedAt', 'observedAt', 'rechecks',
  'interruptedWorking', 'interruption', 'resumedInterruption', 'resumedInputBoundary', 'kind', 'reason', 'evidence', 'nextActionAt',
  'error', 'requestDigest', 'resolution', 'action', 'restartLaunch', 'errorCode', 'storageCapacity', 'recoveryInputs', 'previousInput', 'launchInput',
  'recoveryDelivery', 'frontendReconnect', 'initializationRecovery'
] as const satisfies readonly Exclude<keyof AgentMuxContinuityOperation, 'messageInput'>[]
type DesktopContinuityOperationField = typeof DESKTOP_CONTINUITY_OPERATION_FIELDS[number]
export type DesktopContinuityOperation = Pick<AgentMuxContinuityOperation, DesktopContinuityOperationField> & {
  [Field in Exclude<keyof AgentMuxContinuityOperation, DesktopContinuityOperationField>]?: never
}

export type DesktopContinuityFacts = {
  continuity?: DesktopContinuityOperation
  continuityOperations?: Record<string, DesktopContinuityOperation>
}

export type DesktopRecoverySession = Omit<AgentMuxAgentSession, keyof DesktopContinuityFacts> & DesktopContinuityFacts
type RetainedTaskTimes = Pick<AgentMuxAgentSession, 'retainedTaskActivityAt' | 'retainedTaskCompletedAt' | 'taskHistoryRunId'>

export function retainedTaskTimes({ retainedTaskActivityAt, retainedTaskCompletedAt, taskHistoryRunId }: RetainedTaskTimes): RetainedTaskTimes {
  return { ...(retainedTaskActivityAt === undefined ? {} : { retainedTaskActivityAt }),
    ...(retainedTaskCompletedAt === undefined ? {} : { retainedTaskCompletedAt }),
    ...(taskHistoryRunId === undefined ? {} : { taskHistoryRunId }) }
}
export type DesktopCreationInspection = Exclude<AgentMuxAgentCreationInspection, AgentMuxAgentSession> | DesktopRecoverySession
export type DesktopContinuityControlResult = Extract<AgentMuxContinuityControlResult, { state: 'retired' }> |
  (Omit<Extract<AgentMuxContinuityControlResult, { state: 'active' }>, 'session'> & { session: DesktopRecoverySession })

export type DesktopAgentSessionDisplay = Omit<DesktopRecoverySession, 'promptCompletionAdmission'> & {
  promptCompletionAdmission?: import('@agentmux/core/hosted').AgentMuxHostedPromptAdmissionSummary
  workPlacement?: AgentWorkPlacement
}
type TimelineRoute = { routeHostId?: string }
export type DesktopAgentTimelineSnapshot = AgentTimelineSnapshot & TimelineRoute

export type DesktopRuntimeEvent = Exclude<AgentMuxClientEvent, { type: 'agent-session' | 'agent-timeline' | 'terminal-output' | 'terminal-snapshot' }> |
  (Omit<Extract<AgentMuxClientEvent, { type: 'terminal-snapshot' }>, 'replay'> & Pick<TerminalByteSnapshot, 'replay'>) |
  Omit<Extract<AgentMuxClientEvent, { type: 'terminal-output' }>, 'data'> |
  (Extract<AgentMuxClientEvent, { type: 'agent-timeline' }> & TimelineRoute) |
  (import('@agentmux/core/timeline').AgentTimelineAppendPreview & TimelineRoute & { item: Pick<AgentTimelineItem, 'turnOutcome'> }) |
  (Omit<Extract<AgentMuxClientEvent, { type: 'agent-session' }>, 'session'> & { session: DesktopAgentSessionDisplay })

/** Events delivered only to views observing this exact Run. */
export function terminalEventRunId(event: DesktopRuntimeEvent | AgentMuxClientEvent): string | undefined {
  switch (event.type) {
    case 'terminal-output':
    case 'terminal-resized':
    case 'terminal-snapshot':
    case 'attachment-state':
      return event.run.runId
  }
}

export type SessionSnapshot = SessionSnapshotBase & (
  | RetainedTaskTimes & {
      kind: 'agent'
      providerId: AgentProviderId
      executorId: AgentExecutorId
      /** Core's native Provider/ACP Session ID for display; never a replacement for the AgentMux SID. */
      nativeSessionId?: string
      nativeHandle?: NonNullable<AgentMuxAgentSession['nativeHandle']>
      nativeHandlePersistence?: NonNullable<AgentMuxAgentSession['nativeHandlePersistence']>
      nativeBinding?: NonNullable<AgentMuxAgentSession['nativeBinding']>
      toolExecution?: NonNullable<AgentMuxAgentSession['toolExecution']>
      workPlacement?: AgentWorkPlacement
      observedNativeHandle?: NonNullable<AgentMuxAgentSession['observedNativeHandle']>
      nativeSourceObservation?: NonNullable<AgentMuxAgentSession['nativeSourceObservation']>
      hookIngressObservation?: NonNullable<AgentMuxAgentSession['hookIngressObservation']>
      hookDeliveryObservation?: NonNullable<AgentMuxAgentSession['hookDeliveryObservation']>
      nativeConfirmation?: NonNullable<AgentMuxAgentSession['nativeConfirmation']>
      capabilities: AgentCapabilities
      /** Core record freshness; activity updatedAt cannot order authoritative Session snapshots. */
      agentSessionUpdatedAt: number
      /** Durable native semantic fact, independent of the current Run's display status. */
      semanticStatus?: AgentStatus
      retainedTaskIdle?: true
      /** Live Core activity observation; it never represents task completion. */
      currentActivity?: AgentMuxAgentSession['currentActivity']
      mainSessionActivity?: AgentMuxAgentSession['mainSessionActivity']
      nativeSubagents?: AgentMuxAgentSession['nativeSubagents']
      continuity?: DesktopContinuityFacts['continuity']
      continuityOperations?: DesktopContinuityFacts['continuityOperations']
      /** Core-owned terminal capability fact; absent means no active degradation marker. */
      terminalFrontend?: AgentMuxAgentSession['terminalFrontend']
      terminalCapability?: AgentTerminalCapabilityState
      terminalPromptDelivery?: AgentTerminalPromptDeliveryState
      /** Desktop display-read failure on this exact Session/Run; never a Runtime availability fact. */
      timelineObservation?: { run: AgentMuxRunRef; code: string; message: string }
      creation?: NonNullable<AgentMuxAgentSession['creation']>
      forkedFrom?: NonNullable<AgentMuxAgentSession['forkedFrom']>
      /** Core-owned admission identity. null is confirmed empty; undefined is unknown. */
      promptSubmissionPredecessor?: string | null | undefined
      inputEpoch?: string
      /** Core-confirmed refusal of the original complete input, never a later invocation failure. */
      promptInputNotApplied?: import('@agentmux/core/prompt-condition').AgentPromptNotApplied | undefined
      /** Core-owned fact that this Run's live output channel could not be re-established; absent means healthy. */
      terminalOutputChannel?: AgentTerminalOutputChannelState
      structuredPromptInput?: true
      nativeMemberActivity?: NonNullable<AgentMuxAgentSession['nativeMemberActivity']>
      nativeTurnModel?: AgentMuxAgentSession['nativeTurnModel']
      nativeConfiguration?: AgentMuxAgentSession['nativeConfiguration']
      nativeInformation?: AgentMuxAgentSession['nativeInformation']
      contextWindowUsage?: AgentMuxAgentSession['contextWindowUsage']
      pendingInteraction?: AgentMuxInteractionRequest
      /** Completed native request whose original typed answer receipt still belongs to Core. */
      completedInteractionResponse?: { requestId: string; operationId: string; acknowledged: boolean }
      interactionResponseUnavailableReason?: string
      /**
       * The launch-option choice ids that fixed this Agent's security posture at spawn, projected from
       * the Core Session record so a surface can show what this Agent is ALLOWED to do without asking
       * the user to remember what they picked. This is the DESCRIBE half only — ids, resolved against
       * the Provider's catalog declaration for labels. The argv these ids resolve to never leaves Core.
       * Absent when the create narrowed nothing, in which case the Agent runs on the Provider's own
       * defaults and no scope is displayed rather than a guess.
       */
      launchOptions?: LaunchOptionSelection
      /**
       * 最近一个 turn 的真实原生 token 用量，仅 usage 能力声明的 Provider（claude/codex）会有。缺席读作
       * "此 Provider 不报 token 用量"或"还没有一 turn 的用量"，UI 两者都不显示 0 或估算值。
       */
      turnUsage?: AgentTurnUsage
      control: AgentSessionControl
    }
  | { kind: 'terminal'; providerId: null; control: TerminalSessionControl; terminalRecovery?: TerminalRecoveryNotice }
)

export const RUNTIME_BINDING_SAVE_STEP = 'Saving Runtime binding'
export const RUNTIME_MEMBERSHIP_READ_STEP = 'Reading Runtime state'
export const SAVED_TERMINAL_READ_STEP = 'Reading saved Terminal references'

export const RUNTIME_CONNECTION_STEP = 'Connecting to Runtime'
export const CONTROL_ENDPOINT_PUBLICATION_STEP = 'Publishing control endpoint'

export const CONNECTION_OBSERVATION_SOURCE_STEP = 'Connection observation source unconfirmed' as const

export type RuntimeEvent = {
  type: 'core'
  /** Passive exact-Host metadata, attached only to connection-state events. */
  hostTransport?: HostTransportSnapshot | null
  /** Original Main metadata order; independent of business event ordering. */
  hostTransportSequence?: number
  hostId: string
  event: DesktopRuntimeEvent
  /** Present only when this endpoint's observation availability changes. */
  endpointWarning?: RuntimeEndpointWarning | null
  /** An observation owner clears only its own Host and step, including during startup. */
  endpointObservation?: { step: string; warning: RuntimeEndpointWarning | null;
    /** Only an exact complete Core observation settles this earlier protocol-source gap. */
    resolvedSteps?: readonly [typeof CONNECTION_OBSERVATION_SOURCE_STEP] }
}

export type RuntimeEndpointWarning = {
  /** A failed observation does not declare this Host's Runtime unavailable. */
  scope?: 'observation'
  /** A configuration workflow failure can coexist with a connected healthy Runtime. */
  availability?: 'connected' | 'unverified'
  hostId: string
  step: string
  code: string
  message: string
  recovery: string
  /** Original connection observation; its timestamp is not last confirmed Run health. */
  observationOrigin?: Extract<import('@agentmux/core').AgentMuxObservationOrigin, { kind: 'runtime-connection' }> | null
  evidence?: import('@agentmux/core').AgentMuxEvidence
}

export type SessionHistorySourcesRequest = { observation: true; hostId?: string; page?: true; afterAgentSessionId?: string; checkOriginalSession?: true }

/** Only successful Host reads are in sources; warnings retain this cut's unresolved Hosts. */
export type SessionHistorySourcesObservation = {
  /** Last delivered identity on each Host that has another page. */
  next?: SessionHistoryReference[]
  sources: SessionHistoryDescriptor[]
  warnings: RuntimeEndpointWarning[]
}

/** Exact retained metadata lookup; Runtime IDs name semantic Core owners, never ctxmux instances. */
export type SessionHistorySourceReference = (SessionHistoryReference & { checkOriginalSession?: true }) | { runtimeId: string; agentSessionId: string }
export type SessionHistorySourceObservation = {
  reference: SessionHistorySourceReference
  source: SessionHistoryDescriptor | null
  issue: { code: string; message: string; recovery: string } | null
}

export type ProviderCatalogObservation = {
  catalog: AgentCatalogEntry[]
  catalogsByHost: Record<string, AgentCatalogEntry[]>
  warnings: RuntimeEndpointWarning[]
}

/** Electron does not preserve custom Error fields; this carries Core's exact write facts. */
export type SessionInputWriteResult = { ok: true; inputReceipt?: import('@agentmux/core').AgentInputSubmissionReceipt | import('@agentmux/core').MoteInputSubmissionReference | import('@agentmux/core/mote-dialogue').MoteDialogueInputReference } | { ok: false; error: {
  code: string; message: string; detail?: string; controlFailure?: AgentMuxControlFailure; logId?: string
  storageFailure?: import('@agentmux/core').AgentMuxStorageFailure
  storageCapacity?: import('@agentmux/core/delivery-attempt').DeliveryFailure['storageCapacity']
  moteMainRollover?: import('@agentmux/core/mote-dialogue').MoteMainRolloverDecision
} }
/** The same plain error owner carries read/control results through Electron. */
export type SessionInputOperationResult<T> = { ok: true; value: T } | { ok: false; error: import('@agentmux/core/delivery-attempt').DeliveryFailure & { code: string } }
/** Launch outcome crosses Electron as data; a rejected invoke alone cannot prove no start. */
export type SessionAgentLaunchResult = { ok: true; result: AgentLaunchResult } | { ok: false; error: {
  code: string; message: string; detail?: string; controlFailure: AgentMuxControlFailure
  storageCapacity?: import('@agentmux/core/delivery-attempt').DeliveryFailure['storageCapacity']
  agentSessionId?: string; createOperationId?: string
  executionRecovery?: AgentExecutionRecoveryReference
} }

/** Main's exact original Coordinator, plus Core's acknowledged immutable intent locator. */
/** Frozen locator only; it carries no prompt, grant, caller or current configuration. */
export type AgentExecutionLegacyLocator = {
  hostId: string
  agentSessionId: string
  createOperationId: string
  toolWorkspace: { hostId: string; path: string }
}
export type AgentExecutionLegacyObservation = {
  target: AgentExecutionRecoveryReference
  inspection: import('@agentmux/core').AgentExecutionInspection
}

export type AgentExecutionRecoveryReference = {
  coordinator: { hostId: string; runtimeId: string }
  reference: import('@agentmux/core').AgentExecutionReference
  failure?: import('@agentmux/core').AgentExecutionFailure
}

/** Reading identity only: `active` is a durable record state, never a process observation. */
export type AgentSessionNameMetadata = {
  agentSessionId: string
  hostId: string
  providerId: AgentProviderId
  executorId: AgentExecutorId
  workspacePath: string
  label: string
  promptTitle?: string
  /** A historical task time from the original Session directory, independent of the current Run. */
  retainedTaskActivityAt?: number
  retainedTaskCompletedAt?: number
  state: 'active' | 'retired'
}

export type AutomationConnection = { host: HostConfig; runtimeId?: string | undefined }
type DesktopAutomationResult<M extends AutomationMethod> = AutomationResultMap[M] &
  (M extends 'automation.list' ? { ownerRuntimeId?: string } : unknown)

/** Ephemeral original-client channel observation; never persisted or inferred from Host configuration. */
export type HostTransportSnapshot = import('@agentmux/core').RemoteTransportObservation & { runtimeId?: string }

/** Names are independently observed from the original Core store. */
export type SessionNameObservation =
  | { sessionNameMetadata: AgentSessionNameMetadata[]; sessionNameMetadataWarning?: never }
  | { sessionNameMetadata?: never; sessionNameMetadataWarning: { code: string; message: string; recovery: string;
      availability?: NonNullable<RuntimeEndpointWarning['availability']> } }

export type RuntimeSnapshot = {
  hostTransports?: Record<string, HostTransportSnapshot | null>
  /** Hosts whose exact membership read completed in this cut. Omission carries no new proof. */
  observedHostIds?: readonly string[]
  /** Synchronous current-client metadata cut, after this snapshot’s awaited Runtime reads. */
  hostTransportCut?: number
  /** Connected hosts whose daemon launch provenance could not be verified. */
  runtimeOwnershipWarnings?: string[]
  /** These endpoints did not provide an authoritative complete projection. */
  runtimeEndpointWarnings?: RuntimeEndpointWarning[]
  /** Non-secret, app-lifetime notice for incomplete local shell environment loading. */
  environmentWarning?: string
  /** Main-owned native App icon projection; transient and independent of saved appearance or Run health. */
  appIconIssue?: string | null
  /**
   * Absolute path of the local machine's home directory, merged in at the ipc layer (same shape as
   * `environmentWarning`: a main-process fact, not something `RuntimeController` produces). The renderer
   * has no `process`/`os` access, so this is how it learns the real home value — the one input the copy
   * path abbreviation (`~`) is allowed to test against. Absent when unknown; the renderer then does not
   * abbreviate rather than guessing.
   */
  localHome?: string
  sessions: SessionSnapshot[]
  recoveryCandidates: AgentSessionRecoveryCandidate[]
}

export type SessionTimelineObservation = {
  source: SessionHistoryReference
} & ({ timeline: DesktopAgentTimelineSnapshot } | { issue: { code: string; message: string } })

export type AgentSessionRecoveryCandidate = RetainedTaskTimes & {
  inputEpoch?: string
  workPlacement?: AgentWorkPlacement
  toolExecution?: NonNullable<AgentMuxAgentSession['toolExecution']>
  agentSessionId: string
  hostId: string
  workspacePath: string
  providerId: AgentProviderId
  executorId: AgentExecutorId
  /** Durable native identity remains displayable while its Run is unavailable. */
  nativeSessionId?: string
  nativeHandle?: NonNullable<AgentMuxAgentSession['nativeHandle']>
  nativeHandlePersistence?: NonNullable<AgentMuxAgentSession['nativeHandlePersistence']>
  nativeBinding?: NonNullable<AgentMuxAgentSession['nativeBinding']>
  observedNativeHandle?: NonNullable<AgentMuxAgentSession['observedNativeHandle']>
  nativeSourceObservation?: NonNullable<AgentMuxAgentSession['nativeSourceObservation']>
  nativeConfirmation?: NonNullable<AgentMuxAgentSession['nativeConfirmation']>
  capabilities: AgentCapabilities
  /** Core's last native semantic state; missing entry time remains unknown. */
  semanticStatus?: AgentStatus
  retainedTaskIdle?: true
  continuity?: DesktopContinuityFacts['continuity']
  continuityOperations?: DesktopContinuityFacts['continuityOperations']
  terminalCapability?: AgentTerminalCapabilityState
  label: string
  createdAt: number
  updatedAt: number
  run: AgentMuxRunRef
}

/**
 * A placement step after creation that is unconfirmed. `launcher-position` is the created Agent's own Region;
 * `goal-discussion` is a Goal's discussion binding. Neither revokes the actual Core creation or input receipt.
 */
export type AgentPlacementIssue = { scope: 'launcher-position' | 'goal-discussion'; message: string }
export type AgentLaunchResult = {
  placementIssue?: AgentPlacementIssue
  /** One public Core creation receipt; missing display reads never revoke it. */
  created: DesktopRecoverySession
  creation?: NonNullable<AgentMuxAgentSession['creation']>
  session?: Extract<SessionSnapshot, { kind: 'agent' }>
  timeline?: DesktopAgentTimelineSnapshot
  projectionFailures: Array<{ step: 'session' | 'timeline'; message: string }>
}

/** Facts needed by the common terminal reader, independent of Provider declarations. */
export type TerminalSessionSnapshot = Pick<SessionSnapshot,
  'id' | 'hostId' | 'workspacePath' | 'label' | 'createdAt' | 'updatedAt' |
  'processState' | 'status' | 'latestOutputBytes' | 'nativeService' | 'runUnobserved' | 'interruptionReason'> & (
  | Pick<Extract<SessionSnapshot, { kind: 'agent' }>,
    'kind' | 'providerId' | 'executorId' | 'agentSessionUpdatedAt' | 'control' |
    'terminalCapability' | 'terminalOutputChannel' | 'hookIngressObservation' | 'hookDeliveryObservation'>
  | Pick<Extract<SessionSnapshot, { kind: 'terminal' }>, 'kind' | 'providerId' | 'control'>
)
export type TerminalAttachResult = Omit<SessionAttachResult, 'session'> & { session: TerminalSessionSnapshot }

export type TerminalReadingRequest = Extract<import('@agentmux/core').AgentMuxRunAttachmentRequest, { kind: 'terminal-read' }>

export type SessionAttachResult = Omit<TerminalByteSnapshot, 'run'> & {
  attachmentId: string
  session: SessionSnapshot
  /** Geometry confirmed by the Runtime snapshot that supplied this replay. */
  currentSize: { cols: number; rows: number } | null
}

/** Ordered retained bytes for an already-owned attachment; creates no Desktop lease. */
export type SessionReplayResult = Pick<SessionAttachResult, 'replay' | 'gap'>

export type SessionRestartResult = Omit<import('@agentmux/core/agent-session-recovery').AgentMuxAgentRestartInspection, 'session'> & {
  session?: SessionSnapshot
}

export type SessionRecoveryRequest = Pick<import('@agentmux/core/agent-session-recovery').AgentMuxAgentContinuityInput,
  'trigger' | 'timingOverride' | 'input' | 'inputEpoch'> & {
  moteMain?: Pick<import('@agentmux/core/mote-dialogue').MoteDialogueInputSubmit, 'target' | 'expectedRoleRevision'>
  focusTask?: import('@agentmux/core/focus-control').AgentMuxFocusTaskReference
  inputImages?: readonly import('@agentmux/core').AgentInputImageReference[]
  terminal?: { action: 'inspect' | 'continue'; runtimeId?: string }
}

type TerminalRecoveryPending = Extract<import('@agentmux/core').AgentMuxTerminalRecoveryResult, { kind: 'pending' }>

/** Renderer-only summary for one original Terminal. Core retains the authoritative operation. */
export type TerminalRecoveryNotice =
  | { kind: 'pending'; operationId: string; receipt?: TerminalRecoveryPending; error?: string }
  | { kind: 'replaced'; originalRunId: string; interrupted: boolean }

export type SessionRecoveryResult =
  | { kind: 'terminal-restarted' | 'terminal-reattached'; session: SessionSnapshot }
  | { kind: 'terminal-pending'; recovery: TerminalRecoveryPending }
  | { kind: 'reattachable' | 'resumed'; session: SessionSnapshot }
  | (Omit<Extract<AgentMuxAgentContinuityResult, { kind: 'unavailable' }>, 'continuity'> & Pick<DesktopContinuityFacts, 'continuity'> & {
      inputFailure?: import('@agentmux/core/delivery-attempt').DeliveryFailure & { code: string }
    })
  | (Extract<AgentMuxAgentContinuityResult, { kind: 'retired' | 'conflict' | 'pending' }> extends infer Outcome
    ? Outcome extends { kind: string } ? Omit<Outcome, 'continuity'> & Pick<DesktopContinuityFacts, 'continuity'> : never : never)

export type HostCheckResult = {
  input: HostConfig
  outcome: import('@agentmux/core').AgentMuxHostCheckOutcome
  detail: string
}

export type ExecutorDetectionInput = {
  executorId: AgentExecutorId
  providerId: AgentProviderId
  command: string
  host: HostConfig
  environmentRevision?: string
}
export type ExecutorDetection = { input: ExecutorDetectionInput } & (
  | AgentMuxExecutorProbeResult
  | { availability: 'check-failed'; cause: { code: string; message: string }; executable?: undefined }
)
export type HostExecutorInventory = import('@agentmux/core').AgentMuxHostExecutorInventory & { routeHostId: string }
export type HostExecutorConfiguration = import('@agentmux/core').AgentMuxHostExecutorConfiguration & { routeHostId: string }

export type DesktopControlRequest = import('./workbench-close-control').WorkbenchCloseRendererRequest | AgentMuxControlRequest | import('@agentmux/core/control').MetricsRendererRequest | import('./system-web-url').SystemWebUrlRequest | import('./system-web-file').SystemWebFileRequest
  | { operation: 'workbench.message.target'; requestId: string; target: import('@agentmux/core').AgentMessageSpatialTarget }
  | { operation: 'worktree.closeout.prepare'; requestId: string }
export type DesktopControlResult = import('./workbench-close-control').WorkbenchCloseRendererResult | AgentMuxControlResult | import('@agentmux/core/control').MetricsRendererResult | import('./system-web-url').SystemWebUrlResult | import('./system-web-file').SystemWebFileResult
  | { operation: 'workbench.message.target'; projection: import('@agentmux/core').AgentMessageProjection | null }
  | { operation: 'worktree.closeout.prepare'; requestId: string; diskDurability: 'confirmed' }

export type DesktopControlResponse =
  | { requestId: string; ok: true; result: DesktopControlResult }
  | { requestId: string; ok: false; error: AgentMuxControlError }

export type DesktopControlCancellation = {
  requestId: string
  code: AgentMuxControlErrorCode
  message: string
}

export const CONTROL_REQUEST_CHANNEL = 'agentmux:control-request'
export const CONTROL_CANCEL_CHANNEL = 'agentmux:control-cancel'
export const CONTROL_RESPONSE_CHANNEL = 'control:response'

export const BROWSER_FIND_MAX_LENGTH = 1_000
export type BrowserFindInPageRequest = { forward: boolean; newSession: boolean }
/** A person's zoom step for a page: the next preset level in or out, or back to the product default. */
export type BrowserZoomStep = 'in' | 'out' | 'reset'

/** One Chromium find on the exact document it ran against; unconfirmed when no final result arrived. */
export type BrowserFindInPageResult =
  | { status: 'found'; navigationId: string; activeMatchOrdinal: number; matches: number }
  | { status: 'unconfirmed'; navigationId: string }

/** Durable original remote owner; a locator alone never grants document authority. */
export type CapsuleRemoteSource = { hostId: string; runtimeId: string }

export type BrowserRestoreInput = {
  workspaceId: string | null
  profileId: string | null
  mode?: import('@agentmux/core').AgentMuxBrowserMode
  viewport: BrowserViewport
  /** Observe an existing owner without loading a retained URL or allocating another view. */
  liveOnly?: true
}

export type BrowserSnapshot = {
  id: string
  /** Live Main lease owner. Absent on cold descriptions, never persisted or used as an input grant. */
  presentationOwnerId?: string
  /** Publication order within this live owner. Reading an existing page does not advance it. */
  presentationRevision?: number
  source?: import('@agentmux/core').AgentMuxBrowserSource
  mode: import('@agentmux/core').AgentMuxBrowserMode
  /** Durable container provenance, independent of current document authority. */
  capsuleId?: string
  capsuleOrigin?: string
  capsuleRemote?: CapsuleRemoteSource
  /** Container sharing hint, separate from the currently displayed objectLink and all authority. */
  capsuleObjectLink?: string
  capsuleOpenOperationIds?: string[]
  /** Native current-document observation only; never persisted or used as page IPC authorization. */
  capsuleActive?: boolean
  /** Current document artwork reported by Chromium, fetched through this original Profile session; transient. */
  faviconDataUrl?: string | undefined
  /** Zoom Chromium applied to the current document's site in this Profile; missing until a commit has settled. */
  zoomFactor?: number
  /** Original native host capability; missing means unconfirmed. */
  dialogTypes?: readonly import('@agentmux/core').AgentMuxBrowserDialogType[]
  navigationId: string
  profileId: string | null
  url: string
  /** Stable resource reference from the original owner; never a document URL or input authority. */
  objectLink?: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  viewport: BrowserViewport
  error: string | null
  /**
   * 这一刻有没有一段 Agent 程序在驱动这个页面。
   *
   * 应用 chrome 要认得出正在操作的是哪一格，渲染进程必须知道这件事。
   * 走这个既有快照而不是新开一条事件通路：驱动的开始与结束本来就各有一次 `emit`，
   * 新增一条通路只会让两份驱动真相有机会不一致。
   *
   * **瞬时事实，不进持久化**。`persistedSurfaceSurvives` 对 browser 面整面剥离，这一位不为自己开
   * 口子：冷启动复活一个「正在被驱动」的死标记，比不画更糟——它指的那段程序早就不在了。
   */
  driving: boolean
  /** Transient Main admission facts; missing means unknown. */
  retention?: import('@agentmux/core').AgentMuxBrowserRetention
  /** Current Main-owned input authority, independent of operation progress or display. */
  control?: import('@agentmux/core').AgentMuxBrowserControl
  /**
   * 这一页正等着用户回答「要不要把这个应用链接交给系统」。`null` 表示没有待答的。
   *
   * 走这份已经在流的快照，而不是新开一条 main→renderer 的提示通道：主进程今天**没有**任何能让
   * 渲染进程弹确认框的通路（`BrowserEvent` 只有 `updated` / `closed` 两种），新开一条意味着第二套
   * 「谁在等用户回答」的生命周期，而切 Tab、多 Region、窗口重建这些问题快照这条已经解决过一遍了。
   *
   * 和 `driving` 一样是**瞬时事实，不进持久化**：冷启动复活一个待答的提问，问的是一个早就不在的
   * 页面上的一次点击。
   */
  appLinkPrompt: { requestId: string; url: string; scheme: string } | null
  /** Transient feedback for the latest link action. Independent of the loaded document's error. */
  appLinkNotice?: { requestId: string; message: string } | null
  /** Main-owned original native certificate callback; never persisted or Agent-approved. */
  certificateRequest?: import('@agentmux/core').AgentMuxBrowserCertificateRequest | null
  sitePermissions?: import('./browser-site-permissions.js').BrowserSitePermissionState
  /** Latest bounded Browser operation projection; transient while the native page is live. */
  activity?: BrowserActivityState
  /** Explicit human recording or recovered durable draft; recovery never starts capture. */
  demonstration?: BrowserDemonstrationState
  taskAssets?: BrowserTaskAssetState
}

/** Receipts prove only the requested transition. BrowserEvent publishes the live page. */
export type BrowserControlReceipt = Pick<BrowserSnapshot, 'id' | 'navigationId' | 'control'>
export type BrowserProfileBinding = Pick<BrowserSnapshot, 'id' | 'navigationId' | 'mode' | 'profileId'>

export type BrowserProfileImportedSource = {
  browserLabel: string
  profileLabel: string
  importedAt: number
  importedCookies: number
  skippedCookies: number
  /** Skipped cookies per reason; absent on Profiles imported before reasons were kept. */
  skippedByReason?: import('./browser-profile-import-skip.js').BrowserProfileCookieSkipCounts
}

export type BrowserProfileActivity = import('@agentmux/core/control').BrowserProfileActivity
export type BrowserProfileFolder = import('@agentmux/core/control').BrowserProfileFolder

export type BrowserProfileSummary = {
  activity?: BrowserProfileActivity
  revision: string
  id: string
  label: string
  createdAt: number
  isDefault: boolean
  source: BrowserProfileImportedSource | null
  /** Identity hue chosen by the person; absent means the hue derived from the id. Never a status color. */
  hue?: number
  notes?: string
  tags?: string[]
  folderId?: string
  pinned?: true
  /** How this Profile's pages reach the network; absent follows the system settings. Never holds a password. */
  network?: import('./browser-profile-network.js').BrowserProfileStoredNetwork
  proxyBinding?: import('@agentmux/core/control').BrowserProxyBinding
  networkApplication?: import('@agentmux/core/control').BrowserProfileNetworkApplication
  environment?: import('@agentmux/core/control').BrowserProfileEnvironment
  /** Transient native application receipt; never stored with Profile metadata. */
  environmentApplication?: import('@agentmux/core/control').BrowserProfileEnvironmentApplication
  /** False when the person turned Agents off for this Profile; absent means Agents may use it. */
  agentAccess?: false
}

export type BrowserProfileTrashList = { revision: number; sequence: number; entries: import('@agentmux/core/control').BrowserProfileTrashEntry[]; legacyPendingDeletes: string[] }
export type BrowserProfileList = { proxies?: import('@agentmux/core/control').BrowserProxyAsset[]; revision: number; sequence: number; profiles: BrowserProfileSummary[]; folders: BrowserProfileFolder[]; views: import('@agentmux/core/control').BrowserProfileView[] }

/** Fields a person can change; null clears the chosen hue, an empty string clears the notes. */
export type BrowserProfileEdit = { label?: string; hue?: number | null; notes?: string; tags?: string[]; folderId?: string | null; pinned?: boolean
  /** A new route, or null to follow the system settings again; a proxy server may be the pasted line. */
  network?: import('./browser-profile-network.js').BrowserProfileNetworkInput | null
  /** Replace UA/request-language settings, or null to restore native defaults. */
  environment?: import('@agentmux/core/control').BrowserProfileEnvironment | null
  /** Whether Agents may drive Browsers in this Profile; only narrows the global switch. */
  agentAccess?: boolean }

export type BrowserProfileDeleteApproval = {
  kind: 'user-confirmed'
  operation: 'delete-profile'
  scope: 'profile'
  profileId: string
}

/** The person's confirmation to clear one site's sign-ins and site data in one Profile. */
export type BrowserProfileClearSiteApproval = {
  kind: 'user-confirmed'
  operation: 'clear-site-data'
  scope: 'profile-site'
  profileId: string
  /** Registrable domain, as listed by listProfileSites. */
  site: string
}

/**
 * What one request through a Profile's session saw. Reachable carries the HTTP status, the time and,
 * only when the body is nothing but an address, that address. A failure is unknown, never an error.
 */
export type BrowserProfileExitCheck = import('@agentmux/core/control').BrowserProfileNetworkCheck

/** A site that holds cookies in a Profile; names and counts only, never cookie names or values. */
export type BrowserProfileSite = { site: string; cookies: number }

export type BrowserProfileImportSourceSummary = {
  token: string
  browserLabel: string
  profileLabel: string
}

export { BROWSER_VIEWPORT_PRESETS } from './browser-viewport'
export type { BrowserViewport, BrowserViewportPreset, BrowserViewportSize } from './browser-viewport'

export { BROWSER_PNG_MAX_BASE64_CHARS, BROWSER_PNG_MAX_BYTES, BROWSER_PNG_MAX_PIXELS, BROWSER_PNG_MAX_DIMENSION } from '@agentmux/browser/model'
export type { BrowserPng, BrowserScreenshotCapture, BrowserScriptRunReport, BrowserElementRect, BrowserElementSelection, BrowserAnnotationMarker, BrowserPageNode, BrowserPageSnapshot, BrowserPageFrameFailure } from '@agentmux/browser/model'

export type BrowserEvent =
  | { type: 'native-opened'; browser: BrowserSnapshot; workspaceId: string | null; window: { width: number; height: number }; opening?: BrowserNativeOpening }
  | { type: 'updated'; browser: BrowserSnapshot }
  | { type: 'released'; id: string; navigationId: string }
  | { type: 'unavailable'; id: string; error: string }
  | { type: 'closed'; id: string }

export type BrowserBounds = {
  x: number
  y: number
  width: number
  height: number
}

/** Frozen placement policy for one original Chromium child request. */
export type BrowserNativeOpening = {
  /** Original native disposition requests a foreground tab; Agent work stays in the background. */
  foreground?: boolean
  /** The person explicitly chose a Profile for this new page. */
  collectInSurvey?: true
  context: import('./workbench-windows').WorkbenchReturnContext | null
  destination: import('./browser-new-page-placement').BrowserNewPageDestination
  splitDirection?: import('@agentmux/layout').SplitDirection
}

export type BrowserPresentationOccurrence = {
  presentationId: string
  /** Navigation owner of this stage when Survey or Recall hosts its own window. */
  surface?: 'survey' | 'recall' | undefined
  /** Original client navigation provenance; this never grants Browser input. */
  returnContext?: import('./workbench-windows').WorkbenchReturnContext | undefined
  location: Pick<import('@agentmux/core/control').AgentMuxSpaceLocation,
    'displayWorkspaceId' | 'groupId' | 'tabId' | 'regionId'> | { kind: 'inline' }
  /**
   * This presentation's page area is the page's own layout: while the page is not shown natively, its visible
   * geometry sets the original page's size. A page-owning card declares true. A workbench occurrence can
   * follow its own Responsive geometry only while it is the sole visible presentation.
   */
  layoutHost?: true | 'sole'
}
export type BrowserPresentationGeometry = { visible: false } | { visible: true; bounds: BrowserBounds; inputVisible?: boolean }
export type BrowserPresentationViewportPoint = { x: number; y: number }
export type BrowserPresentationMouseButton = 'left' | 'middle' | 'right'
export type BrowserPresentationMouseModifier = 'shift' | 'control' | 'alt' | 'meta'
/** Actual original Native extent in DIPs, not MediaStream's scaled videoWidth/videoHeight. */
export type BrowserPresentationSourceViewport = { width: number; height: number; zoomFactor: number }

export type BrowserPresentationActivation =
  | { kind: 'select'; /** Passive restoration keeps the existing keyboard recipient. */ focus?: 'preserve' }
  | {
      kind: 'prepare-first-press'
      /** Exact current original BrowserSnapshot.navigationId, never the displayed URL/title. */
      navigationId: string
      /** Original holder's authorized capture epoch, not a Renderer WC/Profile identifier. */
      captureId: string
      /** [0,1) within the actual contain-painted source frame; not the whole stage or Window. */
      down: BrowserPresentationViewportPoint
      button: BrowserPresentationMouseButton
      clickCount: 1 | 2
      modifiers: readonly BrowserPresentationMouseModifier[]
    }
  | {
      kind: 'commit-first-press'
      /** Main-issued one-shot scope. This scope pins the original view/Profile/nav/geometry. */
      inputScopeId: string
      up: BrowserPresentationViewportPoint
      modifiers: readonly BrowserPresentationMouseModifier[]
    }
  | { kind: 'cancel-first-press'; inputScopeId: string }

export type BrowserPresentationActivationReceipt =
  | { outcome: 'selected' }
  | { outcome: 'prepared'; inputScopeId: string; sourceViewport: BrowserPresentationSourceViewport }
  | { outcome: 'input-dispatched'; inputScopeId: string }
  | { outcome: 'already-dispatched'; inputScopeId: string }
  | { outcome: 'cancelled'; inputScopeId: string }
  | {
      outcome: 'input-unconfirmed'
      reason: 'source-changed' | 'navigation-changed' | 'capture-changed'
        | 'geometry-changed' | 'hidden' | 'window-not-focused' | 'unknown-input-scope'
        | 'input-dispatch-failed' | 'agent-control-active' | 'control-changed'
      message: string
      /** Confirmed transport submissions, never a page-effect acknowledgement; absent means unknown. */
      inputDispatch?: 'not-started' | 'press-sent' | 'gesture-sent'
    }

export type BrowserPresentationRegistration = {
  window?: import('./workbench-windows').WorkbenchWindowDocument
  browserId: string
  presentationOwnerId?: string
  occurrence: BrowserPresentationOccurrence
  geometry: BrowserPresentationGeometry
}
export type BrowserPresentationLease = { leaseId: string }
export type BrowserPresentationCapture = { captureId: string; browserId: string }
export type BrowserPresentationCaptureAck =
  /** Media admission is complete; it does not establish received page pixels. */
  | { outcome: 'ready'; trackIds: readonly [string, ...string[]] }
  /** One original Stage received a playable frame from these admitted tracks. */
  | { outcome: 'presented'; trackIds: readonly [string, ...string[]] }
  | { outcome: 'stopped'; trackIds: readonly [string, ...string[]] }
  | { outcome: 'failed'; message: string }
export type BrowserPresentationRevocationReason =
  | 'requester-ended' | 'source-replaced' | 'source-released' | 'no-visible-presentations'
/** Media resources never close or remove a Browser entity/Region. */
export type BrowserPresentationEvent =
  | { type: 'capture-revoked'; browserId: string; captureId: string; reason: BrowserPresentationRevocationReason }
  | { type: 'input-owner-changed'; browserId: string; leaseId: string | null }
  /** Physical coverage of this exact media generation; never an input selection receipt. */
  | { type: 'native-coverage-changed'; browserId: string; coverage: { leaseId: string; captureId: string } | null }
export const BROWSER_PRESENTATION_EVENT_CHANNEL = 'agentmux:browser-presentation-event'
/**
 * Main -> the document showing this exact page: a reserved chord pressed while the page itself had focus.
 * `leaseId` names the presentation holding the page; null when its Browser pane places the page directly.
 */
export type BrowserPageKeyEvent = { browserId: string; leaseId: string | null; action: BrowserPageShortcutAction }
export const BROWSER_PAGE_KEY_CHANNEL = 'agentmux:browser-page-key'
/** Main -> the workbench renderer: a View menu zoom step while one of its windows had focus. */
export const ZOOM_COMMAND_CHANNEL = 'agentmux:zoom-command'
export type ZoomCommand = { kind: 'step'; step: BrowserZoomStep } | { kind: 'failed'; message: string }

export const WINDOW_RESIZE_EVENT_CHANNEL = 'agentmux:window-resize'
/** Main -> renderer: the user clicked a notification about this Agent Session. */
export const AGENT_ATTENTION_ACTIVATE_CHANNEL = 'agentmux:agent-attention-activate'

// The four push channels below used to be hand-written string literals at BOTH ends — the sender in
// main and the `ipcRenderer.on` in preload each spelled the name out. That is not symmetric with the
// request/response channels above, and it is a silent failure mode: `webContents.send` and
// `ipcRenderer.on` both take `channel: string`, so misspelling one side compiles clean, registers a
// listener nobody ever fires, and the feature simply goes dead with no error anywhere. The
// invoke/handle surface cannot drift this way because ipc-parity.test.ts compares the two sets — but
// that extractor only reads `handle(...)`/`invoke(...)` call nodes, so `.send`/`.on` were entirely
// outside its view. Naming each channel once here makes a rename a compile error at every use site.
/** Main -> renderer: the committed configuration from its sole Main owner. */
export const CONFIG_CHANGED_CHANNEL = 'agentmux:config-changed'
/** Main -> renderer: one runtime/session event from the Agent runtime controller. */
export const SESSION_EVENT_CHANNEL = 'agentmux:session-event'
export const SESSION_HISTORY_OBSERVATION_CHANNEL = 'agentmux:session-history-observation'
/** A configured connector hosting owner; never the Binding's execution Host. */
export type ConnectionHostingTarget = { hostId: string; runtimeId: string }
export const CONNECTION_METADATA_CHANGED_CHANNEL = 'connections:metadataChanged'
export const CONNECTION_METADATA_OBSERVATION_CHANNEL = 'connections:metadataObservation'
export const USER_CONTEXT_EVENT = 'userContext:event'
export const USER_CONTEXT_SAVE_PROGRESS = 'userContext:saveProgress'
export type ContextSaveTarget = Pick<UserContextParamsMap['context.resource'], 'source' | 'sequence' | 'resourceId'>
export type ContextSaveResult = { status: 'cancelled' } | { status: 'saved'; bytes: number }
export type UserContextEvent = { token: string } & ({ ready: true } | { change: UserContextChange })
/** Main -> renderer: one embedded-browser lifecycle/navigation event. */
export const BROWSER_EVENT_CHANNEL = 'agentmux:browser-event'
export const BROWSER_TRAFFIC_CHANGED_CHANNEL = 'browser:trafficChanged'
export const NATIVE_BROWSER_VISIBILITY_CHANNEL = 'ui:nativeBrowserVisibility'
export const NATIVE_BROWSER_INPUT_CHANNEL = 'ui:nativeBrowserInput'
export const NATIVE_OVERLAY_WARNING_CHANNEL = 'ui:nativeOverlayWarning'
/** Main -> renderer: Toolkit observation and execution lifecycle events. */
export { TOOLKIT_CHANGED_CHANNEL, TOOLKIT_ENDED_CHANNEL } from './toolkit.js'
/** Main -> renderer: a watched workspace file changed on disk; re-read it. */
export const WORKSPACE_FILE_INVALIDATED_CHANNEL = 'agentmux:workspace-file-invalidated'

export type WindowResizeEvent = {
  active: boolean
}

/** Manual question answer. The original Host owns author/device/channel and native invocation. */
export type SessionQuestionReplyInput = Omit<AgentMuxSessionQuestionReplyInput,
  'agentSessionId' | 'authorHuman' | 'sourceDevice' | 'sourceChannel' | 'signal' | 'commandOverride' | 'args' | 'env'>

export type HostCreationTrustSnapshot = {
  source: import('@agentmux/core').AgentMuxCreationAuthorityIdentity
  target: AgentMuxRpcResult<'settings.hosts.trusted-sources'>
}

export type HostMessageTrustDirection = 'outbound' | 'inbound'
export type HostMessageTrustSnapshot = {
  local: AgentMuxRpcResult<'settings.hosts.message-trusted-sources'>
  remote: AgentMuxRpcResult<'settings.hosts.message-trusted-sources'>
}

export type ThemeFileExportResult = { status: 'saved'; path: string } | { status: 'cancelled' } | { status: 'download-requested' }

// Settings can grant and inspect individual approvals. Sending and advancing a Mote's review position stay outside this bridge.
export const DESKTOP_CONTEXT_METHODS = [
  'context.connectors', 'context.accounts', 'context.account', 'context.discover', 'context.sources', 'context.source', 'context.background-source', 'context.collect', 'context.history', 'context.search', 'context.item', 'context.versions', 'context.resource', 'context.media-archive', 'context.link', 'context.resolve-link',
  'context.sharing', 'context.delivery', 'context.ls', 'context.subscribe', 'context.revoke', 'context.sync', 'context.events', 'context.read',
  'context.disclose', 'context.approve', 'context.inspect'
] as const satisfies readonly UserContextMethod[]
export type PersonalAccountInput = UserContextParamsMap['context.account'] & { token: string; expectedAccountId?: string }
export type DesktopContextMethod = typeof DESKTOP_CONTEXT_METHODS[number]

export const DESKTOP_GOAL_DELEGATION_METHODS = ['goal.delegations', 'goal.collect', 'goal.patrol', 'goal.patrol.continue',
  'goal.plan.review', 'goal.plan', 'goal.plan.assignment', 'goal.plan.active'] as const
export type DesktopGoalDelegationMethod = typeof DESKTOP_GOAL_DELEGATION_METHODS[number]

export type DesktopPostureResult = import('@agentmux/core').PostureReceipt | { kind: 'declaration-changed'; catalog: AgentCatalogEntry[] | null } | null

export type AgentMuxDesktopApi = {
  capsules: import('@agentmux/core/capsule').CapsulePort
  /** Trusted App chrome addresses an exact Browser's original Capsule, never a page-supplied Host. */
  capsulePages: { call<M extends import('@agentmux/core/capsule').CapsuleMethod>(browserId: string, method: M,
    params: import('@agentmux/core/capsule').CapsuleParamsMap[M]): Promise<import('@agentmux/core/capsule').CapsuleResultMap[M]> }
  agentLearning: {
    call<M extends import('@agentmux/core/agent-learning').AgentLearningMethod>(method: M, input: import('@agentmux/core/agent-learning').AgentLearningParamsMap[M]): Promise<import('@agentmux/core/agent-learning').AgentLearningResultMap[M]>
    confirm(input: import('@agentmux/core/agent-learning').AgentLearningConfirm): Promise<import('@agentmux/core/agent-learning').AgentLearningResultMap['agent.learning.confirm']>
  }
  capsuleRuntime: import('@agentmux/core').CapsuleRuntimePort
  capsuleReplies: { confirm(input: import('@agentmux/core/capsule').CapsuleParamsMap['capsule.interaction.reply']): Promise<import('@agentmux/core/capsule').CapsuleReplyResult> }
  clientIncidents: {
    open(): Promise<{ token: string } | null>
    report(token: string, report: import('@agentmux/core').AgentMuxClientIncidentReport): Promise<{ accepted: boolean; logId?: string }>
  }
  conversation: import('./conversation-read').DesktopConversationReadApi
  executeRendererCache(input: import('@agentmux/core/control').RendererCacheInput, action: import('@agentmux/core/control').RendererCacheAction): import('@agentmux/core/control').RendererCacheResult
  /** One Main timer for a hidden document. Does not transfer or acknowledge output. */
  waitForTerminalBatch(delayMs: number): Promise<void>
  performance: {
    storage(action: 'read' | 'refresh'): Promise<import('./storage-observation').StorageObservation>
    inspectCache(input: import('@agentmux/core/control').RendererCacheInput): Promise<import('@agentmux/core/control').RendererCacheResult>
    reclaimCache(input: import('@agentmux/core/control').RendererCacheInput): Promise<import('@agentmux/core/control').RendererCacheResult>
    captureHeapSnapshot(input: import('@agentmux/core/control').RendererHeapSnapshotInput): Promise<import('@agentmux/core/control').RendererHeapSnapshotResult>
    inspectHeapSnapshot(input: import('@agentmux/core/control').RendererHeapSnapshotInspectInput): Promise<import('@agentmux/core/control').RendererHeapSnapshotInspection>
    saveHeapSnapshot(input: { captureId: string }): Promise<{ status: 'saved'; path: string } | { status: 'cancelled' }>
    revealHeapSnapshot(input: { captureId: string }): Promise<void>
    openHeapDevTools(input: { captureId: string }): Promise<void>
    inspectAnimations(input: import('@agentmux/core/control').RendererAnimationsInput): Promise<import('@agentmux/core/control').RendererAnimationsResult>
    captureAllocations(input: import('@agentmux/core/control').RendererAllocationsInput): Promise<import('@agentmux/core/control').RendererAllocationsResult>
    captureScene(input: import('@agentmux/core/control').RendererSceneCaptureInput): Promise<import('@agentmux/core/control').RendererSceneCaptureResult>
    inspectScene(input: import('@agentmux/core/control').RendererSceneInspectInput): Promise<import('@agentmux/core/control').RendererSceneInspection>
    captureProfile(input: import('@agentmux/core/control').RendererV8ProfileInput): Promise<import('@agentmux/core/control').RendererV8ProfileResult>
    captureTrace(input: import('@agentmux/core/control').RendererTraceInput): Promise<import('@agentmux/core/control').RendererTraceResult>
  }
  /** Fixed-size synchronous V8-isolate observation; no process dump or object scan. */
  readRendererMemory(): import('@agentmux/core/control').RendererMemorySnapshot
  git: import('./git-contracts').GitProjectIdentityApi & import('./git-contracts').GitWorktreesApi
  landmarks: import('@agentmux/core/conversation').ConversationLandmarkApi
  notebooks: import('@agentmux/core/notebook-catalog').NotebookApi & import('./notebook-observation').NotebookObservationApi
  notesStorage: import('@agentmux/core/notebook-store').NotesStorageApi
  spatial: {
    owner(expectedRuntimeId?: string): Promise<AgentMuxRpcResult<'runtime.owner.identity'>>
    ensureLink(input: {spaceId:string;eventId?:string;operationId:string}): Promise<import('@agentmux/core').SpaceLinkResult['space.link.ensure']>
    openAgent(input: AgentMuxRpcParams<'agent.open'>, expectedRuntimeId?: string): Promise<AgentMuxRpcResult<'agent.open'>>
    inspectOperation(input: AgentMuxRpcParams<'space.inspect'>, expectedRuntimeId?: string): Promise<AgentMuxRpcResult<'space.inspect'>>
    read(): Promise<import('@agentmux/core/spatial-graph').AgentMuxSpatialState | null>
    commit(input:import('@agentmux/core/spatial-graph').AgentMuxSpatialCommit): Promise<import('@agentmux/core/spatial-graph').AgentMuxSpatialState>
    renameLabel(input:import('@agentmux/core/spatial-graph').AgentMuxDisplayLabelMutation): Promise<import('@agentmux/core/spatial-graph').AgentMuxDisplayLabelResult>
    retainLabels(values:{target:import('@agentmux/core/spatial-graph').AgentMuxNameTarget;value:string}[]): Promise<import('@agentmux/core/spatial-graph').AgentMuxSpatialState>
    confirmNameCommit(operationId:string): Promise<import('@agentmux/core/spatial-graph').AgentMuxSpatialState>
    nameHistory(input?:{target?:import('@agentmux/core/spatial-graph').AgentMuxNameTarget;afterId?:string;limit?:number}): Promise<{records:import('@agentmux/core/spatial-graph').AgentMuxNameChangeRecord[];nextCursor:string|null}>
    onChange(listener:(state:import('@agentmux/core/spatial-graph').AgentMuxSpatialState)=>void):()=>void
  }
  config: {
    get(): Promise<AppConfig>
    save(config: AppConfig, expected: AppConfig): Promise<AppConfig>
    configureChannelHeader(input: import('@agentmux/core').ChannelHeaderConfigure): Promise<AppConfig>
    configureGoalsCommonActions(input: import('@agentmux/core').CommonActionsConfigure): Promise<AppConfig>
    onChange(listener: (config: AppConfig) => void): () => void
  }
  applications: {
    call<M extends import('@agentmux/core').ApplicationAccessMethod>(method: M,
      params: import('@agentmux/core').ApplicationAccessParameterMap[M]): Promise<import('@agentmux/core').ApplicationAccessResultMap[M]>
  }
  nodePublishing: import('./node-publishing.js').DesktopNodePublishingPort
  mesh: import('./mesh-network.js').DesktopMeshNetworkPort
  hostRoutes: import('./host-routes.js').DesktopHostRoutes
  sourceFiles: import('./source-files-client.js').SourceFilesApi
  spaceMounts: import('./space-mount.js').SpaceMountPort
  hosts: {
    recoveryActivity(hostId: string, window: 'launch' | 'hour'): Promise<{ since: number; activity: AgentMuxRpcResult<'agent.recovery.activity'> }>
    configureTailcat(input: AgentMuxRpcParams<'settings.hosts.tailcat.configure'>): Promise<AgentMuxRpcResult<'settings.hosts.tailcat.configure'>>
    prepareTailcatKey(input: AgentMuxRpcParams<'settings.hosts.tailcat-key'>): Promise<AgentMuxRpcResult<'settings.hosts.tailcat-key'>>
    home(host: HostConfig, context?: { signal?: AbortSignal }): Promise<AgentMuxRpcResult<'settings.hosts.home'>>
    inspect(host: HostConfig, context?: { signal?: AbortSignal }): Promise<import('@agentmux/core').HostRuntimeObservation>
    agentResources(host: HostConfig, kind: 'records' | 'running', expectedRuntimeId?: string, context?: { signal?: AbortSignal }): Promise<import('@agentmux/core').HostAgentResourceObservation>
    network(host: HostConfig, context?: { signal?: AbortSignal }): Promise<import('@agentmux/core').HostNetworkObservation>
    check(host: HostConfig): Promise<HostCheckResult>
    creationTrust(host: HostConfig): Promise<HostCreationTrustSnapshot>
    trustCreationSource(host: HostConfig, expected: HostCreationTrustSnapshot): Promise<HostCreationTrustSnapshot>
    messageTrust(host: HostConfig): Promise<HostMessageTrustSnapshot>
    trustMessageSource(host: HostConfig, expected: HostMessageTrustSnapshot, direction: HostMessageTrustDirection, disabled?: boolean): Promise<HostMessageTrustSnapshot>
    installCheck(host: HostConfig): Promise<import('@agentmux/core').RemoteCoreInstallCheck>
    install(host: HostConfig, expected: import('@agentmux/core').RemoteCoreInstallExpected, operationId: string): Promise<import('@agentmux/core').RemoteCoreInstallReceipt>
    installInspect(host: HostConfig, operationId: string): Promise<import('@agentmux/core').RemoteCoreInstallReceipt | null>
    upgradeCheck(host: HostConfig): Promise<import('@agentmux/core').RemoteCoreUpgradeCheck>
    upgrade(host: HostConfig, expected: import('@agentmux/core').RemoteCoreUpgradeExpected, operationId: string): Promise<import('@agentmux/core').RemoteCoreUpgradeReceipt>
    upgradeInspect(host: HostConfig, operationId: string): Promise<import('@agentmux/core').RemoteCoreUpgradeReceipt | null>
    upgradeReconnect(host: HostConfig, operationId: string): Promise<import('@agentmux/core').RemoteCoreUpgradeReceipt | null>
  }
  connections: {
    hostingTarget(source?: string | { runtimeId: string }): Promise<ConnectionHostingTarget>
    onMetadataChanged(listener: (change: import('@agentmux/core/connections').ChannelMetadataChange) => void, observation?: (state: 'ready' | 'unavailable') => void, target?: ConnectionHostingTarget): () => void
    call<M extends import('@agentmux/core/connections').ConnectionMethod>(method: M, params: import('@agentmux/core/connections').ConnectionParamsMap[M], target?: ConnectionHostingTarget): Promise<import('@agentmux/core/connections').ConnectionResultMap[M]>
    storeCredential(input: { operationId: string; secret: string }, target?: ConnectionHostingTarget): Promise<{ credentialRef: string }>
    identifyCredential(input: import('@agentmux/core/connections').ConnectionCredentialIdentifyInput, target?: ConnectionHostingTarget): Promise<import('@agentmux/core/connections').ConnectionCredentialIdentity>
    inspectCredential(operationId: string, target?: ConnectionHostingTarget): Promise<{ credentialRef: string } | null>
  }
  deviceManagement: {
    link(params: AgentMuxRpcParams<'device.link'>): Promise<AgentMuxRpcResult<'device.link'>>
    ls(params: AgentMuxRpcParams<'device.ls'>): Promise<AgentMuxRpcResult<'device.ls'>>
    revoke(params: AgentMuxRpcParams<'device.revoke'>): Promise<AgentMuxRpcResult<'device.revoke'>>
  }
  workspaces: {
    projectBackups(input: import('./project-backup.js').ProjectBackupQuery): Promise<import('./project-backup.js').ProjectBackupResult>
    migrateProjects(input: import('./project-migration.js').ProjectMigrationRequest): Promise<import('./project-migration.js').ProjectMigrationResult>
    appearance(id: string): Promise<{ kind: 'repository' | 'directory'; icon: string | null }>
    chooseLocalFolder(document?: WorkbenchWindowDocument): Promise<WorkspaceRecord | null>
    /** Pick a replacement directory while preserving the existing Workspace identity. */
    rebindLocalFolder(workspaceId: string, document?: WorkbenchWindowDocument): Promise<WorkspaceRecord | null>
    checkLocalFolder(workspaceId: string): Promise<WorkspaceFolderCheck>
    add(input: CreateWorkspaceInput): Promise<WorkspaceRecord>
    addFromFile(location: import('./source-files').FileActionLocation, expected: CreateWorkspaceInput): Promise<WorkspaceRecord>
    listBranches(workspaceId: string): Promise<WorkspaceBranchesSnapshot>
    openBranch(workspaceId: string, branch: string, expected: WorkspaceBranchTarget): Promise<WorkspaceSelectionResult>
    createWorktreeForBranch(input: CreateWorktreeForBranchInput): Promise<WorkspaceSelectionResult>
    createZoneResource(input: import('./space-addresses').SpaceZoneResourceInput): Promise<import('./space-addresses').SpaceZoneResourceResult>
    removeWorktree(input: RemoveWorktreeInput): Promise<RemoveWorktreeOutcome>
    /**
     * What this worktree's branch would keep if the checkout went away. Asked BEFORE the confirm dialog
     * opens — a warning that arrives after the button is reachable protects nobody.
     *
     * Never rejects: failing to answer a question about a removal must not block the removal. The
     * unanswerable case is a real answer here, and it says so in words.
     */
    worktreeRemovalNotice(workspaceId: string): Promise<WorktreeRemovalNotice>
    runFanOut(input: RunFanOutInput): Promise<RunFanOutResult>
    keepOneOfFanOut(input: KeepOneOfFanOutInput): Promise<KeepOneOfFanOutOutcome>
  }
  files: {
    sharePublic(params: import('@agentmux/core/files').FileShareParams): Promise<import('@agentmux/core/files').FileShareResult>
    shareUndoPublic(params: import('@agentmux/core/files').FileShareUndoParams): Promise<import('@agentmux/core/files').FileShareUndoResult>
    inspectSharePublic(params: import('@agentmux/core/files').FileShareInspectParams): Promise<import('@agentmux/core/files').FileShareInspectResult>
    readPublic(params: AgentMuxRpcParams<'file.read'>): Promise<AgentMuxRpcResult<'file.read'>>
    listPublic(params: AgentMuxRpcParams<'file.list'>): Promise<AgentMuxRpcResult<'file.list'>>
    writePublic(params: AgentMuxRpcParams<'file.write'>): Promise<AgentMuxRpcResult<'file.write'>>
    createPublic(params: AgentMuxRpcParams<'file.create'>): Promise<AgentMuxRpcResult<'file.create'>>
    importPublic(params: AgentMuxRpcParams<'file.import'>): Promise<AgentMuxRpcResult<'file.import'>>
    historyPublic(params: AgentMuxRpcParams<'file.history'>): Promise<AgentMuxRpcResult<'file.history'>>
    restorePublic(params: AgentMuxRpcParams<'file.restore'>): Promise<AgentMuxRpcResult<'file.restore'>>
    undoPublic(params: AgentMuxRpcParams<'file.undo'>): Promise<AgentMuxRpcResult<'file.undo'>>
    list(workspaceId: string, path?: string, limit?: number): Promise<import('@agentmux/core').FileNameListing>
    readDirectory(workspaceId: string, path: string): Promise<WorkspaceDirectoryEntry[]>
    read(workspaceId: string, path: string, target?: WorkspaceSshFileTarget): Promise<WorkspaceFileReadResult>
    /** One complete, revision-verified bytes snapshot within the shared preview budget. */
    readPreview(workspaceId: string, path: string, options?: WorkspaceFilePreviewReadOptions): Promise<WorkspaceFilePreviewResult>
    readPreviewResource(request: import('./workspace-file-preview').WorkspacePreviewResourceRequest): Promise<import('./workspace-file-preview').WorkspacePreviewResourceResult>
    cancelPreviewResource(id: string): Promise<void>
    /** Read-only current HTML buffer and confined relative assets, isolated from the host renderer. */
    openHtmlPreview(workspaceId: string, path: string, content: string): Promise<{ id: string; url: string }>
    releaseHtmlPreview(id: string): Promise<void>
    /** A visible File's playback lease; the URL is valid only while that view holds it. */
    openMediaStream(workspaceId: string, path: string): Promise<import('./workspace-media-stream').WorkspaceMediaStreamOpenResult>
    releaseMediaStream(id: string): Promise<void>
    /** The lease owner's own record of why it stopped serving bytes. */
    mediaStreamStatus(id: string): Promise<import('./workspace-media-stream').WorkspaceMediaStreamFact>
    openBook(request: import('@agentmux/editor-extensions/book-reader/protocol').BookOpenRequest): Promise<import('@agentmux/editor-extensions/book-reader/protocol').OpenedBook>
    loadBookSection(id: string, index: number): Promise<string>
    unloadBookSection(id: string, index: number): Promise<void>
    resolveBookHref(id: string, href: string, fromSection?: number): Promise<import('@agentmux/editor-extensions/books').BookLocation | null>
    closeBook(id: string): Promise<void>
    openSource(workspaceId: string, path: string): Promise<import('./workspace-file-source').WorkspaceFileSourceOpenResult>
    readSource(id: string, readId: string, offset: number, length: number): Promise<import('./workspace-file-source').WorkspaceFileSourceReadResult>
    cancelSourceRead(id: string, readId: string): Promise<void>
    releaseSource(id: string): Promise<void>
    comicArchiveEntries(id: string, operationId: string): Promise<import('./workspace-file-source').WorkspaceComicArchiveResult<import('./workspace-file-source').WorkspaceComicArchiveEntry[]>>
    readComicArchiveEntry(id: string, operationId: string, path: string): Promise<import('./workspace-file-source').WorkspaceComicArchiveResult<Uint8Array>>
    /** CPU-heavy DOM engines own a disposable renderer for this request only. */
    renderDiagram(request: import('@agentmux/editor-extensions/diagram').FileDiagramRequest): Promise<import('@agentmux/editor-extensions/diagram').FileDiagramResult>
    cancelDiagram(id: string): Promise<void>
    build(workspaceId: string, request: import('./file-build').FileBuildRequest): Promise<import('./file-build').FileBuildSnapshot>
    inspectBuild(id: string): Promise<import('./file-build').FileBuildSnapshot | undefined>
    cancelBuild(id: string): Promise<import('./file-build').FileBuildSnapshot | undefined>
    releaseBuild(id: string): Promise<void>
    /**
     * 读一份书签文件（`.webloc`/`.url`），一次拿齐 `openFile` 要的两件事：`url`（拿去导航，取不出＝
     * `null`，调用方退回把文件当文本打开）和 `binary`（这份文件本身是不是二进制）。书签读走这条而不是
     * `read`：二进制 `.webloc` 过 `read` 的 `toString('utf8')` 会被破坏，且取 URL 要 main 侧的 `plutil`。
     * `binary` 供「查看源码」判断——二进制那一档不给（§2.7），判据是字节里有没有 NUL。非书签路径返回 `null`。
     */
    readBookmark(workspaceId: string, path: string): Promise<{ url: string | null; binary: boolean } | null>
    write(workspaceId: string, input: WorkspaceFileWriteInput, target?: WorkspaceSshFileTarget): Promise<WorkspaceFileWriteResult>
    observe(workspaceId: string, path: string, reportUnsupported?: true): Promise<WorkspaceFileObservation | void>
    unobserve(workspaceId: string, path: string): Promise<void>
    onInvalidated(listener: (event: WorkspaceFileInvalidated) => void): () => void
    /** Open a local Workspace path with the host operating system's default handler. */
    openSystem(location: import('./source-files').FileActionLocation): Promise<void>
    reveal(location: import('./source-files').FileActionLocation): Promise<void>
  }
  moteChat: {
    call<M extends import('@agentmux/core/mote-chat').MoteChatMethod>(method: M, params: import('@agentmux/core/mote-chat').MoteChatParamsMap[M], target?: ConnectionHostingTarget): Promise<import('@agentmux/core/mote-chat').MoteChatResultMap[M]>
  }
  moteConnections: {
    call<M extends import('@agentmux/core').MoteConnectionMethod>(method: M, params: import('@agentmux/core').MoteConnectionParamsMap[M], target?: ConnectionHostingTarget): Promise<import('@agentmux/core').MoteConnectionResultMap[M]>
  }
  automation: {
    call<M extends AutomationHookMethod>(method: M, input: AutomationHookParamsMap[M]): Promise<AutomationHookResultMap[M]>
    workspace<M extends AutomationMethod>(hostId: string, method: M, input: AutomationParamsMap[M], original?: AutomationConnection): Promise<DesktopAutomationResult<M>>
  }
  userContext: {
    onChange(listener: (change: UserContextChange) => void, observation: (state: 'ready' | 'unavailable') => void): () => void
    saveResource?(target: ContextSaveTarget, name: string, progress: (bytes: number) => void, signal: AbortSignal,
      document?: import('./workbench-windows.js').WorkbenchWindowDocument): Promise<ContextSaveResult>
    configureAccount(input: PersonalAccountInput): Promise<UserContextResultMap['context.account']>
    openDefaultFolder(): Promise<void>
    call<M extends DesktopContextMethod>(method: M, input: UserContextParamsMap[M]): Promise<UserContextResultMap[M]>
  }
  moteGroup: { call<M extends MoteGroupClientMethod>(method: M, input: AgentMuxRpcParams<M>): Promise<AgentMuxRpcResult<M>> }
  moteDialogue: {
    submitInput(params: import('@agentmux/core/mote-dialogue').MoteThreadInputSubmit): Promise<import('@agentmux/core/mote-dialogue').MoteDialogueInputInspection>
    inspectInput(params: import('@agentmux/core/mote-dialogue').MoteDialogueInputRead): Promise<import('@agentmux/core/mote-dialogue').MoteDialogueInputInspection>
    handson: {
      open(params: import('@agentmux/core/mote-dialogue').MoteHandsonOpen): Promise<import('@agentmux/core/mote-dialogue').MoteHandsonThread>
      list(params: import('@agentmux/core/mote-dialogue').MoteHandsonList): Promise<import('@agentmux/core/mote-dialogue').MoteHandsonPage>
      origins(params: import('@agentmux/core/mote-dialogue').MoteHandsonOrigins): Promise<import('@agentmux/core/mote-dialogue').MoteHandsonPage>
    }
    inspectSetup(params: import('@agentmux/core/mote-dialogue').MoteMainSetupRequest): Promise<import('@agentmux/core/mote-dialogue').MoteMainSetupResult>
    advanceSetup(params: import('@agentmux/core/mote-dialogue').MoteMainSetupRequest): Promise<import('@agentmux/core/mote-dialogue').MoteMainSetupResult>
    ensureRecovery(params: import('@agentmux/core/mote-dialogue').MoteDialogueRecoveryRequest): Promise<import('@agentmux/core/mote-dialogue').MoteDialogueRecoveryInspection>
    inspectRecovery(params: import('@agentmux/core/mote-dialogue').MoteDialogueRecoveryRequest): Promise<import('@agentmux/core/mote-dialogue').MoteDialogueRecoveryInspection>
    read(params: import('@agentmux/core/mote-dialogue').MoteDialogueRead): Promise<import('@agentmux/core/mote-dialogue').MoteDialoguePage>
    link(params: import('@agentmux/core/mote-dialogue').MoteDialogueWrite): Promise<import('@agentmux/core/mote-dialogue').MoteDialogueReceipt>
  }
  motePreferences: {
    read(params: import('@agentmux/core/mote-preferences').MotePreferencesReadInput, target?: ConnectionHostingTarget): Promise<import('@agentmux/core/mote-preferences').MotePreferencesReadResult>
    save(params: import('@agentmux/core/mote-preferences').MotePreferencesSaveParams, target?: ConnectionHostingTarget): Promise<import('@agentmux/core/mote-preferences').MotePreferencesSaveResult>
  }
  moteAvatars: {
    list(): Promise<import('@agentmux/core/mote-avatar-series').MoteAvatarSeriesCatalog>
    preview(params: import('@agentmux/core/mote-avatar-series').MoteAvatarSeriesPreviewParams): Promise<import('@agentmux/core/mote-avatar-series').MoteAvatarSeriesPrepared>
    createSeries(params: import('@agentmux/core/mote-avatar-series').MoteAvatarSeriesCreateParams): Promise<import('@agentmux/core/mote-avatar-series').MoteAvatarSeriesCreateResult>
    revealSeries(params: import('@agentmux/core/mote-avatar-series').MoteAvatarSeriesRevealParams): Promise<import('@agentmux/core/mote-avatar-series').MoteAvatarSeriesRevealResult>
    read(params: import('@agentmux/core/mote-avatar-write').MoteAvatarWriteParameterMap['space.mote.avatar.read']): Promise<import('@agentmux/core/mote-avatar-write').MoteAvatarRead>
    save(params: import('@agentmux/core/mote-avatar-write').MoteAvatarSave): Promise<import('@agentmux/core/mote-avatar-write').MoteAvatarSaveResult>
  }
  agentPromotions: {
    call<M extends import('@agentmux/core/agent-promotion').AgentPromotionMethod>(method: M, params: import('@agentmux/core/agent-promotion').AgentPromotionParams<M>): Promise<import('@agentmux/core/agent-promotion').AgentPromotionResult<M>>
  }
  topics: {
    call<M extends import('@agentmux/core').TopicMethod>(method: M, params: import('@agentmux/core').TopicParams<M>): Promise<import('@agentmux/core').TopicResult<M>>
  }
  objectAvatars: {
    call<M extends import('@agentmux/core/object-avatar').ObjectAvatarMethod>(method: M, input: import('@agentmux/core/object-avatar').ObjectAvatarParamsMap[M]): Promise<import('@agentmux/core/object-avatar').ObjectAvatarResultMap[M]>
  }
  spaceObjects: {
    appearance(target: SpaceObjectImageTarget): Promise<SpaceObjectAppearance>
    previewAvatar(target: SpaceObjectImageTarget, input: ObjectAvatarInput): Promise<ObjectAvatarImage>
    readAvatar(target: SpaceObjectImageTarget, ref: ObjectAvatarRef): Promise<ObjectAvatarImage>
  }
  scratch: {
    setMoteArchived(workspaceId: string, topicId: string, archived: boolean, objectKey: string, expectedVersion: string): Promise<import('@agentmux/host/mote-model').MoteArchiveState & { state: 'active' | 'archived' }>
    previewMoteAvatar(workspaceId: string, topicId: string, input: MoteAvatarInput, objectKey: string): Promise<MoteAvatarImage>
    saveMoteAvatar(workspaceId: string, topicId: string, input: MoteAvatarInput, objectKey: string): Promise<MoteAvatarRef>
    readMoteAvatar(workspaceId: string, topicId: string, ref: MoteAvatarRef, objectKey: string): Promise<MoteAvatarImage>
    listTopics(workspaceId: string): Promise<import('@agentmux/host/mote-model').ScratchTopicList>
    readTopic(workspaceId: string, topicId: string, expectedResource?: import('@agentmux/core/mote-preferences').MotePreferencesTarget['expectedResource']): Promise<ScratchTopicSnapshot | null>
    ensureTopic(workspaceId: string, topicId: string): Promise<ScratchTopicSnapshot>
    ensureMote(workspaceId: string, topicId: string, expectedResource?: import('@agentmux/core/mote-preferences').MotePreferencesTarget['expectedResource']): Promise<ScratchTopicSnapshot>
    renameTitle(workspaceId: string, topicId: string, title: string): Promise<ScratchTopicSnapshot>
    setWikiEnabled(workspaceId: string, topicId: string, enabled: boolean): Promise<ScratchTopicSnapshot>
    resetWiki(workspaceId: string, topicId: string): Promise<ScratchTopicSnapshot>
  }
  goals: {
    execute(request: AgentMuxControlRequest): Promise<AgentMuxControlResult>
    handoffDiscussion(input: import('@agentmux/host/goal-discussion-bindings').GoalDiscussionHandoff): Promise<import('@agentmux/host/goal-discussion-bindings').GoalDiscussionBindingReceipt>
  }
  demands: {
    inputEpoch(input: AgentMuxRpcParams<'goal.input.epoch'>): Promise<AgentMuxRpcResult<'goal.input.epoch'>>
    delegation<M extends DesktopGoalDelegationMethod>(method: M, input: import('@agentmux/core/goal-delegation').GoalDelegationParamsMap[M]): Promise<import('@agentmux/core/goal-delegation').GoalDelegationResultMap[M]>
    onObservationIssue(listener: (message: string) => void): () => void
    onChanged(listener: (goalIds: string[], snapshot: boolean) => void): () => void
    inspectDispatch(reference: import('./goal-dispatch').GoalDispatchReference): Promise<import('@agentmux/demand').DemandDispatch | null>
    reconcileDispatch(reference: import('./goal-dispatch').GoalDispatchReference): Promise<Pick<import('@agentmux/demand').DemandReceipt, 'demand'>>
    list(): Promise<Array<import('@agentmux/demand').Demand & Pick<import('@agentmux/core/control').AgentMuxDemand, 'activityScope' | 'closureBasis'>>>
    reconcilePmoCreation(intent: import('@agentmux/host/goal-pmo-origin').GoalPmoIntent, hostId: string, agentSessionId: string, createOperationId: string): Promise<Pick<import('@agentmux/demand').DemandReceipt, 'demand'>>
    reconcilePmoInput(intent: import('@agentmux/host/goal-pmo-origin').GoalPmoIntent, session: AgentSessionControl, operationId: string): Promise<Pick<import('@agentmux/demand').DemandReceipt, 'demand'>>
  }
  ui: {
    requestMacMapLocation?(): Promise<import('./mesh-map-locations').MacMapLocationResult>
    estimateLocalMapLocation?(): Promise<import('./mesh-map-locations').MeshDeviceLocation | null>
    readRuntimeVersion(): Promise<import('./native-runtime-repair').RuntimeVersion | null>
    readLoadedIdentity(): Promise<import('./client-observation').DesktopLoadedIdentity>
    /** Original Main appearance captured once before this document's first paint. */
    initialTheme: import('./theme-bootstrap').ThemeBootstrap | null
    nativeBrowserVisibility(document?: import('./workbench-windows').WorkbenchWindowDocument): Promise<import('./native-overlay').NativeBrowserVisibility>
    onNativeBrowserVisibility(listener: (visibility: import('./native-overlay').NativeBrowserVisibility) => void, document?: import('./workbench-windows').WorkbenchWindowDocument): () => void
    publishNativeOverlays(regions: import('./native-overlay').NativeOverlayRegion[], document?: import('./workbench-windows').WorkbenchWindowDocument): Promise<import('./native-overlay').NativeOverlayReceipt>
    onNativeOverlayWarning(listener: (warning: string, modalId?: string) => void, document?: import('./workbench-windows').WorkbenchWindowDocument): () => void
    onNativeBrowserInput(listener: (input: import('./native-overlay').NativeBrowserInput) => void, document?: import('./workbench-windows').WorkbenchWindowDocument): () => void
    nativeOverlayFocus(document?: import('./workbench-windows').WorkbenchWindowDocument): boolean
    /** The fixed Main-owned Desktop user projection; no arbitrary path or key. */
    readObjectAvatarRequests(target: import('@agentmux/core/object-avatar').SpaceObjectImageTarget): Promise<import('./object-avatar-request').ObjectAvatarRequestRecord[]>
    keepObjectAvatarRequest(request: import('./object-avatar-request').ObjectAvatarAssetRequest): Promise<void>
    retireObjectAvatarRequest(request: import('./object-avatar-request').ObjectAvatarAssetRequest): Promise<void>
    readTerminalRegionReading(regionId: string): Promise<import('./workbench-user-state').TerminalRegionReadingRecord | null>
    writeTerminalRegionReading(regionId: string, value: import('./workbench-user-state').TerminalRegionReadingRecord | null): Promise<void>
    readFileViewReading(owner: import('./workbench-user-state').FileViewReadingOwner): Promise<import('./workbench-user-state').FileViewReadingRecord | null>
    writeFileViewReading(record: import('./workbench-user-state').FileViewReadingRecord): Promise<import('./workbench-user-state').FileViewReadingReceipt | null>
    surveyDeriveHistory(profileId: string, change?: import('./survey-derive-history').SurveyDeriveHistoryChange): Promise<import('./survey-derive-history').SurveyDeriveRecord[]>
    readSourceSetupDraft(): Promise<import('./source-setup-draft').SavedSourceSetupDraft | null>
    writeSourceSetupDraft(expected: string | null, value: import('./source-setup-draft').SavedSourceSetupDraft | null): Promise<string | null>
    readKnowledgeDraft(key: string): Promise<import('./topic-knowledge-draft').SavedKnowledgeDraft | null>
    writeKnowledgeDraft(key: string, expected: string | null, value: import('./topic-knowledge-draft').SavedKnowledgeDraft | null): Promise<string | null>
    readSideQuestionDraft(owner: import('./side-question-draft').SideQuestionDraftOwner): Promise<import('./side-question-draft').SavedSideQuestionDraft | null>
    readAttentionQuestionDraft(owner: import('./attention-question-draft').AttentionQuestionDraftOwner): Promise<import('./attention-question-draft').AttentionQuestionDraft>
    editAttentionQuestionDraft(owner: import('./attention-question-draft').AttentionQuestionDraftOwner, delta: import('@agentmux/core').AgentMuxQuestionAnswer[]): Promise<import('@agentmux/core').AgentMuxQuestionAnswer[]>
    writeSideQuestionDraft(owner: import('./side-question-draft').SideQuestionDraftOwner, expected: string | null,
      value: import('./side-question-draft').SavedSideQuestionDraft | null): Promise<string | null>
    readWorkbenchState(purpose?: 'hydrate'): Promise<string | null>
    readWorkbenchInputArchive(query: import('./workbench-user-state').WorkbenchInputArchiveQuery): Promise<import('./workbench-user-state').WorkbenchInputArchivePage>
    readStorageRecovery(): Promise<import('./storage-recovery').DesktopStorageRecoveryRead>
    readCliCatalog(): Promise<readonly import('@agentmux/core/cli-help').AgentMuxCliHelpEntry[]>
    readCliHelp(path: string, full: boolean): Promise<string | undefined>
    readMeshLocalDiagnostics(): Promise<string>
    readLocalRuntimeRecovery(): Promise<LocalRuntimeRecoveryStatus>
    retryLocalRuntimeRecovery(): Promise<LocalRuntimeRecoveryStatus>
    readNativeRuntimeRepair(target: import('./native-runtime-repair').NativeRuntimeRepairTarget, receiptOnly?: boolean): Promise<import('./native-runtime-repair').NativeRuntimeRepairView | null>
    requestNativeRuntimeRepair(target: import('./native-runtime-repair').NativeRuntimeRepairTarget, chooseReview?: boolean): Promise<import('./native-runtime-repair').NativeRuntimeRepairView | null>
    retireUnstartedNativeRuntimeRepair(target: import('./native-runtime-repair').NativeRuntimeRepairTarget): Promise<import('./native-runtime-repair').NativeRuntimeRepairView | null>
    prepareMeshIdentity(runtimeId?: string): Promise<import('@agentmux/core/mesh-network').MeshOwner>
    openMeshDevice(target: import('./mesh-device-link').RemoteViewTarget): Promise<import('./mesh-device-link').RemoteViewOpeningResult | undefined>
    onMeshDeviceConnected(receive: (link: string) => void): () => void
    resolveMeshDeviceLink(url: string): Promise<string>
    createStorageBackup(owner: import('@agentmux/core').AgentMuxRuntimeFence): Promise<import('./storage-recovery').DesktopStorageRecoveryRead>
    importWorkbenchState(value: string): Promise<string>
    writeWorkbenchState(value: string, discoverDraftRows?: true): Promise<import('./workbench-user-state').WorkbenchUserStateReceipt | null>
    /** Await the native user-state owner queue after Renderer batches settle. */
    requestStorageFlush(options?: { includeFileViewReading?: true }): Promise<void>
    rendererUpdateReady(token: string): Promise<void>
    workbenchWindows: {
      ready(): Promise<import('./workbench-windows').WorkbenchWindowDocument | null>
      call<M extends import('@agentmux/core/control').AppWindowMethod>(method: M, input: import('@agentmux/core/control').AppWindowParamsMap[M]): Promise<import('@agentmux/core/control').AppWindowResultMap[M]>
      onRequest(listener: (request: import('./workbench-windows').WorkbenchWindowRequest) => void): () => void
      respond(response: import('./workbench-windows').WorkbenchWindowResponse): void
      onChanged(listener: (snapshot: import('./workbench-windows').WorkbenchWindowSnapshot) => void): () => void
    }
    /** Best-effort observation of this Workbench's original startup error; no lifecycle effect. */
    recordStartupFailure(input: import('./workbench-startup-failure').WorkbenchRendererStartupFailure): Promise<boolean>
    inspectDefaultBrowser(): Promise<import('@agentmux/core').BrowserDefaultInspection>
    openDefaultBrowserSettings(): Promise<import('@agentmux/core').BrowserDefaultSettingsRequest>
    hasPendingSurveyPage?(): Promise<boolean>
    spatialLinksReady(): Promise<void>
    /** Submit an internal object-link intent; later navigation issues use onSpatialLinkIssue. */
    openObjectLink(url: string, source?: import('./object-link-source').ObjectLinkSource): Promise<void>
    onEnvironmentWarning(listener: (warning: string | null) => void): () => void
    onAppIconIssue(listener: (issue: string | null) => void): () => void
    onSpatialLinkIssue(listener: (message: string) => void): () => void
    captureScreenshot(mode?: import('./screenshot-source').ScreenshotCaptureMode, options?: import('./screenshot-source').ScreenshotCaptureOptions): Promise<string | null>
    exportScreenshot(input: import('./screenshot-output').ScreenshotPngSave): Promise<import('./screenshot-output').ScreenshotFileResult>
    pinScreenshot(input: import('./screenshot-output').ScreenshotPngExport): Promise<import('@agentmux/core').ImageResult>
    inspectScreenshotPin(operationId: string): Promise<import('@agentmux/core').ImageResult>
    screenshotShortcutStatus(): Promise<import('./screenshot-shortcut').ScreenshotShortcutStatuses>
    onScreenshotIssue(listener: (message: string) => void): () => void
    listAgentSkills(hostId: string, agentSessionId: string): Promise<import('@agentmux/core').AgentSkill[]>
    listWorkspaceSkills(workspaceId: string, selection: Omit<import('@agentmux/core').AgentMuxRpcParams<'skill.preview'>, 'adoptedRoute' | 'workspacePath'> & {
      providerId: string
      workspacePath: string
      topic?: { id: string; expectedDirectoryPath: string }
    }): Promise<import('@agentmux/core').AgentSkill[]>
    readClipboardText(): Promise<string>
    writeClipboardText(text: string): Promise<void>
    writeClipboardImage(image: BrowserPng): Promise<void>
    openExternal(url: string): Promise<void>
    /** Export a validated, complete theme through the native save dialog; cancellation never writes. */
    exportTheme(document: ThemeDocument, window?: WorkbenchWindowDocument): Promise<ThemeFileExportResult>
    /** Native file picker. Returns absolute paths, or null when dismissed. */
    chooseFiles(input?: { defaultPath?: string }, document?: WorkbenchWindowDocument): Promise<string[] | null>
    /** Native directory picker. Choosing never registers a Workspace or saves configuration. */
    chooseDirectory(input?: { defaultPath?: string }, document?: WorkbenchWindowDocument): Promise<string | null>
    /** Original local File path from Electron webUtils; empty for a pathless browser File. */
    pathForFile(file: File): string
    /** Persists pasted image bytes and returns the path an Agent can read them from. */
    retainInputImage(input: { session: AgentSessionControl; bytes: Uint8Array; mimeType: string }): Promise<{ upload: import('@agentmux/core/files').FileUploadIdentity; observation: 'confirmed' | 'unavailable' }>
    savePastedImage(input: { bytes: Uint8Array; extension: string }): Promise<string>
    /**
     * Read one pasted/captured image back as an `<img>`-ready data URI.
     *
     * The trust boundary is the pasted directory, NOT a workspace root: these files live outside every
     * workspace, so this cannot route through `files.read` (which is hard-locked inside a workspace and
     * returns a utf8 string that would corrupt image bytes). Main confines the read to
     * `<home>/.agentmux/pasted` and rejects anything that escapes it, a non-image extension, or an
     * oversized file. Returns null when the path is not a readable pasted image so the caller can fall
     * back to the plain text reference rather than render a broken thumbnail.
     */
    captureTimelineKeyframe(token: string): Promise<Uint8Array | null>
    readPastedImage(path: string): Promise<PastedImage | null>
    /**
     * Request the fixed local crash log in the file manager, or return its absence or check failure.
     * A request does not prove the file manager is visible; absence does not prove no crash occurred.
     * The receipt preserves the known path and original cause without reading or uploading contents.
     */
    revealCrashLog(): Promise<CrashLogRevealResult>
    /**
     * Ask Desktop main to raise a native notification about one Agent Session.
     *
     * The renderer decides WHETHER a state change deserves a person's attention and passes the chosen
     * dwell `mode`; main only delivers, because only main can reach the OS. The result distinguishes
     * `shown` from `unsupported`, and within `shown` reports whether the requested mode was honoured
     * or the platform downgraded it — so a caller never assumes a persistent banner it did not get.
     */
    notifyAgentAttention(input: AgentAttentionNotifyInput): Promise<NotificationDelivery>
    /** Project the current needsYou count. False means this platform has no native Dock surface. */
    setAgentAttentionCount(count: number): Promise<boolean>
    /**
     * Fires when the user clicks one of those notifications, carrying the Session id it was about.
     * Main focuses the window; WHERE to go inside it stays with the renderer, which owns View/Region.
     */
    onAgentAttentionActivate(listener: (sessionId: string) => void): () => void
    getZoomFactor(): number
    /** View menu zoom for a focused workbench window: the Browser whose surface holds focus, or else the interface. */
    onZoomCommand(listener: (command: ZoomCommand) => void): () => void
    /** Zoom this workbench window's interface the way Electron's View menu roles did. */
    zoomInterface(step: BrowserZoomStep, document?: WorkbenchWindowDocument): Promise<void>
    onWindowResize(listener: (event: WindowResizeEvent) => void): () => void
  }
  providers: {
    list(options: { observation: true }): Promise<ProviderCatalogObservation>
    list(): Promise<AgentCatalogEntry[]>
    templateCatalog(): Promise<AgentCatalogEntry[]>
    forHost(hostId: string): Promise<AgentMuxRpcResult<'agent.provider.ls'>>
    probe(input: AgentMuxRpcParams<'agent.provider.probe'>): Promise<AgentMuxRpcResult<'agent.provider.probe'>>
    listHookScopes(input: AgentMuxRpcParams<'settings.providers.hooks-list'>): Promise<AgentMuxRpcResult<'settings.providers.hooks-list'>>
    inspectHookScope(input: AgentMuxRpcParams<'settings.providers.hooks-inspect'>): Promise<AgentMuxRpcResult<'settings.providers.hooks-inspect'>>
    updateHookScope(input: AgentMuxRpcParams<'settings.providers.hooks-update'>): Promise<AgentMuxRpcResult<'settings.providers.hooks-update'>>
    inspectHookActivation(input: AgentMuxRpcParams<'settings.executors.hooks-inspect'>): Promise<AgentMuxRpcResult<'settings.executors.hooks-inspect'>>
  }
  executors: {
    detect(executorId: AgentExecutorId, hostId: string): Promise<ExecutorDetection>
    discover(hostId: string, options?: { refresh?: boolean }): Promise<HostExecutorInventory>
    register(hostId: string, input: import('@agentmux/core').AgentMuxHostExecutorConfigureInput): Promise<HostExecutorConfiguration>
    unregister(input: import('@agentmux/core').AgentMuxRpcParams<'settings.executors.unregister'>): Promise<import('@agentmux/core').AgentMuxRpcResult<'settings.executors.unregister'>>
  }
  control: {
    onRequest(listener: (
      request: DesktopControlRequest,
      signal: AbortSignal
    ) => DesktopControlResult | Promise<DesktopControlResult>): () => void
  }
  workbenchClose: { call<M extends import('@agentmux/core').SpaceCloseMethod>(method: M, input: import('@agentmux/core').SpaceCloseParams[M]): Promise<import('@agentmux/core').SpaceCloseResults[M]> }
  storageRetention: import('./storage-recovery').DesktopStorageRetentionApi
  workbenchRecovery: import('./workbench-recovery').DesktopWorkbenchRecoveryApi & import('./workbench-recovery').DesktopSigningRecoveryApi
  continuousProgress: ContinuousProgressApi
  schedule: {
    readResult(params: AgentMuxRpcParams<'schedule.result.read'>): Promise<AgentMuxRpcResult<'schedule.result.read'>>
    timeline(params: AgentMuxRpcParams<'schedule.timeline'>): Promise<AgentMuxRpcResult<'schedule.timeline'>>
    catalog(): Promise<AgentMuxRpcResult<'schedule.catalog'>>
    subscribe(params: AgentMuxRpcParams<'schedule.subscribe'>): Promise<AgentMuxRpcResult<'schedule.subscribe'>>
    list(params: AgentMuxRpcParams<'schedule.list'>): Promise<AgentMuxRpcResult<'schedule.list'>>
    history(params: AgentMuxRpcParams<'schedule.history'>): Promise<AgentMuxRpcResult<'schedule.history'>>
    inspect(params: AgentMuxRpcParams<'schedule.inspect'>, owner?: string | AutomationConnection): Promise<AgentMuxRpcResult<'schedule.inspect'>>
    create(params: AgentMuxRpcParams<'schedule.create'>): Promise<AgentMuxRpcResult<'schedule.create'>>
    editOccurrence(params: AgentMuxRpcParams<'schedule.occurrence.edit'>): Promise<AgentMuxRpcResult<'schedule.occurrence.edit'>>
    pause(params: AgentMuxRpcParams<'schedule.pause'>): Promise<AgentMuxRpcResult<'schedule.pause'>>
    resume(params: AgentMuxRpcParams<'schedule.resume'>, ownerHostId?: string): Promise<AgentMuxRpcResult<'schedule.resume'>>
    cancel(params: AgentMuxRpcParams<'schedule.cancel'>): Promise<AgentMuxRpcResult<'schedule.cancel'>>
  }
  search: {
    query(input: import('@agentmux/core/search').AgentMuxSearchInput, context?: { signal?: AbortSignal }): Promise<import('@agentmux/core/search').AgentMuxSearchPage>
  }
  sessions: {
    /** Observe one configured Host independently, or read the aggregate when no Host is specified. */
    snapshot(hostId?: string): Promise<RuntimeSnapshot>
    nameMetadata(hostId?: string): Promise<SessionNameObservation>
    syncRuntimeBindings(hostId?: string): Promise<RuntimeEndpointWarning[]>
    /** Current Desktop connection observations; never waits for Session membership. */
    endpointWarnings(): Promise<RuntimeEndpointWarning[]>
    executionCoordinatorTarget(): Promise<AgentExecutionRecoveryReference['coordinator']>
    resolveExecutionBinding(input: AgentExecutionLegacyLocator): Promise<AgentExecutionLegacyObservation | null>
    executionBinding(bindingId: string | AgentExecutionRecoveryReference, view?: 'association'): Promise<import('@agentmux/core').AgentExecutionInspection | null>
    rejoinExecutionBinding(bindingId: string, recoverProject?: true): Promise<import('@agentmux/core').AgentExecutionInspection>
    observeExecutionBinding(bindingId: string | AgentExecutionRecoveryReference, listener: (value: import('@agentmux/core').AgentExecutionInspection | null) => void, onError: (message: string) => void): () => void
    continueExecution(input: AgentExecutionRecoveryReference): Promise<AgentLaunchResult>
    notifyInputOccupation(control: AgentSessionControl): Promise<void>
    nativeSessions(input: NativeAgentSessionsInput): Promise<NativeAgentSessionsResult>
    nativeHistoryPage(input: NativeAgentHistoryInput): Promise<NativeAgentHistoryResult>
    nativeHistoryResource(input: NativeAgentHistoryResourceInput): Promise<NativeAgentHistoryResourceResult>
    observeStorage(session: SessionControl): Promise<import('@agentmux/core').AgentMuxRunStorageObservation>
    launchAgent(input: AgentLaunchInput, goalPmo?: import('@agentmux/host/goal-pmo-origin').GoalPmoIntent): Promise<AgentLaunchResult>
    readInputEpoch(hostId: string): Promise<string | null>
    resolveCreationSessionId(hostId: string, createOperationId: string): Promise<string>
    creation(hostId: string, agentSessionId: string): Promise<DesktopCreationInspection>
    owner(hostId: string, expectedRuntimeId?: string): Promise<AgentMuxRpcResult<'runtime.owner.identity'>>
    takeovers(input: import('@agentmux/core/agent-takeover').AgentTakeoverQuery): Promise<import('@agentmux/core/agent-takeover').AgentTakeoverPage>
    takeoverDeliver(input: import('@agentmux/core/agent-takeover').AgentTakeoverDelivery): Promise<import('@agentmux/core/agent-takeover').AgentTakeoverDeliveryResult>
    takeoverDeliverInspect(input: import('@agentmux/core/agent-takeover').AgentTakeoverDelivery): Promise<import('@agentmux/core/agent-takeover').AgentTakeoverDeliveryResult>
    takeoverAdvance(input: import('@agentmux/core/agent-takeover').AgentTakeoverAdvanceInput): Promise<import('@agentmux/core').AgentMuxRpcResult<'agent.takeover.advance'>>
    takeoverCancel(input: import('@agentmux/core/agent-takeover').AgentTakeoverCancellationInput): Promise<import('@agentmux/core/agent-takeover').AgentTakeoverCancellationResult>
    takeoverCancelInspect(input: import('@agentmux/core/agent-takeover').AgentTakeoverCancellationInput): Promise<import('@agentmux/core/agent-takeover').AgentTakeoverCancellationResult>
    continueCreation(input: import('@agentmux/core').AgentMuxCreationContinueParams): Promise<import('@agentmux/core').AgentMuxCreationContinueResult>
    launchTerminal(input: TerminalLaunchInput): Promise<SessionSnapshot>
    historySource(reference: SessionHistorySourceReference): Promise<SessionHistorySourceObservation>
    historySources(): Promise<SessionHistoryDescriptor[]>
    historySources(options: SessionHistorySourcesRequest): Promise<SessionHistorySourcesObservation>
    timeline(session: SessionHistoryReference): Promise<DesktopAgentTimelineSnapshot>
    timelineObservations(sources: readonly SessionHistoryReference[]): Promise<SessionTimelineObservation[]>
    timelineBodyDemand(input: { generation: number; sources: readonly SessionHistoryReference[] | null } | null): Promise<number | null>
    dispatches(session: SessionHistoryReference, options?: SessionDispatchPageOptions): Promise<AgentMuxRpcResult<'message.dispatch.ls'>>
    dispatch(session: SessionHistoryReference, sourceMessageId: string): Promise<AgentMuxRpcResult<'message.dispatch.read'>>
    listMessages(session: SessionHistoryReference, options: SessionMessagePageOptions): Promise<AgentMuxRpcResult<'message.ls'>>
    readMessage(session: SessionHistoryReference, messageId: string, notificationId?: string): Promise<AgentMuxRpcResult<'message.read'>>
    notifyMessage(session: SessionHistoryReference, messageId: string, operationId: string): Promise<AgentMuxRpcResult<'message.notify'>>
    approveOutboxMessage(session: SessionHistoryReference, original: OriginalOutboxApproval): Promise<{ status: 'saved' | 'cancelled' }>
    inspectMessageNotification(session: SessionHistoryReference, messageId: string, operationId: string): Promise<AgentMuxRpcResult<'message.notify.inspect'>>
    messageEvents(session: SessionHistoryReference, options?: SessionMessageEventsOptions): Promise<AgentMuxRpcResult<'message.events'>>
    spawns(session: SessionHistoryReference, options: SessionSpawnPageOptions): Promise<AgentMuxRpcResult<'agent.spawn.ls'>>
    historyPage(session: SessionHistoryReference, options?: SessionHistoryPageOptions): Promise<AgentSessionHistoryPage>
    readHistory(session: SessionHistoryReference, options: Omit<import('@agentmux/core').AgentSessionHistoryReadInput, 'hostId' | 'agentSessionId'>,
      context?: { signal?: AbortSignal }): Promise<import('@agentmux/core').AgentSessionHistoryReadPage>
    readUsage(session: SessionHistoryReference, options: Pick<import('@agentmux/core').AgentSessionUsageInput, 'cursor' | 'limit'>,
      context?: { signal?: AbortSignal }): Promise<import('@agentmux/core').AgentSessionUsagePage>
    inspectRecord(session: SessionHistoryReference, options: Pick<import('@agentmux/core').AgentSessionRecordInput, 'operationId'>,
      context?: { signal?: AbortSignal }): Promise<import('@agentmux/core').AgentSessionRecordInspection>
    deleteRecord(session: SessionHistoryReference, options: Omit<import('@agentmux/core').AgentSessionRecordDeleteInput, 'hostId' | 'agentSessionId'>,
      context?: { signal?: AbortSignal }): Promise<import('@agentmux/core').AgentSessionRecordDeletionReceipt>
    historyResource(session: SessionHistoryReference, input: AgentSessionHistoryResourceRequest): Promise<AgentSessionHistoryResourceReadResult>
    confirmNativeSession(session: AgentSessionControl, input: AgentMuxNativeSessionConfirmationInput): Promise<AgentMuxNativeSessionConfirmation>
    observeHistory(session: SessionHistoryReference, listener: (observation: AgentSessionHistoryObservation) => void,
      options?: { signal?: AbortSignal }): Promise<AgentSessionHistoryObservationHandle>
    attach(session: SessionControl, afterByte?: number, reading?: TerminalReadingRequest): Promise<SessionAttachResult>
    refreshAttachment(session: SessionControl, attachmentId: string | null, afterByte: number, reading?: TerminalReadingRequest): Promise<SessionAttachResult>
    replay(attachmentId: string, afterByte: number, throughByte?: number): Promise<SessionReplayResult>
    detach(attachmentId: string): Promise<void>
    write(session: SessionControl, data: AgentMuxRunInputData, source: AgentMuxAgentWriteInput['source'], observation?: import('@agentmux/core/control').InputObservationReference): Promise<void>
    paste(session: SessionControl, text: string, terminalData: string, observation?: import('@agentmux/core/control').InputObservationReference): Promise<void>
    // `operationId` is the caller's correlation key for ONE submission attempt. A retry of the same
    // prompt passes the SAME id so Core recognizes the replay (idempotent same-id continuation) instead
    // of gating it BUSY; a genuinely new prompt passes a fresh id. Omitting it lets the main process mint
    // a fresh one — used only by test callers, never by the UI, which always decides the id itself.
    recordDeliveryFailure(record: DeliveryAttempt): Promise<DeliveryAttemptLookup>
    submitPrompt(session: AgentSessionControl | AgentInputTarget, prompt: string, operationId: string, condition: import('@agentmux/core').AgentPromptInputBinding, choice?: { resumeOriginalSave?: true; focusTask?: import('@agentmux/core/focus-control').AgentMuxFocusTaskReference; allowUncertainTurn?: true; execution?: AgentPromptExecution; preparationRetry?: import('@agentmux/core').AgentPromptPreparationRetryFence; moteSource?: import('@agentmux/core').AgentInputMoteSource; moteMain?: Pick<import('@agentmux/core/mote-dialogue').MoteDialogueInputSubmit, 'target' | 'expectedRoleRevision'> }, authorHuman?: boolean, agentMuxNote?: string, sourceChannel?: AgentMessageChannel, goalContinuation?: { goalId: string; loopId: string }, goalPmo?: import('@agentmux/host/goal-pmo-origin').GoalPmoIntent, goalDispatch?: import('./goal-dispatch').GoalDispatchReference, inputContextCapture?: import('@agentmux/core/agent-input-context-capture').AgentInputContextCaptureReference, inputImages?: readonly import('@agentmux/core').AgentInputImageReference[]): Promise<void | import('@agentmux/core').AgentInputSubmissionReceipt | import('@agentmux/core').MoteInputSubmissionReference | import('@agentmux/core/mote-dialogue').MoteDialogueInputReference>
    replyQuestion(session: AgentSessionControl, input: SessionQuestionReplyInput): Promise<AgentSessionQuestionReplyReceipt>
    inputMailbox(session: SessionHistoryReference, options?: Omit<import('@agentmux/core/agent-input-mailbox').AgentInputMailboxRead, 'agentSessionId'>): Promise<import('@agentmux/core/agent-input-mailbox').AgentInputMailboxPage>
    inspectMoteInput(session: SessionHistoryReference, observationId: string): Promise<import('@agentmux/core').MoteInputInspection | null>
    inspectInput(session: AgentSessionControl | AgentInputTarget, key: import('@agentmux/core').AgentPromptInputKey, inspectNativeAdoption?: true): Promise<import('@agentmux/core').AgentInputSubmissionReceipt | null>
    inspectSubmission(session: AgentSessionControl | AgentInputTarget, key: import('@agentmux/core').AgentPromptInputKey): Promise<import('@agentmux/core').AgentPromptSubmissionRecord | null>
    stopInputWaiting(session: AgentSessionControl | AgentInputTarget, ref: import('@agentmux/core').AgentInputWaitRef, cancelOperationId: string): Promise<import('@agentmux/core').AgentInputWaitStopReceipt>
    rejoinInputWaiting(session: AgentSessionControl | AgentInputTarget, ref: import('@agentmux/core').AgentInputWaitRef, scope?: 'wake-only'): Promise<import('@agentmux/core').AgentInputSubmissionReceipt>
    respondInteraction(
      session: AgentSessionControl,
      response: AgentMuxInteractionResponse,
      intent: import('@agentmux/core').AgentMuxInteractionOperationIntent & { moteSource?: import('@agentmux/core').AgentInputMoteSource }
    ): Promise<DesktopInteractionResponse>
    inspectInteraction(session: AgentSessionControl, operationId: string): Promise<import('@agentmux/core').AgentMuxInteractionOperationReceipt | null>
    // Set the Agent's live security posture in-band. The renderer sends the picked mode id; Core resolves
    // the Provider's declared keystroke and writes it over the PTY-input transport (bytes never cross IPC).
    inspectInformation(session: AgentSessionControl): Promise<import('@agentmux/core').AgentInformationInspection>
    inspectConfiguration(session: AgentSessionControl, operationId?: string): Promise<import('@agentmux/core').AgentConfigurationInspection>
    setConfiguration(session: AgentSessionControl, request: import('@agentmux/core').AgentConfigurationSet): Promise<import('@agentmux/core').AgentConfigurationReceipt>
    setPosture(session: AgentSessionControl, choice: import('@agentmux/core').PostureChoice, operationId: string, action: 'apply' | 'inspect'): Promise<DesktopPostureResult>
    reopen(reference: SessionHistoryReference, expectedRetiredAt: number, operationId: string): Promise<SessionSnapshot>
    reconcileReopen(reference: SessionHistoryReference, expectedRetiredAt: number, operationId: string): Promise<SessionSnapshot>
    resume(session: AgentSessionControl, prompt: string, operationId: string, agentMuxNote?: string, inputEpoch?: string): Promise<SessionSnapshot>
    restart(session: AgentSessionControl, operationId: string, observeOnly?: boolean): Promise<SessionRestartResult>
    interrupt(session: SessionControl | AgentInputTarget): Promise<void>
    resize(
      attachmentId: string,
      cols: number,
      rows: number
    ): Promise<{ cols: number; rows: number } | null>
    controlContinuity(hostId: string, input: import('@agentmux/core/agent-session-recovery').AgentMuxContinuityControlInput): Promise<{ hostId: string; result: DesktopContinuityControlResult }>
    refresh(session: SessionControl): Promise<SessionSnapshot>
    // Recover a session whose PTY was lost (daemon_restart / tmux_* interruption, or exit).
    // The physical PTY cannot be revived, so this mints a *fresh* Run in the same cwd:
    // terminals relaunch the host shell; agents resume via provider-native resume. If the
    // Transport loss remains an error and never authorizes resume.
    // Returns the Core continuity disposition; the renderer rebinds only an attached/resumed
    // Agent or a newly restarted raw Terminal.
    recover(session: SessionControl, workspacePath?: string, operationId?: string, request?: SessionRecoveryRequest): Promise<SessionRecoveryResult>
    /**
     * Stop one exact Run. An Agent Stop answers with the Core receipt; a retry with the same
     * `operationId` continues that same Stop. A Terminal Stop retains its original operation ID
     * and TerminalControlReceipt; inspect reads that original result without repeating Stop.
     */
    stop(session: SessionControl, operationId?: string): Promise<import('@agentmux/core').AgentMuxAgentStopReceipt | import('@agentmux/core').TerminalControlReceipt | undefined>
    /** Inspect the exact Session and Run without issuing Stop. An operation ID also checks the original request. */
    inspectStop(session: AgentSessionControl, operationId?: string): Promise<import('@agentmux/core').AgentMuxAgentStopInspection>
    /** Run control: exact terminal bytes/resize. Host observation: only that Host's connection/catalog events. Without: semantic/membership. */
    onEvent(listener: (event: RuntimeEvent) => void, control?: SessionControl | { kind: 'host-observation'; hostId: string }): () => void
  }
  toolkit: ToolkitDesktopApi
  browser: {
    historyPersistence(retry?: true): Promise<import('@agentmux/browser/operations').BrowserHistoryPersistence | null>
    onHistoryPersistence(listener: (status: import('@agentmux/browser/operations').BrowserHistoryPersistence | null) => void): () => void
    onPageMenu(listener: (event: import('./browser-page-menu').BrowserPageMenuEvent) => void): () => void
    choosePageMenu(id: string, choice: import('./browser-page-menu').BrowserPageMenuChoice): Promise<boolean>
    /** Historical appearance only; never acquires or restores a native page. */
    getRecoveryPreview(id: string): Promise<import('./browser-recovery-preview').BrowserRecoveryPreviewReadResult>
    /** Last-seen icons with the address they were seen at; absent Browsers have none or are unconfirmed. */
    getLastSeenFavicons(ids: readonly string[]): Promise<Record<string, { url: string; faviconDataUrl: string }>>
    captureInputContext(browserId: string): Promise<import('./browser-input-context-capture').BrowserInputScene>
    captureInputFrame(browserId: string): Promise<import('./browser-input-context-capture').BrowserInputFrameResult>
    prepareInputSelection(input: import('./browser-input-context-capture').BrowserInputSelectionPrepare): Promise<import('./browser-input-context-capture').BrowserInputSelectionReceipt>
    readInputSelection(operationId: string): Promise<import('./browser-input-context-capture').BrowserInputSelectionRead>
    readSelectionImage(reference: import('@agentmux/core/browser-input-context').BrowserInputImageReference): Promise<PastedImage | null>
    freezeInputContext(input: import('./browser-input-context-capture').BrowserInputContextFreeze): Promise<import('./browser-input-context-capture').BrowserInputContextFreezeReceipt>
    listRetainedUploads(): Promise<import('./browser-upload.js').BrowserRetainedUploads>
    discardRetainedUpload(selectionId: string, document?: WorkbenchWindowDocument): Promise<boolean>
    inspectResource(id: string): Promise<AgentMuxBrowserTarget | null>
    restoreResource(id: string, admittedControlRequestId?: string): Promise<AgentMuxBrowserTarget>
    listTargets(workspaceId?: string): Promise<import('@agentmux/core').AgentMuxBrowserTargetsResult>
    createExternalPairing(workspaceId: string): Promise<AgentMuxExternalBrowserPairing>
    revealExternalExtension(): Promise<void>
    stopSharingExternal(id: string): Promise<void>
    onTargetsChanged(listener: () => void): () => void
    /** Forget only the answer displayed on this row; a newer answer is a conflict. */
    forgetAppLinkScheme(scheme: string, expected: AppLinkSchemeChoice): Promise<void>
    /** Ensure this Browser identity: existing owners keep their actual URL/Profile; absent owners open url. */
    create(id: string, url: string, workspaceId: string | null, rememberedProfileId?: string, mode?: import('@agentmux/core').AgentMuxBrowserMode, viewport?: BrowserViewport, capsuleId?: string, capsuleOpenOperationId?: string): Promise<BrowserSnapshot>
    /** Page commands acknowledge dispatch. Read changed page state from onEvent, never from a command reply. */
    navigate(id: string, url: string): Promise<void>
    back(id: string): Promise<void>
    forward(id: string): Promise<void>
    reload(id: string): Promise<void>
    stopLoading(id: string, navigationId: string): Promise<void>
    /** A person's reading zoom; Chromium keeps it for the page's site in the Browser's Profile. */
    zoom(id: string, step: BrowserZoomStep): Promise<void>
    readPageSummary(id: string, navigationId: string, url: string): Promise<string>
    findInPage(id: string, text: string, request: BrowserFindInPageRequest): Promise<BrowserFindInPageResult>
    stopFindInPage(id: string, request: { focusPage: boolean }): Promise<void>
    switchProfile(id: string, profileId: string): Promise<BrowserProfileBinding>
    listProfiles(): Promise<BrowserProfileSummary[]>
    /** The same list with the revision Main committed; edits must name this revision. */
    readProfiles(): Promise<BrowserProfileList>
    prepareProfileCookieImport(profileId: string, operationId: string, source: import('@agentmux/core/control').BrowserProfileCookieFileLocation, scope: import('@agentmux/core/control').BrowserProfileCookieScope): Promise<import('@agentmux/core/control').BrowserProfileCookieImportReview>
    importProfileCookies(profileId: string, reviewId: string): Promise<import('@agentmux/core/control').BrowserProfileCookieFileReceipt>
    exportProfileCookies(profileId: string, operationId: string, destination: import('@agentmux/core/control').BrowserProfileCookieFileLocation, scope: import('@agentmux/core/control').BrowserProfileCookieScope): Promise<import('@agentmux/core/control').BrowserProfileCookieFileReceipt>
    inspectProfileCookieFiles(profileId: string, operationId?: string, offset?: number, limit?: number): Promise<import('@agentmux/core/control').BrowserProfileCookieFileInspection>
    discardProfileCookieImport(profileId: string, reviewId: string): Promise<{ profileId: string; reviewId: string; discarded: true }>
    revealProfileCookieFile(profileId: string, operationId: string): Promise<{ profileId: string; operationId: string; revealed: boolean }>
    listProfileBookmarks(profileId: string, folderId: string | null, operationId?: string): Promise<import('@agentmux/core/control').BrowserProfileBookmarkList>
    editProfileBookmark(profileId: string, expectedRevision: string, operationId: string, change: import('@agentmux/core/control').BrowserProfileBookmarkChange): Promise<import('@agentmux/core/control').BrowserProfileBookmarkMutation>
    importProfileBookmarks(profileId: string, folderId: string | null, expectedRevision: string, operationId: string, sourcePath: string): Promise<import('@agentmux/core/control').BrowserProfileBookmarkMutation>
    exportProfileBookmarks(profileId: string, folderId: string | null, expectedRevision: string, operationId: string, destinationPath: string): Promise<import('@agentmux/core/control').BrowserProfileBookmarkMutation>
    openProfileBookmark(profileId: string, bookmarkId: string, browserId: string, expectedRevision: string, operationId: string): Promise<import('@agentmux/core/control').BrowserProfileBookmarkMutation>
    listProfileExtensions(profileId: string, operationId?: string): Promise<{ profileId: string; profileRevision: string; extensions: import('@agentmux/core/control').BrowserProfileExtension[]; pending: import('@agentmux/core/control').BrowserProfileExtensionPending[]; receipt?: import('@agentmux/core/control').BrowserProfileExtensionReceipt | null }>
    checkProfileExtensionUpdate(profileId: string, extensionId: string): Promise<import('@agentmux/core/control').BrowserProfileExtensionUpdateCheck>
    prepareProfileExtension(profileId: string, expectedRevision: string, operationId: string, source: import('@agentmux/core/control').BrowserProfileExtensionPreparationSource, extensionId?: string): Promise<import('@agentmux/core/control').BrowserProfileExtensionReview>
    discardProfileExtensionReview(profileId: string, reviewId: string): Promise<void>
    applyProfileExtension(profileId: string, expectedRevision: string, reviewId: string): Promise<{ profileId: string; profileRevision: string; outcome: 'applied' | 'cancelled'; receipt: import('@agentmux/core/control').BrowserProfileExtensionReceipt | null; application?: import('@agentmux/core/control').BrowserProfileExtensionApplication }>
    removeProfileExtension(profileId: string, expectedRevision: string, extensionId: string, operationId: string): Promise<{ profileId: string; profileRevision: string; outcome: 'applied' | 'cancelled'; receipt: import('@agentmux/core/control').BrowserProfileExtensionReceipt | null; application?: import('@agentmux/core/control').BrowserProfileExtensionApplication }>
    loadProfileExtension(profileId: string, extensionId: string): Promise<{ profileId: string; extensionId: string; application: import('@agentmux/core/control').BrowserProfileExtensionApplication }>

    createProfileIdentity(input: Extract<import('@agentmux/core/control').BrowserProfileControlPayload, { operation: import('@agentmux/core/control').BrowserProfileCreationOperation }>): Promise<{ revision: number; creation: import('@agentmux/core/control').BrowserProfileCreationInspection }>
    confirmProfileCreation(input: Extract<import('@agentmux/core/control').BrowserProfileControlPayload, { operation: import('@agentmux/core/control').BrowserProfileCreationOperation }>): Promise<{ revision: number; creation: import('@agentmux/core/control').BrowserProfileCreationInspection }>
    inspectProfileCreation(operationId: string): Promise<{ revision: number; creation: import('@agentmux/core/control').BrowserProfileCreationInspection }>
    saveProxy(edit: import('@agentmux/core/control').BrowserProxyEdit, proxyId: string, expectedRevision: string): Promise<{ proxy: import('@agentmux/core/control').BrowserProxyAsset; revision: number }>
    deleteProxy(proxyId: string, expectedRevision: string): Promise<{ proxyId: string; revision: number; deleted: true }>
    assignProxy(proxyId: string, expectedRevision: string, items: import('@agentmux/core/control').BrowserProfileSelectionItem[]): Promise<import('@agentmux/core/control').BrowserProfileBulkItemResult[]>
    readProfileTrash(): Promise<BrowserProfileTrashList>
    restoreProfile(archiveId: string, expectedRevision: string, folderId?: string | null): Promise<import('@agentmux/core/control').BrowserProfileRestoreReceipt>
    setProfileTrashRetention(archiveId: string, expectedRevision: string, purgeId: string, deleteAfter: number | null): Promise<import('@agentmux/core/control').BrowserProfileRecycleReceipt>
    purgeProfile(archiveId: string, expectedRevision: string, purgeId: string): Promise<import('@agentmux/core/control').BrowserProfilePurgeResult>
    inspectProfilePurge(purgeId: string): Promise<import('@agentmux/core/control').BrowserProfilePurgeReceipt | null>
    /** Main publishes the whole list after every committed change, in revision order. */
    onProfilesChanged(listener: (list: BrowserProfileList) => void): () => void
    updateProfile(profileId: string, edit: BrowserProfileEdit, expectedRevision: string): Promise<BrowserProfileSummary>
    /** Moves only which Profile new Browsers use; it edits no Profile, so it names no revision. */
    setDefaultProfile(profileId: string): Promise<void>
    saveProfileView(label: string, query: import('@agentmux/core/control').BrowserProfileQuery, expectedRevision: number, viewId: string): Promise<import('@agentmux/core/control').BrowserProfileViewSaveReceipt>
    deleteProfileView(viewId: string, expectedRevision: number): Promise<void>
    bulkUpdateProfiles(items: import('@agentmux/core/control').BrowserProfileSelectionItem[], action: import('@agentmux/core/control').BrowserProfileBulkAction): Promise<import('@agentmux/core/control').BrowserProfileBulkItemResult[]>
    renameProfileFolder(folderId: string, label: string, expectedRevision: number): Promise<BrowserProfileFolder>
    deleteProfileFolder(folderId: string, expectedRevision: number): Promise<{ folderId: string; unassignedProfileIds: string[] }>
    deleteProfile(profileId: string, approval: BrowserProfileDeleteApproval, expectedRevision: string): Promise<import('@agentmux/core/control').BrowserProfileRecycleReceipt>
    /** Original Profile Cache API disk observations and explicitly confirmed frozen-key actions. */
    inspectProfileStorage(profileId: string, operationId?: string): Promise<import('@agentmux/core/control').BrowserProfileStorageInspect>
    clearProfileStorage(input: import('@agentmux/core/control').BrowserProfileStorageClearInput): Promise<import('@agentmux/core/control').BrowserProfileStorageReceipt>
    /** Sites holding cookies in this Profile, for the person to pick one to clear. */
    listProfileSites(profileId: string): Promise<BrowserProfileSite[]>
    clearProfileSite(profileId: string, site: string, approval: BrowserProfileClearSiteApproval): Promise<void>
    /** The user name of this Profile's proxy sign-in, or null; the password never comes back. */
    readProfileProxySignIn(profileId: string): Promise<{ username: string } | null>
    /** Keep or forget this Profile's proxy sign-in. The password goes to Main once and is encrypted there. */
    setProfileProxySignIn(profileId: string, signIn: { username: string; password: string } | null): Promise<{ reconnected: boolean }>
    /** One request through this Profile's own session to the saved check address. */
    checkProfileExit(profileId: string): Promise<BrowserProfileExitCheck>
    probeProfileNetwork(profileId: string, operationId: string): Promise<import('@agentmux/core/control').BrowserProxyProbeReceipt>
    profileNetworkHistory(profileId: string, operationId?: string, before?: string): Promise<import('@agentmux/core/control').BrowserProxyProbeHistory>
    detectProfileImportSources(): Promise<BrowserProfileImportSourceSummary[]>
    importProfile(sourceToken: string, label: string): Promise<BrowserProfileSummary>
    /** Explicit human address/search submissions only; page navigation never records here. */
    listInputHistory(target: BrowserInputHistoryTarget, detail?: 'saved'): Promise<BrowserInputHistorySnapshot>
    recordInputHistory(target: BrowserInputHistoryTarget, text: string): Promise<BrowserInputHistoryRecord>
    removeInputHistory(target: BrowserInputHistoryTarget, scope: BrowserInputHistoryScope, text: string): Promise<BrowserInputHistorySnapshot>
    clearInputHistory(target: BrowserInputHistoryTarget, scope: BrowserInputHistoryScope): Promise<BrowserInputHistorySnapshot>
    trafficTargets(): Promise<import('./browser-traffic').BrowserTrafficTarget[]>
    onTrafficChanged(listener: () => void): () => void
    inspectTraffic(page?: import('./browser-traffic').BrowserTrafficPage): Promise<import('./browser-traffic').BrowserTrafficReceipt | null>
    startTraffic(browserIds: string[]): Promise<import('./browser-traffic').BrowserTrafficReceipt>
    stopTraffic(captureId: string): Promise<import('./browser-traffic').BrowserTrafficReceipt>
    exportTraffic(captureId: string): Promise<{ path: string; bytes: number } | null>
    openDevTools(id: string): Promise<void>
    setViewport(id: string, viewport: BrowserViewport): Promise<void>
    captureScreenshot(id: string): Promise<BrowserScreenshotCapture>
    /** Human toolbar only; Agent/Core control exposes no recording-start operation. */
    startDemonstration(id: string): Promise<BrowserDemonstrationState>
    stopDemonstration(id: string): Promise<BrowserDemonstrationState>
    getDemonstration(id: string): Promise<BrowserDemonstrationState>
    listDemonstrations(): Promise<import('./browser-demonstration').BrowserDemonstrationHistory>
    inspectDemonstration(ref: import('./browser-demonstration').BrowserDemonstrationReference): Promise<import('./browser-demonstration').BrowserDemonstrationDraft>
    discardDemonstration(ref: import('./browser-demonstration').BrowserDemonstrationReference): Promise<boolean>
    getTaskAssets(id: string): Promise<BrowserTaskAssetState>
    /** Control requests never grant a trusted human checkpoint or return input control. */
    prepareAgentWorkspace(input: import('@agentmux/core/control').BrowserAgentWorkspaceParams): Promise<import('@agentmux/core/control').BrowserAgentWorkspaceResult>
    controlTask(request: BrowserTaskControlPayload): Promise<BrowserTaskControlResult>
    importTaskAsset(id: string, input: BrowserTaskCreateInput): Promise<BrowserTaskAsset>
    inspectTaskAssetCreation(id: string, input: BrowserTaskCreateInput): Promise<BrowserTaskCreateStatus>
    saveTaskAssetDraft(id: string, assetId: string, expectedRevision: number, content: BrowserTaskContent): Promise<BrowserTaskAsset>
    saveTaskAssetVersion(id: string, assetId: string, expectedRevision: number, content: BrowserTaskContent): Promise<BrowserTaskAsset>
    locateTaskAssetStep(id: string, assetId: string, expectedRevision: number, stepId: string): Promise<BrowserTaskAsset>
    runTaskBatch(input: BrowserTaskBatchInput): Promise<BrowserTaskBatchRun>
    stopTaskBatch(id: string, batchId: string): Promise<BrowserTaskBatchRun | null>
    runTaskParallel(browserId: string, assetId: string, version: number, input: import('@agentmux/core/control').BrowserTaskParallelInput): Promise<import('@agentmux/core/control').BrowserTaskParallelSummary>
    stopTaskParallel(browserId: string, operationId: string): Promise<import('@agentmux/core/control').BrowserTaskParallelSummary | null>
    continueTaskParallelTarget(browserId: string, operationId: string, targetId: string, input: import('@agentmux/core/control').BrowserTaskParallelContinuationInput): Promise<import('@agentmux/core/control').BrowserTaskParallelContinuationReceipt>
    inspectTaskParallel(browserId: string, options?: { operationId?: string; continuationId?: string; after?: string; limit?: number }): Promise<import('@agentmux/core/control').BrowserTaskParallelInspection | null>
    listTaskParallel(browserId: string, options?: { before?: string; limit?: number }): Promise<import('@agentmux/core/control').BrowserTaskParallelList>
    runTaskAsset(input: BrowserTaskAssetRunInput): Promise<BrowserTaskAssetRun>
    stopTaskAsset(id: string, runId: string): Promise<BrowserTaskAssetRun | null>
    /**
     * 在这个 Browser 上跑一段 Agent 写的程序，返回它的结局。
     *
     * 程序在**独立子进程**里跑（browser-script-runner.ts），不在 Main、也不在页面里：它是 Agent 现写的
     * 代码，可以 throw、死循环、把堆吃光，这三件事都不许波及 AgentMux 主进程。
     *
     * 这是 Main 侧唯一对外暴露的驱动入口——页面能力（snapshot/click/...）是注入给那段程序的内部函数库，
     * 不在这个契约上，所以改它们不动这里。
     */
    runScript(id: string, code: string | import('@agentmux/core/control').BrowserScreenshot, operator?: BrowserOperator, operationId?: string, caller?: Pick<import('@agentmux/core').AgentMuxControlCaller, 'agentSessionId'>): Promise<BrowserScriptRunReport>
    /** Private cosmetic update for an already accepted operation; never an execution or identity grant. */
    setOperatorAvatar(input: { browserId: string; operationId: string; operatorId: string; png: string }): Promise<boolean>
    checkOutcomeFields(id: string, input: BrowserOutcomeFieldRunInput): Promise<BrowserOutcomeEvaluation>
    verifyOutcome(id: string, operationId: string): Promise<BrowserOutcomeEvaluation>
    listOperationHistory(browserId?: string): Promise<BrowserOperation[]>
    /**
     * 读一条操作的当下事实，凭 operationId。
     *
     * 与 `listOperationHistory` 的分工不是「一条 vs 多条」：后者按 Browser 列（要先知道是哪个
     * Browser），这条只要 id。一条连接断了之后，另一条手上往往只有 id。
     *
     * 查不到答 `null`——那是一次成功的回答，不是错误：id 可能来自另一台机器，或早被日志轮转掉了。
     */
    getOperation(operationId: string): Promise<BrowserOperation | null>
    getStepEvidence(operationId: string, sequence: number): Promise<BrowserStepEvidenceRead>
    readStepResult(operationId: string, sequence: number, options?: BrowserResultReadOptions): Promise<BrowserResultArtifactChunk>
    /**
     * 停下一个在飞的操作，凭 operationId，**与哪个 Browser、哪条连接无关**。
     *
     * **取消的唯一入口。** 这里曾经有第二条 `stopOperation(id)`（按 browserId 停「这一页上正在跑的
     * 那个」，服务 UI 上的停止按钮）。它被删掉了：UI 那颗按钮现在经协议走同一条路，于是两套寻址
     * 塌成一套。按 operationId 是承重的选择——一条操作的寿命长于任何一条连接，也长于那张 Tab，
     * 而 browserId 只在「这一页还在」的时候有意义。
     *
     * 返回那条操作的当下事实：取消一个已经结束的操作也算成功，所以「成功」本身不足以告诉调用方
     * 发生了什么——它需要知道停的是个在跑的（现在 stopped）还是撞上了刚跑完的（仍是 completed）。
     */
    stopOperationById(operationId: string): Promise<BrowserOperation | null>
    replayPlan(operationId: string): Promise<BrowserReplayPlan | null>
    runReplay(id: string, plan: BrowserReplayPlan, operator?: BrowserOperator, caller?: Pick<import('@agentmux/core').AgentMuxControlCaller, 'agentSessionId'>): Promise<BrowserScriptRunReport>
    takeControl(id: string): Promise<void>
    returnControl(id: string, input?: BrowserControlHandoff): Promise<BrowserControlReceipt>
    selectElement(id: string): Promise<BrowserElementSelection | null>
    /**
     * 回答这一页上待答的应用链接。勾选 remember 时独立请求按 scheme 保存，
     * 本次回答不等待保存回执，后续结果通过 BrowserEvent 通知。
     *
     * 只回传所见提问的身份。Main 持有原地址，拒绝错代、过期或已消费的答案。
     */
    answerAppLink(id: string, requestId: string, allow: boolean, remember: boolean): Promise<void>
    answerCertificate(id: string, input: { requestId: string; navigationId: string; fingerprint: string; allow: boolean }): Promise<void>
    answerSitePermission(id: string, input: import('./browser-site-permissions.js').BrowserSitePermissionAnswer): Promise<void>
    forgetSitePermission(id: string, input: Pick<import('./browser-site-permissions.js').BrowserSitePermissionDecision, 'origin' | 'embeddingOrigin' | 'permission'>): Promise<void>
    retrySitePermissions(id: string): Promise<void>
    cancelElementSelection(id: string): Promise<void>
    setAnnotationMarkers(id: string, navigationId: string, markers: BrowserAnnotationMarker[]): Promise<void>
    registerPresentation(input: BrowserPresentationRegistration): Promise<BrowserPresentationLease>
    updatePresentation(leaseId: string, geometry: BrowserPresentationGeometry): Promise<void>
    removePresentation(leaseId: string): Promise<void>
    armPresentationCapture(leaseId: string): Promise<BrowserPresentationCapture>
    ackPresentationCapture(captureId: string, ack: BrowserPresentationCaptureAck): Promise<void>
    activatePresentation(leaseId: string, activation: BrowserPresentationActivation): Promise<BrowserPresentationActivationReceipt>
    onPresentationEvent(listener: (event: BrowserPresentationEvent) => void): () => void
    onPageKey(listener: (event: BrowserPageKeyEvent) => void): () => void
    /** Release only the Main-owned native page surface; the Renderer Region remains present. */
    release(id: string, navigationId: string): Promise<import('@agentmux/core').AgentMuxBrowserReleaseReceipt>
    /** Rebuild a previously released native page from the retained Region projection. */
    restore(id: string, input: BrowserRestoreInput): Promise<BrowserSnapshot>
    close(id: string): Promise<void>
    onEvent(listener: (event: BrowserEvent) => void): () => void
  }
}

export type LocalRuntimeRecoveryStatus = { state: 'unchanged' | 'restored' }
  | { state: 'connecting'; code?: string }
  | null

/** Electron's invoke keeps only an error's message; this envelope carries its typed refusal. */
export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string; detail?: string; creationFailure?: AgentMuxCreationFailure } }

/** Every method of an api object whose results arrive wrapped. */
export type IpcResultApi<A> = { [K in keyof A]: A[K] extends (...args: infer P) => Promise<infer R> ? (...args: P) => Promise<IpcResult<R>> : A[K] }

export type ScheduleWrite = 'create' | 'subscribe' | 'editOccurrence' | 'pause' | 'resume' | 'cancel'

export type AgentMuxPreloadApi = Omit<AgentMuxDesktopApi, 'goals' | 'schedule' | 'control' | 'sessions' | 'scratch' | 'notebooks' | 'search' | 'browser' | 'hosts' | 'nodePublishing' | 'mesh' | 'hostRoutes' | 'spaceMounts' | 'applications' | 'conversation' | 'landmarks' | 'toolkit' | 'workbenchClose' | 'storageRetention' | 'workbenchRecovery' | 'sourceFiles' | 'automation' | 'userContext' | 'moteGroup' | 'topics' | 'spatial'> & {
  goals: Omit<AgentMuxDesktopApi['goals'], 'execute'> & {
    execute(request: AgentMuxControlRequest): Promise<SessionInputOperationResult<AgentMuxControlResult>>
  }
  schedule: Omit<AgentMuxDesktopApi['schedule'], ScheduleWrite> & IpcResultApi<Pick<AgentMuxDesktopApi['schedule'], ScheduleWrite>>
  storageRetention: IpcResultApi<AgentMuxDesktopApi['storageRetention']>
  workbenchRecovery: IpcResultApi<AgentMuxDesktopApi['workbenchRecovery']>
  spatial: Omit<AgentMuxDesktopApi['spatial'], 'openAgent' | 'commit'> & IpcResultApi<Pick<AgentMuxDesktopApi['spatial'], 'openAgent' | 'commit'>>
  topics: { call<M extends import('@agentmux/core').TopicMethod>(method: M, params: import('@agentmux/core').TopicParams<M>): Promise<import('./ipc-result').IpcResult<import('@agentmux/core').TopicResult<M>>> }
  automation: {
    call<M extends AutomationHookMethod>(method: M, input: AutomationHookParamsMap[M]): Promise<IpcResult<AutomationHookResultMap[M]>>
    workspace<M extends AutomationMethod>(hostId: string, method: M, input: AutomationParamsMap[M], original?: AutomationConnection): Promise<IpcResult<DesktopAutomationResult<M>>>
  }
  userContext: {
    onChange: AgentMuxDesktopApi['userContext']['onChange']
    saveResource(token: string, target: ContextSaveTarget, name: string, progress: (bytes: number) => void,
      document?: import('./workbench-windows.js').WorkbenchWindowDocument): Promise<IpcResult<ContextSaveResult>>
    cancelSave(token: string): Promise<void>
    configureAccount(input: PersonalAccountInput): Promise<import('./ipc-result').IpcResult<UserContextResultMap['context.account']>>
    openDefaultFolder(): Promise<import('./ipc-result').IpcResult<void>>
    call<M extends DesktopContextMethod>(method: M, input: UserContextParamsMap[M]): Promise<import('./ipc-result').IpcResult<UserContextResultMap[M]>>
  }
  moteGroup: { call<M extends MoteGroupClientMethod>(method: M, input: AgentMuxRpcParams<M>): Promise<import('./ipc-result').IpcResult<AgentMuxRpcResult<M>>> }
  workbenchClose: { call<M extends import('@agentmux/core').SpaceCloseMethod>(method: M, input: import('@agentmux/core').SpaceCloseParams[M]): Promise<import('./ipc-result').IpcResult<import('@agentmux/core').SpaceCloseResults[M]>> }
  hostRoutes: import('./host-routes.js').PreloadHostRoutes
  sourceFiles: import('./source-files-client.js').SourceFilesPreloadApi
  spaceMounts: import('./space-mount.js').SpaceMountPreloadApi
  toolkit: Omit<AgentMuxDesktopApi['toolkit'], 'add' | 'update' | 'remove'> & {
    add(...args: Parameters<AgentMuxDesktopApi['toolkit']['add']>): Promise<import('./toolkit-configuration-result').ToolkitConfigurationResult<Awaited<ReturnType<AgentMuxDesktopApi['toolkit']['add']>>>>
    update(...args: Parameters<AgentMuxDesktopApi['toolkit']['update']>): Promise<import('./toolkit-configuration-result').ToolkitConfigurationResult<Awaited<ReturnType<AgentMuxDesktopApi['toolkit']['update']>>>>
    remove(...args: Parameters<AgentMuxDesktopApi['toolkit']['remove']>): Promise<import('./toolkit-configuration-result').ToolkitConfigurationResult<Awaited<ReturnType<AgentMuxDesktopApi['toolkit']['remove']>>>>
  }
  landmarks: {
    list(...args: Parameters<AgentMuxDesktopApi['landmarks']['list']>): Promise<import('./session-observation-result').SessionObservationResult<Awaited<ReturnType<AgentMuxDesktopApi['landmarks']['list']>>>>
    apply(...args: Parameters<AgentMuxDesktopApi['landmarks']['apply']>): Promise<import('./session-observation-result').SessionObservationResult<Awaited<ReturnType<AgentMuxDesktopApi['landmarks']['apply']>>>>
  }
  applications: {
    call<M extends import('@agentmux/core').ApplicationAccessMethod>(method: M,
      params: import('@agentmux/core').ApplicationAccessParameterMap[M]): Promise<SessionInputOperationResult<import('@agentmux/core').ApplicationAccessResultMap[M]>>
  }
  conversation: import('./conversation-read').ConversationReadPreloadApi
  mesh: import('./mesh-network.js').MeshNetworkPreloadPort
  nodePublishing: { deviceLocation(link: string, context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SessionInputOperationResult<import('./node-publishing.js').NodeDeviceLocationRead>>; readDevice<T extends import('./node-publishing.js').DeviceNodeRequest>(request: T, context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SessionInputOperationResult<import('./node-publishing.js').DeviceNodeReply<T>>>; call<M extends import('./node-publishing.js').NodePublicMethod>(method: M, params: import('@agentmux/core/node-publishing').NodePublishingParams[M], context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SessionInputOperationResult<import('@agentmux/core/node-publishing').NodePublishingResults[M]>>; owner<M extends import('./node-publishing.js').NodeOwnerMethod>(target: import('./node-publishing.js').NodeOwnerTarget, method: M, params: import('@agentmux/core/node-publishing').NodePublishingParams[M], context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SessionInputOperationResult<import('@agentmux/core/node-publishing').NodePublishingResults[M]>> }
  hosts: Omit<AgentMuxDesktopApi['hosts'], 'inspect' | 'network' | 'home' | 'agentResources'> & {
    home(host: HostConfig, context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SessionInputOperationResult<AgentMuxRpcResult<'settings.hosts.home'>>>
    inspect(host: HostConfig, context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SessionInputOperationResult<import('@agentmux/core').HostRuntimeObservation>>
    agentResources(host: HostConfig, kind: 'records' | 'running', expectedRuntimeId?: string, context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SessionInputOperationResult<import('@agentmux/core').HostAgentResourceObservation>>
    network(host: HostConfig, context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SessionInputOperationResult<import('@agentmux/core').HostNetworkObservation>>
  }
  browser: Omit<AgentMuxDesktopApi['browser'], 'runScript' | import('./ipc-result').BrowserProfileResultMethod> & {
    runScript(...args: Parameters<AgentMuxDesktopApi['browser']['runScript']>): Promise<import('./browser-run-result').BrowserRunResult>
  } & IpcResultApi<Pick<AgentMuxDesktopApi['browser'], import('./ipc-result').BrowserProfileResultMethod>>
  search: {
    query(input: import('@agentmux/core/search').AgentMuxSearchInput, context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SessionInputOperationResult<import('@agentmux/core/search').AgentMuxSearchPage>>
  }
  notebooks: import('@agentmux/core/notebook-catalog').NotebookApi & import('./notebook-observation').NotebookObservationPreloadApi
  scratch: Omit<AgentMuxDesktopApi['scratch'], 'listTopics'> & {
    listTopics(workspaceId: string): Promise<import('@agentmux/host/mote-model').ScratchTopicListResponse>
  }
  sessions: Omit<AgentMuxDesktopApi['sessions'], 'onEvent' | 'observeHistory' | 'readHistory' | 'readUsage' | 'inspectRecord' | 'deleteRecord' | 'write' | 'paste' | 'submitPrompt' | 'inspectInput' | 'inspectSubmission' | 'stopInputWaiting' | 'rejoinInputWaiting' | 'attach' | 'refreshAttachment' | 'replay' | 'restart' | 'controlContinuity' | 'recover' | 'stop' | 'inspectStop' | 'setConfiguration'> & {
    recover(...args: Parameters<AgentMuxDesktopApi['sessions']['recover']>): Promise<import('./session-recovery-result').SessionRecoveryOperationReply>
    stop(...args: Parameters<AgentMuxDesktopApi['sessions']['stop']>): Promise<import('./session-stop-result').SessionStopReply>
    inspectStop(...args: Parameters<AgentMuxDesktopApi['sessions']['inspectStop']>): Promise<import('./session-observation-result').SessionObservationResult<Awaited<ReturnType<AgentMuxDesktopApi['sessions']['inspectStop']>>>>
    /** Plain envelopes cross both IPC and contextBridge; Renderer restores typed failures. */
    attach(...args: Parameters<AgentMuxDesktopApi['sessions']['attach']>): Promise<import('./session-observation-result').SessionObservationResult<Awaited<ReturnType<AgentMuxDesktopApi['sessions']['attach']>>>>
    refreshAttachment(...args: Parameters<AgentMuxDesktopApi['sessions']['refreshAttachment']>): Promise<import('./session-observation-result').SessionObservationResult<Awaited<ReturnType<AgentMuxDesktopApi['sessions']['refreshAttachment']>>>>
    replay(...args: Parameters<AgentMuxDesktopApi['sessions']['replay']>): Promise<import('./session-observation-result').SessionObservationResult<Awaited<ReturnType<AgentMuxDesktopApi['sessions']['replay']>>>>
    restart(...args: Parameters<AgentMuxDesktopApi['sessions']['restart']>): Promise<import('./session-observation-result').SessionObservationResult<Awaited<ReturnType<AgentMuxDesktopApi['sessions']['restart']>>>>
    controlContinuity(...args: Parameters<AgentMuxDesktopApi['sessions']['controlContinuity']>): Promise<import('./session-observation-result').SessionObservationResult<Awaited<ReturnType<AgentMuxDesktopApi['sessions']['controlContinuity']>>>>
    write(...args: Parameters<AgentMuxDesktopApi['sessions']['write']>): Promise<SessionInputWriteResult>
    paste(...args: Parameters<AgentMuxDesktopApi['sessions']['paste']>): Promise<SessionInputWriteResult>
    submitPrompt(...args: Parameters<AgentMuxDesktopApi['sessions']['submitPrompt']>): Promise<SessionInputWriteResult>
    setConfiguration(...args: Parameters<AgentMuxDesktopApi['sessions']['setConfiguration']>): Promise<SessionInputOperationResult<Awaited<ReturnType<AgentMuxDesktopApi['sessions']['setConfiguration']>>>>
    inspectInput(...args: Parameters<AgentMuxDesktopApi['sessions']['inspectInput']>): Promise<SessionInputOperationResult<Awaited<ReturnType<AgentMuxDesktopApi['sessions']['inspectInput']>>>>
    inspectSubmission(...args: Parameters<AgentMuxDesktopApi['sessions']['inspectSubmission']>): Promise<SessionInputOperationResult<Awaited<ReturnType<AgentMuxDesktopApi['sessions']['inspectSubmission']>>>>
    stopInputWaiting(...args: Parameters<AgentMuxDesktopApi['sessions']['stopInputWaiting']>): Promise<SessionInputOperationResult<Awaited<ReturnType<AgentMuxDesktopApi['sessions']['stopInputWaiting']>>>>
    rejoinInputWaiting(...args: Parameters<AgentMuxDesktopApi['sessions']['rejoinInputWaiting']>): Promise<SessionInputOperationResult<Awaited<ReturnType<AgentMuxDesktopApi['sessions']['rejoinInputWaiting']>>>>
    /** Raw native transport. Renderer owns scoped subscriptions and its single bridge callback. */
    onEvent(listener: (event: RuntimeEvent) => void): () => void
    setTerminalEventDemand(hostId: string, runId: string, active: boolean): Promise<void>
    /** Functions cross contextBridge; AbortSignal and its prototype stay in Renderer. */
    readHistory(session: SessionHistoryReference, options: Omit<import('@agentmux/core').AgentSessionHistoryReadInput, 'hostId' | 'agentSessionId'>,
      context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SessionInputOperationResult<import('@agentmux/core').AgentSessionHistoryReadPage>>
    readUsage(session: SessionHistoryReference, options: Pick<import('@agentmux/core').AgentSessionUsageInput, 'cursor' | 'limit'>,
      context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SessionInputOperationResult<import('@agentmux/core').AgentSessionUsagePage>>
    inspectRecord(session: SessionHistoryReference, options: Pick<import('@agentmux/core').AgentSessionRecordInput, 'operationId'>,
      context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SessionInputOperationResult<import('@agentmux/core').AgentSessionRecordInspection>>
    deleteRecord(session: SessionHistoryReference, options: Omit<import('@agentmux/core').AgentSessionRecordDeleteInput, 'hostId' | 'agentSessionId'>,
      context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SessionInputOperationResult<import('@agentmux/core').AgentSessionRecordDeletionReceipt>>
    observeHistory(session: SessionHistoryReference, listener: (observation: AgentSessionHistoryObservation) => void,
      options?: { onAbort?: (abort: () => void) => () => void }): Promise<AgentSessionHistoryObservationHandle>
  }
  control: {
    onRequest(listener: (request: DesktopControlRequest) => void): () => void
    onCancellation(listener: (cancellation: DesktopControlCancellation) => void): () => void
    respond(response: DesktopControlResponse): void
  }
  /**
   * Git source control stays on the preload API; its read-only Project association
   * method also crosses the shared Desktop API. The web preview reports observation
   * unavailable and does not simulate Git writes or repository discovery.
   *
   * **This surface speaks two path coordinate systems, and the parameter names say which.** They differ
   * whenever a workspace is a subfolder of its repository, and confusing them is silent — both are
   * well-formed relative paths, so a mix-up reads a same-named file somewhere else in the repo instead
   * of erroring:
   *   - `repoPath` — repo-root-relative, porcelain's own coordinate. `status` reports these
   *     ({@link GitFileChange.path}), and the write verbs hand the same value straight back to a
   *     pathspec. Everything porcelain names is reachable, including files outside the workspace.
   *   - `workspacePath` — workspace-relative, the coordinate everything the user points at uses: the
   *     file tree's nodes, `files.read`, `openFile`, the document key, the editor tab identity.
   *
   * `diff` is the one method on the workspace side of that line, because a diff is an *editor* surface:
   * its path is the open document's path. A caller holding porcelain output must therefore convert
   * before calling it — `workspaceRelativeGitPath` in the renderer does that, and returns null for the
   * changes a subfolder workspace cannot show at all.
   */
  git: import('./git-contracts').GitProjectIdentityApi & import('./git-contracts').GitWorktreesApi & import('./git-contracts').GitReviewApi & GitBranchComparisonApi & GitHistoryApi & GitCommitApi & {
    status(workspaceId: string): Promise<GitStatusResult>
    stage(workspaceId: string, repoPath: string): Promise<void>
    commit(workspaceId: string, message: string): Promise<void>
    diff(workspaceId: string, workspacePath: string): Promise<GitFileDiff>
    unstage(workspaceId: string, repoPath: string): Promise<void>
    prepareDiscard(workspaceId: string, target: GitDiscardTarget): Promise<GitDiscardReview>
    discard(workspaceId: string, review: GitDiscardReview): Promise<void>
    push(workspaceId: string, options?: GitPushOptions): Promise<GitRemoteResult>
    pull(workspaceId: string, options?: { strategy?: GitPullStrategy }): Promise<GitRemoteResult>
    fetch(workspaceId: string, options?: GitRemoteOptions): Promise<GitRemoteResult>
    aheadBehind(workspaceId: string): Promise<GitAheadBehind>
  }
  /**
   * GitHub CLI capability probing. Like `git`, a Desktop-main capability with no web-preview mock —
   * the renderer reaches it through `window.agentmux.gh`. Only *probes* `gh auth status`; it never
   * reads or persists a token, so it adds no credential-storage surface.
   *
   * There is deliberately no `authStatus` leaf here. `GhService.authStatus` still exists and runs — but
   * only *inside* main, as the first step of `prReadiness` — because the auth answer must be read
   * together with the branch facts, not on its own (see {@link PrReadiness}). Exposing it separately
   * re-opened the drift that type explicitly closes: a renderer could read auth, then read the branch,
   * and act on a pair that was never simultaneously true. Ask `prReadiness`; `auth` is one of its fields.
   */
  gh: {
    prReadiness(workspaceId: string): Promise<PrReadiness>
    createPullRequest(workspaceId: string, input: CreatePullRequestInput): Promise<CreatePullRequestResult>
  }
}
import type { MoteAvatarInput, MoteAvatarRef, MoteAvatarImage } from './mote-avatars.js'

import type { SpaceObjectImageTarget, SpaceObjectAppearance, ObjectAvatarInput, ObjectAvatarImage, ObjectAvatarRef } from '@agentmux/host/object-avatars'
