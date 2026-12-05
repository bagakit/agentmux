import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { waitForAgentCardReading } from './helpers/agent-card-conversation-fixture'
import { readStyleSheet } from './helpers/styles.js'
import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
const { fixtureIso: _hygiene_fixtureIso, fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { appendFileSync } from 'node:fs'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage, AgentTimelineItem, AgentTimelineSnapshot } from '@agentmux/core'
import { createWorkspaceLayout } from '@agentmux/layout'
import { parseAgentMuxMessagePrefix } from '@agentmux/core/agent-message-render'
import type { SessionSnapshot } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import * as allocation from '../src/renderer/src/lib/focus-lane-layout'
import * as projection from '../src/renderer/src/lib/focus-context'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { createAgentInformationRoot as createRoot } from './helpers/agent-information-root'
import { focusFilterOptions } from './fixtures/focus-filter-menu'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { mainFocusPresentation } from '../src/renderer/src/lib/focus-tab-projection'
import { focusTimelineCurrentReference } from '../src/renderer/src/lib/focus-timeline-current'
import { resolveWorkbenchOccurrenceSelection, workbenchSelectionCatalog } from '../src/renderer/src/lib/desktop-focus-navigation'

// Global, Store, Lane, MainRow, grouping, parser and the open-only reader remain real.
// Session painting and the separate Timeline do not prove native geometry or Run health here.
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
vi.mock('../src/renderer/src/components/RecentFocusTimeline', () => ({ RecentFocusTimeline: () => null }))
const renders = vi.hoisted(() => ({ cards: {} as Record<string, number> }))
vi.mock('../src/renderer/src/components/AgentAvatar', async original => {
  const actual = await original<typeof import('../src/renderer/src/components/AgentAvatar')>()
  return { ...actual, AgentAvatar: (props: Parameters<typeof actual.AgentAvatar>[0]) => {
    // Transparent child counter: no MainRow replacement or alternative card implementation.
    if (props.sessionId && props.size === 18 && props.visible === false) {
      renders.cards[props.sessionId] = (renders.cards[props.sessionId] ?? 0) + 1
    }
    return createElement(actual.AgentAvatar, props)
  } }
})

type Agent = Extract<SessionSnapshot, { kind: 'agent' }>
const initial = useAppStore.getState(), A = 'density-a', B = 'density-b'
let root: Root | undefined, container: HTMLDivElement, input: HTMLInputElement, style: HTMLStyleElement, base: Agent
let width = 914
let observers: Array<{ callback: ResizeObserverCallback; target?: Element; disconnect: ReturnType<typeof vi.fn> }>
const flat = (text: string) => text.replace(/\s+/gu, ' ').trim()
const excerpt = (text: string) => flat(text).length > 800 ? `${flat(text).slice(0, 799).trimEnd()}…` : flat(text)
function agent(id: string, state: Agent['status']['state'] = 'working', source: Agent['status']['source'] = 'native-hook'): Agent {
  const { pendingInteraction: _pending, semanticStatus: _semantic, terminalCapability: _terminal, ...healthy } = base
  return { ...healthy, id, hostId: 'local', workspacePath: _hygiene_fixturePath("density/repo"),
    processState: state === 'disconnected' ? 'interrupted' : 'running',
    status: { state, source, observedAt: Date.now() },
    control: { ...base.control, hostId: 'local', agentSessionId: id, run: { runId: `${id}-original-run` } } }
}
const message = (id: string, kind: 'user_message' | 'assistant_message', content: string, time: number): AgentTimelineItem => ({
  id: `${id}-${kind}-${time}`, agentSessionId: id, kind, source: 'native-hook', status: 'complete', title: kind,
  content, createdAt: time, updatedAt: time
})
const timeline = (id: string, items: AgentTimelineItem[]): AgentTimelineSnapshot => ({ agentSessionId: id, revision: items.length + 1, items })
const tool = (id: string): AgentTimelineItem => ({ id: `${id}-tool`, agentSessionId: id, kind: 'tool_call', source: 'native-hook',
  status: 'complete', title: 'Bash', toolName: 'Bash', toolInput: JSON.stringify({ command: 'pnpm test --filter density' }), createdAt: _tailFixtureEpoch(0, 0, 3), updatedAt: _tailFixtureEpoch(0, 0, 3) })
