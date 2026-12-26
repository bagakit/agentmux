// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { AgentSessionHistoryReadPage } from '@agentmux/core'
import type { ConversationObservation } from '@agentmux/core/conversation'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { api } from '../src/renderer/src/lib/api'
import { followUpInsertion } from '../src/renderer/src/lib/composer-follow-up-reading'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const prompt = 'Compare these settings'
const status = () => document.querySelector('.composer-follow-ups [role=status], .composer-mailbox .composer-notice, .composer-feedback')
const unavailable = () => dom.container.querySelector<HTMLButtonElement>('.composer-follow-ups__info')
async function expandUnavailable() {
  expect(unavailable()?.getAttribute('aria-label')).toBe('追问暂时无法读取')
  expect(unavailable()?.getAttribute('aria-expanded')).toBe('false')
  expect(status()).toBeNull()
  await dom.click('.composer-follow-ups__info')
  expect(status()?.textContent).toContain('重新读取')
}
const choice = () => dom.container.querySelector<HTMLButtonElement>('.composer-follow-ups__choice')

it('does not mistake a suggestion substring for an already selected sentence', () => {
  expect(followUpInsertion('Keep my draft', 'my draft')).toBe('\nmy draft')
})

function deferredPage() {
  let resolve!: (page: AgentSessionHistoryReadPage) => void, reject!: (cause: Error) => void
  const promise = new Promise<AgentSessionHistoryReadPage>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

async function open(failures?: number, unsupported = false, nativeTurnId?: string) {
  const session = composerSession()
  const nativeSource = { providerId: session.providerId, nativeSessionId: 'native-original' }
  const source = { kind: 'native', ...nativeSource } as const
  const original = { ...session, ...(failures === undefined ? {} : { status: { state: 'done', source: 'native-hook', observedAt: 10 } as const }), capabilities: { ...session.capabilities, followUpPrompts: 'assistant-reply' as const },
    ...(nativeTurnId ? { mainSessionActivity: { nativeTurnId, state: 'idle', source: 'native-hook', sourceId: 'source',
      nativeSessionId: nativeSource.nativeSessionId, run: session.control.run, hookReceiptId: 'hook', observedAt: 10, sequence: 1 } as const } : {}),
    nativeHandle: { kind: 'provider', providerId: session.providerId, sessionId: nativeSource.nativeSessionId } as const }
  const available: AgentSessionHistoryReadPage = { hostId: session.hostId, agentSessionId: session.id, source: 'native', kind: 'follow-ups',
    nativeSource, revision: 'a'.repeat(64), availability: 'available', order: 'chronological-page', nextCursor: null, budgetBytes: 65536,
    items: [], followUpReply: { recordId: 'reply', atHead: failures === undefined,
      ...(nativeTurnId ? { turnId: 'answer', throughTurnId: 'background' } : {}), prompts: [prompt, 'Review the appearance'] } }
  const listeners: ((value: ConversationObservation) => void)[] = []
  const watches: AbortController[] = []
  vi.spyOn(api.conversation, 'observeConversation').mockImplementation(async (_reference, listener) => {
    listeners.push(listener)
    const watch = new AbortController()
    watches.push(watch)
    return { hostId: 'local', sourceHostId: 'local', agentSessionId: session.id, scope: { sources: [source] },
      coverage: [{ source, current: unsupported ? 'unsupported' : 'complete-through-cut', earlier: 'unknown-before', origin: 'unknown', readExtent: { through: 'unread' }, gaps: [] }],
      closed: watch.signal, dispose() { watch.abort() } }
  })
  const readOriginal = api.sessions.readHistory
  const read = vi.fn(async (): Promise<AgentSessionHistoryReadPage> => available)
  for (let attempt = 0; attempt < (failures ?? 0); attempt++) read.mockRejectedValueOnce(new Error('private source'))
  vi.spyOn(api.sessions, 'readHistory').mockImplementation((...args) => args[1].kind === 'follow-ups' ? read() : readOriginal(...args))
  const send = vi.spyOn(useAppStore.getState(), 'send')
  useAppStore.setState({ sessions: [original], agentComposerDrafts: {} })
  await dom.render(<AgentSessionComposer sessionId={session.id} />)
  if (failures === undefined) expect(choice()?.textContent).toBe(prompt)
  const notify = (kind: ConversationObservation['kind'], index = 0) => listeners[index]!({ kind, hostId: 'local', sourceHostId: 'local', agentSessionId: session.id, source })
  return { available, read, send, watches, notify, invalidate: () => notify('invalidated'), interrupt: () => notify('unavailable') }
}

it.each(['answer', 'background'])('rechecks the same reply across a confirmed background turn with activity on %s', async turn => {
  const { available, read, send } = await open(0, false, turn)
  expect(choice()?.textContent).toBe(prompt)
  await dom.click('.composer-follow-ups__choice')
  expect(dom.draft()).toBe(prompt)
  read.mockResolvedValue({ ...available, followUpReply: { ...available.followUpReply!, turnId: 'other', throughTurnId: 'unrelated' } })
  await dom.click('.composer-follow-ups__more')
  await dom.click('.composer-follow-ups ul button')
  expect(choice()).toBeNull()
  expect(dom.draft()).toBe(prompt)
  expect(send).not.toHaveBeenCalled()
})

it('keeps the click and focus when original history changes but the reply is confirmed unchanged', async () => {
  const { available, read, send, invalidate } = await open()
  const pressed = choice()!
  let finish!: (value: AgentSessionHistoryReadPage) => void
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await act(async () => { pressed.focus(); pressed.click() })
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => { invalidate(); invalidate() })
  await act(async () => finish(available))
  expect(dom.draft()).toBe(prompt)
  expect(document.activeElement).toBe(pressed)
  expect(pressed.dataset.inDraft).toBe('true')
  expect(read).toHaveBeenCalledTimes(3)
  expect(send).not.toHaveBeenCalled()
})

