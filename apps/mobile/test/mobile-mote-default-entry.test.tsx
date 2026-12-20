import { appendFileSync } from 'node:fs'
import { threadRecoveryFixture } from '../../../packages/core/test/helpers/mote-thread-recovery'
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '../../../packages/core/src/agent-session-recovery/continuity-contract'
import { act } from 'react'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import type { MoteDialogueInputInspection, MoteDialoguePage, MoteDialogueRecoveryInspection, MoteDialogueRecoveryRequest } from '@agentmux/core/mote-dialogue'
import { PMO_TEAMS_TOPIC_ID } from '@agentmux/core/mote-preferences'
import { MobileApp } from '../src/MobileApp'
import { MobileConversationSurface } from '../src/conversation/MobileConversationSurface'
import type { MobileMoteDialogue } from '../src/conversation/MobileMoteConversation'
import { createBrowserPlatform } from '../src/platform/browser'
import { DeviceWorkfaceStore, emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, deferred, editor, evidence, fixture, mount, mounted, paste, session, waitForElement } from './conversation-fixture'
import { openPrimary } from './mobile-root-navigation'
import { fixturePath } from '../../../test/fixture-values.mjs'

const connected = { state: 'connected' as const, message: '原 Host 已连接' }
const hostId = 'host-original', mainSid = 'other', workerSid = 'peer'
const spaceId = 'mote-chosen', zoneId = 'chosen-zone', workspaceId = 'chosen-workspace', workspacePath = fixturePath('mote-entry')
const main = { hostId, sessionId: mainSid, displayWorkspaceId: workspaceId, groupId: 'chosen-group', tabId: 'chosen-tab', regionId: 'chosen-main' }
const content = { hostId, workspaceId, workspacePath, zoneId }
const target = { spaceId, zoneId, expectedResource: { hostId, workspaceId, workspacePath } }
const identity = { name: '原承接者', project: '原 Mote', mote: { spaceId, name: '原 Mote', contentReference: content } }
function catalog(): AgentMuxSpaceCatalog {
  const primary = { ...main, sessionId: 'session-original', tabId: 'primary-tab', regionId: 'primary-main' }
  const place = (regionId: string) => ({ spaceId, zoneId, workspaceId, displayWorkspaceId: workspaceId, groupId: main.groupId, tabId: main.tabId, regionId })
  return { spaces: [
    { spaceId: 'mote-primary', kind: 'mote', name: '另一主 Mote', topicId: PMO_TEAMS_TOPIC_ID, hostId, directoryPath: workspacePath, projectId: null },
    { spaceId, kind: 'mote', name: '原 Mote', topicId: 'chosen-topic', hostId, directoryPath: workspacePath, projectId: null }
  ], zones: [{ zoneId, workspaceId, hostId, directoryPath: workspacePath, kind: 'home', branch: null }], bindings: [{ spaceId, zoneId }],
  tabs: [{ tabId: main.tabId, zoneId, workspaceId, name: '原工作', regionIds: ['chosen-worker', main.regionId] }],
  // A member deliberately precedes Main in both regions and display rows.
  regions: [{ tabId: main.tabId, regionId: 'chosen-worker', kind: 'agent', agentSessionId: workerSid, runId: session(workerSid).run.runId, execution: { hostId, cwd: workspacePath } },
    { tabId: main.tabId, regionId: main.regionId, kind: 'agent', agentSessionId: mainSid, runId: session(mainSid).run.runId, execution: { hostId, cwd: workspacePath } }],
  locations: [place('chosen-worker'), place(main.regionId)],
  motePresentation: [{ spaceId: 'mote-primary', content: null, quickMode: { status: 'saved', version: 'primary-version', defaults: { conversation: primary } }, conversation: primary },
    { spaceId, content, quickMode: { status: 'saved', version: 'chosen-version', defaults: { conversation: main, conversationRevision: 'chosen-role' } }, conversation: main }],
  agentPresentation: [workerSid, mainSid, 'session-original'].map(agentSessionId => ({ agentSessionId, name: agentSessionId === workerSid ? '原成员' : agentSessionId === mainSid ? '原承接者' : '另一承接者',
    project: '原 Mote', group: 'working', state: 'working', detail: '', providerId: 'codex', recap: null })) }
}
function dialogue(): MoteDialoguePage {
  return { main: { target, identity: { hostId, moteId: spaceId }, status: 'ready', resource: { ...content, zonePath: workspacePath, path: 'MOTE.md' },
    documentRevision: 'chosen-version', roleRevision: 'chosen-role', current: main, issue: null }, links: [], incarnation: 'original-journal', throughSequence: 0,
    next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null }
}
beforeEach(async () => {
  localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
  await getDeviceWorkface().updatePresentation({ selectedSessionId: 'session-original', hostUrl: '', panel: 'conversation' },
    { primary: 'focus', showSession: false, showGoalWork: false, recentMoteSpaceId: spaceId, identity: null, profile: null })
})
afterEach(async () => {
  for (const item of mounted.splice(0)) { await act(async () => item.root.unmount()); item.element.remove() }
  document.body.replaceChildren(); vi.restoreAllMocks()
})
afterAll(() => {
  const marker = (globalThis as any).__mobileMoteEntryEvaluated
  expect(marker, 'The real MobileApp source was evaluated').toBeDefined()
  if (process.env.AGENTMUX_TEST_MOTE_ENTRY_TRACE) appendFileSync(process.env.AGENTMUX_TEST_MOTE_ENTRY_TRACE, JSON.stringify({ phase: 'evaluated', ...marker }) + '\n')
})
async function original(facts = catalog()) {
  const f = fixture(), owner = getDeviceWorkface()
  f.client.ensureAgentContinuity = vi.fn()
  f.client.runtimeIdentity = () => ({ hostId, instanceId: 'original-runtime', protocolVersion: 1, processId: null, buildIdentity: 'fixture' })
  const inspect = vi.fn(async (_request: MoteDialogueRecoveryRequest): Promise<MoteDialogueRecoveryInspection> => ({ operation: null }))
  const ensure = vi.fn(async ({ operationId, expectedRun, ...moteMainEntry }: MoteDialogueRecoveryRequest): Promise<MoteDialogueRecoveryInspection> => ({
    operation: { operationId, agentSessionId: moteMainEntry.reference.sessionId, previousRun: expectedRun, moteMainEntry,
      trigger: 'manual', kind: 'reattachable', reason: 'run-running', admittedAt: 1, observedAt: 2, rechecks: 0,
      evidence: { kind: 'run-running', observedAt: 2 }, policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY } }
  }))
  let delayed: ReturnType<typeof deferred<{ catalog: AgentMuxSpaceCatalog }>> | null = null
  const rpc = vi.fn(async (method: string, input: any) => {
    if (method === 'space.ls' || method === 'space.inspect') {
      if (input.target?.spaceId === spaceId && delayed) return delayed.promise
      return { catalog: facts }
    }
    if (method === 'agent.inspect') return { session: f.client.agentSession(input.target.agentSessionId), routeHostId: hostId }
    if (method === 'space.mote.dialogue.recovery.inspect') return inspect(input)
    if (method === 'space.mote.dialogue.recovery.ensure') return ensure(input)
    if (method === 'space.mote.dialogue.read') {
      const page = dialogue(), fact = facts.motePresentation?.find(value => value.spaceId === spaceId)
      if (fact?.quickMode.status !== 'saved' || !fact.quickMode.defaults.conversation) page.main = { ...page.main, current: null, documentRevision: null, roleRevision: 'unbound-role' }
      return page
    }
    if (method === 'space.mote.preferences.read') return { kind: 'quick', target: input.target, status: 'unconfirmed', source: null, defaults: null,
      choices: { executors: [], conversations: [], destinations: [] }, main: false, issue: '原快捷配置待读取；原对象与草稿保留。' }
    if (method === 'space.state') return { state: null }
    return { agents: [], workspaces: [], projects: [], executors: [], unavailable: [], goals: [], categories: [], topics: [] }
  })
  f.client.forwardRpc = rpc as NonNullable<typeof f.client.forwardRpc>
  const platform = createBrowserPlatform(), render = (client = f.client) => <MobileApp client={client} connection={connected} platform={platform} restoreWorkface />
  const view = await mount(render())
  const nav = () => view.element.querySelector<HTMLElement>('.mobile-navigation')!
  await openPrimary(view.element, 'Focus')
  await waitForElement(view.element, '.mobile-session-list')
  return { ...f, owner, rpc, inspect, ensure, view, render, facts, nav,
    delayEntry() { delayed = deferred(); return delayed },
    async directory() { await click(button(view.element, '返回 Mote')); await waitForElement(view.element, '.mobile-mote-choice') } }
}
async function wait(check: () => void) { await vi.waitFor(async () => { await act(async () => {}); check() }, { timeout: 10000, interval: 10 }) }
function mainIsVisible(f: Awaited<ReturnType<typeof original>>) {
  expect(f.owner.snapshot().record.selectedSessionId).toBe(mainSid)
  expect(f.view.element.querySelector('.mobile-conversation-panel')?.hasAttribute('hidden')).toBe(false)
  expect(f.view.element.querySelector('.mobile-mote-sections [aria-selected="true"]')?.textContent).toBe('Discussion')
  expect(f.owner.snapshot().record.presentation?.moteView).toMatchObject({ spaceId, section: 'discussion', directAgent: false })
}