const page = (id: string, items: AgentSessionHistoryPage['items'] = []): AgentSessionHistoryPage => ({
  agentSessionId: id, source: { providerId: 'claude', nativeSessionId: `${id}-native` }, items, nextCursor: null
})
const closes: Array<() => unknown | Promise<unknown>> = []
const mount = () => act(async () => root!.render(createElement(GlobalFocusSurface)))
const board = () => { const node = container.querySelector<HTMLElement>('.focus-project-board__live'); expect(node).not.toBeNull(); return node! }
const lane = () => { const node = board().querySelector<HTMLElement>('.focus-project-lanes__row'); expect(node).not.toBeNull(); return node! }
const groups = () => { const node = lane().querySelector<HTMLElement>('.focus-project-lanes__groups'); expect(node).not.toBeNull(); return node! }
const section = (bucket: string) => { const node = groups().querySelector<HTMLElement>(`[data-bucket="${bucket}"]`); expect(node).not.toBeNull(); return node! }
const card = (id = A) => { const node = container.querySelector<HTMLButtonElement>(`.focus-context[data-session-id="${id}"]`); expect(node).not.toBeNull(); return node! }
const preview = () => document.querySelector<HTMLElement>('.focus-context-hover')
const listObservers = () => observers.filter(observer => observer.target?.classList.contains('focus-project-lanes__rows'))
const notify = (observer: typeof observers[number]) => observer.callback([{ target: observer.target!,
  contentRect: new DOMRect(0, 0, width, 600) } as ResizeObserverEntry], {} as ResizeObserver)
async function seed(sessions: Agent[], timelines: Record<string, AgentTimelineSnapshot> = {}) {
  await act(async () => useAppStore.setState({ sessions, timelines, agentNames: Object.fromEntries(sessions.map(session => [session.id, `任务 ${session.id}`])) }))
}
async function open(id = A) {
  await act(async () => card(id).dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 0 })))
  await act(async () => new Promise<void>(resolve => setTimeout(resolve, 200)))
  await act(async () => vi.waitFor(() => expect(preview()).not.toBeNull()))
}
async function escape() {
  const panel = preview()!
  await act(async () => { panel.focus(); panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(preview()).toBeNull()
}
beforeEach(async () => {
  root = undefined
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); width = 914; observers = []; renders.cards = {}
  vi.stubGlobal('ResizeObserver', class {
    entry: typeof observers[number]
    constructor(callback: ResizeObserverCallback) { this.entry = { callback, disconnect: vi.fn() }; observers.push(this.entry) }
    observe = (target: Element) => {
      this.entry.target = target
      queueMicrotask(() => { if (!this.entry.disconnect.mock.calls.length) notify(this.entry) })
    }
    unobserve() {}
    disconnect = () => this.entry.disconnect()
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('focus-project-lanes__rows') ? width : 0
  })
  const originalRect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('focus-project-lanes__groups') ? new DOMRect(0, 0, width, 600) : originalRect.call(this)
  })
  Object.defineProperty(Element.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true })
  style = document.createElement('style')
  style.textContent = readStyleSheet('./focus.css')
    + '\n.focus-project-lanes__groups { padding: 2px; column-gap: 2px } .focus-context-group__cards { column-gap: 2px }'
  document.head.append(style)
  const config = await api.config.get(), snapshot = await api.sessions.snapshot()
  const found = snapshot.sessions.find((session): session is Agent => session.kind === 'agent')
  expect(found).toBeDefined(); base = found!
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: _hygiene_fixturePath("density/repo") })
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'repository', icon: null })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([])
  vi.spyOn(api.sessions, 'historyPage').mockImplementation(async control => page(control.agentSessionId))
  vi.spyOn(api.sessions, 'observeHistory').mockImplementation(async control => ({ agentSessionId: control.agentSessionId,
    source: { providerId: 'claude', nativeSessionId: `${control.agentSessionId}-native` }, dispose: vi.fn() }))
  useAppStore.setState({ ...initial, loading: false, config: { ...config, workspaces: [{ id: 'density', name: '长项目名 · 原身份',
    hostId: 'local', path: _hygiene_fixturePath("density/repo"), kind: 'folder' }] }, sessions: [], timelines: {}, tabs: {}, layouts: {}, providerCatalog: [],
    mainSurface: 'agents', agentNames: {}, spaceObjectIcons: {}, workspaceFileRevisions: {}, scratchTopicSnapshots: {},
    agentComposerDrafts: { [A]: 'Original unsent draft' }, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } }, true)
  container = document.createElement('div'); input = document.createElement('input'); input.value = 'Original input selection'
  document.body.append(container, input); root = createRoot(container); input.focus(); input.setSelectionRange(2, 8)
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  await act(async () => new Promise<void>(resolve => setTimeout(resolve, 0)))
  for (const close of closes.splice(0).reverse()) await close()
  container?.remove(); input?.remove(); style?.remove(); document.getElementById('agentmux-window-overlay-host')?.remove()
  useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it('uses five readable slots at 914 while interrupted tasks remain in the original Recovery group', async () => {
  const sessions = [...Array.from({ length: 7 }, (_, i) => agent(`work-${i}`)), agent('result', 'done'),
    ...Array.from({ length: 6 }, (_, i) => agent(`idle-${i}`, 'running', 'run-process')), agent('offline-a', 'disconnected'), agent('offline-b', 'disconnected')]
  await seed(sessions, { result: timeline('result', [message('result', 'assistant_message', 'Recorded result', _tailFixtureEpoch(0, 0, 2))]) }); await mount()
  expect(groups().querySelectorAll('.focus-context')).toHaveLength(16)
  expect([...groups().children].map(node => (node as HTMLElement).dataset.bucket)).toEqual(['working', 'results', 'idle'])
  expect(groups().dataset.focusCardSlots).toBe('5'); expect(groups().dataset.focusMaxRows).toBe('4')
  expect(['working', 'results', 'idle'].map(bucket => Number(section(bucket).style.getPropertyValue('--focus-card-columns')))).toEqual([2, 1, 2])
  for (const [bucket, count] of [['working', 7], ['results', 1], ['idle', 8]] as const) {
    const group = section(bucket), columns = Number(group.style.getPropertyValue('--focus-card-columns'))
    const cardWidth = (parseFloat(group.style.getPropertyValue('--focus-group-width')) - (columns - 1) * 2) / columns
    expect(cardWidth).toBeGreaterThanOrEqual(180); expect(cardWidth).toBeLessThanOrEqual(320)
    expect(group.querySelector('.focus-context-group__count')).toBeNull()
    expect(lane().querySelector(`.focus-project-lanes__status-rail [data-bucket="${bucket}"] .focus-context-group__count`)?.textContent).toBe(String(count))
    expect([...group.querySelectorAll<HTMLElement>('.focus-context')].map(node => node.dataset.sessionId)).toEqual(sessions.filter(session => bucket === 'working' ? session.id.startsWith('work-') : bucket === 'results' ? session.id === 'result' : session.id.startsWith('idle-') || session.id.startsWith('offline-')).map(session => session.id))
  }
  const rail = lane().querySelector<HTMLElement>('.focus-project-lanes__status-rail')!
  expect([...rail.children].map(node => (node as HTMLElement).dataset.bucket)).toEqual(['working', 'results', 'idle'])
  expect(lane().querySelector('.focus-group-total')?.textContent).toBe('16')
  expect(rail.querySelector('.focus-disconnected-entry')).toBeNull()
  expect(rail.querySelectorAll('.focus-context')).toHaveLength(0); expect(groups().querySelector('[data-bucket="disconnected"]')).toBeNull()
  const before = useAppStore.getState(), options = await focusFilterOptions(container, 'state')
  expect(options.map(option => option.text)).toEqual(['All states', 'Attention · 0', 'Working · 7', 'Results · 1', 'Idle / Unknown · 8', 'Activity unknown · 6', 'Needs recovery · 2'])
  expect(useAppStore.getState().sessions.map(session => session.control)).toEqual(before.sessions.map(session => session.control))
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts); expect(listObservers()).toHaveLength(1)
  for (const budget of [912, 971, 972]) {
    width = budget; await act(async () => notify(listObservers()[0]!))
    expect(groups().dataset.focusCardSlots).toBe('5'); expect(groups().dataset.focusMaxRows).toBe('4')
    expect(['working', 'results', 'idle'].map(bucket => Number(section(bucket).style.getPropertyValue('--focus-card-columns')))).toEqual([2, 1, 2])
    expect(groups().querySelectorAll('.focus-context')).toHaveLength(16)
  }
})

