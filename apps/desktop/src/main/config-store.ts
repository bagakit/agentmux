import { getAmuxProtocolTemplate } from '@agentmux/core/amux-protocol'
import { parseFocusProjects } from '../shared/focus-project-preferences.js'
import { readMeshLocation } from '../shared/mesh-map-locations.js'
import { parseFocusZonePresentations } from '../shared/focus-zone-presentation.js'
import { parseGoalsCommonActions } from '@agentmux/core'
import { validateReservedWorkspaceConfigEdit } from './workspace-location.js'
import { SURVEY_THUMBNAIL_HEIGHT, SURVEY_THUMBNAIL_COLUMNS } from '../shared/survey-thumbnail-layout.js'
import { SURVEY_GROUP_GAP_MINUTES, SURVEY_PAGE_GROUPINGS } from '../shared/survey-browsing.js'
import { BROWSER_PROFILE_EXIT_CHECK_URL_LIMIT } from '../shared/browser-profile-exit-check-url.js'
import { BROWSER_NEW_PAGE_DESTINATIONS } from '../shared/browser-new-page-placement.js'
import { APP_ICON_IDS } from '@agentmux/client-ui/app-icon-catalog'
import { validateComposerInputConfig } from '@agentmux/client-ui/composer-input-config'
import { AgentMuxNotesStorage } from '@agentmux/core/notebook-store'
import { NOTES_WORKSPACE_ID, NOTES_WORKSPACE_NAME } from '@agentmux/host/notes-library'
import { constants, mkdir, open, readFile } from 'node:fs/promises'
import { dirname, join, normalize as normalizeLocalPath } from 'node:path'
import { app } from 'electron'
import { z } from 'zod'
import { FOCUS_MAP_BOUNDARIES, FOCUS_MAP_FORMS, FOCUS_MAP_INFORMATION, focusMapPreferencesIssue } from '../shared/focus-map-preferences.js'
import { parseHostConfiguration, parseHostConfigurations, type HostConfigurationResult } from '@agentmux/host/host-configuration'
import { A2A_NOTIFICATION_IDS } from '../shared/a2a-preferences.js'
import { validateThemeConfigEdit } from './theme-config.js'
import { BUILT_IN_AGENT_PROVIDERS, defaultLocalHostLabel, durableWriteFile } from '@agentmux/core'
import { normalizeAgentContinuityPolicy } from '@agentmux/core/agent-session-recovery'
import { parseToolkitToolConfiguration, TOOLKIT_MAX_USER_TOOLS } from '@agentmux/core/control'
import { parseAgentDerivedActionsConfig, type AgentDerivedActionsConfig } from '@agentmux/core/agent-derived-actions'
import type { AppConfig, ComposerShortcut, CreateWorkspaceInput, TerminalThemeId, WorkspaceKind, WorkspaceRecord } from '../shared/contracts.js'
import { PROMPT_REACTION_ICONS, isPromptReactionCode } from '@agentmux/core/prompt-reaction'
import { COMPOSER_PROMPT_STATES } from '../shared/composer-shortcut-library.js'
import { workspaceLocationKey } from './workspace-location.js'
import {
  APP_APPEARANCE_IDS,
  APP_APPEARANCE_DEFAULT,
  APP_LINK_SCHEME_CHOICES,
  AGENT_AVATAR_BADGE_IDS,
  CONFIG_VERSION,
  EDITOR_FONT_SIZE_MIN,
  EDITOR_FONT_SIZE_MAX,
  PROJECT_RAIL_DENSITY_IDS,
  MESSAGE_TOOL_INITIAL_LAYOUT_IDS,
  MOTE_DIRECTORY_VIEW_IDS,
  TOPIC_DIRECTORY_INITIAL_VIEW_IDS,
  MOTE_DIRECTORY_AVATAR_SIZE_MIN,
  MOTE_DIRECTORY_AVATAR_SIZE_MAX,
  SCRATCH_WORKSPACE_ID,
  SCRATCH_WORKSPACE_NAME,
  TERMINAL_THEME_IDS,
  WORKSPACE_KINDS,
  clampTerminalFontSize
} from '../shared/contracts.js'
import { DEFAULT_NOTIFICATION_MODE_ID, NOTIFICATION_TIERS } from '../shared/notification-presentation.js'
import { PERFORMANCE_STATUS_BAR_IDS, PERFORMANCE_STATUS_METRICS, TOOLKIT_ICON_IDS } from '../shared/toolkit-preferences.js'
import { INITIAL_TOOLKIT_PACKAGES } from '../../resources/toolkit/initial-packages.js'
import { bootstrapToolkitPackages } from './toolkit-package-bootstrap.js'
import { USER_PROFILE_NAME_LIMIT, USER_PROFILE_ABOUT_LIMIT, USER_PROFILE_AVATAR_LIMIT, validProfileAvatar } from '@agentmux/host/mote-model'
import { FOCUS_RECENT_ACTIVITY_HOURS, FOCUS_TOPIC_PRESENTATIONS, FOCUS_AGENT_PIN_MODES, FOCUS_REPLY_LINES, FOCUS_PREVIEW_TRIGGERS, FOCUS_RECENT_INPUTS, FOCUS_MAP_MOTION, FOCUS_SELECTION_FILL_PERCENT, FOCUS_SELECTION_BORDER_PERCENT, FOCUS_SELECTION_ACCENTS } from '../shared/focus-preferences.js'
import { NOTE_CONTENT_WIDTHS, validNoteFontSize } from '../shared/notes-preferences.js'
import { MARKDOWN_READING_TYPEFACES, MARKDOWN_READING_WIDTHS, validMarkdownReadingFontSize } from '../shared/markdown-preferences.js'
import { GOALS_VIEW_IDS, GOAL_WORKFLOW_TEMPLATE_IDS, isGoalFreshnessPreferences, isGoalLoopDefaults, isGoalWorkflowAddressPart, type GoalFreshnessPreferences, type GoalLoopDefaults } from '@agentmux/host/goals-preferences'
import { validateAutomationPreferences } from '../shared/automation-preferences.js'
import { BROWSER_START_PAGE_TITLE_LIMIT, BROWSER_START_PAGE_SUBTITLE_LIMIT, validBrowserStartPageText, validBrowserStartPageImage, validBrowserStartPageHistoryLimit } from '../shared/browser-start-page.js'
import { BROWSER_AGENT_CONTROL_LIMITS as EFFECT_LIMITS, BROWSER_AGENT_GLOW_BLENDS, BROWSER_AGENT_GLOW_ANIMATIONS, validBrowserAgentGlowColor } from '../shared/browser-agent-control.js'

export const toolkitToolSchema = z.unknown().transform((value, context) => {
  try {
    const definition = parseToolkitToolConfiguration(value)
    const issue = !definition.workspacePath.startsWith('/')
      ? { path: ['workspacePath'], message: 'Working directory must be an absolute local path.' }
      : 'kind' in definition ? !definition.packagePath.startsWith('/')
        ? { path: ['packagePath'], message: 'Package directory must be an absolute local path.' } : null
        : !TOOLKIT_ICON_IDS.includes(definition.icon as typeof TOOLKIT_ICON_IDS[number])
          ? { path: ['icon'], message: 'Choose an available tool icon.' } : null
    if (issue) {
      context.addIssue({ code: 'custom', ...issue })
      return z.NEVER
    }
    return definition
  } catch {
    context.addIssue({ code: 'custom', message: 'Invalid tool definition or budget.' })
    return z.NEVER
  }
})

function hostConfigurationSchema<T>(parse: (value: unknown) => HostConfigurationResult<T>) {
  return z.unknown().transform((value, context): T => {
    const result = parse(value)
    if (result.success) return result.data
    for (const issue of result.issues) context.addIssue(issue)
    return z.NEVER
  })
}
export const hostSchema = hostConfigurationSchema(parseHostConfiguration)
const hostsSchema = hostConfigurationSchema(parseHostConfigurations)

const providerIds = new Set(BUILT_IN_AGENT_PROVIDERS.map((provider) => provider.id))
export const executorIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)

// Zod's record parser omits __proto__. Validate own entries, then define every key safely.
function ownKeyRecordSchema(valueSchema: z.ZodType<string>, message: string) {
  return z.unknown().transform((value, context) => {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
      context.addIssue({ code: z.ZodIssueCode.custom, message })
      return z.NEVER
    }
    return Object.entries(value)
  }).pipe(z.array(z.tuple([z.string(), valueSchema]))).transform((entries) => Object.fromEntries(entries))
}
const meshMapLocationsSchema = ownKeyRecordSchema(
  z.string().refine(value => Boolean(readMeshLocation(value)), 'Use latitude, longitude in decimal degrees.'),
  'Expected device locations.'
)
const environmentSchema = ownKeyRecordSchema(z.string(), 'Environment must be an object of string values')

export const executorSchema = z
  .object({
    label: z.string().min(1),
    providerId: z.string().min(1),
    command: z.string().min(1),
    args: z.array(z.string()),
    env: environmentSchema,
    injectAgentMuxGuide: z.boolean(),
    terminalOnly: z.literal(true).optional(),
    avatar: z.object({
      tint: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
      badge: z.enum(AGENT_AVATAR_BADGE_IDS).optional()
    }).strict().optional()
  })
  .strict()

const workspaceSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    hostId: z.string().min(1),
    path: z.string().min(1),
    kind: z.enum(WORKSPACE_KINDS),
    repoPath: z.string().min(1).optional(),
    branch: z.string().min(1).optional(),
    folderIdentity: z.object({
      volume: z.tuple([z.number().int().min(-2147483648).max(2147483647), z.number().int().min(-2147483648).max(2147483647)]),
      inode: z.string().regex(/^\d{1,20}$/u),
      birthTime: z.string().regex(/^-?\d{1,20}\.\d{9}$/u)
    }).strict().optional(),
    closeout: z.object({ targetWorkspaceId: z.string().min(1), operationId: z.string().min(1),
      cleanup: z.literal('pending'), reason: z.string().min(1),
      retention: z.enum(['uncommitted-changes', 'git-failed', 'record-not-withdrawn']).optional() }).strict().optional()
  })
  .strict()

