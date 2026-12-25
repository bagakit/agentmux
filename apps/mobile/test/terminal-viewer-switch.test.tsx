import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { SearchAddon } from '@xterm/addon-search'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { deferred, session } from './conversation-fixture'
import { hasMobileTerminal } from '../src/conversation/mobile-conversation-client'
import { createBrowserPlatform } from '../src/platform/browser'
import { MobileTerminalViewer } from '../src/terminal/MobileTerminalViewer'

// Keep the production viewer, reader, queue and input owner together. Expose
// parser writes through a textarea so stale bytes are observable across changes.
vi.mock('@agentmux/client-ui/terminal/images', () => ({ activateTerminalImages() {} }))
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  unicode = { activeVersion: '6' }
  loadAddon() {}
  textarea = document.createElement('textarea')
  element?: HTMLElement
  rows = 24; cols = 80
  buffer = { active: { type: 'normal', length: 24, baseY: 0, viewportY: 0 }, normal: { length: 24 } }
  parser = { registerOscHandler() {} }
  constructor(public options: Record<string, unknown>) {}
  open(node: HTMLElement) { this.element = node; node.appendChild(this.textarea) }
  write(bytes: Uint8Array, done: () => void) { this.textarea.value += new TextDecoder().decode(bytes); done() }
  reset() { this.textarea.value = '' }
  focus() {}
  user?: () => void
  data?: (text: string) => void
  onUserInput(cb: () => void) { this.user = cb; return { dispose() {} } }
  onData(cb: (text: string) => void) { this.data = cb; return { dispose() {} } }
  onBinary() { return { dispose() {} } }
  input(text: string) { this.user?.(); this.data?.(text) }
  dispose() { this.textarea.remove() }
} }))

type Receipt = Awaited<ReturnType<AgentMuxHostedClient['reattachAgent']>>
function receipt(id: string, text: string, runId = session(id).run.runId): Receipt {
  const original = { ...session(id), run: { runId } }, dataBytes = new TextEncoder().encode(text)
  return { session: original, attachment: {
    run: { ...original.run, kind: 'agent', agentSessionId: id, providerId: original.providerId, executorId: original.executorId,
      workspacePath: original.workspacePath, pid: 1, nativeService: null, state: 'running', observedAt: 1,
      cols: 80, rows: 24, latestOutputBytes: dataBytes.length, acceptedInputBytes: 0 },
    gap: null, terminal: { type: 'unavailable', reason: 'checkpoint_too_large' }, resizeRevision: 0,
    replay: [{ type: 'data', runId, startByte: 0, endByte: dataBytes.length, dataBytes, data: text }]
  } }
}