it('waits for confirmation and rejects a changed revision even with the same record and suggestions', async () => {
  const { available, read, send } = await open()
  let finish!: (value: AgentSessionHistoryReadPage) => void
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await dom.click('.composer-follow-ups__choice')
  expect(choice()?.getAttribute('aria-busy')).toBe('true')
  const updated = { ...available, revision: 'b'.repeat(64) }
  await act(async () => finish(updated))
  expect(dom.draft()).toBeUndefined()
  expect(choice()?.getAttribute('aria-busy')).not.toBe('true')
  expect(dom.container.querySelector('.composer-follow-ups [role=status]')?.textContent).toContain('回复已更新')
  read.mockResolvedValueOnce(updated)
  await dom.click('.composer-follow-ups__choice')
  expect(dom.draft()).toBe(prompt)
  expect(dom.container.querySelector('.composer-follow-ups [role=status]')).toBeNull()
  expect(send).not.toHaveBeenCalled()
})

it('reports a failed recheck and lets a fresh read restore choices without writing to the draft', async () => {
  const { read, send } = await open()
  read.mockRejectedValueOnce(new Error('private native source'))
  await dom.click('.composer-follow-ups__choice')
  expect(choice()).toBeNull()
  const feedback = status()
  expect(feedback?.textContent).toContain('追问读取失败，未写入')
  expect(feedback?.textContent).not.toContain('private native source')
  await act(async () => feedback!.querySelector('button')!.click())
  expect(choice()?.textContent).toBe(prompt)
  expect(dom.draft()).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
})

it('explains an empty confirmation after a click and withdraws the old choices', async () => {
  const { available, read, send } = await open()
  const { followUpReply: _, ...base } = available
  read.mockResolvedValueOnce({ ...base, availability: 'empty' })
  await dom.click('.composer-follow-ups__choice')
  expect(choice()).toBeNull()
  expect(status()?.textContent).toContain('建议已撤回，未写入')
  expect(dom.draft()).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(2)
  expect(send).not.toHaveBeenCalled()
})

it('interrupts an in-flight selection and the queued choices, then lets a person choose again before the late read finishes', async () => {
  const { available, read, send, interrupt, invalidate } = await open()
  let finish!: (value: AgentSessionHistoryReadPage) => void
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await dom.click('.composer-follow-ups__more')
  await dom.click('.composer-follow-ups__choice')
  await dom.click('.composer-follow-ups ul button')
  await act(async () => interrupt())
  expect(status()?.textContent).toContain('来源中断，未写入')
  expect(choice()).toBeNull()
  await act(async () => invalidate())
  expect(status()?.textContent).toContain('来源中断，未写入')
  expect(choice()?.textContent).toBe(prompt)
  expect(dom.draft()).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(3)
  await dom.click('.composer-follow-ups__choice')
  await act(async () => finish(available))
  expect(status()).toBeNull()
  expect(dom.draft()).toBe(prompt)
  expect(read).toHaveBeenCalledTimes(4)
  expect(send).not.toHaveBeenCalled()
})