// Registration accepts a blank optional name: Main derives the final nonempty name after parsing.
export const createWorkspaceInputSchema = workspaceSchema.pick({ hostId: true, path: true })
  .extend({ name: z.string().optional(), expectedHost: hostSchema.optional() }).strict()
// Zod includes explicit undefined for optional fields; JSON and the shared contract omit them.
type ParsedWorkspaceInput = {
  [Key in keyof z.infer<typeof createWorkspaceInputSchema>]: Exclude<z.infer<typeof createWorkspaceInputSchema>[Key], undefined>
}
const _workspaceInputMatchesContract: [
  ParsedWorkspaceInput extends CreateWorkspaceInput ? true : never,
  CreateWorkspaceInput extends ParsedWorkspaceInput ? true : never
] = [true, true]
void _workspaceInputMatchesContract

const notificationModeIds = NOTIFICATION_TIERS.map((tier) => tier.id) as [string, ...string[]]

// Named rather than inlined below because the retirement path validates each of these on its own, to
// carry a still-valid user preference across a version bump. Two definitions of the same shape would
// drift, and the drift would be silent: the config would parse while the carry-over dropped the field.
//
// `terminalFontSize` is optional (absent means the default, so a config predating the field parses
// unchanged — no version bump) and clamped through the contract's single clamp function. The clamp
// lives HERE, on the persistence boundary every write and load crosses, so an out-of-range value —
// a hand-edited `900`, a stale `0` — is corrected to the boundary before it can reach disk or the
// renderer. `.transform` runs after `z.number()` accepts the value, so a non-number still fails the
// field (and the preference falls back to default) rather than being coerced.
const appearanceSchema = z.object({
  conversationDetailLevel: z.unknown().optional(),
  conversationShowSendReceipts: z.unknown().optional(),
  conversationConfirmedSendReceipt: z.unknown().optional(),
  appIcon: z.enum(APP_ICON_IDS).optional(),
  channelHeaderVisibility: z.record(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u), z.boolean()).optional(),
  themeId: z.string().optional(),
  // Retain every literal authored key, including unsupported names. Zod's record parser omits __proto__.
  customThemes: z.custom<Record<string, unknown>>(value => value !== null && typeof value === 'object' &&
    !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)).optional(),
  spaceObjectIcons: z.record(z.string(), z.unknown()).optional(),
  spaceObjectIconRevisions: z.record(z.string(), z.unknown()).optional(),
  agentAvatars: z.record(z.string().min(1), z.object({
    tint: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
    badge: z.enum(AGENT_AVATAR_BADGE_IDS).optional()
  }).strict()).optional(),
  appAppearance: z.enum(APP_APPEARANCE_IDS).optional(),
  terminalTheme: z.enum(TERMINAL_THEME_IDS),
  editorFontSize: z.number().int().min(EDITOR_FONT_SIZE_MIN).max(EDITOR_FONT_SIZE_MAX).optional(),
  terminalFontSize: z
    .number()
    .optional()
    .transform((value) => (value === undefined ? undefined : clampTerminalFontSize(value)))
}).strict()
const browserSchema = z.object({
  newPagePlacement: z.object({
    space: z.enum(BROWSER_NEW_PAGE_DESTINATIONS).optional(),
    focus: z.enum(BROWSER_NEW_PAGE_DESTINATIONS).optional(),
    survey: z.enum(BROWSER_NEW_PAGE_DESTINATIONS).optional()
  }).strict().optional(),
  surveyThumbnails: z.object({
    height: z.number().int().min(SURVEY_THUMBNAIL_HEIGHT.min).max(SURVEY_THUMBNAIL_HEIGHT.max).optional(),
    maxColumns: z.number().int().min(SURVEY_THUMBNAIL_COLUMNS.min).max(SURVEY_THUMBNAIL_COLUMNS.max).optional()
  }).strict().optional(),
  surveyBrowsing: z.object({
    reuseOpenPages: z.boolean().optional(),
    pageGrouping: z.enum(SURVEY_PAGE_GROUPINGS).optional(),
    groupGapMinutes: z.number().int().min(SURVEY_GROUP_GAP_MINUTES.min).max(SURVEY_GROUP_GAP_MINUTES.max).optional()
  }).strict().optional(),
  agentControl: z.object({
    showCursor: z.boolean().optional(),
    showCursorLabel: z.boolean().optional(),
    showDiscussion: z.boolean().optional(),
    pointerTween: z.boolean().optional(),
    pointerDurationMs: z.number().int().min(EFFECT_LIMITS.pointerDurationMs.min).max(EFFECT_LIMITS.pointerDurationMs.max).optional(),
    clickRipple: z.boolean().optional(),
    clickDurationMs: z.number().int().min(EFFECT_LIMITS.clickDurationMs.min).max(EFFECT_LIMITS.clickDurationMs.max).optional(),
    clickRadius: z.number().int().min(EFFECT_LIMITS.clickRadius.min).max(EFFECT_LIMITS.clickRadius.max).optional(),
    glowEnabled: z.boolean().optional(),
    glowColor: z.string().refine(validBrowserAgentGlowColor).optional(),
    glowBlend: z.enum(BROWSER_AGENT_GLOW_BLENDS).optional(),
    glowAnimation: z.enum(BROWSER_AGENT_GLOW_ANIMATIONS).optional(),
    glowWidth: z.number().int().min(EFFECT_LIMITS.glowWidth.min).max(EFFECT_LIMITS.glowWidth.max).optional(),
    glowSoftness: z.number().int().min(EFFECT_LIMITS.glowSoftness.min).max(EFFECT_LIMITS.glowSoftness.max).optional(),
    glowOpacity: z.number().min(EFFECT_LIMITS.glowOpacity.min).max(EFFECT_LIMITS.glowOpacity.max).optional(),
    glowDurationMs: z.number().int().min(EFFECT_LIMITS.glowDurationMs.min).max(EFFECT_LIMITS.glowDurationMs.max).optional()
  }).strict().optional(),
  startPage: z.object({
    title: z.string().refine(value => validBrowserStartPageText(value, BROWSER_START_PAGE_TITLE_LIMIT)).optional(),
    subtitle: z.string().refine(value => validBrowserStartPageText(value, BROWSER_START_PAGE_SUBTITLE_LIMIT)).optional(),
    icon: z.string().refine(validBrowserStartPageImage).optional(),
    backgroundImage: z.string().refine(validBrowserStartPageImage).optional(),
    showHistory: z.boolean().optional(),
    historyLimit: z.number().refine(validBrowserStartPageHistoryLimit).optional(),
    interactiveBackground: z.boolean().optional()
  }).strict().optional(),
  /**
   * Agent 驱动页面的总授权位。默认关。
   *
   * 为什么是**一个布尔**而不是分级：分级最终会变成一堆没人看得懂的勾选框，而每一档都要永远解释
   * 「这档到底准我做什么」。开了就是全套页面能力可用——不要顺手加只读模式、白名单域名或第二档。
   *
   * 为什么 `.optional()`：既有磁盘上的 config 没有这个字段，schema 里写成必需会让它们**整块**
   * 判失败（见 :328 那段——一个损坏的 browser 不该连累别的节）。缺省由 `withBrowserAutomationDefault`
   * 补齐成具体的 `false` 并落盘一次，此后每次读到的都是确定值。这是仓内既有的默认补齐模式
   * （同 :284 withNotificationDefault），不是 migration。
   */
  agentAutomation: z.boolean().optional(),
  automaticMemoryRelease: z.boolean().optional(),
  /** An https address a person chose to check where a Profile's route reaches; absent means no check is offered. */
  exitCheckUrl: z.string().max(BROWSER_PROFILE_EXIT_CHECK_URL_LIMIT).optional(),
  /**
   * 用户对每个 scheme 记住的答案。`.optional()` 同 `agentAutomation`（既有磁盘 config 没有这个字段，
   * 写成必需会让 browser 整块判失败）——但这一个**不**回填：空对象与缺席语义完全一样（都是「一个
   * 都没记过」），补一次盘只是白写。逐 own key 校验值域，别的字符串一律判失败。
   */
  appLinkSchemes: ownKeyRecordSchema(z.enum(APP_LINK_SCHEME_CHOICES), 'App-link choices must be an object').optional(),
  toolbar: z.object({
    selectElement: z.boolean(),
    screenshot: z.boolean(),
    devTools: z.boolean(),
    viewport: z.boolean(),
    // 这一项比另外五个晚到,而 CONFIG_VERSION 仍是 9 —— 磁盘上已经存在写于它之前的 v9 配置
    // (本机 dev.agentmux.desktop 那份就是:toolbar 只有五个键)。v9 不小于 CONFIG_VERSION,
    // 走不到 retiredConfigReplacement 那条退休路径,直接进 configSchema.parse;写成必需就抛
    // invalid_type,而这里抛出去等于 get() 抛、应用起不来。`.default(true)` 让缺席读成「开着」,
    // 与 DEFAULT_CONFIG 同值,也与另外五个既有项的表现一致。
    saveBookmark: z.boolean().default(true),
    more: z.boolean()
  }).strict()
}).strict()
// `sound` is optional for the same reason `notifications` itself is: a config written before the field
// existed must still parse. It is NOT back-filled the way `mode` is — see withNotificationDefault.
const notificationsSchema = z
  .object({ mode: z.enum(notificationModeIds), sound: z.boolean().optional() })
  .strict()

/**
 * 一条本地 prompt。`keyword` 与 `body` 非空是承重的：空 keyword 既补全不了也识别不了裸词，空 body
 * 替换进去等于把草稿清空——两者都是「这条 prompt 什么都不做」，存下来只会让用户以为它在工作。
 *
 * `providerId` 只校验成非空字符串而不是枚举：`AgentProviderId` 是开放并集
 * （`BuiltInAgentProviderId | (string & {})`），用户可以配置自己的 Executor，把它钉成内置那 13 个
 * 会让绑定到自定义 Provider 的 prompt 整条判失败。
 */
export const composerShortcutSchema = z
  .object({
    id: z.string().min(1),
    keyword: z.string().min(1),
    label: z.string().min(1),
    body: z.string().min(1),
    providerId: z.string().min(1).optional(),
    states: z.array(z.enum(COMPOSER_PROMPT_STATES)).optional(),
    reactionIcon: z.enum(PROMPT_REACTION_ICONS).optional()
  })
  .strict()

