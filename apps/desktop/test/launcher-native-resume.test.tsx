import { fixtureEpoch as _reshape_fixtureEpoch } from "../../../test/fixture-values.mjs"
import { fixturePath as _tail_fixturePath } from '../../../test/fixture-values.mjs'
// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { LauncherResumePicker as ActualLauncherResumePicker } from '../src/renderer/src/components/LauncherResumePicker.js'
import { DesktopClientUiProvider } from '../src/renderer/src/components/DesktopClientUiProvider.js'
import { useAppStore, recoveryCandidateSession } from '../src/renderer/src/store.js'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs.js'
import { api } from '../src/renderer/src/lib/api.js'
import type { AppConfig, AgentSessionRecoveryCandidate, NativeAgentHistoryInput, NativeAgentHistoryResult, NativeAgentSessionsInput, NativeAgentSessionsResult } from '../src/shared/contracts.js'
function LauncherResumePicker(props: React.ComponentProps<typeof ActualLauncherResumePicker>) { return <DesktopClientUiProvider><ActualLauncherResumePicker {...props} /></DesktopClientUiProvider> }
const initial = useAppStore.getState()
const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
 executors: { codex: { providerId: 'codex', label: 'Codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } },
 workspaces: [{ id: 'project', name: 'Project', path: _tail_fixturePath("repo"), hostId: 'local', kind: 'folder' }],
 appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
const workspace = config.workspaces[0]!
const candidate = (id: string, native = 'native-original'): AgentSessionRecoveryCandidate => ({ agentSessionId: id, hostId: 'local', providerId: 'codex', executorId: 'codex', workspacePath: _tail_fixturePath("repo"), nativeSessionId: native, run: { runId: 'run-' + id }, label: id, createdAt: _reshape_fixtureEpoch(0, 0, 100), updatedAt: _reshape_fixtureEpoch(0, 0, 1000), capabilities: { providerResume: true } as AgentSessionRecoveryCandidate['capabilities'] })
const running = (id: string, native = 'native-original') => ({ ...recoveryCandidateSession(candidate(id, native), { kind: 'pending', detail: 'Unconfirmed' }), processState: 'running' as const, status: { state: 'working' as const, source: 'native-hook' as const, observedAt: _reshape_fixtureEpoch(0, 0, 1000) } })
function catalog(input: NativeAgentSessionsInput, revision = 'original-lifetime'): NativeAgentSessionsResult {
 return { ...input, executorSource: { ...(input.hostId === 'local' ? {} : { runtimeId: 'catalogue-host' }), configRevision: 'a'.repeat(64) }, providerId: 'codex', capabilities: candidate('cap').capabilities, availability: 'available', sessions: [{ source: { nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'native-original', transcriptPath: _tail_fixturePath("history/original.jsonl") }, workspacePath: _tail_fixturePath("repo"), revision }, title: 'Saved original', createdAt: _reshape_fixtureEpoch(0, 0, 100), updatedAt: _reshape_fixtureEpoch(0, 0, 2000) }], issues: [] }
}
function seed(extra = {}) {
 const launcher = createWorkbenchTab('launcher', { regionId: 'launcher-region', kind: 'launcher', workspaceId: 'project' })
 useAppStore.setState({ config, sessions: [], recoveryCandidates: [], timelines: {}, agentNames: {}, tabs: { launcher },
  layouts: { project: createWorkspaceLayout('group', ['launcher']) }, activeWorkspaceId: 'project', mainSurface: 'workbench',
  agentComposerDrafts: { 'launcher-region': 'UNSENT' }, ...extra })
}
let root: Root, container: HTMLDivElement
beforeEach(() => {
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
 vi.spyOn(api.sessions, 'historySources').mockImplementation(async options => options ? { sources: [], warnings: [] } : [])
 container = document.createElement('div'); document.body.append(container); root = createRoot(container); seed()
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks() })
function button(label: string | RegExp): HTMLButtonElement {
 const match = [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => typeof label === 'string' ? item.textContent?.trim() === label : label.test(item.textContent || ''))
 if (!match) throw new Error('Button missing: ' + label); return match
}
async function click(target: HTMLElement) { await act(async () => target.click()) }
async function open() { await act(async () => root.render(<LauncherResumePicker workspace={workspace} />)); await click(button('Resume')) }
async function filterExecutor(id: string) {
 const select = document.querySelector<HTMLSelectElement>('select[aria-label="Filter by Executor"]')!
 await act(async () => { select.value = id; select.dispatchEvent(new Event('change', { bubbles: true })) })
}

function nativePage(input: NativeAgentHistoryInput, text = 'The original saved answer'): NativeAgentHistoryResult {
 return { hostId: input.hostId, executorId: input.executorId, nativeSource: input.source,
  source: { providerId: input.source.nativeHandle.providerId, nativeSessionId: input.source.nativeHandle.sessionId },
  items: [{ id: 'saved-question', kind: 'user-message', contentParts: [{ kind: 'text', text: 'What did we decide previously?' }] },
   { id: 'saved-answer', kind: 'assistant-message', contentParts: [{ kind: 'text', text }] }], nextCursor: null }
}

it.each(['empty', 'unavailable', 'pending'] as const)('opens the original retired Session while native discovery is %s', async mode => {
 const request = { hostId: 'local', executorId: 'codex' }
 const original = catalog(request).sessions[0]!
 const source = {
  agentSessionId: 'retired-original', hostId: 'local', state: 'retired' as const, retiredAt: 500,
  history: { providerId: 'codex' as const, executorId: 'codex', workspacePath: workspace.path,
   createdAt: 100, nativeHandle: original.source.nativeHandle }
 }
 vi.spyOn(api.sessions, 'historySources').mockImplementation(async options => options ? { sources: [source], warnings: [] } : [source])
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async () => {
  if (mode === 'unavailable') throw new Error('Native catalogue unavailable')
  if (mode === 'pending') return new Promise(() => {})
  return { ...catalog(request), sessions: [] }
 })
 const start = vi.spyOn(api.sessions, 'launchAgent')
 vi.spyOn(api.sessions, 'historyPage').mockResolvedValue({ agentSessionId: source.agentSessionId, ...nativePage({ ...request, source: original.source }) })
 const reopen = vi.spyOn(api.sessions, 'reopen').mockResolvedValue(running(source.agentSessionId))
 seed({ agentNames: { [source.agentSessionId]: 'Original retained task' } })
 await open()
 const option = document.querySelector('[role=option]')
 expect(option).not.toBeNull()
 expect(option!.textContent).toContain('Original retained task')
 expect(document.querySelector('[aria-label="Selected Session details"]')?.textContent).toContain('Saved · Closed')
 expect(document.querySelector('[aria-label="Selected Session details"]')?.textContent).toContain('The original saved answer')
 await click(button('Resume Session'))
 expect(reopen).toHaveBeenCalledExactlyOnceWith({ hostId: source.hostId, agentSessionId: source.agentSessionId }, source.retiredAt, expect.any(String))
 expect(start).not.toHaveBeenCalled()
 expect(useAppStore.getState().agentComposerDrafts['launcher-region']).toBe('UNSENT')
})

it('uses the persisted retirement operation for an already pending resume', async () => {
 const input = { hostId: 'local', executorId: 'codex' }
 const source = {
  agentSessionId: 'retired-original', hostId: 'local', state: 'retired' as const, retiredAt: 500,
  pendingReopen: { operationId: 'original-reopen' },
  history: { providerId: 'codex' as const, executorId: 'codex', workspacePath: workspace.path,
   createdAt: 100, nativeHandle: catalog(input).sessions[0]!.source.nativeHandle }
 }
 vi.spyOn(api.sessions, 'historySources').mockImplementation(async options => options ? { sources: [source], warnings: [] } : [source])
 vi.spyOn(api.sessions, 'nativeSessions').mockResolvedValue({ ...catalog(input), sessions: [] })
 const reopen = vi.spyOn(api.sessions, 'reopen')
 const check = vi.spyOn(api.sessions, 'reconcileReopen').mockResolvedValue(running(source.agentSessionId))
 await open()
 await click(button('Check original resume'))
 expect(check).toHaveBeenCalledExactlyOnceWith({ hostId: source.hostId, agentSessionId: source.agentSessionId }, source.retiredAt, 'original-reopen')
 expect(reopen).not.toHaveBeenCalled()
})

