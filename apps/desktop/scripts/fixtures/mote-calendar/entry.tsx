import { schedulePreviewImage } from '../agent-schedules/preview.mjs'
import { motePresenceSourceId, sameMotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { fixtureEpoch as _batchFixtureEpoch } from "../../../../../test/fixture-values.mjs"
import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { DateTime } from 'luxon'
import { createWorkspaceLayout } from '@agentmux/layout'
import type { ContextSubscription, UserContextParamsMap, AutomationHookParamsMap, AgentMuxRpcParams, AgentMuxRpcResult, ContinuousProgressLoop, ContinuousProgressTarget, FileReadResult,
  MoteDirectParamsMap, MoteGroupMessage, MoteGroupParamsMap, MoteGroupSummary, ScheduleParamsMap } from '@agentmux/core'
import { parseMoteGroupResult } from '@agentmux/core/mote/group'
import { parseMoteDirectResult } from '../../../../../packages/core/src/mote/direct'
import { moteScheduleInputOperationId, scheduleRequestDigest, matchesScheduleList, validateScheduleRpcResult, type ScheduleHistoryEntry, createScheduleHistoryBuckets } from '@agentmux/core/schedule-rpc'
import { continuousProgressRequestDigest } from '@agentmux/core/continuous-progress-scheduler'
import { parseMoteChatResult } from '@agentmux/core/mote-chat'
import { parseConnectionResult } from '@agentmux/core/connections'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import { AgentSessionComposer } from '../../../src/renderer/src/components/AgentSessionComposer'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { SurfaceToolDock } from '../../../src/renderer/src/components/SurfaceToolDock'
import { ToolsToggle, useWindowSidebarLayout, WindowSidebarLayoutContext } from '../../../src/renderer/src/components/TopRowChrome'
import { MoteSpaceFrame } from '../../../src/renderer/src/components/MoteSpaceFrame'
import { SpaceContentPresentationContext, useSpaceContentPresentationOwner } from '../../../src/renderer/src/lib/space-content-presentation'
import { MoteFilesTool } from '../../../src/renderer/src/components/MoteFilesTool'
import { MoteProfilePopover } from '../../../src/renderer/src/components/MoteProfilePopover'
import { SettingsNavigation } from '../../../src/renderer/src/components/SettingsNavigation'
import { WindowOverlayHost } from '../../../src/renderer/src/components/WindowOverlayHost'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { useLauncherState } from '../../../src/renderer/src/lib/launcher-state'
import { scheduleOccurrenceDraftKey } from '../../../src/renderer/src/lib/schedule-draft'
import { createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { scratchTopicsScope } from '../../../src/renderer/src/lib/scratch-topic-snapshots'
import { useMoteWorkfaceScope } from '../../../src/renderer/src/lib/mote-workface'
import { DEFAULT_MOTE_BEHAVIOR, serializeMoteBehaviorDocument, type MoteBehaviorDraft } from '../../../src/renderer/src/lib/mote-behavior'
import { DEFAULT_MOTE_SOUL, PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName, DEFAULT_MOTE_MEMORY } from '@agentmux/host/mote-model'
import { directoryIdentity, homeZoneId } from '../../../src/shared/space-addresses'
import type { Demand, MoteGroupClientMethod, ScratchTopicSnapshot, SessionSnapshot, WorkspaceRecord } from '../../../src/shared/contracts'
import { moteDirectCapture } from '../../../../../packages/client-ui/test/fixtures/mote-direct'
import '../../../src/renderer/src/styles/index.css'
import './scene.css'

// No preload is installed. All transport replies below belong to this one private Renderer.
if (Object.hasOwn(window, 'agentmux')) throw new Error('A live Desktop preload must never enter this visual fixture.')
const workspacePath = new URLSearchParams(location.search).get('workspacePath')
if (!workspacePath || !workspacePath.includes('/capture-')) throw new Error('An exact private capture workspace is required.')
const scenario = new URLSearchParams(location.search).get('scenario')
const discussionFilesProof = scenario === 'discussion-files'
const occurrenceProof = scenario === 'calendar-occurrences'
const hookProof = scenario === 'calendar-hooks'
const contextProof = scenario === 'calendar-context'
const densityProof = scenario === 'calendar-density' || hookProof
const assignmentProof = scenario === 'calendar-assignments'
const subscriptionProof = scenario === 'calendar-subscriptions'
const navigationProof = contextProof || discussionFilesProof || scenario === 'companion-navigation' || densityProof || occurrenceProof || assignmentProof || subscriptionProof
mountThemeRuntime(window, { appAppearance: 'dark' })
const workspace: WorkspaceRecord = { id: SCRATCH_WORKSPACE_ID, hostId: 'local', path: workspacePath, name: 'Motes', kind: 'folder' }
const rootPath = scratchTopicDirectoryName(PMO_TEAMS_TOPIC_ID)
const topic: ScratchTopicSnapshot = { id: PMO_TEAMS_TOPIC_ID, title: 'Mote', summary: 'A small working result, then the next decision.',
  directoryPath: workspacePath + '/' + rootPath, physicalDirectoryPath: workspacePath + '/' + rootPath,
  confirmedDirectoryPaths: [workspacePath + '/' + rootPath], identityDirectoryPath: workspacePath + '/' + rootPath,
  topicPath: workspacePath + '/' + rootPath + '/topic.md', collaborators: [] }
const spaceId = directoryIdentity(workspace.hostId, topic.directoryPath), zoneId = homeZoneId(spaceId), groupId = 'calendar-private-group'
const now = Date.now(), day = 86_400_000, minute = 60_000
const civil = (instant: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant)
const nine = (instant: number) => new Date(civil(instant) + ("T" + new Date(_batchFixtureEpoch(0, 32400)).toISOString().slice(11, 19) + "+" + new Date(_batchFixtureEpoch(0, 28800)).toISOString().slice(11, 16))).getTime()
const nextNine = nine(now) > now ? nine(now) : nine(now + day)
const sessions: Extract<SessionSnapshot, { kind: 'agent' }>[] = [0, 1].map(index => ({ id: 'calendar-renderer-session-' + index, kind: 'agent', providerId: 'fixture', executorId: 'fixture', hostId: 'local',
  workspacePath: topic.directoryPath, label: index ? 'Research follow-up' : 'Project decisions', createdAt: now - day, updatedAt: now, agentSessionUpdatedAt: now,
  processState: 'running', latestOutputBytes: 0, status: { state: 'waiting', source: 'native-hook', observedAt: now },
  capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
  control: { kind: 'agent', hostId: 'local', agentSessionId: 'calendar-core-session-' + index, run: { runId: 'calendar-private-run-' + index } } }))
const tabs = sessions.map((session, index) => ({ ...createWorkbenchTab('calendar-tab-' + index,
  { kind: 'agent', phase: 'attached', regionId: 'calendar-region-' + index, workspaceId: workspace.id, sessionId: session.id }, session.label),
  topicId: topic.id, space: { spaceId, zoneId } }))
const targets: ContinuousProgressTarget[] = sessions.map(session => ({ hostId: session.hostId, agentSessionId: session.control.agentSessionId,
  providerId: session.providerId, workspacePath: session.workspacePath }))
const initialDrafts = { [sessions[0]!.id]: '先保留这个手动草稿：等我确认方案再继续。', [sessions[1]!.id]: '这段研究追问还没发送。' }
const goal: Demand = { id: 'mote-workspace-experiment', title: '把第一个小实验做好', description: '比较两份有来源的调研，留下可以检查的选择。',
  sessionIds: [sessions[0]!.id], assigneeSessionIds: [], supervisorSessionId: null, participations: [],
  status: 'in_progress', priority: 'normal', projectId: null, projectName: null, executorId: null,
  tags: [], plannedStartAt: null, targetAt: null, parentDemandId: null, activities: [], decisions: [], createdAt: now, updatedAt: now,
  alignment: { revision: 1, confirmedAt: now, summary: '先做一个可验证的结果，再决定下一步。', criteria: [{ id: 'sources', text: '保留原始证据和仍需确认的问题。' }], openQuestions: [] } }
const calls: { method: string; params: unknown }[] = [], opened: string[] = []
let mode = 'populated', lostCreate = false, listUnknown = false, noteUnknown = false, generation = 0
let ideasDirectoryUnknown = scenario === 'ideas'
const policies = { gap: 'skip' as const, fold: 'earlier' as const, monthEnd: 'clamp' as const, overdue: 'latest' as const }
const calendar = { kind: 'daily' as const, time: (new Date(_batchFixtureEpoch(0, 32400)).toISOString().slice(11, 16)), timezone: 'Asia/Shanghai', policies }
const make = (id: string, index: number, prompt: string, due: number, rest: Partial<ContinuousProgressLoop> = {}): ContinuousProgressLoop => ({ ...targets[index]!,
  loopId: id, creationOperationId: 'original-' + id, futureIntentId: 'private-intent-' + id, revision: 2, intervalMs: 60_000, calendar, prompt, status: 'active', nextCheckAt: due, ...rest })
const assignmentMote = { spaceId, zoneId, expectedResource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path } }
if (contextProof) {
  const list: ContextSubscription[] = ['design-reviews','product-research','archive-design-review-2026-project-leads'].map((channelId,i) => ({
    subscriptionId:'sub-'+i, target:assignmentMote, userId:'local', active:true, receiving:i !== 1, deliveryRevision:2,
    source:{ adapterId:'chat',accountId:'studio',channelId }, reviewed:i === 0 ? 42 : 0, pending:i === 0,
    scope:i === 0 ? { read:'summary' } : i === 1 ? { read:'metadata' } : { read:'full',range:{ from:nextNine-day,to:nextNine } },
    more:false, collectedAt:null, issue:null
  }))
  api.userContext.call = (async (method:string,params:UserContextParamsMap['context.delivery']) => {
    if (!sameMotePreferencesTarget(params.target,assignmentMote)) throw new Error('Unexpected Home')
    calls.push({ method,params })
    if (method === 'context.ls') return { subscriptions:list.slice(),next:null }
    const index = list.findIndex(item => item.subscriptionId === params.subscriptionId)
    const original = list[index]
    if (method !== 'context.delivery' || !original || original.deliveryRevision !== params.expectedRevision)
      throw new Error('Unexpected subscription or revision')
    return list[index] = { ...original,receiving:params.receiving,deliveryRevision:params.expectedRevision+1 }
  }) as typeof api.userContext.call
}
api.automation.call = (async (method: string, params: AutomationHookParamsMap['automation.history']) => {
  if (!sameMotePreferencesTarget(params.target, assignmentMote)) throw new Error('PRIVATE_FIXTURE_AUTOMATION_MISMATCH')
  calls.push({ method, params })
  if (method === 'automation.hits' && 'receiptId' in params && params.receiptId === 2) return {
    receiptId: 2, source: { adapterId: 'preview', accountId: 'local', channelId: 'design' }, items: [
      { sequence: 80, state: 'current', preview: 'Can we review the updated mockups this afternoon?' },
      { sequence: 81, state: 'unavailable', issue: 'Message deleted' },
      { sequence: 82, state: 'current', issue: 'Only metadata was retained.' }
    ], next: 82
  }
  if (method !== 'automation.history') throw new Error('PRIVATE_FIXTURE_AUTOMATION_MISMATCH')
  const events = hookProof ? [34, 12].map((offset, index) => ({
    id: 2 - index, at: nine(now - day) + offset * minute, subscriptionId: 'ctx-6efc4ee5-68b0-4fb7-b531-f35c76717119',
    scheduleId: index ? 'maintenance' : 'group-automation', submissionId: index ? 'heartbeat-input-1' : 'automation-input-2', through: 87 - index,
    ...(!index && { execution: { event: 'group', status: 'accepted', revision: 3, count: 8, destination: { kind: 'agent', agentId: 'member-automation' },
      agentSessionId: sessions[0]!.control.agentSessionId } })
  })).filter(event => event.at >= params.from && event.at < params.to) : []
  if (!params.bucketStarts || !events.length) return { events, next: null, buckets: [] }
  const from = params.bucketStarts.findLast(start => start <= events[0]!.at)!
  return { events: [], next: null, buckets: [{ from, count: events.length, firstAt: events.at(-1)!.at, lastAt: events[0]!.at }] }
}) as typeof api.automation.call
function scheduleDestination(params: ScheduleParamsMap['schedule.create'] | ScheduleParamsMap['schedule.subscribe']) {
  if (params.mote) {
    if (!sameMotePreferencesTarget(params.mote.target, assignmentMote)) throw new Error('PRIVATE_FIXTURE_MOTE_MISMATCH')
    return { hostId: workspace.hostId, workspacePath: topic.directoryPath, agentSessionId: '', providerId: '',
      moteWork: { kind: 'internal' as const, mote: params.mote.target, thread: params.mote.thread ?? 'reuse' } }
  }
  assertTarget(params.target)
  return { ...params.target, futureIntentId: 'private-intent-' + generation }
}
const directFixture = assignmentProof ? moteDirectCapture(assignmentMote, now) : null
const assignmentPeer = directFixture?.list.threads[0]!.participants[1]!.target
const groupAssignment: MoteGroupMessage = { id: 'calendar-original-group-assignment', groupId: 'calendar-public-work', sequence: 1,
  createdAt: now - minute, body: '请把发布前还需要确认的事项放回群里。', author: { kind: 'mote', moteId: spaceId, name: '协调 Mote' },
  deliveries: [{ moteId: 'assigned-mote', operationId: 'calendar-group-delivery', status: 'accepted' }] }
const groupReply: MoteGroupMessage = { id: 'calendar-original-group-report', groupId: groupAssignment.groupId, sequence: 2,
  createdAt: now - minute / 2, body: '名单已确认。发布前只剩一项签核。', author: { kind: 'mote', moteId: 'assigned-mote', name: '资料整理' },
  deliveries: [], replyToMessageId: groupAssignment.id }
const groupFixture: MoteGroupSummary | null = assignmentPeer ? {
  id: groupAssignment.groupId, name: '发布准备', revision: 1, avatarMoteIds: [], announcement: null, topic: null, lastMessage: groupReply,
  members: [
    { moteId: spaceId, name: '协调 Mote', target: assignmentMote, state: 'active', role: 'admin', thread: null },
    { moteId: assignmentPeer.spaceId, name: '资料整理', target: assignmentPeer, state: 'active', role: 'member', thread: null },
  ]
} : null
function sceneRecords(): ContinuousProgressLoop[] {
  if (occurrenceProof) {
    const next = Math.floor(now / minute) * minute + 3 * minute
    const zone = 'America/New_York'
    const original = make('editable-occurrence', 0, 'Review the next project milestone', next,
      { calendar: { ...calendar, timezone: zone, time: DateTime.fromMillis(next, { zone }).toFormat('HH:mm') } })
    if (new URLSearchParams(location.search).get('variant') !== 'changed') return [original]
    const at = next + 17 * minute
    return [{ ...original, nextCheckAt: at, revision: 2,
      occurrenceOverrides: { anchorAt: next, entries: [{ originalAt: next, at }] } }]
  }
  if (directFixture && assignmentPeer) {
    const occurrenceAt = now - 2 * minute
    const arranged = (loopId: string, prompt: string, work: NonNullable<ContinuousProgressLoop['moteWork']>, conversationId: string, messageId: string) =>
      make(loopId, 0, prompt, nextNine, { futureIntentId: undefined, moteWork: work, lastOccurrenceAt: occurrenceAt, lastOutcome: 'sent',
        lastMotePublication: { conversationId, messageId, occurrenceAt, operationId: 'scheduled/' + loopId + '/' + occurrenceAt } })
    return [
      arranged('calendar-direct-work', '核对发布手册', { kind: 'direct', mote: assignmentMote, peer: assignmentPeer },
        directFixture.list.threads[0]!.id, 'another-private-assignment'),
      arranged('calendar-group-work', '汇总发布确认', { kind: 'group', mote: assignmentMote, groupId: groupAssignment.groupId,
        recipients: [{ moteId: assignmentPeer.spaceId, generation: 'original' }] }, groupAssignment.groupId, groupAssignment.id),
    ]
  }
  if (densityProof && new URLSearchParams(location.search).has('empty')) return []
  if (densityProof) {
    const anchor = Math.floor(now / 60_000) * 60_000 + 60_000
    return [make('group-watch', 1, '盯群：检查原群的新消息，重要的内容回原会话。', anchor,
      { calendar: undefined, everyMs: 60_000, lastOccurrenceAt: anchor - 60_000, lastOutcome: 'sent' }),
    make('maintenance', 0, 'Mote main heartbeat.\n\n检查主对话、未完成事项和原安排，继续已授权的工作。', anchor,
      { calendar: undefined, everyMs: 120_000, lastOccurrenceAt: anchor - 120_000, lastOutcome: 'sent', managedSource: { sourceId: motePresenceSourceId({ hostId: workspace.hostId, moteId: topic.id }), revision: 'fixture' } }),
    make('completed-timer', 1, 'Research reminder: review the original decision.', nine(now - 2 * day),
      { calendar: undefined, afterMs: 1_200_000, status: 'stopped', lastOccurrenceAt: nine(now - 2 * day), lastOutcome: 'sent' })]
  }
  return [make('daily-brief', 0, '早上一起看：项目进展、需要我决定的事情，以及今天最小的一步\n保留原始资料与每个待确认的问题；这段长正文需要完整的阅读宽度。 Compare the original evidence, keep unresolved choices visible, and wait for confirmation before making the next decision.', nextNine),
    make('research-timer', 1, '20 分钟后提醒我回来比较调研结论，不要替我决定或发消息给别人', now + 20 * 60_000, { calendar: undefined, afterMs: 1_200_000 }),
    make('paused-review', 1, '暂停的每周复盘：先等我确认下一个阶段', nextNine, { status: 'paused' }),
    make('overdue-design', 0, '已经到点：检查设计原型中仍未确认的选择', nine(now - day),
      { calendar: { ...calendar, kind: 'once', date: civil(now - day) } }),
    make('unknown-input', 1, '原输入回执还没确认，保留原操作等待核对', now - 30 * 60_000,
      { afterMs: 900_000, calendar: undefined, status: 'paused', lastOutcome: 'unknown', lastDecision: 'Input receipt is unconfirmed. Keep the original operation; check before retrying.' }),
    make('accepted-input', 0, '上一次晨间安排：输入已被接收，结果仍需要核对', nextNine,
      { lastOutcome: 'sent', lastOccurrenceAt: nextNine - day, lastTickAt: nextNine - day + 10_000 }),
    make('month-once', 1, '下周一起整理实验结果和仍待确认的假设', nine(now + 7 * day),
      { calendar: { ...calendar, kind: 'once', date: civil(now + 7 * day) } })]
}
let records = sceneRecords()
const clone = <T,>(value: T): T => structuredClone(value)
if (directFixture && groupFixture) api.moteGroup.call = async <M extends MoteGroupClientMethod>(method: M, params: AgentMuxRpcParams<M>) => {
  calls.push({ method, params: clone(params) })
  if (method === 'space.mote.direct.inspect') {
    const request = params as MoteDirectParamsMap['space.mote.direct.inspect']
    if (!request.messageId && !request.replyToMessageId) throw new Error('Expected an exact private assignment read')
    return parseMoteDirectResult(method, directFixture.inspect(request.threadId, request.messageId, request.replyToMessageId), request) as AgentMuxRpcResult<M>
  }
  if (method === 'space.mote.group.inspect') {
    const request = params as MoteGroupParamsMap['space.mote.group.inspect']
    if (request.groupId !== groupFixture.id || (request.messageId ?? request.replyToMessageId) !== groupAssignment.id)
      throw new Error('Expected the exact scheduled group assignment')
    return parseMoteGroupResult(method, { group: groupFixture, messages: request.messageId ? [groupAssignment] : [groupReply],
      nextBeforeSequence: null, viewerId: spaceId }, request) as AgentMuxRpcResult<M>
  }
  throw new Error('This Calendar fixture only observes original assignments.')
}
const assertTarget = (target: ContinuousProgressTarget) => {
  if (!targets.some(value => (['hostId', 'agentSessionId', 'providerId', 'workspacePath'] as const).every(key => value[key] === target[key]))) throw new Error('PRIVATE_FIXTURE_TARGET_MISMATCH')
}
if (subscriptionProof) {
  const catalog = validateScheduleRpcResult('schedule.catalog', { executionScope: 'connected-host', issues: [],
    definitions: [
      { title: 'DreamingRSI', description: 'Review work evidence and save a method candidate for evaluation.', source: 'official',
        defaultTiming: { everyMs: day * 7 }, reference: { pluginId: 'agentmux.builtins', version: '1.0.0', scheduleId: 'dreaming-rsi', digest: '4'.repeat(64) } },
      { title: 'Daily work plan', description: 'Review active work and identify the next steps and decisions.', source: 'official',
        defaultTiming: { everyMs: day }, reference: { pluginId: 'agentmux.builtins', version: '1.0.0', scheduleId: 'daily-work-plan', digest: '5'.repeat(64) } },
      { title: 'Weekly work review', description: 'Review outcomes and open commitments.', source: 'official',
        defaultTiming: { everyMs: day * 7 }, reference: { pluginId: 'agentmux.builtins', version: '1.0.0', scheduleId: 'weekly-work-review', digest: '6'.repeat(64) } },
      { title: 'Commitment follow-up', description: 'Find confirmed promises that are due, blocked, or awaiting a decision.', source: 'official', category: 'general',
        defaultTiming: { everyMs: day }, reference: { pluginId: 'agentmux.builtins', version: '1.0.0', scheduleId: 'commitment-review', digest: '8'.repeat(64) } },
      { title: 'Goal progress check', description: 'Review active AgentMux Goals for stalled work and decisions that need attention.', source: 'official', category: 'agentmux',
        defaultTiming: { everyMs: day }, reference: { pluginId: 'agentmux.builtins', version: '1.0.0', scheduleId: 'goal-progress-review', digest: '9'.repeat(64) } },
      { title: 'Automatic care (Heartbeat)', description: 'Check new events and carry forward work in this Mote’s main conversation.', source: 'official',
        category: 'agentmux', management: 'mote-heartbeat', defaultTiming: { everyMs: 30 * minute },
        reference: { pluginId: 'agentmux.builtins', version: '1.0.0', scheduleId: 'mote-heartbeat', digest: '3'.repeat(64) } },
      { title: 'Research checkpoint', description: 'Find research worth revisiting next week.', source: 'third-party', preview: { calendar: true, image: schedulePreviewImage },
        defaultTiming: { everyMs: day * 7 }, reference: { pluginId: 'example.research', version: '2.0.1', scheduleId: 'checkpoint', digest: '7'.repeat(64) } },
      { title: 'Reading desk', description: 'Return to saved reading notes.', source: 'third-party', preview: { calendar: false, image: schedulePreviewImage },
        defaultTiming: { everyMs: day }, reference: { pluginId: 'example.research', version: '2.0.1', scheduleId: 'reading-desk', digest: 'b'.repeat(64) } }
    ]
  })
  api.schedule.catalog = async () => catalog
  const definition = catalog.definitions[0]!
  const resultTarget = targets[1]!
  const resultAt = now - 25 * minute
  const resultReference = { scheduleId: 'retained-dreaming-result', occurrenceAt: resultAt, inputOperationId: 'retained-dreaming-input' }
  const resultRunId = sessions[1]!.control.run.runId
  records.push({ ...resultTarget, loopId: resultReference.scheduleId, everyMs: day * 7,
    intervalMs: 1000, nextCheckAt: now + 5 * day, prompt: 'Review work evidence and propose a method.',
    status: 'active', creationOperationId: 'retained-dreaming-create', revision: 1, futureIntentId: 'retained-dreaming-intent',
    lastOccurrenceAt: resultAt, lastOutcome: 'sent', subscription: { definition, requestDigest: '1'.repeat(64) },
    lastInputRef: { inputKey: { kind: 'prompt', agentSessionId: resultTarget.agentSessionId, expectedRun: { runId: resultRunId },
      submissionId: resultReference.inputOperationId }, futureIntent: { intentId: 'retained-dreaming-intent', occurrenceAt: resultAt },
      definitionOperationId: 'retained-dreaming-create', preparedAt: resultAt } })
  const threadScheduleId = 'calendar-thread-preview'
  const thread = { agentSessionId: '', providerId: '', lastOccurrenceAt: resultAt, futureIntentId: undefined,
    moteWork: { kind: 'internal' as const, mote: assignmentMote, thread: 'reuse' as const },
    lastMotePublication: { conversationId: 'dedicated-review-thread', messageId: moteScheduleInputOperationId(threadScheduleId, resultAt),
      operationId: 'scheduled/' + threadScheduleId + '/' + resultAt, occurrenceAt: resultAt,
      agentSessionId: resultTarget.agentSessionId, runId: resultRunId } }
  records.push(make(threadScheduleId, 1, 'Review project evidence', nextNine, thread))
  api.schedule.readResult = async reference => {
    calls.push({ method: 'schedule.result.read', params: clone(reference) })
    const match = continuousProgressRequestDigest(reference) === continuousProgressRequestDigest(resultReference)
    return validateScheduleRpcResult('schedule.result.read', { record: match ? {
      reference: resultReference, definition: definition.reference,
      author: { hostId: resultTarget.hostId, agentSessionId: resultTarget.agentSessionId, runId: resultRunId },
      publishedAt: resultAt + minute, result: { kind: 'method-candidate',
        method: 'Read the latest confirmed decision from the current workface before acting.',
        problem: 'An older index pointed the Agent to a superseded launch plan.',
        scope: 'Changes to this workface with multiple decision revisions.',
        falsifier: 'A decision with similar wording in another workface must leave this work unchanged.',
        sources: ['work-evidence.md#launch-decision', 'method-review.md#scope-counterexample'] }
    } : null }, reference)
  }
  api.schedule.subscribe = async params => {
    calls.push({ method: 'schedule.subscribe', params: clone(params) })
    const definition = (await api.schedule.catalog()).definitions.find(entry => JSON.stringify(entry.reference) === JSON.stringify(params.definition))
    if (!definition) throw new Error('PRIVATE_FIXTURE_DEFINITION_MISMATCH')
    const schedule: ContinuousProgressLoop = { ...scheduleDestination(params), ...(params.timing ?? definition.defaultTiming),
      loopId: 'captured-subscription-' + (++generation), creationOperationId: params.operationId, revision: 1,
      intervalMs: 1000, prompt: 'Review original work evidence.',
      nextCheckAt: now + day, status: 'active', subscription: { definition, requestDigest: scheduleRequestDigest(params) } }
    records.push(schedule)
    return validateScheduleRpcResult('schedule.subscribe', { schedule: clone(schedule), diskDurability: 'confirmed', executionScope: 'connected-host' }, params)
  }
}
api.schedule.list = async params => {
  calls.push({ method: 'schedule.list', params: clone(params) })
  if (listUnknown) throw new Error('The connected Host could not confirm saved arrangements. Original discussions and drafts remain available.')
  if (params.mote) {
    if (!sameMotePreferencesTarget(params.mote, assignmentMote)) throw new Error('PRIVATE_FIXTURE_MOTE_MISMATCH')
    const moteScope = { status: 'confirmed' as const, moteId: topic.id, directoryPaths: [topic.directoryPath] }
    return validateScheduleRpcResult('schedule.list', { schedules: clone(records.filter(record => matchesScheduleList(record, params, moteScope))),
      executionScope: 'connected-host', moteScope }, params)
  }
  if (params.target) assertTarget(params.target)
  return validateScheduleRpcResult('schedule.list', { schedules: clone(params.target ? records.filter(item => item.agentSessionId === params.target!.agentSessionId) : records), executionScope: 'connected-host' }, params)
}
api.schedule.create = async (params: ScheduleParamsMap['schedule.create']) => {
  calls.push({ method: 'schedule.create', params: clone(params) })
  let schedule = records.find(item => item.creationOperationId === params.operationId)
  if (!schedule) { schedule = { ...scheduleDestination(params), loopId: 'created-calendar-' + (++generation), creationOperationId: params.operationId,
    revision: 1, status: 'active', intervalMs: 60_000, prompt: params.prompt, creationRequestDigest: scheduleRequestDigest(params),
    ...(params.afterMs !== undefined ? { afterMs: params.afterMs, nextCheckAt: Date.now() + params.afterMs } :
      params.everyMs !== undefined ? { everyMs: params.everyMs, nextCheckAt: Date.now() + params.everyMs } : { calendar: params.calendar, nextCheckAt: now + day }),
    ...('checkIn' in params && params.checkIn ? { checkIn: params.checkIn } : {}) }; records.push(schedule) }
  if (lostCreate) { lostCreate = false; throw new Error('The original write receipt is unconfirmed. Keep this message and retry the same operation.') }
  return validateScheduleRpcResult('schedule.create', { schedule: clone(schedule), diskDurability: 'confirmed', executionScope: 'connected-host' }, params)
}
api.schedule.inspect = async params => {
  calls.push({ method: 'schedule.inspect', params: clone(params) })
  return validateScheduleRpcResult('schedule.inspect', { schedule: clone(records.find(item => params.operationId ? item.creationOperationId === params.operationId || item.lastMutation?.operationId === params.operationId : item.loopId === params.scheduleId) ?? null), executionScope: 'connected-host' }, params)
}
api.schedule.history = async params => {
  calls.push({ method: 'schedule.history', params: clone(params) })
  const record = records.find(item => item.loopId === params.scheduleId)
  if (!record) throw new Error('PRIVATE_FIXTURE_HISTORY_SCOPE_MISMATCH')
  if (record.moteWork && record.moteWork.kind !== 'internal') {
    const original = record.lastMotePublication!
    const previousAt = original.occurrenceAt - 2 * minute
    const publications = record.moteWork.kind === 'direct' ? [original, { ...original,
      occurrenceAt: previousAt, messageId: 'original-private-assignment', operationId: `scheduled/${record.loopId}/${previousAt}` }] : [original]
    return validateScheduleRpcResult('schedule.history', { scheduleId: params.scheduleId, from: params.from, to: params.to,
      executionScope: 'connected-host', coverage: 'recorded-publications', entries: [], nextCursor: null,
      ...(params.bucketStarts ? { buckets: [], publicationBuckets: params.bucketStarts.flatMap((from, index, starts) => {
        const to = starts[index + 1] ?? params.to
        const within = publications.filter(row => row.occurrenceAt >= from && row.occurrenceAt < to)
        return within.length ? [{ from, to, count: within.length, firstAt: within.at(-1)!.occurrenceAt, lastAt: within[0]!.occurrenceAt }] : []
      }) } : { publications: publications.filter(row => row.occurrenceAt >= params.from && row.occurrenceAt < params.to) }) }, params)
  }
  const entries: ScheduleHistoryEntry[] = []
  function add(at: number, input: string, failed = false) {
    if (at < params.from || at >= params.to) return
    entries.push({ operationId: 'original-' + record!.loopId + '-' + at, occurrenceAt: at, runId: 'original-calendar-run',
      recap: { text: input, truncated: false }, delivery: failed ? 'native-admitted' : 'terminal-confirmed',
      nativeResult: failed ? { state: 'failed', observedAt: at + 1_000 } : { state: 'unsupported' } })
  }
  let nextCursor: string | null = null
  if (!params.cursor && record.lastOccurrenceAt !== undefined) add(record.lastOccurrenceAt, record.prompt)
  if (densityProof) {
    const morning = nine(now - day)
    if (record.loopId === 'group-watch') {
      const earlier = morning - 98 * minute
      if (params.bucketStarts || params.cursor === 'earlier-group-watch') add(earlier, 'Record the original commitments before the morning check.')
      if (!params.cursor) add(morning + 4 * minute,
        'Group watch for pending commitments and updates from the original conversation. Review the open commitments and record what changed. Read automation/checkpoints/retained-commitments.json before polling. Compare the new messages with the last confirmed cursor. Keep the original decision and acknowledgement together when there is a change. If a commitment is blocked, record the owner, the evidence, and the next decision. When nothing changed, retain the checkpoint and leave the conversation undisturbed.')
      if (!params.bucketStarts && !params.cursor && earlier >= params.from && earlier < params.to && entries.length) nextCursor = 'earlier-group-watch'
    }
    if (record.loopId === 'maintenance') {
      add(morning - 39 * minute, record.prompt)
      add(morning - 9 * minute, record.prompt)
      add(morning + 21 * minute, record.prompt)
      add(morning + 51 * minute, record.prompt, true)
    }
  }
  const result = { scheduleId: record.loopId, from: params.from, to: params.to, executionScope: 'connected-host',
    coverage: 'recorded-inputs', nextCursor }
  entries.sort((a, b) => b.occurrenceAt - a.occurrenceAt)
  if (params.bucketStarts) {
    const buckets = createScheduleHistoryBuckets(params.bucketStarts, params.to)
    for (const entry of entries) buckets.add(entry.occurrenceAt, entry.delivery, entry.nativeResult.state, entry.recap?.text)
    return validateScheduleRpcResult('schedule.history', { ...result, entries: [], buckets: buckets.finish() }, params)
  }
  return validateScheduleRpcResult('schedule.history', { ...result, entries }, params)
}
const mutate = (action: 'pause' | 'resume' | 'cancel') => async (params: ScheduleParamsMap['schedule.pause']) => {
  calls.push({ method: 'schedule.' + action, params: clone(params) })
  const previous = records.find(item => item.loopId === params.scheduleId)
  if (!previous || previous.revision !== params.expectedRevision || previous.status === 'stopped') throw new Error('PRIVATE_FIXTURE_REVISION_OR_TERMINAL_MISMATCH')
  const schedule: ContinuousProgressLoop = { ...previous, status: action === 'cancel' ? 'stopped' : action === 'pause' ? 'paused' : 'active', revision: previous.revision + 1,
    lastMutation: { operationId: params.operationId, expectedRevision: params.expectedRevision, action } }
  records = records.map(item => item.loopId === previous.loopId ? schedule : item)
  return validateScheduleRpcResult('schedule.' + action, { schedule: clone(schedule), diskDurability: 'confirmed' as const, executionScope: 'connected-host' as const }, params)
}
api.schedule.pause = mutate('pause'); api.schedule.resume = mutate('resume'); api.schedule.cancel = mutate('cancel')
const savedPreferences = { engagement: 'I', information: 'N', decisions: 'F', approach: 'J', custom: 'Keep our decisions clear and leave room for a useful next step.' } as const
let behaviorUnknown = false
const files: Record<string, string> = { [rootPath + '/SOUL.md']: DEFAULT_MOTE_SOUL, [rootPath + '/BEHAVIOR.md']: serializeMoteBehaviorDocument(DEFAULT_MOTE_BEHAVIOR, savedPreferences),
  [rootPath + '/MEMORY.md']: DEFAULT_MOTE_MEMORY, [rootPath + '/experiment-notes.md']: '# 比较一个小实验\n\n来源：项目讨论。范围：本 Mote。\n\n先比较一个原型，再决定是否扩大。\n\n## 下一步值得弄清楚的事\n\n- 哪个选择能让日常协作更自然？\n- 哪些操作必须保留原来的身份与草稿？\n- 一个小实验能否给出足够清楚的证据？\n\n> 先把问题问清楚，再一起决定投入多少。\n',
  [rootPath + '/next-steps.md']: '# 下一步的几个方向\n\n保留可以直接比较的小选择。\n\n从真实工作中收集反馈，再决定是否扩大范围。\n',
  [rootPath + '/a-long-question-about-how-we-build-and-learn-together.md']: '# 关于怎样一起工作与学习的一个长问题\n\n长标题和长内容仍然属于同一个原文件，不应该挤掉编辑与返回动作。\n' }
if (discussionFilesProof) for (let index = 0; index < 48; index++)
  files[rootPath + '/working-notes/note-' + String(index).padStart(2, '0') + '.md'] = '# Original working note\n\nKeep the original file and its context.'
const revision = async (content: string) => 'sha256:' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content)))].map(byte => byte.toString(16).padStart(2, '0')).join('')
api.files.readDirectory = async (_workspace, directory) => [...new Set(Object.keys(files).filter(file => file.startsWith(directory + '/')).map(file => file.slice(directory.length + 1).split('/')[0]!))]
  .map(name => ({ path: directory + '/' + name, name, isDirectory: !Object.hasOwn(files, directory + '/' + name), isSymlink: false, ignored: false, mtimeMs: now }))