it('opens the exact saved recent Mote Main from the actual bottom bar and keeps its draft separate from the original Session', async () => {
  const f = await original()
  const openOriginal = async () => {
    const row = [...f.view.element.querySelectorAll<HTMLButtonElement>('.mobile-agent-row__open')]
      .find(value => !value.closest('[hidden]') && value.textContent?.includes('另一承接者'))
    expect(row).toBeDefined()
    await click(row!)
    const input = await waitForElement(f.view.element, '[contenteditable="true"]')
    expect(input.closest('[hidden], [inert]')).toBeNull()
    expect(f.owner.snapshot().record.selectedSessionId).toBe('session-original')
    return input
  }
  const originalEditor = await openOriginal()
  await paste(f.view.element, '原 Session 的未发送草稿')
  const pending = f.delayEntry()
  await openPrimary(f.view.element, 'Mote')
  expect(f.rpc).toHaveBeenCalledWith('space.ls', { target: { spaceId }, presentation: true })
  expect(editor(f.view.element)).toBe(originalEditor)
  expect(originalEditor.textContent).toBe('原 Session 的未发送草稿')
  await act(async () => pending.resolve({ catalog: f.facts }))
  await wait(() => mainIsVisible(f))
  const mainEditor = editor(f.view.element)
  expect(mainEditor.closest('[hidden], [inert]')).toBeNull()
  expect(mainEditor.textContent).toBe('')
  await paste(f.view.element, '主对话独立草稿')
  expect(mainEditor.textContent).toBe('主对话独立草稿')
  expect(f.owner.snapshot().record.conversation.drafts).toContainEqual([JSON.stringify(['draft', 'session-original']), '原 Session 的未发送草稿'])
  await openPrimary(f.view.element, 'Focus')
  const restored = await openOriginal()
  expect(restored.textContent).toBe('原 Session 的未发送草稿')
  await paste(f.view.element, '继续编辑')
  expect(restored.textContent).toContain('继续编辑')
  expect(restored.textContent).toContain('原 Session 的未发送草稿')
  expect(f.ensure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    target, reference: main, expectedRoleRevision: 'chosen-role', expectedRun: f.sessions.get(mainSid)!.run }))
  await openPrimary(f.view.element, 'Mote')
  await wait(() => mainIsVisible(f))
  expect(editor(f.view.element).textContent).toBe('主对话独立草稿')
  expect(f.ensure).toHaveBeenCalledTimes(2)
  expect(f.client.ensureAgentContinuity).not.toHaveBeenCalled()
  expect(f.rpc.mock.calls.some(([method]) => method === 'space.mote.dialogue.input.submit')).toBe(false)
  expect(f.submit).not.toHaveBeenCalled(); expect(f.respond).not.toHaveBeenCalled()
})

it('inspects then ensures only the saved Main role and original Run on explicit entry', async () => {
  const f = await original()
  await openPrimary(f.view.element, 'Mote')
  await wait(() => expect(f.ensure).toHaveBeenCalledOnce())
  const request = f.ensure.mock.calls[0]![0]
  expect(request).toEqual({ target, reference: main, expectedRoleRevision: 'chosen-role',
    expectedRun: f.sessions.get(mainSid)!.run, operationId: expect.any(String) })
  expect(f.inspect).toHaveBeenCalledExactlyOnceWith(request)
  expect(f.inspect).toHaveBeenCalledBefore(f.ensure)
  expect(f.client.ensureAgentContinuity).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.rpc.mock.calls.some(([method]) => method === 'space.mote.dialogue.input.submit' || method === 'agent.open')).toBe(false)
})

it('keeps the saved Main readable without ensuring after its original recovery inspection fails', async () => {
  const f = await original()
  f.inspect.mockRejectedValueOnce(new Error('Original entry observation unavailable'))
  await openPrimary(f.view.element, 'Mote')
  await wait(() => expect(f.inspect).toHaveBeenCalledOnce())
  await wait(() => mainIsVisible(f))
  expect(f.ensure).not.toHaveBeenCalled()
  expect(f.client.ensureAgentContinuity).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled()
})

it('only inspects the original pending Main entry and does not issue a new recovery', async () => {
  const f = await original(), session = f.sessions.get(mainSid)!
  const moteMainEntry = { target, reference: main, expectedRoleRevision: 'chosen-role' }
  const operation = { operationId: 'pending-main-entry', agentSessionId: mainSid, previousRun: session.run, moteMainEntry,
    trigger: 'manual', kind: 'pending', reason: 'operation-unconfirmed', admittedAt: 1, observedAt: 2, rechecks: 0,
    evidence: { kind: 'agent-session-store' }, policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY } } as const
  f.sessions.set(mainSid, { ...session, continuity: operation })
  f.inspect.mockResolvedValue({ operation })
  await openPrimary(f.view.element, 'Mote')
  await wait(() => expect(f.inspect).toHaveBeenCalledExactlyOnceWith({ ...moteMainEntry, expectedRun: session.run, operationId: operation.operationId }))
  expect(f.ensure).not.toHaveBeenCalled()
  expect(f.client.ensureAgentContinuity).not.toHaveBeenCalled()
})

it.each(['directory', 'unmount'])('does not ensure Main after leaving during read-only inspection (%s)', async destination => {
  const f = await original(), pending = deferred<MoteDialogueRecoveryInspection>()
  f.inspect.mockReturnValueOnce(pending.promise)
  await openPrimary(f.view.element, 'Mote')
  await wait(() => expect(f.inspect).toHaveBeenCalledOnce())
  if (destination === 'directory') await f.directory()
  else await f.view.render(null)
  await act(async () => pending.resolve({ operation: null }))
  expect(f.ensure).not.toHaveBeenCalled()
  expect(f.client.ensureAgentContinuity).not.toHaveBeenCalled()
})

it('does not recover a different Host using the saved Main SID', async () => {
  const f = await original()
  f.sessions.set(mainSid, { ...session(mainSid), hostId: 'other-host' })
  await openPrimary(f.view.element, 'Mote')
  await wait(() => expect(f.rpc).toHaveBeenCalledWith('agent.inspect', { target: { kind: 'agent-session', agentSessionId: mainSid } }))
  expect(f.inspect).not.toHaveBeenCalled()
  expect(f.ensure).not.toHaveBeenCalled()
  expect(f.client.ensureAgentContinuity).not.toHaveBeenCalled()
  expect(f.owner.snapshot().record.selectedSessionId).toBe(mainSid)
})

it('uses the unique original primary Mote only when this device has no recent Mote', async () => {
  await getDeviceWorkface().updatePresentation({ selectedSessionId: 'session-original', hostUrl: '', panel: 'conversation' },
    { primary: 'focus', showSession: false, showGoalWork: false, identity: null, profile: null })
  const f = await original()
  await openPrimary(f.view.element, 'Mote')
  await wait(() => expect(f.owner.snapshot().record.presentation?.moteView).toMatchObject({ spaceId: 'mote-primary', section: 'discussion', directAgent: false }))
  expect(f.owner.snapshot().record.selectedSessionId).toBe('session-original')
  expect(f.submit).not.toHaveBeenCalled()
})

it('opens a concrete Mote choice directly as Main and keeps explicit member input direct through background refresh', async () => {
  const f = await original()
  await openPrimary(f.view.element, 'Mote'); await wait(() => mainIsVisible(f)); await f.directory()
  await click(button(f.view.element, '打开 Mote 主对话 · 原 Mote')); await wait(() => mainIsVisible(f))
  await paste(f.view.element, '主对话原稿')
  await click(button(f.view.element, 'Threads'))
  await waitForElement(f.view.element, '[aria-label="打开成员 · 原成员"]')
  await click(button(f.view.element, '打开成员 · 原成员'))
  await wait(() => expect(f.owner.snapshot().record.selectedSessionId).toBe(workerSid))
  await paste(f.view.element, '成员原稿')
  const before = f.ensure.mock.calls.length
  await act(async () => f.emit({ type: 'agent-session', session: { ...session(workerSid), updatedAt: 2 } }))
  await act(async () => f.emit({ type: 'connection-state', state: 'restored', evidence: { source: 'native-hook', observedAt: 2, run: { runId: 'run-peer' } } } as any))
  expect(f.owner.snapshot().record.selectedSessionId).toBe(workerSid)
  expect(f.owner.snapshot().record.presentation?.moteView).toMatchObject({ section: 'threads', directAgent: true })
  expect(editor(f.view.element).textContent).toBe('成员原稿'); expect(f.ensure).toHaveBeenCalledTimes(before)
  await click(button(f.view.element, '返回 Threads'))
  await click(button(f.view.element, 'Discussion')); await wait(() => mainIsVisible(f))
  expect(editor(f.view.element).textContent).toBe('主对话原稿')
  expect(f.owner.snapshot().record.conversation.drafts).toContainEqual([JSON.stringify(['draft', workerSid]), '成员原稿'])
  expect(f.submit).not.toHaveBeenCalled()
})

