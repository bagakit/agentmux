// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { access, mkdtemp, rm, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { AgentMuxControlServer, connectAgentMuxRpc } from '@agentmux/core'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { inspectDesktopClient, observeWorkbenchUserState } from '../src/main/client-observation'
import { parseDesktopClientObservation } from '../src/shared/client-observation'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { createWorkspaceLayout } from '@agentmux/layout'
import { providerCatalogReader, historySourcesReader } from './helpers/startup-observation-api-fixture'
import type { AppConfig, SessionSnapshot } from '../src/shared/contracts'
import type { AgentSteerQueueEntry } from '../src/renderer/src/store'
import { questionReplyKey } from '@agentmux/client-ui/conversation-question-reply'
import type { DesktopQuestionReplyAttempt } from '../src/renderer/src/lib/conversation-question-intent'
import { questionRefusalEvent } from './helpers/question-refusal-fixture'

let root: string
let dispose: (() => void) | undefined
beforeEach(async () => { vi.resetModules(); window.localStorage.clear(); root = await mkdtemp(join(tmpdir(), 'amux-user-state-consumer-')) })
afterEach(async () => { dispose?.(); dispose = undefined; vi.restoreAllMocks(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }) })

async function fixture(initial = 'Original unsent draft', unreadable = false, question?: { attempt: DesktopQuestionReplyAttempt; beforeSnapshot?: boolean },
  queues?: AgentSteerQueueEntry[], withSpatialGraph = true, directory = root) {
  const { useAppStore: store } = await import('../src/renderer/src/store')
  const { api } = await import('../src/renderer/src/lib/api')
  const { createWorkbenchTab } = await import('../src/renderer/src/lib/workbench-tabs')
  const { desktopSpatialGraph } = await import('../src/renderer/src/lib/desktop-spatial-state')
  const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private storage proof' }], executors: {},
    workspaces: [{ id: 'original-workspace', name: 'Private proof', hostId: 'local', path: directory, kind: 'folder' }],
    appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
  const session: SessionSnapshot = { id: 'original-agent', kind: 'agent', providerId: 'codex', executorId: 'original-executor',
    hostId: 'local', workspacePath: directory, label: 'Original Agent', createdAt: 1, updatedAt: 1, processState: 'running', agentSessionUpdatedAt: 1, promptSubmissionPredecessor: null,
    status: { state: 'working', source: 'native-hook', observedAt: 1 }, latestOutputBytes: 0,
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId: 'local', agentSessionId: 'original-agent', run: { runId: 'original-run' } } }
  const tab = createWorkbenchTab('original-tab', { regionId: 'original-region', kind: 'agent', phase: 'attached', workspaceId: 'original-workspace', sessionId: session.id })
  store.setState({ config, tabs: { [tab.id]: tab }, layouts: { 'original-workspace': createWorkspaceLayout('original-group', [tab.id]) },
    sessions: [session], activeWorkspaceId: 'original-workspace', agentComposerDrafts: {} })
  const spatial = new AgentMuxSpatialStateStore(join(directory, 'spatial-state.json'))
  if (withSpatialGraph) await spatial.commit({ expectedRevision: 0, graph: desktopSpatialGraph(store.getState(), []) })
  const user = new WorkbenchUserStateStore(join(directory, 'workbench-user-state.json'))
  if (question) {
    const key = questionReplyKey(session.id, question.attempt.input)
    await user.write(JSON.stringify({ state: { agentComposerDrafts: { 'original-region': initial }, questionReplies: { [session.id]: { [key]: question.attempt } },
      questionReplyDrafts: { [session.id]: { [key]: [{ questionId: 'original-q', answer: 'Later edited draft stays separate' }] } } }, version: 1 }))
    if (question.beforeSnapshot) session.promptInputNotApplied = { submissionId: question.attempt.input.operationId, run: session.control.run }
  }
  if (withSpatialGraph || directory === root) window.localStorage.setItem('agentmux-workbench-v1', JSON.stringify({ state: { agentComposerDrafts: { 'original-region': initial } }, version: 1 }))
  if (unreadable) await user.write(JSON.stringify({ state: { agentComposerDrafts: { 'original-region': initial } }, version: 1 }))
  if (queues) await user.write(JSON.stringify({ state: { agentComposerDrafts: { [session.id]: initial },
    agentSteerQueues: { [session.id]: queues } }, version: 1 }))
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => unreadable ? Promise.reject(Error('Original read unavailable')) : user.read())
  vi.spyOn(api.ui, 'importWorkbenchState').mockImplementation(value => user.importIfAbsent(value))
  const frame = {}
  let writeRevision = 0
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(value => user.writeFromRenderer(frame, { value, writeRevision: ++writeRevision }, () => true))
  vi.spyOn(api.ui, 'requestStorageFlush').mockImplementation(async () => { await user.read() })
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [session], recoveryCandidates: [] })
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue(session)
  vi.spyOn(api.sessions, 'stop').mockResolvedValue(undefined)
  if (question) vi.spyOn(api.sessions, 'replyQuestion')
  vi.spyOn(api.sessions, 'submitPrompt')
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.spatial, 'read').mockImplementation(() => spatial.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(value => spatial.commit(value))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => spatial.subscribe(listener))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(values => spatial.retainDisplayLabels(values))
  dispose = await store.getState().initialize()
  return { store, api, user, spatial, session, repairRead: () => { unreadable = false } }
}

const questionInput = { source: { providerId: 'codex', nativeSessionId: 'original-native' }, turnId: 'original-turn', recordId: 'original-question',
  operationId: 'original-question-op', expectedRun: { runId: 'original-run' }, afterSubmissionId: null, answers: [{ questionId: 'original-q', answer: 'Original frozen answer 中文' }] }
const unknownQuestion: DesktopQuestionReplyAttempt = { hostId: 'local', phase: 'unknown', input: questionInput, diagnostic: { code: 'ORIGINAL_UNKNOWN', message: 'Original uncertainty' } }

it('checkpoints the same Recall intent through a busy native writer and clears only that intent', async () => {
  const { user } = await fixture()
  const { persistRecallCardIntent } = await import('../src/renderer/src/store')
  const card = { id: 'reading-point', title: 'Original thought', routeHostId: 'local',
    reference: { hostId: 'local', agentSessionId: 'original-agent', source: { kind: 'native' as const,
      providerId: 'provider', nativeSessionId: 'original-thread', recordId: 'original-source' } } }
  const intent = { operationId: 'original-capture', card, phase: 'checking' as const, writeAttempt: 'original-write',
    location: { zoneId: 'original-zone', noteId: 'original-note',
      resource: { hostId: 'local', workspaceId: 'original-workspace', workspacePath: root, path: 'journal.recall.md' } } }
  const writer = new DatabaseSync(user.databasePath)
  writer.exec('BEGIN IMMEDIATE')
  const release = setTimeout(() => { writer.exec('ROLLBACK'); writer.close() }, 800)
  try {
    await persistRecallCardIntent(intent)
    const reopen = async () => JSON.parse((await new WorkbenchUserStateStore(user.path).read())!).state
    expect(Object.values((await reopen()).recallCardIntents)).toEqual([intent])
    await persistRecallCardIntent(intent, true)
    const settled = await reopen()
    expect(settled.recallCardIntents).toEqual({})
    expect(settled.agentComposerDrafts['original-region']).toBe('Original unsent draft')
  } finally {
    clearTimeout(release)
    if (writer.isOpen) writer.close()
  }
})