it('shows a retained Session as soon as its own Host responds', async () => {
 const remote = { id: 'remote', kind: 'ssh' as const, label: 'Build Host', hostname: 'private.invalid' }
 const input = { hostId: 'local', executorId: 'codex' }
 const source = { hostId: 'local', agentSessionId: 'local-retired', state: 'retired' as const, retiredAt: 500,
  history: { providerId: 'codex', executorId: 'codex', workspacePath: workspace.path, createdAt: 100,
   nativeHandle: catalog(input).sessions[0]!.source.nativeHandle } }
 const sources = vi.spyOn(api.sessions, 'historySources').mockImplementation(async options => {
  if (options?.hostId !== 'local') return new Promise(() => {})
  return { sources: [source], warnings: [] }
 })
 vi.spyOn(api.sessions, 'nativeSessions').mockResolvedValue({ ...catalog(input), sessions: [] })
 vi.spyOn(api.executors, 'discover').mockResolvedValue({ routeHostId: remote.id, runtimeId: 'private-runtime', executors: [] })
 vi.spyOn(api.sessions, 'historyPage').mockResolvedValue({ agentSessionId: source.agentSessionId, ...nativePage({ ...input, source: catalog(input).sessions[0]!.source }) })
 seed({ config: { ...config, hosts: [...config.hosts, remote] } })
 await open()
 expect(sources.mock.calls.map(([options]) => options?.hostId)).toEqual(['local', 'remote'])
 expect(document.querySelector('[role=option]')?.textContent).toContain(source.agentSessionId)
 expect(button('Resume Session').disabled).toBe(false)
})

it('checks each recorded location on demand and filters only confirmed misses without changing a running Session', async () => {
 const input = { hostId: 'local', executorId: 'codex' }
 const nativeHandle = { ...catalog(input).sessions[0]!.source.nativeHandle, transcriptPath: _tail_fixturePath('history/managed.jsonl') }
 const live = { ...running('active-original'), nativeHandle }
 const history = { providerId: 'codex' as const, executorId: input.executorId, workspacePath: workspace.path, createdAt: 100, nativeHandle }
 const first = { hostId: input.hostId, agentSessionId: live.id, state: 'active' as const, history }
 const closed = { hostId: input.hostId, state: 'retired' as const, retiredAt: 500, history }
 let restored = false
 const sources = vi.spyOn(api.sessions, 'historySources').mockImplementation(async options => {
  const check = options?.checkOriginalSession
  if (!options?.afterAgentSessionId) return {
   sources: [check ? { ...first, originalSession: restored ? 'path-present' : 'not-found' } : first],
   next: [{ hostId: first.hostId, agentSessionId: first.agentSessionId }], warnings: []
  }
  return { sources: [
   { ...closed, agentSessionId: 'no-locator', history: { providerId: history.providerId, executorId: input.executorId, workspacePath: workspace.path, createdAt: 100 } },
   { ...closed, agentSessionId: 'unreadable', ...(check ? { originalSession: 'unconfirmed' as const } : {}) },
   { ...closed, agentSessionId: 'wrong-executor', history: { ...history, executorId: 'other' },
    ...(check ? { originalSession: restored ? 'path-present' as const : 'not-found' as const } : {}) }
  ], warnings: [] }
 })
 vi.spyOn(api.sessions, 'historyPage').mockRejectedValue(new Error('History unavailable'))
 const discover = vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async route => catalog(route))
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async request => nativePage(request))
 const stop = vi.spyOn(api.sessions, 'stop'), remove = vi.spyOn(api.sessions, 'deleteRecord')
 seed({ sessions: [live] })
 const options = () => [...document.querySelectorAll('[role="option"]')].map(item => item.textContent)
 const checkedPages = () => sources.mock.calls.flatMap(([request]) => request?.checkOriginalSession ? [request.afterAgentSessionId] : [])
 const filter = () => button('Original Session not found')
 await open()
 expect(checkedPages()).toEqual([])
 expect(options()).toHaveLength(5)
 expect(options().join()).not.toContain('Original Session not found')
 await click(filter())
 expect(checkedPages()).toEqual([undefined, live.id])
 expect(options()).toHaveLength(2)
 expect(options().every(text => text?.includes('Original Session not found'))).toBe(true)
 await filterExecutor(input.executorId)
 expect(options()).toEqual([expect.stringContaining('Running')])
 expect(document.querySelector('[aria-label="Selected Session details"]')?.textContent).toContain('AgentMux kept this record')
 expect(button('Resume Session').disabled).toBe(false)
 expect(document.querySelector('.session-record-details-trigger')).toBeNull()
 await click(filter())
 expect(options()).toHaveLength(4)
 expect(options().filter(text => text?.includes('Original Session not found'))).toEqual([expect.stringContaining('Running')])
 expect(checkedPages()).toEqual([undefined, live.id])
 expect(discover).toHaveBeenCalledTimes(1)
 restored = true
 await click(document.querySelector<HTMLButtonElement>('[aria-label="Refresh discovery"]')!)
 await click(filter())
 expect(options()).toEqual([])
 expect(document.body.textContent).toContain('Unverified locations are excluded')
 expect(checkedPages()).toEqual([undefined, live.id, undefined, live.id])
 await click(document.querySelector<HTMLButtonElement>('[aria-label="Close resume picker"]')!)
 await click(button('Resume'))
 expect(filter().getAttribute('aria-pressed')).toBe('false')
 expect(checkedPages()).toHaveLength(4)
 expect(options()).toHaveLength(5)
 // The existing recap reader may add a timeline diagnostic. All original Run facts stay intact.
 expect(useAppStore.getState().sessions).toMatchObject([live])
 expect(useAppStore.getState().agentComposerDrafts['launcher-region']).toBe('UNSENT')
 expect(stop).not.toHaveBeenCalled()
 expect(remove).not.toHaveBeenCalled()
})

it('does not attribute a recorded location to another live binding, conflicting observation, or unbound Run', async () => {
 const input = { hostId: 'local', executorId: 'codex' }
 const nativeHandle = catalog(input).sessions[0]!.source.nativeHandle
 const other = { ...nativeHandle, transcriptPath: _tail_fixturePath('history/other.jsonl') }
 const sessions = [
  { ...running('changed-location'), nativeHandle: other },
  { ...running('changed-observation'), nativeHandle, observedNativeHandle: other },
  { ...running('changed-id', 'other-id'), nativeHandle },
  running('unbound')
 ]
 vi.spyOn(api.sessions, 'historySources').mockImplementation(async request => ({
  sources: sessions.map(session => ({ ...input, agentSessionId: session.id, state: 'active' as const,
   history: { providerId: 'codex' as const, executorId: input.executorId, workspacePath: workspace.path, createdAt: 100, nativeHandle },
   ...(request?.checkOriginalSession ? { originalSession: 'not-found' as const } : {}) })), warnings: []
 }))
 vi.spyOn(api.sessions, 'historyPage').mockRejectedValue(new Error('History unavailable'))
 vi.spyOn(api.sessions, 'nativeSessions').mockResolvedValue({ ...catalog(input), sessions: [] })
 seed({ sessions })
 await open()
 await click(button('Original Session not found'))
 expect(document.querySelectorAll('[role="option"]')).toHaveLength(0)
 await click(button('Original Session not found'))
 const rows = [...document.querySelectorAll('[role="option"]')]
 expect(rows).toHaveLength(sessions.length)
 expect(rows.every(row => row.textContent?.includes('Running') && !row.textContent.includes('Original Session not found'))).toBe(true)
 expect(button('Resume Session').disabled).toBe(false)
})

it('returns to ordinary history after clearing the recorded location filter on an older Host', async () => {
 const input = { hostId: 'local', executorId: 'codex' }
 const record = { hostId: input.hostId, agentSessionId: 'legacy-original', state: 'retired' as const, retiredAt: 500,
  history: { providerId: 'codex' as const, executorId: input.executorId, workspacePath: workspace.path, createdAt: 100 } }
 const read = vi.spyOn(api.sessions, 'historySources').mockImplementation(async request => {
  if (request?.checkOriginalSession) throw Error('Unsupported option')
  return { sources: [record], warnings: [] }
 })
 vi.spyOn(api.sessions, 'historyPage').mockRejectedValue(new Error('History unavailable'))
 vi.spyOn(api.sessions, 'nativeSessions').mockResolvedValue({ ...catalog(input), sessions: [] })
 await open()
 await click(button('Original Session not found'))
 expect(document.body.textContent).toContain('Unsupported option')
 await click(button('Original Session not found'))
 expect(read.mock.calls.map(([request]) => request?.checkOriginalSession)).toEqual([undefined, true, undefined])
 expect(document.body.textContent).not.toContain('Unsupported option')
 expect(document.querySelector('[role="option"]')?.textContent).toContain(record.agentSessionId)
 expect(button('Resume Session').disabled).toBe(false)
})