it('keeps both Working and Recovery cards bounded across width changes without replacing the original input or workface', async () => {
  width = 2000; await seed([agent(A), agent('offline', 'disconnected')]); await mount()
  expect([...groups().children].map(node => (node as HTMLElement).dataset.bucket)).toEqual(['working','idle'])
  expect(section('working').style.getPropertyValue('--focus-group-width')).toBe('320px')
  const original=card(), recovered=container.querySelector('[data-session-id="offline"]'), before=useAppStore.getState()
  expect(recovered?.parentElement?.querySelector('.focus-context__recovery-route')?.textContent).toBe('Recovery unconfirmed')
  expect(recovered?.getAttribute('aria-label')).toContain('Run interrupted')
  width=320; await act(async()=>notify(listObservers()[0]!))
  for(const bucket of ['working','idle']) { expect(Number(section(bucket).style.getPropertyValue('--focus-card-columns'))).toBe(1);expect(parseFloat(section(bucket).style.getPropertyValue('--focus-group-width'))).toBeLessThanOrEqual(320) }
  expect(card()).toBe(original);expect(container.querySelector('[data-session-id="offline"]')).toBe(recovered)
  expect(useAppStore.getState().sessions).toBe(before.sessions);expect(useAppStore.getState().agentFocus).toBe(before.agentFocus);expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

it('keeps mixed unknown and interrupted facts in one Recovery group and preserves the original card across sparse transitions', async()=>{
  const unknown=agent(A,'running','run-process')
  await seed([unknown,agent('offline-1','disconnected'),agent('offline-2','disconnected')]);await mount()
  const group=section('idle'), header=lane().querySelector<HTMLElement>('.focus-group-count[data-bucket=idle]')!
  expect(header.textContent).toContain('Activity unknown');expect(header.getAttribute('aria-label')).toContain('Activity unknown 3');expect(header.getAttribute('aria-label')).toContain('Recovery 2')
  expect(group.querySelectorAll('.focus-context')).toHaveLength(3);expect(card().dataset.activity).toBe('unknown')
  const original=card(),parent=original.parentElement
  await seed([unknown,agent(B,'done'),agent('offline-1','disconnected'),agent('offline-2','disconnected')]);expect(card()).toBe(original);expect(card().parentElement).toBe(parent)
  await seed([unknown]);expect(card()).toBe(original);expect(card().parentElement).toBe(parent);expect(section('idle').dataset.focusSparse).toBe('true')
})

it('keeps the actual rename input and exact menu target across 1 to 2 to 1 and a filtered single card', async () => {
  await seed([agent(A)]); await mount()
  const original = card(), parent = original.parentElement, group = parent!.parentElement, holder = group!.parentElement, slot = original.closest('.focus-context-card')
  await act(async () => original.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'F10', shiftKey: true })))
  const menu = document.querySelector<HTMLElement>('.focus-context-menu')!; expect(menu).not.toBeNull(); expect(menu.dataset.agentSessionId).toBe(A)
  await seed([agent(A), agent(B)]); expect(card()).toBe(original); expect(document.querySelector('.focus-context-menu')).toBe(menu)
  await seed([agent(A)]); expect(card()).toBe(original); expect(document.querySelector('.focus-context-menu')).toBe(menu)
  const rename = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent==='Rename Agent')!; expect(rename).not.toBeNull()
  await act(async () => { rename.focus(); rename.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })) })
  const editing = container.querySelector<HTMLInputElement>('.focus-context__rename')!; expect(editing).not.toBeNull()
  await act(async () => { const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; setter.call(editing, 'Original ongoing edit'); editing.dispatchEvent(new Event('input', { bubbles: true })); editing.setSelectionRange(3, 9) })
  const caret = [editing.selectionStart,editing.selectionEnd], editingParent = editing.parentElement
  await seed([agent(A), agent(B)]); expect(container.querySelector('.focus-context__rename')).toBe(editing); expect(editing.value).toBe('Original ongoing edit'); expect([editing.selectionStart,editing.selectionEnd]).toEqual(caret)
  await seed([agent(A)]); expect(container.querySelector('.focus-context__rename')).toBe(editing); expect(editing.parentElement).toBe(editingParent); expect(slot).not.toBeNull(); expect(editing.closest('.focus-context-card')).toBe(slot); expect(group!.parentElement).toBe(holder)
  await act(async () => editing.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  expect(card().parentElement!.parentElement).toBe(group)
  await seed([agent(A), agent(B)])
  const search = container.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
  await act(async () => { const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!;setter.call(search,A);search.dispatchEvent(new Event('input',{bubbles:true})) })
  expect(groups().querySelectorAll('.focus-context')).toHaveLength(1);expect(section('working').dataset.focusSparse).toBe('true');expect(card().parentElement).toBe(parent)
})

