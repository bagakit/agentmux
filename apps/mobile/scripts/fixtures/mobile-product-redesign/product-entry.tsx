import { organizationCategory as retainOrganizationCategory } from '../../../src/recovery/topic-organization-drafts'
import { mobileKnowledgeDraftKey } from '../../../src/recovery/knowledge-drafts'
import { retainObjectReference } from '../../../src/recovery/presentation-route'
declare const __AGENTMUX_MOBILE_PROJECT_APPEARANCE__: { kind: string; icon: string | null }
declare const __AGENTMUX_MOBILE_PROVIDER_CATALOG__: ReturnType<AgentMuxHostedClient['catalog']>
declare const __AGENTMUX_MOBILE_SETUP_RETENTION__: Record<'welcome' | 'profile', { result: import('@agentmux/core/mote-dialogue').MoteMainSetupResult }> | null
import { fixtureEpoch as _tailRefreshFixtureEpoch } from "../../../../../test/fixture-values.mjs"
import { fixturePath } from '../../../../../test/fixture-values.mjs'
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import type { AgentInputSubmissionReceipt, AgentMuxAgentSession, AgentMuxClientEvent, AgentMuxRpcParams, AgentMuxRpcResult, AgentMuxRpcGoal, AgentSessionHistoryReadInput, AgentSessionUserMessage } from '@agentmux/core'
import { conversationRevision, projectConversationTimeline, type AgentConversationReadPage } from '@agentmux/core/conversation'
import { normalizeSessionHistoryPage } from '../../../../../packages/core/src/session-history'
import { parsePostureTarget, postureControlDigest, type PostureInspect, type PostureInspection, type PostureReceipt, type PostureSet } from '../../../../../packages/core/src/agent-posture'
import { selectSpatialCatalog } from '../../../../../packages/core/src/spatial-destination'
import { moteNoticeCaptureFixture } from '../../../../../packages/client-ui/test/fixtures/mote-notice'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { PMO_TEAMS_TOPIC_ID } from '@agentmux/core/mote-preferences'
import { MobileApp } from '../../../src/MobileApp'
import { createMoteGroupCapture } from './mote-groups-fixture'
import { auxiliaryDensityTimeline } from './auxiliary-density-fixture'
import { createMoteDialogueCapture } from './mote-dialogue-fixture'
import { MobileWebUpdateSafetyProvider, useMobileWebUpdateSafety } from '../../../src/mobile-web/update-safety'
import type { MobileWebPageObservation } from '../../../src/mobile-web/use-mobile-web-observation'
import { createBrowserPlatform } from '../../../src/platform/browser'
import { DeviceWorkfaceStore, emptyDeviceWorkface, getDeviceWorkface } from '../../../src/recovery/device-workface'
import type { MobileConnection } from '../../../src/conversation/use-hosted-conversation'
import { DEFAULT_THEME_ID, GRAPHITE_THEME, themeValue, updateObservedTheme, type ThemeDocument } from '@agentmux/client-ui/theme'
import '@agentmux/client-ui/styles.css'

type Call = { sequence: number; observedAt: number; method: string; params: unknown }
const moteGroupsFixture = new URLSearchParams(location.search).get('mote-groups') === '1'
const moteDirectFixture = new URLSearchParams(location.search).get('mote-direct') === '1'
const moteGroupsFresh = (moteGroupsFixture || moteDirectFixture) && localStorage.getItem('mobile-product-fixture-initialized') !== 'true'
const questionReceiptFixture = new URLSearchParams(location.search).get('question-receipts') === '1'
const pendingDeliveryFixture = new URLSearchParams(location.search).get('pending-delivery') === '1'
const agentOperationDetailsFixture = new URLSearchParams(location.search).has('agent-operation-details')
const mailboxCurrentObservationFixture = new URLSearchParams(location.search).get('mailbox-current-observation') === '1'
let mailboxAdmissionUnavailable = false
const mailboxOriginalBody = '先阅读原始样本，再保留这条消息的判断依据。'

type CapturedPrompt = Parameters<AgentMuxHostedClient['submitAgentPrompt']>[0]
let omitPendingObservation = false
const pendingDeliveries = new Map<string, { prompt: CapturedPrompt; receipt: AgentInputSubmissionReceipt }>()
let nextPendingDelivery: 'waiting' | 'unknown' | 'not-applied' = 'waiting'
let heldPendingDelivery: { wait: Promise<void>; release(): void } | undefined
let permissionReceiptStage: 'saved' | 'unknown' | 'completed' = 'saved'
let permissionInput: Parameters<AgentMuxHostedClient['respondAgentInteraction']>[0] | undefined
let questionReplyRequests = 0
const responsiveFixture = new URLSearchParams(location.search).get('responsive-primary-workfaces') === '1'
const focusAvailabilityFixture = new URLSearchParams(location.search).get('focus-availability') === '1'
const attachmentDraftFixture = new URLSearchParams(location.search).has('attachment-draft')
const attachmentDraftFresh = attachmentDraftFixture && localStorage.getItem('mobile-product-fixture-initialized') !== 'true'
const exactFirstReadFixture = new URLSearchParams(location.search).get('exact-first-read') === '1'
const exactFirstReadFresh = exactFirstReadFixture && localStorage.getItem('mobile-product-fixture-initialized') !== 'true'
const composerFixture = new URLSearchParams(location.search).get('mote-composer') === '1'
const composerFresh = composerFixture && localStorage.getItem('mobile-product-fixture-initialized') !== 'true'
let composerRuntimeKnown = !composerFresh
let releaseComposerReads: (() => void) | null = null
const composerReads = composerFresh ? new Promise<void>(resolve => { releaseComposerReads = resolve }) : Promise.resolve()
const densityWorkfacesFixture = new URLSearchParams(location.search).get('density-workfaces') === '1'
const restoreResponsiveWorkface = responsiveFixture && localStorage.getItem('mobile-product-fixture-initialized') === 'true'
const restoreGoalDecision = new URLSearchParams(location.search).has('goal-decision') && localStorage.getItem('mobile-product-fixture-initialized') === 'true'
let releaseDecisionRead: (() => void) | undefined
const restoredDecisionRead = restoreGoalDecision ? new Promise<void>(resolve => { releaseDecisionRead = resolve }) : undefined
const calls: Call[] = []
const record = (method: string, params: unknown = {}) => calls.push({ sequence: calls.length + 1, observedAt: Date.now(), method, params: structuredClone(params) })

function terminalInputReceipt(params: CapturedPrompt & { operationId: string; expectedRun: { runId: string } }): AgentInputSubmissionReceipt {
  const key = { kind: 'prompt' as const, agentSessionId: params.agentSessionId, expectedRun: params.expectedRun, submissionId: params.operationId }
  const ref = { key, waitGeneration: 1 }, gateId = 'controlled-gate-' + params.operationId
  return { key, ref, persistence: 'confirmed', status: 'terminal-confirmed', observation: 'closed',
    control: { ref, state: 'dispatch-authorized', gateId, at: _tailRefreshFixtureEpoch(0, 1) },
    admission: { agentSessionId: params.agentSessionId, run: params.expectedRun, admission: { inputKey: key, inputDispatch: { ref, gateId },
      submissionId: params.operationId, operationId: params.operationId, transport: 'pty', startByte: 0,
      endByte: new TextEncoder().encode(params.prompt + '\r').byteLength, acknowledged: true,
      intent: { run: params.expectedRun, ownerInstanceId: 'controlled-original-owner', prompt: params.prompt, execution: 'immediate',
        admissionIntent: { kind: 'manual-actor', expectedRun: params.expectedRun }, plan: { kind: 'single-phase', data: params.prompt + '\r' },
        message: { userContent: params.prompt, authorHuman: true } } } } }
}

function capturedPendingDelivery(params: CapturedPrompt & { operationId: string; expectedRun: { runId: string } }): AgentInputSubmissionReceipt {
  const terminal = terminalInputReceipt(params), { key, ref } = terminal
  if (nextPendingDelivery === 'not-applied') {
    const claim = terminal.admission?.admission
    if (claim?.transport !== 'pty') throw Error('Expected the original terminal admission')
    claim.acknowledged = false
    claim.notApplied = true
  }
  const receipt: AgentInputSubmissionReceipt = nextPendingDelivery === 'waiting'
    ? { key, ref, persistence: 'confirmed', status: 'waiting', observation: 'owned', admission: null,
      control: { ref, state: 'enabled', at: terminal.control.at, waiting: { phase: 'runtime', reason: 'runtime-unavailable', wake: 'runtime-restored',
        failure: { name: 'AgentMuxError', code: 'ORIGINAL_INPUT_RUNTIME_UNAVAILABLE', message: '本次输入还在等待原 Runtime 的连接。',
          detail: '连接恢复后，Core 继续核对这条原消息的输入环境和精确运行身份。原正文和已编辑的后续草稿保持可用。' } } } }
    : nextPendingDelivery === 'not-applied'
      ? { ...terminal, status: 'not-applied' }
      : { ...terminal, status: 'unknown', admission: null,
      admissionFailure: { name: 'AgentMuxError', code: 'ORIGINAL_INPUT_ADMISSION_UNCONFIRMED', message: '原投递已经获得派发资格，回执尚未读到。' } }
  pendingDeliveries.set(params.operationId, { prompt: structuredClone(params), receipt })
  return receipt
}
const original = (id: string): AgentMuxAgentSession => ({ kind: 'agent', agentSessionId: id, providerId: 'codex', executorId: 'fixture-original',
  hostId: id === 'session-mote' && new URLSearchParams(location.search).has('agent-locations') ? 'local' : 'host-original', workspacePath: fixturePath("execution-original"), run: { runId: `run-${id}` }, retiredRuns: [], createdAt: 1, updatedAt: 1 })
const main = original('session-mote'), waiting = original('session-waiting'), result = original('session-result')
const moteDialogueCapture = new URLSearchParams(location.search).get('mote-dialogue') === '1' || composerFixture || moteDirectFixture ? createMoteDialogueCapture(new URLSearchParams(location.search).has('mote-thread-layout')) : null
const ordinaryReply = '可以。我们先确认你想解决的问题，再比较这两种想法。\n\n我会保留原材料、已经确认的进展和还需要你决定的地方；不会把未知回执当作完成。'
waiting.pendingInteraction = { request: { kind: 'permission', id: 'request-original', agentSessionId: waiting.agentSessionId,
  title: '请确认本次资料读取', evidence: { source: 'native-hook', observedAt: 1, run: waiting.run },
  permissionHook: { receiptId: 'request-original' },
  options: [{ id: 'allow-original', label: '允许本次读取', kind: 'allow-once' }, { id: 'deny-original', label: '拒绝本次读取', kind: 'reject-once' }] } }
if (questionReceiptFixture) waiting.nativeHandle = { kind: 'provider', providerId: 'codex', sessionId: `native-${waiting.agentSessionId}` }
const waitingRequest = structuredClone(waiting.pendingInteraction)
function permissionReceipt(input: NonNullable<typeof permissionInput>) {
  return { agentSessionId: input.agentSessionId, operationId: input.operationId, run: input.expectedRun,
    expectedRequest: input.expectedRequest, response: input.response, nativeAdoption: 'unknown' as const,
    delivery: permissionReceiptStage === 'completed' ? 'hook-written' as const : permissionReceiptStage, nativeCompleted: input.expectedRequest.evidence }
}
const sessions = [main, waiting, result]
const joinedNotice = new URLSearchParams(location.search).get('mote-notice-join') === '1' ? moteNoticeCaptureFixture({
  recipient: main.agentSessionId, member: waiting.agentSessionId,
  source: { spaceId: 'mote-original', zoneId: 'zone-mote', tabId: 'tab-mote', regionId: 'region-waiting' }
}) : null
const topicDirectoryRework = new URLSearchParams(location.search).has('topic-directory-rework')
const topicDirectoryPlaceholders = new URLSearchParams(location.search).has('topic-directory-placeholders')
const topicDirectoryConfidenceOrder = new URLSearchParams(location.search).has('topic-directory-confidence-order')
const topicReloadFixture = new URLSearchParams(location.search).has('topic-reload')
let releaseTopicReloadWrite: (() => void) | undefined
const category = { categoryId: topicReloadFixture ? '22222222-2222-4222-8222-222222222222' : 'category-original', title: '产品与研究', hostId: 'host-original', spaceId: 'category-space', directoryPath: fixturePath(topicDirectoryRework ? '实验设计/分类' : 'category'), revision: topicReloadFixture ? 'sha256:' + 'e'.repeat(64) : 'category-revision' }
const organizationFixture = topicReloadFixture || new URLSearchParams(location.search).has('topic-organization')
const organizationCategory = { ...category, categoryId: 'category-review', title: '资料整理', spaceId: 'category-review-space' }
const topic = { topicId: topicReloadFixture ? 'view:topic-original' : 'topic-original', title: '让小实验更容易开始', summary: '保留依据，把讨论变成可以验证的一步。', hostId: 'host-original', zoneId: 'zone-other', directoryPath: fixturePath('other'), workspaceId: 'workspace-original', categorySpaceIds: ['category-space'], chatIds: ['tab-result'], spatialRevision: 1 }
const knowledgeResource = { hostId: topic.hostId, workspaceId: topic.workspaceId, workspacePath: fixturePath('mote-resources'),
  zoneId: topic.zoneId, zonePath: topic.directoryPath }
const recoveredDirectoryTopic = { ...topic, title: '小实验的新结论', summary: '依据已经复核。' }
const topicDirectoryFixture = topicDirectoryRework || topicDirectoryPlaceholders || topicDirectoryConfidenceOrder || new URLSearchParams(location.search).has('topic-directory-search')
const sameNameCategory = { ...category, categoryId: 'category-other', spaceId: 'category-other-space', directoryPath: fixturePath('归档评估/分类') }
const duplicateTopics = topicDirectoryRework ? [
  { ...topic, topicId: 'topic-identical-original', title: '共同实验记录', summary: '同一行说明', categorySpaceIds: [category.spaceId] },
  { ...topic, topicId: 'topic-identical-other', title: '共同实验记录', summary: '同一行说明', categorySpaceIds: [sameNameCategory.spaceId], zoneId: 'zone-mote', chatIds: ['tab-mote'] },
] : []
const directoryTopics = topicDirectoryFixture ? [...Array.from({ length: 44 }, (_, index) => ({
  ...topic, topicId: 'topic-background-' + index, title: '背景资料 ' + (index + 1),
  summary: '用于验证目录末端。', categorySpaceIds: [sameNameCategory.spaceId], chatIds: [],
})), ...duplicateTopics, topic] : [topic]
let topicDirectoryObservation: 'pending' | 'partial' | 'unknown' | 'complete' | 'placeholder' | 'recovered' = 'complete'
let releaseTopicDirectory: (() => void) | null = null
let scopedTopicDirectoryObservation: 'complete' | 'pending' | 'recovered' = 'complete'
let releaseScopedTopicDirectory: (() => void) | null = null
let categoryDirectoryObservation: 'pending' | 'unknown' | 'complete' | 'placeholder' | 'recovered' = topicDirectoryRework ? 'pending' : 'complete'
let releaseCategoryDirectory: (() => void) | null = null
const knowledge = { topicId: topic.topicId, entryId: '11111111-1111-4111-8111-111111111111', title: '第一周的实验依据', content: '# 从一个小实验开始\n\n先验证最不确定的假设，再扩大范围。\n\n- 保留原始材料和反例。\n- 用一次实际观察决定下一步。', form: 'reference', certainty: 'fact', revision: 'sha256:' + 'd'.repeat(64), updatedAt: 1,
  sources: [{ kind: 'survey', zoneId: 'zone-other', tabId: 'tab-result', regionId: 'region-result' }] }