api.files.listPublic = async params => {
  calls.push({ method: 'file.list', params: clone(params) })
  if (params.zoneId !== zoneId || params.spaceId !== spaceId || params.path !== '.' || params.mode !== 'directory' ||
      params.expectedResource.hostId !== workspace.hostId || params.expectedResource.workspaceId !== workspace.id || params.expectedResource.workspacePath !== workspace.path)
    throw new Error('Expected the exact Club Ideas directory')
  const resource = { ...params.expectedResource, zoneId, zonePath: topic.directoryPath, path: rootPath }
  if (ideasDirectoryUnknown) return { resource, result: { status: 'unknown', code: 'FILE_LIST_UNCONFIRMED', message: 'The original folder is temporarily unavailable.' } }
  return { resource, result: { status: 'directory-listed', entries: await api.files.readDirectory(workspace.id, rootPath), complete: true, partialReason: null } }
}
api.files.read = async (_workspace, file) => ({ status: 'read', document: { path: file, content: files[file] ?? '', revision: await revision(files[file] ?? '') } })
api.files.readPublic = async params => {
  const file = rootPath + '/' + params.path
  const resource = { ...params.expectedResource, zoneId: params.zoneId, zonePath: topic.directoryPath, path: file }
  if (behaviorUnknown && file === rootPath + '/BEHAVIOR.md') return { resource, result: { status: 'unknown', code: 'PRIVATE_BEHAVIOR_READ_UNCONFIRMED', message: 'The original saved behavior could not be confirmed. Inspect or retry the same source.' } } as FileReadResult
  if (noteUnknown && file === rootPath + '/experiment-notes.md') return { resource, result: { status: 'unknown', code: 'PRIVATE_NOTE_READ_UNCONFIRMED', message: 'The original saved note could not be confirmed. Last confirmed content is kept; retry the same file.' } } as FileReadResult
  return { resource, result: files[file] === undefined ? { status: 'deleted' } : { status: 'read', document: { path: file, content: files[file], revision: await revision(files[file]) } } } as FileReadResult
}
if (subscriptionProof) {
  const loop = make('current-mote-care', 0, 'Check current work and new events.', now + 45 * minute,
    { calendar: undefined, everyMs: 45 * minute, managedSource: { sourceId: motePresenceSourceId({ hostId: workspace.hostId, moteId: topic.id }), revision: 'care-role' } })
  records.push(loop, make('personal-research-note', 1, 'Follow up on the original group notes.', now + 60 * minute))
  api.motePreferences.read = async input => {
    if (input.kind !== 'quick' || !sameMotePreferencesTarget(input.target, assignmentMote)) throw new Error('Expected the original Mote quick preferences')
    calls.push({ method: 'space.mote.preferences.read', params: input })
    return { kind: input.kind, target: input.target, status: 'ready', source: await api.files.readPublic({ ...input.target, path: 'MOTE.md' }), defaults: {
      presence: { enabled: true, intervalMs: 45 * minute }, conversationRevision: 'care-role',
      conversation: { hostId: workspace.hostId, sessionId: loop.agentSessionId, displayWorkspaceId: workspace.id,
        groupId, tabId: tabs[0]!.id, regionId: 'calendar-region-0' }
    }, choices: input.includeChoices === false ? null : { executors: [], conversations: null, destinations: null },
      main: false, issue: null, maintenance: { status: 'active', schedule: loop, issue: null } }
  }
}
api.files.observe = async () => {}; api.files.unobserve = async () => {}; api.files.onInvalidated = () => () => {}
api.scratch.listTopics = async () => [topic]; api.scratch.readTopic = async () => topic
api.demands.list = async () => [goal]
api.sessions.historyPage = async control => ({ agentSessionId: control.agentSessionId, source: { providerId: 'fixture', nativeSessionId: 'private-' + control.agentSessionId }, nextCursor: null, items: [] })
api.moteChat.call = async (method, params) => {
  calls.push({ method, params: clone(params) })
  if (method !== 'space.mote.chat.inspect') throw new Error('PRIVATE_FIXTURE_NO_CHAT_MUTATION')
  return parseMoteChatResult(method, { configuration: null, operation: null }, params)
}
api.connections.call = async (method, params) => {
  calls.push({ method, params: clone(params) })
  if (method === 'connection.ls') return parseConnectionResult(method, { connections: [] }, params)
  if (method === 'connection.service.get') return parseConnectionResult(method, { enabled: false, revision: 0 }, params)
  throw new Error('PRIVATE_FIXTURE_NO_CONNECTION_MUTATION')
}
useAppStore.setState({ config: { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }], executors: {}, workspaces: [workspace], appearance: { terminalTheme: 'graphite' } },
  tabs: Object.fromEntries(tabs.map(tab => [tab.id, tab])), layouts: { [workspace.id]: createWorkspaceLayout(groupId, tabs.map(tab => tab.id)) }, sessions,
  workspaceTool: 'files-branches', toolsOpen: true, toolDockWidth: 320,
  ...(discussionFilesProof ? { explorerCollapsed: { [workspace.id]: false } } : {}),
  activeWorkspaceId: workspace.id, mainSurface: 'workbench', agentComposerDrafts: { ...initialDrafts }, documents: {}, dirtyDocuments: {}, documentIssues: {}, demands: { [goal.id]: goal },
  scratchTopicSnapshots: { [workspace.id]: { scope: scratchTopicsScope(workspace), topics: [topic], revision: 0, reading: false, error: null } },
  spaceZoneBindings: { [zoneId]: { workspaceId: workspace.id, spaceId, topicId: topic.id, contentKind: 'mote', directoryPath: topic.directoryPath } },
  workbenchSpaceSelection: { workspaceId: workspace.id, groupId, tabId: tabs[0]!.id, regionId: tabs[0]!.layout.activeRegionId, topicId: topic.id, spaceId, zoneId },
  prewarmTerminal: async () => {}, detectExecutors: async () => {}, reportError: error => { calls.push({ method: 'fixture.error', params: String(error) }) },
  send: () => { throw new Error('PRIVATE_FIXTURE_NO_MODEL_OR_INPUT') }, interrupt: async () => { throw new Error('PRIVATE_FIXTURE_NO_RUN_CONTROL') } })