it('keeps the exact closed record and its confirmation when the recorded location is missing on just one Host', async () => {
 const remote = { id: 'remote', kind: 'ssh' as const, label: 'Build Host', hostname: 'private.invalid' }
 const target = { hostId: remote.id, agentSessionId: 'same-session' }
 const retiredAt = 500, retirementRevision = '1'.repeat(64)
 const source = { ...target, state: 'retired' as const, retiredAt, history: { providerId: 'codex' as const, executorId: 'codex',
  workspacePath: workspace.path, createdAt: 100, nativeHandle: catalog({ hostId: 'local', executorId: 'codex' }).sessions[0]!.source.nativeHandle } }
 const sources = vi.spyOn(api.sessions, 'historySources').mockImplementation(async request => {
  const hostId = request?.hostId ?? 'local'
  return { sources: [{ ...source, hostId, ...(request?.checkOriginalSession ?
   { originalSession: hostId === remote.id ? 'not-found' as const : 'path-present' as const } : {}) }], warnings: [] }
 })
 vi.spyOn(api.executors, 'discover').mockResolvedValue({ routeHostId: remote.id, runtimeId: 'private-runtime', executors: [] })
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async route => ({ ...catalog(route), sessions: [] }))
 vi.spyOn(api.sessions, 'historyPage').mockRejectedValue(new Error('History unavailable'))
 vi.spyOn(api.sessions, 'readUsage').mockRejectedValue(new Error('Usage unavailable'))
 const inspect = vi.spyOn(api.sessions, 'inspectRecord').mockResolvedValue({ ...target, state: 'retired', retiredAt, observedAt: 502,
  retirementRevision, pendingLifecycle: false })
 const remove = vi.spyOn(api.sessions, 'deleteRecord'), reopen = vi.spyOn(api.sessions, 'reopen')
 seed({ config: { ...config, hosts: [...config.hosts, remote] } })
 await open()
 await click(button('Original Session not found'))
 expect(document.querySelectorAll('[role="option"]')).toHaveLength(0)
 expect(button(/^This project/).textContent).toContain('0')
 expect(button(/^All projects/).textContent).toContain('1')
 await click(button(/^All projects/))
 expect(document.querySelectorAll('[role="option"]')).toHaveLength(1)
 expect(document.querySelector('[role="option"]')?.textContent).toContain(remote.label)
 const search = document.querySelector<HTMLInputElement>('[aria-label="Search saved Sessions"]')!
 await act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'does-not-match')
  search.dispatchEvent(new Event('input', { bubbles: true }))
 })
 expect(document.querySelectorAll('[role="option"]')).toHaveLength(0)
 await click(document.querySelector<HTMLButtonElement>('[aria-label="Clear Session search"]')!)
 expect(sources.mock.calls.filter(([request]) => request?.checkOriginalSession)).toHaveLength(2)
 expect(inspect).not.toHaveBeenCalled()
 await click(button('Record details'))
 expect(inspect).toHaveBeenCalledExactlyOnceWith(target, {}, expect.objectContaining({ signal: expect.anything() }))
 await click(button('Delete AgentMux record'))
 expect(document.querySelector('[aria-label="Confirm Delete AgentMux record"]')?.textContent).toContain(target.agentSessionId)
 await click(button('Keep record'))
 expect(remove).not.toHaveBeenCalled()
 await click(button('Delete AgentMux record'))
 inspect.mockResolvedValueOnce({ ...target, state: 'retired', retiredAt, observedAt: 503, retirementRevision: '2'.repeat(64), pendingLifecycle: false })
 await click(button('Check original result'))
 expect(document.querySelector('[aria-label="Confirm Delete AgentMux record"]')).toBeNull()
 await click(button('Delete AgentMux record'))
 expect(remove).not.toHaveBeenCalled()
 inspect.mockResolvedValueOnce({ ...target, state: 'retired', retiredAt, observedAt: 504, retirementRevision: '2'.repeat(64), pendingLifecycle: true })
 await click(button('Check original result'))
 expect(document.querySelector('[aria-label="Confirm Delete AgentMux record"]')).toBeNull()
 expect(button('Delete AgentMux record').disabled).toBe(true)
 inspect.mockResolvedValueOnce({ ...target, state: 'deleted', observedAt: 503, receipt: { ...target, retiredAt,
  deletion: { retirementRevision, operationId: 'confirmed-elsewhere', deletedAt: 502, phase: 'pending' }, persistence: 'confirmed' } })
 await click(button('Check original result'))
 expect(button('Finish recorded cleanup')).toBeTruthy()
 expect(document.querySelectorAll('[role="option"]')).toHaveLength(0)
 await click(button('Close'))
 await click(button('Original Session not found'))
 expect(document.querySelectorAll('[role="option"]')).toHaveLength(1)
 expect(document.querySelector('[role="option"]')?.textContent).toContain('This Mac')
 expect(remove).not.toHaveBeenCalled()
 expect(reopen).not.toHaveBeenCalled()
})

it('uses Core deletion to remove the stale Session and its formerly managed native row', async () => {
 const input = { hostId: 'local', executorId: 'codex' }
 const original = catalog(input).sessions[0]!
 original.managed = { agentSessionId: 'deleted-original', executorId: 'codex', run: { runId: 'deleted-run' }, state: 'retired', retiredAt: 500 }
 const source = { hostId: 'local', agentSessionId: 'deleted-original', state: 'deleted' as const, retiredAt: 500 }
 vi.spyOn(api.sessions, 'historySources').mockImplementation(async options => options ? { sources: [source], warnings: [] } : [source])
 vi.spyOn(api.sessions, 'nativeSessions').mockResolvedValue({ ...catalog(input), sessions: [original] })
 const reopen = vi.spyOn(api.sessions, 'reopen')
 seed({ recoveryCandidates: [candidate(source.agentSessionId)] })
 await open()
 expect(document.querySelectorAll('[role=option]')).toHaveLength(0)
 expect(button('Resume Session').disabled).toBe(true)
 expect(reopen).not.toHaveBeenCalled()
})

it('filters live and closed Sessions by their original Executor and keeps shared native history selectable on either route', async () => {
 const shared = catalog({ hostId: 'local', executorId: 'codex' }).sessions[0]!
 const closed = { ...shared, title: 'Closed on Codex', source: { ...shared.source,
  nativeHandle: { ...shared.source.nativeHandle, sessionId: 'closed-native' } },
  managed: { agentSessionId: 'closed-original', executorId: 'codex', run: { runId: 'closed-run' }, state: 'retired' as const, retiredAt: 500 } }
 const outside = { ...shared, title: 'Outside this project', source: { ...shared.source, workspacePath: _tail_fixturePath("other"),
  nativeHandle: { ...shared.source.nativeHandle, sessionId: 'other-native' } } }
 const discovery = vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => ({
  ...catalog(input), sessions: input.executorId === 'another' ? [shared, closed, outside] : [shared, closed]
 }))
 const history = vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 const resume = vi.fn<typeof initial.resumeNativeSession>().mockResolvedValue(undefined)
 const original = { ...candidate('live-another', 'live-native'), executorId: 'another' }
 seed({ config: { ...config, workspaces: [...config.workspaces, { ...workspace, id: 'other', name: 'Other', path: outside.source.workspacePath }],
  executors: { ...config.executors, another: { ...config.executors.codex!, label: 'Another Executor' } } },
  recoveryCandidates: [original], resumeNativeSession: resume })
 await open()
 const rows = () => [...document.querySelectorAll('[data-resume-key]')].map(row => row.textContent ?? '')
 expect(rows()).toHaveLength(3)
 expect(rows().find(row => row.includes('Saved original'))).toContain('Codex')
 await filterExecutor('another')
 expect(rows()).toHaveLength(2)
 expect(rows().find(row => row.includes('Saved original'))).toContain('Another Executor')
 expect(rows().join(' ')).toContain('live-another')
 expect(button(/^This project/).textContent).toContain('2')
 expect(button(/^All projects/).textContent).toContain('3')
 await click(button(/^Saved original/))
 expect(history.mock.calls.at(-1)?.[0]).toMatchObject({ executorId: 'another', source: shared.source })
 expect(discovery).toHaveBeenCalledTimes(2)
 await click(button(/^All projects/))
 expect(rows()).toHaveLength(3)
 const search = document.querySelector<HTMLInputElement>('input[aria-label="Search saved Sessions"]')!
 async function searchFor(value: string) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value); search.dispatchEvent(new Event('input', { bubbles: true })) }) }
 await searchFor('closed-native')
 expect(rows()).toHaveLength(0)
 expect(document.body.textContent).toContain('No matching Sessions')
 await searchFor('Saved original')
 await click(button('Resume Session'))
 expect(resume.mock.calls[0]?.[0]).toMatchObject({ executorId: 'another', nativeResumeSource: shared.source })
 await filterExecutor('codex')
 await click(button('Check original resume'))
 expect(resume.mock.calls[1]?.[0]).toEqual(resume.mock.calls[0]?.[0])
 expect(resume.mock.calls[1]?.[4]).toBe(true)
 await searchFor('')
 expect(rows()).toHaveLength(2)
 expect(rows().join(' ')).toContain('Closed on Codex')
 expect(rows().join(' ')).not.toContain('live-another')
})