// Same SID occurs first outside the Mote and then at its intended original Mote location.
const catalog = {
  spaces: [{ spaceId: 'other-space', kind: 'folder', name: '并行项目', hostId: 'host-original', directoryPath: fixturePath("other"), projectId: null },
    { spaceId: 'mote-original', kind: 'mote', topicId: PMO_TEAMS_TOPIC_ID, name: '我的 Mote', hostId: 'host-original', directoryPath: fixturePath("mote-original"), projectId: null }],
  zones: [{ zoneId: 'zone-other', workspaceId: 'workspace-original', kind: 'directory', hostId: 'host-original', directoryPath: fixturePath("other"), branch: null },
    { zoneId: 'zone-mote', workspaceId: 'workspace-original', kind: 'directory', hostId: 'host-original', directoryPath: fixturePath("mote-original"), branch: null }],
  tabs: [{ tabId: 'tab-other', zoneId: 'zone-other', workspaceId: 'workspace-original', name: '另一个展示', regionIds: ['region-other'] },
    { tabId: 'tab-mote', zoneId: 'zone-mote', workspaceId: 'workspace-original', name: '日常协作', regionIds: ['region-mote', 'region-waiting'] },
    { tabId: 'tab-result', zoneId: 'zone-other', workspaceId: 'workspace-original', name: '结果', regionIds: ['region-result'] }],
  regions: [{ regionId: 'region-other', tabId: 'tab-other', kind: 'agent', agentSessionId: main.agentSessionId, runId: main.run.runId, execution: { hostId: 'host-original', cwd: fixturePath("execution-original") } },
    { regionId: 'region-mote', tabId: 'tab-mote', kind: 'agent', agentSessionId: main.agentSessionId, runId: main.run.runId, execution: { hostId: 'host-original', cwd: fixturePath("execution-original") } },
    { regionId: 'region-waiting', tabId: 'tab-mote', kind: 'agent', agentSessionId: waiting.agentSessionId, runId: waiting.run.runId, execution: { hostId: 'host-original', cwd: fixturePath("execution-original") } },
    { regionId: 'region-result', tabId: 'tab-result', kind: 'agent', agentSessionId: result.agentSessionId, runId: result.run.runId, execution: { hostId: 'host-original', cwd: fixturePath("execution-original") } }],
  bindings: [{ spaceId: 'other-space', zoneId: 'zone-other' }, { spaceId: 'mote-original', zoneId: 'zone-mote' }],
  locations: [{ spaceId: 'other-space', zoneId: 'zone-other', workspaceId: 'workspace-original', displayWorkspaceId: 'display-original', groupId: 'group-other', tabId: 'tab-other', regionId: 'region-other' },
    { spaceId: 'mote-original', zoneId: 'zone-mote', workspaceId: 'workspace-original', displayWorkspaceId: 'display-original', groupId: 'group-mote', tabId: 'tab-mote', regionId: 'region-mote' },
    { spaceId: 'mote-original', zoneId: 'zone-mote', workspaceId: 'workspace-original', displayWorkspaceId: 'display-original', groupId: 'group-mote', tabId: 'tab-mote', regionId: 'region-waiting' },
    { spaceId: 'other-space', zoneId: 'zone-other', workspaceId: 'workspace-original', displayWorkspaceId: 'display-original', groupId: 'group-other', tabId: 'tab-result', regionId: 'region-result' }],
  agentPresentation: [{ agentSessionId: main.agentSessionId, name: '日常协作', project: '我的 Mote', group: 'working', state: 'working', stateMark: 'working', stateLabel: '执行中', projectGroup: { key: 'original-mote-project', projectId: 'mote-project', hostId: 'local', name: '我的 Mote', spaceId: 'mote-original' }, detail: '正在整理你的想法', providerId: 'codex', recap: { text: '先保留原始材料，再比较两个方案。', source: 'native-hook' } },
    { agentSessionId: waiting.agentSessionId, name: '资料整理', project: '我的 Mote', group: 'attention', state: 'waiting', detail: '等待本次权限回应', providerId: 'codex', recap: { text: '请确认这次资料读取；其他工作继续。', source: 'native-hook' } },
    { agentSessionId: result.agentSessionId, name: '实验建议', project: '并行项目', group: 'results', state: 'done', stateMark: 'results', stateLabel: '已完成', projectGroup: { key: 'original-parallel-project', projectId: 'parallel-project', hostId: 'local', name: '并行项目', spaceId: 'space-original' }, detail: '有新结果', providerId: 'codex', recap: { text: '已形成一份可直接阅读的建议，等待你决定下一步。', source: 'native-hook' } }],
  appearance: [{ spaceId: 'mote-original', preset: 'primary-mote', expression: 'thinking' }],
  motePresentation: [{ spaceId: 'mote-original', content: { zoneId: 'zone-mote', hostId: 'host-original', workspaceId: 'workspace-original', workspacePath: fixturePath("mote-original") },
    quickMode: { status: 'saved', version: 'sha256:' + 'b'.repeat(64), defaults: { executorId: 'fixture-original', recovery: 'on-open', conversation: {
      hostId: 'host-original', sessionId: main.agentSessionId, displayWorkspaceId: 'display-original', groupId: 'group-mote', tabId: 'tab-mote', regionId: 'region-mote' } } },
    conversation: { hostId: 'host-original', sessionId: main.agentSessionId, displayWorkspaceId: 'display-original', groupId: 'group-mote', tabId: 'tab-mote', regionId: 'region-mote' } }],
  survey: { items: [{ zoneId: 'zone-other', name: '本周实验资料' }], selection: null }
} as AgentMuxRpcResult<'space.ls'>['catalog']
// A file-only Mote stays a Profile/Agents view; its full resources remain in Space.
const resourceNames = ['BEHAVIOR.md', 'SOUL.md', 'MEMORY.md', '一份保留完整来源的协作资料说明.md']
catalog.spaces.push({ spaceId: 'mote-resources', kind: 'mote', name: '资料协作', hostId: 'host-original', directoryPath: fixturePath('mote-resources'), projectId: null })
catalog.zones.push({ zoneId: 'zone-resources', workspaceId: 'workspace-original', kind: 'home', hostId: 'host-original', directoryPath: fixturePath('mote-resources'), branch: null })
catalog.bindings.push({ spaceId: 'mote-resources', zoneId: 'zone-resources' })
catalog.spaces.push({ spaceId: 'space-resources', kind: 'folder', name: '资料工作区', hostId: 'host-original', directoryPath: fixturePath('mote-resources'), projectId: null })
catalog.bindings.push({ spaceId: 'space-resources', zoneId: 'zone-resources' })
catalog.motePresentation!.push({ spaceId: 'mote-resources', content: { zoneId: 'zone-resources', hostId: 'host-original', workspaceId: 'workspace-original', workspacePath: fixturePath('mote-resources') }, quickMode: { status: 'missing' }, conversation: null })
for (const [index, name] of ['', ...resourceNames].entries()) {
  const tabId = `resource-tab-${index}`, regionId = `resource-region-${index}`
  catalog.tabs.push({ tabId, zoneId: 'zone-resources', workspaceId: 'workspace-original', name: '', regionIds: [regionId] })
  catalog.regions.push(index === 0 ? { tabId, regionId, kind: 'launcher' } : { tabId, regionId, kind: 'file', file: { workspaceId: 'workspace-original', path: name } })
}
const claude = { ...original('session-claude'), providerId: 'claude', executorId: 'fixture-claude' }
sessions.push(claude)
// Exercise the same Provider with no Focus names. Creation and activity are
// deliberately different so the fallback cannot silently stand in for recency.
if (focusAvailabilityFixture) {
  const now = Date.now()
  sessions.forEach((session, index) => {
    session.createdAt = now - Math.max(1, index) * 3_600_000
    session.updatedAt = now
  })
}
catalog.agentPresentation![1]!.avatar = { tint: '#6d9ee7', badge: 'shield' }
catalog.agentPresentation!.push({ ...catalog.agentPresentation![2]!, agentSessionId: claude.agentSessionId, name: '视觉方向评审', providerId: 'claude', avatar: { tint: '#ae55e8', badge: 'spark' }, recap: { text: '保留原身份图和颜色，核对手机上的实际观感。', source: 'native-hook' } })
const goalCreatedAt = Date.now() - 60_000
const goal: AgentMuxRpcGoal = { id: 'goal-original', title: '把两个想法变成一个小实验', description: '比较已有资料，选择本周可以开始的方向。', status: 'in_progress', priority: 'normal', projectId: null,
  sessionIds: [main.agentSessionId, result.agentSessionId], source: 'session', activityLog: [], createdAt: goalCreatedAt, updatedAt: goalCreatedAt + 60_000,
  alignment: { revision: 1, summary: '给出小步可验证的建议，保留两种方案的依据。', criteria: [{ id: 'criterion-original', text: '形成可开始的实验步骤' }], openQuestions: [], confirmedAt: goalCreatedAt + 30_000 },
  grounding: { alignmentRevision: 1, submissionId: 'result-original', summary: '建议先做范围更清晰的方案 A；以下是依据和第一步。', acceptedAt: null,
    checks: [{ criterionId: 'criterion-original', outcome: 'met', note: '已整理步骤、比较依据与需要你决定的地方。', evidence: ['原资料/实验建议.md'] }] } }
let brandGoalScene = 'nonempty', rejectBrandGoalRead: (() => void) | null = null
const brandOriginalGoal = structuredClone(goal)
let decisionGoal: AgentMuxRpcGoal | undefined
let denyDecision = false
const densityTitles = ['梳理原始研究资料', '核对本周实验目标', '整理用户反馈证据', '比较两个实现方案', '记录待确认的问题', '准备第一轮小实验', '校准协作任务边界', '归档已验证的结果', '补齐关键反例材料', '检查工作面恢复路径', '汇总跨项目观察', '复核最终交付依据']
const densityGoals: AgentMuxRpcGoal[] = densityWorkfacesFixture ? densityTitles.map((title, index) => ({
  id: `density-goal-${String(index + 1).padStart(2, '0')}`, title, description: '保留原始依据，核对可验证的下一步。',
  status: (['in_progress', 'todo', 'done'] as const)[index % 3]!, priority: 'normal', projectId: 'density-project', projectName: '密度对照项目',
  sessionIds: [], source: 'session', activityLog: [], createdAt: 1, updatedAt: 1,
})) : []
if (densityWorkfacesFixture) {
  // Controlled public scope, never opened on disk; identical in both worktrees.
  const workspacePath = '/density-fixture/project'
  sessions.splice(0, sessions.length, ...densityTitles.map((_, index) => ({ ...original(`density-agent-${String(index + 1).padStart(2, '0')}`), workspacePath })))
  const project = { key: 'density-project', projectId: 'density-project', hostId: 'host-original', name: '密度对照项目', spaceId: 'density-space' }
  const row = catalog.agentPresentation![0]!
  catalog.agentPresentation!.splice(0, catalog.agentPresentation!.length, ...sessions.map((session, index) => ({ ...row,
    agentSessionId: session.agentSessionId, name: densityTitles[index]!, project: project.name, projectGroup: project,
    group: 'working', state: 'working', stateMark: 'working', stateLabel: '执行中', detail: '正在核对原始材料',
    recap: { text: '保留依据，核对下一步。', source: 'native-hook' }, lastActivityAt: goalCreatedAt - index * 60_000,
  })))
  catalog.spaces.splice(0, catalog.spaces.length, { spaceId: project.spaceId, kind: 'folder', name: project.name, hostId: 'host-original', directoryPath: workspacePath, projectId: null })
  catalog.zones.splice(0, catalog.zones.length, { zoneId: 'density-zone', workspaceId: 'density-workspace', kind: 'directory', hostId: 'host-original', directoryPath: workspacePath, branch: null })
  catalog.tabs.splice(0, catalog.tabs.length, ...sessions.map((session, index) => ({ tabId: `density-tab-${index + 1}`, zoneId: 'density-zone', workspaceId: 'density-workspace', name: densityTitles[index]!, regionIds: [`density-region-${index + 1}`] })))
  catalog.regions.splice(0, catalog.regions.length, ...sessions.map((session, index) => ({ tabId: `density-tab-${index + 1}`, regionId: `density-region-${index + 1}`, kind: 'agent', agentSessionId: session.agentSessionId, runId: session.run.runId, execution: { hostId: session.hostId!, cwd: session.workspacePath } })))
  catalog.bindings.splice(0, catalog.bindings.length, { spaceId: project.spaceId, zoneId: 'density-zone' })
  catalog.locations.splice(0, catalog.locations.length, ...sessions.map((_, index) => ({ spaceId: project.spaceId, zoneId: 'density-zone', workspaceId: 'density-workspace', displayWorkspaceId: 'density-display', groupId: 'density-group', tabId: `density-tab-${index + 1}`, regionId: `density-region-${index + 1}` })))
  catalog.appearance.splice(0); catalog.motePresentation!.splice(0)
}
let connected = location.hash !== '#fixture-offline', unknownNext = false, promptReadFails = false, appearanceRevision = 0
let holdFileUpload = false
let releaseFileUpload: (() => void) | null = null
let directoryComparisons = 0, inspectFails = false
let directoryReadFails = false, missingSessionMetadata = false
let focusPresentationMissing = focusAvailabilityFixture
let responsiveWorkfaces = false
const responsiveSource = { kind: 'file' as const, hostId: 'host-original', path: fixturePath('mote-resources') + '/BEHAVIOR.md' }
const responsiveKnowledge = () => responsiveWorkfaces ? { ...knowledge, sources: [responsiveSource] } : knowledge
const responsiveSecondKnowledge = () => ({ ...knowledge, entryId: '33333333-3333-4333-8333-333333333333', title: '第二周的对照观察', content: '# 对照观察\n\n这是另一个准确条目的正文，左侧选择它后应回到本条阅读。', form: 'derived', sources: [] })
let failConversationRead = false
let historyNavigation: 'current' | 'older' | 'expired' | undefined
let pendingConversationRead: ReturnType<typeof Promise.withResolvers<void>> | undefined
let conversationStatusScene: 'active' | 'retired' | 'retired-reading' | 'unconfirmed' | 'parallel' = 'active'
let agentMenuScene = false, densityScene = false, copyFails = false, auxiliaryDensityScene = false
const auxiliaryReplies: string[] = []
const auxiliaryObservers = new Set<() => void>()
let holdNextPosture = false, settlePosture: (() => void) | undefined
const postureReceipts = new Map<string, PostureReceipt>()
let creationUpdateScene = false, rejectUpdatePreflight: (() => void) | null = null
const copiedTexts: string[] = []
const menuAgentName = '讨论布局与原始资料核对的协作 Agent'
let inspectRelease: (() => void) | null = null, inspectWait: Promise<void> | null = null
let appearanceSubscriber: { onEvent(event: { type: 'snapshot'; data: unknown }): void } | null = null
const appearanceSnapshot = (appAppearance: 'dark' | 'light') => ({
  sourceId: 'fixture-host', revision: ++appearanceRevision, issues: [],
  values: { themeId: DEFAULT_THEME_ID, theme: themeValue(GRAPHITE_THEME), appAppearance, terminalTheme: 'workspace' as const }
})
const submittedBySession = new Map<string, Array<{ id: string; text: string }>>()
const listeners = new Set<(event: AgentMuxClientEvent) => void>()
const statusListeners = new Set<(event: AgentMuxClientEvent) => void>()
const terminalBytes = new TextEncoder().encode(['\x1b[32m~/资料整理\x1b[0m $ pnpm test --filter notes', '',
  ...Array.from({ length: 64 }, (_, index) => ` \x1b[32m✓\x1b[0m notes/${String(index + 1).padStart(2, '0')}-样本核对.test.ts \x1b[90m(${12 + index % 9} ms)\x1b[0m`),
  '', '\x1b[32m 64 passed\x1b[0m  ·  1.84s', '', '\x1b[32m~/资料整理\x1b[0m $ '].join('\r\n'))