it('reopens a closed observation on request and never replays an interrupted click', async () => {
  const { available, read, send, watches } = await open()
  const baseline = watches.length
  const late = deferredPage()
  read.mockReturnValueOnce(late.promise)
  await dom.click('.composer-follow-ups__choice')
  await act(async () => watches[0]!.abort())
  expect(choice()).toBeNull()
  expect(status()?.textContent).toContain('重新读取')
  expect(watches).toHaveLength(baseline)
  vi.mocked(api.conversation.observeConversation).mockRejectedValueOnce(new Error('Still offline'))
  await dom.click('.composer-follow-ups__status button')
  await expandUnavailable()
  expect(read).toHaveBeenCalledTimes(2)
  await dom.click('.composer-follow-ups__status button')
  expect(watches).toHaveLength(baseline + 1)
  expect(choice()?.textContent).toBe(prompt)
  expect(status()).toBeNull()
  await act(async () => late.resolve(available))
  expect(dom.draft()).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(3)
  await dom.click('.composer-follow-ups__choice')
  expect(dom.draft()).toBe(prompt)
  expect(send).not.toHaveBeenCalled()
})

it('reopens a lost native source even if the outer watch stays alive and honors a newer recovery notice', async () => {
  const { available, read, send, watches, notify, interrupt } = await open()
  const baseline = watches.length
  const late = deferredPage()
  read.mockReturnValueOnce(late.promise)
  await dom.click('.composer-follow-ups__choice')
  await act(async () => interrupt())
  expect(status()?.textContent).toContain('重新读取')
  const observe = vi.mocked(api.conversation.observeConversation)
  const original = observe.getMockImplementation()!
  for (const resumed of [false, true]) {
    observe.mockImplementationOnce(async (...args) => {
      const handle = await original(...args)
      if (resumed) notify('invalidated', watches.length - 1)
      return { ...handle, coverage: handle.coverage.map(value => ({ ...value, current: 'unavailable' as const })) }
    })
    await dom.click('.composer-follow-ups__status button')
    if (!resumed) await expandUnavailable()
  }
  expect(watches).toHaveLength(baseline + 2)
  expect(choice()?.textContent).toBe(prompt)
  await act(async () => { interrupt(); late.resolve(available) })
  expect(choice()?.textContent).toBe(prompt)
  expect(dom.draft()).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(3)
  await act(async () => notify('invalidated', watches.length - 1))
  expect(read).toHaveBeenCalledTimes(4)
  await dom.click('.composer-follow-ups__choice')
  expect(dom.draft()).toBe(prompt)
  expect(send).not.toHaveBeenCalled()
})

it('finishes a continuously invalidated check without adopting a stale reply or automatically replaying it', async () => {
  const { available, read, send, invalidate } = await open()
  let remaining = 15
  read.mockImplementation(async () => {
    await Promise.resolve()
    if (remaining-- > 0) invalidate()
    return available
  })
  await dom.click('.composer-follow-ups__choice')
  expect(read).toHaveBeenCalledTimes(3)
  expect(dom.draft()).toBeUndefined()
  expect(status()?.textContent).toContain('回复持续更新，未写入')
  expect(choice()).toBeNull()
  remaining = 0
  await dom.click('.composer-follow-ups__status button')
  expect(choice()?.textContent).toBe(prompt)
  expect(status()).toBeNull()
  expect(read).toHaveBeenCalledTimes(4)
  expect(dom.draft()).toBeUndefined()
  await dom.click('.composer-follow-ups__choice')
  expect(dom.draft()).toBe(prompt)
  expect(send).not.toHaveBeenCalled()
})

it('presents a fresh revision after the burst without replaying the original click', async () => {
  const { available, read, send, invalidate } = await open()
  const next = { ...available, followUpReply: { recordId: 'new', atHead: true, prompts: ['Another option'] } }
  const duringUpdate = async () => { invalidate(); return available }
  read.mockImplementationOnce(duringUpdate).mockImplementationOnce(duringUpdate).mockResolvedValue(next)
  await dom.click('.composer-follow-ups__choice')
  expect(choice()).toBeNull()
  expect(status()?.textContent).toContain('回复持续更新')
  await act(async () => invalidate())
  expect(choice()?.textContent).toBe('Another option')
  expect(dom.draft()).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(4)
  await dom.click('.composer-follow-ups__choice')
  expect(dom.draft()).toBe('Another option')
  expect(send).not.toHaveBeenCalled()
})

