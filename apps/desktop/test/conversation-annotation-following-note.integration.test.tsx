const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { parseConversationQuote, readConversationRecordLocation } from '@agentmux/core/conversation-quote'
import type { AgentMuxSpaceControlRequest } from '@agentmux/core/control'
import { createWorkspaceLayout } from '@agentmux/layout'
import { act, type ReactNode } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { AgentSessionHistoryPage, AgentTimelineSnapshot } from '@agentmux/core'
import type { AppConfig, SessionSnapshot } from '../src/shared/contracts'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { agentSessionPresentationIndex } from '../src/renderer/src/lib/session-presentation'
import { takeComposerDraftEdits } from '../src/renderer/src/lib/composer-draft-edits'
import { checkpointSideQuestionDrafts } from '../src/renderer/src/lib/side-question-draft'
import { testWorkbenchUserState } from './helpers/workbench-user-state-fixture'
import type { SideQuestionDraftOwner } from '../src/shared/side-question-draft'

const positioning = vi.hoisted(() => ({ held: false, release: [] as Array<() => void>, referenceUpdates: new Set<() => void>() }))
vi.mock('@floating-ui/dom', async importOriginal => {
  const actual = await importOriginal<typeof import('@floating-ui/dom')>()
  return { ...actual, computePosition: (...args: Parameters<typeof actual.computePosition>) => actual.computePosition(...args).then(result =>
    positioning.held ? new Promise<typeof result>(resolve => positioning.release.push(() => resolve(result))) : result),
  autoUpdate: (...args: Parameters<typeof actual.autoUpdate>) => {
    positioning.referenceUpdates.add(args[2])
    const stop = actual.autoUpdate(...args)
    return () => { positioning.referenceUpdates.delete(args[2]); stop() }
  } }
})

// Actual Store, native input projection, SessionPane, Activity, History and shared
// message; only transport and unrelated process/chrome leaves are controlled.
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => <div data-leaf="terminal" /> }))
vi.mock('../src/renderer/src/components/AgentSessionComposer', () => ({ AgentSessionComposer: ({ sessionId }: { sessionId: string }) => <div data-leaf="composer" data-session={sessionId} /> }))
vi.mock('../src/renderer/src/components/AgentRegionHeader', () => ({ AgentRegionHeader: ({ onHistory }: { onHistory?: () => void }) => <header>{onHistory ? <button onClick={onHistory}>History</button> : null}</header> }))
vi.mock('../src/renderer/src/components/SessionResultReview', () => ({ SessionResultReview: () => null }))
vi.mock('../src/renderer/src/components/AgentLifecycleFeedback', () => ({ AgentLifecycleFeedback: () => null }))
vi.mock('../src/renderer/src/components/OpenDestinationBar', async importOriginal => ({
  ...await importOriginal<typeof import('../src/renderer/src/components/OpenDestinationBar')>(), OpenDestinationPopover: () => null
}))
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'
import { SessionPane } from '../src/renderer/src/components/SessionPane'