/** Core owns the derived action rules; persistence reuses them instead of a second schema. */
export const agentDerivedActionsSchema = z.custom<AgentDerivedActionsConfig>(value => {
  try { parseAgentDerivedActionsConfig(value); return true } catch { return false }
}, 'Derived actions are invalid.').transform(value => parseAgentDerivedActionsConfig(value))

export const goalsCommonActionsSchema = z.custom<import('@agentmux/core').GoalsCommonActionsConfig>(value => { try { parseGoalsCommonActions(value); return true } catch { return false } }, 'Common action references are invalid.').transform(value => parseGoalsCommonActions(value))

/**
 * 可改可删的默认 prompt。一份定义两处用：`configSchema` 在**键缺席**时回填它，`DEFAULT_CONFIG`
 * 拿它当初始值。写成两份字面量会漂——而漂的时候没有症状：全新配置一套、旧配置另一套。
 *
 * keyword 刻意不带 `/`：同一个字段既作 `/` 候选的补全词，也作正文里的裸词识别，带上前缀就只能
 * 服务前一处。取用处一律 `structuredClone`，免得某个消费者就地改了它波及另一处。
 */
const DEFAULT_COMPOSER_SHORTCUTS: ComposerShortcut[] = [
  {
    id: 'review-changes',
    keyword: 'review-changes',
    label: 'Review changes',
    body: getAmuxProtocolTemplate('composer-task', 'review')
  },
  {
    id: 'summarize-progress',
    keyword: 'summarize-progress',
    label: 'Summarize progress',
    body: getAmuxProtocolTemplate('composer-task', 'summarize')
  }
]

const focusMapLevelSchema = z.object({ form: z.enum(FOCUS_MAP_FORMS), information: z.enum(FOCUS_MAP_INFORMATION), from: z.number(), to: z.number() }).strict()
const focusMapSchema = z.object({ boundary: z.enum(FOCUS_MAP_BOUNDARIES), levels: z.array(focusMapLevelSchema).min(2).max(4) }).strict().superRefine((value, context) => {
  const issue = focusMapPreferencesIssue(value)
  if (issue) context.addIssue({ code: 'custom', message: issue })
})

const configSchema = z
  .object({
    version: z.literal(CONFIG_VERSION),
    hosts: hostsSchema,
    meshMapLocations: meshMapLocationsSchema.optional(),
    meshNetworkMapLocations: meshMapLocationsSchema.optional(),
    executors: z.record(executorIdSchema, executorSchema),
    workspaces: z.array(workspaceSchema),
    appearance: appearanceSchema,
    browser: browserSchema,
    focus: z.object({ recentActivityHours: z.number().refine(value => (FOCUS_RECENT_ACTIVITY_HOURS as readonly number[]).includes(value)), topicPresentation: z.enum(FOCUS_TOPIC_PRESENTATIONS).optional(), defaultAgentPinMode: z.enum(FOCUS_AGENT_PIN_MODES).optional(), linkDestination: z.enum(['region', 'tab']).optional(), replyLines: z.number().refine(value => (FOCUS_REPLY_LINES as readonly number[]).includes(value)).optional(), previewTrigger: z.enum(FOCUS_PREVIEW_TRIGGERS).optional(), recentInputs: z.number().refine(value => (FOCUS_RECENT_INPUTS as readonly number[]).includes(value)).optional(), mapMotion: z.enum(FOCUS_MAP_MOTION).optional(), selectionFillPercent: z.number().int().min(FOCUS_SELECTION_FILL_PERCENT.min).max(FOCUS_SELECTION_FILL_PERCENT.max).optional(), selectionBorderPercent: z.number().int().min(FOCUS_SELECTION_BORDER_PERCENT.min).max(FOCUS_SELECTION_BORDER_PERCENT.max).optional(), selectionAccent: z.enum(FOCUS_SELECTION_ACCENTS).optional(), map: focusMapSchema.optional(), zonePresentations: z.custom<import('../shared/focus-zone-presentation').FocusZonePresentation[]>(value => { try { parseFocusZonePresentations(value); return true } catch { return false } }, 'Invalid Focus Zone presentations').optional(), projects: z.custom<import('../shared/focus-project-preferences').FocusProjectPreference[]>(value => { try { parseFocusProjects(value); return true } catch { return false } }, 'Invalid Focus project preferences').optional() }).strict().optional(),
    notes: z.object({ fontSize: z.number().refine(validNoteFontSize).optional(), contentWidth: z.enum(NOTE_CONTENT_WIDTHS).optional(),
      autoConfirmMoves: z.boolean().optional(),
      recoveryRoots: z.array(z.object({ libraryId: z.string().min(1), hostId: z.string().min(1), workspaceId: z.string().min(1), workspacePath: z.string().min(1) }).strict()).optional()
    }).strict().optional(),
    markdown: z.object({ readingWidth: z.enum(MARKDOWN_READING_WIDTHS).optional(), readingTypeface: z.enum(MARKDOWN_READING_TYPEFACES).optional(),
      readingFontSize: z.number().refine(validMarkdownReadingFontSize).optional() }).strict().optional(),
    goals: z.object({
      defaultView: z.enum(GOALS_VIEW_IDS).optional(), showFinished: z.boolean().optional(), requesterAsSupervisor: z.boolean().optional(),
      freshness: z.custom<GoalFreshnessPreferences>(isGoalFreshnessPreferences, 'Invalid Goal freshness thresholds').optional(),
      loop: z.custom<GoalLoopDefaults>(isGoalLoopDefaults, 'Invalid Goal Loop defaults').optional(),
      workflow: z.object({
        template: z.enum(GOAL_WORKFLOW_TEMPLATE_IDS).optional(),
        reviewerHostId: z.string().refine(isGoalWorkflowAddressPart).optional(),
        reviewerRuntimeId: z.string().refine(value => value === '' || isGoalWorkflowAddressPart(value)).optional(),
        reviewerSessionId: z.string().refine(value => value === '' || isGoalWorkflowAddressPart(value)).optional(),
        maxConcurrent: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
        maxAttempts: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional()
      }).strict().refine(value => Boolean(value.reviewerRuntimeId) === Boolean(value.reviewerSessionId), 'Set both reviewer Runtime and Session, or clear both').optional()
    }).strict().optional(),
    continuity: z.object({
      activeRecovery: z.enum(['automatic', 'manual']).optional(),
      activeRecoveryDelayMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      confirmedIdleWindowMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      resumeAfterExit: z.boolean().optional(),
      activeInterruptionFallback: z.boolean().optional(),
      recheckIntervalMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      recheckMaxAttempts: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      retryInitialDelayMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      retryMaxDelayMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      retryMaxAttempts: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      reminderMode: z.enum(['off', 'default', 'default-plus-custom']).optional().describe('Retained historical recovery input; not an editable setting'),
      reminderAppend: z.string().optional().describe('Retained historical recovery input; not an editable setting'),
      continuationEnabled: z.boolean().optional(),
      continuationPrompt: z.string().optional().describe('Retained historical recovery input; not an editable setting')
    }).strict().optional().superRefine((authored, context) => {
      try { normalizeAgentContinuityPolicy(authored as AppConfig['continuity']) }
      catch { context.addIssue({ code: 'custom', message: 'Invalid continuity policy. The maximum retry base delay must be at least the initial retry base delay.' }) }
    }),
    automation: z.object({
      progressIntervalMs: z.number().int().min(60_000).max(Number.MAX_SAFE_INTEGER).optional(),
      progressPrompt: z.string().optional(),
      calendarTimezone: z.string().optional(),
      checkInSilenceMs: z.number().optional(),
      checkInMinIntervalMs: z.number().optional(),
      checkInDailyBudget: z.number().optional(),
      checkInQuietStart: z.string().optional(),
      checkInQuietEnd: z.string().optional()
    }).strict().optional().superRefine((value, context) => {
      try { validateAutomationPreferences(value as AppConfig['automation']) }
      catch (error) { context.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'Invalid automation defaults.' }) }
    }),
    // Preserve authored historical data; this retired preference has no loading effect.
    startup: z.object({ skipAgentAvailabilityCheckWait: z.boolean().optional().describe('Retained historical preference; not an editable setting') }).strict().optional(),
    profile: z.object({
      displayName: z.string().max(USER_PROFILE_NAME_LIMIT).refine(value => !/[\r\n\x00-\x1f]/.test(value)),
      about: z.string().max(USER_PROFILE_ABOUT_LIMIT),
      avatar: z.string().max(USER_PROFILE_AVATAR_LIMIT).refine(validProfileAvatar),
      shareWithAgents: z.boolean()
    }).strict().optional(),
    toolkit: z.object({
      performance: z.object({
        enabled: z.boolean().optional(),
        statusBar: z.enum(PERFORMANCE_STATUS_BAR_IDS).optional(),
        statusMetrics: z.object(Object.fromEntries(PERFORMANCE_STATUS_METRICS.map(({ id }) => [id, z.boolean().optional()]))).strict().optional(),
        networkInterface: z.string().max(64).regex(/^[a-zA-Z0-9_.:-]*$/u).optional()
      }).strict().optional(),
      mobileConnection: z.object({ enabled: z.boolean().optional(), statusBar: z.enum(PERFORMANCE_STATUS_BAR_IDS).optional(), showActiveDevices: z.boolean().optional() }).strict().optional(),
      agentObservation: z.object({ enabled: z.boolean() }).strict().optional(),
      tools: z.array(toolkitToolSchema).max(TOOLKIT_MAX_USER_TOOLS).superRefine((tools, context) => {
        if (new Set(tools.map(tool => tool.id)).size !== tools.length) context.addIssue({ code: 'custom', message: 'Tool identities must be unique.' })
      }).optional()
    }).strict().optional(),
    // Optional: a config written before this field existed is still valid, and `get()` back-fills the
    // explicit default. The mode is validated against the one tier table so an unknown id is rejected
    // rather than silently meaning "off".
    notifications: notificationsSchema.optional(),
    a2a: z.object({ notifications: z.enum(A2A_NOTIFICATION_IDS).optional() }).strict().optional(),
    // 缺席读成默认那两条，**显式 `[]` 读成空**。这两件事必须分开，而它们只差一个键的有无：
    //   - 缺席 = 这份配置写于本字段存在之前（本机那份 v9 就是：一个 composerShortcuts 键都没有）。
    //     此时给空列表，用户永远看不到任何 prompt，也不会有识别词——功能像根本没做。
    //   - `[]` = 用户把默认那两条都删了。此时回填等于把他删掉的东西塞回去。
    // 所以判据是 `.default(...)` 而不是 `.optional()`：zod 的 default 只在**键缺席**时生效，
    // 显式 `[]` 原样通过。这条路与同文件 `toolbar.saveBookmark` 完全同形——那一项也比
    // CONFIG_VERSION=9 晚到，磁盘上已有写于它之前的 v9 配置，也是用 `.default()` 收口的。
    // 版本号因此不必 +1（+1 会走 retiredConfigReplacement 那条退休路径，代价大得多）。
    composerShortcuts: z.array(composerShortcutSchema).default(() => structuredClone(DEFAULT_COMPOSER_SHORTCUTS)),
    goalsCommonActions: goalsCommonActionsSchema.optional(),
    // Absence means no custom actions and every official action visible; never backfilled.
    agentDerivedActions: agentDerivedActionsSchema.optional(),
    // 用户就地选的 Project Rail 密度档。`.optional()` 同 `appLinkSchemes`（后加字段，既有磁盘 config
    // 没有它，写成必需会让整块判失败）——且同样**不回填**：缺席即默认档，读处一律 `?? 'default'`，
    // 不补盘。成员来自 import 进来的元组（schema-enum-ssot.test.ts），未知字符串一律判失败。
    projectRailDensity: z.enum(PROJECT_RAIL_DENSITY_IDS).optional(),
    gitHistoryShowTime: z.boolean().optional(),
    moteDirectoryView: z.enum(MOTE_DIRECTORY_VIEW_IDS).optional(),
    promotion: z.object({ enabled: z.boolean() }).strict().optional(),
    topicDirectoryInitialView: z.enum(TOPIC_DIRECTORY_INITIAL_VIEW_IDS).optional(),
    moteDirectoryAvatarSize: z.number().int().min(MOTE_DIRECTORY_AVATAR_SIZE_MIN).max(MOTE_DIRECTORY_AVATAR_SIZE_MAX).optional(),
    // 复制路径给绝对地址还是缩写 `~`。`.optional()` 同 `appLinkSchemes`（后加字段，既有磁盘 config
    // 没有它，写成必需会让整块判失败）——且**不回填**：缺席与默认（缩写）同义，补盘只是白写；读处
    // 一律 `=== true` 判绝对档，落盘只在用户勾了绝对路径时发生。
    copyPathsAsAbsolute: z.boolean().optional(),
    messageToolInitialLayout: z.enum(MESSAGE_TOOL_INITIAL_LAYOUT_IDS).optional(),
    messageToolCompletion: z.object({ command: z.string().nullable(), skill: z.string().nullable(), reference: z.string().nullable(), keywords: z.boolean() }).strict().superRefine((value, context) => {
      const error = validateComposerInputConfig(value)
      if (error) context.addIssue({ code: 'custom', message: error })
    }).optional()
  })
  .strict()
  .superRefine((config, context) => {
    for (const [index, prompt] of (config.composerShortcuts ?? []).entries()) {
      if (prompt.reactionIcon && !isPromptReactionCode(prompt.keyword)) context.addIssue({
        code: 'custom', path: ['composerShortcuts', index, 'keyword'],
        message: 'Quick reply codes must start with a lowercase letter and contain up to 48 lowercase letters, digits or hyphens.'
      })
    }
    const hostIds = new Set(config.hosts.map((host) => host.id))
    for (const [executorId, executor] of Object.entries(config.executors)) {
      if (!providerIds.has(executor.providerId)) {
        context.addIssue({
          code: 'custom',
          path: ['executors', executorId, 'providerId'],
          message: `Unknown Agent Provider: ${executor.providerId}`
        })
      }
    }
    const workspaceIds = new Set<string>()
    const workspaceLocations = new Set<string>()
    for (const [index, workspace] of config.workspaces.entries()) {
      if (workspaceIds.has(workspace.id)) {
        context.addIssue({
          code: 'custom',
          path: ['workspaces', index, 'id'],
          message: `Workspace id must be unique: ${workspace.id}`
        })
      }
      workspaceIds.add(workspace.id)
      if (!hostIds.has(workspace.hostId)) {
        context.addIssue({
          code: 'custom',
          path: ['workspaces', index, 'hostId'],
          message: `Unknown workspace host: ${workspace.hostId}`
        })
        continue
      }
      // THE single definition of "same location" — the same function every write path checks before it
      // appends, so the caller's dedup and this invariant can never disagree. The message's path is
      // sliced back out of the key rather than normalized a second time.
      const location = workspaceLocationKey(workspace.hostId, workspace.path)
      if (workspaceLocations.has(location)) {
        context.addIssue({
          code: 'custom',
          path: ['workspaces', index, 'path'],
          message: `Workspace path must be unique on ${workspace.hostId}: ${location.slice(workspace.hostId.length + 1)}`
        })
      }
      workspaceLocations.add(location)
    }
  })

