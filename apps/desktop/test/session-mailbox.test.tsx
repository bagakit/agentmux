import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
const { fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act } from 'react'
import { appendFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore, type AgentSteerQueueEntry } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import type { AgentSessionUserMessage, ContinuousProgressLoop } from '@agentmux/core'
import { composerDOM, composerSession as processSession } from './helpers/composer-dom-fixture'
import { promptCarrierWaiting, promptCarrierUnknown, promptCarrierTerminal } from './helpers/prompt-carrier-receipt'
import { journalMessage, mailboxJournal } from './helpers/mailbox-journal-fixture'
import { SessionMailbox } from '../src/renderer/src/components/SessionMailbox'
import { sessionServiceNotices } from '../src/renderer/src/lib/session-service-notices'
import { serviceNoticeFingerprint } from '../src/renderer/src/lib/use-service-notices'
import { createWorkbenchTab, initialWorkbenchRegionId } from '../src/renderer/src/lib/workbench-tabs'
import { reduceAgentMembershipSnapshot } from '../src/renderer/src/lib/session-state'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'

function composerSession(...args: Parameters<typeof processSession>): ReturnType<typeof processSession> {
  const original = processSession(...args)
  return { ...original, status: { state: 'done' as const, source: 'native-hook' as const, observedAt: _tailFixtureEpoch(0, 0, 1) } }
}
// Install the native input-observation port before composerDOM changes its original draft.
beforeEach(() => { vi.spyOn(api.sessions, 'notifyInputOccupation').mockResolvedValue() })
const dom = composerDOM()
let journal: ReturnType<typeof mailboxJournal>
beforeEach(() => {
  journal = mailboxJournal()
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
})
let disposeBootstrap: (() => void) | undefined
beforeAll(async () => { vi.spyOn(api.sessions, 'notifyInputOccupation').mockResolvedValue(); disposeBootstrap = await useAppStore.getState().initialize() })
afterAll(() => disposeBootstrap?.())
afterEach(() => vi.useRealTimers())
const session = (id = 'agent-1') => {
  const current = composerSession(id)
  return { ...current, terminalPromptDelivery: {
    state: 'unverified' as const, mode: 'degraded' as const, reason: 'screen-evidence-gap' as const,
    submissionId: 'submission-1', run: current.control.run, observedAt: _reshape_fixtureEpoch(0, 0, 1)
  } }
}
beforeEach(() => useAppStore.setState({ sessions: [session()], noticeReadReceipts: {},
  timelines: { 'agent-1': { agentSessionId: 'agent-1', revision: 0, items: [] } } }))
const trigger = () => dom.container.querySelector<HTMLButtonElement>('.composer__mailbox')!
const mailbox = () => dom.container.querySelector<HTMLDivElement>('.composer-mailbox')!
const unread = () => String(/Agent messages [1-9]\d* unread|Notices [1-9]\d* need attention/.test(trigger().title))
const progressLoop = (status: 'active' | 'paused' = 'active'): ContinuousProgressLoop => ({
  loopId: 'mailbox-loop', hostId: 'local', agentSessionId: 'agent-1', providerId: 'codex', workspacePath: _hygiene_fixturePath("repo"),
  intervalMs: 60_000, prompt: 'Continue', nextCheckAt: _reshape_fixtureEpoch(0, 0, 60_000), status
})

it('retries only the original Session Timeline from its notice and keeps the retained page until success', async () => {
  const current = composerSession()
  const retained = { agentSessionId: current.id, revision: 3, items: [] }
  const observation = { run: current.control.run, code: 'READ_FAILED', message: 'History temporarily unavailable' }
  const tab = createWorkbenchTab('timeline-retry-tab', { kind: 'agent', phase: 'attached', workspaceId: 'workspace-1',
    sessionId: current.id, regionId: initialWorkbenchRegionId('timeline-retry-tab') })
  useAppStore.setState({ sessions: [{ ...current, timelineObservation: observation }], timelines: { [current.id]: retained }, tabs: { [tab.id]: tab } })
  const refreshed = { ...current, label: 'Refreshed current Agent' }
  const readStatus = vi.spyOn(api.sessions, 'refresh').mockResolvedValue(refreshed)
  await useAppStore.getState().refreshSession(current.id)
  expect(readStatus).toHaveBeenCalledWith(current.control)
  expect(useAppStore.getState().sessions[0]?.label).toBe(refreshed.label)
  expect(useAppStore.getState().sessions[0]).toHaveProperty('timelineObservation', observation)
  let complete!: (page: typeof retained) => void
  const retry = vi.spyOn(api.sessions, 'timeline').mockImplementation(() => new Promise(resolve => { complete = resolve }))
  await dom.render(<AgentSessionComposer sessionId={current.id} />)
  await toggle('open'); await folder('system')
  const row = [...mailbox().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Reading work history'))!
  expect(row).toBeDefined()
  await act(async () => row.click())
  const action = mailbox().querySelector<HTMLButtonElement>('.composer-notice__action')!
  expect(action).not.toBeNull()
  expect(action.querySelector('span:not([aria-hidden])')?.textContent).toBe('Retry work history')
  await act(async () => action.click())
  expect(retry).toHaveBeenCalledExactlyOnceWith(current.control)
  expect(useAppStore.getState().timelines[current.id]).toBe(retained)
  expect(useAppStore.getState().sessions[0]).toHaveProperty('timelineObservation', observation)
  await act(async () => complete({ ...retained, revision: 4 }))
  await vi.waitFor(() => expect(useAppStore.getState().sessions[0]).not.toHaveProperty('timelineObservation'))
  expect(useAppStore.getState().timelines[current.id]?.revision).toBe(4)
  expect(dom.draft()).toBe('Keep my draft')
})

it.each(['status', 'live'] as const)('moves Timeline observation ownership from Run A to verified Run B via %s without accepting A’s late recovery', async (source) => {
  const first = composerSession()
  const retained = { agentSessionId: first.id, revision: 3, items: [] }
  const firstFailure = { run: first.control.run, code: 'A_HISTORY_FAILED', message: 'Run A history not observed' }
  const second = { ...first, label: 'Verified Run B', control: { ...first.control, run: { runId: 'run-B' } } }
  const secondFailure = { run: second.control.run, code: 'B_HISTORY_FAILED', message: 'Run B history not observed' }
  const tab = createWorkbenchTab('timeline-run-change-tab', { kind: 'agent', phase: 'attached', workspaceId: 'workspace-1',
    sessionId: first.id, regionId: initialWorkbenchRegionId('timeline-run-change-tab') })
  useAppStore.setState({ sessions: [{ ...first, timelineObservation: firstFailure }],
    timelines: { [first.id]: retained }, tabs: { [tab.id]: tab } })
  let completeA!: (page: typeof retained) => void
  const readTimeline = vi.spyOn(api.sessions, 'timeline')
    .mockImplementationOnce(() => new Promise(resolve => { completeA = resolve }))
    .mockResolvedValueOnce({ ...retained, revision: 5 })
  const pendingA = useAppStore.getState().resyncTimeline(first.id, { observationOnly: true })
  try {
    expect(readTimeline).toHaveBeenNthCalledWith(1, first.control)
    if (source === 'status') {
      vi.spyOn(api.sessions, 'refresh').mockResolvedValue(second)
      await useAppStore.getState().refreshSession(first.id)
      expect(useAppStore.getState().sessions[0]?.label).toBe(second.label)
    } else {
      useAppStore.getState().applyEvent({ type: 'core', hostId: first.hostId, event: { type: 'agent-session', session: {
        kind: 'agent', agentSessionId: first.id, hostId: first.hostId, providerId: first.providerId, executorId: first.executorId,
        workspacePath: first.workspacePath, run: second.control.run, retiredRuns: [first.control.run], createdAt: first.createdAt,
        updatedAt: Math.max(first.updatedAt, first.agentSessionUpdatedAt) + 1
      } } })
    }
    expect(useAppStore.getState().sessions[0]?.control).toEqual(second.control)
    expect(useAppStore.getState().sessions[0]).not.toHaveProperty('timelineObservation')
    expect(useAppStore.getState().timelines[first.id]).toBe(retained)

    // A new failed B observation is separate from A's request still in flight.
    useAppStore.setState(state => reduceAgentMembershipSnapshot(state, {
      sessions: [{ ...second, timelineObservation: secondFailure }], recoveryCandidates: []
    }))
    completeA({ ...retained, revision: 4 })
    await pendingA
    expect(useAppStore.getState().sessions[0]).toHaveProperty('timelineObservation', secondFailure)
    await useAppStore.getState().resyncTimeline(first.id, { observationOnly: true })
    expect(readTimeline).toHaveBeenNthCalledWith(2, second.control)
    expect(useAppStore.getState().sessions[0]).not.toHaveProperty('timelineObservation')
    expect(useAppStore.getState().timelines[first.id]?.revision).toBe(5)
  } finally {
    // Release the old request even when a mutation trips an earlier assertion.
    completeA({ ...retained, revision: 4 })
    await pendingA
  }
})

it.each([0, 1, 9, 10, 12, 99, 100, 123])('shows %i Inbox unread separately from Notices attention, Inputs pending and Progress', async (count) => {
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [progressLoop()] })
  useAppStore.setState({ sessions: [session()], timelines: {
    'agent-1': { agentSessionId: 'agent-1', revision: 1, items: Array.from({ length: count }, (_, i) => delivered(`count-${i}`, 'peer')) }
  }, agentSteerQueues: { 'agent-1': [
    { operationId: 'pending-a', runId: 'run-agent-1', text: 'First original pending intent', status: 'queued' },
    { operationId: 'pending-b', runId: 'run-agent-1', text: 'Second original pending intent', status: 'queued' }
  ] } })
  const fresh = Array.from({ length: count }, (_, i) => journalMessage({ id: `count-${i}`, sequence: 1000 + i, sender: 'peer' }))
  journal.set(count > 25 ? fresh.map((record, index) => journalMessage({ id: `prior-${index}`, sequence: index + 1, sender: 'peer' })) : fresh)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  if (count > 25) {
    await toggle('open')
    for (let page = 1; page < Math.ceil(count / 25); ++page) {
      const earlier = [...mailbox().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Read earlier messages')!
      expect(earlier).toBeDefined(); await act(async () => earlier.click())
    }
    await toggle('closed'); await journal.publish(fresh)
  }
  const progressStatus = count > 25 ? 'Running' : 'Checking…'
  const label = `Mailbox: Agent messages ${count} unread in loaded messages, Inputs 2 pending, Notices 1 need attention. Automation: ${progressStatus}`
  await vi.waitFor(() => {
    expect(trigger().getAttribute('aria-label')).toBe(label)
  })
  const badge = trigger().querySelector('.composer-mailbox__unread')
  if (count === 0) expect(badge).toBeNull()
  else { expect(badge).not.toBeNull(); expect(badge!.textContent).toBe(count > 99 ? '99+' : String(count)) }
  expect(trigger().title).toBe(label)
  expect(Boolean(trigger().querySelector('.composer-mailbox__attention'))).toBe(count === 0)
  expect(trigger().querySelector('.composer-mailbox__progress')).toBeNull()
  expect(trigger().querySelector(':scope > span:not([class])')).toBeNull()
  expect(mailbox().querySelector('[id$="-user-tab"]')!.getAttribute('aria-label')).toBe('Inputs: 2 pending')
  expect(mailbox().querySelector('[id$="-user-tab"] .composer-mailbox__count')!.textContent).toBe('2')
  expect(useAppStore.getState().agentSteerQueues['agent-1']!.map(entry => entry.text)).toEqual(['First original pending intent', 'Second original pending intent'])
  const read = useAppStore.getState().noticeReadReceipts['mail:agent-1'] ?? {}
  expect(Object.keys(read).every(key => key.includes('prior-'))).toBe(true)
  expect(dom.draft()).toBe('Keep my draft')
})
// happy-dom has no native popover toggle. Dispatch the browser's state event, not React internals.
async function toggle(state: 'open' | 'closed') {
  await act(async () => {
    for (const type of ['beforetoggle', 'toggle']) {
      const event = new Event(type)
      Object.defineProperty(event, 'newState', { value: state })
      mailbox().dispatchEvent(event)
    }
  })
}
async function readRecord(key: string) {
  const row = [...mailbox().querySelectorAll<HTMLButtonElement>('button[data-record-key]')].find(row => row.dataset.recordKey === key)
  expect(row).toBeDefined(); await act(async () => row!.click())
}
async function backToRows() { const button = mailbox().querySelector<HTMLButtonElement>('.composer-mailbox__back button'); expect(button).not.toBeNull(); await act(async () => button!.click()) }
async function folder(name: 'inbox' | 'outbox' | 'user' | 'system' | 'progress') {
  if (mailbox().dataset.view === 'automation') await dom.click('[aria-label="Back to messages"]')
  if (name === 'progress') { await dom.click('[aria-label="Automation"]'); return }
  if (name === 'inbox' || name === 'outbox') await dom.click('[id$="-agents-tab"]')
  await dom.click(`[role="tab"][id$="-${name}-tab"]`)
}