const TEXT = 'First repeated phrase, then repeated phrase.\n\nA second paragraph with **real emphasis**.'
const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private fixture' }], executors: { codex: { label: 'Fixture', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } }, workspaces: [{ id: 'ws', name: 'Fixture', hostId: 'local', path: _hygiene_fixturePath("fixture"), kind: 'folder' }], appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
function agent(id: string): Extract<SessionSnapshot, { kind: 'agent' }> { return { id, kind: 'agent', hostId: 'local', workspacePath: _hygiene_fixturePath("fixture"), label: id, providerId: 'codex', executorId: 'codex', agentSessionUpdatedAt: 1, promptSubmissionPredecessor: null, createdAt: 1, updatedAt: 1, processState: 'running', status: { state: 'running', source: 'run-process', observedAt: 1 }, latestOutputBytes: 0, capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' }, control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: `run-${id}` } } } }
function page(id: string): AgentSessionHistoryPage { return { agentSessionId: id, source: { providerId: 'codex', nativeSessionId: `native-${id}` }, items: [{ id: 'native-text-original', kind: 'user-message', contentParts: [{ kind: 'text', text: TEXT }] }], nextCursor: null } }
function timeline(id: string): AgentTimelineSnapshot { return { agentSessionId: id, revision: 1, items: [{ id: 'live-original-id', agentSessionId: id, kind: 'assistant_message', status: 'complete', source: 'native-hook', title: 'Private message', createdAt: 1, updatedAt: 1, content: TEXT }] } }
function pane(id = 'a', readOnly = false, visible = true) { return <SessionPane sessionId={id} surfaceKind="agent" interactiveResize={false} visible={visible} readOnly={readOnly} linkOrigin={{ workspaceId: 'ws', tabGroupId: 'group', tabId: 'tab', regionId: 'region' }} /> }
const initial = useAppStore.getState()
let host: HTMLDivElement, root: Root, writers: MockInstance[]
let nativePage: AgentSessionHistoryPage
let reading: Awaited<ReturnType<typeof conversationPagePortFixture>> | undefined
let rectTop = 100
async function flush() { await act(async () => { for (let n = 0; n < 15; n++) await Promise.resolve() }) }
function originalSnapshotToggle(recordId: string) {
  return host.querySelector<HTMLButtonElement>(`[data-captured-reply-observation="${recordId}"] > .conversation-reply-observation__controls button[aria-controls]`)
}
async function render(node: ReactNode) {
  const first = !reading
  if (first) {
    reading = await conversationPagePortFixture({ hostId: 'local', agentSessionId: 'a' }, nativePage.source, async () => nativePage)
    await reading.publishCaptured(useAppStore.getState().timelines.a!.items)
  }
  await act(async () => root.render(node)); await flush()
  if (first) {
    const items = useAppStore.getState().timelines.a!.items
    const disclosures = await vi.waitFor(async () => {
      await flush()
      const rows = items.map(item => originalSnapshotToggle(item.id)).filter(row => row !== null)
      expect(rows, host.textContent ?? '').toHaveLength(items.length)
      return rows
    })
    for (const trigger of disclosures) {
      if (trigger.getAttribute('aria-expanded') !== 'true') await click(trigger)
    }
    await vi.waitFor(async () => { await flush(); expect(host.querySelector('.log-turn__body p')).not.toBeNull() })
  }
}
function button(label: string, scope: ParentNode = document) { const found = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === label); expect(found, label).toBeDefined(); return found! }
async function click(el: HTMLButtonElement) { await act(async () => { el.focus(); el.click() }); await flush() }
function body(scope: ParentNode = host) { const found = scope.querySelector<HTMLElement>('.log-turn__body'); expect(found).not.toBeNull(); return found! }
async function select(el: HTMLElement, start = 28, end = 43, annotate = true) {
  const node = el.querySelector('p')!.firstChild!
  const range = document.createRange(); range.setStart(node, start); range.setEnd(node, end)
  const selection = window.getSelection()!
  await act(async () => {
    selection.removeAllRanges(); selection.addRange(range)
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  }); await flush()
  expect(selection.toString()).toBe('repeated phrase')
  if (annotate) await click(button('批注', document.querySelector('[role=toolbar]')!))
  return { node, range }
}
async function typeNote(value = 'Keep this exact target') {
  const toolbar = document.querySelector('[role=toolbar]'); if (toolbar) await click(button('批注', toolbar))
  const textarea = document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')
  expect(textarea).not.toBeNull()
  await act(async () => { const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!; setter.call(textarea, value); textarea!.dispatchEvent(new Event('input', { bubbles: true })) }); await flush()
}
async function scrollTo(top: number) {
  rectTop = top
  await act(async () => host.querySelector('.activity-feed')!.dispatchEvent(new Event('scroll')))
  await flush()
}
function appendedQuote() {
  const draft = useAppStore.getState().agentComposerDrafts.a!
  const prefix = 'Existing draft\n\n\n'
  expect(draft.startsWith(prefix)).toBe(true)
  return parseConversationQuote(draft.slice(prefix.length))
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); rectTop = 100; positioning.held = false; positioning.release = []; positioning.referenceUpdates.clear(); localStorage.clear()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  useAppStore.setState({ config, sessions: [agent('a')], pendingAgentLaunches: {}, recoveryCandidates: [], runtimeOwnershipWarnings: [], viewModes: { a: 'activity' }, timelines: { a: timeline('a') }, agentNames: {}, agentComposerDrafts: { a: 'Existing draft\n' }, agentSteerQueues: {} })
  nativePage = { ...page('a'), items: [] }
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  writers = [vi.spyOn(api.sessions, 'submitPrompt'), vi.spyOn(api.sessions, 'write'), vi.spyOn(api.sessions, 'resume'), vi.spyOn(api.sessions, 'recover'), vi.spyOn(api.sessions, 'stop')]
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () { return new DOMRect(0, 0, 380, 600) })
  vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(() => {
    const items = [new DOMRect(240, rectTop, 120, 18), new DOMRect(20, rectTop + 22, 80, 18)]
    return { 0: items[0]!, 1: items[1]!, length: items.length, item: index => items[index] ?? null, [Symbol.iterator]: () => items[Symbol.iterator]() }
  })
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(20, rectTop, 340, 40))
})
afterEach(async () => {
  try {
    for (const write of writers) expect(write).toHaveBeenCalledTimes(0)
  } finally {
    await act(async () => root.unmount()); host.remove(); window.getSelection()?.removeAllRanges()
    const finished = reading
    reading = undefined
    try { await finished?.close(); await checkpointSideQuestionDrafts() }
    catch (error) {
      if (error instanceof AggregateError) throw new AggregateError(error.errors, error.errors.map(String).join('\n'))
      throw error
    } finally {
      useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear()
    }
  }
})
describe('Selection is a reading action before an annotation', () => {
  it('shows only Copy/Annotate without an editor, underline, draft or focus change', async () => {
    await render(pane()); const text = body(); const context = text.querySelector<HTMLElement>('.log-turn__text')!; context.focus()
    const original = text.querySelector('p')!.firstChild; await select(text, 28, 43, false)
    expect(document.querySelector('[role="toolbar"]')).not.toBeNull()
    expect(button('批注').disabled).toBe(false); expect(button('复制').disabled).toBe(false)
    expect(document.querySelector('.log-turn__annotation')).toBeNull()
    expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(0)
    expect(document.activeElement).toBe(context); expect(window.getSelection()!.toString()).toBe('repeated phrase')
    expect(text.querySelector('p')!.firstChild).toBe(original); expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
  })
  it('copies the exact selected passage through the original clipboard and leaves reading unchanged', async () => {
    const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
    await render(pane()); const text = body(); const selected = await select(text, 28, 43, false)
    await click(button('复制'))
    expect(copy).toHaveBeenCalledExactlyOnceWith('repeated phrase')
    expect(button('已复制')).toBeDefined(); expect(document.querySelector('.log-turn__annotation')).toBeNull()
    expect(selected.range.toString()).toBe('repeated phrase'); expect(text.querySelector('p')!.firstChild).toBe(selected.node)
  })
  it('keeps a rejected clipboard operation visible and the original selection retryable', async () => {
    const copy = vi.spyOn(api.ui, 'writeClipboardText').mockRejectedValueOnce(new Error('private clipboard unavailable')).mockResolvedValue(undefined)
    await render(pane()); await select(body(), 28, 43, false); await click(button('复制'))
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('复制失败')
    expect(window.getSelection()!.toString()).toBe('repeated phrase'); await click(button('复制'))
    expect(copy).toHaveBeenCalledTimes(2); expect(button('已复制')).toBeDefined()
  })
  it('dismisses stale selection chrome when the native selection collapses without losing a written draft', async () => {
    await render(pane()); await select(body(), 28, 43, false)
    expect(document.querySelector('[role=toolbar]')).not.toBeNull()
    await act(async () => { window.getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) }); await flush()
    expect(document.querySelector('[role=toolbar]')).toBeNull(); expect(document.querySelector('.log-turn__annotation')).toBeNull()
    await select(body()); await typeNote('Keep written draft'); await select(body(), 6, 21, false)
    await act(async () => { window.getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) }); await flush()
    expect(document.querySelector('[role=toolbar]')).toBeNull(); await click(button('继续批注'))
    expect(document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!.value).toBe('Keep written draft')
  })
  it('permits a second selection to be copied without replacing the written annotation', async () => {
    const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
    await render(pane()); await select(body()); await typeNote('Original annotation')
    const input = document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!
    await select(body(), 6, 21, false); await click(button('复制'))
    expect(copy).toHaveBeenCalledExactlyOnceWith('repeated phrase'); expect(input.value).toBe('Original annotation')
    await click(button('批注'))
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('已有未完成的批注')
    expect(document.querySelector('.log-turn__annotation textarea')).toBe(input); expect(input.value).toBe('Original annotation')
    await click(button('将批注加入回复草稿')); expect(appendedQuote()?.note).toBe('Original annotation')
  })
})
describe('Actual conversation Range -> following note -> original reply draft', () => {
  it('expands the complete selected passage without retargeting its Range or replacing the note input', async () => {
    await render(pane()); const text = body(); const start = text.querySelector('p')!.firstChild!; const end = text.querySelector('strong')!.firstChild!
    const range = document.createRange(); range.setStart(start, 28); range.setEnd(end, end.textContent!.length)
    const quote = range.toString(); expect(quote).toContain('real emphasis')
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
    await act(async () => text.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))); await flush(); await typeNote('Keep the whole passage')
    const passage = document.querySelector<HTMLDetailsElement>('.conversation-annotation-note__passage')!
    const textarea = document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!
    expect(passage).not.toBeNull(); expect(passage.open).toBe(false)
    expect(document.querySelector('.log-turn__annotation strong')!.textContent).toBe('批注')
    expect(document.querySelector('.log-turn__annotation:not([hidden])')!.getAttribute('aria-label')).toBe('批注选中原文')
    expect(textarea.ownerDocument.getElementById(textarea.getAttribute('aria-labelledby')!)?.textContent).toBe('批注内容')
    expect(textarea.ownerDocument.getElementById(textarea.getAttribute('aria-describedby')!)?.textContent).toContain('回车换行')
    expect(passage.querySelector('summary')!.getAttribute('aria-label')).toBe('Selected passage')
    expect(passage.querySelector('summary')!.textContent).toContain('repeated phrase')
    await act(async () => passage.querySelector('summary')!.click()); await flush()
    expect(passage.open).toBe(true)
    expect(passage.querySelector('.log-turn__annotation-quote')!.textContent).toBe(quote)
    expect(document.querySelector('.log-turn__annotation textarea')).toBe(textarea); expect(textarea.value).toBe('Keep the whole passage')
    expect(body()).toBe(text); expect(text.querySelector('p')!.firstChild).toBe(start); expect(text.querySelector('strong')!.firstChild).toBe(end)
    expect(range.toString()).toBe(quote); expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(2)
    expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
    await click(button('将批注加入回复草稿'))
    expect(appendedQuote()).toMatchObject({ quote, note: 'Keep the whole passage' })
  })
  it('discards only this note and its underline, including an empty note, without clearing the existing reply draft', async () => {
    await render(pane()); const originalBody = body(); await select(originalBody)
    expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(2)
    expect(button('丢弃批注').disabled).toBe(false); expect(button('将批注加入回复草稿').disabled).toBe(true)
    await click(button('丢弃批注'))
    expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull(); expect(document.querySelector('.conversation-annotation-recovery')).toBeNull()
    expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(0)
    expect(body()).toBe(originalBody); expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
    await select(originalBody); await typeNote('Discard this local note'); await click(button('关闭批注')); await click(button('继续批注'))
    expect(document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!.value).toBe('Discard this local note')
    await click(button('丢弃批注'))
    expect(document.querySelector('.conversation-annotation-recovery')).toBeNull(); expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(0)
    expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
  })
  it('uses the second actual occurrence, paints every nonempty Range rect and keeps the original nodes', async () => {
    await render(pane()); const text = body(); const selected = await select(text)
    const lines = [...document.querySelectorAll<HTMLElement>('.conversation-annotation-underline')]
    expect(lines).toHaveLength(2); expect(lines.map(line => [line.style.left, line.style.top, line.style.width])).toEqual([['240px', '117px', '120px'], ['20px', '139px', '80px']])
    expect(body()).toBe(text); expect(text.querySelector('p')!.firstChild).toBe(selected.node)
  })
  it('keeps a multi-node Markdown Range intact and quotes its actual rendered text', async () => {
    await render(pane()); const text = body(); const start = text.querySelector('p')!.firstChild!; const end = text.querySelector('strong')!.firstChild!
    const range = document.createRange(); range.setStart(start, 28); range.setEnd(end, end.textContent!.length)
    const quoted = range.toString(); expect(quoted).toContain('repeated phrase'); expect(quoted).toContain('real emphasis')
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
    await act(async () => text.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))); await flush(); await typeNote('Rendered range')
    expect(text.querySelector('p')!.firstChild).toBe(start); expect(text.querySelector('strong')!.firstChild).toBe(end)
    await click(button('将批注加入回复草稿'))
    expect(appendedQuote()).toMatchObject({ quote: quoted, note: 'Rendered range' })
  })
  it('mounts and closes the real floating branch without errors or late autofocus on position recovery', async () => {
    // Controlled wide Pane geometry with a real empty side; no reserved gutter.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.matches('.log-turn__text')) return new DOMRect(20, 0, 480, 600)
      if (this.matches('.log-turn__body')) return new DOMRect(0, 0, 800, 600)
      if (this.matches('.log-turn__annotation')) return new DOMRect(0, 0, 300, 160)
      return new DOMRect(0, 0, 800, 600)
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.log-turn__annotation') ? 300 : 800 })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.log-turn__annotation') ? 160 : 600 })
    await render(pane())
    const errors = vi.spyOn(console, 'error')
    const selected = await select(body()); await typeNote()
    const editor = document.querySelector<HTMLElement>('.log-turn__annotation')!
    expect(editor.dataset.anchorState).toBe('range'); expect(editor.dataset.presentation).toBe('floating')
    expect(editor.style.position).toBe('fixed')
    expect(editor.closest('.window-overlay-host')).not.toBeNull()
    expect(host.querySelector('.agent-surface')!.hasAttribute('data-conversation-note')).toBe(false)
    expect(body().getBoundingClientRect().width).toBe(800)
    const other = document.createElement('input'); document.body.append(other); await act(async () => other.focus())
    await scrollTo(900); await scrollTo(130)
    expect(document.activeElement).toBe(other); expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(2)
    await click(button('关闭批注')); expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull()
    expect(document.activeElement).toBe(selected.node.parentElement!.closest('.log-turn__text'))
    await scrollTo(170); expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull()
    await click(button('继续批注'))
    const reopened = document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!
    expect(document.querySelector<HTMLElement>('.log-turn__annotation')!.dataset.anchorState).toBe('range')
    expect(reopened.value).toBe('Keep this exact target'); expect(document.activeElement).toBe(reopened)
    expect(errors.mock.calls).toEqual([]); other.remove()
  })
  it('preserves the same editor, expanded quote and later focus across side and inline placement', async () => {
    let wide = false
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.matches('.log-turn__text')) return new DOMRect(20, 0, wide ? 480 : 760, 600)
      if (this.matches('.log-turn__annotation')) return new DOMRect(0, 0, 256, 160)
      return new DOMRect(0, 0, 800, 600)
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.log-turn__annotation') ? 256 : 800 })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.log-turn__annotation') ? 160 : 600 })
    await render(pane()); const selected = await select(body()); await typeNote('保留这个编辑器')
    const editor = document.querySelector<HTMLElement>('.log-turn__annotation')!
    const input = editor.querySelector<HTMLTextAreaElement>('textarea')!
    const passage = editor.querySelector<HTMLDetailsElement>('details')!
    await act(async () => { passage.open = true; input.focus() })
    wide = true
    await act(async () => { for (const refresh of positioning.referenceUpdates) refresh() }); await flush()
    expect(editor.dataset.presentation).toBe('floating')
    expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBe(editor)
    expect(editor.querySelector('textarea')).toBe(input); expect(passage.open).toBe(true)
    expect(input.value).toBe('保留这个编辑器')
    // The helper substitutes insertBefore for happy-dom's missing moveBefore;
    // Chromium qualification checks native focus/IME across the connected move.
    const other = document.createElement('input'); document.body.append(other); await act(async () => other.focus())
    wide = false
    await act(async () => { for (const refresh of positioning.referenceUpdates) refresh() }); await flush()
    expect(editor.dataset.presentation).toBe('floating')
    expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBe(editor)
    expect(editor.querySelector('textarea')).toBe(input); expect(passage.open).toBe(true)
    expect(document.activeElement).toBe(other)
    expect(body().querySelector('p')!.firstChild).toBe(selected.node); expect(selected.range.toString()).toBe('repeated phrase')
    other.remove()
  })
  it('does not steal another control focus when the first real position computation resolves late', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.matches('.log-turn__text')) return new DOMRect(20, 0, 480, 600)
      if (this.matches('.log-turn__body')) return new DOMRect(0, 0, 800, 600)
      if (this.matches('.log-turn__annotation')) return new DOMRect(0, 0, 300, 160)
      return new DOMRect(0, 0, 800, 600)
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.log-turn__annotation') ? 300 : 800 })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.log-turn__annotation') ? 160 : 600 })
    await render(pane()); positioning.held = true; await select(body())
    expect(positioning.release.length).toBeGreaterThan(0)
    expect(document.querySelector<HTMLElement>('.log-turn__annotation')!.dataset.presentation).toBe('floating')
    const other = document.createElement('input'); document.body.append(other); await act(async () => other.focus())
    positioning.held = false; await act(async () => { for (const release of positioning.release.splice(0)) release() }); await flush()
    expect(document.querySelector<HTMLElement>('.log-turn__annotation')!.dataset.presentation).toBe('floating')
    expect(document.activeElement).toBe(other); other.remove()
  })
  it('keeps ID, selected text, note and existing draft at the real consumer without sending', async () => {
    await render(pane()); await select(body()); await typeNote(); await click(button('将批注加入回复草稿'))
    expect(appendedQuote()).toEqual({ sourceSessionId: 'a', messageId: 'live-original-id', quote: 'repeated phrase', note: 'Keep this exact target' })
    expect(parseConversationQuote(useAppStore.getState().agentComposerDrafts.a!)?.note).toBe('Existing draft\n\n\nKeep this exact target')
    expect(useAppStore.getState().sessions.map(one => [one.id, one.control, one.processState])).toEqual([['a', agent('a').control, 'running']])
  })
  it('reaches native text through the current Activity history reading and original draft consumer', async () => {
    nativePage = page('a')
    await render(pane()); await click(button('History', host))
    const record = [...host.querySelectorAll<HTMLElement>('.log-turn')].find(node => node.dataset.messageId?.includes('native-text-original'))
    expect(record).toBeDefined()
    const id = record!.dataset.messageId!
    await select(body(record!)); await typeNote('Native passage'); await click(button('将批注加入回复草稿'))
    expect(appendedQuote()).toEqual({ sourceSessionId: 'a', messageId: id, quote: 'repeated phrase', note: 'Native passage' })
  })
  it('reaches actual native user text parts in Activity without changing their source ID', async () => {
    nativePage = page('a')
    await render(pane())
    const record = [...host.querySelectorAll<HTMLElement>('.log-turn')].find(node => node.dataset.messageId?.includes('native-text-original'))
    expect(record).toBeDefined(); expect(record!.querySelectorAll('.log-turn__text')).toHaveLength(1)
    const id = record!.dataset.messageId!; expect(id).toContain('native-text-original')
    await select(body(record!)); await typeNote('Native Activity'); await click(button('将批注加入回复草稿'))
    expect(appendedQuote()).toEqual({ sourceSessionId: 'a', messageId: id, quote: 'repeated phrase', note: 'Native Activity' })
  })
  it('follows actual Range rect changes, clips to the viewport and does not steal later focus', async () => {
    await render(pane()); const selected = await select(body()); await typeNote()
    const search = document.createElement('input'); document.body.append(search); search.focus()
    await scrollTo(210)
    expect([...document.querySelectorAll<HTMLElement>('.conversation-annotation-underline')].map(line => line.style.top)).toEqual(['227px', '249px'])
    expect(document.activeElement).toBe(search)
    await scrollTo(900); expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(0)
    await scrollTo(-5)
    const lines = [...document.querySelectorAll<HTMLElement>('.conversation-annotation-underline')]
    expect(lines).toHaveLength(2); expect(lines[0]!.style.top).toBe('12px')
    expect(document.activeElement).toBe(search); expect(body().querySelector('p')!.firstChild).toBe(selected.node)
    expect(document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!.value).toBe('Keep this exact target')
    search.remove()
  })
  it('follows a narrow reference layout shift without a viewport resize and cleans up after closing', async () => {
    await render(pane()); const selected = await select(body()); await typeNote()
    const editor = document.querySelector<HTMLElement>('.log-turn__annotation')!
    expect(editor.dataset.anchorState).toBe('range')
    expect(editor.style.position).toBe('fixed')
    expect(editor.closest('.window-overlay-host')).not.toBeNull()
    expect(editor.dataset.presentation).toBe('floating')
    expect(positioning.referenceUpdates.size).toBeGreaterThan(0)
    const other = document.createElement('input'); document.body.append(other); await act(async () => other.focus())
    // Controlled library notification for a moved reference. The accompanying
    // Chromium qualification expands an actual preceding disclosure with no
    // viewport resize and uses unmodified DOM geometry.
    rectTop = 210
    await act(async () => { for (const refresh of positioning.referenceUpdates) refresh() }); await flush()
    const lines = [...document.querySelectorAll<HTMLElement>('.conversation-annotation-underline')]
    expect(lines).toHaveLength(2)
    expect(lines.map(line => line.style.top)).toEqual(['227px', '249px'])
    expect(document.activeElement).toBe(other)
    expect(body().querySelector('p')!.firstChild).toBe(selected.node)
    await click(button('关闭批注')); expect(positioning.referenceUpdates.size).toBe(0)
    expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull(); other.remove()
  })
  it('does not silently retarget a written note to the other repeated occurrence or another row', async () => {
    const next = timeline('a'); next.items.push({ ...next.items[0]!, id: 'second-record-id', createdAt: 2, updatedAt: 2 })
    useAppStore.setState({ timelines: { a: next } }); await render(pane())
    const records = host.querySelectorAll<HTMLElement>('.log-turn'); expect(records).toHaveLength(2)
    await select(body(records[0]!)); await typeNote('Owned by the first record')
    await select(body(records[0]!), 6, 21)
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('已有未完成的批注')
    await select(body(records[1]!))
    await click(button('将批注加入回复草稿'))
    expect(appendedQuote()).toMatchObject({ messageId: 'live-original-id', note: 'Owned by the first record' })
  })
  it('soft-closes with real focus return, resumes the same note and does not retain a closed floating listener', async () => {
    await render(pane()); const selected = await select(body()); await typeNote()
    const context = selected.node.parentElement!.closest<HTMLElement>('.log-turn__text')!
    expect(context.tabIndex).toBe(-1)
    await click(button('关闭批注'))
    expect(document.activeElement).toBe(context)
    expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull()
    expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(0)
    await scrollTo(150); expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(0)
    await click(button('继续批注'))
    const textarea = document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!
    expect(textarea.value).toBe('Keep this exact target'); expect(document.activeElement).toBe(textarea)
  })
  it('keeps the original note when the Pane hides or opens unified history reading', async () => {
    await render(pane()); const selected = await select(body()); await typeNote()
    await render(pane('a', false, false))
    expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(0)
    expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull()
    await render(pane()); expect(document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!.value).toBe('Keep this exact target')
    await click(button('History', host)); expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(2)
    expect(body().querySelector('p')!.firstChild).toBe(selected.node)
    expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(2)
    expect(document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!.value).toBe('Keep this exact target')
  })
  it('keeps reading focus and releases an untouched selection when switching to Terminal', async () => {
    await render(pane())
    const text = body().querySelector<HTMLElement>('.log-turn__text')!
    text.focus()
    const selected = await select(body(), 28, 43, false)
    expect(document.activeElement).toBe(text)
    expect(window.getSelection()!.toString()).toBe('repeated phrase')
    expect(document.querySelector('[role=toolbar]')).not.toBeNull(); expect(document.querySelector('.log-turn__annotation')).toBeNull()
    expect(body().querySelector('p')!.firstChild).toBe(selected.node)
    expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
    await act(async () => useAppStore.getState().setViewMode('a', 'terminal')); await flush()
    expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull()
    expect(window.getSelection()!.rangeCount).toBe(0)
    expect(positioning.referenceUpdates.size).toBe(0)
    await act(async () => useAppStore.getState().setViewMode('a', 'activity')); await flush()
    expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull()
    expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(0)
    expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
  })
  it('stops hidden Range geometry while preserving an edited note for the same Session', async () => {
    await render(pane()); await select(body()); await typeNote('Keep this hidden draft')
    const geometry = vi.spyOn(Range.prototype, 'getClientRects')
    await act(async () => useAppStore.getState().setViewMode('a', 'terminal')); await flush()
    geometry.mockClear()
    await act(async () => { host.querySelector('.activity-feed')?.dispatchEvent(new Event('scroll')); window.dispatchEvent(new Event('resize')) }); await flush()
    expect(geometry).toHaveBeenCalledTimes(0)
    expect(positioning.referenceUpdates.size).toBe(0)
    expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull()
    await act(async () => useAppStore.getState().setViewMode('a', 'activity')); await flush()
    const editor = document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!
    expect(editor).not.toBeNull(); expect(editor.value).toBe('Keep this hidden draft')
    expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(2)
    expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
  })
  it('retains a detached Range honestly without matching its quote to replacement text', async () => {
    const next = timeline('a')
    next.items.push({ ...next.items[0]!, id: 'replacement-id', createdAt: 2, updatedAt: 2 })
    useAppStore.setState({ timelines: { a: next } })
    await render(pane()); await select(body()); await typeNote()
    const original = host.querySelector('[data-message-id="live-original-id"]')!
    const replacement = host.querySelector('[data-message-id="replacement-id"]')!
    expect(body(original).textContent).toBe(body(replacement).textContent)
    const disclosure = originalSnapshotToggle('live-original-id')!
    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    await click(disclosure)
    expect(replacement.isConnected).toBe(true)
    expect(document.querySelectorAll('.conversation-annotation-underline')).toHaveLength(0)
    expect(document.querySelector('.log-turn__annotation:not([hidden])')!.getAttribute('data-anchor-state')).toBe('unavailable')
    expect(document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!.value).toBe('Keep this exact target')
    await click(button('将批注加入回复草稿')); expect(appendedQuote()?.messageId).toBe('live-original-id')
  })
  it('cannot add a retained Session A note to Session B and recovers only for its owner', async () => {
    useAppStore.setState({ sessions: [agent('a'), agent('b')], timelines: { a: timeline('a'), b: timeline('b') }, viewModes: { a: 'activity', b: 'activity' }, agentComposerDrafts: { a: 'Existing draft\n', b: 'B draft' } })
    await render(pane()); await select(body()); await typeNote('Session A note')
    await render(pane('b')); expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull()
    const retainedAdd = document.querySelector<HTMLButtonElement>('[aria-label="将批注加入回复草稿"]')
    expect(retainedAdd).not.toBeNull()
    await click(retainedAdd!)
    expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
    expect(useAppStore.getState().agentComposerDrafts.b).toBe('B draft')
    await render(pane('a')); expect(document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!.value).toBe('Session A note')
    await click(button('将批注加入回复草稿')); expect(appendedQuote()?.note).toBe('Session A note')
    expect(useAppStore.getState().agentComposerDrafts.b).toBe('B draft')
  })
  it('keeps note, target and original draft on a synchronous handoff failure and retries the same action', async () => {
    const original = useAppStore.getState().appendAgentComposerDraft
    const append = vi.fn<typeof original>().mockImplementationOnce(() => { throw new Error('Fixture draft failure') }).mockImplementation(original)
    useAppStore.setState({ appendAgentComposerDraft: append })
    await render(pane()); await select(body()); await typeNote('  Retry this note\nwith the original spacing.  '); await click(button('将批注加入回复草稿'))
    expect(append).toHaveBeenCalledTimes(1); expect(document.querySelector('[role="alert"]')!.textContent).toContain('Fixture draft failure')
    expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
    expect(document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!.value).toBe('  Retry this note\nwith the original spacing.  ')
    await click(button('将批注加入回复草稿')); expect(append).toHaveBeenCalledTimes(2)
    expect(appendedQuote()?.note).toBe('  Retry this note\nwith the original spacing.  '); expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull()
  })
  it('does not submit on Enter/IME, soft-closes on Escape, and only appends the note on explicit acceptance', async () => {
    useAppStore.setState({ agentComposerDrafts: { a: '' } })
    await render(pane()); await select(body()); await typeNote()
    const textarea = document.querySelector<HTMLTextAreaElement>('.log-turn__annotation textarea')!
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }))
    }); await flush()
    expect(document.querySelector('.log-turn__annotation:not([hidden])')).not.toBeNull(); expect(useAppStore.getState().agentComposerDrafts.a).toBe('')
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))); await flush()
    expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull(); await click(button('继续批注')); await click(button('将批注加入回复草稿'))
    expect(parseConversationQuote(useAppStore.getState().agentComposerDrafts.a!)).toEqual({ sourceSessionId: 'a', messageId: 'live-original-id', quote: 'repeated phrase', note: 'Keep this exact target' })
  })
  it('does not collect selections or alter drafts in readonly projection', async () => {
    await render(pane('a', true)); const collector = vi.spyOn(window, 'getSelection'); collector.mockClear()
    await act(async () => body().dispatchEvent(new MouseEvent('mouseup', { bubbles: true })))
    expect(collector).toHaveBeenCalledTimes(0); expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull()
    expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
  })
  it('keeps readonly unified history and a no-Composer Activity outside the selection collector', async () => {
    nativePage = page('a'); await render(pane('a', true)); await click(button('History', host))
    const collector = vi.spyOn(window, 'getSelection'); collector.mockClear()
    await act(async () => body().dispatchEvent(new MouseEvent('mouseup', { bubbles: true })))
    expect(collector).toHaveBeenCalledTimes(0); expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull()
    await render(<SessionPane sessionId="a" surfaceKind="terminal" interactiveResize={false} visible linkOrigin={{ workspaceId: 'ws', tabGroupId: 'group', tabId: 'tab', regionId: 'region' }} />)
    await act(async () => useAppStore.getState().setViewMode('a', 'activity')); await flush(); collector.mockClear()
    await act(async () => body().dispatchEvent(new MouseEvent('mouseup', { bubbles: true })))
    expect(collector).toHaveBeenCalledTimes(0); expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull()
    expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
  })
  it('rejects cross-record and non-body selections rather than citing control labels', async () => {
    const next = timeline('a'); next.items.push({ ...next.items[0]!, id: 'second-record-id', createdAt: 2, updatedAt: 2 })
    useAppStore.setState({ timelines: { a: next } }); await render(pane())
    const records = host.querySelectorAll<HTMLElement>('.log-turn'); expect(records).toHaveLength(2)
    const range = document.createRange(); range.setStart(body(records[0]!).querySelector('p')!.firstChild!, 0); range.setEnd(body(records[1]!).querySelector('p')!.firstChild!, 21)
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); expect(selection.toString().length).toBeGreaterThan(0)
    await act(async () => body(records[1]!).dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))); await flush()
    expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull()
    expect(document.querySelector('.conversation-selection-actions')).toBeNull()
    const label = originalSnapshotToggle('live-original-id')!
    range.selectNodeContents(label); selection.removeAllRanges(); selection.addRange(range)
    expect(selection.toString().trim()).not.toBe('')
    await act(async () => body(records[0]!).dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))); await flush()
    expect(document.querySelector('.conversation-selection-actions')).toBeNull()
    expect(document.querySelector('.log-turn__annotation:not([hidden])')).toBeNull(); expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
  })
})