it.each(['codex', 'claude'] as const)('keeps the original closed %s Agent name in the list, detail and search', async providerId => {
 const native = catalog({ hostId: 'local', executorId: providerId }).sessions[0]!
 native.source.nativeHandle.providerId = providerId
 native.managed = { agentSessionId: 'closed-original', executorId: providerId, run: { runId: 'closed-run' }, state: 'retired', retiredAt: 500 }
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => ({ ...catalog(input), providerId, sessions: [native] }))
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 const resume = vi.fn(async () => undefined)
 seed({ config: { ...config, executors: { [providerId]: { ...config.executors.codex!, providerId } } },
  agentNames: { 'closed-original': '原来的任务名', 'native-original': 'Wrong native-ID name' }, resumeNativeSession: resume })
 await open()
 expect(document.querySelector('[role=option]')?.textContent).toContain('原来的任务名')
 expect(document.querySelector('[aria-label="Selected Session details"]')?.textContent).toContain('原来的任务名')
 expect(document.body.textContent).not.toContain('Wrong native-ID name')
 const input = document.querySelector<HTMLInputElement>('input[aria-label="Search saved Sessions"]')!
 await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '原来的任务名'); input.dispatchEvent(new Event('input', { bubbles: true })) })
 expect(document.querySelectorAll('[role=option]')).toHaveLength(1)
 await click(button('Resume Session'))
 expect(resume.mock.calls[0]![1]).toMatchObject({ managed: { agentSessionId: 'closed-original' } })
})

it('keeps unnamed closed and unmanaged conversations resumable with the Provider title', async () => {
 const native = catalog({ hostId: 'local', executorId: 'codex' }).sessions[0]!
 native.managed = { agentSessionId: 'closed-original', executorId: 'codex', run: { runId: 'closed-run' }, state: 'retired', retiredAt: 500 }
 const external = { ...native, source: { ...native.source, nativeHandle: { ...native.source.nativeHandle, sessionId: 'unmanaged-native' } }, title: 'External original', managed: undefined }
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => ({ ...catalog(input), sessions: [native, external] }))
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 seed({ agentNames: { 'native-original': 'Wrong identity', 'unmanaged-native': 'Wrong identity' } })
 await open()
 const options = [...document.querySelectorAll('[role=option]')]
 expect(options).toHaveLength(2)
 expect(options[0]?.textContent).toContain('Saved original')
 expect(options[1]?.textContent).toContain('External original')
 expect(options[0]?.querySelector('time')?.dateTime).toBe(new Date(native.managed.retiredAt!).toISOString())
 expect(document.querySelector('.launcher-resume__facts time')?.getAttribute('datetime')).toBe(new Date(native.managed.retiredAt!).toISOString())
 expect(options[1]?.querySelector('time')?.dateTime).toBe(new Date(external.updatedAt).toISOString())
 expect(document.body.textContent).not.toContain('Wrong identity')
 expect(button('Resume Session').disabled).toBe(false)
})

it('publishes completed external Codex conversations while another source waits, and reads before creating a Run', async () => {
 const pending = new Promise<NativeAgentSessionsResult>(() => {})
 useAppStore.setState({ config: { ...config, executors: { ...config.executors,
  claude: { ...config.executors.codex!, providerId: 'claude', label: 'Claude', command: 'claude' } } } })
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(input => input.executorId === 'codex' ? Promise.resolve(catalog(input)) : pending)
 const read = vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 const launch = vi.spyOn(api.sessions, 'launchAgent')
 const resume = vi.fn(async () => undefined); useAppStore.setState({ resumeNativeSession: resume })
 await open()
 expect(document.querySelectorAll('[role="option"]')).toHaveLength(1)
 expect(document.body.textContent).toContain('Saved original')
 expect(document.body.textContent).toContain('The original saved answer')
 expect(document.body.textContent).toContain('What did we decide previously?')
 expect(document.body.textContent).toContain('1/2 sources checked')
 expect(document.body.textContent).toContain('Claude')
 expect(button('Resume Session').disabled).toBe(false)
 expect(read).toHaveBeenCalledWith(expect.objectContaining({ source: catalog({ hostId: 'local', executorId: 'codex' }).sessions[0]!.source, limit: 100 }))
 expect(launch).not.toHaveBeenCalled()
 expect(useAppStore.getState().sessions).toHaveLength(0)
 await click(button('Resume Session'))
 expect(resume.mock.calls[0]![0]).toEqual(expect.objectContaining({ hostId: 'local', executorId: 'codex',
  workspacePath: workspace.path, nativeResumeSource: catalog({ hostId: 'local', executorId: 'codex' }).sessions[0]!.source }))
 expect(resume.mock.calls[0]![0]).not.toHaveProperty('initialPrompt')
})

it('does not restart source reads when equivalent configuration objects or labels are refreshed', async () => {
 const list = vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => catalog(input))
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 await open()
 expect(list).toHaveBeenCalledTimes(1)
 await act(async () => useAppStore.setState({ config: { ...structuredClone(config),
  hosts: [{ ...config.hosts[0]!, label: 'Renamed Mac' }],
  executors: { codex: { ...structuredClone(config.executors.codex!), label: 'Renamed Codex' } } } }))
 expect(list).toHaveBeenCalledTimes(1)
 expect(document.body.textContent).toContain('Renamed Codex')
})

it.each([false, true])('reads only the newly discovered Host when its Executor inventory arrives (local pending=%s)', async localPending => {
 const remote = { id: 'remote', kind: 'ssh' as const, label: 'Build Host', hostname: 'private.invalid' }
 const localInput = { hostId: 'local', executorId: 'codex' }
 const remoteInput = { hostId: remote.id, executorId: 'build' }
 const inventory: Awaited<ReturnType<typeof api.executors.discover>> = { routeHostId: remote.id, runtimeId: 'catalogue-host', executors: [{
  executorId: remoteInput.executorId, providerId: 'codex', label: 'Build', command: 'codex',
  source: 'registered', availability: 'unknown', configRevision: 'a'.repeat(64)
 }] }
 let completeInventory!: (value: typeof inventory) => void
 let completeLocal!: (value: NativeAgentSessionsResult) => void
 const discover = vi.spyOn(api.executors, 'discover')
  .mockImplementationOnce(() => new Promise(resolve => { completeInventory = resolve }))
  .mockResolvedValue(inventory)
 const list = vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => {
  if (input.hostId === 'local' && localPending) return new Promise(resolve => { completeLocal = resolve })
  const result = catalog(input)
  if (input.hostId === remote.id) result.sessions[0]!.title = 'Saved on build Host'
  return result
 })
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 seed({ config: { ...config, hosts: [...config.hosts, remote] }, hostExecutorInventories: {} })
 await act(async () => root.render(<LauncherResumePicker />))
 await click(button('Resume'))
 expect(list.mock.calls).toEqual([[localInput]])
 if (!localPending) expect(document.querySelector('[role="option"]')?.textContent).toContain('Saved original')
 await act(async () => completeInventory(inventory))
 expect(list.mock.calls).toEqual([[localInput], [remoteInput]])
 if (localPending) await act(async () => completeLocal(catalog(localInput)))
 const choices = [...document.querySelectorAll('[role="option"]')].map(row => row.textContent)
 expect(choices).toEqual(expect.arrayContaining([expect.stringContaining('Saved original'), expect.stringContaining('Saved on build Host')]))

 list.mockImplementation(async input => catalog(input))
 await click(document.querySelector('[aria-label="Refresh discovery"]')!)
 expect(list.mock.calls).toEqual([[localInput], [remoteInput], [localInput], [remoteInput]])
 expect(discover).toHaveBeenCalledTimes(2)
})