it('checks clicks made during a background read and inserts distinct selections in click order just once', async () => {
  const { available, read, send, invalidate } = await open()
  let finish!: (value: AgentSessionHistoryReadPage) => void
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await act(async () => invalidate())
  await dom.click('.composer-follow-ups__more')
  const extra = dom.container.querySelector<HTMLButtonElement>('.composer-follow-ups ul button')!
  await act(async () => { extra.click(); extra.click(); choice()!.focus(); choice()!.click() })
  expect(extra.getAttribute('aria-busy')).toBe('true')
  await act(async () => finish(available))
  expect(dom.draft()).toBe('Review the appearance\n' + prompt)
  expect(document.activeElement).toBe(choice())
  await dom.click('.composer-follow-ups__choice')
  expect(read).toHaveBeenCalledTimes(4)
  expect(send).not.toHaveBeenCalled()
})

it('confirms a focused recommendation from the keyboard without sending, then sends the exact draft once when explicitly requested', async () => {
  const { available, read, send } = await open()
  send.mockImplementation(() => true)
  const suggestion = choice()!
  expect(suggestion.tagName).toBe('BUTTON')
  suggestion.focus()
  const keyboard = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  await act(async () => {
    suggestion.dispatchEvent(keyboard)
    if (!keyboard.defaultPrevented) suggestion.click()
  })
  await act(async () => read.mockResolvedValueOnce(available))
  await vi.waitFor(() => expect(dom.draft()).toBe(prompt))
  expect(document.activeElement).toBe(suggestion)
  expect(send).not.toHaveBeenCalled()

  await dom.click('button[aria-label="Send"]')
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0]?.[1]).toBe(prompt)
})

it.each([
  ['ArrowDown', 'isComposing', true],
  ['ArrowDown', 'keyCode', 229],
  ['Escape', 'isComposing', true],
  ['Escape', 'keyCode', 229],
] as const)('leaves expanded follow-up navigation to the IME for %s via %s', async (key, marker, value) => {
  await open()
  const more = dom.container.querySelector<HTMLButtonElement>('.composer-follow-ups__more')!
  await dom.click('.composer-follow-ups__more')
  more.focus()
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  Object.defineProperty(event, marker, { value })
  await act(async () => { more.dispatchEvent(event) })
  expect(event.defaultPrevented).toBe(false)
  expect(document.activeElement).toBe(more)
  expect(more.getAttribute('aria-expanded')).toBe('true')
})


it('recovers a settled reply once on opening, then ignores late notifications and focus', async () => {
  const { watches, read, send, interrupt, invalidate } = await open(1)
  expect(choice()?.textContent).toBe(prompt)
  expect(watches).toHaveLength(1)
  expect(watches[0]?.signal.aborted).toBe(true)
  await act(async () => { interrupt(); invalidate(); dom.container.querySelector<HTMLElement>('[contenteditable=true]')!.focus() })
  expect(read).toHaveBeenCalledTimes(2)
  expect(status()).toBeNull()
  expect(choice()?.textContent).toBe(prompt)
  expect(dom.draft()).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
})