it('opens the welcome input for the exact unbound Mote and follows only its rechecked Main on request', async () => {
  const facts = catalog(); facts.motePresentation![1]!.quickMode = { status: 'missing' }; facts.motePresentation![1]!.conversation = null
  const f = await original(facts), pending = deferred<void>()
  let current: MoteDialoguePage | undefined
  f.client.forwardRpc = (async (method: string, input: unknown) => {
    const result = await f.rpc(method, input)
    if (method === 'space.mote.preferences.read') return { ...result, choices: { executors: [], conversations: null, destinations: null } }
    if (method === 'space.mote.dialogue.read') {
      await pending.promise
      return current ?? result
    }
    return result
  }) as NonNullable<typeof f.client.forwardRpc>
  await openPrimary(f.view.element, 'Mote')
  const welcome = await waitForElement(f.view.element, '.mote-start')
  expect(f.owner.snapshot().record.selectedSessionId).toBeNull()
  expect(f.owner.snapshot().record.presentation?.moteView).toEqual({ spaceId, section: 'discussion', detail: false, directAgent: false })
  expect(f.owner.snapshot().record.presentation?.identity?.mote?.spaceId).toBe(spaceId)
  expect(welcome.getAttribute('aria-label')).toBe('原 Mote · 开始对话')
  expect(f.rpc).toHaveBeenCalledWith('space.mote.preferences.read', { kind: 'quick', target, includeChoices: 'executors' })
  expect(f.rpc).toHaveBeenCalledWith('space.mote.dialogue.read', { kind: 'main', target })
  const welcomeEditor = editor(f.view.element)
  expect(welcomeEditor.closest('[hidden], [inert]')).toBeNull()
  await paste(f.view.element, '主角色核对期间的草稿')
  expect(welcomeEditor.textContent).toBe('主角色核对期间的草稿')
  await act(async () => pending.resolve())
  const details = welcome.querySelector<HTMLDetailsElement>('.mobile-mote-start-details')!
  await click(details.querySelector('summary')!)
  expect(details.open).toBe(true)
  await wait(() => expect(details.textContent).toContain('原快捷配置待读取；原对象与草稿保留。'))
  expect(details.textContent).not.toContain('打开主对话')
  current = dialogue()
  await click(button(details, '重新核对'))
  await wait(() => expect(welcome.textContent).toContain('已有主对话可继续'))
  expect(f.owner.snapshot().record.selectedSessionId).toBeNull()
  expect(editor(f.view.element)).toBe(welcomeEditor)
  expect(welcomeEditor.textContent).toBe('主角色核对期间的草稿')
  expect(f.inspect).not.toHaveBeenCalled()
  expect(f.ensure).not.toHaveBeenCalled(); expect(f.submit).not.toHaveBeenCalled()
  const open = button(details, '打开主对话')
  expect(open.disabled).toBe(false)
  await click(open)
  await wait(() => mainIsVisible(f))
  expect(f.ensure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ target, reference: main, expectedRoleRevision: 'chosen-role' }))
  expect(editor(f.view.element)).toBe(welcomeEditor)
  expect(welcomeEditor.closest('[hidden], [inert]')).toBeNull()
  expect(welcomeEditor.textContent).toBe('主角色核对期间的草稿')
  expect(f.client.ensureAgentContinuity).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.rpc.mock.calls.some(([method]) => method.includes('setup.advance') || method === 'agent.open' || method === 'space.mote.dialogue.input.submit')).toBe(false)
})

it('keeps a saved Main reference navigable when Session metadata and its original place are unavailable', async () => {
  const facts = catalog(); facts.locations = []; facts.motePresentation![1]!.conversation = null
  const f = await original(facts); f.sessions.delete(mainSid)
  await openPrimary(f.view.element, 'Mote'); await wait(() => mainIsVisible(f))
  expect(f.owner.snapshot().record.presentation?.identity?.context).toBeUndefined()
  expect(f.owner.snapshot().record.presentation?.identity?.mote?.spaceId).toBe(spaceId)
  expect(f.ensure).not.toHaveBeenCalled(); expect(f.submit).not.toHaveBeenCalled()
})

it('does not let a delayed explicit Main lookup replace later navigation or an explicit member selection', async () => {
  const f = await original()
  await openPrimary(f.view.element, 'Mote'); await wait(() => mainIsVisible(f)); await f.directory()
  const priorEnsures = f.ensure.mock.calls.length, pending = f.delayEntry()
  await openPrimary(f.view.element, 'Mote'); await waitForElement(f.view.element, '.mobile-mote-agents')
  await click(f.view.element.querySelector<HTMLButtonElement>('.mobile-mote-agents .mobile-agent-row__open')!)
  await wait(() => expect(f.owner.snapshot().record.selectedSessionId).toBe(workerSid))
  await act(async () => pending.resolve({ catalog: f.facts }))
  expect(f.owner.snapshot().record.selectedSessionId).toBe(workerSid)
  expect(f.owner.snapshot().record.presentation?.moteView).toMatchObject({ section: 'threads', directAgent: true })
  expect(f.ensure).toHaveBeenCalledTimes(priorEnsures); expect(f.submit).not.toHaveBeenCalled()
})

it('retains the current page until the exact Mote resolves and shows the Mote directory alongside it on a wide display', async () => {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1050)
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(730)
  const f = await original(), pending = f.delayEntry()
  await openPrimary(f.view.element, 'Mote')
  expect(f.view.element.querySelector('.mobile-app[data-focus-root]')).toBeTruthy()
  expect(f.view.element.querySelector('.mobile-mote-directory')).toBeNull()
  await act(async () => pending.resolve({ catalog: f.facts }))
  await wait(() => mainIsVisible(f))
  const sidebar = f.view.element.querySelector<HTMLElement>('.mobile-app > aside:not([hidden])')!
  expect(sidebar.getAttribute('aria-label')).toBe('Mote 目录')
  expect(sidebar.querySelector('[aria-label="查找 Mote"]')).toBeTruthy()
  expect(sidebar.querySelectorAll('.mobile-mote-choice')).toHaveLength(2)
  expect(sidebar.querySelector('.mobile-focus-facet')).toBeNull()
  expect(f.submit).not.toHaveBeenCalled()
})

it('opens the original Mote directory with feedback when the exact Main lookup fails', async () => {
  const f = await original(), pending = f.delayEntry()
  await openPrimary(f.view.element, 'Mote')
  expect(f.view.element.querySelector('.mobile-app[data-focus-root]')).toBeTruthy()
  await act(async () => pending.reject(Error('Exact Main unavailable')))
  await wait(() => {
    expect(f.view.element.querySelector('.mobile-mote-pane[role="main"]')).toBeTruthy()
    expect(f.view.element.querySelector('.mobile-mote-pane .mobile-mote-choice')).toBeTruthy()
    expect(document.body.textContent).toContain('Exact Main unavailable')
  })
  expect(f.owner.snapshot().record.selectedSessionId).toBe('session-original')
  expect(f.ensure).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled()
})

it('does not let the prior client or Runtime return take over a later primary workface', async () => {
  const f = await original(), pending = f.delayEntry()
  await openPrimary(f.view.element, 'Mote')
  await openPrimary(f.view.element, 'Focus')
  const second = fixture(); second.client.forwardRpc = vi.fn(async () => ({ catalog: f.facts })) as any
  await f.view.render(f.render(second.client))
  await act(async () => pending.resolve({ catalog: f.facts }))
  expect(f.owner.snapshot().record.selectedSessionId).toBe('session-original')
  expect(f.view.element.querySelector('.mobile-conversation-panel')?.hasAttribute('hidden')).toBe(true)
  expect(f.nav().querySelector('[aria-current="page"]')?.textContent).toBe('Focus')
  expect(f.ensure).not.toHaveBeenCalled(); expect(f.submit).not.toHaveBeenCalled(); expect(second.submit).not.toHaveBeenCalled()
})

it.each(['client', 'runtime'] as const)('keeps the original reading when the %s owner changes during an explicit Main lookup', async change => {
  const f = await original(), pending = f.delayEntry()
  await openPrimary(f.view.element, 'Mote')
  if (change === 'client') {
    const second = fixture(); second.client.forwardRpc = vi.fn(async () => ({ catalog: f.facts })) as any
    await f.view.render(f.render(second.client))
  } else {
    const prior = f.client.runtimeOwnerIdentity()!
    f.client.runtimeOwnerIdentity = () => ({ ...prior, runtimeId: 'replacement-runtime' })
  }
  await act(async () => pending.resolve({ catalog: f.facts }))
  expect(f.owner.snapshot().record.selectedSessionId).toBe('session-original')
  expect(f.view.element.querySelector('.mobile-conversation-panel')?.hasAttribute('hidden')).toBe(true)
  expect(f.ensure).not.toHaveBeenCalled(); expect(f.submit).not.toHaveBeenCalled()
})

it('retains an explicitly restored member route through discovery instead of automatically returning to Main', async () => {
  await getDeviceWorkface().updatePresentation({ selectedSessionId: workerSid, hostUrl: '', panel: 'conversation' },
    { primary: 'mote', showSession: true, showGoalWork: false, recentMoteSpaceId: spaceId, identity, profile: null,
      moteView: { spaceId, section: 'threads', detail: true, directAgent: true } })
  const f = fixture(), ensure = vi.fn(); f.client.ensureAgentContinuity = ensure
  f.client.forwardRpc = vi.fn(async (method: string) => method === 'space.mote.dialogue.read' ? dialogue() : { catalog: catalog() }) as any
  const view = await mount(<MobileApp client={f.client} connection={connected} platform={createBrowserPlatform()} restoreWorkface />)
  await waitForElement(view.element, '[data-mobile-back][aria-label="返回 Threads"]')
  await act(async () => f.emit({ type: 'connection-state', state: 'restored', evidence: { source: 'native-hook', observedAt: 2 } } as any))
  expect(getDeviceWorkface().snapshot().record.selectedSessionId).toBe(workerSid)
  expect(getDeviceWorkface().snapshot().record.presentation?.moteView).toMatchObject({ section: 'threads', directAgent: true })
  expect(ensure).not.toHaveBeenCalled(); expect(f.submit).not.toHaveBeenCalled()
})