function port(runtimeId = 'source') {
  const listeners = new Set<unknown>()
  return { listeners, onEvent: (listener: unknown) => { listeners.add(listener); return () => listeners.delete(listener) },
    runtimeOwnerIdentity: (): { runtimeId: string } | null => ({ runtimeId }), runtimeIdentity: () => ({ hostId: runtimeId, instanceId: runtimeId }),
    agentSession: vi.fn(session), readAgentSession: vi.fn(async (id: string) => session(id)),
    reattachAgent: vi.fn(async (id: string) => receipt(id, runtimeId + id)), releaseRunAttachment: vi.fn(async (_run: { runId: string }) => {}),
    resizeAgent: vi.fn(), writeAgent: vi.fn() }
}
const roots: ReturnType<typeof createRoot>[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  document.body.replaceChildren(); localStorage.clear()
})
function viewer() {
  const node = document.createElement('div'); document.body.appendChild(node)
  const root = createRoot(node); roots.push(root)
  const platform = createBrowserPlatform({ overlayContainer: () => document.body, clipboard: { async writeText() {} } })
  const render = async (client: Partial<ReturnType<typeof port>> | null, id: string, visible = true, targetRuntimeId?: string | null) =>
    act(async () => root.render(<MobileTerminalViewer client={client as unknown as AgentMuxHostedClient | null} agentSessionId={id}
      platform={platform} visible={visible} targetRuntimeId={targetRuntimeId} connection={{ state: 'connected', message: '原连接' }} />))
  const click = async (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
  return { render, node, click, frame: () => node.querySelector('textarea')!.value }
}

it('starts B while A opens, then serializes only the returning A behind its own late release', async () => {
  const c = port(), view = viewer(), opening = deferred<Receipt>(), release = deferred<void>()
  c.reattachAgent.mockReturnValueOnce(opening.promise)
  c.releaseRunAttachment.mockImplementation(async run => { if (run.runId === 'run-A') await release.promise })
  await view.render(c, 'A')
  await view.render(c, 'B', false)
  await view.render(c, 'B')
  expect(view.frame()).toBe('sourceB')
  expect(c.listeners.size).toBe(1)
  await view.render(c, 'A')
  await act(async () => opening.resolve(receipt('A', 'abandoned')))
  expect(c.reattachAgent.mock.calls.map(([id]) => id)).toEqual(['A', 'B'])
  expect(view.frame()).toBe('')
  expect(c.releaseRunAttachment.mock.calls).toEqual([[{ runId: 'run-B' }], [{ runId: 'run-A' }]])
  await act(async () => release.resolve())
  expect(view.frame()).toBe('sourceA')
  expect(c.reattachAgent.mock.calls.map(([id]) => id)).toEqual(['A', 'B', 'A'])
  expect(c.listeners.size).toBe(1)
})

it('keeps search input local on failure and never carries the query to a namesake member', async () => {
  const source = port(), member = port('member'), view = viewer()
  await view.render(source, 'A')
  await view.click('.mobile-terminal-mode')
  await view.click('[aria-label="查找终端输出"]')
  const field = () => view.node.querySelector<HTMLInputElement>('input[type="search"]')
  vi.spyOn(SearchAddon.prototype, 'findNext').mockImplementationOnce(() => { throw new Error('unavailable') })
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), 'sourceA')
    field()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { field()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  expect(view.node.querySelector('output')?.textContent).toBe('查找失败')
  expect(view.frame()).toBe('sourceA')
  expect(view.node.querySelector('[aria-label="终端输入"]')).toBeTruthy()
  expect(source.reattachAgent).toHaveBeenCalledOnce()
  expect(source.writeAgent).not.toHaveBeenCalled()
  expect(source.resizeAgent).not.toHaveBeenCalled()
  await view.render(member, 'A', true, 'member')
  expect(field()).toBeNull()
  await view.click('[aria-label="查找终端输出"]')
  expect(field()?.value).toBe('')
  expect(view.frame()).toBe('memberA')
})

it('separates namesake member bytes and unknown input from the disconnected Source', async () => {
  const source = port(), member = port('member'), view = viewer(), late = deferred<Receipt>()
  await view.render(source, 'A')
  source.writeAgent.mockRejectedValueOnce(new Error('lost receipt'))
  await view.click('.mobile-terminal-mode')
  await view.click('[aria-label="终端 Enter"]')
  expect(source.writeAgent).toHaveBeenCalledTimes(1)
  await view.render(null, 'A')
  expect(view.frame()).toBe('sourceA')
  await view.render(null, 'A', true, null)
  expect(view.frame()).toBe('')
  member.reattachAgent.mockReturnValueOnce(late.promise)
  await view.render(member, 'A', true, 'member')
  expect(view.frame()).toBe('')
  expect(view.node.querySelector<HTMLButtonElement>('.mobile-terminal-mode')!.disabled).toBe(false)
  await act(async () => late.resolve(receipt('A', 'memberA')))
  expect(view.frame()).toBe('memberA')
  await view.render(source, 'A')
  expect(view.frame()).toBe('sourceA')
  expect(view.node.querySelector<HTMLButtonElement>('.mobile-terminal-mode')!.disabled).toBe(true)
  expect(source.writeAgent).toHaveBeenCalledTimes(1)
  expect(member.writeAgent).not.toHaveBeenCalled()
})

it('reads the selected Session exactly when the Hosted directory is missing, and never attaches a mismatched result', async () => {
  const c = port(), view = viewer()
  c.agentSession.mockImplementation(() => { throw new Error('directory unavailable') })
  await view.render(c, 'A')
  expect(view.frame()).toBe('sourceA')
  c.readAgentSession.mockResolvedValueOnce(session('wrong'))
  await view.render(c, 'B')
  expect(view.frame()).toBe('')
  expect(c.readAgentSession.mock.calls).toEqual([['A'], ['B']])
  expect(c.reattachAgent).toHaveBeenCalledTimes(1)
  expect(c.writeAgent).not.toHaveBeenCalled()
})