it('keeps repeated background interruptions compact and lets the reader leave details without stopping recovery', async () => {
  const { read, send, interrupt, invalidate } = await open()
  await act(async () => { interrupt(); interrupt() })
  const icon = unavailable()!
  await expandUnavailable()
  const retry = status()!.querySelector('button')!
  retry.focus()
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  await act(async () => { retry.dispatchEvent(escape) })
  expect(escape.defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(icon)
  expect(status()).toBeNull()
  await expandUnavailable()
  await act(async () => dom.container.querySelector<HTMLElement>('[contenteditable=true]')!.focus())
  expect(status()).toBeNull()
  expect(unavailable()).toBe(icon)
  expect(read).toHaveBeenCalledTimes(1)
  await act(async () => invalidate())
  expect(unavailable()).toBeNull()
  expect(choice()?.textContent).toBe(prompt)
  expect(dom.draft()).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
})

it.each(['read', 'reconnect'])('keeps a failed %s retry compact when no suggestion was chosen', async mode => {
  const { available, watches, invalidate, read, send } = await open()
  if (mode === 'reconnect') await act(async () => watches[0]!.abort())
  else {
    read.mockRejectedValueOnce(new Error('offline'))
    await act(async () => invalidate())
  }
  await expandUnavailable()
  read.mockRejectedValueOnce(new Error('still offline'))
  await dom.click('.composer-follow-ups__retry')
  await expandUnavailable()
  const { followUpReply: _, ...empty } = available
  read.mockResolvedValueOnce({ ...empty, availability: 'empty' })
  await dom.click('.composer-follow-ups__retry')
  expect(unavailable()).toBeNull()
  expect(status()).toBeNull()
  expect(choice()).toBeNull()
  expect(dom.draft()).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
})

it('dismisses an active retry without reopening on late failure or losing the next update', async () => {
  const { read, send, invalidate } = await open()
  read.mockRejectedValueOnce(new Error('offline'))
  await act(async () => invalidate())
  const late = deferredPage()
  read.mockReturnValueOnce(late.promise)
  await expandUnavailable()
  await dom.click('.composer-follow-ups__retry')
  await expandUnavailable()
  await dom.click('[aria-label="关闭追问提示"]')
  await act(async () => late.reject(new Error('late')))
  expect(unavailable()).toBeNull()
  expect(status()).toBeNull()
  await act(async () => invalidate())
  expect(choice()?.textContent).toBe(prompt)
  expect(send).not.toHaveBeenCalled()
})

it.each(['focus', 'notification', 'button'] as const)('bounds settled recovery until %s and never inserts on recovery', async trigger => {
  const { watches, read, send, invalidate, available } = await open(2)
  expect(read).toHaveBeenCalledTimes(2)
  expect(unavailable()?.getAttribute('aria-expanded')).toBe('false')
  expect(status()).toBeNull()
  if (trigger === 'button') {
    await expandUnavailable()
    expect(status()?.textContent).not.toContain('private source')
    const { followUpReply: _, ...empty } = available
    read.mockResolvedValueOnce({ ...empty, availability: 'empty' })
    await dom.click('.composer-follow-ups__status button')
    expect(choice()).toBeNull()
  } else {
    await act(async () => {
      if (trigger === 'notification') invalidate()
      else dom.container.querySelector<HTMLElement>('[contenteditable=true]')!.focus()
    })
    expect(choice()?.textContent).toBe(prompt)
  }
  expect(read).toHaveBeenCalledTimes(3)
  expect(watches).toHaveLength(1)
  expect(watches[0]?.signal.aborted).toBe(true)
  expect(unavailable()).toBeNull()
  expect(status()).toBeNull()
  expect(dom.draft()).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
})

it('rejects a foreign confirmation without claiming that the original suggestion was withdrawn', async () => {
  const { available, read, send } = await open()
  read.mockResolvedValueOnce({ ...available, hostId: 'different-host' })
  await dom.click('.composer-follow-ups__choice')
  expect(choice()).toBeNull()
  expect(status()?.textContent).toContain('重新读取')
  expect(status()?.textContent).not.toContain('已撤回')
  await dom.click('.composer-follow-ups__status button')
  expect(choice()?.textContent).toBe(prompt)
  expect(dom.draft()).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
})

it.each(['late success', 'late failure'] as const)('dismisses settled recovery despite %s', async mode => {
  const { read, send, watches, available, invalidate } = await open(2)
  const late = deferredPage()
  read.mockReturnValueOnce(late.promise)
  await act(async () => invalidate())
  await expandUnavailable()
  expect(dom.container.querySelector('[aria-label="关闭追问提示"] [data-semantic-icon="action.close"]')).not.toBeNull()
  await dom.click('[aria-label="关闭追问提示"]')
  expect(watches[0]?.signal.aborted).toBe(true)
  await act(async () => {
    if (mode === 'late failure') late.reject(new Error('late'))
    else late.resolve(available)
  })
  expect(read).toHaveBeenCalledTimes(3)
  expect(watches).toHaveLength(1)
  expect(status()).toBeNull()
  expect(choice()).toBeNull()
  expect(send).not.toHaveBeenCalled()
})

it('keeps a direct read for a provider without native observation', async () => {
  const { read, watches, send } = await open(undefined, true)
  expect(read).toHaveBeenCalledTimes(1)
  expect(watches[0]?.signal.aborted).toBe(true)
  await dom.click('.composer-follow-ups__choice')
  expect(dom.draft()).toBe(prompt)
  expect(read).toHaveBeenCalledTimes(2)
  expect(send).not.toHaveBeenCalled()
})