it.each([false, true])('upgrades only the saved Main Discussion address on cold mount (direct=%s)', async directAgent => {
  const f = fixture(), owner = getDeviceWorkface()
  const former = 'session-original'
  f.client.ensureAgentContinuity = vi.fn()
  f.client.forwardRpc = vi.fn(async (method: string) => {
    if (method === 'space.mote.dialogue.read') return dialogue()
    if (method === 'space.ls' || method === 'space.inspect') return { catalog: catalog() }
    return { agents: [], workspaces: [], projects: [], executors: [], unavailable: [], goals: [], topics: [], categories: [] }
  }) as never
  await owner.updatePresentation({ selectedSessionId: former, hostUrl: '', panel: 'conversation' },
    { primary: 'mote', showSession: true, showGoalWork: false, identity, profile: null,
      moteView: { spaceId, section: directAgent ? 'threads' : 'discussion', directAgent, detail: directAgent } })
  await mount(<MobileApp client={f.client} connection={connected} platform={createBrowserPlatform()} restoreWorkface />)
  await wait(() => expect(f.client.forwardRpc).toHaveBeenCalledWith('space.mote.dialogue.read', expect.objectContaining({ target })))
  await wait(() => expect(owner.snapshot().record.selectedSessionId).toBe(directAgent ? former : mainSid))
  expect(f.client.ensureAgentContinuity).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled()
})

it('Mobile Main sends a text question as Thread and remount checks the same operation after an unknown ACK', async () => {
  const f = fixture(), owner = getDeviceWorkface()
  let original: { target: typeof target; thread: { operationId: string; prompt: string } } | undefined
  const forward = vi.fn(async (method: string, input: any) => {
    if (method === 'space.mote.dialogue.read') return dialogue()
    if (method === 'space.ls' || method === 'space.inspect') return { catalog: catalog() }
    if (method === 'space.mote.dialogue.input.submit') {
      original = structuredClone(input)
      expect(owner.snapshot().record.conversation.attempts.some(([, attempt]) =>
        attempt.operationId === input.thread.operationId && attempt.inputRequested === true)).toBe(true)
      throw new Error('lost original ACK')
    }
    if (method === 'space.mote.dialogue.input.inspect') return { route: null, record: null, input: null }
    return { agents: [], workspaces: [], projects: [], executors: [], unavailable: [], goals: [], topics: [], categories: [] }
  })
  f.client.forwardRpc = forward as never
  await owner.updatePresentation({ selectedSessionId: mainSid, hostUrl: '', panel: 'conversation' },
    { primary: 'mote', showSession: true, showGoalWork: false, identity, profile: null,
      moteView: { spaceId, section: 'discussion', directAgent: false, detail: false } })
  const app = <MobileApp client={f.client} connection={connected} platform={createBrowserPlatform()} restoreWorkface />
  const view = await mount(app)
  await waitForElement(view.element, '[contenteditable="true"]')
  await paste(view.element, 'The original Main question')
  await click(button(view.element, 'Send'))
  await wait(() => expect(original?.thread).toMatchObject({ operationId: expect.any(String), prompt: 'The original Main question' }))
  expect(original?.target).toEqual(target)
  expect(original).not.toHaveProperty('input')
  expect(f.submit).not.toHaveBeenCalled()
  await view.render(null)
  await view.render(app)
  await click(button(view.element, '核对主对话消息'))
  expect(forward).toHaveBeenCalledWith('space.mote.dialogue.input.inspect', { target, operationId: original?.thread.operationId, thread: true })
  expect(forward.mock.calls.filter(([method]) => method === 'space.mote.dialogue.input.submit')).toHaveLength(1)
})

it('cold Main selects the confirmed new Host and occurrence when another Host used the same SID', async () => {
  const f = fixture(), owner = getDeviceWorkface()
  const oldPlace = { spaceId, zoneId, workspaceId, displayWorkspaceId: workspaceId, tabId: 'old-tab', groupId: 'old-group', regionId: 'old-region' }
  f.client.ensureAgentContinuity = vi.fn()
  f.client.forwardRpc = vi.fn(async (method: string) => {
    if (method === 'space.mote.dialogue.read') return dialogue()
    if (method === 'space.ls' || method === 'space.inspect') return { catalog: catalog() }
    return { agents: [], workspaces: [], projects: [], executors: [], unavailable: [], goals: [], topics: [], categories: [] }
  }) as never
  await owner.updatePresentation({ selectedSessionId: mainSid, hostUrl: '', panel: 'terminal' },
    { primary: 'mote', showSession: true, showGoalWork: false, identity: { ...identity, context: oldPlace,
      member: { sourceRuntimeId: 'original-runtime', issue: 'original foreign executor' } }, profile: null,
      moteView: { spaceId, section: 'discussion', directAgent: false, detail: false } })
  await mount(<MobileApp client={f.client} connection={connected} platform={createBrowserPlatform()} restoreWorkface />)
  await wait(() => expect(owner.snapshot().record.presentation?.identity?.context).toMatchObject({ tabId: main.tabId, regionId: main.regionId }))
  expect(owner.snapshot().record.panel).toBe('terminal')
  expect(f.client.ensureAgentContinuity).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled()
})

const successor = { ...main, sessionId: workerSid, regionId: 'chosen-worker' }
type ThreadCall = { thread: { operationId: string; prompt: string } }
function waitingThreadReceipt(operationId: string, withSetup: boolean, reference = successor): MoteDialogueInputInspection {
  const key = { kind: 'prompt' as const, agentSessionId: reference.sessionId, expectedRun: session(reference.sessionId).run, submissionId: operationId }
  const ref = { key, waitGeneration: 1 }, identity = dialogue().main.identity!
  return { route: { identity, operationId, roleRevision: reference === main ? 'chosen-role' : 'successor-role', reference, key, runtimeId: 'original-runtime',
    intentDigest: 'a'.repeat(64), admittedAt: 1 }, input: { key, ref, persistence: 'confirmed', status: 'waiting',
    observation: 'owned', control: { ref, state: 'enabled', at: 2 }, admission: null }, record: null,
    ...(withSetup ? { setup: { operationId: 'thread-creation', queryOperationId: operationId, target, identity,
      creation: 'confirmed', binding: 'confirmed', reference, issue: null } } : {}) }
}
function stoppedThread(original: MoteDialogueInputInspection): MoteDialogueInputInspection {
  const receipt = original.input!
  return { ...original, input: { ...receipt, status: 'stopped', observation: 'closed',
    control: { ref: receipt.ref, state: 'stopped-before-dispatch', at: 3 } } }
}
function nextThreadWait(original: MoteDialogueInputInspection): MoteDialogueInputInspection {
  const receipt = original.input!, ref = { ...receipt.ref, waitGeneration: receipt.ref.waitGeneration + 1 }
  return { ...original, input: { ...receipt, ref, control: { ...receipt.control, ref } } }
}
async function mountStoredMain(client: ReturnType<typeof fixture>['client'], selectedId = mainSid, direct = false, address = target, name = identity) {
  const owner = getDeviceWorkface()
  const place = { spaceId: address.spaceId, zoneId: address.zoneId, workspaceId, displayWorkspaceId: workspaceId, groupId: main.groupId, tabId: main.tabId, regionId: main.regionId }
  await owner.updatePresentation({ selectedSessionId: selectedId, hostUrl: '', panel: 'conversation' },
    { primary: 'mote', showSession: true, showGoalWork: false, identity: { ...name, context: place }, profile: null,
      moteView: { spaceId: address.spaceId, section: direct ? 'threads' : 'discussion', directAgent: direct, detail: direct } })
  const app = <MobileApp client={client} connection={connected} platform={createBrowserPlatform()} restoreWorkface />
  const view = await mount(app)
  await waitForElement(view.element, '[contenteditable="true"]')
  return { owner, view, app }
}

async function openThreadDetails(element: HTMLElement) {
  const panel = await waitForElement<HTMLDetailsElement>(element, '.mobile-delivery-details[data-kind="saved-waiting"]')
  await act(async () => { panel.open = true; panel.dispatchEvent(new Event('toggle')) })
  return panel
}

async function startWaitingThread(reference = successor, beforeReply?: Promise<void>) {
  const source = fixture(), submit = vi.fn((input: ThreadCall) => waitingThreadReceipt(input.thread.operationId, false, reference))
  const inspect = vi.fn(async (input: { operationId: string }) => waitingThreadReceipt(input.operationId, false, reference))
  source.client.forwardRpc = vi.fn(async (method: string, input: any) => {
    if (method === 'space.mote.dialogue.read') return dialogue()
    if (method === 'space.ls' || method === 'space.inspect') return { catalog: catalog() }
    if (method === 'space.mote.dialogue.input.submit') {
      const response = submit(input)
      if (beforeReply) await beforeReply
      return response
    }
    if (method === 'space.mote.dialogue.input.inspect') return inspect(input)
    return { agents: [], workspaces: [], projects: [], executors: [], unavailable: [], goals: [], topics: [], categories: [] }
  }) as never
  const { owner, view, app } = await mountStoredMain(source.client)
  await wait(() => expect(source.client.forwardRpc).toHaveBeenCalledWith('space.mote.dialogue.read', expect.objectContaining({ target })))
  await paste(view.element, 'Question for the saved Main')
  await click(button(view.element, 'Send'))
  await wait(() => expect(submit).toHaveBeenCalledOnce())
  const original = submit.mock.results[0]!.value as MoteDialogueInputInspection
  return { source, submit, inspect, original, owner, view, app }
}