it('keeps a pinned hover record and zero unrelated cost through the single-card presentation transition', async () => {
  await seed([agent(A)], { [A]: timeline(A,[message(A,'assistant_message','Original retained sparse reply',_tailFixtureEpoch(0, 0, 10))]) });await mount();await open()
  const original=card(), reply=preview()!.querySelector('.focus-context-hover__recap p')!,range=document.createRange();range.selectNodeContents(reply);window.getSelection()!.removeAllRanges();window.getSelection()!.addRange(range)
  const selection=window.getSelection()!.toString(), parent=original.parentElement
  await act(async()=>useAppStore.setState(state=>({sessions:[...state.sessions,agent(B)]})))
  expect(card()).toBe(original);expect(card().parentElement).toBe(parent);expect(preview()!.querySelector('.focus-context-hover__recap p')).toBe(reply);expect(window.getSelection()!.toString()).toBe(selection)
  await act(async()=>useAppStore.setState(state=>({sessions:state.sessions.filter(session=>session.id!==B)})))
  expect(card()).toBe(original);expect(preview()!.querySelector('.focus-context-hover__recap p')).toBe(reply)
  const compute=vi.spyOn(allocation,'allocateFocusLaneColumns'),partition=vi.spyOn(projection,'groupFocusContexts'),history=vi.mocked(api.sessions.historyPage),catalogue=vi.spyOn(api.sessions,'historySources'),icons=vi.mocked(api.workspaces.appearance),before={renders:{...renders.cards},reads:history.mock.calls.length,icons:icons.mock.calls.length}
  expect(before.renders[A]).toBeGreaterThan(0)
  for(let i=0;i<50;i++)await act(async()=>useAppStore.setState(state=>({agentNames:{...state.agentNames,unrelated:`outside-${i}`}})))
  expect(compute).not.toHaveBeenCalled();expect(partition).not.toHaveBeenCalled();expect(renders.cards).toEqual(before.renders);expect(history.mock.calls.length).toBe(before.reads);expect(icons.mock.calls.length).toBe(before.icons);expect(catalogue).not.toHaveBeenCalled();expect(card()).toBe(original)
  if(process.env.AGENTMUX_SPARSE_PREFLIGHT_FACTS)appendFileSync(process.env.AGENTMUX_SPARSE_PREFLIGHT_FACTS,JSON.stringify({sparseCardCount:1,positiveCardRenders:before.renders[A],unrelatedAllocationDelta:compute.mock.calls.length,unrelatedPartitionDelta:partition.mock.calls.length,unrelatedReadDelta:history.mock.calls.length-before.reads,unrelatedIconDelta:icons.mock.calls.length-before.icons,unrelatedCatalogueDelta:catalogue.mock.calls.length,preservedRange:window.getSelection()!.toString()===selection})+'\n')
})