// Only the absent browser methods are supplied here. Native source/focus/light-dismiss are
// verified separately by trusted Electron input; these tests own the React disclosure/read paths.
function popoverMethods(deferToggle = false) {
  const content = mailbox()
  let nativeOpen = false, pending: 'open' | 'closed' | undefined
  const matches = content.matches.bind(content)
  vi.spyOn(content, 'matches').mockImplementation(selector => selector === ':popover-open' ? nativeOpen : matches(selector))
  function deliver(newState: 'open' | 'closed') {
    const event = new Event('toggle')
    Object.defineProperty(event, 'newState', { value: newState })
    content.dispatchEvent(event)
  }
  function state(newState: 'open' | 'closed') {
    const before = new Event('beforetoggle')
    Object.defineProperty(before, 'newState', { value: newState })
    content.dispatchEvent(before)
    nativeOpen = newState === 'open'
    if (deferToggle) pending = newState
    else deliver(newState)
  }
  const show = vi.fn((_options: { source: HTMLButtonElement }) => state('open'))
  const hide = vi.fn(() => state('closed'))
  Object.defineProperties(content, { showPopover: { configurable: true, value: show }, hidePopover: { configurable: true, value: hide } })
  return { show, hide, deliverToggle() { if (pending) { const state = pending; pending = undefined; deliver(state) } } }
}
async function pointer(target: Element, type: string, pointerType = 'mouse', buttons = 0) {
  await act(async () => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType, buttons })))
}

it('pins the native-open hover preview before its toggle reaches React', async () => {
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const methods = popoverMethods(true)
  const click = new MouseEvent('click', { bubbles: true, cancelable: true })
  await act(async () => {
    trigger().dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 0 }))
    expect(mailbox().matches(':popover-open')).toBe(true)
    expect(mailbox().dataset.state).toBe('closed')
    trigger().dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
  })
  await act(async () => methods.deliverToggle())
  expect(mailbox().dataset.state).toBe('open')
  await pointer(trigger(), 'pointerout')
  expect(methods.hide).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('Keep my draft')
})

it('reopens the native-closed hover preview before its close toggle reaches React', async () => {
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const methods = popoverMethods(true)
  await pointer(trigger(), 'pointerover')
  await act(async () => methods.deliverToggle())
  expect(mailbox().dataset.state).toBe('open')
  await act(async () => {
    methods.hide()
    expect(mailbox().matches(':popover-open')).toBe(false)
    expect(mailbox().dataset.state).toBe('open')
    trigger().dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 0 }))
    expect(mailbox().matches(':popover-open')).toBe(true)
  })
  expect(methods.show).toHaveBeenCalledTimes(2)
  await act(async () => methods.deliverToggle())
  expect(mailbox().dataset.state).toBe('open')
  expect(dom.draft()).toBe('Keep my draft')
})

it('retains an explicit Inputs choice when its opening toggle arrives after the choice', async () => {
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const methods = popoverMethods(true)
  expect(unread()).toBe('true')
  await pointer(trigger(), 'pointerover')
  await pointer(mailbox().querySelector('[id$="-user-tab"]')!, 'pointerdown')
  await folder('user')
  expect(mailbox().querySelector('[role="tab"][aria-selected="true"]')?.id).toMatch(/-user-tab$/)
  await act(async () => methods.deliverToggle())
  expect(mailbox().querySelector('[role="tab"][aria-selected="true"]')?.id).toMatch(/-user-tab$/)
  expect(unread()).toBe('true')
  expect(dom.draft()).toBe('Keep my draft')
})

