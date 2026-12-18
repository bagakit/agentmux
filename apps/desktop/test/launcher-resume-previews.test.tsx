const { fixturePath: _reshape_fixturePath, fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act } from 'react'
const renders = vi.hoisted(() => ({ messages: 0 }))
vi.mock('@agentmux/client-ui/components/ConversationMessage', async importOriginal => {
 const actual = await importOriginal<typeof import('@agentmux/client-ui/components/ConversationMessage')>()
 return { ...actual, ConversationMessage: (props: import('@agentmux/client-ui/components/ConversationMessage').ConversationMessageProps) => {
  renders.messages += 1
  return <actual.ConversationMessage {...props} />
 } }
})
import type { Root } from 'react-dom/client'
import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest'
import { createClientUiRoot } from './helpers/client-ui-render'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import type { AppConfig, NativeAgentHistoryInput, NativeAgentHistoryResult, NativeAgentSessionsResult } from '../src/shared/contracts'
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
 executors: { codex: { label: 'Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } },
 workspaces: [{ id: 'project', name: 'Project', hostId: 'local', path: _reshape_fixturePath("repo"), kind: 'folder' }],
 appearance: { terminalTheme: 'graphite' },
 browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
const capabilities: NativeAgentSessionsResult['capabilities'] = {
 terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none'
}
const sources = Array.from({ length: 30 }, (_, index) => ({ nativeHandle: { kind: 'provider' as const, providerId: 'codex' as const,
 sessionId: `original-${index}`, transcriptPath: _reshape_fixturePath(`native/${index}.jsonl`) }, workspacePath: _reshape_fixturePath("repo"), revision: 'a'.repeat(64) }))
const calls: { input: NativeAgentHistoryInput; resolve: (page: NativeAgentHistoryResult) => void; reject: (cause: Error) => void }[] = []
const initial = useAppStore.getState()
let container: HTMLDivElement, root: Root, observer: TestObserver
class TestObserver extends IntersectionObserver {
 private readonly targets = new Set<Element>()
 constructor(private readonly callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
  super(callback, options)
  observer = this
 }
 observes = 0; unobserves = 0; disconnects = 0
 override observe(target: Element) { this.observes += 1; this.targets.add(target) }
 override unobserve(target: Element) { this.unobserves += 1; this.targets.delete(target) }
 override disconnect() { this.disconnects += 1; this.targets.clear() }
 notify(visible: number[]) {
  const entries = [...document.querySelectorAll<HTMLElement>('[role="option"]')].flatMap((target, index) => {
   if (!this.targets.has(target)) return []
   const isIntersecting = visible.includes(index), boundingClientRect = target.getBoundingClientRect()
   return [{ target, isIntersecting, boundingClientRect, intersectionRatio: isIntersecting ? 1 : 0,
    intersectionRect: isIntersecting ? boundingClientRect : new DOMRect(), rootBounds: null, time: 0 }]
  })
  this.callback(entries, this)
 }
}
function page(call: (typeof calls)[number], text: string, extra: Partial<NativeAgentHistoryResult> = {}): NativeAgentHistoryResult {
 return { hostId: call.input.hostId, executorId: call.input.executorId, nativeSource: call.input.source,
 source: { providerId: 'codex', nativeSessionId: call.input.source.nativeHandle.sessionId },
 items: [{ id: 'reply', kind: 'assistant-message', contentParts: [{ kind: 'text', text }] }], nextCursor: null, ...extra }
}
const row = (n: number) => document.querySelector(`code[title="original-${n}"]`)?.closest<HTMLElement>('[role="option"]') ?? null!
async function open() {
 await act(async () => root.render(<NewTabSurface tabGroupId="group" />))
 await act(async () => document.querySelector<HTMLButtonElement>('.launcher-resume-trigger')!.click())
 expect(document.querySelectorAll('[role="option"]')).toHaveLength(30)
}
beforeEach(() => {
 renders.messages = 0; calls.length = 0; vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('IntersectionObserver', TestObserver)
 container = document.createElement('div'); document.body.append(container); root = createClientUiRoot(container)
 useAppStore.setState({ config, activeWorkspaceId: 'project', sessions: [], recoveryCandidates: [], timelines: {}, agentNames: {},
 tabs: {}, layouts: {}, loading: false, warmTerminals: {} })
 vi.spyOn(api.sessions, 'nativeSessions').mockImplementation(async input => ({ ...input, providerId: 'codex', availability: 'available',
 capabilities, issues: [], sessions: sources.map((source, index) => ({ source, updatedAt: 3000 - index,
 ...(index === 2 ? {} : { title: 'Repeated real title' }) })) }))
 vi.spyOn(api.sessions, 'nativeHistoryPage').mockImplementation(input => new Promise((resolve, reject) => calls.push({ input, resolve, reject })))
 vi.spyOn(api.sessions, 'launchAgent').mockRejectedValue(new Error('Browsing cannot start a Run'))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals() })
it('reads only visible rows with two previews in flight, and preserves real titles and exact reply excerpts', async () => {
 await open(); expect(calls.map(c => c.input.source.nativeHandle.sessionId)).toEqual(['original-0'])
 await act(async () => observer.notify([0, 1, 2, 3]))
 expect(calls.map(c => c.input.source.nativeHandle.sessionId)).toEqual(['original-0', 'original-1', 'original-2'])
 await act(async () => observer.notify([0, 1, 2])) // remove queued 3 before a slot is available
 await act(async () => calls[1]!.resolve(page(calls[1]!, 'Original one reply')))
 expect(row(1).textContent).toContain('Saved conversation excerpt · Original one reply'); expect(row(1).textContent).toContain('Repeated real title')
 expect(calls).toHaveLength(3); expect(row(2).textContent).toContain('Untitled conversation'); expect(row(20).textContent).toContain('Preview not read yet')
 await act(async () => calls[2]!.resolve(page(calls[2]!, 'Original two reply')))
 expect(row(2).textContent).toContain('Saved conversation excerpt · Original two reply')
 await act(async () => observer.notify([20]))
 expect(calls.at(-1)!.input.source).toEqual(sources[20]); expect(calls).toHaveLength(4)
 expect(api.sessions.launchAgent).not.toHaveBeenCalled()
 expect(document.querySelector('.launcher-resume__scope button')!.getAttribute('aria-pressed')).toBe('true')
})
it('rejects another exact source and keeps selected full history independent from late previews', async () => {
 await open(); await act(async () => observer.notify([1, 2]))
 const wrongSource = sources[20]
 assert.isDefined(wrongSource)
 await act(async () => calls[1]!.resolve(page(calls[1]!, 'Wrong private reply', { nativeSource: wrongSource })))
 expect(row(1).textContent).toContain('Preview could not be read'); expect(document.body.textContent).not.toContain('Wrong private reply')
 await act(async () => row(2).click())
 const detail = calls.findLast(call => call.input.source.nativeHandle.sessionId === 'original-2')
 assert.isDefined(detail)
 expect(detail).not.toBe(calls[2])
 await act(async () => detail.resolve(page(detail, 'Full selected reply', { items: [
 { id: 'input', kind: 'user-message', contentParts: [{ kind: 'text', text: 'Full original input' }] },
 { id: 'reply', kind: 'assistant-message', contentParts: [{ kind: 'text', text: 'Full selected reply' }] }] })))
 await act(async () => calls[2]!.resolve(page(calls[2]!, 'Bounded preview reply')))
 expect(document.querySelectorAll('.launcher-resume__message')).toHaveLength(2)
 expect(document.querySelector('.launcher-resume__detail')!.textContent).toContain('Full selected reply')
 expect(document.querySelector('.launcher-resume__detail')!.textContent).not.toContain('Bounded preview reply')
 expect(document.querySelectorAll('.launcher-resume__message .log-turn__body')).toHaveLength(2)
 expect(document.querySelector('.launcher-resume__message [data-conversation-event-id]')).toBeNull()
 expect(document.querySelector('.launcher-resume__message [data-conversation-item-ref]')).toBeNull()
 expect(document.querySelector('.launcher-resume__message [data-conversation-author]')).toBeNull()
 expect(row(2).getAttribute('aria-selected')).toBe('true')
})
it('ignores closed reads and retains the global two-request budget across reopen', async () => {
 await open(); await act(async () => observer.notify([1, 2, 3]))
 await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close resume picker"]')!.click())
 await act(async () => calls[1]!.resolve(page(calls[1]!, 'Closed preview')))
 expect(calls).toHaveLength(3)
 await act(async () => document.querySelector<HTMLButtonElement>('.launcher-resume-trigger')!.click())
 await act(async () => observer.notify([1, 2, 3]))
 expect(calls).toHaveLength(5) // new detail + only one available preview slot
 await act(async () => calls[2]!.resolve(page(calls[2]!, 'Stale old preview')))
 await act(async () => observer.notify([1, 2, 3]))
 expect(calls).toHaveLength(6); expect(document.body.textContent).not.toContain('Stale old preview')
 expect(document.body.textContent).not.toContain('Closed preview')
})
it('releases a settled loading entry when adoption temporarily removes the native candidate', async () => {
 await open(); await act(async () => observer.notify([1, 2]))
 const pending = calls[1]!
 await act(async () => useAppStore.setState({ recoveryCandidates: [{ agentSessionId: 'adopted-1', hostId: 'local',
  workspacePath: _reshape_fixturePath("repo"), providerId: 'codex', executorId: 'codex', nativeSessionId: 'original-1', nativeHandle: sources[1]!.nativeHandle, label: 'Adopted original',
  createdAt: _reshape_fixtureEpoch(0, 0, 1), updatedAt: _reshape_fixtureEpoch(0, 0, 4000), run: { runId: 'retained-adopted-run' }, capabilities }] }))
 expect(row(1)).toBeNull()
 await act(async () => pending.resolve(page(pending, 'Completed while candidate absent')))
 await act(async () => useAppStore.setState({ recoveryCandidates: [] }))
 await act(async () => observer.notify([1]))
 expect(calls.filter(c => c.input.source.nativeHandle.sessionId === 'original-1')).toHaveLength(2)
 const reread = calls.at(-1)!
 await act(async () => reread.resolve(page(reread, 'Returned candidate original reply')))
 expect(row(1).textContent).toContain('Saved conversation excerpt · Returned candidate original reply')
})
it('uses managed Core history and refuses a reply for another managed Session without disabling Resume', async () => {
 const managed = (id: string, index: number) => ({ agentSessionId: id, hostId: 'local', workspacePath: _reshape_fixturePath("repo"), providerId: 'codex' as const,
  executorId: 'codex', label: id, nativeSessionId: `provider-${id}`, createdAt: _reshape_fixtureEpoch(0, 0, 1), updatedAt: 5000 - index,
  run: { runId: `retained-${id}` }, capabilities })
 useAppStore.setState({ recoveryCandidates: [managed('selected', 0), managed('original', 1), managed('other', 2)] })
 vi.mocked(api.sessions.nativeSessions).mockResolvedValue({ hostId: 'local', executorId: 'codex', providerId: 'codex',
  availability: 'available', capabilities, sessions: [], issues: [] })
 vi.spyOn(api.sessions, 'historyPage').mockImplementation(async input => ({ agentSessionId: input.agentSessionId === 'other' ? 'wrong' : input.agentSessionId,
  source: { providerId: 'codex', nativeSessionId: `provider-${input.agentSessionId}` }, nextCursor: null,
  items: [{ id: 'request', kind: 'user-message', contentParts: [{ kind: 'text', text: 'Actual managed request' }] }] }))
 await act(async () => root.render(<NewTabSurface tabGroupId="group" />))
 await act(async () => document.querySelector<HTMLButtonElement>('.launcher-resume-trigger')!.click())
 await act(async () => observer.notify([0, 1, 2]))
 const original = document.querySelector<HTMLElement>('[data-resume-key$="-original"]')!, other = document.querySelector<HTMLElement>('[data-resume-key$="-other"]')!
 expect(original.textContent).toContain('Input · Actual managed request'); expect(other.textContent).toContain('Preview could not be read')
 expect(api.sessions.historyPage).toHaveBeenCalledWith({ hostId: 'local', agentSessionId: 'original' }, { limit: 100 })
 vi.mocked(api.sessions.historyPage).mockImplementationOnce(() => new Promise(() => {}))
 await act(async () => original.click())
 expect(original.textContent).toContain('Input · Actual managed request')
 expect(document.querySelector('.launcher-resume__detail')!.textContent).toContain('Actual managed request')
 expect(document.querySelector<HTMLButtonElement>('.launcher-resume__footer .primary-button')!.disabled).toBe(false)
 expect(api.sessions.launchAgent).not.toHaveBeenCalled()
})

it('keeps retained row observations and the selected reading subtree stable as other previews settle', async () => {
 await open()
 await act(async () => calls[0]!.resolve(page(calls[0]!, 'Selected original **rich** message')))
 const before = { messages: renders.messages, observes: observer.observes, disconnects: observer.disconnects }
 expect(before.messages).toBeGreaterThan(0); expect(before.observes).toBe(30)
 await act(async () => observer.notify([0, 1, 2]))
 await act(async () => calls[1]!.resolve(page(calls[1]!, 'Unrelated preview one')))
 await act(async () => calls[2]!.resolve(page(calls[2]!, 'Unrelated preview two')))
 expect(document.querySelector('.launcher-resume__detail')!.textContent).toContain('Selected original')
 expect(row(1).textContent).toContain('Unrelated preview one')
 expect(renders.messages).toBe(before.messages)
 expect(observer.observes).toBe(before.observes)
 expect(observer.disconnects).toBe(before.disconnects)
 await act(async () => row(1).click())
 const changed = calls.at(-1)!
 await act(async () => changed.resolve(page(changed, 'New selected full history')))
 expect(renders.messages).toBeGreaterThan(before.messages)
 expect(document.querySelector('.launcher-resume__detail')!.textContent).toContain('New selected full history')
 expect(observer.observes).toBe(before.observes)
 expect(api.sessions.launchAgent).not.toHaveBeenCalled()
})