it('shows a complete wrapper body as the ordinary recap while raw aria/hover and unrecognized source bytes remain intact', async () => {
  const body = '已核 src/scroll-anchor.ts，保留原草稿与正文选区。'.repeat(20)
  const wrapped = `<bagakit-msg type="result" name="${'Declared only'.repeat(28)}" time="${_hygiene_fixtureIso(24112800000, 'zone-second', 480)}">${body}</bagakit-msg>`
  expect(wrapped.length).toBeGreaterThan(800); expect(parseAgentMuxMessagePrefix(wrapped)?.body).toBe(body)
  await seed([agent(A)], { [A]: timeline(A, [message(A, 'assistant_message', wrapped, _tailFixtureEpoch(0, 0, 2)), tool(A)]) }); await mount()
  const original = useAppStore.getState().timelines[A]!
  expect(card().querySelector('.focus-context__recap > span')?.textContent).toBe(body)
  expect(card().querySelector('.focus-context__activity')).toBeNull()
  expect(card().getAttribute('aria-label')).toContain(excerpt(wrapped)); expect(card().getAttribute('aria-label')).toContain('Bash pnpm test --filter density')
  expect(card().querySelector('.focus-context__recap')?.getAttribute('title')).toBe('Last reply observation (timeline)')
  // HappyDOM does not compute this vendor property. The real CSS and real matching
  // Row seam are bound here; compiled captures own physical two-line readability.
  expect(style.textContent).toMatch(/\.focus-context__recap > span\s*\{[^}]*-webkit-line-clamp:\s*var\(--focus-reply-lines, 2\)\s*;/u)
  expect(api.sessions.historyPage).not.toHaveBeenCalled(); await open()
  expect(preview()?.querySelector('.focus-context-hover__recap p')?.textContent).toBe(excerpt(body))
  expect(useAppStore.getState().timelines[A]!.items[0]!.content).toBe(wrapped)
  expect(card().getAttribute('aria-label')).toContain(excerpt(wrapped))
  await act(async () => preview()!.querySelector<HTMLButtonElement>('.agent-information-reader__facts')!.click())
  await act(async () => [...preview()!.querySelectorAll<HTMLButtonElement>('.agent-information-details__tabs button')].find(button => button.textContent === 'Source')!.click())
  expect(preview()?.textContent).toContain('Bash pnpm test --filter density')
  await act(async () => preview()!.querySelector<HTMLButtonElement>('[aria-label="Back to original content"]')!.click())
  expect(document.activeElement).toBe(preview()!.querySelector('.agent-information-reader__reading'))
  expect(useAppStore.getState().timelines[A]).toBe(original); expect(original.items[0]!.content).toBe(wrapped); await escape()
  const unrecognized = [
    ("[Message from Agent declared]\n<bagakit-msg type=\"result\" name=\"Unknown\" time=\"" + _hygiene_fixtureIso(24141600000, "second") + "\"><unknown>原未知结构</unknown></bagakit-msg>"),
    ("[Message from Agent declared]\n<bagakit-msg type=\"result\" name=\"Incomplete\" time=\"" + _hygiene_fixtureIso(24141600000, "second") + "\">原未闭合结构"),
    ("```text\n[Message from Agent declared]\n<bagakit-msg type=\"result\" name=\"Code\" time=\"" + _hygiene_fixtureIso(24141600000, "second") + "\">原代码引用</bagakit-msg>\n```")
  ]
  for (const [index, raw] of unrecognized.entries()) {
    expect(parseAgentMuxMessagePrefix(raw)).toBeNull()
    await act(async () => useAppStore.setState({ timelines: { [A]: { ...timeline(A, [message(A, 'assistant_message', raw, _tailFixtureEpoch(0, 0, 4 + index))]), revision: original.revision + index + 1 } } }))
    const snippet = card().querySelector('.focus-context__recap > span')!
    expect(snippet.textContent).toBe(raw.startsWith('```') ? raw.split('\n').slice(1, -1).join('\n') : raw)
    expect(card().getAttribute('aria-label')).toContain(excerpt(raw)); expect(useAppStore.getState().timelines[A]!.items[0]!.content).toBe(raw)
  }
})