it('queries only the changed Executor and ignores its superseded response', async () => {
 const first = { hostId: 'local', executorId: 'codex' }
 const changed = { hostId: 'local', executorId: 'another' }
 const another = { ...config.executors.codex!, label: 'Another Executor' }
 const configured = { ...config, executors: { ...config.executors, another } }
 let completeOld!: (value: NativeAgentSessionsResult) => void
 const list = vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(input => input.executorId === first.executorId
  ? Promise.resolve(catalog(input))
  : new Promise(resolve => { completeOld = resolve }))
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 seed({ config: configured })
 await open()
 expect(list.mock.calls).toEqual([[first], [changed]])

 const newer = catalog(changed, 'new-profile')
 newer.sessions[0]!.source.nativeHandle.sessionId = 'current-profile'
 newer.sessions[0]!.title = 'Current profile conversation'
 list.mockResolvedValue(newer)
 await act(async () => useAppStore.setState({ config: { ...configured,
  executors: { ...configured.executors, another: { ...another, args: ['--profile', 'new'] } } } }))
 expect(list.mock.calls).toEqual([[first], [changed], [changed]])
 const stale = catalog(changed)
 stale.sessions[0]!.source.nativeHandle.sessionId = 'superseded-profile'
 stale.sessions[0]!.title = 'Superseded profile conversation'
 await act(async () => completeOld(stale))
 const choices = [...document.querySelectorAll('[role="option"]')].map(row => row.textContent)
 expect(choices).toEqual(expect.arrayContaining([expect.stringContaining('Saved original'), expect.stringContaining('Current profile conversation')]))
 expect(choices).toHaveLength(2)
})

it('keeps the original selected conversation when another source completes later with newer entries', async () => {
 let complete!: (value: NativeAgentSessionsResult) => void
 const pending = new Promise<NativeAgentSessionsResult>(resolve => { complete = resolve })
 useAppStore.setState({ config: { ...config, executors: { ...config.executors,
  another: { ...config.executors.codex!, label: 'Another Executor' } } } })
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(input => input.executorId === 'codex' ? Promise.resolve(catalog(input)) : pending)
 const read = vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 await open()
 const later = catalog({ hostId: 'local', executorId: 'another' }); later.sessions[0]!.source.nativeHandle.sessionId = 'later-native'
 later.sessions[0]!.title = 'Newer conversation'; later.sessions[0]!.updatedAt = 5000
 await act(async () => complete(later))
 expect(document.querySelectorAll('[role="option"]')).toHaveLength(2)
 expect(document.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain('Saved original')
 expect(read).toHaveBeenCalledTimes(1)
 expect(document.querySelector('[aria-label="Selected Session details"]')?.textContent).not.toContain('later-native')
})

it('ignores a stale native detail response after a different conversation has been selected', async () => {
 let complete!: (value: NativeAgentHistoryResult) => void
 const pending = new Promise<NativeAgentHistoryResult>(resolve => { complete = resolve })
 const entries = catalog({ hostId: 'local', executorId: 'codex' })
 const second = structuredClone(entries.sessions[0]!); second.source.nativeHandle.sessionId = 'second-native'; second.title = 'Second conversation'; second.updatedAt = 1000
 entries.sessions.push(second)
 vi.spyOn(api.sessions, 'nativeSessions').mockResolvedValue(entries)
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(input => input.source.nativeHandle.sessionId === 'native-original' ? pending : Promise.resolve(nativePage(input, 'SECOND answer')))
 await open()
 await click([...document.querySelectorAll<HTMLElement>('[role="option"]')].find(element => element.textContent?.includes('Second conversation'))!)
 expect(document.querySelector('[aria-label="Selected Session details"]')?.textContent).toContain('SECOND answer')
 await act(async () => complete(nativePage({ hostId: 'local', executorId: 'codex', source: entries.sessions[0]!.source }, 'STALE answer')))
 expect(document.querySelector('[aria-label="Selected Session details"]')?.textContent).toContain('SECOND answer')
 expect(document.querySelector('[aria-label="Selected Session details"]')?.textContent).not.toContain('STALE answer')
})

it.each(['Host', 'canonical SID', 'Run'])('keeps the original reading when a managed native refresh races a different %s', async change => {
 const id = 'managed-original', listed = catalog({ hostId: 'local', executorId: 'codex' })
 const native = listed.sessions[0]!
 native.managed = { agentSessionId: id, executorId: 'codex', run: { runId: 'listed-run' }, state: 'active' }
 const refreshed = running(id)
 if (refreshed.kind !== 'agent') throw new Error('Expected an Agent')
 vi.spyOn(api.sessions, 'nativeSessions').mockResolvedValue(listed)
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 const recover = vi.spyOn(api.sessions, 'recover').mockResolvedValue({ kind: 'resumed', session: refreshed })
 const create = vi.spyOn(api.sessions, 'launchAgent')
 let finishRefresh!: () => void
 const refresh = vi.spyOn(api.sessions, 'refresh').mockImplementation(() => new Promise(resolve => {
  finishRefresh = () => resolve(refreshed)
 }))
 await open()
 await click(button('Resume Session'))
 expect(refresh).toHaveBeenCalledExactlyOnceWith({ kind: 'agent', hostId: 'local', agentSessionId: id, run: native.managed.run })

 // A membership publication can claim the presentation while the read is pending.
 const hostId = change === 'Host' ? 'other-route' : 'local'
 const agentSessionId = change === 'canonical SID' ? 'other-canonical' : id
 const current = { ...refreshed, hostId, runUnobserved: true as const,
  control: { ...refreshed.control, hostId, agentSessionId, run: { runId: 'prior-run' } } }
 const prompt = { id: 'held-input', agentSessionId, kind: 'user_message' as const, source: 'user' as const,
  status: 'complete' as const, createdAt: 1, updatedAt: 1, title: 'Input', content: 'Original work' }
 const timeline = { sourceHostId: 'original-core', agentSessionId, revision: 1, items: [prompt] }
 const tab = createWorkbenchTab('held', { regionId: 'held-region', kind: 'agent', phase: 'attached', workspaceId: workspace.id, sessionId: id })
 const tabs = { ...useAppStore.getState().tabs, held: tab }
 let finishTimeline!: () => void
 const read = vi.spyOn(api.sessions, 'timeline').mockImplementation(() => new Promise(resolve => {
  finishTimeline = () => resolve({ ...timeline, revision: 2 })
 }))
 await act(async () => useAppStore.setState({ sessions: [current], timelines: { [id]: timeline }, tabs,
  layouts: { project: createWorkspaceLayout('group', Object.keys(tabs)) }, agentComposerDrafts: { [id]: 'Original draft' } }))
 const pending = useAppStore.getState().resyncTimeline(id, { observationOnly: true })
 expect(read).toHaveBeenCalledExactlyOnceWith(current.control)
 await act(async () => { finishRefresh() })
 const after = useAppStore.getState()
 await act(async () => { finishTimeline(); await pending })
 expect(create).not.toHaveBeenCalled()
 expect(after.agentComposerDrafts[id]).toBe('Original draft')
 expect(after.timelines[id]).toBe(timeline)
 if (change === 'Run') {
  expect(recover).toHaveBeenCalledExactlyOnceWith(refreshed.control, workspace.path, expect.any(String), expect.any(Object))
  expect(after.sessions[0]?.control).toEqual(refreshed.control)
 } else {
  expect(recover).not.toHaveBeenCalled()
  expect(after.sessions[0]).toBe(current)
  expect(after.tabs).toBe(tabs)
  expect(document.body.textContent).toContain('another Session. No recovery was requested')
  expect(button('Resume Session').disabled).toBe(false)
 }
 expect(useAppStore.getState().timelines[id]).toEqual({ ...timeline, revision: 2 })
})

it('rejects an active managed native source changed after discovery, before state write or recovery', async () => {
 const native = catalog({ hostId: 'local', executorId: 'codex' }).sessions[0]!
 native.managed = { agentSessionId: 'managed-original', executorId: 'codex', run: { runId: 'listed-run' }, state: 'active' }
 const switched = running('managed-original', 'DIFFERENT-native')
 vi.spyOn(api.sessions, 'refresh').mockResolvedValue(switched)
 const recover = vi.fn(async () => switched)
 useAppStore.setState({ recoverSession: recover })
 let refused = false
 await useAppStore.getState().resumeNativeSession({ hostId: 'local', executorId: 'codex', workspacePath: _tail_fixturePath("repo"), agentSessionId: 'unused', createOperationId: 'resume-original', nativeResumeSource: native.source }, native, candidate('cap').capabilities).catch(() => { refused = true })
 expect(refused, 'changed native source must be refused').toBe(true)
 expect(recover).not.toHaveBeenCalled()
 expect(useAppStore.getState().sessions).toHaveLength(0)
})

it('does not manufacture original native identity when a Core receipt has a different native handle', async () => {
 const native = catalog({ hostId: 'local', executorId: 'codex' }).sessions[0]!
 vi.spyOn(api.sessions, 'launchAgent').mockResolvedValue({ created: { kind: 'agent', agentSessionId: 'adopted', hostId: 'local', providerId: 'codex', executorId: 'codex', workspacePath: _tail_fixturePath("repo"), run: { runId: 'real-run' }, retiredRuns: [], createdAt: _reshape_fixtureEpoch(0, 0, 100), updatedAt: _reshape_fixtureEpoch(0, 0, 2000), nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'DIFFERENT-native' } }, projectionFailures: [{ step: 'session', message: 'display read unavailable' }] })
 let refused = false
 await useAppStore.getState().resumeNativeSession({ hostId: 'local', executorId: 'codex', workspacePath: _tail_fixturePath("repo"), agentSessionId: 'adopted', createOperationId: 'resume-original', nativeResumeSource: native.source }, native, candidate('cap').capabilities).catch(() => { refused = true })
 expect(refused, 'actual Core native witness must match selected source').toBe(true)
})