function Scene() {
  const presentation = useSpaceContentPresentationOwner()
  const [compact, setCompact] = useState(window.innerWidth <= 760)
  useEffect(() => {
    const resize = () => setCompact(window.innerWidth <= 760)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const sidebars = useWindowSidebarLayout(compact)
  const toolsVisible = !subscriptionProof || presentation.expanded || sidebars.toolsOpen
  const [epoch, setEpoch] = useState(0), [card, setCard] = useState(false)
  const scope = useMoteWorkfaceScope(workspace.id)!
  const selected = useAppStore(state => state.workbenchSpaceSelection)
  const currentTab = useAppStore(state => selected?.tabId ? state.tabs[selected.tabId] : undefined)
  const currentRegion = currentTab?.regions[selected?.regionId ?? '']
  const sessionId = currentRegion?.kind === 'agent' ? currentRegion.sessionId : sessions[0]!.id
  const reference = selected ? { displayWorkspaceId: workspace.id, groupId, tabId: selected.tabId!, regionId: selected.regionId! } : null
  const select = (index: number) => useAppStore.setState(state => ({ workbenchSpaceSelection: { workspaceId: workspace.id, groupId,
    tabId: tabs[index]!.id, regionId: tabs[index]!.layout.activeRegionId, topicId: topic.id, spaceId, zoneId },
    layouts: { ...state.layouts, [workspace.id]: { ...state.layouts[workspace.id]!, groups: state.layouts[workspace.id]!.groups.map(group => ({ ...group, activeTabId: tabs[index]!.id })) } } }))
  Object.assign(window, { moteCalendarScene: {
    theme: (appearance: 'light' | 'dark') => updateThemeSelection({ appAppearance: appearance }),
    scenario: (next: 'populated' | 'empty' | 'unavailable') => { mode = next; records = next === 'empty' ? [] : sceneRecords(); listUnknown = next === 'unavailable'; setEpoch(value => value + 1) },
    loseOccurrenceReceipt: () => {
      const saved = records[0]!
      const originalAt = saved.occurrenceOverrides?.entries[0]?.originalAt ?? saved.nextCheckAt
      useLauncherState.getState().setScheduleDraft(scheduleOccurrenceDraftKey(saved), { pending: {
        action: 'editOccurrence', params: { scheduleId: saved.loopId, expectedRevision: saved.revision!, operationId: 'fixture-original-change',
          originalAt, change: { kind: 'move', at: saved.nextCheckAt + 13 * minute } }
      } })
    },
    loseCreateReceipt: () => { lostCreate = true },
    allowIdeasDirectory: () => { ideasDirectoryUnknown = false },
    noteReadFailure: (failed: boolean) => { noteUnknown = failed; useAppStore.setState(state => ({ workspaceFileRevisions: { ...state.workspaceFileRevisions, [workspace.id]: (state.workspaceFileRevisions[workspace.id] ?? 0) + 1 } })) },
    name: (title: string) => { topic.title = title; useAppStore.setState(state => ({ scratchTopicSnapshots: { ...state.scratchTopicSnapshots,
      [workspace.id]: { ...state.scratchTopicSnapshots[workspace.id]!, topics: [{ ...topic }] } } })) },
    summary: (summary: string) => { topic.summary = summary; useAppStore.setState(state => ({ scratchTopicSnapshots: { ...state.scratchTopicSnapshots,
      [workspace.id]: { ...state.scratchTopicSnapshots[workspace.id]!, topics: [{ ...topic }] } } })) },
    behavior: (preferences: MoteBehaviorDraft | 'unknown' | 'saved', refresh = true) => {
      behaviorUnknown = preferences === 'unknown'
      if (!behaviorUnknown) files[rootPath + '/BEHAVIOR.md'] = serializeMoteBehaviorDocument(DEFAULT_MOTE_BEHAVIOR, preferences === 'saved' ? savedPreferences : preferences as MoteBehaviorDraft)
      if (refresh) useAppStore.setState(state => ({ workspaceFileRevisions: { ...state.workspaceFileRevisions, [workspace.id]: (state.workspaceFileRevisions[workspace.id] ?? 0) + 1 } }))
    },
    presentation: (next: 'space' | 'card') => setCard(next === 'card'),
    facts: () => ({ explorer: (() => { const value = useAppStore.getState().fileExplorerStates[workspace.id]; return value ? { expandedPaths: [...value.expandedPaths], activePath: value.selection.activePath, selectedPaths: [...value.selection.selectedPaths] } : null })(), expanded: presentation.expanded, mode, now, workspacePath, moteDirectory: topic.directoryPath, targets, initialDrafts, drafts: useAppStore.getState().agentComposerDrafts,
      selection: useAppStore.getState().workbenchSpaceSelection, tabIds: Object.keys(useAppStore.getState().tabs), sessions: useAppStore.getState().sessions.map(session => session.id), records, calls, opened })
  } })
  const content = <div className={navigationProof ? "workbench-shell" : "calendar-fixture__body"}>
      <aside className={navigationProof ? "surface-tool-dock" : "calendar-fixture__details"} data-surface-tool-dock={navigationProof || undefined} data-content-expanded={navigationProof ? String(presentation.expanded) : undefined} hidden={card || !toolsVisible}>
        {navigationProof ? <SurfaceToolDock workspace={workspace} visible={toolsVisible} /> : <MoteFilesTool key={epoch} workspace={workspace} visible={!card} isScratch scope={scope} reference={reference} onOpenPath={async file => { opened.push(file) }} />}
      </aside>
      <section className={navigationProof ? "workspace-main-surface calendar-fixture__discussion" : "calendar-fixture__discussion"} inert={navigationProof && presentation.expanded} aria-hidden={navigationProof && presentation.expanded || undefined} data-workbench-region-id={currentRegion?.regionId}>
        <header className="calendar-fixture__tabs">{tabs.map((tab, index) => <button type="button" key={tab.id} data-fixture-session={index} aria-pressed={sessionId === sessions[index]!.id} onClick={() => select(index)}>{tab.name}</button>)}
          <MoteProfilePopover workspaceId={workspace.id} topicId={topic.id} reference={reference} active onReferenceSelect={() => {}}>{trigger => trigger}</MoteProfilePopover>
        </header>
        <article className="calendar-fixture__history"><p className="calendar-fixture__eyebrow">{sessions.find(session => session.id === sessionId)?.label}</p><h1>先把一个小实验做好。</h1><p>保留现在的判断和原始资料，等结果出来再一起决定下一步。</p><blockquote>我们还没有确认最后的方案。安排提醒可以先保存，手动消息继续留在原对话。</blockquote><p className="calendar-fixture__history-note">两段讨论属于同一个 Mote，安排与原对话分别保留。</p></article>
        <div className="calendar-fixture__composer"><AgentSessionComposer key={sessionId} sessionId={sessionId} /></div>
      </section>
    </div>
  return <DesktopClientUiProvider><SettingsNavigation.Provider value={contextProof ? {
    open:(section,_,field) => calls.push({ method:'settings.open',params:{ section,field } }),
    openToolkit:() => {}, openHost:() => {}, openChannel:() => {}, channelEntries:[],channelPresentation:() => null,
    openMoteConnection:() => {},chooseAgent:() => {}
  } : null}><WindowSidebarLayoutContext.Provider value={sidebars}><WindowOverlayHost /><main className="calendar-fixture" data-presentation={card ? 'card' : 'space'} data-navigation-proof={navigationProof || undefined}>
    <header className="calendar-fixture__top"><span className="calendar-fixture__brand">Mote</span><span className="calendar-fixture__space-name">项目与日常合作</span><span className="calendar-fixture__private">Private visual fixture</span>{subscriptionProof ? <ToolsToggle /> : null}</header>
    {navigationProof ? <SpaceContentPresentationContext.Provider value={presentation}><MoteSpaceFrame workspaceId={workspace.id} active>{content}</MoteSpaceFrame></SpaceContentPresentationContext.Provider> : content}
  </main></WindowSidebarLayoutContext.Provider></SettingsNavigation.Provider></DesktopClientUiProvider>
}
createRoot(document.getElementById('root')!).render(<Scene />)