async function openWaitingThread(reference = successor) {
  const { source, submit, inspect, original, owner, view, app } = await startWaitingThread(reference)
  const panel = await openThreadDetails(view.element)
  await paste(view.element, 'Later draft')
  const attempt = () => owner.snapshot().record.conversation.attempts.find(([, item]) => item.operationId === original.route!.operationId)![1]
  expect(attempt()).toMatchObject({ runId: null, mainThread: { target, identity: dialogue().main.identity }, threadDraftReleased: true })
  expect(attempt()).not.toHaveProperty('manualInput')
  return { source, submit, inspect, original, panel, view, app, attempt }
}

it('checks a Thread without dispatch and explicitly wakes its owned wait on the original recipient', async () => {
  const { source, submit, inspect, original, panel, view } = await openWaitingThread()
  const receipt = original.input!
  source.rejoinInput.mockResolvedValue(receipt)
  await click(button(panel, '核对主对话消息'))
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ target, operationId: original.route!.operationId, thread: true })
  expect(source.rejoinInput).not.toHaveBeenCalled()
  await click(button(panel, '接回原等待'))
  expect(source.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref: receipt.ref, scope: 'wake-only' })
  expect(source.stopInput).not.toHaveBeenCalled()
  expect(source.submit).not.toHaveBeenCalled()
  expect(submit).toHaveBeenCalledOnce()
  expect(editor(view.element).textContent).toBe('Later draft')
})

it.each(['visible', 'hidden', 'reopened'])('rechecks a Thread once when stop events arrive before the submit reply (%s)', async timing => {
  const reply = deferred<void>(), read = deferred<MoteDialogueInputInspection>()
  const { source, submit, inspect, original, view } = await startWaitingThread(successor, reply.promise)
  const stopped = stoppedThread(original), operationId = original.route!.operationId
  inspect.mockReturnValueOnce(read.promise)
  await act(async () => {
    source.emit({ type: 'agent-input', receipt: stopped.input! })
    source.emit({ type: 'agent-input', receipt: stopped.input! })
    source.emit({ type: 'agent-input', receipt: waitingThreadReceipt(operationId, false, main).input! })
  })
  if (timing !== 'visible') await click(button(view.element, 'Threads'))
  if (timing === 'reopened') await click(button(view.element, 'Discussion'))
  expect(inspect).not.toHaveBeenCalled()
  await act(async () => reply.resolve())
  if (timing === 'hidden') {
    expect(inspect).not.toHaveBeenCalled()
    await click(button(view.element, 'Discussion'))
  }
  const panel = await openThreadDetails(view.element)
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ target, operationId, thread: true })
  await act(async () => read.resolve(stopped))
  expect(panel.dataset.kind).toBe('stopped')
  expect(button(panel, '恢复原投递')).toBeDefined()
  expect(inspect).toHaveBeenCalledOnce()
  expect(submit).toHaveBeenCalledOnce()
  expect(source.submit).not.toHaveBeenCalled()
  expect(source.rejoinInput).not.toHaveBeenCalled()
  expect(source.stopInput).not.toHaveBeenCalled()
})

const restoredConnection = { type: 'connection-state', state: 'restored', evidence,
  observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' } } as const

it('coalesces Thread events by original execution and full key, then reads a successor on reconnect without navigation', async () => {
  const { source, inspect, original, panel, submit, view } = await openWaitingThread()
  const waiting = waitingThreadReceipt(original.route!.operationId, true)
  const stopped = stoppedThread(waiting), successorWait = nextThreadWait(waiting)
  const save = vi.spyOn(getDeviceWorkface(), 'editConversation')
  const signal = () => source.emit({ type: 'agent-input', receipt: waiting.input! })
  await act(async () => {
    source.emit({ type: 'agent-input', receipt: waitingThreadReceipt('another-operation', false).input! })
    source.emit({ type: 'agent-input', receipt: waitingThreadReceipt(original.route!.operationId, false, main).input! })
    source.sessions.set(workerSid, { ...session(workerSid), hostId: 'foreign-host' })
    signal()
  })
  expect(inspect).not.toHaveBeenCalled()
  source.sessions.set(workerSid, session(workerSid))
  const pending = deferred<MoteDialogueInputInspection>()
  inspect.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(stopped)
  await act(async () => { signal(); signal(); signal() })
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ target, operationId: original.route!.operationId, thread: true })
  await act(async () => { signal(); signal(); signal() })
  expect(inspect).toHaveBeenCalledOnce()
  await act(async () => pending.resolve(waiting))
  expect(inspect).toHaveBeenCalledTimes(2)
  expect(panel.dataset.kind).toBe('stopped')
  expect(panel.textContent).not.toContain('接回原等待')
  expect(button(panel, '恢复原投递')).toBeDefined()
  inspect.mockResolvedValueOnce(successorWait)
  await act(async () => source.emit(restoredConnection))
  expect(inspect).toHaveBeenCalledTimes(3)
  expect(button(panel, '接回原等待')).toBeDefined()
  inspect.mockResolvedValueOnce(stopped)
  await click(button(panel, '核对主对话消息'))
  expect(panel.dataset.kind).toBe('saved-waiting')
  const accepted = { ...successorWait.input!, nativeAdoption: { state: 'observed' as const, recordId: 'native-original' } }
  inspect.mockResolvedValueOnce({ ...successorWait, input: accepted })
  await act(async () => source.emit({ type: 'agent-input', receipt: accepted }))
  expect(panel.dataset.kind).toBe('native-admitted')
  expect(panel.textContent).not.toContain('接回原等待')
  expect(save).not.toHaveBeenCalled()
  expect(getDeviceWorkface().snapshot().record.selectedSessionId).toBe(mainSid)
  expect(source.client.forwardRpc).not.toHaveBeenCalledWith('space.mote.dialogue.read', { target, limit: 1 })
  expect(source.rejoinInput).not.toHaveBeenCalled()
  expect(source.stopInput).not.toHaveBeenCalled()
  expect(source.submit).not.toHaveBeenCalled()
  expect(submit).toHaveBeenCalledOnce()
  expect(editor(view.element).textContent).toBe('Later draft')
})

it('only checks the original Thread after a cold read even if the Core response includes a confirmed successor', async () => {
  const { source, inspect, original, view, app, submit } = await openWaitingThread()
  await view.render(null)
  inspect.mockResolvedValue(waitingThreadReceipt(original.route!.operationId, true))
  await view.render(app)
  await wait(() => expect(button(view.element, '核对主对话消息')).toBeDefined())
  await click(button(view.element, '核对主对话消息'))
  expect(inspect).toHaveBeenCalledWith({ target, operationId: original.route!.operationId, thread: true })
  expect(source.client.forwardRpc).not.toHaveBeenCalledWith('space.mote.dialogue.read', { target, limit: 1 })
  expect(getDeviceWorkface().snapshot().record.selectedSessionId).toBe(mainSid)
  expect(editor(view.element).textContent).toBe('Later draft')
  expect(source.rejoinInput).not.toHaveBeenCalled()
  expect(source.stopInput).not.toHaveBeenCalled()
  expect(submit).toHaveBeenCalledOnce()
})