const terminalAttachment = (id: string) => {
  const session = sessions.find(value => value.agentSessionId === id)
  if (!session) throw Error('Unknown original fixture Session')
  const size = { cols: 80, rows: 40 }
  return { run: { ...session.run, nativeService: null, kind: 'agent', agentSessionId: id, providerId: session.providerId, executorId: session.executorId, workspacePath: session.workspacePath,
    pid: 1, state: 'running', ...size, observedAt: 1, latestOutputBytes: terminalBytes.length, acceptedInputBytes: 0 }, replay: [], gap: null, resizeRevision: 0,
  terminal: { type: 'basic-vt', checkpoint: { runId: session.run.runId, throughByte: terminalBytes.length, resizeRevision: 0, size, restoreSize: size,
    historyPolicy: { status: 'observed', scrollbackRows: 10_000 }, restoreScrollbackRows: null, resizeAfterRestoreBytes: 0 }, restoreBytes: terminalBytes, resizes: [] } }
}
function publishClientEvent(event: AgentMuxClientEvent) {
  for (const listener of listeners) listener(event)
  if (event.type === 'agent-session' || event.type === 'connection-state' || event.type === 'agent-error' || event.type === 'session-observation-state') {
    for (const listener of statusListeners) listener(event)
  }
}
let exactDirectory: ReturnType<AgentMuxHostedClient['sessionObservation']> = exactFirstReadFresh
  ? { state: 'unconfirmed', hasSnapshot: false } : { state: 'ready', hasSnapshot: true }
let exactDirectoryEmpty = false
let releaseExactDirectory: (() => void) | null = null
let exactDirectoryConnecting: Promise<void> | null = null
const publishExactDirectory = () => publishClientEvent({ type: 'session-observation-state', observation: structuredClone(exactDirectory),
  evidence: { source: 'agentmux', observedAt: Date.now() } })