it('distinguishes idle completion without a result, unknown activity and a recorded result without changing state or selection identity', async () => {
  const sessions = [agent('idle-done', 'done'), agent('unknown', 'running', 'run-process'), agent('result', 'done')]
  await seed(sessions, { unknown: timeline('unknown', [message('unknown', 'assistant_message', 'Held reply, activity remains unknown', _tailFixtureEpoch(0, 0, 2))]),
    result: timeline('result', [message('result', 'assistant_message', 'Recorded result', _tailFixtureEpoch(0, 0, 2))]) })
  const tab = createWorkbenchTab('density-exact-tab', { regionId: 'density-exact-region', workspaceId: 'density',
    kind: 'agent', phase: 'attached', sessionId: 'unknown' })
  const reference = { displayWorkspaceId: 'density', groupId: 'density-exact-group', tabId: tab.id, regionId: 'density-exact-region' }
  useAppStore.setState({ tabs: { [tab.id]: tab }, layouts: { density: createWorkspaceLayout(reference.groupId, [tab.id]) },
    activeWorkspaceId: 'density', workbenchSpaceSelection: null })
  const initialState = useAppStore.getState()
  const expectedChoice = resolveWorkbenchOccurrenceSelection(initialState, workbenchSelectionCatalog(initialState),
    { workspaceId: reference.displayWorkspaceId, groupId: reference.groupId, tabId: reference.tabId, regionId: reference.regionId }, 'navigation')
  function MainFocusFixture() {
    const state = useAppStore(), catalog = workbenchSelectionCatalog(state)
    const select = (target: typeof reference) => state.selectMainRegion(target, state.workbenchSpaceSelection)
    const presentation = mainFocusPresentation(state.workbenchSpaceSelection, state.tabs, catalog, select)
    const currentReference = focusTimelineCurrentReference(state.workbenchSpaceSelection,
      state.workbenchSpaceSelection ? state.layouts[state.workbenchSpaceSelection.workspaceId] : undefined, state.tabs, catalog)
    return <GlobalFocusSurface presentation={presentation} currentReference={currentReference} workspaceOpen={Boolean(state.workbenchSpaceSelection)}
      onSelectContext={state.focusExecutionSession} onSelectLocation={select} />
  }
  await act(async () => root!.render(createElement(MainFocusFixture)))
  expect(card('idle-done').dataset).toMatchObject({ state: 'done', bucket: 'idle', activity: 'idle' })
  expect(card('unknown').dataset).toMatchObject({ state: 'running', bucket: 'idle', activity: 'unknown' })
  expect(card('result').dataset).toMatchObject({ state: 'done', bucket: 'results', activity: 'idle' })
  expect(card('idle-done').closest('.focus-context-card')!.querySelector('[data-focus-state-icon="idle"]')).not.toBeNull()
  expect(card('unknown').closest('.focus-context-card')!.querySelector('[data-focus-state-icon="unknown"]')).not.toBeNull()
  expect(card('result').closest('.focus-context-card')!.querySelector('[data-focus-state-icon="results"]')).not.toBeNull()
  expect(card('idle-done').querySelector('.status__dot')).toBeNull(); expect(card('unknown').querySelector('.status__dot')).toBeNull()
  expect(card('idle-done').textContent).toContain('No result observed'); expect(card('unknown').textContent).toContain('Held reply, activity remains unknown')
  expect(card('idle-done').matches(".focus-context[data-bucket='idle']")).toBe(true)
  expect(style.textContent).toMatch(/\.focus-context\[data-bucket='idle'\] \.focus-context__state\s*\{\s*color:\s*var\(--text-3\)\s*;/u)
  const controls = sessions.map(session => session.control), draft = useAppStore.getState().agentComposerDrafts
  await act(async () => card('unknown').click())
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe('unknown'); expect(card('unknown').getAttribute('aria-pressed')).toBe('true')
  expect(useAppStore.getState().agentFocus.execution.reference).toEqual(reference)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(expectedChoice)
  expect(card('result').dataset.bucket).toBe('results'); expect(useAppStore.getState().sessions.map(session => session.control)).toEqual(controls)
  expect(useAppStore.getState().agentComposerDrafts).toBe(draft)
})

it('keeps attention instructions visible and preserves both service reasons and retained recaps on neutral cards', async () => {
  const permission: Agent = { ...agent('permission'), pendingInteraction: { kind: 'permission', id: 'permission-request', agentSessionId: 'permission',
    title: 'Allow editing src/density.ts?', options: [{ id: 'once', label: 'Allow once', kind: 'allow-once' }],
    evidence: { source: 'native-hook', observedAt: _tailFixtureEpoch(0, 0, 2), run: { runId: 'permission-original-run' } } } }
  const question: Agent = { ...agent('question'), pendingInteraction: { kind: 'question', id: 'question-request', agentSessionId: 'question',
    questions: [{ id: 'choice', prompt: 'Ship stable or canary?', options: [{ id: 'stable', label: 'Stable' }] }],
    evidence: { source: 'native-hook', observedAt: _tailFixtureEpoch(0, 0, 2), run: { runId: 'question-original-run' } } } }
  const failure = { ...agent('failure', 'error'), status: { state: 'error' as const, source: 'native-hook' as const, observedAt: _tailFixtureEpoch(0, 0, 2), detail: 'Attachment failed; original Run retained' } }
  const connection = { ...agent('connection', 'disconnected'), processState: 'running' as const,
    status: { state: 'disconnected' as const, source: 'native-hook' as const, observedAt: _tailFixtureEpoch(0, 0, 2), detail: 'Connection lost; current execution unconfirmed' } }
  const mote = { ...agent('unconfirmed', 'running', 'run-process'), workspacePath: _hygiene_fixturePath("unconfirmed-mote/topic--launcher--unconfirmed") }
  // The original directory owner confirms this exact address, while its read
  // error leaves Topic/Mote classification unknown; cwd spelling is not proof.
  const scratch = { id: '__scratch__', name: 'Scratch', hostId: 'local', path: _hygiene_fixturePath("unconfirmed-mote"), kind: 'folder' as const }
  const unknownTopic = { id: 'unconfirmed', title: 'Unconfirmed object', directoryPath: 'topic--launcher--unconfirmed', topicPath: 'topic--launcher--unconfirmed/topic.md', summary: '', confirmedDirectoryPaths: [mote.workspacePath], readError: 'Metadata read failed; object kind unknown', collaborators: [] }
  vi.mocked(api.scratch.listTopics).mockResolvedValue([unknownTopic])
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [...state.config!.workspaces, scratch] }, scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 0, topics: [unknownTopic], error: null, reading: false } } })))
  const sessions = [permission, question, failure, connection, mote]
  await seed(sessions, Object.fromEntries(sessions.map(session => [session.id, timeline(session.id, [message(session.id, 'assistant_message', 'Old recap remains held', _tailFixtureEpoch(0, 0, 2))])])))
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [...state.config!.workspaces,
    { id: '__scratch__', name: 'Topics', hostId: 'local', kind: 'folder', path: _hygiene_fixturePath("unconfirmed-mote") }] } })))
  await mount(); expect(board().querySelectorAll('.focus-context')).toHaveLength(5)
  for (const [id, detail] of [['permission', 'Allow editing src/density.ts?'], ['question', 'Ship stable or canary?'],
    ['failure', 'Attachment failed; original Run retained']] as const) {
    expect(card(id).querySelector('.focus-context__detail')?.textContent).toBe(detail)
    expect(card(id).querySelector('.focus-context__recap')).toBeNull(); expect(card(id).getAttribute('aria-label')).toContain('Old recap remains held')
  }
  expect(card('permission').dataset.bucket).toBe('attention'); expect(card('question').dataset.bucket).toBe('attention')
  expect(card('failure').dataset.bucket).toBe('attention'); expect(card('connection').closest('[data-bucket="idle"]')).not.toBeNull()
  expect(card('unconfirmed').querySelector('.focus-context__recap')?.textContent).toBe('Old recap remains held')
  expect(card('connection').querySelector('.focus-context__recap')?.textContent).toBe('Old recap remains held')
  expect(card('connection').getAttribute('aria-label')).toContain('Connection lost; current execution unconfirmed')
  expect(card('unconfirmed').getAttribute('aria-label')).toContain('Mote identity is not confirmed')
  expect(sessions.every(session => !card(session.id).disabled)).toBe(true)
  expect(useAppStore.getState().sessions.map(session => session.control)).toEqual(sessions.map(session => session.control))
})