it.each(['same input', 'same text', 'older mailbox'])('matches a Thread stop ACK only to the original mailbox input and generation (%s)', async scenario => {
  const { source, submit, original, view, panel, inspect } = await openWaitingThread(main)
  source.stopInput.mockImplementation(async input => ({ ...input, outcome: 'stopped-before-dispatch', at: 3 }))
  await click(button(panel, '停止等待'))
  expect(panel.dataset.kind).toBe('stopped')
  const prompt = submit.mock.calls[0]![0].thread.prompt
  let receipt = scenario === 'same text' ? waitingThreadReceipt('another-same-text', false, main).input! : original.input!
  if (scenario === 'older mailbox') {
    inspect.mockResolvedValue({ ...original, input: { ...receipt, status: 'stopped', observation: 'closed',
      control: { ref: receipt.ref, state: 'stopped-before-dispatch', at: 3 } } })
    source.rejoinInput.mockResolvedValue(nextThreadWait(original).input!)
    await click(button(panel, '恢复原投递'))
    expect(panel.dataset.kind).toBe('saved-waiting')
  }
  source.client.readAgentInputMailbox = vi.fn<typeof source.client.readAgentInputMailbox>(async request => ({
    agentSessionId: request.agentSessionId, queueId: 'thread-journal', cut: { incarnation: 'thread-page', throughSequence: 1 },
    budgetBytes: request.maxBytes ?? 64 * 1024, nextCursor: null, coverage: { kind: 'recorded-inputs', unrecorded: 'unconfirmed' },
    items: [{ kind: 'item', item: { sequence: 1, recordedAt: 2, kind: 'controlled', receipt, intent: { key: receipt.key,
      execution: 'immediate', admissionIntent: { kind: 'session-conversation', expectedRun: receipt.key.expectedRun },
      source: { kind: 'prompt', prompt, authorHuman: true } } } }]
  }))
  await click(view.element.querySelector<HTMLButtonElement>('.mobile-message-tools__trigger')!)
  await waitForElement(document.body, '[data-input-mailbox-key]')
  const status = () => document.body.querySelector('[data-input-mailbox-key] .input-history__meta')?.textContent
  if (scenario === 'older mailbox') {
    expect(status()).toContain('已保存 · 等待确认')
    expect(status()).not.toContain('已停止等待')
    expect(source.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref: original.input!.ref })
    expect(submit).toHaveBeenCalledOnce()
    return
  }
  if (scenario === 'same text') {
    expect(status()).toContain('已保存 · 等待确认')
    expect(document.body.querySelector('.input-history__local')?.textContent).toContain(prompt)
    expect(document.body.querySelector('.mobile-message-tools__attempt')?.getAttribute('data-operation-id')).toBe(original.route!.operationId)
    return
  }
  expect(status()).toContain('已停止等待')
  expect(document.body.querySelector('.mobile-message-tools__attempt')).toBeNull()
  expect(document.body.querySelector('.input-history__local')).toBeNull()
  expect(receipt.status).toBe('waiting')
  receipt = nextThreadWait(original).input!
  await click(button(document.body, '刷新消息'))
  expect(status()).toContain('已保存 · 等待确认')
  receipt = { ...original.input!, nativeAdoption: { state: 'observed', recordId: 'exact-original' } }
  await click(button(document.body, '刷新消息'))
  expect(status()).toContain('原对话已接收')
  expect(source.stopInput).toHaveBeenCalledOnce()
  expect(source.rejoinInput).not.toHaveBeenCalled()
  expect(submit).toHaveBeenCalledOnce()
})

it('stops the original Thread journal without active Session metadata while a wake still needs it', async () => {
  const { source, panel, original, attempt, submit } = await openWaitingThread()
  source.client.runtimeIdentity = () => ({ hostId, instanceId: 'native', protocolVersion: 1, processId: null, buildIdentity: 'fixture' })
  source.sessions.delete(workerSid)
  const read = vi.mocked(source.client.readAgentSession).mockRejectedValue(new Error('Session projection unavailable'))
  source.stopInput.mockImplementation(async input => ({ ...input, outcome: 'stopped-before-dispatch', at: 3 }))
  await click(button(panel, '接回原等待'))
  expect(read).toHaveBeenCalledWith(workerSid)
  expect(source.rejoinInput).not.toHaveBeenCalled()
  read.mockClear()
  await click(button(panel, '停止等待'))
  expect(source.stopInput).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ref: original.input!.ref }))
  expect(read).not.toHaveBeenCalledWith(workerSid)
  expect(attempt().mainThread?.stopReceipt?.outcome).toBe('stopped-before-dispatch')
  expect(submit).toHaveBeenCalledOnce()
})

it('does not use the Source stop capability for a read-only Thread member with a namesake SID', async () => {
  const { source, view, inspect, submit } = await openWaitingThread(main)
  await view.render(null)
  const member = fixture()
  const { stopAgentInputWaiting: _stop, runtimeOwnerIdentity: _owner, ...reading } = member.client
  await view.render(<MobileConversationSurface client={reading} agentSessionId={mainSid} draftScope="member-only"
    moteThreadClient={source.client} moteTarget={target} moteDirectAgent={false} moteDialogue={{ page: dialogue() } as MobileMoteDialogue}
    connection={connected} platform={createBrowserPlatform()} />)
  await click(button(view.element, '核对主对话消息'))
  await click(button(await openThreadDetails(view.element), '停止等待'))
  expect(inspect).toHaveBeenCalledWith({ target, operationId: submit.mock.calls[0]![0].thread.operationId, thread: true })
  expect(source.stopInput).not.toHaveBeenCalled()
  expect(member.stopInput).not.toHaveBeenCalled()
  expect(submit).toHaveBeenCalledOnce()
})

it.each(['Host', 'Runtime', 'instance'])('keeps the original Thread on a conflicting execution %s', async changed => {
  const { source, inspect, original, panel, attempt } = await openWaitingThread()
  const pending = deferred<MoteDialogueInputInspection>()
  inspect.mockReturnValueOnce(pending.promise)
  await click(button(panel, '停止等待'))
  const route = original.route!
  if (changed === 'instance') source.client.runtimeOwnerIdentity = (() => ({ runtimeId: route.runtimeId, ownerInstanceId: 'other' })) as never
  await act(async () => pending.resolve({ ...original, route: { ...route,
    ...(changed === 'Host' ? { reference: { ...route.reference, hostId: 'other-host' } } : {}),
    ...(changed === 'Runtime' ? { runtimeId: 'other-runtime' } : {}) } }))
  expect(source.stopInput).not.toHaveBeenCalled()
  expect(attempt().originalHostId).toBe(hostId)
  expect(attempt().mainThread?.stopIntent).toBeUndefined()
})

it.each([['核对主对话消息', '取消核对'], ['接回原等待', '取消未发起的接回'], ['恢复原投递', '取消未发起的恢复'],
  ['停止等待', '取消未发起的停止']])('cancels a pending Thread %s by the actual selected action', async (label, cancel) => {
  const { source, inspect, original, panel, view, submit } = await openWaitingThread()
  if (label === '恢复原投递') {
    inspect.mockResolvedValueOnce(stoppedThread(original))
    await click(button(panel, '核对主对话消息'))
  }
  const pending = deferred<MoteDialogueInputInspection>()
  inspect.mockReturnValueOnce(pending.promise)
  const save = vi.spyOn(getDeviceWorkface(), 'editConversation')
  await click(button(panel, label))
  await click(button(view.element, cancel))
  await act(async () => pending.resolve(label === '恢复原投递' || label === '核对主对话消息' ? stoppedThread(original) : original))
  expect(panel.dataset.kind).toBe(label === '恢复原投递' ? 'stopped' : 'saved-waiting')
  expect(source.stopInput).not.toHaveBeenCalled()
  expect(source.rejoinInput).not.toHaveBeenCalled()
  expect(submit).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
})

it.each(['停止等待', '接回原等待'])('rejects an old Thread %s selection when inspection finds a successor', async action => {
  const { source, inspect, original, panel } = await openWaitingThread()
  const receipt = original.input!, ref = { ...receipt.ref, waitGeneration: 2 }
  const next = { ...receipt, ref, control: { ...receipt.control, ref } }
  inspect.mockResolvedValue({ ...original, input: next })
  source.rejoinInput.mockResolvedValue(next)
  source.stopInput.mockImplementation(async input => ({ ...input, outcome: 'stopped-before-dispatch', at: 3 }))
  await click(button(panel, action))
  expect(source.stopInput).not.toHaveBeenCalled()
  expect(source.rejoinInput).not.toHaveBeenCalled()
  expect(inspect).toHaveBeenCalledOnce()
  await click(button(panel, action))
  if (action === '停止等待') expect(source.stopInput).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ref }))
  else expect(source.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref, scope: 'wake-only' })
})

it.each(['停止等待', '接回原等待'])('never sends a Thread %s to a namesake Session on another Host', async action => {
  const { source, inspect, panel, view } = await openWaitingThread()
  source.sessions.set(workerSid, { ...session(workerSid), hostId: 'different-host' })
  await click(button(panel, action))
  expect(inspect).toHaveBeenCalledOnce()
  expect(source.rejoinInput).not.toHaveBeenCalled()
  expect(source.stopInput).not.toHaveBeenCalled()
  expect(source.submit).not.toHaveBeenCalled()
  expect(editor(view.element).textContent).toBe('Later draft')
})

it('retries the same Thread stop intent durably before dispatch after repeated publication failures', async () => {
  const { source, panel, attempt, view } = await openWaitingThread()
  const publish = localStorage.setItem.bind(localStorage)
  const writes = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (value.includes('cancelOperationId')) throw new Error('storage offline')
    publish(key, value)
  })
  try {
    await click(button(panel, '停止等待'))
    await click(button(panel, '重试停止等待'))
    expect(source.stopInput).not.toHaveBeenCalled()
    const cancellations = writes.mock.calls.flatMap(([, value]) =>
      [...value.matchAll(/"cancelOperationId":"([^"]+)"/g)].map(match => match[1]))
    expect(cancellations.length).toBeGreaterThanOrEqual(2)
    expect(new Set(cancellations).size).toBe(1)
    writes.mockRestore()
    let atDispatch: unknown
    source.stopInput.mockImplementation(async input => {
      atDispatch = attempt().mainThread?.stopIntent
      return { ...input, outcome: 'stopped-before-dispatch', at: 3 }
    })
    await click(button(panel, '重试停止等待'))
    expect(source.stopInput).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cancelOperationId: cancellations[0] }))
    expect(atDispatch).toEqual(source.stopInput.mock.calls[0]![0])
    expect(editor(view.element).textContent).toBe('Later draft')
  } finally { writes.mockRestore() }
})