it('hover previews without reading or moving the current editor, allows crossing the gap, and reads only after entering content', async () => {
  const create = vi.spyOn(api.continuousProgress, 'create')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const editor = dom.container.querySelector<HTMLElement>('.ProseMirror')!
  const text = editor.querySelector('p')!.firstChild!
  editor.focus()
  const range = document.createRange(); range.setStart(text, 5); range.collapse(true)
  document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
  await act(async () => editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '中文' })))
  const methods = popoverMethods()
  vi.useFakeTimers()
  await pointer(trigger(), 'pointerover', 'touch')
  await pointer(trigger(), 'pointerover', 'mouse', 1)
  expect(methods.show).not.toHaveBeenCalled()
  await pointer(trigger(), 'pointerover')
  expect(methods.show).toHaveBeenCalledExactlyOnceWith({ source: trigger() })
  expect(mailbox().dataset.state).toBe('open')
  expect(unread()).toBe('true')
  expect(document.activeElement).toBe(editor)
  expect(document.getSelection()!.anchorNode).toBe(text)
  expect(document.getSelection()!.anchorOffset).toBe(5)
  expect(dom.draft()).toBe('Keep my draft')
  await pointer(trigger(), 'pointerout')
  await act(async () => vi.advanceTimersByTime(100))
  expect(methods.hide).not.toHaveBeenCalled()
  await pointer(mailbox(), 'pointerover')
  await act(async () => vi.advanceTimersByTime(300))
  expect(methods.hide).not.toHaveBeenCalled()
  expect(unread()).toBe('false')
  expect(document.activeElement).toBe(editor)
  await pointer(mailbox(), 'pointerout')
  await act(async () => vi.advanceTimersByTime(200))
  expect(methods.hide).toHaveBeenCalledTimes(1)
  expect(mailbox().dataset.state).toBe('closed')
  expect(dom.draft()).toBe('Keep my draft')
  expect(create).not.toHaveBeenCalled()
  await pointer(trigger(), 'pointerover')
  await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape', isComposing: true })))
  await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape', keyCode: 229 })))
  expect(methods.hide).toHaveBeenCalledTimes(1)
  await act(async () => editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中文' })))
  await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' })))
  expect(methods.hide).toHaveBeenCalledTimes(2)
  expect(document.activeElement).toBe(editor)
  expect(document.getSelection()!.anchorNode).toBe(text)
  expect(document.getSelection()!.anchorOffset).toBe(5)
  await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  expect(methods.hide).toHaveBeenCalledTimes(2) // Closed Mailbox has no keyboard owner.
})

const progressFormSelector = 'form[aria-label="Continuous progress setup"]'
async function startProgressForm(control: Element) {
  const create = [...control.querySelectorAll('button')].find(button => button.textContent === 'New automation')!
  expect(create).toBeDefined()
  expect(create.closest('[hidden]')).toBeNull()
  await act(async () => create.click())
  await dom.click('[aria-label="Automation type"] input[value="progress"]')
  const form = control.querySelector<HTMLFormElement>(progressFormSelector)!
  expect(form).not.toBeNull()
  expect(form.closest('[hidden]')).toBeNull()
  return form
}

// Count real reads over one polling period, including both an open and a suspended mailbox.
async function observeAutomation(active: boolean) {
  const counts = () => [vi.mocked(api.continuousProgress.list).mock.calls.length, vi.mocked(api.schedule.list).mock.calls.length]
  const before = counts()
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  const delta = counts().map((total, index) => total - before[index]!)
  expect(delta).toEqual(active ? [1, 1] : [0, 0])
  return delta
}