const sideQuote = 'repeated phrase'
const sideQuestion = '  Why is this passage important?\nKeep the original wording.  '
const sideNativeHandle = { kind: 'provider' as const, providerId: 'codex', sessionId: 'native-a', transcriptPath: _hygiene_fixturePath('native-a.jsonl') }
const location = { spaceId: null, zoneId: 'zone', workspaceId: 'ws', displayWorkspaceId: 'ws', groupId: 'group', tabId: 'tab', regionId: 'region' }
const sideCatalog = { spaces: [], zones: [], bindings: [], tabs: [], locations: [location],
  regions: [{ kind: 'agent', regionId: 'region', tabId: 'tab', agentSessionId: 'a', runId: 'run-a' }] }
const sideReport = (requestId: string, initialPrompt: 'confirmed' | 'unknown' = 'confirmed') => ({
  operation: 'agent.open', requestId, outcome: 'opened', from: null, to: { ...location, regionId: 'right-region' },
  agent: { agentSessionId: 'child', runId: 'child-run', hostId: 'local', initialPrompt },
  resource: null, save: { layoutApplied: true, clientStateWritten: true, storageFlushRequested: true, diskDurability: 'confirmed', reason: null }, issues: []
})
function forkSession() {
  const source = agent('a')
  return { ...source, nativeHandle: sideNativeHandle, capabilities: { ...source.capabilities, providerFork: { current: true as const } } }
}
function installSideQuestion(launch = (requestId: string) => sideReport(requestId), known = true, inspect = sideReport) {
  const control = vi.fn(async (request: AgentMuxSpaceControlRequest) => {
    if (request.operation === 'agent.open') return launch(request.requestId)
    if (request.operation === 'space.inspect' && 'requestId' in request.target) {
      const requestId = request.target.requestId!
      return { operation: 'space.inspect', catalog: sideCatalog, request: { known, requestId, report: known ? inspect(requestId) : null } }
    }
    return { operation: 'space.inspect', catalog: { ...sideCatalog, regions: [{ ...sideCatalog.regions[0]!,
      runId: useAppStore.getState().sessions[0]?.control.run.runId }] } }
  })
  useAppStore.setState({ sessions: [forkSession()], agentOperations: {}, spatialRequests: {},
    tabs: { tab: createWorkbenchTab('tab', { kind: 'agent', phase: 'attached', sessionId: 'a', workspaceId: 'ws', regionId: 'region' }) },
    layouts: { ws: createWorkspaceLayout('group', ['tab']) }, activeWorkspaceId: 'ws', mainSurface: 'workbench',
    executeControl: control as unknown as ReturnType<typeof useAppStore.getState>['executeControl'] })
  return control
}
function sideEditor() { return document.querySelector<HTMLTextAreaElement>('[role="dialog"][aria-label="侧问"] textarea') }
async function beginSideQuestion() {
  await select(body(), 28, 43, false)
  await click(button('侧问', document.querySelector('.conversation-selection-actions')!))
  const editor = sideEditor()
  expect(editor).not.toBeNull()
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => { setValue.call(editor, sideQuestion); editor!.dispatchEvent(new Event('input', { bubbles: true })) })
  await flush()
}
describe('Side question from the real SessionPane selection', () => {
  it('requires explicit confirmation and forks the current native handle on the right with the selected historical message', async () => {
    const control = installSideQuestion()
    await render(pane()); await beginSideQuestion(); await click(button('预览侧问'))
    const review = document.querySelector('[data-current-fork-review]')!
    expect(review.textContent).toContain('从当前对话分叉')
    expect([...review.querySelectorAll('button[data-destination]')].map(button => button.getAttribute('data-destination'))).toEqual(['right'])
    expect(control).not.toHaveBeenCalled()

    expect(review.querySelector('blockquote')?.textContent).toBe(sideQuote)
    expect(review.textContent).not.toContain('<amux:conversation-quote')
    await click(button('取消侧问')); expect(sideEditor()?.value).toBe(sideQuestion)
    expect(control).not.toHaveBeenCalled()
    await click(button('预览侧问')); await click(button('在右侧提问'))
    expect(control).toHaveBeenCalledTimes(2)
    expect(control.mock.calls[0]?.[0]).toMatchObject({ operation: 'space.inspect', target: { tabId: 'tab', regionId: 'region', displayWorkspaceId: 'ws', groupId: 'group' } })
    const request = control.mock.calls[1]?.[0]
    expect(request).toMatchObject({ operation: 'agent.open', content: { kind: 'fork-agent',
      source: { agentSessionId: 'a', expectedRun: { runId: 'run-a' }, expectedNativeHandle: sideNativeHandle } },
      destination: { tabId: 'tab', regionId: 'region', split: 'right', groupId: 'group', zoneId: 'zone', displayWorkspaceId: 'ws' } })
    const parsed = request?.operation === 'agent.open' && request.content.kind === 'fork-agent' && parseConversationQuote(request.content.prompt!)
    expect(parsed).toMatchObject({ sourceSessionId: 'a', quote: sideQuote, note: sideQuestion })
    expect(parsed && readConversationRecordLocation(parsed.messageId)).toMatchObject({ hostId: 'local', agentSessionId: 'a', source: { kind: 'captured', recordId: 'live-original-id' } })
    expect(sideEditor()).toBeNull()
    expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
  })

  it('keeps the question after the original Run changes and needs an explicit review of the new identity', async () => {
    const control = installSideQuestion()
    await render(pane()); await beginSideQuestion(); await click(button('预览侧问'))
    const changed = { ...forkSession(), control: { ...forkSession().control, run: { runId: 'newly-observed-run' } } }
    await act(async () => useAppStore.setState({ sessions: [changed] }))
    await click(button('在右侧提问'))
    expect(control).not.toHaveBeenCalled()
    expect(sideEditor()?.value).toBe(sideQuestion)
    expect(document.querySelector('[aria-label="侧问"]')?.textContent).toContain('Fork was not dispatched')
    await click(button('核对当前对话')); expect(sideEditor()?.value).toBe(sideQuestion)
    await click(button('预览侧问')); await click(button('在右侧提问'))
    expect(control.mock.calls[1]?.[0]).toMatchObject({ content: { source: { expectedRun: changed.control.run } } })
  })

  it.each(['lost original response', 'opened without original first-input confirmation'])('retains the original request and question with %s', async scenario => {
    const control = installSideQuestion(requestId => {
      if (scenario === 'lost original response') throw new Error('response lost at original Core')
      return sideReport(requestId, 'unknown')
    })
    await render(pane()); await beginSideQuestion(); await click(button('预览侧问')); await click(button('在右侧提问'))
    const requestId = control.mock.calls[1]![0].requestId
    expect(sideEditor()?.value).toBe(sideQuestion); expect(sideEditor()?.readOnly).toBe(true)
    expect(document.body.textContent).toContain(requestId)
    await click(button('关闭侧问')); await click(button('继续侧问')); expect(sideEditor()?.value).toBe(sideQuestion)
    const inspect = await vi.waitFor(async () => {
      await flush()
      const target = button('检查原请求')
      expect(target.disabled).toBe(false)
      return target
    })
    await click(inspect)
    expect(control.mock.calls.filter(([request]) => request.operation === 'agent.open')).toHaveLength(1)
    expect(control.mock.calls.at(-1)?.[0]).toMatchObject({ operation: 'space.inspect', target: { requestId } })
    expect(sideEditor()).toBeNull()
  })

  it('restores the written side question without a Range and only inspects the exact started request', async () => {
    const original = testWorkbenchUserState()
    const owner: SideQuestionDraftOwner = { hostId: 'local', agentSessionId: 'a', workspaceId: 'ws', tabGroupId: 'group', tabId: 'tab', regionId: 'region' }
    const read = vi.spyOn(api.ui, 'readSideQuestionDraft').mockImplementation(target => original.readSideQuestionDraft(target))
    const write = vi.spyOn(api.ui, 'writeSideQuestionDraft').mockImplementation((target, baseline, value) => original.writeSideQuestionDraft(target, baseline, value))
    const control = installSideQuestion(() => { throw new Error('original creation reply was lost') }, false)
    await render(pane()); await beginSideQuestion()
    await act(async () => checkpointSideQuestionDrafts())
    const stored = await original.readSideQuestionDraft(owner)
    expect(stored?.draft).toMatchObject({ quote: sideQuote, question: sideQuestion, started: false })
    expect(control).not.toHaveBeenCalled()

    await act(async () => root.render(null))
    await render(pane())
    await click(await vi.waitFor(() => button('继续侧问')))
    expect(read).toHaveBeenCalledWith(owner)
    expect(sideEditor()?.value).toBe(sideQuestion)
    expect(sideEditor()?.closest('[data-anchor-state]')?.getAttribute('data-anchor-state')).toBe('unavailable')
    expect(document.querySelector('[role="dialog"][aria-label="侧问"] blockquote')?.textContent).toBe(sideQuote)
    expect(control).not.toHaveBeenCalled()
    expect(write).toHaveBeenCalledTimes(1)

    await click(button('预览侧问')); await click(button('在右侧提问'))
    await vi.waitFor(() => expect(control.mock.calls.filter(([request]) => request.operation === 'agent.open')).toHaveLength(1))
    expect((await original.readSideQuestionDraft(owner))?.draft).toMatchObject({ operationId: stored!.draft.operationId, started: true })
    await act(async () => root.render(null))
    await act(async () => useAppStore.setState({ agentOperations: {}, spatialRequests: {} }))
    await render(pane())
    await click(await vi.waitFor(() => button('继续侧问')))
    expect(sideEditor()?.value).toBe(sideQuestion); expect(sideEditor()?.readOnly).toBe(true)
    expect(document.querySelector('[role="dialog"][aria-label="侧问"] blockquote')?.textContent).toBe(sideQuote)
    expect(control).toHaveBeenCalledTimes(2)
    await click(button('检查原请求'))
    expect(control.mock.calls.at(-1)?.[0]).toMatchObject({ operation: 'space.inspect', target: { requestId: stored!.draft.operationId } })
    expect(control.mock.calls.filter(([request]) => request.operation === 'agent.open')).toHaveLength(1)
    expect(sideEditor()?.value).toBe(sideQuestion)
    expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
  })

  it('keeps the original problem readable when the checked child was retired before its prompt was confirmed', async () => {
    const owner = testWorkbenchUserState()
    vi.spyOn(api.ui, 'readSideQuestionDraft').mockImplementation(target => owner.readSideQuestionDraft(target))
    vi.spyOn(api.ui, 'writeSideQuestionDraft').mockImplementation((target, baseline, value) => owner.writeSideQuestionDraft(target, baseline, value))
    const control = installSideQuestion(requestId => sideReport(requestId, 'unknown'), true,
      requestId => ({ ...sideReport(requestId, 'unknown'), outcome: 'retired' }))
    await render(pane()); await beginSideQuestion(); await click(button('预览侧问')); await click(button('在右侧提问'))
    await vi.waitFor(() => expect(button('检查原请求').disabled).toBe(false))
    await click(button('检查原请求'))
    expect(sideEditor()?.value).toBe(sideQuestion)
    expect(sideEditor()?.closest('[role="dialog"]')?.textContent).toContain('侧问会话已关闭，首条问题的接纳仍未确认。')
    expect(control.mock.calls.filter(([request]) => request.operation === 'agent.open')).toHaveLength(1)
  })

  it.each([false, true])('retains the problem after the pre-dispatch save acknowledgement is lost (committed=%s)', async committed => {
    const owner = testWorkbenchUserState()
    vi.spyOn(api.ui, 'readSideQuestionDraft').mockImplementation(target => owner.readSideQuestionDraft(target))
    let loseAcknowledgement = true
    vi.spyOn(api.ui, 'writeSideQuestionDraft').mockImplementation(async (target, baseline, value) => {
      if (value?.draft.started && loseAcknowledgement) {
        loseAcknowledgement = false
        if (committed) await owner.writeSideQuestionDraft(target, baseline, value)
        throw new Error('private writer acknowledgement lost')
      }
      return owner.writeSideQuestionDraft(target, baseline, value)
    })
    const control = installSideQuestion(undefined, false)
    await render(pane()); await beginSideQuestion(); await click(button('预览侧问')); await click(button('在右侧提问'))
    await click(await vi.waitFor(() => button('重试保存')))
    await vi.waitFor(() => expect(sideEditor()?.readOnly).toBe(committed))
    expect(sideEditor()?.value).toBe(sideQuestion)
    expect(control.mock.calls.filter(([request]) => request.operation === 'agent.open')).toHaveLength(0)
    if (committed) {
      await click(button('检查原请求'))
      expect(control.mock.calls.filter(([request]) => request.operation === 'agent.open')).toHaveLength(0)
    } else {
      await click(button('预览侧问')); await click(button('在右侧提问'))
      await vi.waitFor(() => expect(control.mock.calls.filter(([request]) => request.operation === 'agent.open')).toHaveLength(1))
    }
    expect(useAppStore.getState().agentComposerDrafts.a).toBe('Existing draft\n')
  })
})