it('question owner settles actual Store ingress with no Pane and persists the original refusal', async () => {
  const f = await fixture('Original unsent draft', false, { attempt: unknownQuestion })
  const key = questionReplyKey(f.session.id, questionInput), original = f.store.getState().questionReplies[f.session.id]![key]!
  expect(original.phase).toBe('unknown')
  f.store.getState().applyEvent(questionRefusalEvent(f.session as Extract<SessionSnapshot, { kind: 'agent' }>, questionInput.operationId))
  expect(f.store.getState().questionReplies[f.session.id]![key]?.phase, 'No mounted Pane is required to settle the original refusal').toBe('rejected')
  await vi.waitFor(async () => expect(JSON.parse((await f.user.read())!).state.questionReplies[f.session.id][key].phase).toBe('rejected'))
  expect(f.store.getState().questionReplies[f.session.id]![key]?.input).toEqual(original.input)
  expect(f.store.getState().agentComposerDrafts['original-region']).toBe('Original unsent draft')
  expect(f.store.getState().questionReplyDrafts[f.session.id]![key]).toEqual([{ questionId: 'original-q', answer: 'Later edited draft stays separate' }])
  expect(f.store.getState().sessions.find(s => s.id === f.session.id)?.control).toEqual(f.session.control)
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
  expect(f.api.sessions.replyQuestion).not.toHaveBeenCalled(); expect(f.api.sessions.submitPrompt).not.toHaveBeenCalled()
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: root }
  for (const name of Object.keys(env)) if (/^(AGENTMUX|AMUX|CTXMUX|CODEX)_/.test(name)) delete env[name]
  const reopened = JSON.parse(execFileSync(process.execPath, [resolve('apps/desktop/test/fixtures/question-owner-reopen.mjs'), f.user.path, root], { env, encoding: 'utf8' }))
  expect(reopened.pid).not.toBe(process.pid)
  expect(reopened.phase, 'A fresh private process reopens actual saved refusal without reseeding').toBe('rejected')
  expect(reopened.answers).toEqual(questionInput.answers)
  expect(reopened.operationId).toBe(questionInput.operationId)
  if (process.env.QUESTION_OWNER_FACTS) appendFileSync(process.env.QUESTION_OWNER_FACTS, JSON.stringify({ case: 'no-pane-native-save-reopen', reopened }) + '\n')
})

it('question owner converges bootstrap and intent-after-fact through the original writer', async () => {
  const f = await fixture('Original draft', false, { attempt: { ...unknownQuestion, phase: 'sending' }, beforeSnapshot: true })
  const key = questionReplyKey(f.session.id, questionInput)
  await vi.waitFor(() => expect(f.store.getState().questionReplies[f.session.id]![key]?.phase, 'Restored original intent settles from the accepted bootstrap without a Pane').toBe('rejected'))
  const { retainConversationQuestionReply } = await import('../src/renderer/src/store')
  const old = f.store.getState().questionReplies[f.session.id]![key]!
  await retainConversationQuestionReply(f.session.id, key, unknownQuestion, old)
  expect(f.store.getState().questionReplies[f.session.id]![key]?.phase, 'A late original unknown intent consumes the already accepted refusal').toBe('rejected')
  await vi.waitFor(async () => expect(JSON.parse((await f.user.read())!).state.questionReplies[f.session.id][key].phase).toBe('rejected'))
})

it('question owner settles a late intent from its exact Host when another presentation has the same SID', async () => {
  const f = await fixture('Original unsent draft')
  const owner = await import('../src/renderer/src/store')
  const matching = vi.spyOn(await import('../src/renderer/src/lib/conversation-question-intent'), 'rejectedQuestionReply')
  const reply = vi.spyOn(f.api.sessions, 'replyQuestion'), submit = vi.spyOn(f.api.sessions, 'submitPrompt')
  const remoteRun = { runId: 'original-remote-run' }
  const remote = { ...f.session, id: 'original-remote-presentation', hostId: 'original-remote-host',
    control: { kind: 'agent' as const, hostId: 'original-remote-host', agentSessionId: f.session.id, run: remoteRun } } as Extract<SessionSnapshot, { kind: 'agent' }>
  f.store.setState({ sessions: [f.session, remote], questionReplies: {} })
  const local = f.store.getState().sessions[0]
  f.store.getState().applyEvent(questionRefusalEvent(remote, questionInput.operationId))
  const accepted = f.store.getState().sessions.find(session => session.id === remote.id) as Extract<SessionSnapshot, { kind: 'agent' }>
  expect(accepted.promptInputNotApplied).toEqual({ submissionId: questionInput.operationId, run: remoteRun })
  const attempt: DesktopQuestionReplyAttempt = { ...unknownQuestion, hostId: remote.control.hostId,
    input: { ...questionInput, expectedRun: remoteRun } }
  const key = questionReplyKey(f.session.id, attempt.input)
  await owner.retainConversationQuestionReply(f.session.id, key, attempt, undefined)
  expect(f.store.getState().questionReplies[f.session.id]![key]?.phase,
    'The canonical SID must not select a different Host ahead of the original reply').toBe('rejected')
  expect(f.store.getState().questionReplies[f.session.id]![key]?.input).toEqual(attempt.input)
  expect(matching).toHaveBeenCalledTimes(1)
  expect(matching.mock.calls[0]![0]).toEqual(accepted.control)
  expect(f.store.getState().sessions.find(session => session.id === f.session.id)).toBe(local)
  expect(f.store.getState().sessions.find(session => session.id === remote.id)?.control).toEqual(remote.control)
  await vi.waitFor(async () => expect(JSON.parse((await f.user.read())!).state.questionReplies[f.session.id][key].phase).toBe('rejected'))
  expect(f.store.getState().agentComposerDrafts['original-region']).toBe('Original unsent draft')
  expect(reply).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(f.api.sessions.stop).not.toHaveBeenCalled()
})