it.each(['entry', 'content'] as const)('pins the hover preview through %s interaction and keeps the Progress form and observer', async (surface) => {
  const list = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const control = mailbox().querySelector('.continuous-progress-control')!
  expect(control).not.toBeNull()
  expect(control.querySelector('.calendar-schedules')).toBeNull()
  expect(control.querySelector(progressFormSelector)).toBeNull()
  const methods = popoverMethods()
  vi.useFakeTimers()
  await pointer(trigger(), 'pointerover')
  if (surface === 'entry') {
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    await act(async () => trigger().dispatchEvent(click))
    expect(click.defaultPrevented).toBe(true)
  } else {
    await pointer(mailbox().querySelector('[aria-label="Automation"]')!, 'pointerdown')
  }
  await folder('progress')
  expect(control.querySelector<HTMLElement>('.calendar-schedules')?.hidden).toBe(false)
  const form = await startProgressForm(control)
  expect(list).toHaveBeenCalledTimes(1)
  expect(api.schedule.list).toHaveBeenCalledTimes(1)
  if (surface === 'content') {
    const input = form.querySelector<HTMLInputElement>('input[type="number"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '17')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(input.value).toBe('17')
  }
  await pointer(trigger(), 'pointerout'); await pointer(mailbox(), 'pointerout')
  await act(async () => vi.advanceTimersByTime(400))
  expect(methods.hide).not.toHaveBeenCalled()
  expect(mailbox().dataset.state).toBe('open')
  await act(async () => mailbox().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' })))
  expect(mailbox().dataset.state).toBe('closed')
  expect(control.querySelector<HTMLElement>('.calendar-schedules')?.hidden).toBe(true)
  expect(document.activeElement).toBe(trigger())
  await observeAutomation(false)
  await pointer(trigger(), 'pointerover'); await folder('progress')
  expect(control.querySelector<HTMLElement>('.calendar-schedules')?.hidden).toBe(false)
  expect(mailbox().querySelector(progressFormSelector)).toBe(form)
  if (surface === 'content') expect(form.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe('17')
  expect(list).toHaveBeenCalledTimes(2)
  expect(api.schedule.list).toHaveBeenCalledTimes(2)
  await observeAutomation(true)
})

it('orders mixed recorded and captured history by original time, keeping equal/missing times stable and queue order untouched', async () => {
  journal.set([journalMessage({ id: 'in-old', sender: 'peer', body: 'Body in-old', sequence: 1 }), journalMessage({ id: 'in-new', sender: 'peer', body: 'Body in-new', sequence: 2 })])
  const native = (id: string, recordedAt?: number): AgentSessionUserMessage => ({ id, rawId: id, agentSessionId: 'agent-1',
    source: { kind: 'native', providerId: 'codex', nativeSessionId: 'native-session', recordId: id },
    author: { kind: 'unknown' }, content: id, contentParts: [{ kind: 'text', text: id }],
    ...(recordedAt === undefined ? {} : { recordedAt }) })
  const items = [{ ...delivered('old'), createdAt: _reshape_fixtureEpoch(0, 0, 10) }, { ...delivered('tie-a'), createdAt: _reshape_fixtureEpoch(0, 0, 30) },
    { ...delivered('tie-b'), createdAt: _reshape_fixtureEpoch(0, 0, 30) }, { ...delivered('in-old', 'peer'), createdAt: _reshape_fixtureEpoch(0, 0, 10) },
    { ...delivered('in-new', 'peer'), createdAt: _reshape_fixtureEpoch(0, 0, 50) }]
  let userMessages = [native('missing-a'), native('native-new', _reshape_fixtureEpoch(0, 0, 40)), native('native-tie', _reshape_fixtureEpoch(0, 0, 30)), native('missing-b')]
  const queued = [{ id: 'q-a', text: 'First intention', status: 'queued' as const, deliverable: false, enqueuedAt: _reshape_fixtureEpoch(0, 0, 999) },
    { id: 'q-b', text: 'Second intention', status: 'queued' as const, deliverable: false, enqueuedAt: _reshape_fixtureEpoch(0, 0, 1) }]
  const system = { scope: 'agent-1', available: true, notices: [], unread: [], acknowledge: vi.fn() }
  const render = () => dom.render(<SessionMailbox system={system} queued={queued}
    timeline={{ agentSessionId: 'agent-1', revision: 1, items }} userMessages={userMessages} />)
  await render(); await toggle('open'); await folder('user')
  const contents = (name: string) => [...mailbox().querySelectorAll<HTMLButtonElement>(`[id$="-${name}"] .composer-mailbox__row`)].filter(row => !row.dataset.recordKey?.startsWith('queue:')).map(row => row.querySelector('.composer-mailbox__preview')!.textContent)
  expect(contents('user')).toEqual(['native-new', 'Body tie-a', 'Body tie-b', 'native-tie', 'Body old', 'missing-a', 'missing-b'])
  await folder('inbox')
  expect(contents('inbox')).toEqual(['Body in-new', 'Body in-old'])
  await folder('user')
  expect([...mailbox().querySelectorAll('.composer-outbox .composer-mailbox__preview')].map(el => el.textContent)).toEqual(['First intention', 'Second intention'])
  expect(items.map(item => item.content)).toEqual(['Body old', 'Body tie-a', 'Body tie-b', 'Body in-old', 'Body in-new'])
  userMessages = [...userMessages, native('loaded-earlier', _reshape_fixtureEpoch(0, 0, 5))]
  await render()
  expect(contents('user')).toEqual(['native-new', 'Body tie-a', 'Body tie-b', 'native-tie', 'Body old', 'loaded-earlier', 'missing-a', 'missing-b'])
})

it('uses the selected System owner time, keeps unknown times last, and never makes a time-only update unread', async () => {
  const current = session()
  current.terminalPromptDelivery.observedAt = _tailFixtureEpoch(0, 0, 30)
  current.terminalCapability = { state: 'unknown', mode: 'degraded', reason: 'handshake-timeout', run: current.control.run, observedAt: _reshape_fixtureEpoch(0, 0, 20) }
  current.terminalOutputChannel = { state: 'severed', mode: 'degraded', reason: 'reattach-failed', run: current.control.run, observedAt: _reshape_fixtureEpoch(0, 0, 1000) }
  current.status = { ...current.status, state: 'disconnected', observedAt: _reshape_fixtureEpoch(0, 0, 2000) }
  const queue: AgentSteerQueueEntry[] = [{ operationId: 'unknown-time', text: 'Kept', runId: 'run-agent-1', status: 'failed', enqueuedAt: _reshape_fixtureEpoch(0, 0, 9000) }]
  expect(sessionServiceNotices(current, queue).map(item => [item.id, item.observedAt])).toEqual([
    ['activity-observation', undefined], ['connection', _tailFixtureEpoch(0, 0, 20)], ['delivery', _tailFixtureEpoch(0, 0, 30)], ['queue', undefined]])
  await act(async () => useAppStore.setState({ sessions: [current], agentSteerQueues: { 'agent-1': queue } }))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await toggle('open'); await folder('system')
  const steps = () => [...mailbox().querySelectorAll('.composer-notice .composer-mailbox__row strong')].map(el => el.textContent)
  expect(steps()).toEqual(['Screen confirmation from retained terminal output didn’t complete', 'Checking terminal capabilities didn’t complete', 'Activity not confirmed', 'The original message delivery is still unconfirmed'])
  expect([...mailbox().querySelectorAll('.composer-notice time')].map(el => el.getAttribute('datetime'))).toEqual([
    new Date(_reshape_fixtureEpoch(0, 0, 30)).toISOString(), new Date(_reshape_fixtureEpoch(0, 0, 20)).toISOString()])
  await dom.click('[data-record-key^="notice:queue:"]');expect(mailbox().textContent).toContain('Time not recorded');await backToRows()
  await toggle('open'); await toggle('closed')
  await act(async () => useAppStore.setState({ sessions: [{ ...current,
    terminalCapability: { ...current.terminalCapability!, observedAt: _reshape_fixtureEpoch(0, 0, 40) } }] }))
  expect(unread()).toBe('false')
  await toggle('open'); await folder('system')
  expect(steps()).toEqual(['Checking terminal capabilities didn’t complete', 'Screen confirmation from retained terminal output didn’t complete', 'Activity not confirmed', 'The original message delivery is still unconfirmed'])
  const { terminalCapability: _capability, ...output } = current
  expect(sessionServiceNotices(output).map(item => [item.id, item.observedAt])).toEqual([['activity-observation', undefined], ['connection', _tailFixtureEpoch(0, 0, 1000)], ['delivery', _tailFixtureEpoch(0, 0, 30)]])
  const { terminalOutputChannel: _channel, ...withoutChannel } = output
  expect(sessionServiceNotices(withoutChannel).map(item => [item.id, item.observedAt])).toEqual([['activity-observation', undefined], ['connection', _tailFixtureEpoch(0, 0, 2000)], ['delivery', _tailFixtureEpoch(0, 0, 30)]])
})

it('uses one right Session mailbox, clears Notices attention on read and keeps the Core fact', async () => {
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  expect(dom.container.querySelectorAll('.composer__mailbox')).toHaveLength(1)
  expect(dom.container.querySelector('.composer__toolbar > div:first-child')?.contains(trigger())).toBe(false)
  expect(dom.container.querySelector('.composer__toolbar > div:last-child')?.contains(trigger())).toBe(true)
  expect(dom.container.querySelectorAll('.composer__notices, .composer__queued')).toHaveLength(0)
  expect(unread()).toBe('true')
  expect(trigger().querySelector('.composer-mailbox__unread')).toBeNull()
  expect(trigger().querySelector('.composer-mailbox__attention')).not.toBeNull()
  expect(document.getElementById(trigger().getAttribute('popovertarget')!)).toBe(mailbox())
  await toggle('open')
  expect(unread()).toBe('false')
  expect(trigger().querySelector('.composer-mailbox__unread')).toBeNull()
  expect(trigger().querySelector('.composer-mailbox__attention')).toBeNull()
  expect(trigger().title).toBe('Mailbox: Agent messages 0 unread in loaded messages, Inputs 0 pending, Notices 0 need attention. Automation: Not set up')
  expect(trigger().getAttribute('aria-label')).toBe(trigger().title)
  expect(mailbox().querySelectorAll('.composer-notice')).toHaveLength(1)
  expect(mailbox().textContent).toContain('screen confirmation')
  expect(useAppStore.getState().sessions[0]).toMatchObject({ terminalPromptDelivery: session().terminalPromptDelivery })
  const persisted = JSON.parse(JSON.stringify(useAppStore.persist.getOptions().partialize!(useAppStore.getState())))
  const delivery = sessionServiceNotices(session()).find(item => item.id === 'delivery')!
  expect(persisted.noticeReadReceipts['global:sessions'][delivery.readKey!]).toBe(serviceNoticeFingerprint(delivery))
  await dom.render(null)
  await act(async () => useAppStore.setState({ noticeReadReceipts: persisted.noticeReadReceipts }))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  expect(unread()).toBe('false')
  await toggle('open'); await folder('system')
  expect(mailbox().textContent).toContain('screen confirmation')
})

it('prioritizes unread on opening but never switches an open Inputs for new notices', async () => {
  useAppStore.setState({ sessions: [composerSession()], agentSteerQueues: { 'agent-1': [
    { operationId: 'q', runId: 'run-agent-1', text: 'pending', status: 'queued' }
  ] } })
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('submitted')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await toggle('open')
  expect(mailbox().querySelector('[role="tab"][aria-selected="true"]')?.id).toMatch(/-user-tab$/)
  await act(async () => useAppStore.setState({ sessions: [session()] }))
  expect(unread()).toBe('true')
  expect(mailbox().querySelector('[role="tab"][aria-selected="true"]')?.id).toMatch(/-user-tab$/)
  await toggle('closed')
  await toggle('open')
  expect(mailbox().querySelector('[role="tab"][aria-selected="true"]')?.id).toMatch(/-system-tab$/)
  expect(unread()).toBe('false')
  expect(send).not.toHaveBeenCalled()
})

it('coalesces repetitions but marks changed causes and a recurrence after recovery as unread', async () => {
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await toggle('open')
  await toggle('closed')
  const repeated = session()
  repeated.terminalPromptDelivery.submissionId = 'submission-2'
  repeated.terminalPromptDelivery.observedAt = _tailFixtureEpoch(0, 0, 2)
  await act(async () => useAppStore.setState({ sessions: [repeated] }))
  expect(unread()).toBe('false')
  await act(async () => useAppStore.setState({ sessions: [{ ...repeated,
    terminalPromptDelivery: { ...repeated.terminalPromptDelivery, reason: 'prompt-render-timeout' } }] }))
  expect(unread()).toBe('true')
  await toggle('open')
  await toggle('closed')
  await act(async () => useAppStore.setState({ sessions: [composerSession()] }))
  await toggle('open'); await folder('system')
  expect(mailbox().textContent).toContain('No current notices')
  await toggle('closed')
  await act(async () => useAppStore.setState({ sessions: [session()] }))
  expect(unread()).toBe('true')
})

it('remains accessible in every mode with input disabled and scopes read receipts by Session', async () => {
  await dom.render(<AgentSessionComposer sessionId="agent-1" disabled />)
  for (const mode of ['collapsed', 'current', 'expanded']) {
    expect(dom.container.querySelector('.composer-tools')?.getAttribute('data-mode')).toBe(mode)
    expect(trigger().disabled).toBe(false)
    expect(dom.container.querySelectorAll('.composer__mailbox')).toHaveLength(1)
    await dom.click('.composer-tool--mode')
  }
  await toggle('open')
  await act(async () => useAppStore.setState({ sessions: [session(), session('other')] }))
  await dom.render(<AgentSessionComposer key="other" sessionId="other" />)
  expect(unread()).toBe('true')
  expect(journal.list).toHaveBeenCalledWith({ hostId: 'local', agentSessionId: 'other' }, { direction: 'incoming', limit: 25 })
  const delivery = sessionServiceNotices(session()).find(item => item.id === 'delivery')!
  expect(useAppStore.getState().noticeReadReceipts['global:sessions']?.[delivery.readKey!]).toBe(serviceNoticeFingerprint(delivery))
})

it('shows ordered Inputs and wires retry, exact Copy and archive without sending on read', async () => {
  const queued = [{ operationId: 'queued-1', runId: 'run-agent-1', text: 'First exact words',
    status: 'deferred' as const, error: 'Input confirmation pending. Diagnostic: private-cursor=123' },
  { operationId: 'queued-2', runId: 'run-agent-1', text: 'Second exact words', status: 'queued' as const }]
  useAppStore.setState({ agentSteerQueues: { 'agent-1': queued } })
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('submitted')
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue()
  vi.spyOn(useAppStore.getState(), 'flushAgentSteerQueue').mockResolvedValue()
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await toggle('open')
  expect(unread()).toBe('false')
  expect(send).not.toHaveBeenCalled()
  expect(mailbox().querySelectorAll('.composer-notice')).toHaveLength(2)
  expect(mailbox().textContent).not.toContain('private-cursor')
  await dom.click('[data-record-key^="notice:queue:"]') // Read the queue notice.
  await dom.click('.composer-notice__body button') // View Inputs
  expect(mailbox().querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain('First exact words')
  expect([...mailbox().querySelectorAll('.composer-outbox .composer-mailbox__preview')].map((item) => item.textContent))
    .toEqual(['First exact words', 'Second exact words'])
  const action = async (text: string) => {
    const button = [...mailbox().querySelectorAll<HTMLButtonElement>('.composer-outbox button')].find((item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === text)
    expect(button).toBeDefined()
    await act(async () => button!.click())
  }
  await action('Send queued message')
  expect(send).toHaveBeenCalledExactlyOnceWith('agent-1', 'queued-1')
  const copies = [...mailbox().querySelectorAll<HTMLButtonElement>('.composer-outbox .composer-mailbox__record-actions [aria-label="复制这条待发消息"]')]
  expect(copies).toHaveLength(2)
  for (const button of copies) await act(async () => button.click())
  expect(copy.mock.calls).toEqual([['First exact words'], ['Second exact words']])
  await readRecord('queue:queued-1'); await action('归档这条待发消息')
  expect(useAppStore.getState().agentSteerQueues['agent-1']).toEqual([{ ...queued[0], archived: true }, queued[1]])
  expect(mailbox().querySelector('li[data-operation-id="queued-1"] [aria-label="恢复为待发"]')).not.toBeNull()
  await folder('system'); expect(mailbox().querySelectorAll('.composer-notice')).toHaveLength(1)
  expect(trigger().textContent).toBe('')
    expect(mailbox().querySelector('[id$="-user-tab"] .composer-mailbox__count')!.textContent).toBe('1')
})

async function expandDelivery(record: Element, selector: string) {
  const disclosure = record.querySelector<HTMLDetailsElement>('details.' + selector)!
  expect(disclosure, selector).not.toBeNull()
  expect(disclosure.open).toBe(false)
  await act(async () => {
    const toggled = new Promise<void>(resolve => disclosure.addEventListener('toggle', () => resolve(), { once: true }))
    disclosure.querySelector('summary')!.click()
    await toggled
  })
  expect(disclosure.open).toBe(true)
}

async function readDelivery(record: Element, error?: string) {
  expect(record.querySelector('.message-delivery-failure')).toBeNull()
  await expandDelivery(record, 'message-delivery-disclosure')
  if (!error) return
  const heading = record.querySelector('.message-delivery-disclosure__title')
  expect(heading?.textContent).toBeTruthy()
  expect(heading!.textContent).not.toMatch(/private-helper|private-failure/)
  const failure = record.querySelector<HTMLElement>('.message-delivery-failure')!
  expect(failure).not.toBeNull()
  const original = failure.querySelector('pre[aria-label="完整诊断原文"]')
  expect(original?.textContent).toBe('')
  await expandDelivery(failure, 'message-delivery-failure__details')
  expect(original?.textContent).toBe('')
  await expandDelivery(failure, 'message-delivery-failure__original')
  expect(original?.textContent).toContain(error)
}

it.each(['queued', 'restoring'] as const)('shows exact nonempty %s, deferred, failed and old-Run facts without executing on read', async (status) => {
  const queued: AgentSteerQueueEntry[] = [
    { operationId: 'in-flight', runId: 'run-agent-1', text: 'Exact active request', status },
    { operationId: 'deferred', runId: 'run-agent-1', text: 'Exact deferred request', status: 'deferred',
      error: 'Provider is not ready. Diagnostic: private-helper=91' },
    { operationId: 'failed', runId: 'run-agent-1', text: 'Exact failed request', status: 'failed',
      error: 'Input was refused. Diagnostic: private-failure=92' },
    { operationId: 'old', runId: 'old-run', text: 'Exact old Run request', status: 'queued' }
  ]
  useAppStore.setState({ sessions: [composerSession()], agentSteerQueues: { 'agent-1': queued },
    agentSteerInFlight: { 'agent-1': 'in-flight' } })
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue()
  const recover = vi.spyOn(api.sessions, 'recover')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await toggle('open')
  await folder('user')
  const rows = [...mailbox().querySelectorAll<HTMLLIElement>('.composer-outbox li')]
  expect(rows.map(row => row.querySelector('.composer-mailbox__preview')?.textContent)).toEqual([
    'Exact active request', 'Exact deferred request', 'Exact failed request', 'Exact old Run request'
  ])
  expect(rows.map(row => row.dataset.state)).toEqual([status, 'deferred', 'failed', 'queued'])
  const explanations = ['正在准备本次发送',
    'Provider is not ready.', 'Input was refused.', '绑定的 Run 不可用或已改变']
  for (let index = 0; index < queued.length; index++) {
    await readRecord(`queue:${queued[index]!.operationId}`)
    await dom.click('[aria-label="Message details"]')
    const detail = mailbox().querySelector<HTMLElement>(`li[data-operation-id="${queued[index]!.operationId}"]`)!
    await readDelivery(detail, queued[index]!.error)
    expect(detail.textContent).toContain(explanations[index])
    if (index === 0) {
      const controls = ['Move up', 'Move down', '归档这条待发消息', 'Send queued message']
      for (const label of controls) {
        const button = detail.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
        expect(button, label).not.toBeNull(); expect(button.disabled, label).toBe(true)
      }
    }
    expect(mailbox().querySelector('.composer-mailbox__back [aria-label="Back to Inputs"]')).not.toBeNull()
    await backToRows()
    expect(mailbox().querySelectorAll('.composer-outbox > ol > li')).toHaveLength(4)
    expect(mailbox().querySelector('.composer-mailbox__back')).toBeNull()
  }
  expect(useAppStore.getState().agentSteerQueues['agent-1']).toEqual(queued)
  expect(submit).not.toHaveBeenCalled()
  expect(recover).not.toHaveBeenCalled()
})

it('explicit mailbox Send retries the real Store with the same exact operation and Run while keeping old work paused', async () => {
  const pending: AgentSteerQueueEntry = { operationId: 'restored-intent', runId: 'run-agent-1',
    promptCondition: { expectedRun: composerSession().control.run, afterSubmissionId: null },
    text: 'Keep the exact restored request', status: 'deferred', errorCode: 'AGENT_EXECUTION_NOT_REQUESTED',
    error: 'Queued before restart. Choose Send to execute this message.' }
  const old: AgentSteerQueueEntry = { operationId: 'old-intent', runId: 'old-run',
    text: 'Keep the unavailable old request', status: 'queued' }
  useAppStore.setState({ sessions: [composerSession()], agentSteerQueues: { 'agent-1': [pending, old] } })
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
    .mockRejectedValueOnce(new Error('Provider is still preparing. Diagnostic: private-helper=93'))
    .mockResolvedValueOnce()
  const recover = vi.spyOn(api.sessions, 'recover')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await toggle('open')
  await folder('user')
  expect([...mailbox().querySelectorAll('.composer-outbox .composer-mailbox__preview')].map(row => row.textContent))
    .toEqual([pending.text, old.text])
  expect(submit).not.toHaveBeenCalled()
  expect(recover).not.toHaveBeenCalled()
  const clickSend = async () => {
    const send = mailbox().querySelector<HTMLButtonElement>('li[data-operation-id="restored-intent"] [aria-label="Send queued message"]')
    expect(send).not.toBeNull()
    expect(send!.disabled).toBe(false)
    await act(async () => send!.click())
  }
  await clickSend()
  expect(submit.mock.calls.map(call => [call[0], call[1], call[2]])).toEqual([
    [composerSession().control, pending.text, pending.operationId]
  ])
  expect(useAppStore.getState().agentSteerQueues['agent-1']).toEqual([
    { operationId: pending.operationId, runId: pending.runId, promptCondition: pending.promptCondition, text: pending.text, status: 'deferred',
      awaitingExplicitSend: true, logId: expect.any(String), error: 'Provider is still preparing. Diagnostic: private-helper=93' }, old
  ])
  await readRecord('queue:restored-intent')
  await dom.click('[aria-label="Message details"]')
  const detail = mailbox().querySelector('[data-record-key="queue:restored-intent"]')!
  await readDelivery(detail, 'Provider is still preparing. Diagnostic: private-helper=93')
  expect(submit).toHaveBeenCalledTimes(1)
  expect(mailbox().querySelector('.composer-outbox')?.textContent).toContain('Provider is still preparing.')
  expect(mailbox().querySelector('.composer-mailbox__back [aria-label="Back to Inputs"]')).not.toBeNull()
  expect([...mailbox().querySelectorAll('.composer-mailbox__preview, .message-delivery-failure__heading')].map(element => element.textContent).join(' ')).not.toContain('private-helper')
  await clickSend()
  expect(submit.mock.calls.map(call => [call[0], call[1], call[2]])).toEqual([
    [composerSession().control, pending.text, pending.operationId],
    [composerSession().control, pending.text, pending.operationId]
  ])
  expect(useAppStore.getState().agentSteerQueues['agent-1']).toEqual([old])
  expect(mailbox().querySelector('.composer-mailbox__back')).toBeNull()
  expect([...mailbox().querySelectorAll('.composer-outbox .composer-mailbox__preview')].map(row => row.textContent)).toEqual([old.text])
  expect(useAppStore.getState().agentSteerQueues['agent-1']![0]).toEqual(old)
  expect(submit).toHaveBeenCalledTimes(2) // Reading retained old work never submits it or changes its Run.
  expect(recover).not.toHaveBeenCalled()
})

it('does not confuse a healthy pending count with unread notices and supports keyboard folder switching', async () => {
  useAppStore.setState({ sessions: [composerSession()], agentSteerQueues: { 'agent-1': [
    { operationId: 'q1', runId: 'run-agent-1', text: 'Pending', status: 'queued' }
  ] } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  expect(unread()).toBe('false')
  expect(trigger().textContent).toBe('')
    expect(mailbox().querySelector('[id$="-user-tab"] .composer-mailbox__count')!.textContent).toBe('1')
  await toggle('open')
  expect(mailbox().querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('aria-label')).toBe('Inputs: 1 pending')
  await act(async () => mailbox().querySelector('[role="tab"][aria-selected="true"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Agent messages: 0 unread in loaded messages')
  expect(mailbox().querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain('No A2A messages received')
})

it('retains receipts through empty startup snapshots but alerts for a new Run', async () => {
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await toggle('open')
  const delivery = sessionServiceNotices(session()).find(item => item.id === 'delivery')!
  const receipt = useAppStore.getState().noticeReadReceipts['global:sessions']?.[delivery.readKey!]
  expect(receipt).toBeDefined()
  expect(receipt).toBe(serviceNoticeFingerprint(delivery))
  await dom.render(null)
  await act(async () => useAppStore.setState({ sessions: [] }))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await toggle('open'); await folder('system')
  expect(mailbox().textContent).toContain('Waiting for Session status')
  expect(useAppStore.getState().noticeReadReceipts['global:sessions']?.[delivery.readKey!]).toBe(receipt)
  await act(async () => useAppStore.setState({ sessions: [session()] }))
  expect(unread()).toBe('false')
  await toggle('closed') // Observe the next Run without acknowledging an open System folder.
  const resumed = session()
  resumed.control = { ...resumed.control, run: { runId: 'new-run' } }
  resumed.terminalPromptDelivery.run = { runId: 'new-run' }
  await act(async () => useAppStore.setState({ sessions: [resumed] }))
  expect(unread()).toBe('true')
})

it.each(['copy', 'retry'] as const)('keeps an Inputs %s failure in this mailbox and clears it on success', async (kind) => {
  const queued = { operationId: 'q-local', runId: 'run-agent-1', text: 'Keep this pending message', status: 'queued' as const }
  useAppStore.setState({ sessions: [composerSession()], agentSteerQueues: { 'agent-1': [queued] } })
  const action = kind === 'copy'
    ? vi.spyOn(api.ui, 'writeClipboardText').mockRejectedValueOnce(new Error('Clipboard unavailable')).mockResolvedValueOnce()
    : vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockRejectedValueOnce(new Error('Retry unavailable')).mockResolvedValueOnce('submitted')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await toggle('open')
  const clickAction = async () => {
    const label = kind === 'copy' ? '复制这条待发消息' : 'Send queued message'
    const button = [...mailbox().querySelectorAll<HTMLButtonElement>('.composer-outbox button')].find((item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label)
    expect(button).toBeDefined()
    await act(async () => button!.click())
  }
  await clickAction()
  expect(unread()).toBe('true')
  await folder('system'); await dom.click('.composer-notice .composer-mailbox__row')
  expect(mailbox().querySelector('.composer-notice')?.textContent).toContain('unavailable')
  expect(useAppStore.getState().error).toBeNull()
  expect(useAppStore.getState().agentSteerQueues['agent-1']).toEqual([queued])
  await folder('user'); await clickAction()
  await folder('system')
  expect(action).toHaveBeenCalledTimes(2)
  expect(mailbox().querySelectorAll('.composer-notice')).toHaveLength(0)
  expect(unread()).toBe('false')
})

it('clears only the original queued send failure, including when an older retry completes late', async () => {
  const queued = ['first', 'second'].map(operationId => ({
    operationId, runId: 'run-agent-1', text: operationId, status: 'queued' as const
  }))
  useAppStore.setState({ sessions: [composerSession()], agentSteerQueues: { 'agent-1': queued } })
  let finish!: () => void
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer')
    .mockRejectedValueOnce(new Error('First unavailable'))
    .mockResolvedValueOnce('submitted')
    .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve('submitted') }))
    .mockRejectedValueOnce(new Error('Second unavailable'))
    .mockResolvedValueOnce('submitted')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await toggle('open')
  const submit = async (id: string) => {
    await folder('user')
    const row = mailbox().querySelector(`li[data-operation-id="${id}"]`)
    const button = row?.querySelector<HTMLButtonElement>('[aria-label="Send queued message"]')
    expect(button).toBeTruthy()
    await act(async () => button!.click())
  }
  const expectFailure = async (text: string) => {
    await folder('system')
    await dom.click('.composer-notice .composer-mailbox__row')
    expect(mailbox().querySelector('.composer-notice')?.textContent).toContain(text)
  }
  await submit('first')
  await submit('second')
  await expectFailure('First unavailable')
  await submit('first')
  await submit('second')
  await act(async () => finish())
  await expectFailure('Second unavailable')
  await submit('second')
  await folder('system')
  expect(mailbox().querySelector('.composer-notice')).toBeNull()
  expect(send.mock.calls).toEqual(['first', 'second', 'first', 'second', 'second'].map(id => ['agent-1', id]))
})

function delivered(id: string, authorAgentSessionId?: string) {
  return { id: `prompt:${id}`, agentSessionId: 'agent-1', kind: 'user_message' as const,
    status: 'complete' as const, source: 'user' as const, title: 'Prompt', content: `Body ${id}`, createdAt: _reshape_fixtureEpoch(0, 0, 100), updatedAt: _reshape_fixtureEpoch(0, 0, 100),
    ...(authorAgentSessionId ? { authorAgentSessionId } : {}) }
}
it('separates actual incoming Agent messages, sent user history and system facts; reading survives restart', async () => {
  journal.set([journalMessage({ id: 'in', sender: 'reviewer', body: 'Body in' })])
  const items = [delivered('in', 'reviewer'), delivered('sent')]
  useAppStore.setState({ timelines: { 'agent-1': { agentSessionId: 'agent-1', revision: 2, items } },
    agentSteerQueues: { 'agent-1': [{ operationId: 'sent', runId: 'run-agent-1', text: 'Body sent', status: 'queued' }] } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  expect([...mailbox().querySelectorAll('[role="tab"]')].map((el) => el.getAttribute('aria-label'))).toEqual(['Inputs: 0 pending', 'Agent messages: 1 unread in loaded messages', 'Notices: 1 need attention', 'Received Agent messages', 'Sent Agent messages'])
  expect(mailbox().querySelector('button[aria-controls$="-collaboration"]')?.textContent?.trim()).toBe('Collaboration')
  expect(trigger().querySelector(':scope > span:not([class])')).toBeNull() // Durable sent item is never shown as pending again; unread is separate.
  await toggle('open')
  expect(mailbox().querySelector('[role="tablist"][aria-label="Agent message folders"] [aria-selected="true"]')?.textContent).toBe('Received')
  expect(mailbox().querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain('Body in')
  expect(mailbox().querySelector('[role="tabpanel"]:not([hidden])')?.textContent).not.toContain('screen confirmation')
  expect(unread()).toBe('true') // System was not read by opening Inbox.
  await folder('system')
  expect(unread()).toBe('false')
  const persisted = JSON.parse(JSON.stringify(useAppStore.persist.getOptions().partialize!(useAppStore.getState())))
  expect(persisted.noticeReadReceipts['mail:agent-1'][JSON.stringify(['local','in'])]).toBeTruthy()
  const delivery = sessionServiceNotices(session()).find(item => item.id === 'delivery')!
  expect(persisted.noticeReadReceipts['global:sessions'][delivery.readKey!]).toBe(serviceNoticeFingerprint(delivery))
  await dom.render(null)
  await act(async () => useAppStore.setState({ noticeReadReceipts: persisted.noticeReadReceipts }))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  expect(unread()).toBe('false')
  await toggle('open')
  expect(mailbox().querySelector('[aria-selected="true"]')?.getAttribute('aria-label')).toBe('Inputs: 0 pending')
  expect(mailbox().querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain('Body sent')
  expect(useAppStore.getState().timelines['agent-1']?.items).toEqual(items)
})
it('does not switch folders or consume new incoming messages while reading Inputs', async () => {
  useAppStore.setState({ sessions: [composerSession()], timelines: { 'agent-1': {
    agentSessionId: 'agent-1', revision: 1, items: [delivered('sent')] } } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await toggle('open')
  const arrival = journalMessage({ id: 'new', sender: 'other', body: 'Body new', sequence: 2 })
  journal.set([arrival]); await journal.changed(arrival)
  expect(mailbox().querySelector('[aria-selected="true"]')?.getAttribute('aria-label')).toBe('Inputs: 0 pending')
  await vi.waitFor(() => expect(unread()).toBe('true'))
  await toggle('closed')
  await toggle('open')
  expect(mailbox().querySelector('[role="tablist"][aria-label="Agent message folders"] [aria-selected="true"]')?.textContent).toBe('Received')
  expect(unread()).toBe('false')
  const receipt = useAppStore.getState().noticeReadReceipts['mail:agent-1']
  await dom.render(null)
  await act(async () => useAppStore.setState({ timelines: {} }))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  expect(useAppStore.getState().noticeReadReceipts['mail:agent-1']).toEqual(receipt)
})

it('keeps unconfirmed initial input visible and copyable without calling it Sent', async () => {
  useAppStore.setState({ sessions: [composerSession()], timelines: { 'agent-1': {
    agentSessionId: 'agent-1', revision: 1, items: [{ ...delivered('initial'), status: 'failed' }] } } })
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue()
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await toggle('open')
  const visible = mailbox().querySelector('[role="tabpanel"]:not([hidden])')!
  expect(visible.textContent).toContain('Body initial')
  expect(visible.textContent).toContain('Delivery not confirmed')
  expect(visible.querySelector('.composer-mailbox__messages strong')?.textContent).not.toBe('Sent')
  await dom.click('.composer-mailbox__messages button')
  await dom.click('.composer-mailbox__detail .log-turn__action')
  expect(copy).toHaveBeenCalledExactlyOnceWith('Body initial')
})

it('reads Automation on mailbox open and distinguishes pending, empty and failed sources', async () => {
  let resolveLoops!: (result: Awaited<ReturnType<typeof api.continuousProgress.list>>) => void
  let resolveSchedules!: (result: Awaited<ReturnType<typeof api.schedule.list>>) => void
  const list = vi.spyOn(api.continuousProgress, 'list').mockImplementation(() => new Promise(resolve => { resolveLoops = resolve }))
  const scheduled = vi.spyOn(api.schedule, 'list').mockImplementation(() => new Promise(resolve => { resolveSchedules = resolve }))
  const original = composerSession()
  useAppStore.setState({ sessions: [original], agentSteerQueues: { 'agent-1': [
    { operationId: 'manual', runId: 'run-agent-1', text: 'Manual pending', status: 'queued' }
  ] } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  expect(trigger().title).toContain('Automation: Checking…')
  expect(list).not.toHaveBeenCalled()
  expect(scheduled).not.toHaveBeenCalled()
  await toggle('open')
  const target = { hostId: original.hostId, agentSessionId: original.id, providerId: original.providerId, workspacePath: original.workspacePath }
  expect(list).toHaveBeenCalledExactlyOnceWith(target)
  expect(scheduled).toHaveBeenCalledExactlyOnceWith({ target })
  await act(async () => resolveLoops({ loops: [] }))
  expect(trigger().title).toContain('Automation: Checking…')
  expect(trigger().querySelector('.composer-mailbox__progress')).toBeNull()
  await act(async () => resolveSchedules({ schedules: [], executionScope: 'connected-host' }))
  expect(trigger().title).toContain('Automation: Not set up')
  expect(trigger().title).toContain('Inputs 1 pending')
  expect(mailbox().querySelector('[aria-selected="true"]')?.getAttribute('aria-label')).toBe('Inputs: 1 pending')
  await folder('progress')
  expect(mailbox().querySelector('[aria-label="Automation settings"]')?.hasAttribute('hidden')).toBe(false)
  expect(list).toHaveBeenCalledTimes(1)
  expect(scheduled).toHaveBeenCalledTimes(1)
  await toggle('closed')
  list.mockRejectedValueOnce(new Error('Original progress unavailable'))
  scheduled.mockResolvedValueOnce({ schedules: [], executionScope: 'connected-host' })
  await toggle('open')
  expect(trigger().title).toContain('Automation: Status unknown')
  expect(trigger().title).toContain('Inputs 1 pending')
})

it('scopes an original scheduled message save to its Session from the mailbox through reopening', async () => {
  const original = composerSession()
  const other = composerSession('agent-2')
  const target = { hostId: original.control.hostId, agentSessionId: original.control.agentSessionId,
    providerId: original.providerId, workspacePath: original.workspacePath }
  const key = 'schedule-create:' + JSON.stringify(target)
  const pending = { action: 'create' as const, params: { target, operationId: 'original-scheduled-save', everyMs: 1_200_000, prompt: 'Keep this request' } }
  const scheduled = { ...progressLoop(), ...target, everyMs: 60_000, loopId: 'other-saved-arrangement' }
  vi.mocked(api.schedule.list).mockImplementation(async query => ({
    executionScope: 'connected-host', schedules: query.target?.agentSessionId === target.agentSessionId ? [scheduled] : []
  }))
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  useAppStore.setState({ sessions: [original, other] })
  const previousDraft = useLauncherState.getState().drafts[key]
  useLauncherState.getState().setScheduleDraft(key, { pending })
  const create = vi.spyOn(api.schedule, 'create')
  try {
    await dom.render(<AgentSessionComposer sessionId={original.id} />)
    expect(trigger().title).toContain('Automation: Save unconfirmed')
    expect(trigger().querySelector('.composer-mailbox__progress')).toBeNull()
    expect(mailbox().querySelector('[data-automation-view="overview"]')).toBeNull()
    await toggle('open')
    expect(mailbox().querySelector('.composer-mailbox__automation-status')?.textContent).toBe('Save unconfirmed')
    await folder('progress')
    await vi.waitFor(() => expect(mailbox().querySelector('[data-schedule-id="other-saved-arrangement"]')).not.toBeNull())
    expect(mailbox().querySelector('[data-automation-view="overview"]')?.textContent).toContain('Scheduled message save unconfirmed')
    const review = [...mailbox().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Review original request')!
    await act(async () => review.click())
    const request = mailbox().querySelector('.calendar-schedules__original')
    expect(request?.textContent).toContain('Every 20 minutes')
    expect(request?.textContent).toContain(pending.params.prompt)
    await dom.click('[aria-label="Back to automations"]')

    await toggle('closed')
    await toggle('open')
    await folder('progress')
    expect(mailbox().querySelector('[data-automation-view="overview"]:not([hidden])')?.textContent).toContain('Scheduled message save unconfirmed')
    expect(trigger().title).toContain('Automation: Save unconfirmed')
    expect(create).not.toHaveBeenCalled()
    expect(dom.draft()).toBe('Keep my draft')

    await dom.render(<AgentSessionComposer sessionId={other.id} />)
    expect(trigger().title).not.toContain('Automation: Save unconfirmed')
    await toggle('open')
    await folder('progress')
    await vi.waitFor(() => expect(api.schedule.list).toHaveBeenCalledWith({ target: { ...target, agentSessionId: other.control.agentSessionId } }))
    expect(mailbox().querySelector('[data-automation-view="overview"]')?.textContent).not.toContain('Scheduled message save unconfirmed')
    expect(useLauncherState.getState().drafts[key]?.schedule?.pending).toEqual(pending)
  } finally {
    await act(async () => useLauncherState.setState(state => {
      const drafts = { ...state.drafts }
      if (previousDraft) drafts[key] = previousDraft
      else delete drafts[key]
      return { drafts }
    }))
  }
})

it('retains every progress field and unconfirmed composition through page, close and Composer mode changes with one observer', async () => {
  vi.useFakeTimers()
  const list = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  const scheduleList = vi.spyOn(api.schedule, 'list')
  const create = vi.spyOn(api.continuousProgress, 'create')
  const action = vi.spyOn(api.continuousProgress, 'action')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const mainDrafts = structuredClone(useAppStore.getState().agentComposerDrafts)
  const mainQueues = structuredClone(useAppStore.getState().agentSteerQueues)
  const control = mailbox().querySelector('.continuous-progress-control')!
  expect(control).not.toBeNull()
  expect(control.querySelector('.calendar-schedules')).toBeNull()
  expect(control.querySelector(progressFormSelector)).toBeNull()
  await toggle('open'); await folder('progress')
  expect(control.querySelector<HTMLElement>('.calendar-schedules')?.hidden).toBe(false)
  const form = await startProgressForm(control)
  await act(async () => form.querySelector<HTMLElement>('[aria-label="Optional task source"] summary')!.click())
  await act(async () => form.querySelector<HTMLInputElement>('[type="checkbox"]')!.click())
  const fields = [form.querySelector<HTMLInputElement>('[type="number"]')!,
    ...['Tracker root', 'Feature ID', 'Public Tracker script'].map(label => form.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!)]
  expect(fields).toHaveLength(4)
  const values = ['17', _hygiene_fixturePath("tracker"), 'f-private', _hygiene_fixturePath("reader.sh")]
  await act(async () => fields.forEach((field, index) => {
    expect(field).not.toBeNull()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, values[index])
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }))
  const textarea = form.querySelector<HTMLTextAreaElement>('textarea')!
  await act(async () => {
    textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '未确认续行候选')
    textarea.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '未确认续行候选' }))
    textarea.setSelectionRange(1, 4, 'forward')
  })
  const selection = [textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection]
  async function recordForm(stage: string, active = true) {
    const [loopObservers, scheduleObservers] = await observeAutomation(active)
    if (process.env.AGENTMUX_RETAINED_TAB_SAMPLES) appendFileSync(process.env.AGENTMUX_RETAINED_TAB_SAMPLES,
      JSON.stringify({ phase: 'progress-form-retained', stage,
        formSame: control.querySelector(progressFormSelector) === form, textareaSame: control.querySelector(progressFormSelector + ' textarea') === textarea,
        fieldValues: fields.map(field => field.value), prompt: textarea.value,
        selection: [textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection],
        loopLists: list.mock.calls.length, loopObservers,
        scheduleLists: scheduleList.mock.calls.length, scheduleObservers }) + '\n')
  }
  await folder('inbox'); await toggle('closed'); await toggle('open'); await folder('progress')
  await recordForm('page-close')
  expect(control.querySelector(progressFormSelector)).toBe(form)
  const replacement = session()
  replacement.control = { ...replacement.control, run: { runId: 'run-replacement' } }
  await act(async () => useAppStore.setState({ sessions: [replacement] }))
  await recordForm('same-target-run')
  expect(mailbox().querySelector(progressFormSelector)).toBe(form)
  await toggle('closed')
  await dom.render(<AgentSessionComposer sessionId="agent-1" visible={false} />)
  await recordForm('hidden', false)
  expect(mailbox().querySelector('.continuous-progress-control')).toBe(control)
  expect(control.querySelector<HTMLElement>('.calendar-schedules')?.hidden).toBe(true)
  expect(control.querySelector(progressFormSelector)).toBe(form)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await toggle('open'); await folder('progress')
  for (let index = 0; index < 3; index++) await dom.click('.composer-tool--mode')
  await recordForm('complete')
  expect(control.querySelector<HTMLElement>('.calendar-schedules')?.hidden).toBe(false)
  expect(mailbox().querySelector(progressFormSelector)).toBe(form)
  expect(form.querySelector('textarea')).toBe(textarea)
  expect(textarea.value).toBe('未确认续行候选')
  expect([textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection]).toEqual(selection)
  expect(fields.map(field => field.value)).toEqual(values)
  expect(form.querySelector<HTMLInputElement>('[type="checkbox"]')!.checked).toBe(true)
  // Initial open, two explicit reopens and three visible timer ticks.
  expect(list).toHaveBeenCalledTimes(6)
  expect(scheduleList).toHaveBeenCalledTimes(6)
  const target = { hostId: replacement.control.hostId, agentSessionId: replacement.control.agentSessionId,
    providerId: replacement.providerId, workspacePath: replacement.workspacePath }
  for (const call of list.mock.calls) expect(call).toEqual([target])
  for (const call of scheduleList.mock.calls) expect(call).toEqual([{ target }])
  expect(create).not.toHaveBeenCalled()
  expect(action).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts).toEqual(mainDrafts)
  expect(useAppStore.getState().agentSteerQueues).toEqual(mainQueues)
})


it.each([
  ['waiting', promptCarrierWaiting, '已保存 · 等待确认'],
  ['unknown', promptCarrierUnknown, '发送结果待核实']
] as const)('uses the original receipt for a healthy Run queue notice %s', (_status, receipt, title) => {
  const current = session(), runId = current.control.run.runId, operationId = 'original-input'
  const result = sessionServiceNotices(current, [{ operationId, runId, text: 'private', status: 'deferred',
    promptCondition: null, inputReceipt: receipt(current.id, runId, operationId) }]).find(entry => entry.id === 'queue')
  expect(result?.notice.notice.step).toBe(title)
  expect(result?.notice.notice.mode).not.toContain('Run is unavailable')
  expect(result?.notice.notice.restore).not.toContain('send, copy or edit')
})

it('opens the exact original terminal input and clears its warning on native adoption or a different delivery', async () => {
  const { control, terminalPromptDelivery } = session()
  const system = { scope: control.agentSessionId, available: true, notices: [], unread: [], acknowledge: vi.fn() }
  const text = 'Same original body'
  const original = promptCarrierTerminal(control.agentSessionId, 'before-resume', 'logical', text)
  const deliveryKey = { ...original.key, expectedRun: control.run, attemptId: 'second-attempt' }
  const receipt = { ...original, control: { ...original.control, deliveryKey } }
  const delivery = { ...terminalPromptDelivery, submissionId: 'second-attempt' }
  const row = { id: 'logical', text, archived: true as const, confirmed: true, status: 'deferred' as const, deliverable: false,
    inputReceipt: receipt, inputOrigin: { hostId: control.hostId, key: receipt.key } }
  const render = (notice = delivery, state: 'hot' | 'archived' | 'accepted' = 'hot') => dom.render(
    <SessionMailbox system={system} control={control} unverifiedDelivery={notice} queued={state === 'archived' ? [] : [{ ...row, ...(state === 'accepted' ? { nativeAdmitted: true as const } : {}) }]}>
      {(tools, pending, ref) => <div ref={ref}>{tools}{pending}</div>}
    </SessionMailbox>)
  const warning = () => document.querySelector<HTMLElement>('.composer-feedback[role="status"]')
  await render({ ...delivery, run: { runId: 'other' } })
  expect(warning()).toBeNull()
  await render({ ...delivery, submissionId: 'logical' })
  expect(warning()).toBeNull()
  await render()
  expect(warning()?.textContent).toContain('查看原消息')
  expect(trigger().title).toContain('Inputs 0 pending')
  await render(delivery, 'archived')
  expect(warning()?.textContent).toContain('查看原消息')
  const popover = popoverMethods()
  await act(async () => warning()!.querySelector('button')!.click())
  expect(popover.show).toHaveBeenCalledOnce()
  expect(mailbox().querySelector('[data-record-key="queue:logical"]')?.textContent).toContain(text)
  await act(async () => popover.hide())
  await render(delivery, 'accepted')
  expect(warning()).toBeNull()
})