it('keeps the Thread stop ACK through a missing follow-up read and explicitly resumes only that generation', async () => {
  const { source, submit, inspect, original, panel, view, attempt } = await openWaitingThread()
  const receipt = original.input!, ref = receipt.ref
  source.stopInput.mockImplementation(async input => ({ ...input, outcome: 'stopped-before-dispatch', at: 3 }))
  inspect.mockResolvedValueOnce(original).mockResolvedValueOnce({ route: null, input: null, record: null })
  await click(button(panel, '停止等待'))
  expect(source.stopInput).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ref }))
  expect(inspect).toHaveBeenCalledTimes(2)
  expect(panel.dataset.kind).toBe('stopped')
  expect(attempt()).not.toHaveProperty('manualInput')
  await wait(() => expect(attempt().mainThread?.stopReceipt).toMatchObject({ ref, outcome: 'stopped-before-dispatch' }))
  inspect.mockResolvedValue({ ...original, input: { ...receipt, status: 'stopped', observation: 'closed',
    control: { ref, state: 'stopped-before-dispatch', at: 3 } } })
  const next = { ...ref, waitGeneration: 2 }
  source.rejoinInput.mockResolvedValue({ ...receipt, ref: next, control: { ...receipt.control, ref: next } })
  await click(button(panel, '恢复原投递'))
  expect(source.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref })
  expect(panel.dataset.kind).toBe('saved-waiting')
  expect(source.submit).not.toHaveBeenCalled()
  expect(submit).toHaveBeenCalledOnce()
  expect(editor(view.element).textContent).toBe('Later draft')
})

it('checks the original Thread after remount and reuses its stop operation only on an explicit retry', async () => {
  const { source, submit, inspect, original, panel, view, app, attempt } = await openWaitingThread()
  source.stopInput.mockRejectedValueOnce(new Error('Lost stop ACK'))
  await click(button(panel, '停止等待'))
  await wait(() => expect(attempt().logId).toBeDefined())
  const request = structuredClone(source.stopInput.mock.calls[0]![0])
  expect(request.ref).toEqual(original.input!.ref)
  await view.render(null)
  const cold = new DeviceWorkfaceStore(() => localStorage).snapshot().record.conversation
  const held = cold.attempts.find(([, item]) => item.operationId === original.route!.operationId)?.[1]
  expect(held).toMatchObject({ mainThread: { target, identity: original.route!.identity }, runId: null, originalHostId: hostId })
  expect(held?.mainThread?.stopIntent).toEqual(request)
  expect(held).not.toHaveProperty('manualInput')
  expect(held).not.toHaveProperty('inputReceipt')
  await view.render(app)
  await wait(() => expect(button(view.element, '核对主对话消息')).toBeDefined())
  await click(button(view.element, '核对主对话消息'))
  expect(inspect).toHaveBeenLastCalledWith({ target, operationId: original.route!.operationId, thread: true })
  expect(source.stopInput).toHaveBeenCalledOnce()
  const restored = await openThreadDetails(view.element)
  source.stopInput.mockImplementation(async input => ({ ...input, outcome: 'stopped-before-dispatch', at: 3 }))
  await click(button(restored, '重试停止等待'))
  expect(source.stopInput.mock.calls).toEqual([[request], [request]])
  expect(restored.dataset.kind).toBe('stopped')
  expect(source.rejoinInput).not.toHaveBeenCalled()
  expect(submit).toHaveBeenCalledOnce()
  expect(attempt()).not.toHaveProperty('manualInput')
  expect(editor(view.element).textContent).toBe('Later draft')
})

it.each([false, true])('Mobile follows a confirmed successor while input is waiting unless the user left and returned (left=%s)', async left => {
  const f = fixture(), pending = deferred<ReturnType<typeof waitingThreadReceipt>>()
  const calls: ThreadCall[] = []
  let hasSuccessor = false
  const forward = vi.fn(async (method: string, input: any) => {
    if (method === 'space.mote.dialogue.read') {
      const page = dialogue()
      if (hasSuccessor) page.main = { ...page.main, current: successor, roleRevision: 'successor-role' }
      return page
    }
    if (method === 'space.ls' || method === 'space.inspect') return { catalog: catalog() }
    if (method === 'space.mote.dialogue.input.submit') {
      calls.push(input)
      return calls.length === 1 ? pending.promise : waitingThreadReceipt(input.thread.operationId, false)
    }
    if (method === 'space.mote.dialogue.input.inspect') return waitingThreadReceipt(input.operationId, true)
    return { agents: [], workspaces: [], projects: [], executors: [], unavailable: [], goals: [], topics: [], categories: [] }
  })
  f.client.forwardRpc = forward as never
  const { owner, view, app } = await mountStoredMain(f.client)
  await wait(() => expect(forward).toHaveBeenCalledWith('space.mote.dialogue.read', expect.objectContaining({ target })))
  await paste(view.element, 'Question A pending on original Thread')
  await click(button(view.element, 'Send'))
  await wait(() => expect(calls).toHaveLength(1))
  const a = calls[0]!.thread.operationId
  if (left) {
    await click(button(view.element, 'Threads'))
    await click(button(view.element, 'Discussion'))
    await wait(() => expect(owner.snapshot().record.selectedSessionId).toBe(mainSid))
    await waitForElement(view.element, '[contenteditable="true"]')
  }
  hasSuccessor = true
  await act(async () => pending.resolve(waitingThreadReceipt(a, true)))
  await wait(() => {
    expect(owner.snapshot().record.conversation.attempts.find(([, attempt]) => attempt.operationId === a)?.[1])
      .toMatchObject({ draft: 'Question A pending on original Thread', phase: 'unknown', inputRequested: true })
    expect(owner.snapshot().record.selectedSessionId).toBe(left ? mainSid : workerSid)
  })
  if (left) {
    expect(forward.mock.calls.some(([method, input]) => method === 'space.mote.dialogue.read' && input.limit === 1)).toBe(false)
    return
  }
  expect(editor(view.element).textContent).toBe('')
  expect(owner.snapshot().record.conversation.attempts.find(([, attempt]) => attempt.operationId === a)?.[1].threadDraftReleased).toBe(true)
  await paste(view.element, 'Question A pending on original Thread')
  await view.render(null)
  await view.render(app)
  await waitForElement(view.element, '[contenteditable="true"]')
  await click(button(view.element, 'Send'))
  await wait(() => expect(calls).toHaveLength(2))
  expect(calls[1]?.thread).toEqual({ operationId: expect.any(String), prompt: 'Question A pending on original Thread' })
  expect(calls[1]?.thread.operationId).not.toBe(a)
  expect(owner.snapshot().record.conversation.attempts.find(([, attempt]) => attempt.operationId === a)?.[1].phase).toBe('unknown')
  const originalStatus = [...view.element.querySelectorAll<HTMLElement>('.mobile-send-status')].find(item => item.dataset.retained === 'true')
  expect(originalStatus).toBeDefined()
  await click(button(originalStatus!, '核对主对话消息'))
  expect(forward).toHaveBeenCalledWith('space.mote.dialogue.input.inspect', { target, operationId: a, thread: true })
})

it('Thread recovery on mobile checks first, then sends the same saved question once and consumes startup carriage', async () => {
  const f = fixture(), owner = getDeviceWorkface(), backup = emptyDeviceWorkface()
  const key = JSON.stringify(['draft', mainSid]), operationId = 'original-thread-recovery', prompt = 'Original held question'
  const identity = dialogue().main.identity!
  backup.conversation.attempts = [[key, { operationId, runId: null, draft: prompt, phase: 'unknown',
    originalRuntimeId: 'original-runtime', originalHostId: hostId, explicit: true, inputRequested: true, mainThread: { target, identity } }]]
  await owner.replaceBackup(backup)
  const { rejected, carried } = threadRecoveryFixture({ identity, reference: main, roleRevision: 'chosen-role', operationId }, session(mainSid).run, prompt)
  const submits: unknown[] = []
  const forward = vi.fn(async (method: string, input: unknown) => {
    if (method === 'space.mote.dialogue.read') return dialogue()
    if (method === 'space.ls' || method === 'space.inspect') return { catalog: catalog() }
    if (method === 'space.mote.dialogue.input.inspect') return rejected
    if (method === 'space.mote.dialogue.input.submit') { submits.push(input); return carried }
    return { agents: [], workspaces: [], projects: [], executors: [], unavailable: [], goals: [], topics: [], categories: [] }
  })
  f.client.forwardRpc = forward as never
  const { view } = await mountStoredMain(f.client)
  await wait(() => expect(button(view.element, '核对主对话消息')).toBeDefined())
  await click(button(view.element, '核对主对话消息'))
  expect(submits).toEqual([])
  await wait(() => expect(button(view.element, '发送这条消息')).toBeDefined())
  await click(button(view.element, '发送这条消息'))
  await wait(() => expect(submits).toEqual([{ target, thread: { operationId, prompt }, retryRecovery: true }]))
  await wait(() => expect(owner.snapshot().record.conversation.attempts.find(([id]) => id === key)?.[1].phase).toBe('confirmed'))
  expect(view.element.textContent).not.toContain('核对主对话消息')
})