const requireExactDirectory = () => {
  if (exactFirstReadFixture && !exactDirectory.hasSnapshot) throw Object.assign(new Error('The complete controlled directory is unconfirmed.'), { code: 'HOSTED_SESSION_OBSERVATION_UNCONFIRMED' })
}
const moteGroupsCapture = moteGroupsFixture ? createMoteGroupCapture(catalog) : null
const client = {
  sessionObservation: () => structuredClone(exactDirectory),
  sessionObservationScope: () => null,
  connect: async () => {
    record('sdk.connect')
    if (!exactFirstReadFixture) return
    // The original SDK retains unavailable and its prior snapshot while retry
    // waits; it does not fabricate a new unconfirmed/empty publication.
    await (exactDirectoryConnecting ??= new Promise<void>(resolve => { releaseExactDirectory = resolve }))
  },
  readAgentSession: async (id: string) => {
    record('sdk.readAgentSession', { id })
    if ((missingSessionMetadata || ['unconfirmed', 'parallel'].includes(conversationStatusScene)) && id === main.agentSessionId) throw Error('Original selected Session metadata unavailable [METADATA_POINT_READ_FAILED]')
    if (['retired', 'retired-reading'].includes(conversationStatusScene) && id === main.agentSessionId) return null
    return structuredClone(sessions.find(session => session.agentSessionId === id) ?? null)
  },
  sessionHistorySources: async (input: { agentSessionId: string }) => {
    record('sdk.sessionHistorySources', input)
    return [{ hostId: 'local', agentSessionId: input.agentSessionId,
      state: ['retired', 'retired-reading'].includes(conversationStatusScene) && input.agentSessionId === main.agentSessionId ? 'retired' as const : 'active' as const,
      ...(['retired', 'retired-reading'].includes(conversationStatusScene) ? { retiredAt: 100 } : {}) }]
  },
  agentSession: (id: string) => { record('sdk.agentSession', { id }); requireExactDirectory(); if (exactFirstReadFixture && exactDirectoryEmpty) throw Error('The original Session is absent from this directory snapshot'); if ((missingSessionMetadata || conversationStatusScene !== 'active') && id === main.agentSessionId) throw Error('Original selected Session metadata unavailable'); const found = sessions.find(session => session.agentSessionId === id); if (!found) throw Error('Unknown original fixture Session'); return found },
  agentSessions: () => { record('sdk.agentSessions'); requireExactDirectory(); return structuredClone(exactFirstReadFixture && exactDirectoryEmpty ? [] : sessions) },
  runtimeIdentity: () => ({ hostId: 'host-original', instanceId: 'runtime-original', buildIdentity: 'fixture', protocolVersion: 1, processId: null }),
  reattachAgent: async (id: string) => { record('sdk.reattachAgent', { id }); return { session: client.agentSession(id), attachment: terminalAttachment(id) } },
  readRunReplay: async (run: { runId: string }) => { record('sdk.readRunReplay', { runId: run.runId }); return terminalAttachment(sessions.find(value => value.run.runId === run.runId)?.agentSessionId ?? '') },
  releaseRunAttachment: async (run: { runId: string }) => { record('sdk.releaseRunAttachment', { runId: run.runId }) },
  resizeAgent: async (id: string, run: { runId: string }, cols: number, rows: number) => { record('sdk.resizeAgent', { id, runId: run.runId, cols, rows }); throw Error('The captured terminal never resizes the Mac grid') },
  catalog: () => { record('sdk.catalog'); requireExactDirectory(); return __AGENTMUX_MOBILE_PROVIDER_CATALOG__ },
  inspectAgentPosture: async (input: PostureInspect): Promise<PostureInspection> => {
    record('sdk.inspectAgentPosture', input)
    const { hostId, agentSessionId, operationId, expectedRun } = input
    if (operationId) return { kind: 'operation', agentSessionId, operationId, operation: postureReceipts.get(operationId) ?? null }
    const session = sessions.find(value => value.agentSessionId === agentSessionId)
    const control = client.catalog().find(value => value.id === session?.providerId)?.postureControl
    if (!session || !control || expectedRun?.runId !== session.run.runId) throw Error('No matching original posture declaration')
    return { kind: 'declaration', target: { hostId, agentSessionId, runtimeId: 'runtime-original', providerId: session.providerId,
      expectedRun: session.run }, control, controlDigest: postureControlDigest(control), currentMode: { status: 'unknown' } }
  },
  setAgentPosture: async (input: PostureSet): Promise<PostureReceipt> => {
    record('sdk.setAgentPosture', input)
    const { operationId, target, controlId, modeId, expectedControlDigest } = input
    const { control, target: declaredTarget, controlDigest } = await client.inspectAgentPosture({
      hostId: target.hostId, agentSessionId: target.agentSessionId, expectedRun: target.expectedRun
    }) as Extract<PostureInspection, { kind: 'declaration' }>
    if (JSON.stringify(parsePostureTarget(declaredTarget)) !== JSON.stringify(parsePostureTarget(target)) || control?.id !== controlId ||
        !control.modes.some(mode => mode.id === modeId) || controlDigest !== expectedControlDigest) throw Error('Wrong original posture request')
    const held = holdNextPosture
    if (held) {
      holdNextPosture = false
      await new Promise<void>(resolve => { settlePosture = resolve })
      settlePosture = undefined
    }
    const receipt: PostureReceipt = { action: 'agent-posture', operationId, target, controlId, modeId,
      actor: { kind: 'device', id: 'fixture-device' }, phase: 'settled', outcome: held ? 'unknown' : 'applied',
      nativeOperationId: operationId, runtime: { runtimeId: target.runtimeId, instanceId: 'fixture-native', buildIdentity: 'fixture', protocolVersion: 1 },
      acknowledgement: held ? null : { runId: target.expectedRun.runId, appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1 },
      diskDurability: 'confirmed' }
    postureReceipts.set(operationId, receipt)
    record('sdk.postureReceipt', receipt)
    return receipt
  },
  onEvent: (listener: (event: AgentMuxClientEvent) => void) => { listeners.add(listener); record('sdk.onEvent'); return () => { listeners.delete(listener); record('sdk.releaseEvent') } },
  onStatusEvent: (listener: (event: AgentMuxClientEvent) => void) => { statusListeners.add(listener); record('sdk.onStatusEvent'); return () => { statusListeners.delete(listener); record('sdk.releaseStatusEvent') } },
  runtimeOwnerIdentity: () => composerFixture && !composerRuntimeKnown ? null : ({ runtimeId: 'runtime-original', ownerInstanceId: 'owner-original', availability: connected ? 'connected' : 'disconnected' }),
  statusAgent: async (id: string) => {
    if (!densityScene) throw Error('Run status is not observed by this metadata fixture')
    record('sdk.statusAgent', { id })
    const session = sessions.find(value => value.agentSessionId === id)
    if (!session) throw Error('Unknown original fixture Session')
    return { session, run: { ...session.run, state: 'running' }, observation: { process: 'running', semantic: 'active', readiness: 'ready', source: 'native-hook', observedAt: Date.now(), stale: false } }
  },
  ensureAgentContinuity: async (input: { agentSessionId: string; expectedRun: { runId: string }; operationId: string; trigger: string }) => {
    record('sdk.ensureAgentContinuity', input)
    if (agentOperationDetailsFixture) return { kind: 'failed', agentSessionId: input.agentSessionId, previousRun: input.expectedRun,
      reason: 'native-resume-failed', error: '原对话的恢复进程退出，原会话与草稿仍然保留。' }
    return { kind: 'reattachable', agentSessionId: input.agentSessionId, previousRun: input.expectedRun }
  },
  sessionHistoryPage: async (id: string) => {
    record('sdk.sessionHistoryPage', { id })
    if (questionReceiptFixture && id === waiting.agentSessionId) return { agentSessionId: id,
      source: { providerId: 'codex', nativeSessionId: `native-${id}` }, nextCursor: null, items: [
        { id: 'original-question', turnId: 'original-turn', kind: 'assistant-message', contentParts: [{ kind: 'text', text: '原问题保留在这个工作面。' }],
          questionRequest: { delivery: 'async', questions: [{ id: 'original-question-part', prompt: '这次核对沿用哪份资料？',
            options: [{ id: 'keep', label: '沿用原资料' }], acceptsText: true }] } }
      ] } satisfies import('@agentmux/core').AgentSessionHistoryPage
    if (auxiliaryDensityScene && id === main.agentSessionId) return { agentSessionId: id, source: { providerId: main.providerId, nativeSessionId: 'native-' + id }, nextCursor: 'auxiliary-earlier-records', items: [] }; return { agentSessionId: id, source: { providerId: densityScene ? main.providerId : 'codex', nativeSessionId: `native-${id}${agentMenuScene ? '-original-source-reference'.repeat(6) : ''}` }, nextCursor: null,
    items: [...(moteDialogueCapture ? [{ id: `${id}-user-original`, kind: 'user-message' as const, contentParts: [{ kind: 'text' as const, text: id === main.agentSessionId ? '先比较两个方向，今天从哪一步开始？' : '沿着原目标，继续之前的讨论。' }] }, { id: `${id}-answer-original`, kind: 'assistant-message' as const, contentParts: [{ kind: 'text' as const, text: id === main.agentSessionId ? '先保留两份依据。我请资料整理核对样本，再一起决定第一步。' : '我接着原目标继续：方案 A 可以先做小实验，原依据与未完成的问题都保留。' }] }] : [...(agentMenuScene && id === main.agentSessionId ? [
      { id: `${id}-user-short`, kind: 'user-message' as const, startedAt: _tailRefreshFixtureEpoch(0, 1), contentParts: [{ kind: 'text' as const, text: '可以，继续。' }] }
    ] : []), { id: `${id}-user-original`, kind: 'user-message', ...(agentMenuScene ? { startedAt: _tailRefreshFixtureEpoch(0, 2) } : {}), contentParts: [{ kind: 'text', text: agentMenuScene
      ? '这两个想法，先从哪一个做成小实验比较好？请保留原来的依据。手机里的消息头应该紧凑对齐，长内容完整可读，复制和详情都能直接操作。'
      : '这两个想法，先从哪一个做成小实验比较好？请保留原来的依据。' }] },
      { id: `${id}-answer-original`, kind: 'assistant-message', ...(densityScene ? { messagePhase: 'final' as const } : {}), ...(agentMenuScene ? { startedAt: _tailRefreshFixtureEpoch(0, 3) } : {}), contentParts: [{ kind: 'text', text: id === result.agentSessionId ? '我建议先试方案 A。它的范围更清晰，一天就能取得第一批反馈。\n\n1. 保留现有资料和两种方案。\n2. 选三个最关键的问题。\n3. 先观察真实反馈，再决定是否继续。\n\n方案 B 仍有价值，原依据已经保留。' : ordinaryReply }] },
      ...(densityScene && id === main.agentSessionId ? [
        { id: `${id}-progress`, kind: 'assistant-message' as const, messagePhase: 'progress' as const, startedAt: _tailRefreshFixtureEpoch(0, 4), contentParts: [{ kind: 'text' as const, text: '正在核对原材料与工具布局，完整进度保留。' }] },
        { id: `${id}-report`, kind: 'activity' as const, startedAt: _tailRefreshFixtureEpoch(0, 5), collaboration: { kind: 'message' as const,
          source: { providerId: main.providerId, nativeSessionId: 'native-' + id + '-original-source-reference'.repeat(6) }, sender: '/root/review/layout', recipient: '/root' },
          contentParts: [{ kind: 'text' as const, text: 'Native envelope\n\n**检查完成**，原生回报与完整来源保留。', readingRange: { start: 17, end: 'Native envelope\n\n**检查完成**，原生回报与完整来源保留。'.length }, contentEligibility: 'public' as const }] }
      ] : []),
      ...(submittedBySession.get(id) ?? []).map(item => ({ id: item.id, kind: 'user-message' as const, contentParts: [{ kind: 'text' as const, text: item.text }] }))])] } },
  readAgentInputMailbox: async input => {
    const items: import('@agentmux/core/agent-input-mailbox').AgentInputMailboxPage['items'] = []
    if (mailboxCurrentObservationFixture && input.agentSessionId === result.agentSessionId) {
      record('sdk.readAgentInputMailbox', { input, admissionUnavailable: mailboxAdmissionUnavailable })
      const key = { kind: 'prompt' as const, agentSessionId: result.agentSessionId, expectedRun: result.run, submissionId: 'mailbox-original-stopped' }
      const ref = { key, waitGeneration: 2 }
      const at = _tailRefreshFixtureEpoch(0, 3)
      const receipt: AgentInputSubmissionReceipt = {
        key, ref, persistence: 'confirmed', status: 'stopped', observation: 'closed', admission: null,
        control: { ref, state: 'stopped-before-dispatch', at },
        ...(mailboxAdmissionUnavailable ? { admissionFailure: { name: 'Error', message: 'Original admission observation unavailable' } } : {})
      }
      items.push({ kind: 'item', item: { kind: 'controlled', sequence: 1, recordedAt: at, receipt, intent: {
        key, execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun: key.expectedRun },
        source: { kind: 'prompt', prompt: mailboxOriginalBody, authorHuman: true }
      } } })
    }
    return { agentSessionId: input.agentSessionId, queueId: 'controlled-original-journal',
      cut: { incarnation: 'controlled-original-journal', throughSequence: items.length }, budgetBytes: input.maxBytes ?? 128 * 1024,
      items, nextCursor: null, coverage: { kind: 'recorded-inputs', unrecorded: 'unconfirmed' } }
  },
  readAgentSessionHistory: async (input: AgentSessionHistoryReadInput) => {
    record('sdk.readAgentSessionHistory', input)
    if (input.hostId !== 'local' || !sessions.some(session => session.agentSessionId === input.agentSessionId)) throw Error('Wrong exact original history target')
    const text = input.cursor ? '更早的实验依据：先比较三份样本，再决定是否继续。' : input.source === 'native'
      ? '这两个想法，先从哪一个做成小实验比较好？请保留原来的依据。' : '把测试步骤写成三点，保留原始资料和判断依据。'
    const id = input.cursor ? 'older-input' : input.source === 'native' ? input.agentSessionId + '-user-original' : 'captured-input'
    const message: AgentSessionUserMessage = { id: input.source === 'native' ? 'native:codex:native-' + input.agentSessionId + ':' + id : 'captured:' + id,
      rawId: id, agentSessionId: input.agentSessionId,
      source: input.source === 'native' ? { kind: 'native', providerId: 'codex', nativeSessionId: 'native-' + input.agentSessionId, recordId: id }
        : { kind: 'captured', submissionId: id, channel: 'message-tool', device: { hostId: 'sender-original', deviceId: 'phone-original', name: '我的手机' } },
      author: input.source === 'native' ? { kind: 'unknown' } : { kind: 'human' }, content: text, contentParts: [{ kind: 'text', text }],
      ...(input.source === 'captured' ? { recordedAt: _tailRefreshFixtureEpoch(0, 1), deliveryStatus: 'complete' } : {}) }
    const messages = input.query && !text.includes(input.query) ? [] : [message]
    const nextCursor = input.source === 'native' && input.query === '实验依据' && !input.cursor ? 'original-native-older' : null
    return { hostId: input.hostId, agentSessionId: input.agentSessionId, source: input.source, revision: 'a'.repeat(64), availability: messages.length ? 'available' : 'empty',
      order: 'newest-first', items: [], nextCursor, budgetBytes: input.maxBytes ?? 128 * 1024,
      kind: 'user-message', userMessages: messages, scan: { examined: input.cursor ? 32 : 200, complete: nextCursor === null },
      ...(input.source === 'native' ? { nativeSource: { providerId: 'codex', nativeSessionId: 'native-' + input.agentSessionId } } : {}) }
  },
  sessionTimeline: async (id: string) => { record('sdk.sessionTimeline', { id }); if (auxiliaryDensityScene && id === main.agentSessionId) return { agentSessionId: id, revision: 1 + auxiliaryReplies.length, items: auxiliaryDensityTimeline(main, auxiliaryReplies) }; return { agentSessionId: id, revision: joinedNotice && id === main.agentSessionId ? 2 : 1, items: joinedNotice && id === main.agentSessionId ? [joinedNotice.item] : [] } },
  inspectMoteInput: async (input: Parameters<AgentMuxHostedClient['inspectMoteInput']>[0]) => {
    record('sdk.inspectMoteInput', input)
    if (!joinedNotice || input.agentSessionId !== waiting.agentSessionId || input.observationId !== joinedNotice.observation.id) throw Error('Wrong original member observation read')
    return structuredClone(joinedNotice.inspection)
  },
  observeSessionHistory: async (id: string) => { record('sdk.observeSessionHistory', { id }); return { source: { providerId: 'codex', nativeSessionId: `native-${id}` }, dispose() { record('sdk.releaseHistory', { id }) } } },
  readAgentConversation: async (input: Parameters<AgentMuxHostedClient['readAgentConversation']>[0]) => {
    if (pendingConversationRead && input.agentSessionId === main.agentSessionId) await pendingConversationRead.promise
    if ((failConversationRead || ['parallel', 'retired-reading'].includes(conversationStatusScene)) && input.agentSessionId === main.agentSessionId) throw Error('Original history read failed [HISTORY_READ_FAILED]')
    const history = historyNavigation && input.agentSessionId === main.agentSessionId
    if (history) {
      record('sdk.readHistoryWindow', input)
      if (input.cursor === 'history-older') historyNavigation = 'older'
      if (input.cursor === 'history-newer') historyNavigation = 'expired'
      if (historyNavigation === 'expired' && (input.cursor || input.view === 'history-view'))
        throw Object.assign(Error('历史阅读窗口已过期，原始记录仍保留。'), { code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
    }
    const sourceHostId = sessions.find(session => session.agentSessionId === input.agentSessionId)?.hostId ?? 'host-original'
    if (joinedNotice) record('sdk.noticeFrameIdentity', { routeHostId: input.hostId, sourceHostId, recipientAgentSessionId: input.agentSessionId })
    const rawHistory = await client.sessionHistoryPage(input.agentSessionId)
    const earlier = history && historyNavigation === 'older' && (input.cursor === 'history-older' || input.view === 'history-view')
    const historyPage = earlier ? { ...rawHistory, items: [
      { id: 'older-original', kind: 'user-message' as const, contentParts: [{ kind: 'text' as const, text: '最初的两份资料都留下，便于后面比较。' }] },
      { id: 'older-answer', kind: 'assistant-message' as const, contentParts: [{ kind: 'text' as const, text: '我会先整理每份资料的依据，再列出需要验证的问题。' }] }
    ] } : densityScene ? { ...rawHistory, ...normalizeSessionHistoryPage(rawHistory.source, rawHistory, 100) } : rawHistory
    const captured = await client.sessionTimeline(input.agentSessionId)
    const timeline = projectConversationTimeline({ agentSessionId: input.agentSessionId, executionHostId: sourceHostId,
      historyPage: { ...historyPage, sourceHostId }, timeline: { ...captured, sourceHostId,
        stream: { epoch: 'original-mobile-stream', sequence: captured.items.length, revision: captured.revision, origin: 'beginning', gaps: [], positions: captured.items.map((item, index) => ({ id: item.id, firstSequence: index + 1, sequence: index + 1, revision: conversationRevision(item) })) } } })
    if (auxiliaryDensityScene) record('sdk.auxiliaryProjection', { input, events: timeline.events.map(event => ({ id: event.id, recordIds: event.recordIds })), records: timeline.records.map(record => ({ id: record.id, role: record.role })) })
    const reference = { hostId: input.hostId, agentSessionId: input.agentSessionId }
    const checkpoint = { ...reference, sourceHostId, frontier: { ...reference, scope: timeline.scope, cuts: [] } }
    const page = { ...reference, sourceHostId, scope: timeline.scope, coverage: timeline.coverage,
      order: { ...timeline.order, direction: 'newest-first' }, budgetBytes: input.maxBytes ?? (auxiliaryDensityScene ? 64 : 128) * 1024, nextCursor: null,
      ...(auxiliaryDensityScene && input.processDetails ? { processDetails: input.processDetails } : {}),
      items: [...timeline.events].reverse().map(event => ({ kind: 'item', item: { event,
        records: timeline.records.filter(recordEntry => event.recordIds.includes(recordEntry.id)) } })),
      window: { id: 'original-mobile-window', revision: captured.revision, itemCount: timeline.events.length, complete: true,
        view: 'original-mobile-view', replay: 'original-mobile-replay-' + captured.revision, checkpoint,
        outside: { older: null, newer: null }, navigation: { older: auxiliaryDensityScene ? historyPage.nextCursor : null, newer: null } } } satisfies AgentConversationReadPage
    if (history) {
      const view = input.view ?? (input.background ? 'prepared-view' : historyNavigation === 'expired' ? 'current-view' : 'history-view')
      const revision = earlier ? 2 : 1
      return { ...page, window: { ...page.window, view, revision, id: view + '-window', replay: view + '-replay-' + revision,
        navigation: earlier ? { older: null, newer: 'history-newer' } : { older: 'history-older', newer: null } } }
    }
    return page
  },
  readConversationChanges: async (input: Parameters<AgentMuxHostedClient['readConversationChanges']>[0]) => ({ ...await client.readAgentConversation(input), checkpoint: input.checkpoint, more: false }),
  observeConversation: async (...[input, onObservation]: Parameters<AgentMuxHostedClient['observeConversation']>) => {
    const frame = await client.readAgentConversation(input)
    const source = frame.scope.sources.find(value => value.kind === 'captured')
    const invalidate = () => {
      if (source) onObservation({ hostId: frame.hostId, sourceHostId: frame.sourceHostId, agentSessionId: frame.agentSessionId, source, kind: 'invalidated' })
    }
    if (auxiliaryDensityScene && input.view && input.agentSessionId === main.agentSessionId) auxiliaryObservers.add(invalidate)
    return { hostId: frame.hostId, sourceHostId: frame.sourceHostId, agentSessionId: frame.agentSessionId,
      scope: frame.scope, coverage: frame.coverage, closed: new AbortController().signal, dispose() { auxiliaryObservers.delete(invalidate) } }
  },
  releaseConversationView: async () => ({}),
  inspectAgentInput: async (params: Parameters<AgentMuxHostedClient['inspectAgentInput']>[0]) => {
    record('sdk.inspectAgentInput', params)
    if (omitPendingObservation) { omitPendingObservation = false; return null }
    const key = 'key' in params ? params.key : null
    const receipt = key?.kind === 'prompt' ? pendingDeliveries.get(key.submissionId)?.receipt : undefined
    return receipt && receipt.key.agentSessionId === key?.agentSessionId && receipt.key.expectedRun.runId === key.expectedRun.runId ? receipt : null
  },
  ...(pendingDeliveryFixture ? {
    stopAgentInputWaiting: async (params: Parameters<AgentMuxHostedClient['stopAgentInputWaiting']>[0]) => {
      record('sdk.stopAgentInputWaiting', params)
      const { ref } = params
      const current = ref.key.kind === 'prompt' && pendingDeliveries.get(ref.key.submissionId)
      if (!current || current.receipt.status !== 'waiting' || current.receipt.ref.waitGeneration !== ref.waitGeneration) throw Error('Expected the original wait')
      const at = current.receipt.control.at + 1
      current.receipt = { ...current.receipt, status: 'stopped', observation: 'closed', control: { state: 'stopped-before-dispatch', ref, at } }
      return { ...params, outcome: 'stopped-before-dispatch' as const, at }
    },
    rejoinAgentInputWaiting: async (params: Parameters<AgentMuxHostedClient['rejoinAgentInputWaiting']>[0]) => {
      record('sdk.rejoinAgentInputWaiting', params)
      const { ref } = params
      const current = ref.key.kind === 'prompt' && pendingDeliveries.get(ref.key.submissionId)
      if (!current || current.receipt.status !== 'stopped' || current.receipt.ref.waitGeneration !== ref.waitGeneration || params.scope) throw Error('Expected explicit restart of the stopped wait')
      const next = { ...ref, waitGeneration: ref.waitGeneration + 1 }
      current.receipt = { ...current.receipt, ref: next, status: 'waiting', observation: 'owned',
        control: { state: 'enabled', ref: next, at: current.receipt.control.at + 1 } }
      return current.receipt
    },
  } : {}),
  signalAgent: async (...args: Parameters<AgentMuxHostedClient['signalAgent']>): Promise<never> => {
    record('sdk.signalAgent', args)
    throw Error('A disclosure never interrupts the original Run')
  },
  subscribeRpc: async (_method: string, _params: unknown, handlers: { onInitial(value: { observation: unknown }): void; onEvent(event: { type: 'snapshot'; data: unknown }): void }) => {
    appearanceSubscriber = handlers
    handlers.onInitial({ observation: appearanceSnapshot('dark') })
    return { subscriptionId: 'fixture-appearance', dispose: async () => { if (appearanceSubscriber === handlers) appearanceSubscriber = null } }
  },
  submitAgentPrompt: async (params: Parameters<AgentMuxHostedClient['submitAgentPrompt']>[0]): Promise<AgentInputSubmissionReceipt | void> => {
    record('sdk.submitAgentPrompt', params)
    if (unknownNext) {
      unknownNext = false
      throw Error('原 Host 已受理输入，但确认回执在返回途中断开。当前结果未知；保留原 operation、Session、Run 和正文，显式核对原请求后再决定是否重试。此处不会自动重发，后来补充的草稿也保留。')
    }
    if ('admissionIntent' in params && params.admissionIntent?.kind === 'manual-actor' && params.operationId) {
      if (pendingDeliveryFixture) {
        const held = heldPendingDelivery
        if (held) await held.wait
        return capturedPendingDelivery({ ...params, operationId: params.operationId })
      }
      const list = submittedBySession.get(params.agentSessionId) ?? []
      list.push({ id: `submitted-${params.operationId}`, text: params.prompt })
      submittedBySession.set(params.agentSessionId, list)
      return terminalInputReceipt({ ...params, operationId: params.operationId })
    }
  },
  respondAgentInteraction: async (params: Parameters<AgentMuxHostedClient['respondAgentInteraction']>[0]) => {
    record('sdk.respondAgentInteraction', params)
    if (questionReceiptFixture) {
      permissionInput = structuredClone(params)
      return permissionReceipt(params)
    }
    return { agentSessionId: params.agentSessionId, operationId: params.operationId, run: params.expectedRun,
      expectedRequest: params.expectedRequest, response: params.response, delivery: 'hook-written', nativeAdoption: 'unknown'
    } satisfies Awaited<ReturnType<AgentMuxHostedClient['respondAgentInteraction']>>
  },
  inspectAgentInteractionOperation: async (input: Parameters<AgentMuxHostedClient['inspectAgentInteractionOperation']>[0]) => {
    record('sdk.inspectAgentInteractionOperation', input)
    if (!permissionInput || input.agentSessionId !== permissionInput.agentSessionId || input.operationId !== permissionInput.operationId) return null
    return permissionReceipt(permissionInput)
  },
  replySessionQuestion: async (input: Parameters<AgentMuxHostedClient['replySessionQuestion']>[0]) => {
    record('sdk.replySessionQuestion', input)
    if (!questionReceiptFixture) throw new Error('Original reply observation is unavailable for this fixture.')
    const operationId = questionReplyRequests++ === 0 ? 'foreign-operation' : input.operationId
    return { agentSessionId: input.agentSessionId, operationId, source: input.source, recordId: input.recordId,
      questionIds: input.answers.map(answer => answer.questionId), outcome: 'submitted' as const }
  },
  forwardRpc: async (method: string, params: Record<string, unknown>, options?: { signal?: AbortSignal }) => {
    record(method, params)
    if (method === 'app.mobile.snapshot.share') {
      const receivedAt = Date.now()
      if (!snapshotReplyLost) await new Promise<void>(resolve => { releaseSnapshot = resolve })
      if (snapshotReplyLost) throw Error('Controlled loss of snapshot receipt')
      return { shareId: params.shareId, readId: 'a'.repeat(32), hostId: 'local', producer: updateProducer, receivedAt, expiresAt: receivedAt + 600_000 }
    }
    if (method === 'app.mobile.snapshot.revoke') return { shareId: params.shareId, status: 'withdrawn' }
    if (topicReloadFixture && (method === 'topic.category.rename' || method === 'topic.knowledge.write')) {
      if (method === 'topic.category.rename') await new Promise<void>(resolve => { releaseTopicReloadWrite = resolve })
      if (method === 'topic.knowledge.write' && JSON.stringify(params.expectedResource) !== JSON.stringify(knowledgeResource))
        throw Error('Wrong original Topic knowledge resource')
      throw new Error('Controlled loss of the original write acknowledgement')
    }
    const group = moteGroupsCapture?.(method, params)
    if (group !== undefined) return group
    if (composerFixture && (method === 'space.ls' || method === 'space.mote.dialogue.read')) await composerReads
    if (!connected) throw Error('原 Host 连接中断；原对象、历史与草稿保留。')
    if (exactFirstReadFixture && method === 'space.ls') {
      const observed = structuredClone(catalog)
      if (!exactDirectory.hasSnapshot) delete observed.agentPresentation
      // Provider metadata belongs to the independently observed Session directory.
      for (const row of observed.agentPresentation ?? []) delete row.providerId
      if (exactDirectoryEmpty) observed.agentPresentation = []
      return { catalog: observed }
    }
    if (method === 'space.ls' && moteDialogueCapture && __AGENTMUX_MOBILE_SETUP_RETENTION__) {
      const source = moteDialogueCapture.facts(), fact = catalog.motePresentation!.find(value => value.spaceId === source.target.spaceId)!
      Object.assign(fact, { quickMode: { status: 'saved', version: source.page.main.documentRevision, defaults: source.defaults }, conversation: source.page.main.current })
    }
    if (moteDialogueCapture) { const reply = moteDialogueCapture.rpc(method, params); if (reply !== undefined) return reply }
    if (method === 'file.upload' && holdFileUpload) return await new Promise(resolve => {
      releaseFileUpload = () => { const { dataBase64: _data, ...identity } = params; resolve({ ...identity, status: 'uploaded', path: '/opaque/原资料截图.png' }) }
    })
    // The original Host confirms an explicit-input pause; capturing its unknown path is a separate scene.
    if (method === 'agent.automation.pause') return { receipt: { ...params, status: 'confirmed', pausedLoopIds: [], deferredLoopIds: [], disabledIntentIds: [], issues: [] } }
    if (method === 'skill.ls') {
      const original = sessions.find(session => session.agentSessionId === params.agentSessionId)!
      return { hostId: 'local', sourceHostId: original.hostId, agentSessionId: original.agentSessionId, providerId: original.providerId,
        workspacePath: original.workspacePath, skills: [{ name: 'review-evidence', description: '核对原始资料与实验依据', path: fixturePath('skills/review-evidence/SKILL.md'), source: 'project' }] }
    }
    if (method === 'settings.prompts.ls' && promptReadFails) throw Error('原自定义 Commands 读取失败；原命令与草稿保留。')
    if (method === 'settings.prompts.ls') return { operation: 'settings.resource.list', resource: 'prompts', partial: true, items: [
      { id: 'original-review', value: { keyword: 'compact', label: '核对依据', body: '逐项核对原始依据，保留未知与引用。' } },
      { id: 'original-codex', value: { keyword: 'review', label: '检查当前修改', body: '检查原修改并给出证据。', providerId: 'codex' } },
      { id: 'another-provider', value: { keyword: 'private', label: '另一 Provider 专用', body: '不展示给原 Agent', providerId: 'claude' } }
    ] }
    if (method === 'settings.executors.ls') return { items: [{ id: 'fixture-original', value: { name: 'Codex' } }], partial: true }
    if (method === 'agent.open' && creationUpdateScene) {
      const request = params as unknown as AgentMuxRpcParams<'agent.open'>, destination = request.destination
      const retained = getDeviceWorkface().snapshot().record.agentCreates?.find(intent => intent.input.operationId === request.operationId)
      const zone = catalog.zones.find(zone => zone.zoneId === destination.zoneId)
      if (!retained || retained.phase !== 'sending' || request.content.kind !== 'new-agent' || request.content.executorId !== 'fixture-original' || request.content.prompt ||
        destination.newTab || destination.spaceId !== 'space-resources' || destination.zoneId !== 'zone-resources' || destination.tabId !== 'resource-tab-0' || destination.regionId !== 'resource-region-0' || !zone?.directoryPath || !zone.hostId) {
        throw Error('The controlled creation reply requires the original retained empty-instruction Launcher request.')
      }
      // Controlled SDK reply only. No Host filesystem, Native Run or Session is
      // created by this capture. The product owns its actual local confirmation.
      const reply: AgentMuxRpcResult<'agent.open'> = { operationId: request.operationId!, outcome: 'opened', from: null,
        to: { spaceId: destination.spaceId, zoneId: destination.zoneId, tabId: destination.tabId, regionId: destination.regionId,
          workspaceId: zone.workspaceId, displayWorkspaceId: 'display-original', groupId: 'group-resources' }, resource: null,
        agent: { agentSessionId: 'controlled-created-session', runId: null, providerId: null, executorId: request.content.executorId,
          hostId: zone.hostId, cwd: zone.directoryPath, createOperationId: request.operationId!, initialPrompt: 'not-requested' },
        save: { layoutApplied: true, clientStateWritten: true, storageFlushRequested: true, diskDurability: 'confirmed', reason: null }, issues: [] }
      record('fixture.controlled-creation-reply', reply)
      return reply
    }
    if (method === 'space.inspect' && (params.target as { spaceId?: string }).spaceId === 'space-original') return { catalog: { ...catalog, appearance: [...catalog.appearance!, { spaceId: 'space-original', preset: __AGENTMUX_MOBILE_PROJECT_APPEARANCE__.kind, image: { dataUrl: __AGENTMUX_MOBILE_PROJECT_APPEARANCE__.icon } }] } }
    const held = heldAgentLocation
    if (method === 'space.inspect' && held?.pending && (params.target as { regionId?: string }).regionId === 'region-other') {
      held.signal = options?.signal
      const response = structuredClone(catalog)
      await held.wait
      held.pending = false
      return { catalog: response }
    }
    if ((method === 'space.ls' || method === 'space.inspect') && directoryReadFails) throw Error('本次目录读取失败 [DIRECTORY_READ_FAILED]；已读目录仍可使用，请核对 Mac 连接后重试。')
    if (method === 'space.ls' && focusPresentationMissing) {
      const { agentPresentation: _, ...directory } = catalog
      return { catalog: directory, presentation: { region: null, tab: null, unavailable: [{ code: 'FOCUS_PRESENTATION_UNAVAILABLE',
        message: '本次原 Focus 呈现资料未返回；原会话与位置保留。', recovery: '重新读取同一 Mac 的 Focus。' }] } }
    }
    if (method === 'space.ls' || method === 'space.inspect') return { catalog: responsiveWorkfaces ? selectSpatialCatalog(catalog, params.target as AgentMuxRpcParams<'space.ls'>['target']) : { ...catalog } }
    if (method === 'app.snapshot') return { agents: [], projects: [], executors: [], workspaces: responsiveWorkfaces || topicReloadFixture ? [{ workspaceId: 'workspace-original', hostId: 'host-original', name: '资料工作区', path: fixturePath('mote-resources'), kind: 'folder', projectId: null, repoPath: null, branch: null }] : [], unavailable: [] }
    if (method === 'agent.inspect') {
      if (inspectWait) await inspectWait
      if (inspectFails) throw Error('原生消耗读取暂不可用，原会话仍可使用。')
      return { routeHostId: 'host-original', session: sessions.find(session => session.agentSessionId === (params.target as { agentSessionId: string }).agentSessionId), displayName: { override: '原 Agent', availability: 'observed' } }
    }
    if (restoredDecisionRead && (method === 'goal.ls' || method === 'goal.inspect')) await restoredDecisionRead
    if (decisionGoal && !connected && method.startsWith('goal.')) throw new Error('与 Mac 的连接中断。')
    if (decisionGoal && method === 'goal.ls') return { goals: [structuredClone(decisionGoal)] }
    if (decisionGoal && method === 'goal.inspect') return { goal: params.goalId === decisionGoal.id ? structuredClone(decisionGoal) : null, goalContinuations: [] }
    if (decisionGoal && method === 'goal.decision') {
      if (denyDecision) throw Object.assign(new Error('Device authorization required'), { code: 'CONTROL_PERMISSION_DENIED' })
      throw new Error('连接在提交期间中断。')
    }
    if (method === 'goal.discuss' && brandGoalScene === 'ticket') {
      if (calls.filter(item => item.method === method).length === 1) throw Error('Mac 暂未确认核对请求。')
      return { goal, receipt: { mode: 'grounding', route: 'rejected', reason: 'target-unavailable', operationId: params.operationId,
        goalId: goal.id, hostId: null, agentSessionId: null } }
    }
    if (method === 'goal.ls') {
      if (brandGoalScene === 'pending') await new Promise<never>((_resolve, reject) => { rejectBrandGoalRead = () => reject(Error('原目标目录读取尚未确认，已读内容和草稿保留。')) })
      return { goals: densityWorkfacesFixture ? densityGoals : brandGoalScene === 'empty' ? [] : [goal] }
    }
    if (method === 'goal.inspect') return { goal: densityWorkfacesFixture ? densityGoals.find(value => value.id === params.goalId) ?? null : goal, goalContinuations: [] }
    if (method === 'goal.decisions') return { decisions: [] }
    if (method === 'file.read') {
      if (responsiveWorkfaces && params.zoneId === 'zone-resources') {
        if (params.path !== 'BEHAVIOR.md' || JSON.stringify(params.expectedResource) !== JSON.stringify({ hostId: 'host-original', workspaceId: 'workspace-original', workspacePath: fixturePath('mote-resources') })) throw Error('Wrong exact responsive source scope')
        return { resource: { hostId: 'host-original', workspaceId: 'workspace-original', workspacePath: fixturePath('mote-resources'), zoneId: 'zone-resources', zonePath: fixturePath('mote-resources'), path: 'BEHAVIOR.md' }, result: { status: 'read', document: { path: 'BEHAVIOR.md', revision: 'sha256:' + 'c'.repeat(64), content: '# 原始协作资料\n\n先核对原始证据，再决定最小实验。\n\n这份文件在 Space 和知识来源中指向同一位置。\n\n' + Array.from({ length: 18 }, (_, index) => `## 第 ${index + 1} 条观察\n\n保留来源、反例与尚未确认的结果。`).join('\n\n') } } }
      }
      if (params.zoneId !== 'zone-mote' || params.spaceId !== 'mote-original'
        || JSON.stringify(params.expectedResource) !== JSON.stringify({ hostId: 'host-original', workspaceId: 'workspace-original', workspacePath: fixturePath("mote-original") })) throw Error('Wrong original Mote file scope')
      return { resource: { hostId: 'host-original', workspaceId: 'workspace-original', workspacePath: fixturePath("mote-original"), zoneId: 'zone-mote', zonePath: fixturePath("mote-original"), path: params.path },
        result: { status: 'read', document: { path: params.path, revision: 'sha256:' + 'c'.repeat(64),
          content: '# 合作方式\n\n我们围绕你的原始目标继续讨论，先把事实和未知分清，再选本周能验证的一小步。\n\n- 保留原对象、历史和草稿。\n- 需要你回应时说明具体决定。\n- 结果可阅读、可追溯，再由你决定是否接受。' } } }
    }
    if (method === 'topic.category.ls') {
      if (organizationFixture) return { categories: [category, organizationCategory], unavailable: [] }
      if (categoryDirectoryObservation === 'pending') await new Promise<void>(resolve => { releaseCategoryDirectory = resolve })
      if (categoryDirectoryObservation === 'unknown') throw Error('原分类目录的连接暂时不可用。')
      if (categoryDirectoryObservation === 'placeholder') {
        const readError = 'category.md 暂不可读。'
        return { categories: [{ ...category, title: category.categoryId, revision: null, readError }], unavailable: [{
          code: 'TOPIC_CONTENT_UNAVAILABLE', message: readError, recovery: '恢复原文件后重试。', source: category.categoryId,
        }] }
      }
      if (categoryDirectoryObservation === 'recovered')
        return { categories: [{ ...category, title: '复核项目', revision: 'recovered-revision' }], unavailable: [] }
      return { categories: topicDirectoryFixture ? [category, sameNameCategory] : [category], unavailable: [] }
    }
    if (method === 'topic.ls') {
      if (!topicDirectoryFixture) return { topics: organizationFixture && params.categoryId === organizationCategory.categoryId ? [] : [topic], unavailable: [] }
      if (params.categoryId && categoryDirectoryObservation === 'placeholder') throw Error('The exact Topic Category is unavailable. Existing Topics remain available through topic ls.')
      if (params.categoryId) {
        if (scopedTopicDirectoryObservation === 'pending') await new Promise<void>(resolve => { releaseScopedTopicDirectory = resolve })
        if (topicDirectoryObservation === 'recovered' || scopedTopicDirectoryObservation === 'recovered')
          return { topics: params.categoryId === category.categoryId ? [recoveredDirectoryTopic] : [], unavailable: [] }
        const spaceId = params.categoryId === category.categoryId ? category.spaceId : sameNameCategory.spaceId
        return { topics: directoryTopics.filter(value => value.categorySpaceIds.includes(spaceId)), unavailable: [] }
      }
      if (topicDirectoryObservation === 'pending') await new Promise<void>(resolve => { releaseTopicDirectory = resolve })
      if (topicDirectoryObservation === 'unknown') throw Error('原 Topics 目录连接暂时不可用。')
      if (topicDirectoryObservation === 'recovered') return { topics: [recoveredDirectoryTopic], unavailable: [] }
      if (topicDirectoryObservation === 'placeholder') {
        const readError = 'topic.md 暂不可读。'
        return { topics: [{ ...topic, title: topic.topicId, summary: '', readError }], unavailable: [{
          code: 'TOPIC_CONTENT_UNAVAILABLE', message: readError, recovery: '恢复原文件后重试。', source: topic.topicId,
        }] }
      }
      if (topicDirectoryObservation === 'partial') return { topics: topicDirectoryRework ? [] : [topic], unavailable: [{
        code: 'TOPIC_SCOPE_UNCONFIRMED', message: '一个原目录暂未确认。', recovery: '恢复连接后重新查找。',
      }] }
      return { topics: directoryTopics, unavailable: [] }
    }
    if (method === 'topic.inspect') return { topic, unavailable: [] }
    if (method === 'topic.knowledge.ls' || method === 'topic.knowledge.search') return { entries: responsiveWorkfaces ? [responsiveKnowledge(), responsiveSecondKnowledge()] : [knowledge],
      documents: [], unavailable: [], ...(params.includeEntryResources ? { entryResources: [{ topicId: topic.topicId, resource: knowledgeResource }] } : {}) }
    if (method === 'topic.knowledge.read') {
      if (JSON.stringify(params.expectedResource) !== JSON.stringify(knowledgeResource)) throw Error('Wrong original Topic knowledge resource')
      if (responsiveWorkfaces && params.entryId === '33333333-3333-4333-8333-333333333333') return { entry: responsiveSecondKnowledge(), resource: knowledgeResource }
      if (responsiveWorkfaces && params.entryId !== knowledge.entryId) throw Error('Wrong exact responsive knowledge entry')
      return { entry: responsiveKnowledge(), resource: knowledgeResource }
    }
    if (method === 'message.delivery.report') return { stored: true }
    throw Error('Unsupported controlled public method: ' + method)
  }
} as unknown as AgentMuxHostedClient
const alternateReloadCategory = { ...category, categoryId: '33333333-3333-4333-8333-333333333333',
  spaceId: 'alternate-category-space', title: '另一个资料区', directoryPath: fixturePath('alternate-category') }
const alternateReloadClient = {
  ...client,
  runtimeOwnerIdentity: () => ({ runtimeId: 'runtime-independent', ownerInstanceId: 'owner-independent', availability: 'connected' as const }),
  forwardRpc: async (method: string, params: Record<string, unknown>) => {
    if (method === 'topic.category.ls') {
      record(method, { ...params, fixtureSource: 'independent' })
      return { categories: [alternateReloadCategory], unavailable: [] }
    }
    if (method === 'topic.ls' || method === 'topic.inspect') {
      record(method, { ...params, fixtureSource: 'independent' })
      return method === 'topic.ls' ? { topics: [], unavailable: [] } : { topic: null, unavailable: [] }
    }
    return client.forwardRpc!(method as never, params as never)
  }
} as AgentMuxHostedClient
if (!localStorage.getItem('mobile-product-fixture-initialized')) {
  localStorage.setItem('agentmux-mobile-home', densityWorkfacesFixture || exactFirstReadFixture || focusAvailabilityFixture ? 'focus' : 'mote')
  if (attachmentDraftFresh || responsiveFixture || densityWorkfacesFixture || composerFixture || exactFirstReadFixture || pendingDeliveryFixture || mailboxCurrentObservationFixture) {
    await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
    await getDeviceWorkface().confirmHost({ origin: 'http://127.0.0.1', hostId: 'relay-original' })
  } else getDeviceWorkface().confirmHost({ origin: 'http://127.0.0.1', hostId: 'relay-original' })
  localStorage.setItem('mobile-product-fixture-initialized', 'true')
}
if (questionReceiptFixture) await getDeviceWorkface().updatePresentation({ selectedSessionId: waiting.agentSessionId, hostUrl: '', panel: 'conversation' },
  { primary: 'mote', showSession: true, showGoalWork: false, profile: null,
    identity: { name: '资料整理', project: '我的 Mote', mote: { spaceId: 'mote-original' }, context: { spaceId: 'mote-original',
      zoneId: 'zone-mote', tabId: 'tab-mote', regionId: 'region-waiting', workspaceId: 'workspace-mote', displayWorkspaceId: 'workspace-mote',
      groupId: 'group-mote' } } })
if (attachmentDraftFresh || exactFirstReadFresh || pendingDeliveryFixture || mailboxCurrentObservationFixture || agentOperationDetailsFixture) await getDeviceWorkface().updatePresentation({ selectedSessionId: result.agentSessionId, hostUrl: '', panel: 'conversation' },
  { primary: 'focus', showSession: true, showGoalWork: false, identity: { name: '实验建议', project: '并行项目' }, profile: null })
if (moteGroupsFresh) {
  const fact = catalog.motePresentation!.find(value => value.spaceId === 'mote-original')!
  await getDeviceWorkface().updatePresentation({ selectedSessionId: main.agentSessionId, hostUrl: '', panel: 'conversation' },
    { primary: 'mote', showSession: true, showGoalWork: false, identity: { name: '我的 Mote', project: '我的 Mote',
      mote: { spaceId: 'mote-original', name: '我的 Mote', contentReference: fact.content! } }, profile: null, recentMoteSpaceId: 'mote-original',
      moteView: { spaceId: 'mote-original', section: 'discussion', detail: false, directAgent: false } })
}
if (composerFresh) {
  const fact = catalog.motePresentation!.find(value => value.spaceId === 'mote-original')!
  await getDeviceWorkface().updatePresentation({ selectedSessionId: main.agentSessionId, hostUrl: '', panel: 'conversation' },
    { primary: 'mote', showSession: true, showGoalWork: false, identity: { name: '我的 Mote', project: '我的 Mote',
      mote: { spaceId: 'mote-original', name: '我的 Mote', contentReference: fact.content! } }, profile: null, recentMoteSpaceId: 'mote-original',
      moteView: { spaceId: 'mote-original', section: 'discussion', detail: false, directAgent: false } })
  await getDeviceWorkface().editConversation([{ bucket: 'drafts', key: JSON.stringify(['draft', main.agentSessionId]), next: '原 Session B 草稿，独立保留。' }], getDeviceWorkface().recordIdentity())
}
const browserPlatform = createBrowserPlatform()
const platform = { ...browserPlatform, copyText: async (text: string, reportError: (error: unknown) => void) => {
  if (!snapshotClipboard && !agentMenuScene && !joinedNotice) return browserPlatform.copyText(text, reportError)
  record('fixture.copy', { text })
  if (copyFails) { reportError(new Error('原复制回执未确认，原正文保留，可直接重试。')); return false }
  copiedTexts.push(text)
  return true
} }
// Exact controlled page and Host observations exercise the real update UI; they are not live Relay evidence.
const updatePage = { documentId: 'fixture-original-page', buildId: 'fixture-old-build', namespaceDigest: 'sha256:' + 'a'.repeat(64) }
const updateProducer = { devicePrincipalId: 'fixture-original-device', documentId: updatePage.documentId }
const updateLoaded = { ...updatePage, hostId: 'fixture-original-host', hostInstanceId: 'fixture-host-instance', producer: updateProducer,
  occurrenceId: 'fixture-loaded-occurrence', observedAt: 100, receivedAt: 200, accepted: true, reason: null }
const webUpdateObservation: MobileWebPageObservation = { page: updatePage, connected: true,
  loaded: { pending: false, result: updateLoaded, issue: null }, inspection: { pending: false, issue: null,
    result: { hostId: updateLoaded.hostId, hostInstanceId: updateLoaded.hostInstanceId,
      active: { buildId: 'fixture-new-build', digest: 'sha256:' + 'b'.repeat(64), bytes: 100, fileCount: 2, revision: 2 },
      retained: [], retention: 'active-and-previous', operation: null, clients: [updateLoaded],
      client: { target: updateProducer, availability: 'found', loaded: updateLoaded, namespace: 'retained' },
      coverage: { lifetime: 'current-host-instance', operationsRetained: 0, operationsEvicted: 0, loadedRetained: 1, loadedRejected: 0 }, observedAt: 300 } },
  reporter: { inFlight: false, queuedCount: 0, queuedBytes: 0, droppedCount: 0, receipt: null, issue: null },
  refresh: async () => { record('fixture.mobile-assets.inspect') }, retryReports: () => {} }
let releaseSnapshot: (() => void) | undefined
let snapshotReplyLost = false, snapshotClipboard = false
const gatewayObservation: MobileWebPageObservation = { ...webUpdateObservation, assetsManaged: false,
  page: { ...updatePage, namespaceDigest: null }, loaded: { pending: false, issue: null, result: null },
  inspection: { pending: false, issue: null, result: null } }
const verifyWebUpdateConnection = async () => {
  record('fixture.update-connection-preflight')
  if (creationUpdateScene) await new Promise<never>((_resolve, reject) => { rejectUpdatePreflight = () => reject(new Error('Controlled original connection preflight remains unconfirmed.')) })
  return () => connected
}
const agentLocationsOriginal = structuredClone(catalog)
let heldAgentLocation: { wait: Promise<void>; release(): void; signal?: AbortSignal; pending: boolean } | undefined
function TopicReloadUpdateControl() {
  Object.assign(window, { topicReloadSafety: useMobileWebUpdateSafety() })
  return null
}
function Scene() {
  const [, refresh] = useState(0)
  const [densityMount, remountDensity] = useState(0)
  const [unconfirmedClient, setUnconfirmedClient] = useState(false)
  const [alternateReload, setAlternateReload] = useState(false)
  const [snapshotScene, setSnapshotScene] = useState(false)
  const [webUpdateScene, setWebUpdateScene] = useState(topicReloadFixture)
  const [connectScene, setConnectScene] = useState<MobileConnection | null>(null)
  Object.assign(window, { mobileProductScene: {
    acceptExactDirectory: (empty = false) => {
      exactDirectoryEmpty = empty
      exactDirectory = { state: 'ready', hasSnapshot: true }
      if (!empty) for (const session of sessions) publishClientEvent({ type: 'agent-session', session: structuredClone(session) })
      publishExactDirectory(); releaseExactDirectory?.(); releaseExactDirectory = null; exactDirectoryConnecting = null
    },
    failExactDirectory: () => {
      exactDirectory = { state: 'unavailable', hasSnapshot: exactDirectory.hasSnapshot,
        diagnostic: { code: 'CONTROL_UNAVAILABLE', message: '原会话目录读取暂未确认，已读目录和对话保留。' } }
      publishExactDirectory()
    },
    releaseComposerReads: () => { composerRuntimeKnown = true; releaseComposerReads?.(); releaseComposerReads = null },
    prepareCompactNavigation: () => {
      const names = ['Sample Project 业务协作与代码审查', '研究材料与证据核对成员', '原上下文中的实验建议', '视觉方向与实现核对']
      for (const [index, row] of (catalog.agentPresentation ?? []).entries()) {
        row.name = names[index] ?? row.name; row.lastActivityAt = Date.now() - (index + 1) * 86_400_000
      }
      const unknown = catalog.agentPresentation!.find(row => row.agentSessionId === result.agentSessionId)!
      Object.assign(unknown, { state: 'running', stateMark: 'unknown', group: 'idle', detail: 'Original observation is not confirmed.' })
      return names
    },
    prepareWideWorkface: () => { for (const row of catalog.agentPresentation ?? []) if (row.projectGroup) row.projectGroup.hostId = 'host-original' },
    prepareResponsiveWorkfaces: () => {
      responsiveWorkfaces = true
      // The persisted Knowledge parser consumes actual public Topic identities.
      topic.topicId = 'view:topic-original'; knowledge.topicId = topic.topicId
      category.categoryId = '22222222-2222-4222-8222-222222222222'
      const region = catalog.regions.find(value => value.regionId === 'resource-region-1')!
      region.file = { workspaceId: 'workspace-original', path: 'BEHAVIOR.md', zoneRelativePath: 'BEHAVIOR.md' }
      for (const row of catalog.agentPresentation ?? []) if (row.projectGroup) row.projectGroup.hostId = 'host-original'
    },
    prepareAgentLocations: (scene: 'multi' | 'zero' | 'one' | 'unknown' | 'long') => {
      Object.assign(catalog, structuredClone(agentLocationsOriginal))
      for (const region of catalog.regions) {
        if (region.agentSessionId === main.agentSessionId && region.execution) region.execution.hostId = main.hostId
      }
      const original = catalog.locations.find(place => place.regionId === 'region-mote')!
      const other = catalog.locations.find(place => place.regionId === 'region-other')!
      catalog.spaces.find(space => space.spaceId === 'other-space')!.name = '实验计划'
      catalog.spaces.find(space => space.spaceId === 'mote-original')!.name = '实验计划'
      catalog.tabs.find(tab => tab.tabId === 'tab-other')!.name = '日常协作'
      catalog.locations.push({ ...original, spaceId: 'other-space' })
      if (scene === 'zero') catalog.locations = catalog.locations.filter(place => !['region-mote', 'region-other'].includes(place.regionId))
      if (scene === 'one') catalog.locations = catalog.locations.filter(place => place.regionId !== 'region-other')
      if (scene === 'unknown') for (const region of catalog.regions) if (region.agentSessionId === main.agentSessionId) region.execution = null
      if (scene === 'long') {
        catalog.agentPresentation!.find(row => row.agentSessionId === main.agentSessionId)!.name = '把保留完整来源的研究想法整理成下一步小实验'
        catalog.tabs.find(tab => tab.tabId === 'tab-mote')!.name = '一个完整保留原始上下文的研究与实验讨论'
      }
      catalog.tabs.push({ tabId: 'foreign-location-tab', zoneId: null, workspaceId: other.workspaceId, name: '日常协作', regionIds: ['foreign-location-region'] })
      catalog.regions.push({ ...catalog.regions.find(region => region.regionId === 'region-mote')!, tabId: 'foreign-location-tab', regionId: 'foreign-location-region', execution: { hostId: 'another-host', cwd: fixturePath('other') } })
      catalog.locations.push({ ...other, tabId: 'foreign-location-tab', regionId: 'foreign-location-region' })
    },
    holdAgentLocation: () => {
      let release!: () => void
      const wait = new Promise<void>(resolve => { release = resolve })
      heldAgentLocation = { wait, release, pending: true }
    },
    agentLocationStatus: () => heldAgentLocation?.signal && { pending: heldAgentLocation.pending, aborted: heldAgentLocation.signal.aborted },
    releaseAgentLocation: () => heldAgentLocation?.release(),
    invalidateAgentLocation: () => { catalog.locations = catalog.locations.filter(place => place.regionId !== 'region-other') },
    failConversationRead: () => { failConversationRead = true },
    recoverConversationHistory: () => { failConversationRead = false; historyNavigation = 'current' },
    holdConversationRead: () => { pendingConversationRead = Promise.withResolvers<void>() },
    releaseConversationRead: () => { pendingConversationRead?.resolve(); pendingConversationRead = undefined },
    setConversationStatus: (state: typeof conversationStatusScene) => {
      conversationStatusScene = state
      publishClientEvent({ type: 'connection-state', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' } } as AgentMuxClientEvent)
      refresh(value => value + 1)
    },
    setGoalDecisions: (requests: NonNullable<AgentMuxRpcGoal['decisionRequests']>, deny = false) => {
      denyDecision = deny
      decisionGoal = { ...brandOriginalGoal, status: 'in_review', title: '确定本周的小实验', supervisorSessionId: result.agentSessionId,
        grounding: { ...brandOriginalGoal.grounding!, acceptedAt: brandOriginalGoal.updatedAt },
        decisionRequests: requests, updatedAt: Date.now() }
      releaseDecisionRead?.()
    },
    setBrandGoalScene: (scene: 'empty' | 'pending' | 'long' | 'ticket') => {
      brandGoalScene = scene
      Object.assign(goal, structuredClone(brandOriginalGoal))
      if (scene === 'ticket') {
        goal.status = 'in_review'
        goal.resultScope = { submissionId: goal.grounding!.submissionId, ticketOnly: ['criterion-original'] }
      }
      if (scene === 'long') { goal.title = '把研究资料、两个原始想法和保留完整上下文的长目标一起整理成可以开始的小实验'; goal.alignment!.confirmedAt = null }
      if (scene === 'pending') remountDensity(value => value + 1)
    },
    releaseBrandGoalRead: () => { brandGoalScene = 'nonempty'; rejectBrandGoalRead?.(); rejectBrandGoalRead = null },
    configureSetupRetention: (surface: 'welcome' | 'profile') => {
      if (!moteDialogueCapture || !__AGENTMUX_MOBILE_SETUP_RETENTION__) throw Error('The exact real-consumer retention fixtures are required')
      moteDialogueCapture.configureRetention(__AGENTMUX_MOBILE_SETUP_RETENTION__[surface].result)
    },
    releaseSetupRetention: () => moteDialogueCapture!.releaseSetup(),
    setupRetentionIssue: () => moteDialogueCapture!.retentionIssue(),
    prepareMoteStart: async (mode: 'empty' | 'new' | 'history' | 'unknown' | 'policy') => {
      if (!moteDialogueCapture) throw Error('The controlled dialogue scene must be selected explicitly')
      const checkpoint = (await client.readAgentConversation({ hostId: 'host-original', agentSessionId: main.agentSessionId })).window.checkpoint
      const source = moteDialogueCapture.setStartScene(mode, checkpoint), fact = catalog.motePresentation!.find(value => value.spaceId === 'mote-original')!
      Object.assign(fact, { quickMode: mode === 'unknown' ? { status: 'unconfirmed', message: '原主对话配置暂未确认；原对话与草稿保留。' } : { status: 'saved', version: 'sha256:' + 'b'.repeat(64), defaults: source.defaults }, conversation: source.current })
      const empty = mode === 'empty' || mode === 'history'
      const identity = { name: '我的 Mote', project: '我的 Mote', mote: { spaceId: 'mote-original', name: '我的 Mote', facts: fact, contentReference: fact.content! } }
      await getDeviceWorkface().updatePresentation({ selectedSessionId: empty ? null : main.agentSessionId, hostUrl: '', panel: 'conversation' },
        { primary: 'mote', showSession: true, showGoalWork: false, identity: retainObjectReference(identity), profile: null, recentMoteSpaceId: 'mote-original',
          moteView: { spaceId: 'mote-original', section: 'discussion', detail: false, directAgent: false } })
      remountDensity(value => value + 1)
    },
    replaceMoteMain: () => { waiting.pendingInteraction = undefined; moteDialogueCapture!.replaceMain() },
    unconfirmMoteDialogue: () => moteDialogueCapture!.unconfirm(),
    releaseSnapshot: () => releaseSnapshot?.(),
    prepareSnapshot: (loseReply = false) => { snapshotClipboard = true; snapshotReplyLost = loseReply; setSnapshotScene(true) },
    prepareWebUpdate: () => setWebUpdateScene(true),
    rejectTopicReloadWrite: () => { const release = releaseTopicReloadWrite; releaseTopicReloadWrite = undefined; release?.() },
    selectTopicReloadKnowledgeSource: (independent: boolean) => {
      if (!topicReloadFixture) throw Error('Only the Topics reload fixture may change this private connection')
      setAlternateReload(independent)
    },
    activateIndependentManagement: async (active: boolean) => {
      if (!topicReloadFixture) throw Error('Only the Topics reload fixture may switch its private management owner')
      if (active) {
        const owner = getDeviceWorkface(), { record } = owner.snapshot()
        const original = record.topicOrganizationDrafts?.find(value => value.scope.runtimeId === 'runtime-original')
        if (!original?.pending) throw Error('The original pending management request must already be retained')
        const scope = { ...original.scope, runtimeId: 'runtime-independent' }
        const seeded = await owner.editTopicOrganizationDraft(null, { scope, action: {
          kind: 'category-rename', category: retainOrganizationCategory(alternateReloadCategory)
        }, newId: '44444444-4444-4444-8444-444444444444', title: '另一连接的管理草稿', destination: null,
          revision: alternateReloadCategory.revision, spatialRevision: 0, pending: null }, owner.recordIdentity())
        if (!seeded.applied) throw Error('The independent fixture draft was not retained')
      }
      setAlternateReload(active)
    },
    prepareCreationUpdate: () => { creationUpdateScene = true; setWebUpdateScene(true) },
    failCreationUpdatePreflight: () => {
      if (!rejectUpdatePreflight) throw Error('The original update preflight is not pending')
      const reject = rejectUpdatePreflight; rejectUpdatePreflight = null; reject()
    },
    readSavedWorkface: () => new DeviceWorkfaceStore(() => localStorage).snapshot(),
    prepareLegacyTopicReloadDraft: async () => {
      if (!topicReloadFixture) throw Error('Only the Topics reload fixture may seed its previous record format')
      const owner = getDeviceWorkface(), { record } = owner.snapshot()
      const draft = record.knowledgeDrafts?.[0], presentation = record.presentation, topics = presentation?.topics, reference = topics?.knowledge
      if (!draft?.expectedResource || !presentation || !topics || !reference) throw Error('The original bound draft must exist before seeding the legacy fixture')
      const { expectedResource, ...legacy } = draft
      const { expectedResource: _boundReference, ...legacyReference } = reference
      await owner.replaceBackup({ ...record,
        knowledgeDrafts: [{ ...legacy, attempts: legacy.attempts.map(attempt => {
          const { expectedResource: _boundRequest, ...input } = attempt.input
          return { ...attempt, input }
        }) }],
        presentation: { ...presentation, topics: { ...topics, knowledge: { ...legacyReference,
          draftKey: mobileKnowledgeDraftKey(draft.topicId, draft.entryId, draft.scope) } } } })
    },
    prepareCooperationHostBoundaries: () => {
      const original = catalog.regions.find(value => value.regionId === 'region-waiting')!
      const tab = catalog.tabs.find(value => value.tabId === original.tabId)!
      const location = catalog.locations.find(value => value.regionId === original.regionId)!
      tab.regionIds.push('region-waiting-foreign', 'region-waiting-unknown')
      catalog.regions.push({ ...original, regionId: 'region-waiting-foreign', execution: { hostId: 'foreign-host', cwd: '/foreign-original' } })
      const unknown = { ...original, regionId: 'region-waiting-unknown' }; delete unknown.execution
      catalog.regions.push(unknown)
      catalog.locations.push({ ...location, regionId: 'region-waiting-foreign' }, { ...location, regionId: 'region-waiting-unknown' })
      waiting.pendingInteraction = undefined
    },
    prepareCooperationLongNames: () => {
      catalog.spaces.find(value => value.spaceId === 'mote-original')!.name = '一个保留完整名称与原团队身份的产品研究协作搭档'
      catalog.agentPresentation!.find(value => value.agentSessionId === main.agentSessionId)!.name = '协调方案与保留完整工作上下文的主 Agent'
      catalog.agentPresentation!.find(value => value.agentSessionId === waiting.agentSessionId)!.name = '负责资料阅读、证据核对与长名称展示的研究成员'
      catalog.agentPresentation!.find(value => value.agentSessionId === waiting.agentSessionId)!.stateLabel = '等待你的原请求答复'
    },
    prepareQuietRunStatus: () => {
      const unknown = catalog.agentPresentation!.find(value => value.agentSessionId === result.agentSessionId)!
      const current = catalog.agentPresentation!.find(value => value.agentSessionId === main.agentSessionId)!
      Object.assign(unknown, { group: 'idle', state: 'disconnected', stateMark: 'unknown', presenceUnknown: true,
        stateLabel: 'Run not observed', detail: '本次未取得原会话的运行状态。原会话和工作面仍然保留。', project: current.project, projectGroup: current.projectGroup })
      const attention = catalog.agentPresentation!.find(value => value.agentSessionId === waiting.agentSessionId)!
      Object.assign(attention, { stateMark: 'attention', stateLabel: '权限请求', presenceUnknown: true })
      Object.assign(catalog.agentPresentation!.find(value => value.agentSessionId === claude.agentSessionId)!,
        { group: 'attention', state: 'error', stateMark: 'error', stateLabel: '出错', presenceUnknown: true })
      const tab = catalog.tabs.find(value => value.tabId === 'tab-mote')!
      tab.regionIds.push('region-result-mote')
      catalog.regions.push({ ...catalog.regions.find(value => value.regionId === 'region-result')!, tabId: tab.tabId, regionId: 'region-result-mote' })
      catalog.locations.push({ ...catalog.locations.find(value => value.regionId === 'region-mote')!, regionId: 'region-result-mote' })
    },
    setPermissionReceiptStage: (stage: typeof permissionReceiptStage) => { permissionReceiptStage = stage },
    /** Core settles the answered request: the pending interaction closes and the row leaves attention. */
    settleWaitingAnswer: () => {
      waiting.pendingInteraction = undefined
      const row = catalog.agentPresentation!.find(value => value.agentSessionId === waiting.agentSessionId)!
      Object.assign(row, { group: 'working', state: 'working', stateMark: 'working', stateLabel: '执行中' })
      publishClientEvent({ type: 'agent-session', session: structuredClone(waiting) } as AgentMuxClientEvent)
    },
    /** The capture's later steps open the same waiting request again. */
    restoreWaitingRequest: () => {
      // Core issues a new request after the answered one closes; the same id would be the old request.
      waiting.pendingInteraction = structuredClone(waitingRequest)
      Object.assign(waiting.pendingInteraction!.request, { id: 'request-next', permissionHook: { receiptId: 'request-next' } })
      const row = catalog.agentPresentation!.find(value => value.agentSessionId === waiting.agentSessionId)!
      Object.assign(row, { group: 'attention', state: 'waiting', stateMark: 'attention', stateLabel: '需要你回应' })
      publishClientEvent({ type: 'agent-session', session: structuredClone(waiting) } as AgentMuxClientEvent)
    },
    prepareFocusState: () => {
      catalog.agentPresentation![1]!.stateMark = 'unknown'
      catalog.agentPresentation![1]!.stateLabel = 'Activity not confirmed'
      const completed = catalog.agentPresentation!.find(row => row.agentSessionId === result.agentSessionId)!
      Object.assign(completed, { group: 'results', state: 'done', stateMark: 'results', stateLabel: 'Result', recovery: 'pending' })
    },
    prepareDirectoryNotices: () => {
      const reason = '部分项目资料读取未完成。已知的项目和对话仍可继续使用，可重新读取目录。\n[SOURCE_UNAVAILABLE] Host=host-original; Space=other-space; request=directory-original-read. 完整技术原因保留在同一对象。'
      catalog.spaces.find(value => value.spaceId === 'other-space')!.issue = reason
      catalog.spaces.find(value => value.spaceId === 'mote-original')!.issue = reason
      const [current, attention, old, ...others] = catalog.agentPresentation!
      attention!.projectGroup = current!.projectGroup
      attention!.stateMark = 'attention'; attention!.stateLabel = '需要你回应'
      catalog.agentPresentation = [attention!, current!, old!, ...others,
        { agentSessionId: 'retained-directory-session', name: '待接回的资料整理', project: '归属未确认', detail: '当前会话资料暂不可读；原身份与位置保留。',
          group: 'idle', state: 'disconnected', stateMark: 'unknown', stateLabel: '状态未确认', presenceUnknown: true, providerId: '', recap: null }]
    },
    setDirectoryReadFailure: (value: boolean) => { directoryReadFails = value },
    setFocusPresentationAvailable: (value: boolean) => { focusPresentationMissing = !value },
    resolveDirectoryIssues: () => { directoryReadFails = false; for (const space of catalog.spaces) delete space.issue },
    unconfirmSelectedMetadata: () => {
      missingSessionMetadata = true
      publishClientEvent({ type: 'connection-state', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' } } as AgentMuxClientEvent)
    },
    prepareAgentMenu: () => { agentMenuScene = true; catalog.agentPresentation![0]!.name = menuAgentName },
    prepareAuxiliaryDensity: () => { auxiliaryDensityScene = true; agentMenuScene = true },
    appendAuxiliaryReply: (text: string) => {
      auxiliaryReplies.push(text)
      for (const invalidate of auxiliaryObservers) invalidate()
      return auxiliaryObservers.size
    },
    prepareLocalConversationControls: () => {
      if (typeof client.signalAgent !== 'function') throw Error('The working draft must observe interrupt attempts')
      // Permission control belongs to the connected original Runtime. The
      // general directory fixture also includes foreign, read-only members.
      for (const session of [main, result]) {
        session.hostId = 'local'
        for (const region of catalog.regions) {
          if (region.agentSessionId === session.agentSessionId && region.execution) region.execution.hostId = 'local'
        }
      }
    },
    holdNextPosture: () => { holdNextPosture = true },
    settlePosture: () => settlePosture?.(),
    prepareDensity: () => {
      densityScene = true; agentMenuScene = true
      const provider = __AGENTMUX_MOBILE_PROVIDER_CATALOG__.find(value => value.postureControl)
      if (!provider) throw Error('Original Provider catalog with posture control is required')
      main.providerId = provider.id
      main.semanticStatus = { state: 'working', source: 'native-hook', observedAt: Date.now() }
      catalog.agentPresentation![0]!.name = menuAgentName
      catalog.agentPresentation![0]!.providerId = provider.id
      return provider.postureControl
    },
    seedDensityRetainedUpload: async () => {
      const upload = { runtimeId: 'runtime-original', identity: { hostId: main.hostId, agentSessionId: main.agentSessionId,
        expectedRun: main.run, operationId: 'original-unknown-density-upload', name: '原资料截图.png', mimeType: 'image/png', byteLength: 128, revision: 'sha256:' + 'a'.repeat(64) },
        phase: 'unknown' as const, issue: '原上传回执未确认，原文件与正文保留。\n原 Host 是否保存尚未确认；请核对同一操作，不会自动重传。[UPLOAD_RESULT_UNKNOWN]' }
      await getDeviceWorkface().retainFileUpload(upload)
      remountDensity(value => value + 1)
      return upload
    },
    setCopyFailure: (value: boolean) => { copyFails = value },
    seedMenuDirectory: (count: number) => {
      main.turnUsage = { inputTokens: 12500, outputTokens: 4200, totalTokens: 16700, observedAt: 1, scope: 'response',
        context: { usedTokens: 52700, capacityTokens: 200000 }, cumulative: { scope: 'native-session', inputTokens: 178000, outputTokens: 42000, totalTokens: 220000 } }
      const populated = sessions.filter(session => session.agentSessionId.startsWith('population-agent-')).length
      for (let index = populated; index < count; index++) {
        const id = 'population-agent-' + index, owner = 'population-mote-' + Math.floor(index / 5), zone = owner + '-zone', tab = owner + '-tab', region = id + '-region'
        const value = original(id); sessions.push(value)
        if (index % 5 === 0) {
          const mote = Math.floor(index / 5) % 2 === 0
          catalog.spaces.push({ spaceId: owner, name: '协作项目 ' + Math.floor(index / 5), kind: mote ? 'mote' : 'folder', hostId: 'host-original', directoryPath: fixturePath(owner), projectId: null })
          catalog.zones.push({ zoneId: zone, workspaceId: 'workspace-original', kind: 'directory', hostId: 'host-original', directoryPath: fixturePath(owner), branch: null })
          catalog.bindings.push({ spaceId: owner, zoneId: zone })
          catalog.tabs.push({ tabId: tab, zoneId: zone, workspaceId: 'workspace-original', name: '原讨论', regionIds: [] })
          if (mote) {
            catalog.appearance!.push({ spaceId: owner, preset: 'primary-mote' })
            catalog.motePresentation!.push({ spaceId: owner, content: null, quickMode: { status: 'missing' }, conversation: null })
          }
        }
        catalog.tabs.find(value => value.tabId === tab)!.regionIds.push(region)
        catalog.regions.push({ regionId: region, tabId: tab, kind: 'agent', agentSessionId: id, runId: value.run.runId, execution: { hostId: 'host-original', cwd: fixturePath(owner) } })
        catalog.locations.push({ spaceId: owner, zoneId: zone, workspaceId: 'workspace-original', displayWorkspaceId: 'display-original', groupId: 'group-' + owner, tabId: tab, regionId: region })
        catalog.agentPresentation!.push({ agentSessionId: id, name: '资料协作 ' + index, project: '协作项目 ' + Math.floor(index / 5), group: 'working', state: 'working', providerId: 'codex', detail: '保持原协作记录', projectGroup: { key: owner, name: '协作项目 ' + Math.floor(index / 5), spaceId: owner, projectId: owner, hostId: 'local' } })
      }
      // Count actual predicate work without changing Array.some semantics or the production source.
      const some = Array.prototype.some
      Object.defineProperty(catalog.regions, 'some', { configurable: true, value: function(predicate: (value: unknown, index: number, source: unknown[]) => unknown, receiver?: unknown) {
        return some.call(this, (value: unknown, index: number, source: unknown[]) => { directoryComparisons++; return predicate.call(receiver, value, index, source) })
      } })
    },
    resetDirectoryWork: () => { directoryComparisons = 0 },
    holdInspection: () => { inspectWait = new Promise<void>(resolve => { inspectRelease = resolve }) },
    releaseInspection: () => { inspectRelease?.(); inspectWait = null; inspectRelease = null },
    failInspection: (value: boolean) => { inspectFails = value },
    unconfirmMoteBindings: () => {
      const tab = catalog.tabs.find(tab => tab.tabId === 'tab-mote')!
      tab.issue = 'The original Agent binding is unconfirmed; its saved workface is preserved.'
      for (const region of catalog.regions) if (region.tabId === tab.tabId && region.kind === 'agent') region.agentSessionId = null
      catalog.motePresentation!.find(value => value.spaceId === 'mote-original')!.conversation = null
    },
    setPromptReadFailure: (fail: boolean) => { promptReadFails = fail },
    seedCreationRecovery: async () => {
      const owner = getDeviceWorkface()
      const intent = { runtimeId: 'runtime-original', deviceHostId: owner.snapshotIdentity().host?.hostId ?? null,
        input: { operationId: 'original-unconfirmed-creation', content: { kind: 'new-agent' as const, executorId: 'fixture-original', prompt: '核对原资料，保留依据和未确认项。' },
          destination: { spaceId: 'mote-resources', zoneId: 'zone-resources', newTab: true as const }, focus: false as const }, phase: 'unknown' as const }
      await owner.retainAgentCreate(intent, owner.recordIdentity())
      return intent
    },
    seedSpatialRecovery: async () => {
      const owner = getDeviceWorkface(), runtimeId = client.runtimeOwnerIdentity!()!.runtimeId!, deviceHostId = owner.snapshot().record.host?.hostId ?? null
      for (const [operationId, destination] of [
        ['retained-new-tab', { spaceId: 'mote-resources', zoneId: 'zone-resources', newTab: true }],
        ['retained-launcher', { spaceId: 'mote-resources', zoneId: 'zone-resources', tabId: 'resource-tab-0', regionId: 'resource-region-0' }]
      ] as const) await owner.retainAgentCreate({ runtimeId, deviceHostId,
        input: { operationId, content: { kind: 'new-agent', executorId: 'fixture-original', prompt: '保留原意图，不自动重放。' }, destination, focus: false }, phase: 'unknown' }, owner.recordIdentity())
    },
    seedGoalRecovery: async () => {
      const owner = getDeviceWorkface()
      const item = { runtimeId: 'runtime-original', ownerInstanceId: 'owner-original', deviceHostId: 'host-original', origin: location.origin,
        method: 'goal.delete' as const, request: { goalId: '原目标-已删除', operationId: 'original-goal-operation', confirmation: 'delete' } }
      await owner.retainGoalRequest(item, owner.recordIdentity())
      return item
    },
    holdGoalRecoveryWrite: async () => {
      const saved = await getDeviceWorkface().preparePageReload()
      if (!saved()) throw Error('The original workface must be stable before the controlled write failure')
      const original = indexedDB.open.bind(indexedDB)
      let held = false
      indexedDB.open = ((name: string, version?: number) => {
        if (name !== 'agentmux-device-workface-write-lock' || held) return original(name, version)
        held = true
        return {} as IDBOpenDBRequest
      }) as typeof indexedDB.open
    },
    unknownNext: () => { unknownNext = true },
    setPendingDelivery: (status: typeof nextPendingDelivery) => { nextPendingDelivery = status },
    holdPendingDelivery: () => {
      let release!: () => void
      const wait = new Promise<void>(resolve => { release = resolve })
      heldPendingDelivery = { wait, release }
    },
    releasePendingDelivery: () => {
      heldPendingDelivery?.release()
      heldPendingDelivery = undefined
    },
    omitNextPendingObservation: () => { omitPendingObservation = true },
    pendingDeliverySaved: async () => (await getDeviceWorkface().preparePageReload())(),
    advancePendingWait: (operationId: string) => {
      const current = pendingDeliveries.get(operationId)
      if (current?.receipt.status !== 'waiting') throw Error('Expected an existing wait')
      const ref = { ...current.receipt.ref, waitGeneration: current.receipt.ref.waitGeneration + 1 }
      current.receipt = { ...current.receipt, ref, control: { ...current.receipt.control, ref } }
      for (const listener of listeners) listener({ type: 'agent-input', receipt: current.receipt })
      return ref
    },
    confirmPendingDelivery: (operationId: string) => {
      const current = pendingDeliveries.get(operationId)
      if (!pendingDeliveryFixture || current?.receipt.status !== 'unknown') throw Error('The original controlled input must already be dispatch-authorized')
      const receipt = terminalInputReceipt({ ...current.prompt, operationId, expectedRun: current.receipt.key.expectedRun })
      pendingDeliveries.set(operationId, { ...current, receipt })
      for (const listener of listeners) listener({ type: 'agent-input', receipt })
    },
    /** A fresh phone with no saved workface, before any connection. */
    showConnectScene: async (connection: MobileConnection) => { await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()); setConnectScene(connection) },
    /** Before a connection there is no Host appearance subscription; apply the same observed theme document directly. */
    applyConnectAppearance: (mode: 'dark' | 'light') => {
      const { values } = appearanceSnapshot(mode)
      return updateObservedTheme({ ...(values.theme as object), id: values.themeId } as ThemeDocument, mode, window).applied
    },
    setAppearance: (mode: 'dark' | 'light') => { appearanceSubscriber?.onEvent({ type: 'snapshot', data: appearanceSnapshot(mode) }) },
    setTopicDirectoryObservation: (observation: typeof topicDirectoryObservation) => {
      topicDirectoryObservation = observation
      if (observation !== 'pending') { releaseTopicDirectory?.(); releaseTopicDirectory = null }
    },
    setScopedTopicDirectoryObservation: (observation: typeof scopedTopicDirectoryObservation) => {
      scopedTopicDirectoryObservation = observation
      if (observation !== 'pending') { releaseScopedTopicDirectory?.(); releaseScopedTopicDirectory = null }
    },
    setCategoryDirectoryObservation: (observation: typeof categoryDirectoryObservation) => {
      categoryDirectoryObservation = observation
      if (observation !== 'pending') { releaseCategoryDirectory?.(); releaseCategoryDirectory = null }
    },
    offline: () => { connected = false; refresh(value => value + 1) },
    reconnect: () => { connected = true; refresh(value => value + 1) },
    setUnconfirmedClient: (value: boolean) => { connected = !value; setUnconfirmedClient(value) },
    holdFileUpload: () => { holdFileUpload = true },
    releaseFileUpload: () => { releaseFileUpload?.() },
    setMailboxAdmissionUnavailable: (unavailable: boolean) => { mailboxAdmissionUnavailable = unavailable },
    appearanceReady: () => Boolean(appearanceSubscriber),
    facts: () => ({ calls, dialogue: moteDialogueCapture?.facts(), record: getDeviceWorkface().snapshot().record, directoryComparisons, directoryFacts: catalog.regions.length + catalog.locations.length + catalog.spaces.length,
      exactFirstRead: exactFirstReadFixture ? { observation: structuredClone(exactDirectory), empty: exactDirectoryEmpty, retryPending: exactDirectoryConnecting !== null } : null,
      densityFixture: densityWorkfacesFixture ? { goals: densityGoals, sessions, catalog } : null,
      directoryScope: { sessions: sessions.length, regions: catalog.regions.length, locations: catalog.locations.length, spaces: catalog.spaces.length, motes: catalog.spaces.filter(owner => owner.kind === 'mote').length },
      menuAgentName, expectedReply: ordinaryReply, auxiliaryRecords: auxiliaryDensityScene ? auxiliaryDensityTimeline(main) : null, copiedTexts, joinedNotice, controlledCopy: agentMenuScene || joinedNotice !== null, controlledSdk: true, physicalPhone: false,
      focusPresentation: catalog.agentPresentation?.map(row => ({ agentSessionId: row.agentSessionId, name: row.name })),
      intendedOccurrence: catalog.locations.find(location => location.regionId === 'region-mote'), sessionIds: sessions.map(session => ({ sessionId: session.agentSessionId, runId: session.run.runId })) })
  } })
  if (connectScene) return <MobileApp key={'connect-' + connectScene.state + String(connectScene.paired)} client={null} connection={connectScene} platform={platform}
    connectionPanel={connectScene.paired === false ? undefined : connectScene.state === 'unavailable' ? <><p>请核对 Mac 的连接与授权，修复后重新检查。</p><button type="button">重新检查连接</button></> : <p>连接会自动恢复。Mac 和手机保持在同一局域网即可。</p>} />
  const app = <MobileApp key={densityMount} restoreWorkface={restoreGoalDecision || attachmentDraftFixture || restoreResponsiveWorkface || composerFixture || exactFirstReadFixture || moteGroupsFixture || pendingDeliveryFixture || mailboxCurrentObservationFixture || agentOperationDetailsFixture} client={unconfirmedClient ? null : alternateReload ? alternateReloadClient : client} connection={connected ? { state: 'connected', message: '已连接原 Host', ...(conversationStatusScene === 'parallel' ? { issue: '原连接观察暂未确认 [CONNECTION_OBSERVATION_FAILED]' } : {}) } : { state: 'disconnected', message: '连接中断；原工作面与草稿保留。' }} platform={platform} webObservation={snapshotScene ? gatewayObservation : webUpdateScene ? webUpdateObservation : null} />
  return webUpdateScene || pendingDeliveryFixture ? <MobileWebUpdateSafetyProvider verifyConnection={verifyWebUpdateConnection}>{app}{topicReloadFixture && <TopicReloadUpdateControl />}</MobileWebUpdateSafetyProvider> : app
}
createRoot(document.getElementById('root')!).render(<Scene />)
