// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { AgentSessionHistoryReadPage } from '@agentmux/core'
import type { ConversationObservation } from '@agentmux/core/conversation'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const prompt = 'Compare these settings'
const choice = () => dom.container.querySelector<HTMLButtonElement>('.composer-follow-ups__choice')

async function open() {
  const session = composerSession()
  const nativeSource = { providerId: session.providerId, nativeSessionId: 'native-original' }
  const source = { kind: 'native', ...nativeSource } as const
  const original = { ...session, capabilities: { ...session.capabilities, followUpPrompts: 'assistant-reply' as const },
    nativeHandle: { kind: 'provider', providerId: session.providerId, sessionId: nativeSource.nativeSessionId } as const }
  const available: AgentSessionHistoryReadPage = { hostId: session.hostId, agentSessionId: session.id, source: 'native', kind: 'follow-ups',
    nativeSource, revision: 'a'.repeat(64), availability: 'available', order: 'chronological-page', nextCursor: null, budgetBytes: 65536,
    items: [], followUpReply: { recordId: 'reply', atHead: true, prompts: [prompt, 'Review the appearance'] } }
  let observe!: (value: ConversationObservation) => void
  vi.spyOn(api.conversation, 'observeConversation').mockImplementation(async (_reference, listener) => {
    observe ??= listener
    return { hostId: 'local', sourceHostId: 'local', agentSessionId: session.id, scope: { sources: [source] },
      coverage: [{ source, current: 'complete-through-cut', earlier: 'unknown-before', origin: 'unknown', gaps: [] }],
      closed: new AbortController().signal, dispose() {} }
  })
  const readOriginal = api.sessions.readHistory
  const read = vi.fn(async (): Promise<AgentSessionHistoryReadPage> => available)
  vi.spyOn(api.sessions, 'readHistory').mockImplementation((...args) => args[1].kind === 'follow-ups' ? read() : readOriginal(...args))
  const send = vi.spyOn(useAppStore.getState(), 'send')
  useAppStore.setState({ sessions: [original], agentComposerDrafts: {} })
  await dom.render(<AgentSessionComposer sessionId={session.id} />)
  expect(choice()?.textContent).toBe(prompt)
  return { available, read, send, invalidate: () => observe({ kind: 'invalidated', hostId: 'local', sourceHostId: 'local', agentSessionId: session.id, source }) }
}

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
  expect(dom.container.querySelector('.composer-follow-ups [role=status]')?.textContent).toContain('Reply changed')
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
  const feedback = document.querySelector('.composer-mailbox .composer-notice, .composer-feedback')
  expect(feedback?.textContent).toContain('Could not confirm this suggestion')
  expect(feedback?.textContent).not.toContain('private native source')
  await act(async () => feedback!.querySelector('button')!.click())
  expect(choice()?.textContent).toBe(prompt)
  expect(dom.draft()).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
})