it('keeps the complete original native resume body after unknown ACK and same-ID refreshed source', async () => {
 let revision = 'original-lifetime'
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => catalog(input, revision))
 const resume = vi.fn().mockRejectedValue(new Error('ACK unknown'))
 seed({ resumeNativeSession: resume }); await open()
 await click(button('Resume Session'))
 const original = structuredClone(resume.mock.calls[0]![0])
 revision = 'REPLACED-lifetime'
 await click(button(/All projects/))
 await click(document.querySelector<HTMLButtonElement>('button[aria-label="Refresh discovery"]')!)
 await click(button('Resume Session'))
 expect(resume.mock.calls[1]![0]).toEqual(original)
})

it('invalidates old reveal permanently on close, even when reopened onto the same native key', async () => {
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => catalog(input))
 let finish!: () => void
 const resume = vi.fn(() => new Promise<undefined>(resolve => { finish = () => resolve(undefined) }))
 seed({ resumeNativeSession: resume }); await open(); await click(button('Resume Session'))
 const reveal = resume.mock.calls[0]![3] as unknown as () => boolean
 await click(document.querySelector<HTMLButtonElement>('button[aria-label="Close resume picker"]')!)
 expect(reveal()).toBe(false)
 await click(button('Resume'))
 const oldIsRevealed = reveal()
 await act(async () => finish())
 expect(oldIsRevealed, 'a new open cannot restore an old request navigation lease').toBe(false)
})


it('retains a previously listed native candidate when a fulfilled partial catalog cannot read that source', async () => {
 let partial = false
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => partial
  ? { ...catalog(input), sessions: [], issues: [{ code: 'SOURCE_UNAVAILABLE', message: 'Original transcript is temporarily unreadable' }] }
  : catalog(input))
 await open()
 expect(document.querySelectorAll('[role=option]')).toHaveLength(1)
 partial = true
 await click(button(/All projects/))
 await click(document.querySelector<HTMLButtonElement>('button[aria-label="Refresh discovery"]')!)
 expect(document.querySelectorAll('[role=option]'), 'partial observation failure cannot erase known candidate').toHaveLength(1)
 expect(document.querySelector('[role=dialog]')?.textContent).toContain('Original transcript is temporarily unreadable')
})

it('discovers and filters by an Executor registered only on the execution Host', async () => {
 const remote = { id: 'remote', kind: 'ssh' as const, label: 'Build Host', hostname: 'private.invalid' }
 const remoteWorkspace = { ...workspace, hostId: remote.id }
 const inspect = vi.spyOn(api.executors, 'discover').mockResolvedValue({ routeHostId: remote.id, runtimeId: 'original-remote-runtime',
  executors: [{ executorId: 'remote-profile', providerId: 'codex', label: 'Remote profile', command: 'codex',
   source: 'registered', availability: 'unknown', configRevision: 'original-remote-config' }] })
 const list = vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => catalog(input))
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 seed({ config: { ...config, hosts: [...config.hosts, remote], workspaces: [remoteWorkspace] }, hostExecutorInventories: {} })
 await act(async () => root.render(<LauncherResumePicker workspace={remoteWorkspace} />))
 await click(button('Resume'))
 expect(inspect).toHaveBeenCalledExactlyOnceWith(remote.id)
 expect(list).toHaveBeenCalledExactlyOnceWith({ hostId: remote.id, executorId: 'remote-profile' })
 await filterExecutor('remote-profile')
 expect(document.querySelectorAll('[role=option]')).toHaveLength(1)
 expect(document.querySelector('[role=option]')?.textContent).toContain('Saved original')
})

it('does not retain the old profile in a partial result from the same Executor ID', async () => {
 const list = vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => catalog(input))
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 await open()
 expect(document.querySelector('[role=option]')?.textContent).toContain('Saved original')
 list.mockImplementation(async input => {
  const fresh = catalog(input)
  fresh.sessions[0] = { ...fresh.sessions[0]!, title: 'New profile conversation', source: { ...fresh.sessions[0]!.source,
   nativeHandle: { ...fresh.sessions[0]!.source.nativeHandle, sessionId: 'new-profile-id', transcriptPath: _tail_fixturePath('new-profile/thread.jsonl') } } }
  return { ...fresh, executorSource: { configRevision: 'b'.repeat(64) },
   issues: [{ code: 'PARTIAL', message: 'Another source within the new profile is unavailable' }] }
 })
 await act(async () => useAppStore.setState({ config: { ...config, executors: { codex: { ...config.executors.codex!, env: { PROFILE_HOME: '/new-profile' } } } } }))
 const options = [...document.querySelectorAll('[role=option]')]
 expect(options).toHaveLength(1)
 expect(options[0]?.textContent).toContain('New profile conversation')
})

it('keeps equal native IDs at different transcript paths and dispatches the selected exact source', async () => {
 const original = catalog({ hostId: 'local', executorId: 'codex' }).sessions[0]!
 const other = { ...original, title: 'Other original source', source: { ...original.source,
  nativeHandle: { ...original.source.nativeHandle, transcriptPath: _tail_fixturePath('other-profile/thread.jsonl') } } }
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => ({ ...catalog(input), sessions: [original, other] }))
 const history = vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 const resume = vi.fn<typeof initial.resumeNativeSession>().mockResolvedValue(undefined)
 seed({ resumeNativeSession: resume })
 await open()
 expect(document.querySelectorAll('[role=option]')).toHaveLength(2)
 await click(button(/^Other original source/))
 expect(history.mock.calls.at(-1)?.[0].source).toEqual(other.source)
 await click(button('Resume Session'))
 expect(resume).toHaveBeenCalledWith(expect.objectContaining({ nativeResumeSource: other.source }), other, expect.anything(), expect.any(Function), false)
})