it('releases the actual replacement Run after the abandoned opening and leaves another SDK independent', async () => {
  const c = port(), other = port(), view = viewer(), late = deferred<Receipt>()
  c.reattachAgent.mockReturnValueOnce(late.promise)
  await view.render(c, 'A')
  await view.render(other, 'A')
  expect.soft(view.frame()).toBe('sourceA')
  expect(c.listeners.size).toBe(0)
  await act(async () => late.resolve(receipt('A', 'late', 'changed-run')))
  expect(c.releaseRunAttachment.mock.calls).toEqual([[{ runId: 'changed-run' }]])
  expect(other.releaseRunAttachment).not.toHaveBeenCalled()
  expect(view.frame()).toBe('sourceA')
})

it('allows explicit discard of only a queued resize when returning after a Run change', async () => {
  const c = port(), view = viewer(), ack = deferred<unknown>()
  c.writeAgent.mockReturnValueOnce(ack.promise)
  await view.render(c, 'A')
  await view.click('.mobile-terminal-mode')
  await view.click('[aria-label="终端 Enter"]')
  await view.click('.mobile-terminal-key--quiet')
  await view.click('.mobile-terminal-size button')
  await view.render(c, 'A', false)
  await act(async () => ack.resolve({ runId: 'run-A', appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1 }))
  c.agentSession.mockReturnValue({ ...session('A'), run: { runId: 'next' } })
  c.reattachAgent.mockResolvedValue(receipt('A', 'current', 'next'))
  await view.render(c, 'A')
  await view.click('.mobile-terminal-mode')
  expect(view.node.querySelector('[data-control="watch"]')).not.toBeNull()
  await view.click('[aria-label="终端阅读与状态"]')
  expect(document.querySelector('.mobile-terminal-unsent')?.textContent ?? '').toContain('80 列 × 24 行')
  await view.click('.mobile-terminal-unsent button')
  await view.click('[aria-label="关闭终端阅读"]')
  await view.click('.mobile-terminal-mode')
  expect(view.node.querySelector('[data-control="control"]')).not.toBeNull()
  expect(c.resizeAgent).not.toHaveBeenCalled()
  expect(c.writeAgent).toHaveBeenCalledTimes(1)
})

it('keeps original output and explicit resizing usable with no raw input capability', async () => {
  const { writeAgent, ...c } = port(), view = viewer()
  c.resizeAgent.mockImplementation(async (_id, run, cols, rows) => ({ ...run, cols, rows }))
  expect(hasMobileTerminal(c as unknown as AgentMuxHostedClient)).toBe(true)
  await view.render(c, 'A')
  expect(view.frame()).toBe('sourceA')
  expect(view.node.querySelector('.mobile-terminal-mode')?.textContent).toBe('调整大小')
  await view.click('.mobile-terminal-mode')
  expect(view.node.querySelector('.mobile-terminal-keys')).toBeNull()
  expect(view.node.querySelector('textarea')!.readOnly).toBe(true)
  expect(c.resizeAgent).not.toHaveBeenCalled()
  await view.click('.mobile-terminal-size button')
  expect(c.resizeAgent.mock.calls).toEqual([['A', { runId: 'run-A' }, 80, 24]])
  expect(writeAgent).not.toHaveBeenCalled()
})

it('reads with neither action, and keeps an earlier unknown receipt reviewable', async () => {
  const c = port(), view = viewer()
  c.writeAgent.mockRejectedValueOnce(new Error('lost receipt'))
  await view.render(c, 'A')
  await view.click('.mobile-terminal-mode')
  await view.click('[aria-label="终端 Enter"]')
  const { writeAgent, resizeAgent, runtimeIdentity, ...passive } = port()
  expect(hasMobileTerminal(passive as unknown as AgentMuxHostedClient)).toBe(true)
  await view.render(passive, 'A')
  expect(passive.reattachAgent).toHaveBeenCalledTimes(1)
  expect(view.node.querySelector('.mobile-terminal-mode')).toBeNull()
  expect(view.node.querySelector('textarea')!.readOnly).toBe(true)
  await view.click('[aria-label="终端阅读与状态"]')
  expect(document.querySelector('.mobile-terminal-details')?.textContent).toContain('已核对，继续输入')
  expect(c.writeAgent).toHaveBeenCalledTimes(1)
  expect(writeAgent).not.toHaveBeenCalled()
  expect(resizeAgent).not.toHaveBeenCalled()
})