it('Mobile reads no unrelated attempts on Main timeline updates and keeps the same-SID direct page separate after restart', async () => {
  const f = fixture(), owner = getDeviceWorkface()
  const legacyKey = JSON.stringify(['draft', mainSid])
  const original = { operationId: 'legacy-waiting-question', runId: null, draft: 'Private Main A pending text', phase: 'unknown' as const,
    originalRuntimeId: 'original-runtime', originalHostId: hostId, explicit: true, inputRequested: true,
    mainThread: { target, identity: dialogue().main.identity! } }
  const forward = vi.fn(async (method: string, input: any) => {
    if (method === 'space.mote.dialogue.read') return dialogue()
    if (method === 'space.ls' || method === 'space.inspect') return { catalog: catalog() }
    if (method === 'space.mote.dialogue.input.inspect') return { route: null, record: null, input: null }
    return { agents: [], workspaces: [], projects: [], executors: [], unavailable: [], goals: [], topics: [], categories: [] }
  })
  f.client.forwardRpc = forward as never
  for (const count of [1, 255]) {
    const backup = emptyDeviceWorkface()
    backup.conversation.attempts = [[legacyKey, original], ...Array.from({ length: count }, (_, index): typeof backup.conversation.attempts[number] => {
      const id = 'foreign-' + index
      const foreign = { ...original, operationId: id, draft: 'Foreign input ' + index,
        mainThread: { ...original.mainThread, target: { ...target, spaceId: id } } }
      if (index % 2 === 0) {
        const { mainThread: source, ...legacy } = foreign
        return [id, { ...legacy, runId: session(mainSid).run.runId,
          moteMain: { ...source, expectedRoleRevision: 'old-role', reference: main } }]
      }
      return [id, foreign]
    })]
    await owner.replaceBackup(backup)
    const { view } = await mountStoredMain(f.client)
    const inspect = () => button(view.element, '核对主对话消息')
    await wait(() => expect(inspect()).toBeDefined())
    const originalIterator = Map.prototype[Symbol.iterator], originalGet = Map.prototype.get
    let unrelatedReads = 0
    const get = vi.spyOn(Map.prototype, 'get').mockImplementation(function (this: Map<unknown, unknown>, key: unknown) {
      if (typeof key === 'string' && key.startsWith('foreign-')) unrelatedReads++
      return originalGet.call(this, key)
    })
    const iter = vi.spyOn(Map.prototype, Symbol.iterator).mockImplementation(function (this: Map<unknown, unknown>) {
      if (this.has('foreign-0')) unrelatedReads += count
      return originalIterator.call(this)
    })
    const revision = count + 1
    await act(async () => f.emit({ type: 'agent-timeline', agentSessionId: mainSid, revision, sourceHostId: hostId,
      mutation: { type: 'append', agentSessionId: mainSid, item: { agentSessionId: mainSid, id: 'reply', kind: 'assistant_message', source: 'native-hook',
        content: 'Main answer', title: 'Answer', status: 'complete', createdAt: 1, updatedAt: 2 } },
      stream: { epoch: 'main-stream', sequence: 1, revision, origin: 'beginning', gaps: [] },
      position: { id: 'reply', firstSequence: 1, sequence: 1, revision: 'answer' },
      evidence: { source: 'native-hook', run: session(mainSid).run, observedAt: 2 } }))
    await click(inspect())
    iter.mockRestore(); get.mockRestore()
    expect(unrelatedReads).toBe(0)
    expect(forward).toHaveBeenCalledWith('space.mote.dialogue.input.inspect', { target, operationId: original.operationId, thread: true })
    await view.render(null)
  }
  const { view } = await mountStoredMain(f.client, mainSid, true)
  await wait(() => expect(owner.snapshot().record.selectedSessionId).toBe(mainSid))
  expect(view.element.textContent).not.toContain('Private Main A pending text')
  expect([...view.element.querySelectorAll('button')].some(value => value.textContent?.trim() === '核对主对话消息')).toBe(false)
  expect(owner.snapshot().record.conversation.attempts.find(([key]) => key === legacyKey)?.[1]).toMatchObject(original)
  expect(forward.mock.calls.filter(([method]) => method === 'space.mote.dialogue.input.submit')).toHaveLength(0)
})

it('Mobile never re-addresses a pre-Thread frozen operation when a different Mote shares its Session', async () => {
  const f = fixture(), owner = getDeviceWorkface(), backup = emptyDeviceWorkface()
  const key = JSON.stringify(['draft', mainSid]), operationId = 'frozen-before-thread', body = 'Older A message'
  const address = { ...target, spaceId: 'shared-session-mote', zoneId: 'shared-session-zone' }
  const otherIdentity = { ...identity, mote: { ...identity.mote, spaceId: address.spaceId, contentReference: { ...content, zoneId: address.zoneId } } }
  backup.conversation.attempts.push([key, {
    operationId, runId: session(mainSid).run.runId, draft: body, phase: 'unknown', explicit: true,
    inputRequested: true, originalRuntimeId: 'original-runtime', originalHostId: hostId,
    moteMain: { target, identity: dialogue().main.identity!, expectedRoleRevision: 'chosen-role', reference: main },
    request: { condition: { expectedRun: session(mainSid).run, afterSubmissionId: null }, execution: 'default', explicit: true, runtimeId: 'original-runtime' }
  }])
  await owner.replaceBackup(backup)
  let mainA = main
  const forward = vi.fn(async (method: string, input: any) => {
    if (method === 'space.mote.dialogue.read') {
      const page = dialogue()
      page.main = { ...page.main, current: mainA }
      if (input.target.spaceId === address.spaceId) page.main = { ...page.main, target: address, identity: { hostId, moteId: address.spaceId }, current: main }
      return page
    }
    if (method === 'space.ls' || method === 'space.inspect') return { catalog: catalog() }
    if (method === 'space.mote.dialogue.input.inspect') return { route: null, record: null, input: null }
    if (method === 'space.mote.dialogue.input.submit') throw Error('New Mote RPC correlation')
    return { agents: [], workspaces: [], projects: [], executors: [], unavailable: [], goals: [], topics: [], categories: [] }
  })
  f.client.forwardRpc = forward as never
  const a = await mountStoredMain(f.client)
  await wait(() => expect(button(a.view.element, '核对主对话消息')).toBeDefined())
  await click(button(a.view.element, '核对主对话消息'))
  expect(forward).toHaveBeenCalledWith('space.mote.dialogue.input.inspect', { target, operationId })
  await a.view.render(null)

  mainA = successor
  const rotatedA = await mountStoredMain(f.client, workerSid)
  await wait(() => expect(button(rotatedA.view.element, '核对主对话消息')).toBeDefined())
  await click(button(rotatedA.view.element, '核对主对话消息'))
  await wait(() => expect(forward.mock.calls.filter(([method, params]) => method === 'space.mote.dialogue.input.inspect' &&
    params.operationId === operationId && params.target.spaceId === spaceId)).toHaveLength(2))
  await rotatedA.view.render(null)

  const b = await mountStoredMain(f.client, mainSid, false, address, otherIdentity)
  await wait(() => expect(forward).toHaveBeenCalledWith('space.mote.dialogue.read', expect.objectContaining({ target: address })))
  expect(b.view.element.textContent).not.toContain(body)
  expect([...b.view.element.querySelectorAll('button')].some(value => value.textContent?.trim() === '核对主对话消息')).toBe(false)
  await paste(b.view.element, body)
  await click(button(b.view.element, 'Send'))
  await wait(() => expect(forward).toHaveBeenCalledWith('space.mote.dialogue.input.submit', {
    target: address, thread: { operationId: expect.any(String), prompt: body }
  }))
  const calls = forward.mock.calls.filter(([method]) => method === 'space.mote.dialogue.input.submit')
  expect(calls).toHaveLength(1)
  expect(calls[0]?.[1].thread.operationId).not.toBe(operationId)
  expect(owner.snapshot().record.conversation.attempts.find(([saved]) => saved === key)?.[1]).toMatchObject({ operationId, draft: body, inputRequested: true })
})

it('Mobile protects successor navigation while the final role read crosses a Runtime change', async () => {
  const f = fixture(), finalRole = deferred<MoteDialoguePage>()
  let runtimeId = 'original-runtime'
  f.client.runtimeOwnerIdentity = (() => ({ runtimeId })) as never
  const forward = vi.fn(async (method: string, input: any) => {
    if (method === 'space.mote.dialogue.read') return input.limit === 1 ? finalRole.promise : dialogue()
    if (method === 'space.ls' || method === 'space.inspect') return { catalog: catalog() }
    if (method === 'space.mote.dialogue.input.submit') return waitingThreadReceipt(input.thread.operationId, true)
    return { agents: [], workspaces: [], projects: [], executors: [], unavailable: [], goals: [], topics: [], categories: [] }
  })
  f.client.forwardRpc = forward as never
  const { owner, view } = await mountStoredMain(f.client)
  await wait(() => expect(forward).toHaveBeenCalledWith('space.mote.dialogue.read', expect.objectContaining({ target })))
  await paste(view.element, 'A question from the original Runtime')
  await click(button(view.element, 'Send'))
  await wait(() => expect(forward).toHaveBeenCalledWith('space.mote.dialogue.read', { target, limit: 1 }))
  runtimeId = 'different-runtime'
  const page = dialogue()
  page.main = { ...page.main, current: successor, roleRevision: 'successor-role' }
  await act(async () => finalRole.resolve(page))
  expect(owner.snapshot().record.selectedSessionId).toBe(mainSid)
  expect(owner.snapshot().record.conversation.attempts).toEqual(expect.arrayContaining([
    [expect.any(String), expect.objectContaining({ draft: 'A question from the original Runtime', phase: 'unknown', originalRuntimeId: 'original-runtime' })]
  ]))
})