/**
 * The schema's two enum fields must stay exactly their union types — the guard that keeps
 * `workspaceSchema.kind` and `appearanceSchema.terminalTheme` from being re-spelled as hand-listed
 * `z.enum([...])` again.
 *
 * WHY THIS PROOF, NOT JUST THE `z.enum(TUPLE)` DERIVATION: the schema output is consumed through an
 * `as AppConfig` cast (`configSchema.parse(...) as AppConfig` at the three parse sites), and that cast
 * severs any structural check between the parsed value and `AppConfig`. So "the schema happens to infer
 * the right type" is not enough on its own — nothing downstream would notice if it stopped. This proof
 * re-establishes the link at the schema itself, in `src/` (compiled by `tsconfig.json`, so it is
 * load-bearing — a `test/**` assertion here would be dead code: `tsconfig.test.json` has hundreds of
 * pre-existing errors). Each `z.infer` extracts what the schema actually validates; each conditional is
 * `true` only when its containment holds and `never` otherwise, and `never` is not assignable to a
 * `true` slot. Revert either field to a hand-listed `z.enum([...])` that omits a member and the ⊇ half
 * for that field fails to type-check (verified: TS2322). Adding a member to a union while the schema
 * derives from the same tuple keeps this green by construction, which is the point — the schema can no
 * longer fall behind the union.
 */
const _schemaEnumsAreExactlyTheirUnions: [
  z.infer<typeof workspaceSchema>['kind'] extends WorkspaceKind ? true : never,
  WorkspaceKind extends z.infer<typeof workspaceSchema>['kind'] ? true : never,
  z.infer<typeof appearanceSchema>['terminalTheme'] extends TerminalThemeId ? true : never,
  TerminalThemeId extends z.infer<typeof appearanceSchema>['terminalTheme'] ? true : never
] = [true, true, true, true]
void _schemaEnumsAreExactlyTheirUnions