it('reconciles a managed native candidate through the exact original operation after a lost reopen ACK', async () => {
 const native = catalog({ hostId: 'local', executorId: 'codex' }).sessions[0]!
 native.managed = { agentSessionId: 'retired-original', executorId: 'codex', run: { runId: 'retired-run' }, state: 'retired', retiredAt: _reshape_fixtureEpoch(0, 0, 500) }
 const restored = running('retired-original')
 vi.spyOn(api.sessions, 'reopen').mockRejectedValue(new Error('Original reopen ACK is unknown'))
 vi.spyOn(api.sessions, 'reconcileReopen').mockResolvedValue(restored)
 vi.spyOn(api.sessions, 'creation').mockResolvedValue({ kind: 'agent', agentSessionId: restored.id, hostId: 'local', providerId: 'codex', executorId: 'codex', workspacePath: _tail_fixturePath("repo"), run: restored.control.run, retiredRuns: [], createdAt: _reshape_fixtureEpoch(0, 0, 100), updatedAt: _reshape_fixtureEpoch(0, 0, 2000), nativeHandle: native.source.nativeHandle })
 vi.spyOn(api.sessions, 'refresh').mockResolvedValue(restored)
 const input = { hostId: 'local', executorId: 'codex', workspacePath: _tail_fixturePath("repo"), agentSessionId: 'unused-new-id',
  createOperationId: 'original-retired-resume', nativeResumeSource: native.source }
 const resume = useAppStore.getState().resumeNativeSession
 await expect(resume(input, native, candidate('cap').capabilities)).rejects.toThrow('Original reopen ACK is unknown')
 expect(api.sessions.creation).not.toHaveBeenCalled()
 const result = await resume(input, native, candidate('cap').capabilities, undefined, true)
 expect(result?.id).toBe('retired-original')
 expect(api.sessions.reconcileReopen).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', agentSessionId: 'retired-original' },
   native.managed.retiredAt, input.createOperationId)
})

it('explains a native recovery that did not confirm a current Session while keeping the picker actionable', async () => {
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => catalog(input))
 seed({ resumeNativeSession: vi.fn(async () => undefined) }); await open()
 await click(button('Resume Session'))
 expect(document.querySelector('.launcher-resume__feedback')?.textContent).toMatch(/did not confirm a current Session|did not complete|unknown/i)
 expect(button('Resume Session').disabled).toBe(false)
})


it('invalidates an old native reveal when a search changes selection away and back', async () => {
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => catalog(input))
 let finish!: () => void
 const resume = vi.fn(() => new Promise<undefined>(resolve => { finish = () => resolve(undefined) }))
 seed({ resumeNativeSession: resume }); await open(); await click(button('Resume Session'))
 const reveal = resume.mock.calls[0]![3] as unknown as () => boolean
 const input = document.querySelector<HTMLInputElement>('input[aria-label="Search saved Sessions"]')!
 async function search(value: string) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) }) }
 await search('No-match'); expect(reveal()).toBe(false)
 await search('')
 const oldIsRevealed = reveal(); await act(async () => finish())
 expect(oldIsRevealed, 'search-derived selection cannot renew an old navigation lease').toBe(false)
})

it('checks the original creation after unknown ACK even when the Executor configuration changed', async () => {
 const native = catalog({ hostId: 'local', executorId: 'codex' }).sessions[0]!
 const restored = running('adopted')
 const original = { kind: 'agent' as const, agentSessionId: restored.id, hostId: 'local', providerId: 'codex' as const, executorId: 'codex',
  workspacePath: _tail_fixturePath("repo"), run: restored.control.run, retiredRuns: [], createdAt: _reshape_fixtureEpoch(0, 0, 100), updatedAt: _reshape_fixtureEpoch(0, 0, 2000), nativeHandle: native.source.nativeHandle,
  creation: { createOperationId: 'original-operation', initialPrompt: 'not-requested' as const } }
 vi.spyOn(api.sessions, 'creation').mockResolvedValue(original)
 vi.spyOn(api.sessions, 'refresh').mockResolvedValue(restored)
 const launch = vi.spyOn(api.sessions, 'launchAgent').mockRejectedValue(new Error('A changed Executor must not replay the original launch'))
 useAppStore.setState({ config: { ...config, executors: { codex: { ...config.executors.codex!, args: ['--new-setting'], env: { CODEX_HOME: _tail_fixturePath("changed-history") } } } } })
 await expect(useAppStore.getState().resumeNativeSession({ hostId: 'local', executorId: 'codex', workspacePath: _tail_fixturePath("repo"),
  agentSessionId: 'adopted', createOperationId: 'original-operation', nativeResumeSource: native.source }, native, candidate('cap').capabilities, () => true, true)).resolves.toMatchObject({ id: 'adopted' })
 expect(launch).not.toHaveBeenCalled()
 expect(api.sessions.creation).toHaveBeenCalledWith('local', 'adopted')
})

it('rejects a native source changed in the same Run while retaining the old binding and healthy Agent', async () => {
 const native = catalog({ hostId: 'local', executorId: 'codex' }).sessions[0]!
 native.managed = { agentSessionId: 'managed-original', executorId: 'codex', run: { runId: 'listed-run' }, state: 'active' }
 const current = { ...running('managed-original'), observedNativeHandle: { kind: 'provider' as const, providerId: 'codex' as const, sessionId: 'different-current-conversation' } }
 vi.spyOn(api.sessions, 'refresh').mockResolvedValue(current)
 const recover = vi.fn(async () => current)
 useAppStore.setState({ recoverSession: recover })
 await expect(useAppStore.getState().resumeNativeSession({ hostId: 'local', executorId: 'codex', workspacePath: _tail_fixturePath("repo"),
  agentSessionId: 'unused', createOperationId: 'source-specific-resume', nativeResumeSource: native.source }, native, candidate('cap').capabilities)).rejects.toThrow('another conversation identity')
 expect(recover).not.toHaveBeenCalled()
 expect(useAppStore.getState().sessions).toHaveLength(0)
})

it('reads older messages from the exact selected source and keeps visible messages after a page failure', async () => {
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => catalog(input))
 let fail = true
 const read = vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => {
  if (!input.cursor) return { ...nativePage(input), nextCursor: 'native-page-before-current' }
  if (fail) throw new Error('Original source is temporarily unreadable')
  return { ...nativePage(input, 'Older original answer'), items: [{ id: 'older-answer', kind: 'assistant-message', contentParts: [{ kind: 'text', text: 'Older original answer' }] }] }
 })
 await open()
 await click(button('Read older messages'))
 expect(document.body.textContent).toContain('The original saved answer')
 expect(document.body.textContent).toContain('Original source is temporarily unreadable')
 expect(button('Resume Session').disabled).toBe(false)
 fail = false
 await click(button('Read older messages'))
 const detail = document.querySelector('[aria-label="Selected Session details"]')!
 expect(detail.textContent).toContain('Older original answer')
 expect(detail.textContent).toContain('The original saved answer')
 expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: 'local', executorId: 'codex',
  source: catalog({ hostId: 'local', executorId: 'codex' }).sessions[0]!.source, cursor: 'native-page-before-current', limit: 100 }))
})

it('refuses details for another saved identity while preserving the exact Resume choice', async () => {
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => catalog(input))
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => ({ ...nativePage(input, 'UNRELATED answer'),
  source: { providerId: 'codex', nativeSessionId: 'unrelated-native' } }))
 await open()
 expect(document.body.textContent).not.toContain('UNRELATED answer')
 expect(document.body.textContent).toContain('another saved source')
 expect(button('Resume Session').disabled).toBe(false)
})

it('discards old details after refreshing the same conversation to a new source lifetime', async () => {
 let revision = 'original-lifetime', complete!: (value: NativeAgentHistoryResult) => void
 const pending = new Promise<NativeAgentHistoryResult>(resolve => { complete = resolve })
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => catalog(input, revision))
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(input => input.source.revision === 'original-lifetime' ? pending : Promise.resolve(nativePage(input, 'CURRENT saved answer')))
 await open()
 revision = 'replaced-lifetime'
 await click(document.querySelector<HTMLButtonElement>('button[aria-label="Refresh discovery"]')!)
 expect(document.body.textContent).toContain('CURRENT saved answer')
 await act(async () => complete(nativePage({ hostId: 'local', executorId: 'codex', source: catalog({ hostId: 'local', executorId: 'codex' }).sessions[0]!.source }, 'OLD saved answer')))
 expect(document.body.textContent).toContain('CURRENT saved answer')
 expect(document.body.textContent).not.toContain('OLD saved answer')
})