describe('Fork answer quote-back from the real SessionPane selection', () => {
  function installForkAnswer({ confirmedParent = true, count = 0 } = {}) {
    const parent = agent('parent')
    const child = { ...agent('a'), forkedFrom: { agentSessionId: 'parent',
      expectedRun: { runId: 'original-parent-run' }, expectedNativeHandle: sideNativeHandle } }
    const unrelated = Array.from({ length: count }, (_, index) => agent(`unrelated-${index}`))
    const wrongHost = { ...parent, id: 'remote-parent', hostId: 'remote', control: { ...parent.control, hostId: 'remote' } }
    const sessions = [child, wrongHost, ...(confirmedParent ? [parent] : []), ...unrelated]
    const drafts = Object.fromEntries([['a', 'Private child draft'], ['parent', 'Already writing this.'],
      ['remote-parent', 'Remote draft'], ...unrelated.map(session => [session.id, 'Unrelated draft'])])
    // Load a Provider-recorded assistant answer, separate from the captured message above.
    nativePage = { ...page('a'), items: [{ id: 'answer-from-fork', kind: 'assistant-message', contentParts: [{ kind: 'text', text: TEXT }] }] }
    useAppStore.setState({ sessions, agentComposerDrafts: drafts })
    agentSessionPresentationIndex(sessions)
    takeComposerDraftEdits(drafts, drafts)
    return { drafts, sessions, parent }
  }

  async function selectAnswer() {
    await render(pane())
    await click(button('History'))
    const answer = await vi.waitFor(async () => {
      await flush()
      const row = host.querySelector<HTMLElement>('[data-native-record-id="answer-from-fork"] .log-turn__body')
      expect(row).not.toBeNull()
      return row!
    })
    await select(answer, 28, 43, false)
  }

  it.each([0, 1500])('appends the exact answer to one original owner with %s unrelated Sessions and drafts', async count => {
    const { drafts, sessions } = installForkAnswer({ count })
    await selectAnswer()
    const quote = button('引用回原对话', document.querySelector('.conversation-selection-actions')!)
    const loadedIndex = vi.spyOn(sessions, 'entries')
    await act(async () => { quote.click(); quote.click() }); await flush()
    const next = useAppStore.getState().agentComposerDrafts
    expect(loadedIndex).not.toHaveBeenCalled()
    const changes = takeComposerDraftEdits(drafts, next)
    expect(changes).toEqual({ parent: next.parent })
    expect(next.a).toBe(drafts.a); expect(next['remote-parent']).toBe(drafts['remote-parent'])
    const prefix = `${drafts.parent}\n\n`
    expect(next.parent!.startsWith(prefix)).toBe(true)
    expect(next.parent!.slice(prefix.length)).toBe('> repeated phrase')
    expect(document.body.textContent).toContain('已加入原对话的回复草稿')
  })

  it('keeps copy and annotation when one same-ID Host has no confirmed original recipient', async () => {
    const { drafts } = installForkAnswer({ confirmedParent: false })
    await selectAnswer()
    const toolbar = document.querySelector('.conversation-selection-actions')!
    expect(toolbar.textContent).not.toContain('引用回原对话')
    expect(button('复制', toolbar)).toBeDefined(); expect(button('批注', toolbar)).toBeDefined()
    expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
  })
})