it('question owner consumes an accepted explicit refresh without a Pane or later Runtime event', async () => {
  const f = await fixture('Original draft', false, { attempt: unknownQuestion })
  const key = questionReplyKey(f.session.id, questionInput)
  vi.mocked(f.api.sessions.refresh).mockResolvedValue({ ...f.session, promptInputNotApplied: { submissionId: questionInput.operationId, run: f.session.control.run } } as SessionSnapshot)
  await f.store.getState().refreshSession(f.session.id)
  expect(f.store.getState().questionReplies[f.session.id]![key]?.phase, 'An accepted exact refresh must settle without waiting for a Pane or new event').toBe('rejected')
  await vi.waitFor(async () => expect(JSON.parse((await f.user.read())!).state.questionReplies[f.session.id][key].phase).toBe('rejected'))
  expect(f.api.sessions.replyQuestion).not.toHaveBeenCalled(); expect(f.api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it.each([
  ['wrong Host', { ...unknownQuestion, hostId: 'foreign-host' }],
  ['wrong Run', { ...unknownQuestion, input: { ...questionInput, expectedRun: { runId: 'old-run' } } }],
  ['wrong submission', { ...unknownQuestion, input: { ...questionInput, operationId: 'another-operation' } }],
  ['confirmed', { ...unknownQuestion, phase: 'confirmed' as const }],
  ['unreadable source', { ...unknownQuestion, input: { ...questionInput, source: { providerId: '', nativeSessionId: 'original-native' } } }]
])('question owner retains the exact original for %s', async (name, attempt) => {
  const f = await fixture('Original draft', false, { attempt })
  const key = questionReplyKey(f.session.id, attempt.input), original = f.store.getState().questionReplies[f.session.id]![key]
  f.store.getState().applyEvent(questionRefusalEvent(f.session as Extract<SessionSnapshot, { kind: 'agent' }>, questionInput.operationId))
  expect(f.store.getState().questionReplies[f.session.id]![key], 'A refusal must not settle a different original: ' + name).toBe(original)
})

it('question owner preserves the later attempt against stale CAS and does not repeat or scan unrelated intents', async () => {
  const f = await fixture('Original draft', false, { attempt: unknownQuestion })
  const owner = await import('../src/renderer/src/store'), matcher = await import('../src/renderer/src/lib/conversation-question-intent')
  const key = questionReplyKey(f.session.id, questionInput), original = f.store.getState().questionReplies[f.session.id]![key]!
  const later = { ...original, phase: 'confirmed' as const }
  await owner.retainConversationQuestionReply(f.session.id, key, later, original)
  const stale = await owner.retainConversationQuestionReply(f.session.id, key, { ...original, phase: 'rejected' }, original).then(() => null, (error: unknown) => error)
  expect(stale instanceof Error ? stale.message : null, 'Stale CAS cannot replace a later original attempt').toContain('record changed')
  expect(f.store.getState().questionReplies[f.session.id]![key]).toBe(later)
  const other = { ...f.session, id: 'unrelated-agent', control: { ...f.session.control, agentSessionId: 'unrelated-agent' } } as Extract<SessionSnapshot, { kind: 'agent' }>
  f.store.setState(state => ({ sessions: [...state.sessions, other] }))
  const match = vi.spyOn(matcher, 'rejectedQuestionReply'), parse = vi.spyOn(await import('@agentmux/client-ui/conversation-question-reply'), 'parseQuestionReplyAttempt'), writing = vi.mocked(f.api.ui.writeWorkbenchState)
  const writes = writing.mock.calls.length
  f.store.getState().applyEvent(questionRefusalEvent(other, 'unrelated-operation'))
  expect(match, 'Unrelated Session ingress must not inspect this original intent').not.toHaveBeenCalled()
  f.store.getState().applyEvent(questionRefusalEvent(f.session as Extract<SessionSnapshot, { kind: 'agent' }>, questionInput.operationId))
  f.store.getState().applyEvent(questionRefusalEvent(f.session as Extract<SessionSnapshot, { kind: 'agent' }>, questionInput.operationId))
  await new Promise(done => setTimeout(done, 450))
  expect(writing.mock.calls.length, 'Already settled and unrelated facts do not submit another native user write').toBe(writes)
  expect(parse, 'Already settled facts do not parse or clone retained answer inputs').not.toHaveBeenCalled()
  expect(f.store.getState().questionReplies[f.session.id]![key]).toBe(later)
})

it('question owner skips complete parsing and cloning for repeated unrelated refusal facts', async () => {
  const input = { ...questionInput, answers: Array.from({ length: 256 }, (_, i) => ({
    questionId: 'original-q-' + i, answer: 'Original retained answer '.repeat(24) + '中文'
  })) }
  const f = await fixture('Original unsent draft', false, { attempt: { ...unknownQuestion, input } })
  const key = questionReplyKey(f.session.id, input)
  f.store.getState().applyEvent(questionRefusalEvent(f.session as Extract<SessionSnapshot, { kind: 'agent' }>, 'other-original-submission', 2))
  const held = f.store.getState().questionReplies[f.session.id]![key]!
  expect(held.phase).toBe('unknown')
  const parse = vi.spyOn(await import('@agentmux/client-ui/conversation-question-reply'), 'parseQuestionReplyAttempt')
  const clone = vi.spyOn(globalThis, 'structuredClone')
  for (let i = 0; i < 100; i++) f.store.getState().applyEvent(questionRefusalEvent(
    f.session as Extract<SessionSnapshot, { kind: 'agent' }>, 'other-original-submission', 3 + i))
  expect({ parsed: parse.mock.calls.filter(args => args[0] === held).length,
    cloned: clone.mock.calls.filter(args => args[0] === held).length },
  'Unrelated accepted facts must not reparse or clone the retained answers').toEqual({ parsed: 0, cloned: 0 })
  expect(f.store.getState().questionReplies[f.session.id]![key]).toBe(held)
  expect(f.store.getState().agentComposerDrafts['original-region']).toBe('Original unsent draft')
})

it('question owner keeps content and reports original save failure without claiming on-disk settlement', async () => {
  const f = await fixture('Original unsent draft', false, { attempt: unknownQuestion })
  const key = questionReplyKey(f.session.id, questionInput), writer = vi.mocked(f.api.ui.writeWorkbenchState)
  writer.mockRejectedValue(Error('Private refusal write unconfirmed'))
  f.store.getState().applyEvent(questionRefusalEvent(f.session as Extract<SessionSnapshot, { kind: 'agent' }>, questionInput.operationId))
  await vi.waitFor(() => expect(f.store.getState().workbenchSaveWarning).toContain('Private refusal write unconfirmed'))
  expect(f.store.getState().questionReplies[f.session.id]![key]?.phase).toBe('rejected')
  expect(f.store.getState().questionReplies[f.session.id]![key]?.input).toEqual(questionInput)
  expect(JSON.parse((await f.user.read())!).state.questionReplies[f.session.id][key].phase, 'Failed save does not claim a new durable result').toBe('unknown')
  expect(f.store.getState().agentComposerDrafts['original-region']).toBe('Original unsent draft')
  expect(f.store.getState().sessions.find(s => s.id === f.session.id)?.processState).toBe('running')
  writer.mockImplementation(value => f.user.write(value))
  await (await import('../src/renderer/src/store')).prepareRendererUpdate('quit')
  expect(JSON.parse((await f.user.read())!).state.questionReplies[f.session.id][key].phase).toBe('rejected')
})

it('actual Desktop hydration and user editing use the host file and preserve original spatial and Run identities', async () => {
  const f = await fixture()
  expect(f.store.getState().agentComposerDrafts['original-region']).toBe('Original unsent draft')
  expect(window.localStorage.getItem('agentmux-workbench-v1')).toBeNull()
  f.store.getState().setAgentComposerDraft('original-region', 'Latest original draft')
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  await prepareRendererUpdate('quit')
  const saved = JSON.parse((await f.user.read())!)
  expect(saved.state.agentComposerDrafts['original-region']).toBe('Latest original draft')
  expect(saved.state.restoredWorkbench).toBeUndefined()
  expect((await f.spatial.read())!.graph.regions.find(region => region.regionId === 'original-region')).toMatchObject({ agentSessionId: 'original-agent', runId: 'original-run' })
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
  expect(f.user.observe().lastConfirmedWrite?.diskDurability).toBe('confirmed')
})

it('reuses confirmed Focus history for an actual Store draft edit without moving the original Run', async () => {
  const f = await fixture()
  const { desktopUserDocument } = await import('../src/renderer/src/lib/desktop-user-state')
  f.store.getState().focusExecutionSession(null, undefined, { navigate: false })
  f.store.getState().focusExecutionSession(f.session.id, undefined, { navigate: false })
  await desktopUserDocument.persistent.flush()
  const original = f.store.getState().agentFocus
  expect(original.execution.history[0]?.sessionId).toBe(f.session.id)
  const revision = f.user.observe().lastConfirmedWrite?.contentDigest
  expect(revision).toBeTruthy()
  const writer = vi.mocked(f.api.ui.writeWorkbenchState)
  writer.mockClear()
  f.store.getState().setAgentComposerDraft('original-region', 'Independent edit')
  await desktopUserDocument.persistent.flush()
  expect(writer).toHaveBeenCalledOnce()
  const submission = JSON.parse(writer.mock.calls[0]![0])
  expect(submission.state).not.toHaveProperty('agentFocus')
  expect(submission.inputQueueDelta.agentFocusBase).toBe(revision)
  const saved = JSON.parse((await new WorkbenchUserStateStore(f.user.path).read())!).state
  expect(saved.agentFocus).toEqual(original)
  expect(saved.agentComposerDrafts['original-region']).toBe('Independent edit')
  expect(f.store.getState().sessions[0]?.control).toEqual(f.session.control)
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
})

it('reopens the latest Source Tab selection and edited Regions from the native user document', async () => {
  const f = await fixture()
  const { desktopUserDocument } = await import('../src/renderer/src/lib/desktop-user-state')
  const { createWorkbenchTab, addWorkbenchRegion } = await import('../src/renderer/src/lib/workbench-tabs')
  const { originalSourceWorkspaceId, originalSourceTabProjectionId, originalSourceRegionProjectionId } =
    await import('../src/renderer/src/lib/original-space-navigation')
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  const origin = { reference: { runtimeId: 'remote-runtime', spaceId: 'remote-space' }, zoneId: 'remote-zone', workspaceId: 'remote-workspace' }
  const workspaceId = originalSourceWorkspaceId(origin)
  const surface = (tabId: string, regionId: string) => ({
    kind: 'agent' as const, phase: 'attached' as const, workspaceId, sessionId: `remote-${regionId}`,
    regionId: originalSourceRegionProjectionId(origin, regionId), source: { ...origin, tabId, regionId }
  })
  const tab = (tabId: string) => ({
    ...createWorkbenchTab(originalSourceTabProjectionId(origin, tabId), surface(tabId, tabId)), source: { ...origin, tabId }
  })
  const first = tab('first'), chosen = tab('chosen')
  const state = f.store.getState()
  f.store.setState({ workbenchSpaceSelection: null, tabs: { ...state.tabs, [first.id]: first, [chosen.id]: chosen },
    layouts: { ...state.layouts, [workspaceId]: createWorkspaceLayout('source-group', [first.id, chosen.id]) } })
  await prepareRendererUpdate()
  const split = addWorkbenchRegion(chosen, chosen.titleRegionId, 'right', surface('chosen', 'new-leaf'))
  f.store.setState({ tabs: { ...f.store.getState().tabs, [chosen.id]: split } })
  f.store.getState().setAgentComposerDraft('original-region', 'Retained beside Source')
  await prepareRendererUpdate()
  vi.mocked(f.api.ui.writeWorkbenchState).mockClear()
  f.store.getState().activateTab(workspaceId, 'source-group', chosen.id, 'local')
  const selection = f.store.getState().workbenchSpaceSelection
  expect(selection).toMatchObject({ workspaceId, sourceRuntimeId: origin.reference.runtimeId, tabId: chosen.id, regionId: split.layout.activeRegionId })
  await desktopUserDocument.persistent.flush()
  expect(f.api.ui.writeWorkbenchState).toHaveBeenCalledOnce()
  expect(f.user.observe().lastConfirmedWrite?.diskDurability).toBe('confirmed')
  const saved = JSON.parse((await new WorkbenchUserStateStore(f.user.path).read())!).state
  expect(saved.restoredWorkbench.layouts[workspaceId].groups[0]).toMatchObject({ activeTabId: chosen.id, recentTabIds: [first.id, chosen.id] })
  expect(saved.workbenchSpaceSelection).toEqual(selection)
  expect(saved.restoredWorkbench.tabs[chosen.id]).toEqual(split)
  expect((await f.spatial.read())!.graph.tabs.map(item => item.tabId)).toEqual(['original-tab'])
  dispose?.()
  dispose = undefined
  vi.restoreAllMocks()
  vi.resetModules()
  const reopened = await fixture('Unrelated browser copy', false, undefined, undefined, false)
  const restored = reopened.store.getState()
  expect(restored.tabs[chosen.id]).toEqual(split)
  expect(restored.layouts[workspaceId]?.groups[0]?.activeTabId).toBe(chosen.id)
  expect(restored.workbenchSpaceSelection).toEqual(selection)
  expect(restored.agentComposerDrafts['original-region']).toBe('Retained beside Source')
  expect(restored.sessions.find(item => item.id === f.session.id)?.control).toEqual(f.session.control)
})

it('a failed native user save leaves the latest draft and healthy original Agent available for retry', async () => {
  const f = await fixture()
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  await prepareRendererUpdate('quit')
  f.store.getState().setAgentComposerDraft('original-region', 'Retain after save failure')
  vi.mocked(f.api.ui.writeWorkbenchState).mockRejectedValueOnce(Error('Private native write unconfirmed'))
  await expect(prepareRendererUpdate('quit')).rejects.toThrow('Private native write unconfirmed')
  expect(f.store.getState().agentComposerDrafts['original-region']).toBe('Retain after save failure')
  expect(f.store.getState().sessions.find(session => session.id === 'original-agent')?.processState).toBe('running')
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
  await prepareRendererUpdate('quit')
  expect(JSON.parse((await f.user.read())!).state.agentComposerDrafts['original-region']).toBe('Retain after save failure')
})

it('an explicit checkpoint and recovery retry retain current input when the original database disappears', async () => {
  const f = await fixture()
  const { prepareRendererUpdate, retryOriginalWorkbenchStorage } = await import('../src/renderer/src/store')
  await prepareRendererUpdate('quit')
  await unlink(f.user.databasePath)
  await expect(retryOriginalWorkbenchStorage()).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_UNAVAILABLE' })
  await expect(prepareRendererUpdate('quit')).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_UNAVAILABLE' })
  await expect(access(f.user.databasePath)).rejects.toHaveProperty('code', 'ENOENT')
  expect(f.store.getState().agentComposerDrafts['original-region']).toBe('Original unsent draft')
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
})

function confirmedLocalInput(operationId: string, text: string): AgentSteerQueueEntry {
  const run = { runId: 'original-run' }
  const key = { kind: 'prompt' as const, agentSessionId: 'original-agent', expectedRun: run, submissionId: operationId }
  const ref = { key, waitGeneration: 1 }
  return { operationId, text, status: 'deferred', runId: run.runId, awaitingExplicitSend: true,
    directInputControl: { kind: 'agent', hostId: 'local', agentSessionId: 'original-agent', run },
    directInputBinding: { expectedRun: run, admissionIntent: { kind: 'manual-actor' } },
    inputReceipt: { persistence: 'confirmed', status: 'terminal-confirmed', observation: 'closed', key, ref, admission: null,
      control: { ref, state: 'dispatch-authorized', at: 1, gateId: 'original-gate' } } }
}

it('actual Store moves input and draft in one small native transaction beside a cold archive', async () => {
  const run = { runId: 'original-run' }
  const moved: AgentSteerQueueEntry = { operationId: 'move-original', runId: run.runId, text: 'Exact moved text\n第二行',
    promptCondition: { expectedRun: run, afterSubmissionId: null }, errorCode: 'AGENT_PROMPT_CONDITION_CHANGED',
    status: 'deferred', awaitingExplicitSend: true }
  const coldId = 'historical-confirmed'
  const cold: AgentSteerQueueEntry = { ...confirmedLocalInput(coldId, 'Cold archive content '.repeat(480_000)), archived: true }
  const directory = process.env.AGENTMUX_TEST_DRAFT_STORE
  const reopening = process.env.AGENTMUX_TEST_DRAFT_PHASE === 'reopen'
  if (reopening) {
    if (!directory) throw new Error('Missing private draft fixture')
    const writer = Number(readFileSync(join(directory, 'writer.pid'), 'utf8'))
    expect(writer).toBeGreaterThan(0)
    expect(writer).not.toBe(process.pid)
  }
  const f = reopening ? await fixture('', false, undefined, undefined, false, directory)
    : await fixture('Existing draft\n', false, undefined, [cold, moved], true, directory)
  const sid = f.session.id
  const expectedDraft = 'Existing draft\n\n\n' + moved.text
  if (reopening) {
    const snapshot = f.store.getState()
    expect(snapshot.agentComposerDrafts[sid]).toBe(expectedDraft)
    expect(snapshot.sessions.find(value => value.id === sid)?.control).toEqual(f.session.control)
  } else {
    expect(f.store.getState().agentSteerQueues[sid]?.map(entry => entry.operationId)).toEqual([moved.operationId])
    const { prepareRendererUpdate } = await import('../src/renderer/src/store')
    await prepareRendererUpdate('quit')
    const writer = vi.mocked(f.api.ui.writeWorkbenchState)
    writer.mockClear()
    await f.store.getState().moveQueuedAgentSteerToDraft(sid, moved.operationId, moved.text, run.runId)
    expect(writer).toHaveBeenCalledOnce()
    const raw = writer.mock.calls[0]![0]
    expect(Buffer.byteLength(raw)).toBeLessThan(32_768)
    const input = JSON.parse(raw)
    expect(input.state.agentSteerQueues).toBeUndefined()
    expect(input.state.agentComposerDrafts[sid]).toBe('Existing draft\n\n\n' + moved.text)
    expect(input.inputQueueDelta.changes).toEqual([{ ownerKey: sid, order: [moved.operationId], remove: [],
      upsert: [{ operationId: moved.operationId, entry: { ...moved, archived: true, movedToDraft: true } }] }])
    if (directory) writeFileSync(join(directory, 'writer.pid'), String(process.pid), { flag: 'wx' })
  }
  const reopened = new WorkbenchUserStateStore(f.user.path)
  const saved = JSON.parse((await reopened.read())!).state
  expect(saved.agentComposerDrafts[sid]).toBe(expectedDraft)
  expect(saved.agentSteerQueues[sid]).toEqual([{ ...moved, archived: true, movedToDraft: true }])
  const archive = await reopened.readInputArchive({ ownerKey: sid, operationId: coldId })
  expect(archive.entries).toHaveLength(1)
  expect(archive.entries[0]?.entry.text === cold.text).toBe(true)
  expect(f.api.sessions.submitPrompt).not.toHaveBeenCalled()
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
})

it('restores a cancelled unsent message from its saved original without sending it', async () => {
  const entries: AgentSteerQueueEntry[] = ['first', 'selected', 'last'].map(operationId => ({
    operationId, text: operationId + ' original message', status: 'deferred', promptCondition: null,
    runId: 'original-run', awaitingExplicitSend: true
  }))
  const selected = entries[1]!
  const f = await fixture('Independent draft', false, undefined, entries)
  const sid = f.session.id
  const submit = vi.spyOn(f.api.sessions, 'submitPrompt')
  await f.store.getState().archiveAgentSteer(sid, selected.operationId, selected.text, 'cancel')
  const reopened = new WorkbenchUserStateStore(f.user.path)
  const readQueue = async (): Promise<AgentSteerQueueEntry[]> => JSON.parse((await reopened.read())!).state.agentSteerQueues[sid]
  const cancelled = await readQueue()
  expect(cancelled.filter(entry => !entry.archived).map(entry => entry.operationId)).toEqual(['first', 'last'])
  expect(cancelled.find(entry => entry.operationId === selected.operationId)).toMatchObject({ ...selected, archived: true })
  await f.store.getState().archiveAgentSteer(sid, selected.operationId, selected.text, false)
  expect(await readQueue()).toEqual(entries)
  expect(submit).not.toHaveBeenCalled()
})

it('actual Store retires a newly confirmed cold row and app.inspect reads only its durable confirmation', async () => {
  const input = confirmedLocalInput('confirmed-before-archive', 'Exactly retained original input')
  const f = await fixture('Independent draft', false, undefined, [input])
  const sid = f.session.id
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  const { desktopUserDocument } = await import('../src/renderer/src/lib/desktop-user-state')
  await prepareRendererUpdate('quit')
  expect(f.store.getState().agentSteerQueues[sid]?.map(entry => entry.operationId)).toEqual([input.operationId])
  const writer = vi.mocked(f.api.ui.writeWorkbenchState)
  const socketPath = join(root, 'inspect.sock')
  const renderer = { kind: 'bundled', id: 'a'.repeat(64), identity: { shell: 'original-shell', ctxmux: 'original-native' } } as const
  const server = new AgentMuxControlServer({ socketPath, execute: request => inspectDesktopClient(request, {
    pid: process.pid, package: null, renderer: () => renderer, generation: () => 1, runtimes: () => [],
    execute: input => f.store.getState().executeControl(input), storage: () => observeWorkbenchUserState(f.user)
  }) })
  let rpc: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    await server.start()
    rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    const ordinary = parseDesktopClientObservation((await rpc.call('app.inspect', {})).observation)
    expect(ordinary.main.storage?.userState?.lastConfirmedWrite).toMatchObject({ path: f.user.path, diskDurability: 'confirmed' })

    writer.mockClear()
    await f.store.getState().archiveAgentSteer(sid, input.operationId, input.text, true)
    await desktopUserDocument.persistent.flush()
    expect(f.store.getState().agentSteerQueues[sid] ?? []).toEqual([])
    expect(writer).toHaveBeenCalledOnce()
    const receipt = await writer.mock.results[0]!.value
    if (!receipt) throw new Error('The original save returned no receipt')
    expect(receipt).toMatchObject({ inputQueueArchiveOwners: [sid],
      inputQueueArchived: [{ ownerKey: sid, operationId: input.operationId }] })
    const saved = await f.user.readInputArchive({ ownerKey: sid, operationId: input.operationId })
    expect(saved.entries).toEqual([{ ownerKey: sid, entry: { ...input, archived: true } }])
    expect(JSON.parse((await f.user.read())!).state.agentComposerDrafts[sid]).toBe('Independent draft')

    const workface = f.store.getState()
    const observed = parseDesktopClientObservation((await rpc.call('app.inspect', {})).observation)
    expect(observed.main.storage?.userState?.lastConfirmedWrite).toEqual({ path: receipt.path, contentDigest: receipt.contentDigest,
      sizeBytes: receipt.sizeBytes, diskDurability: 'confirmed', confirmedAt: receipt.confirmedAt })
    expect(observed.workbench.tabs).toEqual(ordinary.workbench.tabs)
    expect(JSON.stringify(observed)).not.toContain(input.text)
    expect(writer).toHaveBeenCalledOnce()
    expect(f.store.getState()).toBe(workface)
  } finally { await rpc?.dispose(); await server.stop() }
})

it('native user persistence waiting does not block an exactly bound healthy prompt', async () => {
  const f = await fixture()
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  await prepareRendererUpdate('quit')
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  vi.mocked(f.api.ui.writeWorkbenchState).mockImplementationOnce(async value => { await held; return f.user.write(value) })
  vi.spyOn(f.api.sessions, 'submitPrompt').mockResolvedValue(undefined)
  try {
    expect(f.store.getState().send('original-agent', 'Exact original input')).toBe(true)
    await vi.waitFor(() => expect(f.api.sessions.submitPrompt).toHaveBeenCalledOnce())
    expect(vi.mocked(f.api.sessions.submitPrompt).mock.calls[0]!.slice(0, 3)).toEqual([f.session.control, 'Exact original input', expect.any(String)])
    expect(f.api.sessions.stop).not.toHaveBeenCalled()
  } finally {
    release?.()
    await prepareRendererUpdate('quit')
  }
})

it('unrelated Session output updates do not submit native user or spatial writes', async () => {
  const f = await fixture()
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  await prepareRendererUpdate('quit')
  vi.mocked(f.api.ui.writeWorkbenchState).mockClear()
  vi.mocked(f.api.spatial.commit).mockClear()
  const unrelated = Array.from({ length: 500 }, (_, index) => ({ ...f.session, id: 'unrelated-' + index,
    control: { ...f.session.control, agentSessionId: 'unrelated-' + index } }))
  for (let tick = 1; tick <= 100; tick++) {
    f.store.setState({ sessions: [f.session, ...unrelated.map(session => ({ ...session, latestOutputBytes: tick }))] })
  }
  await new Promise(resolve => setTimeout(resolve, 450))
  expect(f.api.ui.writeWorkbenchState).not.toHaveBeenCalled()
  expect(f.api.spatial.commit).not.toHaveBeenCalled()
  expect(f.store.getState().agentComposerDrafts['original-region']).toBe('Original unsent draft')
})

it('an actual public spatial mutation producer confirms both native owners with the client-state receipt', async () => {
  const f = await fixture(), original = (await f.spatial.read())!.graph.bindings[0]!
  const result = await f.store.getState().executeControl({ schemaVersion: 5, requestId: 'original-unbind', operation: 'space.unbind',
    binding: { kind: 'zone-space', ...original } })
  expect(result).toMatchObject({ operation: 'space.unbind', outcome: 'unlinked',
    save: { layoutApplied: true, clientStateWritten: true, storageFlushRequested: true, diskDurability: 'confirmed', reason: null } })
  expect((await f.spatial.read())!.graph.bindings).not.toContainEqual(original)
  expect(JSON.parse((await f.user.read())!).state.agentComposerDrafts['original-region']).toBe('Original unsent draft')
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
})


it('the actual Store registers a best-effort unload callback that submits pending input to the native owner', async () => {
  const registrations = vi.spyOn(window, 'addEventListener')
  const f = await fixture()
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  await prepareRendererUpdate('quit')
  const handler = registrations.mock.calls.find(call => String(call[0]) === 'pagehide')?.[1]
  expect(handler).toBeTypeOf('function')
  // Use this exact registered callback on an isolated event target: earlier module
  // instances in this test environment must not receive another instance's exit.
  const events = new EventTarget()
  events.addEventListener('pagehide', handler as EventListener)
  const realSetTimeout = globalThis.setTimeout.bind(globalThis), realClearTimeout = globalThis.clearTimeout.bind(globalThis)
  let deadline: ReturnType<typeof setTimeout> | undefined, entered = false, start!: () => void
  const started = new Promise<void>(resolve => { start = resolve })
  vi.mocked(f.api.ui.writeWorkbenchState).mockImplementation(value => { entered = true; start(); return f.user.write(value) })
  vi.useFakeTimers()
  try {
    f.store.getState().setAgentComposerDraft('original-region', 'Pending input delivered by unload')
    events.dispatchEvent(new Event('pagehide'))
    await Promise.race([started, new Promise<void>(resolve => { deadline = realSetTimeout(resolve, 1000) })])
    expect(entered).toBe(true)
    expect(JSON.parse((await f.user.read())!).state.agentComposerDrafts['original-region']).toBe('Pending input delivered by unload')
  } finally { realClearTimeout(deadline); vi.useRealTimers() }
})


it.each(['composer', 'queue', 'editor'])('fenced Quit keeps actual %s input while startup defaults alone can quit', async kind => {
  const f = await fixture('Original protected bytes', true)
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  const original = await f.user.read()
  await expect(prepareRendererUpdate('quit')).resolves.toBeUndefined()
  if (kind === 'composer') f.store.getState().setAgentComposerDraft('original-region', 'New authored root draft')
  if (kind === 'queue') {
    expect(f.store.getState().enqueueAgentSteer('original-agent', 'New authored queued input')).not.toBe(false)
    expect(f.store.getState().agentSteerQueues['original-agent']?.at(-1)?.text).toBe('New authored queued input')
  }
  if (kind === 'editor') {
    const { createWorkbenchTab } = await import('../src/renderer/src/lib/workbench-tabs')
    const tab = createWorkbenchTab('original-file-tab', { kind: 'file', regionId: 'original-file-region', workspaceId: 'original-workspace', path: 'draft.txt' })
    f.store.setState(state => ({ tabs: { ...state.tabs, [tab.id]: tab }, documents: { ...state.documents, ['original-workspace\0draft.txt']: { path: 'draft.txt', content: 'Original file', revision: 'original-revision' } } }))
    f.store.getState().updateDocument(tab.id, 'New authored file buffer')
    expect(f.store.getState().documents['original-workspace\0draft.txt']?.content).toBe('New authored file buffer')
  }
  await expect(prepareRendererUpdate('quit')).rejects.toThrow('Current Desktop input is not yet saved')
  expect(await f.user.read()).toBe(original)
  if (kind === 'composer') expect(f.store.getState().agentComposerDrafts['original-region']).toBe('New authored root draft')
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
})


it('retrying original storage in this window preserves the live workface and merges current and saved input before writing', async () => {
  const f = await fixture('Original protected bytes', true)
  const { retryOriginalWorkbenchStorage, updateMeshSettingsDraft, prepareRendererUpdate } = await import('../src/renderer/src/store')
  const { useLauncherState } = await import('../src/renderer/src/lib/launcher-state')
  const { agentBookmarks, agentBookmarkKey } = await import('../src/renderer/src/lib/agent-bookmarks')
  const { meshForm } = await import('../src/renderer/src/lib/mesh-settings-draft')
  const meshBaseline = (runtimeId: string) => ({ owner: { runtimeId, ownerInstanceId: 'original-owner' }, identity: null,
    revision: 'original-revision', configuration: { role: 'disabled' as const, networkId: runtimeId,
      members: [], peers: [], advertisedIngress: [], publishers: [], endpointAccess: { allowedClientKeys: [] } }, operation: null })
  const baseline = meshBaseline('current-mesh'), meshOriginal = meshBaseline('original-mesh')
  const originalBookmark = { hostId: 'local', agentSessionId: 'original-agent', presentationId: 'original-agent',
    key: agentBookmarkKey('local', 'original-agent'), label: 'Original bookmark', workspaceName: 'Original workspace',
    bounds: { x: 0, y: 0, width: 300, height: 200 } }
  await f.user.write(JSON.stringify({ state: { agentComposerDrafts: { 'original-region': 'Original protected bytes' },
    meshSettingsDrafts: { 'original-mesh': { baseline: meshOriginal, form: meshForm(meshOriginal.configuration), linkInput: 'Original saved offer' } } }, version: 1,
    desktopFragments: {
      launcher: JSON.stringify({ state: { drafts: { 'other-launcher': { prompt: 'Original Launcher draft' } } }, version: 0 }),
      agentBookmarks: JSON.stringify({ version: 1, bookmarks: [originalBookmark] })
    } }))
  await vi.waitFor(() => expect(f.store.getState().sessions.find(value => value.id === f.session.id)?.processState).toBe('running'))
  const live = f.store.getState()
  const read = vi.mocked(f.api.ui.readWorkbenchState)
  const beforeRetry = read.mock.calls.length
  const submit = vi.spyOn(f.api.sessions, 'submitPrompt')
  f.store.getState().setAgentComposerDraft('new-original-region', 'New authored text during failed read')
  useLauncherState.getState().setDraft('current-launcher', 'prompt', 'Current Launcher draft')
  await updateMeshSettingsDraft('current-mesh', () => ({ baseline, form: meshForm(baseline.configuration), linkInput: 'Current incomplete offer' }))
  const stillFailing = retryOriginalWorkbenchStorage()
  expect(retryOriginalWorkbenchStorage()).toBe(stillFailing)
  await expect(stillFailing).rejects.toThrow('Original read unavailable')
  expect(read.mock.calls.length).toBe(beforeRetry + 1)
  expect(f.api.ui.writeWorkbenchState).not.toHaveBeenCalled()
  expect(f.store.getState().tabs['original-tab']).toBe(live.tabs['original-tab'])

  f.repairRead()
  await retryOriginalWorkbenchStorage()
  expect(f.store.getState().tabs['original-tab']).toBe(live.tabs['original-tab'])
  expect(f.store.getState().layouts['original-workspace']).toBe(live.layouts['original-workspace'])
  expect(f.store.getState().sessions.find(value => value.id === f.session.id)?.control).toEqual(f.session.control)
  await vi.waitFor(() => expect(agentBookmarks.get().bookmarks).toEqual([originalBookmark]))
  await vi.waitFor(() => expect(useLauncherState.getState().drafts).toMatchObject({
    'current-launcher': { prompt: 'Current Launcher draft' }, 'other-launcher': { prompt: 'Original Launcher draft' } }))
  await prepareRendererUpdate('quit')
  const saved = JSON.parse((await f.user.read())!).state
  expect(saved.agentComposerDrafts).toEqual({
    'original-region': 'Original protected bytes', 'new-original-region': 'New authored text during failed read' })
  expect(saved.meshSettingsDrafts).toMatchObject({ 'original-mesh': { linkInput: 'Original saved offer' }, 'current-mesh': { linkInput: 'Current incomplete offer' } })
  expect(submit).not.toHaveBeenCalled()
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
})

it('repairing an overlapping unread input preserves both the original file and current authored draft', async () => {
  const f = await fixture('Unknown original saved text', true), original = (await f.user.read())!
  f.store.getState().setAgentComposerDraft('original-region', 'Current new text cannot silently replace unseen text')
  f.repairRead()
  const { prepareRendererUpdate, retryOriginalWorkbenchStorage } = await import('../src/renderer/src/store')
  await expect(retryOriginalWorkbenchStorage()).rejects.toThrow('differs from an edit')
  await expect(prepareRendererUpdate('quit')).rejects.toThrow('Current Desktop input is not yet saved')
  // Independently readable fragments may checkpoint this same document. The
  // original root input remains exact while the conflicting current edit stays live.
  const { agentSteerQueues: savedQueue = {}, ...saved } = JSON.parse((await f.user.read())!).state
  const { agentSteerQueues: originalQueue = {}, ...held } = JSON.parse(original).state
  expect(saved).toEqual(held)
  expect(savedQueue).toEqual(originalQueue)
  expect(f.store.getState().agentComposerDrafts['original-region']).toBe('Current new text cannot silently replace unseen text')
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
})

it.each(['Tab', 'split Region'] as const)('keeps the accepted %s close when original storage returns before the Core save receipt', async target => {
  const f = await fixture('Original protected bytes', true)
  const { checkpointSpatialWorkbench, retryOriginalWorkbenchStorage } = await import('../src/renderer/src/store')
  const { createWorkbenchTab, addWorkbenchRegion } = await import('../src/renderer/src/lib/workbench-tabs')
  const { DesktopControlIpcBridge } = await import('../src/main/control-ipc-bridge')
  const { createDesktopWorkbenchCloseOwner } = await import('../src/main/workbench-close-owner')
  const workspaceId = 'original-workspace', groupId = 'original-group', survivor = 'original-tab'
  const extra = createWorkbenchTab('closing-tab', { kind: 'launcher', workspaceId, regionId: 'closing-tab-region' })
  f.store.setState(state => ({ tabs: { ...state.tabs, [extra.id]: extra,
    [survivor]: addWorkbenchRegion(state.tabs[survivor]!, 'original-region', 'right', { kind: 'launcher', workspaceId, regionId: 'closing-split' }) },
    layouts: { ...state.layouts, [workspaceId]: createWorkspaceLayout(groupId, [survivor, extra.id]) } }))
  await checkpointSpatialWorkbench()

  const bridge = new DesktopControlIpcBridge({ isAvailable: () => true, sendCancellation() {}, sendRequest(request) {
    void f.store.getState().executeWorkbenchClose(request as import('../src/shared/workbench-close-control').WorkbenchCloseRendererRequest).then(
      result => bridge.accept({ requestId: request.requestId, ok: true, result }),
      error => bridge.accept({ requestId: request.requestId, ok: false, error: { code: 'CONTROL_FAILED', message: error.message } }))
  } })
  const unexpectedLifecycle = vi.fn(async () => { throw Error('Closing a Launcher does not control the running Agent') })
  const closeOwner = createDesktopWorkbenchCloseOwner({ store: f.user, bridge, runtime: { prepareWorkbenchCloseTerminal: unexpectedLifecycle,
    callOriginalCore: unexpectedLifecycle }, closeBrowser: unexpectedLifecycle,
    authority: () => ({ ownerId: 'close-owner', endpoint: 'original-endpoint', documentGeneration: 'original-window' }) })
  const close = vi.spyOn(f.api.workbenchClose, 'call').mockImplementation((method, input) => closeOwner.call(method, input, { actor: { kind: 'user', id: 'original-user' }, originalContext: {} }))

  const removed = target === 'Tab' ? { tabId: extra.id, regionId: 'closing-tab-region' } : { tabId: survivor, regionId: 'closing-split' }
  const current = () => f.store.getState().tabs[removed.tabId]?.regions[removed.regionId]
  const original = current()
  expect(original?.kind).toBe('launcher')
  const expectSurvivor = () => {
    expect(f.store.getState().tabs[survivor]?.regions['original-region']).toMatchObject({ sessionId: f.session.id, phase: 'attached' })
    expect(f.store.getState().sessions.find(session => session.id === f.session.id)?.control).toEqual(f.session.control)
    expect(f.store.getState().agentComposerDrafts['original-region']).toBe('Original protected bytes')
  }
  const submitted = Promise.withResolvers<void>(), held = Promise.withResolvers<void>()
  const commit = vi.mocked(f.api.spatial.commit).mockClear()
  const removals = () => commit.mock.calls.flatMap(([input]) => input.allowEntityRemoval ? [input.graph] : [])
  commit.mockImplementation(async input => {
    if (input.allowEntityRemoval) {
      submitted.resolve()
      await held.promise
    }
    return f.spatial.commit(input)
  })
  const closing = target === 'Tab' ? f.store.getState().closeTab(workspaceId, groupId, extra.id)
    : f.store.getState().closeRegion(workspaceId, survivor, 'closing-split')
  try {
    // The pending close proposes removal. Only the original Core acknowledgement
    // may remove the visible target, even when the local document becomes readable.
    await Promise.race([submitted.promise, closing])
    expect(removals()).toHaveLength(1)
    expect(removals()[0]!.regions.some(region => region.regionId === removed.regionId)).toBe(false)
    expect(current()).toBe(original)
    expect((await f.spatial.readForLayout())?.graph.regions.some(region => region.regionId === removed.regionId)).toBe(true)
    f.repairRead()
    await retryOriginalWorkbenchStorage()
    expect(current()).toBe(original)
    expectSurvivor()
  } finally {
    held.resolve()
    try { await closing } finally { bridge.dispose() }
  }
  const apply = close.mock.calls.findIndex(([method]) => method === 'space.close.apply')
  expect(apply).toBeGreaterThanOrEqual(0)
  await expect(close.mock.results[apply]!.value).resolves.toMatchObject({ operation: {
    phase: 'settled', outcome: 'applied', diskDurability: 'confirmed', clientProjection: { removedRegions: [removed.regionId] }
  } })
  expect(current()).toBeUndefined()
  if (target === 'Tab') expect(f.store.getState().tabs[extra.id]).toBeUndefined()
  await checkpointSpatialWorkbench()
  expect((await f.spatial.readForLayout())?.graph.regions.some(region => region.regionId === removed.regionId)).toBe(false)
  expect(removals()).toHaveLength(1)
  expectSurvivor()
  expect(unexpectedLifecycle).not.toHaveBeenCalled()
})

it('the original legacy layout can seed Core after a failed read without saving a disposable shell', async () => {
  const f = await fixture('Original protected bytes', true, undefined, undefined, false)
  const { retryOriginalWorkbenchStorage, prepareRendererUpdate } = await import('../src/renderer/src/store')
  const { createWorkbenchTab, addWorkbenchRegion } = await import('../src/renderer/src/lib/workbench-tabs')
  const { projectPersistedWorkbench } = await import('../src/renderer/src/lib/workbench-persistence')
  const workspaceId = 'original-workspace'
  let tab = createWorkbenchTab('legacy-tab', { kind: 'agent', phase: 'attached', regionId: 'legacy-agent', workspaceId, sessionId: f.session.id })
  tab = addWorkbenchRegion(tab, 'legacy-agent', 'right', { kind: 'launcher', regionId: 'legacy-launcher', workspaceId })
  const layout = createWorkspaceLayout('legacy-group', [tab.id])
  const restoredWorkbench = projectPersistedWorkbench({ tabs: { [tab.id]: tab }, layouts: { [workspaceId]: layout } })
  await f.user.write(JSON.stringify({ version: 1, state: { restoredWorkbench } }))
  expect(await f.spatial.readForLayout()).toBeNull()
  expect(f.store.getState().tabs[tab.id]).toBeUndefined()
  f.repairRead()
  await retryOriginalWorkbenchStorage()
  expect(f.store.getState().tabs[tab.id]).toEqual(tab)
  expect(f.store.getState().layouts[workspaceId]).toEqual(layout)
  await prepareRendererUpdate('quit')
  const graph = (await f.spatial.readForLayout())?.graph
  expect(graph?.tabs).toEqual([expect.objectContaining({ tabId: tab.id })])
  expect(graph?.regions).toEqual(expect.arrayContaining([
    expect.objectContaining({ regionId: 'legacy-agent', agentSessionId: f.session.id }),
    expect.objectContaining({ regionId: 'legacy-launcher', kind: 'launcher' })
  ]))
  expect(graph?.layouts[workspaceId]).toEqual(layout)
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
})
