// @vitest-environment happy-dom
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import './helpers/mailbox-note-execution-fence'
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { parseAgentInputMailboxPage } from '@agentmux/core/agent-input-mailbox'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { mailboxJournal, journalMessage } from './helpers/mailbox-journal-fixture'
import { inputPage, visualInputPage, historyPage, journalBody, journalWire, secondJournalBody, capturedBody, nativeBody } from '../scripts/fixtures/message-tool-workspace/data'

// The production Composer, mailbox, both query hooks, shared records and store remain real.
// Only their original Desktop API ports receive bounded fixture records.
const dom = composerDOM(), session = composerSession()
let journal: ReturnType<typeof mailboxJournal>
const panel = () => dom.container.querySelector<HTMLElement>('.composer-mailbox')!
const content = () => panel().querySelector<HTMLElement>('.composer-mailbox__content')!
const rows = () => [...panel().querySelectorAll<HTMLButtonElement>('[role="tabpanel"]:not([hidden]) button[data-record-key]')]
const query = () => panel().querySelector<HTMLInputElement>('input[type="search"]')!
const flush = async () => { await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }) }
async function click(node: Element | null | undefined) {
  if (!(node instanceof HTMLElement)) throw new Error('Expected the original interactive element to be available')
  await act(async () => node.click()); await flush()
}
async function type(node: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function search(value: string) {
  await type(query(), value)
  await act(async () => query().closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await flush()
}
async function open() {
  await dom.render(<AgentSessionComposer sessionId={session.id} />)
  const event = new Event('toggle'); Object.defineProperty(event, 'newState', { value: 'open' })
  await act(async () => panel().dispatchEvent(event))
  await flush()
  await click(panel().querySelector('[id$="-user-tab"]'))
}
beforeEach(() => {
  journal = mailboxJournal()
  vi.spyOn(api.sessions, 'inputMailbox').mockImplementation(async () => inputPage(session.id, session.control.run))
  vi.spyOn(api.sessions, 'readHistory').mockImplementation(async (reference, input) => historyPage(reference.hostId, reference.agentSessionId, input.source, input.query))
  vi.spyOn(api.sessions, 'historyPage').mockResolvedValue({ agentSessionId: session.id,
    source: { providerId: 'codex', nativeSessionId: 'workspace-native' }, items: [], nextCursor: null })
  vi.spyOn(api.sessions, 'observeHistory').mockResolvedValue({ source: { providerId: 'codex', nativeSessionId: 'workspace-native' }, dispose() {} })
  vi.spyOn(api.sessions, 'messageEvents').mockImplementation(async (reference, query) => notificationEvents(reference, query))
  vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValue(new Error('Reading must not dispatch input'))
  vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue([])
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  useAppStore.setState({ timelines: {}, noticeReadReceipts: {}, agentComposerHistory: {}, agentSteerQueues: {},
    agentComposerDrafts: { [session.id]: 'Keep my draft' }, agentSteerInFlight: {}, mailboxNotificationIntents: {}, mailboxNotificationFeedback: {}, mailboxNotificationHistory: {} })
})

it('validates the native scene through the original Core mailbox codec, including its launch receipt', () => {
  const page = visualInputPage(session.id, session.control.run), request = { agentSessionId: session.id, maxBytes: page.budgetBytes }
  expect(parseAgentInputMailboxPage(page, request)).toEqual(page)
  const invalid = structuredClone(page), launch = invalid.items.find(entry => entry.kind === 'item' && entry.item.kind === 'submission')
  if (launch?.kind !== 'item' || launch.item.kind !== 'submission' || !launch.item.record?.launch) throw new Error('The scene requires its original launch record')
  expect(launch.item.record.launch.message.userContent).toBe(secondJournalBody)
  delete launch.item.record.launch.receipt
  expect(() => parseAgentInputMailboxPage(invalid, request)).toThrow('Invalid original continuity launch input')
})

it.each([['Mac', { metaKey: true }, { ctrlKey: true }], ['Windows', { ctrlKey: true }, { metaKey: true }]])(
  'opens the exact draft link after an explicit gesture on %s',
  async (platform, modifier, otherModifier) => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(platform)
    const openExternal = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
    const url = 'https://example.test/notes?view=exact#week'
    const draft = `阅读 ${url}，继续编辑 [Open **this**](http://other.test/result)。\n\n\`https://literal.test/\` [unsafe](javascript:alert%281%29)`
    useAppStore.setState({ agentComposerDrafts: { [session.id]: draft } })
    await dom.render(<AgentSessionComposer sessionId={session.id} />)
    const link = [...dom.container.querySelectorAll<HTMLElement>('[role="textbox"] [data-composer-link]')]
    const bare = link.find(element => element.textContent === url)!
    const authored = link.find(element => element.textContent === '**this**')!
    const unsafe = link.find(element => element.textContent?.startsWith('[unsafe]'))!
    const literal = dom.container.querySelector<HTMLElement>('[role="textbox"] [data-markdown-token="code"]')!
    const field = bare.closest('[role="textbox"]') as HTMLElement & {
      editor: { commands: { setTextSelection(range: { from: number; to: number }): boolean } }
    }
    async function gesture(target: HTMLElement, init: MouseEventInit = {}, afterPress?: () => void, releaseX = 0) {
      const mouse = { bubbles: true, cancelable: true, ...init }
      const event = new MouseEvent('click', { ...mouse, clientX: releaseX })
      await act(async () => {
        target.dispatchEvent(new MouseEvent('mousedown', mouse))
        afterPress?.()
        target.dispatchEvent(event)
      })
      return event.defaultPrevented
    }
    expect(await gesture(bare)).toBe(false)
    expect(await gesture(bare, otherModifier)).toBe(false)
    expect(await gesture(literal, modifier)).toBe(false)
    expect(await gesture(unsafe, modifier)).toBe(false)
    const selectWord = () => { field.editor.commands.setTextSelection({ from: 1, to: 4 }) }
    expect(await gesture(bare, modifier, selectWord, 12)).toBe(false)
    await act(async () => { field.editor.commands.setTextSelection({ from: 1, to: 1 }) })
    expect(openExternal).not.toHaveBeenCalled()
    expect(await gesture(bare, modifier, selectWord)).toBe(true)
    expect(await gesture(authored, modifier)).toBe(true)
    expect(openExternal.mock.calls).toEqual([[url], ['http://other.test/result']])
    expect(dom.draft()).toBe(draft)
    expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  }
)

it('searches loaded journal and original history together, clears the same query and preserves the draft', async () => {
  await open()
  expect(rows(), panel().textContent ?? '').toHaveLength(4)
  expect(rows().map(row => row.textContent).join(' ')).toContain(secondJournalBody)
  await search('Mercury')
  expect(rows()).toHaveLength(2)
  expect(rows().every(row => row.textContent?.includes('Mercury'))).toBe(true)
  expect(rows().map(row => row.textContent).join(' ')).not.toContain(nativeBody)
  expect(query().value).toBe('Mercury')
  expect(panel().querySelectorAll('.input-history__search')).toHaveLength(1)
  expect(panel().querySelectorAll('[aria-label="Refresh inputs"]')).toHaveLength(1)
  expect(panel().textContent).toContain('earlier coverage unconfirmed')
  await search('')
  expect(rows()).toHaveLength(4)
  expect(dom.draft()).toBe('Keep my draft')
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('refreshes both original readers with the current query and retains known records when one source fails', async () => {
  await open(); await search('Mercury')
  const journalReads = vi.mocked(api.sessions.inputMailbox).mock.calls.length
  const historyReads = vi.mocked(api.sessions.readHistory).mock.calls.length
  vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    if (input.source === 'native') throw new Error('Native source temporarily unavailable')
    return historyPage(reference.hostId, reference.agentSessionId, input.source, input.query)
  })
  await click(panel().querySelector('[aria-label="Refresh inputs"]'))
  expect(api.sessions.inputMailbox).toHaveBeenCalledTimes(journalReads + 1)
  expect(api.sessions.readHistory).toHaveBeenCalledTimes(historyReads + 2)
  expect(vi.mocked(api.sessions.readHistory).mock.calls.slice(-2).map(([, input]) => input.query)).toEqual(['Mercury', 'Mercury'])
  expect(query().value).toBe('Mercury')
  expect(rows()).toHaveLength(2)
  expect(panel().textContent).toContain('Native source temporarily unavailable')
  expect(panel().textContent).not.toContain('Available history checked for this read.')
  expect(dom.draft()).toBe('Keep my draft')
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('uses one complete detail and Back flow for journal and history, preserving source, copy, query, scroll and focus', async () => {
  await open(); await search('Mercury')
  for (const [prefix, original, copied] of [['Mercury · 核对', journalBody, journalWire], ['Mercury · 对照', capturedBody, capturedBody]]) {
    const row = rows().find(node => node.textContent?.includes(prefix))!
    const key = row.dataset.recordKey
    content().scrollTop = 31
    await act(async () => row.focus()); await click(row)
    expect(panel().querySelectorAll('.log-turn__body')).toHaveLength(1)
    expect(panel().querySelector('.log-turn__body')?.textContent?.replace(/\s/g, '')).toContain(original.replace(/\s/g, ''))
    expect(panel().querySelectorAll('.composer-mailbox__row')).toHaveLength(0)
    const back = panel().querySelector<HTMLButtonElement>('.composer-mailbox__back button')!
    expect(back).not.toBeNull(); expect(document.activeElement).toBe(back)
    await click(panel().querySelector('[aria-label="Copy message"]'))
    expect(api.ui.writeClipboardText).toHaveBeenLastCalledWith(copied)
    await click(back)
    expect(query().value).toBe('Mercury')
    expect(content().scrollTop).toBe(31)
    expect((document.activeElement as HTMLElement).dataset.recordKey).toBe(key)
  }
  expect(dom.draft()).toBe('Keep my draft')
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('keeps unconfirmed records readable with unknown author and original identity', async () => {
  await open()
  const row = rows().find(node => node.textContent?.includes('Mercury · 核对'))!
  expect(row.textContent).toContain('Author unknown')
  await click(row)
  expect(panel().querySelector('.log-turn')?.getAttribute('data-speaker-role')).toBe('unknown')
  expect(panel().querySelector('.log-turn__body')?.textContent).toContain('原文末尾仍然可读。')
  await click(panel().querySelector('[aria-label="Message details"]'))
  expect(panel().querySelector('.conversation-input-details__body code')?.textContent).toBe('journal-0')
  expect(panel().querySelector('.message-delivery-disclosure > summary')?.textContent).toContain('本次读取未确认')
  expect(panel().querySelector<HTMLDetailsElement>('.message-delivery-disclosure')?.open).toBe(false)
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('edits one retained pending input without dispatching, replacing the composer draft or moving its identity', async () => {
  useAppStore.setState({ agentSteerQueues: { [session.id]: [{ operationId: 'retained-edit', runId: session.control.run.runId,
    text: 'Original pending text', status: 'queued', promptCondition: null, enqueuedAt: 1 },
  { operationId: 'retained-next', runId: session.control.run.runId, text: 'Next pending text', status: 'queued', promptCondition: null, enqueuedAt: 2 }] } })
  await open()
  const edit = panel().querySelector<HTMLButtonElement>('[data-operation-id="retained-edit"] [aria-label="编辑这条待发消息"]')!
  expect(edit.disabled).toBe(false); await click(edit)
  const editor = panel().querySelector<HTMLTextAreaElement>('[aria-label="编辑待发消息"]')!
  await type(editor, 'Edited original pending text')
  await click(panel().querySelector('[aria-label="保存待发消息"]'))
  const queue = useAppStore.getState().agentSteerQueues[session.id]!
  expect(queue.map(item => item.operationId)).toEqual(['retained-edit', 'retained-next'])
  expect(queue[0]).toMatchObject({ text: 'Edited original pending text', runId: session.control.run.runId, enqueuedAt: 1, promptCondition: null })
  expect(dom.draft()).toBe('Keep my draft')
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('retains an earlier loaded history record across head refresh and same-scope reopen', async () => {
  vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    const page = historyPage(reference.hostId, reference.agentSessionId, input.source, input.query)
    if (input.source !== 'captured') return page
    return input.cursor ? { ...page, userMessages: page.userMessages!.map(message => ({ ...message,
      id: 'captured:earlier-record', content: 'Mercury · Earlier already-read input', contentParts: [{ kind: 'text', text: 'Mercury · Earlier already-read input' }],
      source: { kind: 'captured', submissionId: 'earlier-record' } })) }
      : { ...page, nextCursor: 'earlier-window', scan: { examined: 1, complete: false } }
  })
  await open(); await search('Mercury')
  const earlier = [...panel().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '继续查找发送记录')
  await click(earlier)
  expect(rows()).toHaveLength(3)
  expect(rows().map(row => row.textContent).join(' ')).toContain('Earlier already-read input')
  await click(panel().querySelector('[aria-label="Refresh inputs"]'))
  expect(rows()).toHaveLength(3)
  const toggle = async (state: string) => { const event = new Event('toggle'); Object.defineProperty(event, 'newState', { value: state }); await act(async () => panel().dispatchEvent(event)); await flush() }
  await toggle('closed'); await toggle('open'); await click(panel().querySelector('[id$="-user-tab"]'))
  expect(query().value).toBe('Mercury')
  expect(rows().map(row => row.textContent).join(' ')).toContain('Earlier already-read input')
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('keeps journal detail selected while editing its original local pending item', async () => {
  useAppStore.setState({ agentSteerQueues: { [session.id]: [{ operationId: 'journal-0', runId: session.control.run.runId,
    text: journalBody, status: 'queued', promptCondition: null, enqueuedAt: 1,
    directInputControl: session.control, directInputBinding: { expectedRun: session.control.run, admissionIntent: { kind: 'manual-actor' } } }] } })
  await open(); await click(rows().find(row => row.textContent?.includes('Mercury · 核对')))
  const detailKey = panel().querySelector<HTMLElement>('.composer-mailbox__detail[data-record-key]')!.dataset.recordKey
  expect([...panel().querySelectorAll('summary')].map(node => node.textContent)).not.toContain('此设备的保留操作')
  const local = panel().querySelector<HTMLElement>('[data-local-retained-actions]')!
  expect(local).not.toBeNull()
  await click(local.querySelector('[aria-label="编辑这条待发消息"]'))
  const editor = panel().querySelector<HTMLTextAreaElement>('[aria-label="编辑待发消息"]')!
  expect(editor).not.toBeNull()
  await type(editor, 'Retained journal edit')
  await click(panel().querySelector('[aria-label="保存待发消息"]'))
  expect(panel().querySelector<HTMLElement>('.composer-mailbox__detail[data-record-key]')!.dataset.recordKey).toBe(detailKey)
  expect(useAppStore.getState().agentSteerQueues[session.id]![0]).toMatchObject({ operationId: 'journal-0', text: 'Retained journal edit' })
  expect(dom.draft()).toBe('Keep my draft')
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('keeps the three message paths distinct from Automation and retains its unsaved form on return', async () => {
  const progressRead = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue([])
  const create = vi.spyOn(api.continuousProgress, 'create'), action = vi.spyOn(api.continuousProgress, 'action')
  vi.spyOn(api.schedule, 'list').mockRejectedValue(new Error('Calendar source unavailable'))
  await open()
  const labels = () => [...panel().querySelectorAll('.composer-mailbox__folder-label')].map(node => node.textContent)
  expect(labels()).toEqual(['Inputs', 'Agent messages', 'Notices'])
  await click(panel().querySelector('[id$="-agents-tab"]'))
  expect(labels()).toEqual(['Inputs', 'Agent messages', 'Notices'])
  expect([...panel().querySelectorAll('.composer-mailbox__directions [role="tab"]')].map(item => item.textContent)).toEqual(['Received', 'Sent'])
  await click(panel().querySelector('button[aria-controls$="-collaboration"]'))
  expect(panel().querySelector<HTMLElement>('[role="region"][aria-label="Collaboration"]')?.hidden).toBe(false)
  expect(panel().querySelector('[role="tablist"]')).toBeNull()
  await click(panel().querySelector('[aria-label="Back to Agent messages"]'))
  await click(panel().querySelector('[id$="-outbox-tab"]'))
  expect(panel().querySelector('[aria-label="Automation"] [data-semantic-icon="object.automation"]')?.getAttribute('data-semantic-icon')).toBe('object.automation')
  await click(panel().querySelector('[aria-label="Automation"]'))
  expect(panel().querySelector('[role="tablist"]')).toBeNull()
  expect(panel().textContent).not.toContain('Personal calendar')
  expect(panel().textContent).toContain('Calendar source unavailable')
  expect(panel().textContent).toContain('Retry arrangements')
  expect(panel().textContent).not.toContain('Reading arrangements…')
  await click(panel().querySelector('.calendar-schedules__heading button'))
  await click(panel().querySelector('input[type="radio"][value="progress"]'))
  const interval = panel().querySelector<HTMLInputElement>('[aria-label="Continuous progress setup"] input[type="number"]')!
  await type(interval, '23')
  const count = progressRead.mock.calls.length
  await click(panel().querySelector('[aria-label="Back to messages"]'))
  expect(panel().querySelector('[id$="-outbox-tab"]')?.getAttribute('aria-selected')).toBe('true')
  await click(panel().querySelector('[id$="-user-tab"]'))
  await click(panel().querySelector('[aria-label="Automation"]'))
  expect(panel().querySelector('[aria-label="Continuous progress setup"] input[type="number"]')).toBe(interval)
  expect(interval.value).toBe('23')
  expect(progressRead).toHaveBeenCalledTimes(count)
  expect(create).not.toHaveBeenCalled(); expect(action).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('Keep my draft')
})

it('keeps the static Automation object distinct from its observed progress status', async () => {
  const progressRead = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue([])
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  await open()
  const entry = panel().querySelector<HTMLButtonElement>('[aria-label="Automation"]')!
  const icon = entry.querySelector('svg')!
  expect(icon.getAttribute('data-semantic-icon')).toBe('object.automation')
  expect(icon.getAttribute('width')).toBe('14'); expect(icon.getAttribute('height')).toBe('14')
  expect(icon.getAttribute('aria-hidden')).toBe('true'); expect(entry.querySelector('[data-icon-animation]')).toBeNull()
  const status = document.getElementById(entry.getAttribute('aria-describedby')!)!
  expect(status.textContent).toBe('Not set up')
  for (const [state, label] of [['active', 'Running'], ['paused', 'Paused'], ['unconfirmed', 'Status unknown']] as const) {
    progressRead.mockResolvedValue([{ loopId: 'observed-loop', hostId: session.hostId, agentSessionId: session.id,
      providerId: session.providerId, workspacePath: session.workspacePath, intervalMs: 60_000, prompt: 'Keep the original task.', nextCheckAt: 60_000,
      status: state === 'active' ? 'active' : 'paused', ...(state === 'unconfirmed' ? { lastOutcome: 'unknown' as const } : {}) }])
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    await flush()
    expect(entry.querySelector('svg')).toBe(icon)
    expect(status.textContent).toBe(label); expect(status.getAttribute('data-status')).toBe(state)
    const trigger = dom.container.querySelector('.composer__mailbox')!
    expect(trigger.getAttribute('aria-label')).toContain('Automation: ' + label)
    expect(trigger.querySelector('.composer-mailbox__progress')).toBeNull()
  }
  expect(dom.draft()).toBe('Keep my draft'); expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('stops the calendar display clock when Automation is hidden while retaining both unsaved forms', async () => {
  const started = vi.spyOn(globalThis, 'setInterval'), cleared = vi.spyOn(globalThis, 'clearInterval')
  const displayClocks = () => started.mock.calls.flatMap(([, delay], index) => delay === 1000 ? [started.mock.results[index]!.value] : [])
  const activeClocks = () => displayClocks().filter(timer => !cleared.mock.calls.some(([stopped]) => stopped === timer))
  const scheduleRead = vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const create = vi.spyOn(api.schedule, 'create'), startProgress = vi.spyOn(api.continuousProgress, 'create')
  await open()
  expect(activeClocks()).toHaveLength(0)
  await click(panel().querySelector('[aria-label="Automation"]'))
  expect(activeClocks()).toHaveLength(1)
  const firstClock = activeClocks()[0], initialReads = scheduleRead.mock.calls.length
  expect(initialReads).toBeGreaterThan(0)
  await click(panel().querySelector('.calendar-schedules__heading button'))
  const message = panel().querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!
  await type(message, 'Retain this unsaved calendar message')
  const progress = panel().querySelector<HTMLInputElement>('input[type="radio"][value="progress"]')!
  await click(progress)
  const interval = panel().querySelector<HTMLInputElement>('[aria-label="Continuous progress setup"] input[type="number"]')!
  await type(interval, '23')
  const retained = () => {
    expect(panel().querySelector('[aria-label="Continuous progress setup"] input[type="number"]')).toBe(interval)
    expect(panel().querySelector('[aria-label="Arranged message"]')).toBe(message)
    expect(interval.value).toBe('23'); expect(message.value).toBe('Retain this unsaved calendar message')
    expect(progress.checked).toBe(true)
  }
  await click(panel().querySelector('[aria-label="Back to messages"]'))
  expect(cleared).toHaveBeenCalledWith(firstClock)
  expect(activeClocks()).toHaveLength(0); retained()
  await click(panel().querySelector('[aria-label="Automation"]'))
  expect(activeClocks()).toHaveLength(1); retained()
  expect(scheduleRead).toHaveBeenCalledTimes(initialReads)
  const reopenedClock = activeClocks()[0]
  const toggle = async (state: string) => {
    await act(async () => {
      for (const type of ['beforetoggle', 'toggle']) {
        const event = new Event(type)
        Object.defineProperty(event, 'newState', { value: state })
        panel().dispatchEvent(event)
      }
    })
    await flush()
  }
  await toggle('closed')
  expect(cleared).toHaveBeenCalledWith(reopenedClock)
  expect(activeClocks()).toHaveLength(0); retained()
  await toggle('open')
  expect(activeClocks()).toHaveLength(0)
  await click(panel().querySelector('[aria-label="Automation"]'))
  expect(activeClocks()).toHaveLength(1); retained()
  expect(scheduleRead).toHaveBeenCalledTimes(initialReads + 1)
  expect(create).not.toHaveBeenCalled(); expect(startProgress).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('Keep my draft')
})

it('lets IME own Escape and returns ordinary mailbox Escape to its original trigger', async () => {
  const hide = vi.fn(function (this: HTMLElement) { const event = new Event('toggle'); Object.defineProperty(event, 'newState', { value: 'closed' }); this.dispatchEvent(event) })
  Object.defineProperty(HTMLElement.prototype, 'hidePopover', { configurable: true, value: hide })
  await open()
  hide.mockClear()
  await act(async () => query().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })))
  expect(hide).not.toHaveBeenCalled()
  expect(panel().dataset.state).toBe('open')
  await act(async () => query().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(hide).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(dom.container.querySelector('.composer__mailbox'))
  expect(dom.draft()).toBe('Keep my draft')
})

it('returns from Automation to the original journal detail and reading position with a usable focus path', async () => {
  await open(); await click(rows().find(row => row.textContent?.includes('Mercury · 核对')))
  const key = panel().querySelector<HTMLElement>('.composer-mailbox__detail[data-record-key]')!.dataset.recordKey
  content().scrollTop = 47
  const entry = panel().querySelector<HTMLButtonElement>('[aria-label="Automation"]')!
  await act(async () => entry.focus()); await click(entry)
  const back = panel().querySelector<HTMLButtonElement>('[aria-label="Back to messages"]')!
  expect(document.activeElement).toBe(back)
  await click(back)
  expect(panel().querySelector<HTMLElement>('.composer-mailbox__detail[data-record-key]')?.dataset.recordKey).toBe(key)
  expect(panel().querySelector('.log-turn__body')?.textContent).toContain('原文末尾仍然可读。')
  expect(content().scrollTop).toBe(47)
  expect(document.activeElement).toBe(panel().querySelector('[aria-label="Automation"]'))
  expect(dom.draft()).toBe('Keep my draft')
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('filters queued rows without changing the original neighbors or movement eligibility', async () => {
  const queue = ['Hidden predecessor', 'Mercury matching pending', 'Hidden successor'].map((text, index) => ({
    operationId: 'ordered-' + index, text, runId: session.control.run.runId, status: 'queued' as const, promptCondition: null, enqueuedAt: index + 1 }))
  useAppStore.setState({ agentSteerQueues: { [session.id]: queue }, agentSteerInFlight: { [session.id]: 'ordered-0' }, agentSteerInFlightPhase: { [session.id]: 'preparing' } })
  await open(); await search('Mercury'); await click(rows().find(row => row.dataset.recordKey === 'queue:ordered-1'))
  const original = () => panel().querySelector<HTMLElement>('[data-operation-id="ordered-1"]')!
  const up = () => original().querySelector<HTMLButtonElement>('[aria-label="Move up"]')!
  const down = () => original().querySelector<HTMLButtonElement>('[aria-label="Move down"]')!
  expect(panel().querySelector('[data-operation-id="ordered-0"]')).toBeNull()
  expect(up().disabled).toBe(true)
  expect(down().disabled).toBe(false)
  expect(down().title).toContain('unfiltered queue')
  await act(async () => useAppStore.setState({ agentSteerInFlight: {}, agentSteerInFlightPhase: {} }))
  expect(up().disabled).toBe(false)
  await click(down())
  expect(useAppStore.getState().agentSteerQueues[session.id]!.map(item => item.operationId)).toEqual(['ordered-0', 'ordered-2', 'ordered-1'])
  expect(dom.draft()).toBe('Keep my draft')
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

function notificationOriginal() {
  return { ...journalMessage({ id: 'manual-original', body: 'Original author text remains unchanged', recipient: session.id }),
    deliveryMode: 'reference' as const, notification: { state: 'unconfirmed' as const, notificationId: 'old-automatic-unknown' },
    envelope: { ...journalMessage({ id: 'manual-original', body: 'Original author text remains unchanged', recipient: session.id }).envelope,
      recipientRunId: session.control.run.runId } }
}
const notificationKey = (operationId: string) => ({ kind: 'prompt' as const, agentSessionId: session.id, expectedRun: session.control.run, submissionId: operationId })
function notificationReceipt(operationId: string, state: 'submitted' | 'unconfirmed' | 'not-applied' = 'submitted', run = session.control.run) {
  return { hostId: 'local', notification: { notificationId: operationId, key: { ...notificationKey(operationId), expectedRun: run }, messageIds: ['manual-original'],
    wire: 'Original Core reference notice', condition: { expectedRun: run, afterSubmissionId: null }, mode: 'steer' as const, state }, input: null, inputOrigin: null }
}
async function received(original = notificationOriginal()) {
  journal.set([original])
  await open(); await click(panel().querySelector('[id$="-agents-tab"]')); await click(panel().querySelector('[id$="-inbox-tab"]'))
}

it('manually notifies the original MID through the production Composer and keeps the action across list/detail and folder changes', async () => {
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockImplementation(async (_reference, _messageId, operationId) => notificationReceipt(operationId))
  await received()
  const original = notificationOriginal()
  expect(panel().textContent).toContain('Notification unconfirmed')
  await click(panel().querySelector('[data-mailbox-notification-action="notify"]'))
  expect(notify).toHaveBeenCalledTimes(1)
  const [reference, mid, operation] = notify.mock.calls[0]!
  expect(reference).toEqual({ hostId: 'local', agentSessionId: session.id }); expect(mid).toBe(original.envelope.messageId)
  expect(operation).toBeTruthy(); expect(operation).not.toBe(original.notification.notificationId)
  expect(panel().textContent).toContain('This notification: submitted'); expect(panel().textContent).toContain('Other notification unconfirmed'); expect(panel().textContent).not.toContain('Agent has read')
  await click(panel().querySelector('[data-record-key="a2a:manual-original"]'))
  expect(panel().querySelector('.log-turn__body')?.textContent).toContain(original.envelope.body)
  expect(panel().querySelector('[data-notification-operation]')?.getAttribute('data-notification-operation')).toBe(operation)
  await click(panel().querySelector('[id$="-user-tab"]')); await click(panel().querySelector('[id$="-agents-tab"]'))
  expect(panel().querySelector('[data-notification-operation]')?.getAttribute('data-notification-operation')).toBe(operation)
  await click(panel().querySelector('[data-mailbox-notification-action="notify"]'))
  expect(notify).toHaveBeenCalledTimes(2); expect(notify.mock.calls[1]![2]).not.toBe(operation)
  expect(dom.draft()).toBe('Keep my draft'); expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  expect(api.ui.writeClipboardText).not.toHaveBeenCalled()
})

it('keeps the original uncertain action and refreshes only its exact input receipt without replay', async () => {
  let resolve!: (value: ReturnType<typeof notificationReceipt>) => void
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockImplementation(() => new Promise(done => { resolve = done }))
  const inspect = vi.spyOn(api.sessions, 'inspectMessageNotification').mockImplementation(async (_reference, _mid, operation) => notificationReceipt(operation))
  await received(); await click(panel().querySelector('[data-mailbox-notification-action="notify"]'))
  const operation = notify.mock.calls[0]![2]
  expect(panel().querySelector<HTMLButtonElement>('[data-mailbox-notification-action="notify"]')?.getAttribute('aria-disabled')).toBe('true')
  await click(panel().querySelector('[data-mailbox-notification-action="notify"]')); expect(notify).toHaveBeenCalledTimes(1)
  await act(async () => resolve(notificationReceipt(operation, 'unconfirmed')))
  await click(panel().querySelector('[aria-label="Refresh receipt"]'))
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', agentSessionId: session.id }, 'manual-original', operation)
  expect(notify).toHaveBeenCalledTimes(1); expect(panel().textContent).toContain('This notification: submitted')
  expect(panel().querySelector('[data-notification-operation]')?.getAttribute('data-notification-operation')).toBe(operation)
})

it('retains a lost notification response and refuses a receipt from another input producer', async () => {
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockRejectedValue(new Error('Original Host response lost'))
  const inspect = vi.spyOn(api.sessions, 'inspectMessageNotification').mockRejectedValue(new Error('Core rejected an unrelated original input producer'))
  await received(); await click(panel().querySelector('[data-mailbox-notification-action="notify"]'))
  const operation = notify.mock.calls[0]![2]
  expect(panel().textContent).toContain('Original Host response lost')
  await click(panel().querySelector('[aria-label="Refresh receipt"]'))
  expect(inspect).toHaveBeenCalledTimes(1); expect(notify).toHaveBeenCalledTimes(1)
  expect(panel().textContent).toContain('This notification: unconfirmed'); expect(panel().textContent).not.toContain('This notification: submitted')
  expect(panel().querySelector('[data-notification-operation]')?.getAttribute('data-notification-operation')).toBe(operation)
  expect(dom.draft()).toBe('Keep my draft')
})

it.each(['host', 'message', 'operation', 'recipient-run', 'recipient-session'] as const)('keeps notification unknown when its returned %s is from another original action', async mismatch => {
  vi.spyOn(api.sessions, 'notifyMessage').mockImplementation(async (_reference, _mid, operationId) => {
    const receipt = notificationReceipt(operationId)
    if (mismatch === 'host') receipt.hostId = 'another-host'
    if (mismatch === 'message') receipt.notification.messageIds = ['another-mid']
    if (mismatch === 'operation') receipt.notification.notificationId = 'another-operation'
    if (mismatch === 'recipient-run') receipt.notification.key.expectedRun = { runId: 'another-run' }
    if (mismatch === 'recipient-session') receipt.notification.key.agentSessionId = 'another-session'
    return receipt
  })
  await received(); await click(panel().querySelector('[data-mailbox-notification-action="notify"]'))
  expect(panel().textContent).toContain('This notification: unconfirmed')
  expect(panel().textContent).toContain('does not match this original notification')
  expect(panel().textContent).not.toContain('This notification: submitted')
  expect(dom.draft()).toBe('Keep my draft')
})

it('accepts the Core current notification Run while preserving the message historical recipient Run', async () => {
  const historicalRun = 'historical-message-run', inputRun = { runId: 'current-notification-run' }
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockImplementation(async (_reference, _mid, operation) => notificationReceipt(operation, 'submitted', inputRun))
  await received({ ...notificationOriginal(), envelope: { ...notificationOriginal().envelope, recipientRunId: historicalRun } })
  await click(notifyAction())
  const operation = notify.mock.calls[0]![2]
  expect(panel().textContent).toContain('This notification: submitted')
  const request = Object.values(Object.values(useAppStore.getState().mailboxNotificationIntents)[0]!)[0]!
  expect(request).toMatchObject({ operationId: operation, recipientRunId: historicalRun })
  const detail = panel().querySelector('[data-notification-operation] > .composer-mailbox__notification-feedback > details')!
  await act(async () => { (detail as HTMLDetailsElement).open = true })
  expect(detail.textContent).toContain('Original message Run ' + historicalRun)
  expect(detail.textContent).toContain('Notification input Run ' + inputRun.runId)
  expect(dom.draft()).toBe('Keep my draft'); expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('finds the frozen notification key by original operation after a lost response and Composer restoration', async () => {
  const inputRun = { runId: 'resumed-input-run' }
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockRejectedValue(new Error('Original response lost after Core froze a different current Run'))
  const inspect = vi.spyOn(api.sessions, 'inspectMessageNotification').mockImplementation(async (_reference, _mid, operation) => notificationReceipt(operation, 'submitted', inputRun))
  await received(); await click(notifyAction()); const operation = notify.mock.calls[0]![2]
  const options = useAppStore.persist.getOptions(), saved = options.partialize!(useAppStore.getState())
  expect(JSON.stringify(saved)).not.toContain(inputRun.runId)
  await dom.render(null)
  useAppStore.setState({ mailboxNotificationIntents: {}, mailboxNotificationFeedback: {}, mailboxNotificationHistory: {} })
  useAppStore.setState(options.merge!(saved, useAppStore.getState()) as ReturnType<typeof useAppStore.getState>)
  await received(); await click(receiptAction(operation))
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', agentSessionId: session.id }, 'manual-original', operation)
  expect(panel().textContent).toContain('This notification: submitted')
  const observed = Object.values(Object.values(useAppStore.getState().mailboxNotificationFeedback)[0]!)[0]!
  expect(observed.key?.expectedRun).toEqual(inputRun)
  expect(notify).toHaveBeenCalledTimes(1); expect(dom.draft()).toBe('Keep my draft')
})

it('keeps a previously observed notification Run and exposes a mismatching read reason without replay', async () => {
  const originalRun = { runId: 'original-notification-run' }, laterRun = { runId: 'later-session-run' }
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockImplementation(async (_reference, _mid, operation) => notificationReceipt(operation, 'unconfirmed', originalRun))
  vi.spyOn(api.sessions, 'inspectMessageNotification').mockImplementation(async (_reference, _mid, operation) => notificationReceipt(operation, 'submitted', laterRun))
  await received(); await click(notifyAction()); const operation = notify.mock.calls[0]![2]
  vi.mocked(api.sessions.messageEvents).mockImplementation(async (reference, query) => notificationEvents(reference, query,
    [{ ...notificationEvent(operation, 'unconfirmed'), reason: 'Older event has not observed a receipt' }]))
  await click(receiptAction(operation))
  expect(panel().textContent).toContain('This notification: unconfirmed')
  const visibleReason = panel().querySelector('.composer-mailbox__notification-feedback > .composer-mailbox__notification-reason')!
  expect(visibleReason).toBeTruthy()
  expect(visibleReason.textContent).toContain('does not match this original notification')
  expect(visibleReason.textContent).not.toContain('Older event')
  expect(visibleReason.closest('details')).toBeNull()
  const observed = Object.values(Object.values(useAppStore.getState().mailboxNotificationFeedback)[0]!)[0]!
  expect(observed.key?.expectedRun).toEqual(originalRun)
  expect(notify).toHaveBeenCalledTimes(1)
})

it('uses the Core whole-input refusal fact when refreshing an original notification', async () => {
  vi.spyOn(api.sessions, 'notifyMessage').mockImplementation(async (_reference, _mid, operationId) => notificationReceipt(operationId, 'unconfirmed'))
  vi.spyOn(api.sessions, 'inspectMessageNotification').mockImplementation(async (_reference, _mid, operation) => notificationReceipt(operation, 'not-applied'))
  await received(); await click(panel().querySelector('[data-mailbox-notification-action="notify"]')); await click(panel().querySelector('[aria-label="Refresh receipt"]'))
  expect(panel().textContent).toContain('This notification: not applied')
  expect(api.sessions.notifyMessage).toHaveBeenCalledTimes(1)
})

it('uses a newer receipt for the same notification while keeping an earlier independent notification distinguishable', async () => {
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockImplementation(async (_reference, _mid, operationId) => notificationReceipt(operationId))
  await received(); await click(panel().querySelector('[data-mailbox-notification-action="notify"]'))
  expect(panel().textContent).toContain('Other notification unconfirmed')
  const operationId = notify.mock.calls[0]![2]
  await journal.publish([{ ...notificationOriginal(), notification: { state: 'unconfirmed', notificationId: operationId, reason: 'Stale observation of the same notification' } }])
  await flush()
  expect(panel().textContent).toContain('This notification: submitted')
  expect(panel().querySelector('.composer-mailbox__record-status')?.textContent ?? '').not.toContain('unconfirmed')
  await click(panel().querySelector('[data-record-key="a2a:manual-original"]'))
  expect(panel().textContent).not.toContain('Stale observation of the same notification')
  expect(panel().querySelector('.composer-mailbox__risk')).toBeNull()
})

it('adopts a later confirmed Core metadata receipt for the same locally unknown notification', async () => {
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockRejectedValue(new Error('Notification response lost'))
  await received(); await click(panel().querySelector('[data-mailbox-notification-action="notify"]'))
  expect(panel().textContent).toContain('This notification: unconfirmed')
  const operationId = notify.mock.calls[0]![2]
  await journal.publish([{ ...notificationOriginal(), notification: { state: 'submitted', notificationId: operationId, key: notificationKey(operationId) } }]); await flush()
  expect(panel().textContent).toContain('This notification: submitted'); expect(panel().textContent).not.toContain('This notification: unconfirmed')
  expect(panel().textContent).not.toContain('Notification response lost')
  await journal.publish([{ ...notificationOriginal(), notification: { state: 'unconfirmed', notificationId: operationId } }]); await flush()
  expect(panel().textContent).toContain('This notification: submitted')
  expect(notify).toHaveBeenCalledTimes(1)
})

it('keeps an earlier inbox observation without inventing an earlier notification operation', async () => {
  vi.spyOn(api.sessions, 'notifyMessage').mockImplementation(async (_reference, _mid, operationId) => notificationReceipt(operationId))
  await received(); await journal.publish([{ ...notificationOriginal(), notification: { state: 'pending' } }]); await flush()
  await click(panel().querySelector('[data-mailbox-notification-action="notify"]'))
  expect(panel().textContent).toContain('Prior inbox observation: awaiting notification')
  expect(panel().textContent).not.toContain('Other notification')
  expect(panel().textContent).toContain('This notification: submitted')
})


function notificationEvents(reference: { hostId: string; agentSessionId: string }, query: import('../src/shared/contracts').SessionMessageEventsOptions = {},
  events: import('@agentmux/core').AgentMuxMessageEvent[] = []) {
  return { hostId: reference.hostId, participantSessionId: reference.agentSessionId, afterSequence: query.afterSequence ?? 0,
    latest: query.latest ?? false, beforeSequence: query.beforeSequence ?? null, throughSequence: query.throughSequence ?? 100,
    incarnation: query.incarnation ?? 'notification-journal', messageId: query.messageId ?? null, broadcastOperationId: null,
    events, nextAfterSequence: null, nextBeforeSequence: null }
}
function notificationEvent(operationId: string, state: 'submitted' | 'not-applied' | 'unconfirmed', sequence = 40) {
  const e = notificationOriginal().envelope
  return { sequence, kind: 'a2a-notification-result' as const, at: null, notificationId: operationId, state,
    ...(state === 'not-applied' ? { reason: 'Original input refused before admission' } : {}),
    messages: [{ messageId: e.messageId, senderSessionId: e.senderSessionId!, recipientSessionId: e.recipientSessionId!, threadId: e.threadId, replyTo: e.replyTo }] }
}
const notifyAction = () => panel().querySelector<HTMLButtonElement>('[data-mailbox-notification-action="notify"]')!
const receiptAction = (operation: string) => panel().querySelector<HTMLButtonElement>(`[data-notification-operation="${operation}"] [data-mailbox-notification-action="inspect"]`)!

it('keeps a manual reminder available under the stopped automatic reminder status', async () => {
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockImplementation(async (_reference, _messageId, operationId) => notificationReceipt(operationId))
  const original = { ...notificationOriginal(), notification: { state: 'automatic-settled' as const } }
  await received(original)
  expect(panel().textContent).toContain('Automatic reminders stopped')
  const disclosure = [...panel().querySelectorAll('summary')].find(item => item.textContent === 'Reminder options')!
  expect(disclosure.parentElement?.hasAttribute('open')).toBe(false)
  expect(disclosure.parentElement?.contains(notifyAction())).toBe(true)
  await click(disclosure)
  expect(notify).not.toHaveBeenCalled()
  expect(notifyAction().textContent).toBe('Send manual reminder')
  await click(notifyAction())
  expect(notify).toHaveBeenCalledOnce()
  expect(notify.mock.calls[0]?.[1]).toBe(original.envelope.messageId)
})

it('persists the original notification request identity and restores its receipt action without replay after a real Composer remount', async () => {
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockRejectedValue(new Error('Response lost before intake can be confirmed'))
  await received(); await click(notifyAction())
  const operation = notify.mock.calls[0]![2]
  const options = useAppStore.persist.getOptions(), saved = JSON.parse(JSON.stringify(options.partialize!(useAppStore.getState())))
  expect(Object.values(saved.mailboxNotificationIntents)).toHaveLength(1)
  expect(JSON.stringify(saved.mailboxNotificationIntents)).toContain(operation)
  expect(JSON.stringify(saved.mailboxNotificationIntents)).not.toContain(notificationOriginal().envelope.body)
  expect(saved.mailboxNotificationFeedback).toBeUndefined()
  await dom.render(null)
  useAppStore.setState({ mailboxNotificationIntents: {}, mailboxNotificationFeedback: {}, mailboxNotificationHistory: {} })
  const merged = options.merge!(saved, useAppStore.getState()) as ReturnType<typeof useAppStore.getState>
  useAppStore.setState(merged)
  await received()
  expect(receiptAction(operation)).toBeTruthy()
  expect(panel().textContent).toContain('receipt not checked')
  expect(notify).toHaveBeenCalledTimes(1)
  vi.spyOn(api.sessions, 'inspectMessageNotification').mockResolvedValue({ hostId: 'local', notification: null, input: null })
  await click(receiptAction(operation))
  expect(api.sessions.messageEvents).toHaveBeenCalledWith({ hostId: 'local', agentSessionId: session.id }, expect.objectContaining({ messageId: 'manual-original', latest: true, limit: 50 }))
  expect(panel().textContent).not.toContain('not applied')
  expect(receiptAction(operation)).toBeTruthy(); expect(notify).toHaveBeenCalledTimes(1)
})

it('separates a new reminder from checking the original unknown operation', async () => {
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockRejectedValue(new Error('Original response lost'))
  const inspect = vi.spyOn(api.sessions, 'inspectMessageNotification').mockResolvedValue({ hostId: 'local', notification: null, input: null })
  await received(); await click(notifyAction()); const first = notify.mock.calls[0]![2]
  expect(notifyAction().textContent).toBe('Send separate notification')
  expect(receiptAction(first)).toBeTruthy()
  await click(notifyAction()); const second = notify.mock.calls[1]![2]
  expect(first).not.toBe(second)
  expect(panel().querySelectorAll('[data-notification-operation]')).toHaveLength(2)
  expect(receiptAction(first)).toBeTruthy(); expect(receiptAction(second)).toBeTruthy()
  await click(receiptAction(first))
  expect(inspect).toHaveBeenCalledWith({ hostId: 'local', agentSessionId: session.id }, 'manual-original', first)
  expect(notify).toHaveBeenCalledTimes(2); expect(dom.draft()).toBe('Keep my draft')
})

it('settles pending notification UI from its exact Core confirmation and keeps a later action independent of a late old response', async () => {
  let resolve!: (result: ReturnType<typeof notificationReceipt>) => void
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockImplementationOnce(() => new Promise(done => { resolve = done }))
    .mockRejectedValue(new Error('Second action response lost'))
  await received(); await click(notifyAction()); const first = notify.mock.calls[0]![2]
  expect(panel().textContent).toContain('sending')
  await journal.publish([{ ...notificationOriginal(), notification: { state: 'submitted', notificationId: first, key: notificationKey(first) } }]); await flush()
  expect(panel().textContent).toContain('This notification: submitted'); expect(notifyAction().disabled).toBe(false)
  await click(notifyAction()); const second = notify.mock.calls[1]![2]
  await act(async () => resolve(notificationReceipt(first, 'unconfirmed'))); await flush()
  expect(receiptAction(second)).toBeTruthy()
  expect(panel().querySelector(`[data-notification-operation="${first}"]`)?.textContent).toContain('submitted')
  expect(panel().querySelector(`[data-notification-operation="${second}"]`)?.textContent).toContain('unconfirmed')
})

it('reads a Core preclaim not-applied event even when no prompt input record exists', async () => {
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockRejectedValue(new Error('Input was refused before claim'))
  const inspect = vi.spyOn(api.sessions, 'inspectMessageNotification').mockResolvedValue({ hostId: 'local', notification: null, input: null })
  await received(); await click(notifyAction()); const operation = notify.mock.calls[0]![2]
  vi.mocked(api.sessions.messageEvents).mockImplementation(async (reference, query) => notificationEvents(reference, query, [notificationEvent(operation, 'not-applied')]))
  await click(receiptAction(operation))
  expect(panel().textContent).toContain('This notification: not applied')
  expect(panel().textContent).toContain('Original input refused before admission')
  expect(notify).toHaveBeenCalledTimes(1)
  expect(inspect.mock.results.every(result => result.type === 'return')).toBe(true)
})

it('retains original unknown receipts when a message event page belongs to another Host or MID', async () => {
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockRejectedValue(new Error('Response lost'))
  vi.spyOn(api.sessions, 'inspectMessageNotification').mockResolvedValue({ hostId: 'local', notification: null, input: null })
  await received(); await click(notifyAction()); const operation = notify.mock.calls[0]![2]
  vi.mocked(api.sessions.messageEvents).mockImplementation(async (reference, query) => ({ ...notificationEvents(reference, query, [notificationEvent(operation, 'submitted')]), hostId: 'another-host' }))
  await click(receiptAction(operation)); expect(panel().textContent).not.toContain('This notification: submitted')
  vi.mocked(api.sessions.messageEvents).mockImplementation(async (reference, query) => ({ ...notificationEvents(reference, query, [notificationEvent(operation, 'submitted')]), messageId: 'another-mid' }))
  await click(receiptAction(operation)); expect(panel().textContent).not.toContain('This notification: submitted')
  expect(receiptAction(operation)).toBeTruthy(); expect(notify).toHaveBeenCalledTimes(1)
})

it('continues earlier notification receipts at the original journal boundary and retains a separate older operation', async () => {
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockRejectedValue(new Error('Response lost'))
  vi.spyOn(api.sessions, 'inspectMessageNotification').mockResolvedValue({ hostId: 'local', notification: null, input: null })
  await received(); await click(notifyAction()); const operation = notify.mock.calls[0]![2]
  vi.mocked(api.sessions.messageEvents).mockImplementation(async (reference, query = {}) => query.beforeSequence === undefined
    ? { ...notificationEvents(reference, query, [notificationEvent('later-independent-operation', 'unconfirmed', 60)]), nextBeforeSequence: 60 }
    : notificationEvents(reference, query, [notificationEvent(operation, 'not-applied', 40)]))
  await click(receiptAction(operation))
  const earlier = [...panel().querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.includes('Read earlier receipts'))
  await click(earlier)
  expect(api.sessions.messageEvents).toHaveBeenLastCalledWith({ hostId: 'local', agentSessionId: session.id }, expect.objectContaining({ messageId: 'manual-original', beforeSequence: 60, throughSequence: 100, incarnation: 'notification-journal' }))
  expect(panel().querySelector(`[data-notification-operation="${operation}"]`)?.textContent).toContain('not applied')
  expect(notify).toHaveBeenCalledTimes(1)
})

it('shares one in-flight original notification across two mounted consumers of the same Session', async () => {
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockImplementation(() => new Promise(() => {}))
  journal.set([notificationOriginal()])
  await dom.render(<><AgentSessionComposer sessionId={session.id} /><AgentSessionComposer sessionId={session.id} /></>)
  for (const mailbox of dom.container.querySelectorAll<HTMLElement>('.composer-mailbox')) {
    const event = new Event('toggle'); Object.defineProperty(event, 'newState', { value: 'open' })
    await act(async () => mailbox.dispatchEvent(event)); await flush()
    await click(mailbox.querySelector('[id$="-agents-tab"]')); await click(mailbox.querySelector('[id$="-inbox-tab"]'))
  }
  const buttons = [...dom.container.querySelectorAll<HTMLButtonElement>('[data-mailbox-notification-action="notify"]')]
  expect(buttons).toHaveLength(2)
  await act(async () => { buttons[0]!.click(); buttons[1]!.click() }); await flush()
  expect(notify).toHaveBeenCalledTimes(1)
  const ids = [...dom.container.querySelectorAll<HTMLElement>('[data-notification-operation]')].map(node => node.dataset.notificationOperation)
  expect(ids).toHaveLength(2); expect(new Set(ids).size).toBe(1)
})

it('names the original Sent recipient rather than the mailbox owner in the notification action', async () => {
  const message = { ...notificationOriginal(), envelope: { ...notificationOriginal().envelope, senderSessionId: session.id,
    sender: { kind: 'agent-session' as const, agentSessionId: session.id }, recipientSessionId: 'other-recipient', recipientRunId: 'other-original-run',
    recipient: { kind: 'agent-session' as const, agentSessionId: 'other-recipient' } } }
  journal.set([message]); await open(); await click(panel().querySelector('[id$="-agents-tab"]')); await click(panel().querySelector('[id$="-outbox-tab"]'))
  expect(notifyAction().getAttribute('aria-label')).toContain('other-recipient')
  expect(notifyAction().title).toContain('other-recipient')
  await click(panel().querySelector('[data-record-key="a2a:manual-original"]'))
  expect(notifyAction().getAttribute('aria-label')).toContain('other-recipient')
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

function sentOriginal(id: string, sequence: number, notification?: NonNullable<ReturnType<typeof journalMessage>['notification']>) {
  return { ...journalMessage({ id, sequence, sender: session.id, recipient: 'peer-agent' }), deliveryMode: 'reference' as const,
    ...(notification ? { notification } : {}) }
}
function sentReply(source: ReturnType<typeof sentOriginal>, sequence: number) {
  const reply = journalMessage({ id: `reply-${sequence}`, sequence, sender: 'peer-agent', recipient: session.id,
    body: `Reply ${sequence}. ${'Some scope evidence. '.repeat(20)} Full original ending ${sequence}.` })
  return { ...reply, envelope: { ...reply.envelope, replyTo: source.envelope.messageId, threadId: source.envelope.threadId } }
}
async function sent(records: Parameters<typeof journal.set>[0]) {
  journal.set(records)
  await open(); await click(panel().querySelector('[id$="-agents-tab"]')); await click(panel().querySelector('[id$="-outbox-tab"]'))
}

it('shows confirmed Sent notification time and moves the repeat action to original details', async () => {
  const notice = vi.spyOn(api.sessions, 'notifyMessage').mockRejectedValue(new Error('New notification result unavailable'))
  const resultRecordedAt = fixtureEpoch(2, 234)
  const original = sentOriginal('sent-confirmed', 6, { state: 'submitted', notificationId: 'prior-auto', resultRecordedAt })
  const legacy = sentOriginal('sent-legacy', 5, { state: 'submitted', notificationId: 'legacy-auto', resultRecordedAt: null })
  await sent([original, legacy, sentReply(original, 7)])
  const status = (id: string) => panel().querySelector(`[data-record-key="a2a:${id}"]`)?.parentElement?.querySelector('.composer-mailbox__record-status')
  expect(status('sent-confirmed')?.textContent).toContain('Notification submitted')
  expect(status('sent-confirmed')?.querySelector('time')?.dateTime).toBe(new Date(resultRecordedAt).toISOString())
  expect(status('sent-legacy')?.textContent).toBe('Notification submitted')
  expect(status('sent-legacy')?.querySelector('time')).toBeNull()
  expect(notifyAction()).toBeNull()
  expect(journal.list.mock.calls.some(([, query]) => query.replyTo !== undefined)).toBe(false)
  await click(panel().querySelector('[data-record-key="a2a:sent-confirmed"]'))
  expect(notifyAction().getAttribute('aria-label')).toBe('Notify again: peer-agent')
  expect(notice).not.toHaveBeenCalled()
  const inspect = vi.spyOn(api.sessions, 'inspectMessageNotification').mockRejectedValue(new Error('New receipt unavailable'))
  await click(notifyAction())
  const [reference, mid, operation] = notice.mock.calls[0]!
  expect([reference, mid]).toEqual([{ hostId: 'local', agentSessionId: session.id }, 'sent-confirmed'])
  expect(operation).not.toBe('prior-auto')
  const originalReceipt = panel().querySelector('.composer-mailbox__receipt > summary')
  expect(originalReceipt?.getAttribute('aria-label')).toBe('Notification submitted')
  await click(originalReceipt)
  expect(panel().querySelector<HTMLTimeElement>('.conversation-receipt-panel__facts time')?.dateTime).toBe(new Date(resultRecordedAt).toISOString())
  expect(panel().textContent).toContain('This notification: unconfirmed')
  await click(panel().querySelector('[aria-label="Refresh receipt"]'))
  expect(inspect).toHaveBeenCalledExactlyOnceWith(reference, mid, operation)
  expect(notice).toHaveBeenCalledTimes(1)
  expect(panel().textContent).not.toContain('Agent has read')
  await click(panel().querySelector('[aria-label="Back to Sent"]'))
  expect(status('sent-confirmed')?.querySelector('[title]')?.getAttribute('title')).toBe('Saved to inbox · Notification submitted')
})

it('keeps manual notification available when the Provider has no automatic path, but respects an inbox-only original', async () => {
  const automatic = sentOriginal('sent-no-auto', 5, { state: 'pending', automatic: 'none' })
  const inboxOnly = sentOriginal('sent-inbox-only', 6, { state: 'inbox-only' })
  await sent([automatic, inboxOnly])
  const row = (id: string) => panel().querySelector(`[data-record-key="a2a:${id}"]`)
  expect(row('sent-no-auto')?.parentElement?.querySelector('[aria-label="Notify now: peer-agent"]')).toBeTruthy()
  expect(row('sent-inbox-only')?.parentElement?.querySelector('[data-mailbox-notification-action="notify"]')).toBeNull()
  await click(row('sent-inbox-only'))
  expect(notifyAction()).toBeNull()
  expect(panel().querySelector('.composer-mailbox__receipt > summary')?.getAttribute('aria-label')).toBe('Inbox only')
})

it('takes a submitted result from the original Sent detail when the list still awaits notification', async () => {
  const resultRecordedAt = fixtureEpoch(2, 5_234)
  const listed = sentOriginal('sent-list-stale', 6, { state: 'pending', automatic: 'turn-end' })
  const original = { ...listed, notification: { state: 'submitted' as const, notificationId: 'just-notified', resultRecordedAt } }
  await sent([listed])
  expect(panel().querySelector('.composer-mailbox__record-status')?.textContent).toBe('Awaits turn end')
  journal.read.mockResolvedValueOnce({ hostId: 'local', message: { ...original, inputOrigin: null } })
  await click(panel().querySelector('[data-record-key="a2a:sent-list-stale"]'))
  await click(panel().querySelector('.composer-mailbox__receipt > summary'))
  const status = panel().querySelector('.conversation-receipt-panel__facts')
  expect(status?.textContent).toContain('Notification submitted')
  expect(status?.querySelector('time')?.dateTime).toBe(new Date(resultRecordedAt).toISOString())
  expect(notifyAction().textContent).toBe('Notify again')
})

it.each([fixtureEpoch(2, 5_234), undefined])('keeps a new receipt state together with its own result time %s', async resultRecordedAt => {
  const oldTime = fixtureEpoch(2, 234)
  const original = sentOriginal('sent-exact-time', 6, { state: 'pending' })
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockRejectedValue(new Error('Transport result unavailable'))
  await sent([original]); await click(notifyAction())
  const operation = notify.mock.calls[0]![2]
  expect(notifyAction().textContent).toBe('Send separate notification')
  const stale = { ...original, notification: { state: 'unconfirmed' as const, notificationId: operation, resultRecordedAt: oldTime } }
  await journal.publish([stale]); await flush()
  const inspect = vi.spyOn(api.sessions, 'inspectMessageNotification').mockImplementation(async (_reference, _mid, id) => {
    const receipt = notificationReceipt(id, 'not-applied')
    return { ...receipt, notification: { ...receipt.notification, messageIds: [original.envelope.messageId],
      key: { ...receipt.notification.key, agentSessionId: 'peer-agent' }, ...(resultRecordedAt === undefined ? {} : { resultRecordedAt }) } }
  })
  await click(panel().querySelector('[aria-label="Refresh receipt"]'))
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', agentSessionId: session.id }, original.envelope.messageId, operation)
  expect(panel().querySelector('.composer-mailbox__record-status')?.textContent).toContain('This notification: not applied')
  expect(panel().querySelector<HTMLTimeElement>('.composer-mailbox__record-status time')?.dateTime).toBe(resultRecordedAt === undefined ? undefined : new Date(resultRecordedAt).toISOString())
  await click(panel().querySelector('[data-record-key="a2a:sent-exact-time"]'))
  await click(panel().querySelector('[aria-label="Message details"]'))
  const facts = panel().querySelector('.composer-mailbox__record-facts')
  expect(facts?.textContent).toContain('This notification: not applied')
  expect(facts?.textContent).toContain(`Notification operation${operation}`)
  expect(facts?.querySelector(`[datetime="${new Date(oldTime).toISOString()}"]`)).toBeNull()
  expect([...facts!.querySelectorAll('time')].map(time => time.dateTime)).toEqual([new Date(original.envelope.createdAt).toISOString(),
    ...(resultRecordedAt === undefined ? [] : [new Date(resultRecordedAt).toISOString()])])
})

it('reports a saved recipient inbox from its own signed receipt without inventing a time', async () => {
  const queued = journalMessage({ id: 'sent-peer-inbox', sender: session.id, recipient: 'peer-agent', delivery: { state: 'queued', at: 3 } })
  const received = { ...queued, deliveryMode: 'outbox' as const, peerInbox: { kind: 'recipient-inbox' as const, runtimeId: 'peer-runtime',
    keyFingerprint: 'target-key', messageId: queued.envelope.messageId, operationId: queued.envelope.operationId, intentDigest: 'original-intent',
    sequence: 34, deliveryMode: 'reference' as const, diskDurability: 'confirmed' as const, publicKey: 'target-public-key', signature: 'target-signed' } }
  await sent([queued])
  expect(panel().querySelector('.composer-mailbox__record-status')?.textContent).toBe('Delivery pending')
  journal.read.mockResolvedValueOnce({ hostId: 'local', message: { ...received, inputOrigin: null } })
  await click(panel().querySelector('[data-record-key="a2a:sent-peer-inbox"]'))
  const mark = panel().querySelector('.composer-mailbox__receipt > summary')
  expect(mark?.querySelector('[data-semantic-icon]')?.getAttribute('data-semantic-icon')).toBe('object.inbox')
  await click(mark)
  const status = panel().querySelector('.conversation-receipt-panel__facts')
  expect(status?.textContent).toContain('Saved to recipient inbox')
  expect(status?.textContent).not.toContain('Delivery pending')
  expect(status?.querySelector('time')).toBeNull()
})

it('opens approval from the original sent message and refreshes its signed Inbox receipt', async () => {
  const queued = journalMessage({ id: 'approval-original', sender: session.id, recipient: 'peer-agent', delivery: { state: 'queued', at: 3 } })
  const original = { ...queued, deliveryMode: 'outbox' as const, provenance: {
    schema: 'agentmux.agent-message-admission.v1' as const, purpose: 'agent-message' as const,
    source: { runtimeId: 'local-runtime', agentSessionId: session.id, runId: 'source-run' },
    target: { runtimeId: 'peer-runtime', agentSessionId: 'peer-agent', runId: 'target-run' },
    sourceKeyFingerprint: 'source-key', targetKeyFingerprint: 'target-key', intentDigest: 'original-intent', signature: 'original-signature'
  } }
  const saved = { ...original, peerInbox: {
    kind: 'recipient-inbox' as const, runtimeId: 'peer-runtime', keyFingerprint: 'target-key', messageId: original.envelope.messageId,
    operationId: original.envelope.operationId, intentDigest: 'original-intent', sequence: 34, deliveryMode: 'reference' as const,
    diskDurability: 'confirmed' as const, publicKey: 'target-public-key', signature: 'target-signed'
  } }
  const approval = vi.spyOn(api.sessions, 'approveOutboxMessage').mockImplementation(async () => {
    journal.read.mockResolvedValue({ hostId: 'local', message: { ...saved, inputOrigin: null } })
    return { status: 'saved' }
  })
  await sent([original])
  await click(panel().querySelector('[data-record-key="a2a:approval-original"]'))
  const action = () => [...panel().querySelectorAll('button')].find(button => button.textContent === 'Review one-time delivery')
  await click(action() ?? null)
  expect(approval).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', agentSessionId: session.id },
    { messageId: original.envelope.messageId, operationId: original.envelope.operationId, provenance: original.provenance })
  expect(panel().querySelector('.composer-mailbox__receipt > summary')?.getAttribute('aria-label')).toBe('Saved to recipient inbox')
  expect(action()).toBeUndefined()
})

it('updates an open Sent detail when the original direct delivery receipt changes', async () => {
  const outgoing = journalMessage({ id: 'sent-live-delivery', sender: session.id, recipient: 'peer-agent', delivery: { state: 'queued', at: 3 } })
  await sent([outgoing])
  await click(panel().querySelector('[data-record-key="a2a:sent-live-delivery"]'))
  const status = () => panel().querySelector('.composer-mailbox__receipt > summary')
  const trigger = status()
  expect(status()?.getAttribute('aria-label')).toBe('Delivery pending')
  const delivery = { state: 'delivered' as const, at: fixtureEpoch(2, 5_234) }
  await journal.publish([{ ...outgoing, delivery }]); await flush()
  expect(status()).toBe(trigger)
  expect(status()?.getAttribute('aria-label')).toBe('Delivered')
  await click(status())
  expect(panel().querySelector<HTMLTimeElement>('.conversation-receipt-panel__facts time')?.dateTime).toBe(new Date(delivery.at).toISOString())
  expect(journal.read.mock.calls.map(([, id]) => id)).toEqual([outgoing.envelope.messageId, outgoing.envelope.messageId])
  expect(journal.list.mock.calls.filter(([, query]) => query.replyTo === outgoing.envelope.messageId)).toHaveLength(1)
})

it('opens, pages and reads direct Sent replies without loading or affecting unrelated mail', async () => {
  const source = sentOriginal('sent-replies', 1), other = sentOriginal('other-sent', 2)
  const replies = Array.from({ length: 26 }, (_, index) => sentReply(source, 5 + index))
  const notify = vi.spyOn(api.sessions, 'notifyMessage')
  await sent([source, other, sentReply(other, 4), ...replies])
  await click(panel().querySelector('[data-record-key="a2a:sent-replies"]'))
  const section = () => panel().querySelector<HTMLElement>('.composer-mailbox__replies')!
  const replyQueries = () => journal.list.mock.calls.filter(([, input]) => input.replyTo !== undefined)
  const row = (id: string) => section().querySelector<HTMLButtonElement>(`[data-record-key="a2a:${id}"]`)
  expect(replyQueries()).toEqual([[{ hostId: 'local', agentSessionId: session.id }, { direction: 'incoming', limit: 25, replyTo: 'sent-replies' }]])
  expect(journal.read.mock.calls.map(([, id]) => id)).toEqual(['sent-replies'])
  expect(section().querySelectorAll('[data-record-key]')).toHaveLength(25)
  expect(row('reply-30')?.querySelector('time')?.dateTime).toBe(new Date(30).toISOString())
  expect(row('reply-4')).toBeNull()
  await journal.changed(replies[0]!); await flush()
  expect(replyQueries()).toHaveLength(1)
  await click([...section().querySelectorAll('button')].find(button => button.textContent === 'Read earlier replies'))
  expect(replyQueries().at(-1)?.[1]).toMatchObject({ beforeSequence: 6, replyTo: 'sent-replies' })
  expect(section().querySelectorAll('[data-record-key]')).toHaveLength(26)
  expect(section().textContent).not.toContain('Full original ending 5.')
  await act(async () => row('reply-5')?.focus()); await click(row('reply-5'))
  expect(row('reply-5')?.getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement).toBe(row('reply-5'))
  expect(section().querySelector('.log-turn__body')?.textContent).toContain('Full original ending 5.')
  expect(journal.read.mock.calls.map(([, id]) => id)).toEqual(['sent-replies', 'reply-5'])
  expect(notify).not.toHaveBeenCalled(); expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('Keep my draft')
})

it('keeps checked replies and the original when reading fails and rejects a late page for another original', async () => {
  const source = sentOriginal('first-sent', 1), other = sentOriginal('second-sent', 2), reply = sentReply(source, 3)
  await sent([source, other, reply])
  await click(panel().querySelector('[data-record-key="a2a:first-sent"]'))
  const section = () => panel().querySelector<HTMLElement>('.composer-mailbox__replies')!
  const list = journal.list.getMockImplementation()!
  journal.list.mockImplementation(async (reference, input) => {
    if (input.replyTo === 'first-sent') throw new Error('Original reply query temporarily unavailable')
    return list(reference, input)
  })
  await click(section().querySelector('[aria-label="Refresh replies"]'))
  expect(section().textContent).toContain('Reply reading is unconfirmed')
  expect(section().querySelector('[data-record-key="a2a:reply-3"]')).toBeTruthy()
  expect(panel().querySelector('.log-turn__body')?.textContent).toContain('Original first-sent')

  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  journal.list.mockImplementation(async (reference, input) => {
    if (input.replyTo === 'first-sent') await pending
    return list(reference, input)
  })
  await click(section().querySelector('[aria-label="Read replies again"]'))
  await click(panel().querySelector('[aria-label="Back to Sent"]'))
  await click(panel().querySelector('[data-record-key="a2a:second-sent"]'))
  await act(async () => release()); await flush()
  expect(section().dataset.replyTo).toBe('second-sent')
  expect(section().textContent).toContain('No replies in this mailbox')
  expect(section().querySelector('[data-record-key="a2a:reply-3"]')).toBeNull()
  expect(panel().querySelector('.log-turn__body')?.textContent).toContain('Original second-sent')
})

it('captures the A2A Fill caret before reading the original body and maps it through later editing', async () => {
  useAppStore.setState({ agentComposerDrafts: { [session.id]: 'left right' } })
  await received()
  const editor = dom.container.querySelector<HTMLElement>('[role="textbox"]')! as HTMLElement & { editor: import('@tiptap/core').Editor }
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  vi.mocked(api.sessions.readMessage).mockImplementationOnce(async (reference, messageId) => { await gate; return { hostId: reference.hostId, message: notificationOriginal() } })
  await act(async () => editor.editor.commands.setTextSelection(5))
  await click(panel().querySelector('[aria-label="填入草稿"]'))
  await act(async () => { editor.editor.commands.setTextSelection(editor.editor.state.doc.content.size - 1); editor.editor.commands.insertContent(' + later edit') })
  expect(dom.draft()).toBe('left right + later edit')
  await act(async () => release()); await flush()
  expect(dom.draft()).toBe('left ' + notificationOriginal().envelope.body + ' right + later edit')
  await act(async () => { expect(editor.editor.commands.undo()).toBe(true) })
  expect(dom.draft()).toBe('left right + later edit')
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})


it('discovers earlier journal notifications without inventing a local human request or replaying the original message', async () => {
  await received()
  const history = panel().querySelector<HTMLDetailsElement>('.composer-mailbox__notification-journal')!
  expect(history).toBeTruthy()
  expect(api.sessions.messageEvents).not.toHaveBeenCalled()
  vi.mocked(api.sessions.messageEvents).mockImplementation(async (reference, query) => notificationEvents(reference, query, [
    notificationEvent('earlier-core-notification', 'not-applied', 30), notificationEvent('another-window-notification', 'unconfirmed', 40)
  ]))
  await act(async () => { history.open = true; history.dispatchEvent(new Event('toggle')) }); await flush()
  expect(api.sessions.messageEvents).toHaveBeenCalledWith({ hostId: 'local', agentSessionId: session.id }, expect.objectContaining({ messageId: 'manual-original', latest: true, limit: 50 }))
  expect(history.querySelector('[data-notification-history-operation="earlier-core-notification"]')?.textContent).toContain('not applied')
  expect(history.querySelector('[data-notification-history-operation="another-window-notification"]')?.textContent).toContain('unconfirmed')
  expect(useAppStore.getState().mailboxNotificationIntents).toEqual({})
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('Keep my draft')
})


it('keeps each operation earlier-receipt boundary when another notification refreshes the shared message history', async () => {
  const notify = vi.spyOn(api.sessions, 'notifyMessage').mockRejectedValue(new Error('Response lost'))
  vi.spyOn(api.sessions, 'inspectMessageNotification').mockResolvedValue({ hostId: 'local', notification: null, input: null })
  await received(); await click(notifyAction()); const first = notify.mock.calls[0]![2]
  await click(notifyAction()); const second = notify.mock.calls[1]![2]
  let latest = 0
  vi.mocked(api.sessions.messageEvents).mockImplementation(async (reference, query = {}) => {
    if (query.beforeSequence !== undefined) return notificationEvents(reference, query, [notificationEvent(first, 'not-applied', 40)])
    latest++
    return { ...notificationEvents(reference, { ...query, throughSequence: latest === 1 ? 100 : 200 }, [notificationEvent('independent-op', 'unconfirmed', latest === 1 ? 60 : 160)]), nextBeforeSequence: latest === 1 ? 60 : 160 }
  })
  await click(receiptAction(first)); await click(receiptAction(second))
  const firstRecord = panel().querySelector(`[data-notification-operation="${first}"]`)!
  await click(firstRecord.querySelector('[data-mailbox-notification-action="earlier"]'))
  expect(api.sessions.messageEvents).toHaveBeenLastCalledWith({ hostId: 'local', agentSessionId: session.id }, expect.objectContaining({ beforeSequence: 60, throughSequence: 100, incarnation: 'notification-journal' }))
  expect(firstRecord.textContent).toContain('not applied')
  expect(notify).toHaveBeenCalledTimes(2)
})

it('provides icon+tooltip one-click copy and insert-to-MessageTool on Inputs journal rows and detail header without sending', async () => {
  await open()
  const journalRow = [...panel().querySelectorAll<HTMLElement>('[data-input-mailbox-key]')]
    .find(node => node.textContent?.includes('Mercury · 核对'))!
  expect(journalRow).toBeTruthy()
  const copyButton = journalRow.querySelector<HTMLButtonElement>('[aria-label="复制全文"]')!
  const fillButton = journalRow.querySelector<HTMLButtonElement>('[aria-label="填入草稿"]')!
  expect(copyButton).toBeTruthy(); expect(copyButton.textContent).toBe(''); expect(copyButton.title).toContain('复制')
  expect(fillButton).toBeTruthy(); expect(fillButton.textContent).toBe(''); expect(fillButton.title).toContain('插入到 Message Tool')
  await click(copyButton)
  expect(api.ui.writeClipboardText).toHaveBeenLastCalledWith(journalWire)
  await click(fillButton)
  expect(dom.draft()).toContain('Keep my draft')
  expect(dom.draft()).toContain(journalBody)
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  await click(journalRow.querySelector('[data-record-key]'))
  const detail = panel().querySelector<HTMLElement>('.composer-mailbox__detail')!
  expect(detail.querySelectorAll('[aria-label="Copy message"]')).toHaveLength(1)
  expect(detail.querySelectorAll('[aria-label="填入草稿"]')).toHaveLength(1)
  expect(detail.querySelectorAll('[aria-label="Message details"]')).toHaveLength(1)
  expect(detail.querySelector('[data-local-retained-actions]')).toBeNull()
  expect([...detail.querySelectorAll('summary')].map(node => node.textContent)).not.toContain('此设备的保留操作')
  await click(detail.querySelector('[aria-label="填入草稿"]'))
  expect(dom.draft().split(journalBody).length).toBe(3)
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('hides empty confirmed-archived local controls, shows source match badges and deduplicates confirmed delivery receipts inside linked sources', async () => {
  const key = { kind: 'prompt' as const, agentSessionId: session.id, expectedRun: session.control.run, submissionId: 'journal-confirmed' }
  const ref = { key, waitGeneration: 1 }
  const receipt = {
    key, ref, persistence: 'confirmed' as const, status: 'terminal-confirmed' as const,
    observation: 'closed' as const,
    control: { ref, state: 'dispatch-authorized' as const, gateId: 'gate-1', at: fixtureEpoch(0, 0, 5000) },
    admission: { agentSessionId: session.id, run: session.control.run, admission: {
      inputKey: key, inputDispatch: { ref, gateId: 'gate-1' },
      submissionId: key.submissionId, operationId: key.submissionId, startByte: 0, endByte: new TextEncoder().encode(journalBody).byteLength, acknowledged: true,
      intent: { run: session.control.run, ownerInstanceId: 'owner-1', prompt: journalBody, execution: 'immediate' as const,
        admissionIntent: { kind: 'manual-actor' as const, expectedRun: session.control.run },
        plan: { kind: 'single-phase' as const, data: journalBody }, message: { userContent: journalBody, authorHuman: true } } } }
  }
  vi.mocked(api.sessions.inputMailbox).mockResolvedValue({
    agentSessionId: session.id, queueId: 'workspace-inputs', cut: { incarnation: 'confirmed-cut', throughSequence: 1 },
    budgetBytes: 128 * 1024, nextCursor: null, coverage: { kind: 'recorded-inputs', unrecorded: 'unconfirmed' },
    items: [{ kind: 'item', item: { kind: 'controlled', sequence: 1, recordedAt: fixtureEpoch(0, 0, 5000),
      intent: { key, admissionIntent: { kind: 'manual-actor', expectedRun: session.control.run }, execution: 'immediate',
        source: { kind: 'prompt', prompt: journalBody, authorHuman: true } }, receipt } }]
  })
  vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    const sameRecord = input.source === 'captured'
    const content = sameRecord ? journalBody : nativeBody
    return {
      hostId: reference.hostId, sourceHostId: reference.hostId, agentSessionId: reference.agentSessionId, source: input.source, revision: 'confirmed-read',
      availability: 'available', order: 'newest-first', items: [], nextCursor: null, budgetBytes: 128 * 1024, kind: 'user-message',
      userMessages: [{ id: `${input.source}:linked`, rawId: sameRecord ? key.submissionId : 'native-linked', agentSessionId: reference.agentSessionId,
        content, contentParts: [{ kind: 'text', text: content }], author: { kind: 'human' }, recordedAt: fixtureEpoch(0, 0, 5000),
        deliveryStatus: 'complete', publicContent: 'confirmed' as const, inputRef: key, inputSubmission: { status: 'terminal-confirmed', receipt },
        ...(sameRecord ? { conversation: { sameEvent: { hostId: reference.hostId, agentSessionId: reference.agentSessionId,
          source: { kind: 'native' as const, providerId: 'codex', nativeSessionId: 'workspace-native', recordId: 'native-linked' } } } } : {}),
        source: sameRecord ? { kind: 'captured', submissionId: key.submissionId, channel: 'message-tool' }
          : { kind: 'native', providerId: 'codex', nativeSessionId: 'workspace-native', recordId: 'native-linked' },
        sourceRecord: { record: { hostId: reference.hostId, agentSessionId: reference.agentSessionId,
          source: sameRecord ? { kind: 'captured', recordId: key.submissionId }
            : { kind: 'native', providerId: 'codex', nativeSessionId: 'workspace-native', recordId: 'native-linked' } }, revision: 'rev-1' } }],
      scan: { examined: 1, complete: true }
    }
  })
  useAppStore.setState({ agentSteerQueues: { [session.id]: [{ operationId: key.submissionId, runId: session.control.run.runId,
    text: journalBody, status: 'deferred', promptCondition: null, enqueuedAt: fixtureEpoch(0, 0, 5000), archived: true, confirmed: true,
    directInputControl: session.control, directInputBinding: { expectedRun: session.control.run, admissionIntent: { kind: 'manual-actor' } },
    inputReceipt: receipt }] } })
  await open()
  const row = panel().querySelector<HTMLElement>('[data-input-mailbox-key]')!
  await click(row.querySelector('[data-record-key]'))
  const detail = panel().querySelector<HTMLElement>('.composer-mailbox__detail')!
  expect([...detail.querySelectorAll('summary')].map(node => node.textContent)).not.toContain('此设备的保留操作')
  expect(detail.querySelector('.composer-mailbox__local-bar')).toBeNull()
  const topDisclosure = detail.querySelector<HTMLDetailsElement>(':scope > .message-delivery-disclosure')!
  expect(topDisclosure).not.toBeNull()
  expect(topDisclosure.dataset.kind).toBe('terminal-confirmed')
  const originals = [...detail.querySelectorAll<HTMLDetailsElement>('.input-history__original[data-compact="true"]')]
  expect(originals).toHaveLength(2)
  const capturedOriginal = originals.find(node => node.querySelector('.input-history__original-badge')?.getAttribute('data-match') === 'same')!
  const nativeOriginal = originals.find(node => node.querySelector('.input-history__original-badge')?.getAttribute('data-match') === 'different')!
  expect(capturedOriginal.querySelector('.input-history__original-badge')?.textContent).toBe('正文一致')
  expect(nativeOriginal.querySelector('.input-history__original-badge')?.textContent).toBe('正文不同')
  await act(async () => { capturedOriginal.open = true; capturedOriginal.dispatchEvent(new Event('toggle')) }); await flush()
  expect(capturedOriginal.querySelector('.input-history__original-toolbar [aria-label="复制正文"]')?.textContent).toBe('')
  expect(capturedOriginal.querySelector('.input-history__original-toolbar [aria-label="填入草稿"]')?.textContent).toBe('')
  expect(capturedOriginal.querySelector('[data-embedded-source="true"]')).not.toBeNull()
  expect(capturedOriginal.querySelector('.message-delivery-disclosure')).toBeNull()
  await click(capturedOriginal.querySelector('[aria-label="复制正文"]'))
  expect(api.ui.writeClipboardText).toHaveBeenLastCalledWith(journalBody)
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})

it('supports icon+tooltip copy and insert on local editing recall entries without sending', async () => {
  useAppStore.setState({ agentComposerHistory: { [session.id]: ['Saved local draft recall'] } })
  await open()
  const local = panel().querySelector<HTMLDetailsElement>('.input-history__local')!
  expect(local).not.toBeNull()
  await act(async () => { local.open = true; local.dispatchEvent(new Event('toggle')) }); await flush()
  const copy = local.querySelector<HTMLButtonElement>('[aria-label="复制全文"]')!
  const fill = local.querySelector<HTMLButtonElement>('[aria-label="填入草稿"]')!
  expect(copy.textContent).toBe(''); expect(fill.textContent).toBe('')
  await click(copy)
  expect(api.ui.writeClipboardText).toHaveBeenLastCalledWith('Saved local draft recall')
  await click(fill)
  expect(dom.draft()).toContain('Keep my draft')
  expect(dom.draft()).toContain('Saved local draft recall')
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
})