it('holds the latest six native and captured inputs through unrelated churn and rejects a reflow click on another SID', async () => {
  const native = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'original-input', sessionId: 'native-main',
    timestamp: new Date(_tailFixtureEpoch(0, 0, 9)).toISOString(), message: { role: 'user', content: 'Native input' } }]), { agentSessionId: A })
  closes.push(native.close)
  const captured = Array.from({ length: 7 }, (_, i) => ({ ...message(A, 'user_message', `Request ${i}`, _tailFixtureEpoch(0, 0, (i + 1) * 2)), source: 'user' as const, authorHuman: true }))
  for (const item of captured) await native.store.applyTimelineMutation({ type: 'append', agentSessionId: A, item })
  const source = agent(A)
  await seed([{ ...source, providerId: native.session.providerId, executorId: native.session.executorId, control: { ...source.control, run: native.session.run } }, agent(B)],
    { [A]: timeline(A, [...captured, message(A, 'assistant_message', 'Original response', _tailFixtureEpoch(0, 0, 20))]) })
  await desktopConversationReadBridge(native, closes)
  await mount(); expect(api.workspaces.listBranches).toHaveBeenCalled(); expect(api.workspaces.appearance).toHaveBeenCalled()
  expect(renders.cards[A]).toBeGreaterThan(0); expect(renders.cards[B]).toBeGreaterThan(0)
  const allocate = vi.spyOn(allocation, 'allocateFocusLaneColumns'), partition = vi.spyOn(projection, 'groupFocusContexts')
  const timelineRead = vi.spyOn(api.sessions, 'timeline'), catalog = vi.spyOn(api.sessions, 'historySources')
  const original = card(), sibling = card(B), before = useAppStore.getState(); await open()
  const inputs = () => [...preview()!.querySelectorAll<HTMLElement>('[data-hover-input-id]')]
  await waitForAgentCardReading(() => expect(inputs()).toHaveLength(6))
  const entries = inputs()
  expect(entries.map(entry => entry.querySelector('p')?.textContent)).toEqual(['Request 2', 'Request 3', 'Native input', 'Request 4', 'Request 5', 'Request 6'])
  expect(new Set(entries.map(entry => entry.dataset.hoverInputId)).size).toBe(6)
  expect(preview()!.textContent).toContain('Original response')
  expect(api.sessions.historyPage).not.toHaveBeenCalled()
  const reads = vi.mocked(api.conversation.readAgentConversation).mock.calls
  expect(reads.length).toBeGreaterThan(0)
  expect(reads.every(([request]) => request.agentSessionId === A && request.hostId === source.hostId)).toBe(true)
  const readCount = reads.length
  const branchReads = vi.mocked(api.workspaces.listBranches).mock.calls.length, iconReads = vi.mocked(api.workspaces.appearance).mock.calls.length
  const reply = preview()!.querySelector('.focus-context-hover__recap p')!, range = document.createRange(); range.selectNodeContents(reply)
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range)
  const counts = { ...renders.cards }
  for (let i = 0; i < 20; i++) await act(async () => useAppStore.setState(state => ({
    sessions: state.sessions.map(session => ({ ...session, latestOutputBytes: session.latestOutputBytes + 1, status: { ...session.status, observedAt: session.status.observedAt + 1 } })),
    agentNames: { ...state.agentNames, 'not-a-context': `Unrelated ${i}` }
  })))
  expect(allocate).not.toHaveBeenCalled(); expect(partition).not.toHaveBeenCalled(); expect(renders.cards).toEqual(counts)
  expect(api.workspaces.listBranches).toHaveBeenCalledTimes(branchReads); expect(api.workspaces.appearance).toHaveBeenCalledTimes(iconReads)
  expect(timelineRead).not.toHaveBeenCalled(); expect(catalog).not.toHaveBeenCalled(); expect(api.sessions.historyPage).not.toHaveBeenCalled()
  expect(api.conversation.readAgentConversation).toHaveBeenCalledTimes(readCount)
  expect(inputs()).toEqual(entries)
  expect(card()).toBe(original); expect(card(B)).toBe(sibling); expect(preview()!.querySelector('.focus-context-hover__recap p')).toBe(reply)
  expect(window.getSelection()!.toString()).toBe('Original response'); expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 8]); expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  await act(async () => { window.getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
  await escape(); await act(async () => original.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })))
  width = 320; await act(async () => notify(listObservers()[0]!))
  expect(allocate).toHaveBeenCalled(); expect(partition).toHaveBeenCalled()
  await act(async () => sibling.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBeNull()
  await act(async () => { sibling.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); sibling.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })) })
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(B)
  const activeObserver = listObservers().find(observer => observer.disconnect.mock.calls.length === 0)!
  expect(activeObserver).toBeDefined(); await act(async () => root!.render(<GlobalFocusSurface visible={false} />))
  expect(activeObserver.disconnect).toHaveBeenCalledOnce(); expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})