it('does not take raw input away when resize or passive observation is absent', async () => {
  const { resizeAgent, reattachAgent, ...c } = port(), view = viewer()
  c.writeAgent.mockResolvedValue({ runId: 'run-A', appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1 })
  expect(hasMobileTerminal(c as unknown as AgentMuxHostedClient)).toBe(true)
  await view.render(c, 'A')
  expect(view.node.querySelector('.mobile-terminal-notice')?.textContent).toContain('尚未提供终端输出')
  await view.click('.mobile-terminal-mode')
  expect(view.node.querySelector('.mobile-terminal-key--quiet')).toBeNull()
  await view.click('[aria-label="终端 Enter"]')
  expect(c.writeAgent.mock.calls).toEqual([[{ agentSessionId: 'A', expectedRun: { runId: 'run-A' }, data: '\r', source: 'user' }]])
  expect(reattachAgent).not.toHaveBeenCalled()
  expect(resizeAgent).not.toHaveBeenCalled()
})

it('exposes a pre-scope receipt only for local review without claiming, blocking or clearing it', async () => {
  const key = 'agentmux-mobile-terminal-intent-v1:A'
  const original = JSON.stringify({ version: 1, runId: 'run-A', intentId: 'old-source-intent', kind: 'input', createdAt: 1 })
  localStorage.setItem(key, original)
  const view = viewer(), c = port('member')
  await view.render(c, 'A', true, 'member')
  expect(view.node.querySelector<HTMLButtonElement>('.mobile-terminal-mode')!.disabled).toBe(false)
  await view.click('[aria-label="终端阅读与状态"]')
  expect(document.body.textContent).not.toContain('old-source-intent')
  await view.click('[aria-label="关闭终端阅读"]')
  const local = port()
  await view.render(local, 'A')
  await view.click('[aria-label="终端阅读与状态"]')
  expect(document.body.textContent).toContain('old-source-intent')
  expect(document.body.textContent).not.toContain('已核对，继续输入')
  await view.click('[aria-label="关闭终端阅读"]')
  local.writeAgent.mockResolvedValue({ runId: 'run-A', appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1 })
  await view.click('.mobile-terminal-mode')
  await view.click('[aria-label="终端 Enter"]')
  expect(local.writeAgent).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem(key)).toBe(original)
})

it.each(['hide', 'switch'])('never waits on an abandoned lookup when returning after %s', async action => {
  const c = port(), view = viewer(), late = deferred<ReturnType<typeof session>>()
  c.agentSession.mockImplementationOnce(() => { throw Error('directory missing') })
  c.readAgentSession.mockReturnValueOnce(late.promise)
  await view.render(c, 'A')
  expect(c.readAgentSession).toHaveBeenCalledTimes(1)
  expect.soft(view.node.querySelector('.mobile-terminal-mode-state')?.textContent).toContain('正在读取')
  const original = view.node.querySelector('textarea')
  if (action === 'hide') await view.render(c, 'A', false)
  else await view.render(c, 'B')
  await view.render(c, 'A')
  if (action === 'hide') expect(view.node.querySelector('textarea')).toBe(original)
  expect.soft(view.frame()).toBe('sourceA')
  expect.soft(view.node.querySelector('.mobile-terminal-notice')?.textContent ?? '').not.toContain('未完成')
  await act(async () => late.resolve({ ...session('A'), run: { runId: 'stale' } }))
  expect(c.reattachAgent.mock.calls.map(([id]) => id)).toEqual(action === 'hide' ? ['A'] : ['B', 'A'])
  expect(c.releaseRunAttachment.mock.calls).toEqual(action === 'hide' ? [] : [[{ runId: 'run-B' }]])
  expect(view.frame()).toBe('sourceA')
})

it.each(['run-A', 'changed-run'])('replaces the retained parser only at the confirmed original raw cut for %s', async runId => {
  const c = port(), next = port(), view = viewer(), late = deferred<Receipt>()
  await view.render(c, 'A')
  const canvas = view.node.querySelector('textarea')
  next.agentSession.mockReturnValue({ ...session('A'), run: { runId } })
  next.reattachAgent.mockReturnValueOnce(late.promise)
  await view.render(next, 'A')
  expect(view.frame()).toBe('sourceA')
  const text = runId === 'run-A' ? 'sourceA-tail' : 'other'
  await act(async () => late.resolve(receipt('A', text, runId)))
  expect(view.node.querySelector('textarea')).toBe(canvas)
  expect(view.frame()).toBe(text)
})