it('pauses discovery observations without hiding completed choices and ignores the cancelled observer result', async () => {
 let complete!: (value: NativeAgentSessionsResult) => void
 const pending = new Promise<NativeAgentSessionsResult>(resolve => { complete = resolve })
 useAppStore.setState({ config: { ...config, executors: { ...config.executors, another: { ...config.executors.codex!, label: 'Another Executor' } } } })
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(input => input.executorId === 'codex' ? Promise.resolve(catalog(input)) : pending)
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 await open(); await click(button('Pause updates'))
 expect(document.body.textContent).toContain('Discovery updates paused')
 expect(document.querySelectorAll('[role="option"]')).toHaveLength(1)
 expect(button('Resume Session').disabled).toBe(false)
 const later = catalog({ hostId: 'local', executorId: 'another' }); later.sessions[0]!.source.nativeHandle.sessionId = 'cancelled-source'
 await act(async () => complete(later))
 expect(document.querySelectorAll('[role="option"]')).toHaveLength(1)
 expect(document.body.textContent).not.toContain('cancelled-source')
})

it.each([true, false])('retains known Sessions and refreshes a ready Host independently (unrelated pending=%s)', async unrelatedPending => {
 const remote = { id: 'remote', kind: 'ssh' as const, label: 'Build Host', hostname: 'private.invalid' }
 const input = { hostId: 'local', executorId: 'codex' }
 const original = catalog(input).sessions[0]!
 const source = { hostId: 'local', agentSessionId: 'audit-retired', state: 'retired' as const, retiredAt: 500,
  history: { providerId: 'codex' as const, executorId: 'codex', workspacePath: workspace.path, createdAt: 100,
   nativeHandle: original.source.nativeHandle } }
 let localReads = 0
 const reads = vi.spyOn(api.sessions, 'historySources').mockImplementation(async options => {
  if (options?.hostId === 'remote' && unrelatedPending) return new Promise(() => {})
  return { sources: ++localReads === 1 ? [source] : [], warnings: [] }
 })
 vi.spyOn(api.sessions, 'nativeSessions').mockResolvedValue({ ...catalog(input), sessions: [] })
 vi.spyOn(api.executors, 'discover').mockResolvedValue({ routeHostId: remote.id, runtimeId: 'audit-runtime', executors: [] })
 vi.spyOn(api.sessions, 'historyPage').mockResolvedValue({ agentSessionId: source.agentSessionId, ...nativePage({ ...input, source: original.source }) })
 seed({ config: unrelatedPending ? { ...config, hosts: [...config.hosts, remote] } : config })
 await open()
 expect(document.querySelector('[role=option]')?.textContent).toContain(source.agentSessionId)
 await click(document.querySelector('[aria-label="Close resume picker"]')!)
 await click(button('Resume'))
 expect(reads.mock.calls.filter(([options]) => options?.hostId === 'local')).toHaveLength(2)
 const option = document.querySelector('[role=option]')
 expect(option, 'retain a known Session without a confirmed deletion').not.toBeNull()
 expect(option!.textContent).toContain(source.agentSessionId)
})

it('does not merge actual remote profile changes using an older inventory revision', async () => {
 const remote = { id: 'remote', kind: 'ssh' as const, label: 'Build Host', hostname: 'private.invalid' }
 const remoteWorkspace = { ...workspace, hostId: remote.id }
 const descriptor = { executorId: 'remote-profile', providerId: 'codex', label: 'Remote profile', command: 'codex',
   source: 'registered', availability: 'unknown', configRevision: 'old-profile' } as const
 const inventory = vi.spyOn(api.executors, 'discover').mockResolvedValue({ routeHostId: remote.id, runtimeId: 'catalogue-host',
   executors: [descriptor] })
 const list = vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => catalog(input))
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(async input => nativePage(input))
 seed({ config: { ...config, hosts: [...config.hosts, remote], workspaces: [remoteWorkspace] }, hostExecutorInventories: {} })
 await act(async () => root.render(<LauncherResumePicker workspace={remoteWorkspace} />))
 await click(button('Resume'))
 expect(document.querySelectorAll('[role=option]')).toHaveLength(1)
 expect(document.querySelector('[role=option]')?.textContent).toContain('Saved original')
 inventory.mockRejectedValue(new Error('Current remote inventory is unavailable'))
 list.mockImplementation(async input => {
  const result = catalog(input)
  const item = result.sessions[0]!
  result.sessions[0] = { ...item, title: 'New remote profile', source: { ...item.source, nativeHandle: { ...item.source.nativeHandle,
   sessionId: 'new-remote-profile', transcriptPath: _tail_fixturePath('new-remote-profile/session.jsonl') } } }
  return { ...result, executorSource: { runtimeId: 'catalogue-host', configRevision: 'b'.repeat(64) }, issues: [{ code: 'SOURCE_PARTIAL', message: 'The new profile returned a partial directory' }] }
 })
 await click(document.querySelector('[aria-label="Refresh discovery"]')!)
 expect(document.body.textContent).toContain('New remote profile')
 expect([...document.querySelectorAll('[role=option]')].map(row => row.textContent).join(' ')).not.toContain('Saved original')

 const executorSource = { runtimeId: 'catalogue-host', configRevision: 'b'.repeat(64) }
 list.mockImplementation(async input => ({ ...catalog(input), executorSource, sessions: [],
  issues: [{ code: 'SOURCE_PARTIAL', message: 'An unchanged source is temporarily unavailable' }] }))
 await act(async () => useAppStore.setState({ hostExecutorInventories: { [remote.id]: { input: remote, state: 'ready',
  result: { routeHostId: remote.id, runtimeId: executorSource.runtimeId, executors: [{ ...descriptor, configRevision: executorSource.configRevision }] } } } }))
 expect(document.querySelector('[role=option]')?.textContent).toContain('New remote profile')
 expect(document.querySelectorAll('[role=option]')).toHaveLength(1)
})


it('keeps the original receipt unresolved and can open a Run started by another operation', async () => {
 const input = { hostId: 'local', executorId: 'codex' }
 const original = catalog(input).sessions[0]!
 const source = { hostId: 'local', agentSessionId: 'audit-receipt', state: 'retired' as const, retiredAt: 500,
   pendingReopen: { operationId: 'audit-intended-operation' },
   history: { providerId: 'codex' as const, executorId: 'codex', workspacePath: workspace.path, createdAt: 100,
    nativeHandle: original.source.nativeHandle } }
 const active = running(source.agentSessionId)
 vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [source], warnings: [] })
 vi.spyOn(api.sessions, 'nativeSessions').mockResolvedValue({ ...catalog(input), sessions: [] })
 vi.spyOn(api.sessions, 'historyPage').mockResolvedValue({ agentSessionId: source.agentSessionId, ...nativePage({ ...input, source: original.source }) })
 const check = vi.spyOn(api.sessions, 'reconcileReopen').mockRejectedValue(new Error('The Session has a different current lifecycle operation. Read its actual state.'))
 const reopen = vi.spyOn(api.sessions, 'reopen')
 vi.spyOn(api.sessions, 'creation').mockResolvedValue({ kind: 'agent', agentSessionId: source.agentSessionId, hostId: 'local',
  providerId: 'codex', executorId: 'codex', workspacePath: workspace.path,
  run: active.control.run, retiredRuns: [{ runId: 'old-run' }], createdAt: 100, updatedAt: 700,
  nativeHandle: original.source.nativeHandle, reopenedFrom: { run: { runId: 'old-run' }, source: 'user', observedAt: source.retiredAt } })
 vi.spyOn(api.sessions, 'refresh').mockResolvedValue(active)
 await open()
 await click(button('Check original resume'))
 expect(check).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', agentSessionId: source.agentSessionId }, source.retiredAt, 'audit-intended-operation')
 expect(reopen).not.toHaveBeenCalled()
 expect(document.body.textContent).toContain('Original resume unconfirmed')
 expect(api.sessions.creation).not.toHaveBeenCalled()
 await click(button('Open current Session'))
 expect(api.sessions.refresh).toHaveBeenCalledExactlyOnceWith(active.control)
 expect(useAppStore.getState().sessions.find(session => session.id === active.id)).toMatchObject(active)
 await click(button('Resume'))
 expect(button('Check original resume')).toBeDefined()
 expect(reopen).not.toHaveBeenCalled()
})