export const DEFAULT_CONFIG: AppConfig = {
  version: CONFIG_VERSION,
  hosts: [{ id: 'local', kind: 'local', label: defaultLocalHostLabel() }],
  executors: {
    codex: { label: 'Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true },
    claude: { label: 'Claude', providerId: 'claude', command: 'claude', args: [], env: {}, injectAgentMuxGuide: true },
    traex: { label: 'TraeX', providerId: 'traex', command: 'traex', args: [], env: {}, injectAgentMuxGuide: true },
    hermes: { label: 'Hermes', providerId: 'hermes', command: 'hermes', args: [], env: {}, injectAgentMuxGuide: true },
    pi: { label: 'Pi', providerId: 'pi', command: 'pi', args: [], env: {}, injectAgentMuxGuide: true },
    grok: { label: 'Grok', providerId: 'grok', command: 'grok', args: [], env: {}, injectAgentMuxGuide: true },
    gemini: { label: 'Gemini', providerId: 'gemini', command: 'gemini', args: [], env: {}, injectAgentMuxGuide: true },
    antigravity: { label: 'Antigravity', providerId: 'antigravity', command: 'agy', args: [], env: {}, injectAgentMuxGuide: true },
    cursor: { label: 'Cursor', providerId: 'cursor', command: 'cursor-agent', args: [], env: {}, injectAgentMuxGuide: true },
    // kimi / droid / copilot：Core 已把它们列为一等 built-in Provider（types.ts 的 BuiltInAgentProviderId、
    // agent-provider.ts 的 BUILT_IN_AGENT_PROVIDERS），但此前的默认表漏了它们，于是新建 Tab 界面（经
    // config.executors → configuredExecutors）根本不显示这三家。command/label 逐个取自各自 catalog 的
    // executable/label（SSOT，见 providers/{kimi,droid,copilot}.ts），三家都不需要特殊 args——它们的
    // buildArgs 只原样透传 args。
    //
    // 补这三家**必须连带 version 从 7 到 8**，否则修复只对全新安装生效：v7 的磁盘配置会走下面的
    // `configSchema.parse` 原样返回，而 `executors` 是无数量约束的 record，于是「只有 9 家」完全合法、
    // 一路通过校验，界面上照旧缺这三家。08-24 到 09-01 之间跑过 v7 构建的用户就落在这个窗口里。
    //
    // 不用「遍历内置 Provider，缺谁补谁」的回填，有两个不可调和的理由：
    //   1. 那是 fallback——一段长期驻留在 `get()` 里、专门伺候一类历史磁盘状态的代码。本仓对配置演进的
    //      既定答案是版本号 +1 然后重置（见测试 `resets retired config to current default without
    //      migration or fallback`），不是往读取路径上叠补丁。
    //   2. 它分不清两种缺席。「配置写在这三家存在之前」与「用户自己删掉了 kimi」在磁盘上长得一模一样，
    //      磁盘里没有任何信息能区分，于是回填会把用户删掉的项每次启动塞回来。这不是判据不够聪明，是
    //      信息不存在。
    kimi: { label: 'Kimi', providerId: 'kimi', command: 'kimi', args: [], env: {}, injectAgentMuxGuide: true },
    droid: { label: 'Droid', providerId: 'droid', command: 'droid', args: [], env: {}, injectAgentMuxGuide: true },
    copilot: { label: 'Copilot', providerId: 'copilot', command: 'copilot', args: [], env: {}, injectAgentMuxGuide: true },
    opencode: { label: 'OpenCode', providerId: 'opencode', command: 'opencode', args: [], env: {}, injectAgentMuxGuide: true },
    dsh: { label: 'DeepSeek Harness', providerId: 'dsh', command: 'dsh', args: [], env: {}, injectAgentMuxGuide: true },
    fx: { label: 'Vercel fx', providerId: 'fx', command: 'fx', args: [], env: {}, injectAgentMuxGuide: true },
    kiro: { label: 'Kiro CLI', providerId: 'kiro', command: 'kiro-cli', args: [], env: {}, injectAgentMuxGuide: true },
    omp: { label: 'Oh My Pi', providerId: 'omp', command: 'omp', args: [], env: {}, injectAgentMuxGuide: true }
  },
  workspaces: [],
  appearance: { appAppearance: APP_APPEARANCE_DEFAULT, terminalTheme: 'graphite' },
  browser: {
    agentAutomation: false,
    automaticMemoryRelease: true,
    toolbar: {
      selectElement: true,
      screenshot: true,
      devTools: true,
      viewport: true,
      saveBookmark: true,
      more: true
    }
  },
  notifications: { mode: DEFAULT_NOTIFICATION_MODE_ID },
  composerShortcuts: structuredClone(DEFAULT_COMPOSER_SHORTCUTS)
}

/**
 * Dedicated on-disk directory that backs the "no project" scratch workspace. A hidden
 * subdirectory of home keeps it out of the way (vs. exposing the whole home to the file
 * explorer) while giving terminals/agents a real, stable cwd.
 */
const SCRATCH_BACKING_PATH = process.env.AGENTMUX_DESKTOP_NEW_IDENTITY === '1'
  ? join(process.env.AGENTMUX_DESKTOP_USER_DATA!, 'scratch')
  : join(app.getPath('home'), '.agentmux', 'scratch')

function normalizedLocalPath(path: string): string {
  return normalizeLocalPath(join(path, '.'))
}

function scratchWorkspace(): WorkspaceRecord {
  return {
    id: SCRATCH_WORKSPACE_ID,
    name: SCRATCH_WORKSPACE_NAME,
    hostId: 'local',
    path: SCRATCH_BACKING_PATH,
    kind: 'folder'
  }
}

/**
 * Ensure the always-present scratch workspace is in the config. Guarded by both the
 * reserved id and the backing path so we never violate the unique-id / unique-path
 * refinements (e.g. if a user manually registered the same folder).
 */
function withScratchWorkspace(config: AppConfig): { config: AppConfig; added: boolean } {
  const scratchLocation = normalizedLocalPath(SCRATCH_BACKING_PATH)
  const present = config.workspaces.some(
    (workspace) =>
      workspace.id === SCRATCH_WORKSPACE_ID ||
      (workspace.hostId === 'local' && normalizedLocalPath(workspace.path) === scratchLocation)
  )
  if (present) return { config, added: false }
  return {
    config: { ...config, workspaces: [...config.workspaces, scratchWorkspace()] },
    added: true
  }
}

/**
 * Agent 浏览器自动化授权的 back-fill：缺席补成具体的 `false` 并落盘一次，此后每次读到的都是确定值。
 *
 * 为什么要落盘而不是在读处兜底成 `?? false`：授权位是安全判据，`undefined` 与 `false` 在读处等价
 * 只是**今天**如此——任何一个新读点写成 `!== false` 或 `?? true` 就静默放行了。让磁盘上是个具体的
 * `false`，判据就只有一种形状。与下面的通知默认补齐同族。
 *
 * `browser` 整节缺席时不补：那是另一件事（整节缺省由 DEFAULT_CONFIG 负责），这里只补自己这一位。
 */
function withBrowserAutomationDefault(config: AppConfig): { config: AppConfig; added: boolean } {
  if (!config.browser || config.browser.agentAutomation !== undefined) return { config, added: false }
  return {
    config: { ...config, browser: { ...config.browser, agentAutomation: false } },
    added: true
  }
}

/**
 * Back-fill the notification default for a config written before the field existed. Same pattern as the
 * scratch-workspace back-fill: fill an absent optional in `get()` and persist once, so every later read
 * sees a concrete default rather than `undefined` reaching the notifier. Present but unknown ids are
 * left for the schema to reject.
 *
 * `sound` is deliberately NOT back-filled alongside `mode`, and the difference is not an oversight.
 * `mode` has to be concrete on disk because its absence and its `off` stop are different facts that
 * must not be confused — filling it is how "never chose" stops looking like "chose off". `sound` has
 * only two values and its absence resolves to exactly one of them (`DEFAULT_NOTIFICATION_SOUND`), so
 * writing it would record a decision the user never made while changing nothing any reader sees. The
 * first save from the settings pane writes it explicitly; until then, absent and `false` are the same
 * answer.
 */
function withNotificationDefault(config: AppConfig): { config: AppConfig; added: boolean } {
  if (config.notifications) return { config, added: false }
  return {
    config: { ...config, notifications: { mode: DEFAULT_NOTIFICATION_MODE_ID } },
    added: true
  }
}

/**
 * A retired config's **carry-forward** half: everything whose presence on disk is unambiguous, which
 * no default table can reconstruct.
 *
 * This split is the whole point. A version bump used to `rm` the file and load `DEFAULT_CONFIG`,
 * whose `workspaces: []`, so **every project the user had registered was discarded** — twice in
 * production (7→8 and 8→9), because the reset fires on *any* older version, not on one specific
 * bump. Refreshing the stale half never required destroying the authored half; the two just
 * happened to share one file and one version gate.
 *
 * The dividing line is **not** "authored vs. derived" — that framing cost this function a second
 * round of the same bug. Every field here is authored: the user picks a theme, toggles a toolbar
 * button, creates an Executor. The line is whether **a record's absence from the current defaults
 * is ambiguous**:
 *
 *   - **Unambiguous, so carried.** `workspaces` and `hosts` carry a unique id and a unique path.
 *     A custom Executor id is minted as `<providerId>` or `<providerId>-N` (see the settings pane),
 *     so an id that is not a current built-in default cannot be a Provider the user deleted — it is
 *     one they created. Same for the three preference objects: they are single values that are
 *     always present, never a set whose members can go missing.
 *   - **Ambiguous, so reset.** An Executor keyed by a *built-in default id* is the one genuinely
 *     undecidable case, and it is the case the old comment was written about: "this config predates
 *     the Provider" and "the user deleted this Provider" look identical on disk, so carrying it
 *     forward would resurrect deletions while resetting it restores a Provider the bump exists to
 *     add. Resetting the built-in slice is what makes a bump able to do its job (v7 held nine
 *     Providers; three more had to appear).
 *
 * `hosts` travels with `workspaces` because every workspace names one (`hostId`), and the schema's
 * refinement rejects a workspace whose host is absent: dropping hosts while keeping workspaces
 * would produce a config that cannot be parsed back.
 *
 * **Salvage is per record, never per file.** Parsing all workspaces as one object would resurrect
 * the very bug being fixed: the next bump that changes the workspace shape (a new required field,
 * a renamed one) makes the whole array fail, and every project vanishes again — silently, because
 * an empty carry-over is indistinguishable from "the user had no projects". Each record is judged
 * on its own, so one damaged entry costs one project instead of all of them. The preference objects
 * are judged the same way, each against its own sub-schema: a damaged `browser` must not cost the
 * user their theme.
 *
 * `found` vs. the returned length is the caller's evidence for the case salvage cannot cover: a
 * shape change that invalidates *every* record. There is no way to carry a record forward that the
 * current schema would reject — `save()` would refuse the result — so that case must be loud
 * rather than quiet. `strandedByDamagedHost` is the same evidence for the *partial* case, and it is
 * reported separately because those workspaces are intact and were dropped for a reason outside
 * themselves: the difference between "we cannot read this project" and "we can read it fine but its
 * host record is unreadable" is what tells the user which one byte to fix. Both are read by
 * `retiredConfigReplacement`.
 */
export function authoredConfigCarryOver(raw: unknown): {
  hosts: AppConfig['hosts']
  meshMapLocations: AppConfig['meshMapLocations']
  meshNetworkMapLocations: AppConfig['meshNetworkMapLocations']
  workspaces: WorkspaceRecord[]
  executors: AppConfig['executors']
  appearance: AppConfig['appearance'] | undefined
  browser: AppConfig['browser'] | undefined
  notifications: AppConfig['notifications'] | undefined
  composerShortcuts: AppConfig['composerShortcuts'] | undefined
  goalsCommonActions: AppConfig['goalsCommonActions'] | undefined
  agentDerivedActions: AppConfig['agentDerivedActions'] | undefined
  found: number
  strandedByDamagedHost: Array<{ hostId: string; workspaceIds: string[] }>
  /**
   * Whether the `hosts` **container** was unreadable — not whether individual entries were.
   *
   * The distinction is the whole point, and getting it wrong made two different existing guards fire
   * on each other's cases. A single damaged host entry is already reported precisely by
   * `strandedByDamagedHost`, which can name the host and its projects. A damaged *container* names
   * nothing: every id vanishes at once, and the local fallback then hides it, because projects on
   * `local` still resolve and this result's `hosts` is non-empty thanks to the restored default. So
   * the container case needs its own signal, and the per-entry case must not raise it.
   */
  hostsUnreadable: boolean
  /**
   * Whether the `executors` container itself was unreadable — not whether individual entries were.
   *
   * A single Executor dropped because its Provider is gone is deliberate per-record salvage (see the
   * Provider-existence filter below), so counting entries would conflate the two. But a container
   * written as an array or a primitive costs the user *every* Executor they built, and the result
   * still looks healthy because the built-in defaults are spread in underneath.
   */
  executorsUnreadable: boolean

  /**
   * How many Executors the user minted, and how many of those the record schema could still read.
   *
   * Two numbers rather than one because the interesting loss is per-record and total: a container
   * that is a healthy record, holding entries that are all objects, every one of which the current
   * `.strict()` schema rejects at once. `executorsUnreadable` cannot see it (the container is fine)
   * and neither can any surviving-count (there are no survivors to compare against a total).
   *
   * Counted *before* the Provider-existence filter, so an Executor dropped because this build
   * retired its Provider stays silent salvage — that loss is forced by the data and is not ours.
   */
  authoredExecutorsFound: number
  authoredExecutorsReadable: number

  /**
   * The same pair for hosts, excluding `local` on both sides: it is in the defaults, so a damaged
   * local record is repaired by the back-fill rather than lost, and counting it would make this
   * fire on a case that loses nothing.
   */
  authoredHostsFound: number
  authoredHostsCarried: number
} {
  // Every key is `z.unknown().optional()`, including the three containers. In zod v4 a bare
  // `z.unknown()` key is **required** — an absent key fails the whole object — and this outer parse
  // failing is exactly the all-or-nothing collapse the per-record salvage below exists to prevent:
  // `rawWorkspaces` would fall back to `[]` and every project would be dropped. Caught by the guard
  // tests when the preference fields were first added here without `.optional()`.
  //
  // The containers are `unknown` rather than `z.array(...)` / `z.record(...)` for the same reason,
  // one step further in: `.optional()` only excuses an **absent** key. Declaring the shape here made
  // a key of the *wrong type* fail the whole outer parse, which collapsed all three containers at
  // once — a `hosts` written as a map, or an `executors` written as an array, silently emptied
  // `workspaces`. Each container is now narrowed on its own below, so one damaged container cannot
  // take the others with it.
  const outer = z
    .object({
      hosts: z.unknown().optional(),
      meshMapLocations: z.unknown().optional(),
      meshNetworkMapLocations: z.unknown().optional(),
      workspaces: z.unknown().optional(),
      executors: z.unknown().optional(),
      appearance: z.unknown().optional(),
      browser: z.unknown().optional(),
      notifications: z.unknown().optional(),
      composerShortcuts: z.unknown().optional(),
      goalsCommonActions: z.unknown().optional(),
      agentDerivedActions: z.unknown().optional()
    })
    .safeParse(raw)
  const rawHosts = outer.success && Array.isArray(outer.data.hosts) ? outer.data.hosts : []
  const rawWorkspaces =
    outer.success && Array.isArray(outer.data.workspaces) ? outer.data.workspaces : []
  const rawExecutors =
    outer.success &&
    typeof outer.data.executors === 'object' &&
    outer.data.executors !== null &&
    !Array.isArray(outer.data.executors)
      ? (outer.data.executors as Record<string, unknown>)
      : {}

  // The container was written, and it is not a record. Absent or `null` is not damage — it means the
  // user added none — so those pass; an array or a primitive is a shape nothing can read entries out
  // of, and every custom Executor in it is gone.
  const executorsUnreadable =
    outer.success &&
    outer.data.executors !== undefined &&
    outer.data.executors !== null &&
    (Array.isArray(outer.data.executors) || typeof outer.data.executors !== 'object')

  // Counted off the raw value, never off `rawWorkspaces`. Deriving it from the narrowed array made
  // the loud all-loss guard read `found: 0` in precisely the case it exists for: a `workspaces` the
  // current shape cannot read at all still *holds* the user's projects, and reporting zero let the
  // launch proceed and overwrite them. Measured before the fix: two intact projects on disk, no
  // throw, no warning, and the file rewritten with only the built-in scratch entry left.
  //
  // `evidenceOfWorkspaces` is not a count of projects — nothing can count records inside a shape it
  // cannot read. It answers the only question the guard needs: **did this file hold projects?** For
  // a readable array that is its length; for an unreadable non-empty container it is 1, which is
  // enough to make the guard fire and refuse the launch.
  const evidenceOfWorkspaces = ((): number => {
    if (!outer.success) return 0
    const value = outer.data.workspaces
    if (Array.isArray(value)) return value.length
    if (value === undefined || value === null) return 0
    if (typeof value === 'object') return Object.keys(value).length > 0 ? 1 : 0
    // A primitive where an array belongs: unreadable, but it was written by something. Treat it as
    // evidence rather than as "no projects" — the honest answer is "we cannot tell", and between
    // refusing to launch and overwriting the file, only one of those is recoverable.
    return 1
  })()

  // The `hosts` container was written, and it is not an array. Absent or `null` is not damage — the
  // local back-fill covers a file that authored no hosts — so those pass. Anything else is a shape
  // nothing can read entries out of, and every host in it is gone at once.
  //
  // Deliberately about the container only, never about entries. A single unreadable host entry is
  // already reported precisely by `strandedByDamagedHost`, and an earlier attempt that counted
  // surviving entries instead fired on that case (naming the wrong culprit) and on a config whose one
  // host was a damaged local record (which the back-fill repairs correctly). Both were measured
  // against the existing guard tests.
  const hostsUnreadable =
    outer.success &&
    outer.data.hosts !== undefined &&
    outer.data.hosts !== null &&
    !Array.isArray(outer.data.hosts)

  const hosts = rawHosts
    .map((host) => hostSchema.safeParse(host))
    .flatMap((parsed) => (parsed.success ? [parsed.data] : []))

  // Entry-level evidence, and deliberately narrower than "how many entries survived". `:391-395`
  // records an attempt that counted survivors and had to be reverted: it fired on a single damaged
  // entry (which `strandedByDamagedHost` already reports, by name) and on a damaged **local** record
  // (which the back-fill repairs correctly, losing nothing). Both are excluded here at the source:
  //
  //   - `local` is not authored content, so it never counts as evidence on either side.
  //   - The count is of *authored* records, and the guard only fires when **none** of them survived.
  //     One bad host among several leaves survivors, so the stranded guard keeps that case.
  //
  // What this catches is the case no existing guard can see: the container is a well-formed array,
  // every entry is an object, and every one of them fails the record schema at once — which is what
  // adding any field to `hostSchema` does to a stored config, because it is `.strict()`.
  const authoredHostsFound = rawHosts.filter(
    (host) => !(typeof host === 'object' && host !== null && (host as { id?: unknown }).id === 'local')
  ).length
  const authoredHostsCarried = hosts.filter((host) => host.id !== 'local').length
  // The local host is not authored content — it is always present in the defaults — so a config
  // whose local entry is damaged still gets one, and its workspaces stay resolvable.
  const withLocal = hosts.some((host) => host.id === 'local')
    ? hosts
    : [...DEFAULT_CONFIG.hosts.filter((host) => host.id === 'local'), ...hosts]
  const hostIds = new Set(withLocal.map((host) => host.id))

  const workspaces = rawWorkspaces
    .map((workspace) => workspaceSchema.safeParse(workspace))
    .flatMap((parsed) => (parsed.success ? [parsed.data] : []))

  // A workspace whose host did not survive cannot be carried: the schema's host-existence refinement
  // would reject the result and `save()` would refuse to write it. But dropping it quietly is the
  // amplification case, and it is different in kind from a damaged workspace record:
  //
  //   - A workspace record the schema rejects is *unreadable*. We do not know what it was, so there
  //     is nothing to carry and the loss is forced by the data. That stays per-record salvage.
  //   - A workspace stranded by an unresolvable host is **fully intact** — id, name, path all
  //     readable — and is being dropped for a reason outside itself. One damaged host record costs
  //     every project on it, so a single bad byte in one `hosts` entry can silently retire a dozen
  //     projects while the loud all-empty guard stays quiet because one local project survived.
  //
  // Reported rather than filtered in silence; `retiredConfigReplacement` is what refuses to launch.
  const resolvable = workspaces.filter((workspace) => hostIds.has(workspace.hostId))
  const strandedByHost = new Map<string, string[]>()
  for (const workspace of workspaces) {
    if (hostIds.has(workspace.hostId)) continue
    const already = strandedByHost.get(workspace.hostId)
    if (already) already.push(workspace.id)
    else strandedByHost.set(workspace.hostId, [workspace.id])
  }

  // Built-in ids are reset from the catalog; every other id is the user's own creation. Order puts
  // the defaults first so the carried entries are the ones a reader sees as additions.
  //
  // The two reasons an entry is dropped are separated rather than folded into one filter, because
  // only one of them is ambiguous:
  //
  //   - **Provider retired.** The record is intact; this build no longer ships that Provider, and
  //     keeping the entry would fail the schema's Provider-existence refinement so `save()` could
  //     never write the config. Nothing can be done about it and the loss is forced. Silent salvage.
  //   - **Record unreadable.** The record is whatever the user last saved, and the only thing that
  //     changed is what this build's `.strict()` schema demands of it. That is our doing, not theirs,
  //     and it is exactly what adding any field to `executorSchema` does to every stored Executor.
  //
  // An earlier single filter treated both as the same deliberate salvage, and the comment below the
  // guards said so — which left the second class with no signal at all.
  const authoredExecutors = Object.entries(rawExecutors)
    .filter(([executorId]) => !(executorId in DEFAULT_CONFIG.executors))
    .filter(([executorId]) => executorIdSchema.safeParse(executorId).success)
    .map(([executorId, executor]) => [executorId, executorSchema.safeParse(executor)] as const)
  const readableExecutors = authoredExecutors.filter(([, parsed]) => parsed.success)
  const carriedExecutors = Object.fromEntries(
    readableExecutors
      .filter(([, parsed]) => providerIds.has(parsed.data!.providerId))
      .map(([executorId, parsed]) => [executorId, parsed.data!])
  )

  const carried = <T,>(schema: z.ZodType<T>, value: unknown): T | undefined => {
    const parsed = schema.safeParse(value)
    return parsed.success ? parsed.data : undefined
  }

  // The cast crosses one representational gap, not a semantic one: under
  // `exactOptionalPropertyTypes` the contract's optionals are `?: T` while zod infers
  // `?: T | undefined`. Zod omits an absent optional key rather than setting it to `undefined`,
  // so no value here can actually be `undefined`. Same cast the two `configSchema.parse` sites use.
  // `appearance` joins them because its `terminalFontSize` transform infers `number | undefined`;
  // an absent key is omitted at runtime (verified), so the cast only closes the inferred-type gap.
  return {
    hosts: withLocal as AppConfig['hosts'],
    workspaces: resolvable as WorkspaceRecord[],
    executors: { ...DEFAULT_CONFIG.executors, ...carriedExecutors } as AppConfig['executors'],
    appearance: carried(appearanceSchema, outer.success ? outer.data.appearance : undefined) as
      AppConfig['appearance'] | undefined,
    browser: carried(browserSchema, outer.success ? outer.data.browser : undefined) as
      AppConfig['browser'] | undefined,
    // A second, different gap: `notificationModeIds` is widened to `[string, ...string[]]` where it
    // is built, so `z.enum` infers `mode: string` rather than the contract's `NotificationModeId`.
    // The values are the tier ids themselves, so the set is right and only the inferred type is
    // loose — the same reason `configSchema.parse` needs its cast at the two sites below.
    notifications: carried(notificationsSchema, outer.success ? outer.data.notifications : undefined) as
      AppConfig['notifications'] | undefined,
    // 用户写的 prompt 正文是**他自己打的字**，不是一键能设回来的偏好——所以退役重置时它必须跟着
    // 过来，而不是落回默认那两条。整条列表一起判：一条坏掉就整列表不带过来（那时用户看到的是
    // 默认两条，而磁盘上的旧文件仍在，没有丢）。
    composerShortcuts: carried(z.array(composerShortcutSchema), outer.success ? outer.data.composerShortcuts : undefined) as
      AppConfig['composerShortcuts'] | undefined,
    goalsCommonActions: carried(goalsCommonActionsSchema, outer.success ? outer.data.goalsCommonActions : undefined) as
      AppConfig['goalsCommonActions'] | undefined,
    meshMapLocations: carried(meshMapLocationsSchema, outer.success ? outer.data.meshMapLocations : undefined),
    meshNetworkMapLocations: carried(meshMapLocationsSchema, outer.success ? outer.data.meshNetworkMapLocations : undefined),
    // The user's own instructions, like Prompts, survive a retirement reset.
    agentDerivedActions: carried(agentDerivedActionsSchema, outer.success ? outer.data.agentDerivedActions : undefined) as
      AppConfig['agentDerivedActions'] | undefined,
    found: evidenceOfWorkspaces,
    hostsUnreadable,
    executorsUnreadable,
    authoredExecutorsFound: authoredExecutors.length,
    authoredExecutorsReadable: readableExecutors.length,
    authoredHostsFound,
    authoredHostsCarried,
    strandedByDamagedHost: [...strandedByHost].map(([hostId, workspaceIds]) => ({ hostId, workspaceIds }))
  }
}

/**
 * The config a retired file becomes: current defaults for the ambiguous half, everything whose
 * presence was unambiguous carried across.
 *
 * Two classes of loss make this throw instead of launching. Both share one criterion — **a project's
 * absence must never be ambiguous** — and one mechanic: `get()` only writes after this returns, so
 * on a throw the retired file is still on disk, intact, and the projects are recoverable. Launching
 * "successfully" with projects missing is what destroys them, because the next `save()` overwrites
 * the only copy. A loud launch failure is recoverable; a quiet one is not.
 *
 *   - **Not one project could be carried.** Every record is unreadable under the current schema.
 *   - **A host record was unreadable, stranding projects that were themselves intact.** This is the
 *     partial case, and covering only the total one is what made the guard silent where it mattered
 *     most: one damaged `hosts` entry drops every project on it, and as long as a single local
 *     project survives, `workspaces.length` is non-zero and the total-loss check never fires.
 *     Measured: a `port: "twenty-two"` in one SSH host silently cost 4 of 5 projects plus the host.
 *   - **Not one authored host, or not one authored Executor, could be carried.** The container is
 *     well-formed and every record in it is rejected at once. Neither the container guards (the
 *     shape is fine) nor the stranding guard (nothing survived to be named, and nothing need sit on
 *     those hosts) can see this, and it is the shape every future `.strict()` field addition takes.
 *
 * The second class is deliberately not softened into "carry the workspace and drop the host": the
 * schema's host-existence refinement would reject that config, so `save()` could never write it.
 * Nothing here can repair a damaged host — only the user can — so the honest move is to say which
 * host and which projects, and leave the file alone.
 */
function retiredConfigReplacement(raw: unknown): AppConfig {
  const carried = authoredConfigCarryOver(raw)
  // Hosts first, because an unreadable `hosts` container is the *cause* of the stranding the next
  // guard would otherwise report: every host id vanishes at once, so every project on a remote host
  // reads as stranded and the message would blame each host individually for one damaged container.
  // The criterion is about the container alone — a single damaged entry belongs to the next guard,
  // which can name it — and the local back-fill is what makes this class need its own signal: it
  // keeps projects on `local` resolvable and puts a default local entry back, so nothing else in the
  // result looks wrong.
  if (carried.hostsUnreadable) {
    throw new Error(
      'Refusing to retire a config whose host list the current schema cannot read: the file on disk ' +
      'is unchanged and still holds it. Every remote host you configured would be replaced by the ' +
      'default local entry.'
    )
  }
  // Stranding is checked before total project loss. Both guards refuse the launch, so ordering does
  // not change whether the projects survive — it changes what the user is told to do, and only one
  // of the two messages is actionable. `carried.workspaces` is already host-filtered, so when every
  // project sits on one damaged host both conditions hold at once: reporting "no record the schema
  // accepts" there would name the wrong culprit and point the user at their intact project records,
  // when the repair is one byte in one `hosts` entry. Naming the specific loss class beats naming
  // the general one whenever both are true.
  if (carried.strandedByDamagedHost.length > 0) {
    const detail = carried.strandedByDamagedHost
      .map(({ hostId, workspaceIds }) => `${hostId} (${workspaceIds.join(', ')})`)
      .join('; ')
    const stranded = carried.strandedByDamagedHost.reduce(
      (total, entry) => total + entry.workspaceIds.length,
      0
    )
    throw new Error(
      `Refusing to retire a config that would drop ${stranded} intact project(s) whose host record ` +
      `the current schema cannot read: ${detail}. The file on disk is unchanged and still holds ` +
      'them; fix or remove that host entry to keep the projects.'
    )
  }
  if (carried.found > 0 && carried.workspaces.length === 0) {
    throw new Error(
      `Refusing to retire a config holding ${carried.found} project(s) that none of the current ` +
      'schema accepts: the file on disk is unchanged and still holds them.'
    )
  }
  // Hosts, per-record. Ordered after `strandedByDamagedHost` on purpose: that guard fires whenever
  // *some* host survived and can name which one broke and which projects it cost, which is the
  // actionable message. This one is for the case it cannot see — **every** authored host record
  // rejected at once, with no project on any of them, so nothing is stranded, the container is a
  // well-formed array, and the local back-fill puts a healthy-looking `hosts` back. All three
  // existing guards stay silent while the machines the user configured are gone.
  if (carried.authoredHostsFound > 0 && carried.authoredHostsCarried === 0) {
    throw new Error(
      `Refusing to retire a config holding ${carried.authoredHostsFound} host record(s) that none ` +
      'of the current schema accepts: the file on disk is unchanged and still holds them. Only the ' +
      'default local entry would be left.'
    )
  }
  // Executors are the third container, and the same argument applies: a custom Executor id is one
  // the user minted, so its presence is unambiguous. Two guards, for the two ways they vanish —
  // the container being unreadable, and every record in a readable container being rejected.
  if (carried.executorsUnreadable) {
    throw new Error(
      'Refusing to retire a config whose Executor table the current schema cannot read: the file on ' +
      'disk is unchanged and still holds it. Every Executor you created would be replaced by the ' +
      'built-in defaults.'
    )
  }
  // Per-record total loss. The count is taken before the Provider-existence filter, so an Executor
  // dropped because this build retired its Provider does not reach here — that one is forced by the
  // data and stays silent salvage. This fires only when the *records themselves* became unreadable,
  // which is what adding a field to `executorSchema` does to every stored Executor at once. The
  // built-in defaults spread in underneath are what make it silent otherwise: the result looks like
  // a healthy Executor table with the user's own entries missing.
  if (carried.authoredExecutorsFound > 0 && carried.authoredExecutorsReadable === 0) {
    throw new Error(
      `Refusing to retire a config holding ${carried.authoredExecutorsFound} Executor(s) that none ` +
      'of the current schema accepts: the file on disk is unchanged and still holds them.'
    )
  }
  // A preference the current schema rejects falls back to the default rather than failing the
  // launch: unlike a project, it is one value the user can set again in one click.
  return {
    ...structuredClone(DEFAULT_CONFIG),
    hosts: carried.hosts,
    workspaces: carried.workspaces,
    executors: carried.executors,
    ...(carried.appearance ? { appearance: carried.appearance } : {}),
    ...(carried.browser ? { browser: carried.browser } : {}),
    ...(carried.notifications ? { notifications: carried.notifications } : {}),
    // 空列表也要带过来：`[]` 是「用户把默认那两条都删了」这个事实，而 `? :` 对空数组是真值，
    // 所以这里落在带过来那一侧——写成按长度判会让「删光」静默变回默认两条。
    ...(carried.composerShortcuts ? { composerShortcuts: carried.composerShortcuts } : {}),
    ...(carried.goalsCommonActions ? { goalsCommonActions: carried.goalsCommonActions } : {}),
    ...(carried.meshMapLocations ? { meshMapLocations: carried.meshMapLocations } : {}),
    ...(carried.meshNetworkMapLocations ? { meshNetworkMapLocations: carried.meshNetworkMapLocations } : {}),
    ...(carried.agentDerivedActions ? { agentDerivedActions: carried.agentDerivedActions } : {})
  }
}

export class ConfigStore {
  private saveTail: Promise<void> = Promise.resolve()

  constructor(private readonly path = join(app.getPath('userData'), 'agentmux.config.json')) {}

  /**
   * 这份配置在盘上的位置，用来在启动失败的对话框里告诉用户去哪里看。
   *
   * 只读、只用于展示。四道拒绝启动的守卫（见 `retiredConfigReplacement`）的全部意义是「你的东西
   * 还在这个文件里，去修一个字节」，而用户拿不到路径就无法行动——那些守卫也就白设了。
   */
  get filePath(): string {
    return this.path
  }

  /**
   * The single previous-version sidecar. **Invariant: after any successful `save`, this file holds
   * exactly the bytes that were live on disk immediately before that save** — nothing older, and never
   * the just-written value. One file, replaced each write, so it is a one-step undo rather than a
   * growing history.
   *
   * It exists because an ordinary `save` overwrites `filePath` unconditionally, keeping no copy of what
   * was there — so a silent carry-forward or data-dropping bug (the class that erased the project list
   * twice in production) leaves nothing to recover from. The retirement guards only fire on a version
   * bump; this covers every save at the current version, where those guards do not look.
   */
  get previousVersionPath(): string {
    return `${this.path}.prev`
  }

  /**
   * Where the bytes of an *unreadable* config are copied before `get()` throws. See
   * `quarantineUnreadable`: the point is that a user escaping a broken config by deleting the file must
   * not thereby destroy the only evidence of what they had.
   */
  get quarantinePath(): string {
    return `${this.path}.corrupt`
  }

  /**
   * Copy the bytes of a config we could not turn into a usable value to {@link quarantinePath}, so they
   * survive the user deleting the main file.
   *
   * Best-effort in one specific sense only: it must never mask the real reason `get()` is failing. If
   * the copy itself fails, the original config error and the quarantine error are raised **together**
   * (an `AggregateError`) rather than one silently replacing the other. The main file is never touched,
   * so every "retains the file on disk" guarantee the retirement guards make still holds verbatim.
   *
   * A single file, overwritten: each failed launch preserves the bytes the user is currently staring at,
   * which is the informative copy. Not a growing history — the smallest mechanism that survives an `rm`.
   */
  private async quarantineUnreadable(rawText: string): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    await durableWriteFile(this.quarantinePath, rawText)
  }

  async get(): Promise<AppConfig> {
    await mkdir(SCRATCH_BACKING_PATH, { recursive: true })
    let loaded: AppConfig
    let persist = false
    // Retirement resets the built-in Executor slice from the catalog, which is the one class of
    // rebinding the binding check would flag. See `write()` for why enforcing it here cannot work.
    let retiring = false
    let rawText: string | undefined
    try {
      rawText = await readFile(this.path, 'utf8')
      const rawJson = JSON.parse(rawText)
      const isOlderVersion =
        typeof rawJson === 'object' &&
        rawJson !== null &&
        'version' in rawJson &&
        typeof (rawJson as { version: unknown }).version === 'number' &&
        Number.isInteger((rawJson as { version: number }).version) &&
        (rawJson as { version: number }).version > 0 &&
        (rawJson as { version: number }).version < CONFIG_VERSION
      if (isOlderVersion) {
        // No `rm`: the authored half is read out of `rawJson` right here, and the write below
        // overwrites this same path. Deleting first only widened the window in which the file was
        // gone and the projects were not yet rewritten — and it is what let the old code get away
        // with re-reading the file it had just deleted.
        loaded = retiredConfigReplacement(rawJson)
        persist = true
        retiring = true
      } else {
        loaded = configSchema.parse(rawJson) as AppConfig
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        loaded = structuredClone(DEFAULT_CONFIG)
        loaded.toolkit = { tools: await bootstrapToolkitPackages({
          resourceRoot: join(app.getAppPath(), 'resources', 'toolkit'),
          packageRoot: join(app.getPath('userData'), 'toolkit', 'packages'), workspacePath: app.getPath('home'),
          packages: INITIAL_TOOLKIT_PACKAGES,
          reportIssue: issue => console.warn(`Toolkit package ${issue.toolId}: ${issue.reason} Source: ${issue.path}`)
        }) }
        persist = true
      } else {
        // Every non-ENOENT path lands here with `rawText` already read: a JSON syntax error, a schema
        // rejection, and the four `retiredConfigReplacement` refuse-to-launch guards alike. All of them
        // mean the same thing operationally — `get()` throws, the main file is left untouched, and the
        // user's next move to escape a stuck launch is often to delete it. Copy those exact bytes aside
        // first so that deletion does not destroy the only evidence. `rawText` is defined whenever the
        // read succeeded; if the read itself was the failure it is a non-ENOENT read error with nothing
        // to preserve, so there is nothing to quarantine.
        if (rawText !== undefined) {
          try {
            await this.quarantineUnreadable(rawText)
          } catch (quarantineError) {
            throw new AggregateError(
              [error, quarantineError],
              'Config is unreadable and copying it aside for recovery also failed.'
            )
          }
        }
        throw error
      }
    }
    const scratch = withScratchWorkspace(loaded)
    if (scratch.added) persist = true
    const existingNotes = scratch.config.workspaces.find(workspace => workspace.id === NOTES_WORKSPACE_ID)
    let notesDirectory: string | undefined
    try { notesDirectory = (await new AgentMuxNotesStorage().inspect()).directory }
    catch (error) { process.stderr.write('The original Notes directory is unconfirmed; its saved resource and healthy workspaces are retained. Refresh Recall Settings after repairing the original locator: ' + String(error) + '\n') }
    const occupiedNotesPath = notesDirectory !== undefined && !existingNotes && scratch.config.workspaces.some(workspace => workspaceLocationKey(workspace.hostId, workspace.path) === workspaceLocationKey('local', notesDirectory))
    if (occupiedNotesPath) process.stderr.write('The Notes directory already belongs to another Workspace; its original identity is kept. Choose a separate directory in Recall Settings.\n')
    const notesConfig = notesDirectory === undefined || occupiedNotesPath || existingNotes?.path === notesDirectory ? scratch.config : { ...scratch.config, workspaces: [...scratch.config.workspaces.filter(workspace => workspace.id !== NOTES_WORKSPACE_ID), { id: NOTES_WORKSPACE_ID, name: NOTES_WORKSPACE_NAME, hostId: 'local', path: notesDirectory, kind: 'folder' as const }] }
    if (notesConfig !== scratch.config) persist = true
    const notifications = withNotificationDefault(notesConfig)
    if (notifications.added) persist = true
    const browserAutomation = withBrowserAutomationDefault(notifications.config)
    if (browserAutomation.added) persist = true
    if (persist) {
      return await this.write(browserAutomation.config, { enforceExecutorBinding: !retiring })
    }
    return browserAutomation.config
  }

  async save(value: AppConfig): Promise<AppConfig> {
    return await this.write(value, { enforceExecutorBinding: true })
  }

  /** Read the original saved document without bootstrap, retirement or another write. */
  async readSaved(): Promise<AppConfig> {
    await this.saveTail
    return this.validate(JSON.parse(await readFile(this.path, 'utf8')))
  }

  /** A native appearance publication needs the actual file and parent-directory ACK. */
  async confirmSaved(value: AppConfig): Promise<void> {
    const expected = Buffer.from(`${JSON.stringify(this.validate(value), null, 2)}\n`)
    const operation = this.saveTail.then(async () => {
      const handle = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const before = await handle.stat()
        if (!before.isFile()) throw new Error('The original configuration file is unconfirmed.')
        const bytes = await handle.readFile(), after = await handle.stat()
        if (!bytes.equals(expected) || after.size !== before.size || after.mtimeMs !== before.mtimeMs)
          throw new Error('Configuration changed before this save could be durably confirmed. Its current values are retained.')
        await handle.sync()
      } finally { await handle.close() }
      const parent = await open(dirname(this.path), constants.O_RDONLY | constants.O_NOFOLLOW)
      try { await parent.sync() } finally { await parent.close() }
    })
    this.saveTail = operation.then(() => {}, () => {})
    await operation
  }

  /** Validate and normalize at the owner boundary before preparing any Runtime change. */
  validate(value: AppConfig): AppConfig {
    return configSchema.parse(value) as AppConfig
  }

  /**
   * `enforceExecutorBinding: false` is for exactly one caller: retiring an older-version file.
   *
   * The binding check reads the previous table off disk to refuse re-pointing a live Executor at
   * another Provider. Enforcing it during a retirement does active harm in two ways. It reads the
   * retired file through the **current** schema, whose `version` is a literal, so the read itself
   * throws and no config could ever be retired. And the one class of Executor a retirement *does*
   * rewrite is exactly the class the check would flag: an id that collides with a current built-in
   * default is reset from the catalog (see `authoredConfigCarryOver` — that collision is the
   * undecidable case), so a hand-made `opencode` pointing at another Provider would read as a
   * rebinding and brick the launch over a binding the bump has already decided to discard.
   *
   * Custom-id Executors are carried through untouched, so for them there is nothing to rebind.
   */
  private async write(
    value: AppConfig,
    { enforceExecutorBinding }: { enforceExecutorBinding: boolean }
  ): Promise<AppConfig> {
    const config = this.validate(value)
    let saved!: AppConfig
    const operation = this.saveTail.catch(() => {}).then(async () => {
      // The exact bytes currently on disk, read once and used for two things: the binding check below,
      // and the previous-version sidecar. ENOENT means this is the first write — no prior bytes, so no
      // sidecar and nothing to bind against.
      let previousText: string | undefined
      try {
        previousText = await readFile(this.path, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      validateThemeConfigEdit(previousText === undefined ? undefined : JSON.parse(previousText), config)
      if (enforceExecutorBinding && previousText !== undefined) {
        // Parse the prior bytes for the binding check. A parse/schema failure is rethrown, exactly as
        // the original ENOENT-only catch did: `get()` refuses to launch on a config the current schema
        // cannot read, and a direct `save()` over such a file is refused here for the same reason rather
        // than silently overwriting it. (The bytes are still preserved by the sidecar below.)
        const current = configSchema.parse(JSON.parse(previousText)) as AppConfig
        validateReservedWorkspaceConfigEdit(current, config)
        for (const [executorId, executor] of Object.entries(current.executors)) {
          const next = Object.hasOwn(config.executors, executorId) ? config.executors[executorId] : undefined
          if (next && next.providerId !== executor.providerId) {
            throw new Error(
              `Agent Executor ${executorId} is already bound to Provider ${executor.providerId}. ` +
              'Create a new Executor to choose another Provider.'
            )
          }
        }
      }
      await mkdir(dirname(this.path), { recursive: true })
      // Preserve the pre-save bytes BEFORE overwriting the main file, so the invariant on
      // `previousVersionPath` holds and a save that cannot keep its undo copy fails loudly here —
      // before any data is overwritten — rather than silently becoming irreversible. A failure at this
      // point leaves the main file untouched, so nothing is lost.
      if (previousText !== undefined) await durableWriteFile(this.previousVersionPath, previousText)
      await durableWriteFile(this.path, `${JSON.stringify(config, null, 2)}\n`)
      saved = structuredClone(config)
    })
    this.saveTail = operation.then(() => {}, () => {})
    await operation
    return saved
  }
}