it('isolates a changed Runtime on the same SDK and unconfirmed Runtime observations on different SDKs', async () => {
  const c = port(), view = viewer(), late = deferred<Receipt>()
  await view.render(c, 'A')
  c.runtimeOwnerIdentity = () => ({ runtimeId: 'other' })
  c.reattachAgent.mockReturnValueOnce(late.promise)
  await view.render(c, 'A')
  expect(view.frame()).toBe('')
  await act(async () => late.resolve(receipt('A', 'different')))
  const a = { ...port('unknown1'), runtimeOwnerIdentity: () => null }
  const b = { ...port('unknown2'), runtimeOwnerIdentity: () => null }
  await view.render(a, 'A')
  expect.soft(view.frame()).toBe('unknown1A')
  await view.render(b, 'A')
  expect(view.frame()).toBe('unknown2A')
})

it.each(['missing', 'throwing'])('uses exact original facts once per control gesture when the directory is %s', async kind => {
  const c = port(), view = viewer()
  c.agentSession.mockImplementation(() => { throw Error('directory missing') })
  const { agentSession, ...without } = c
  c.writeAgent.mockResolvedValue({ runId: 'run-A', appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1 })
  c.resizeAgent.mockImplementation(async (_id, run, cols, rows) => ({ ...run, cols, rows }))
  await view.render(kind === 'missing' ? without : c, 'A')
  expect(c.readAgentSession).toHaveBeenCalledTimes(1)
  await view.click('.mobile-terminal-mode')
  expect(view.node.querySelector('[data-control="control"]')).not.toBeNull()
  for (let index = 0; index < 4; index++) await view.click('[aria-label="终端 Enter"]')
  await view.click('.mobile-terminal-key--quiet')
  await view.click('.mobile-terminal-size button')
  expect(c.writeAgent).toHaveBeenCalledTimes(4)
  expect(c.writeAgent.mock.calls.every(([input]) => input.expectedRun.runId === 'run-A')).toBe(true)
  expect(c.resizeAgent.mock.calls).toEqual([['A', { runId: 'run-A' }, 80, 24]])
  expect(c.readAgentSession).toHaveBeenCalledTimes(2)
})

it('never enables a late point-read gesture after hiding or a confirmed Run change', async () => {
  const c = port(), view = viewer(), late = deferred<ReturnType<typeof session>>()
  c.agentSession.mockImplementation(() => { throw Error('directory missing') })
  await view.render(c, 'A')
  c.readAgentSession.mockReturnValueOnce(late.promise)
  await view.click('.mobile-terminal-mode')
  expect(c.readAgentSession).toHaveBeenCalledTimes(2)
  await view.render(c, 'A', false)
  await view.render(c, 'A')
  await act(async () => late.resolve(session('A')))
  expect(view.node.querySelector('textarea')!.readOnly).toBe(true)
  await view.click('.mobile-terminal-mode')
  expect(view.node.querySelector('textarea')!.readOnly).toBe(false)
  await act(async () => {
    for (const listen of c.listeners) (listen as (e: unknown) => void)({ type: 'agent-session', session: { ...session('A'), run: { runId: 'changed' } } })
  })
  expect(view.node.querySelector('textarea')!.readOnly).toBe(true)
  expect(c.writeAgent).not.toHaveBeenCalled()
  expect(c.resizeAgent).not.toHaveBeenCalled()
})

it('a late old Runtime cannot release a namesake Run on the same rebound SDK', async () => {
  const c = port(), view = viewer(), late = deferred<Receipt>()
  c.reattachAgent.mockReturnValueOnce(late.promise)
  await view.render(c, 'A')
  c.runtimeOwnerIdentity = () => ({ runtimeId: 'other' })
  c.reattachAgent.mockResolvedValueOnce(receipt('A', 'replacement'))
  await view.render(c, 'A')
  expect(view.frame()).toBe('replacement')
  await act(async () => late.resolve(receipt('A', 'old')))
  expect(c.releaseRunAttachment).not.toHaveBeenCalled()
  expect(view.frame()).toBe('replacement')
  await view.render(c, 'A', false)
  expect(c.releaseRunAttachment.mock.calls).toEqual([[{ runId: 'run-A' }]])
})
