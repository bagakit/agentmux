// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const workingStatus = { state: 'working', source: 'native-hook', observedAt: 1 } as const

it('groups real Session controls and interrupts only the current reply', async () => {
  const interrupt = vi.spyOn(useAppStore.getState(), 'interrupt').mockResolvedValue()
  const session = { ...composerSession(), status: workingStatus }
  useAppStore.setState({ sessions: [session] })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const groups = dom.container.querySelectorAll('[role="group"][aria-label="Session controls"]')
  expect(groups).toHaveLength(1)
  const group = groups[0]!
  expect([...group.querySelectorAll('button')].map(button => button.getAttribute('aria-label'))).toEqual([
    expect.stringContaining('Agent status and actions'), expect.stringMatching(/^Model\b/), expect.stringContaining('Context usage')
  ])
  const footer = dom.container.querySelector('.composer__toolbar > div:last-child')!
  const button = footer.querySelector<HTMLButtonElement>('[aria-label="Interrupt the current turn"]')!
  const actions = footer.querySelector('[role="group"][aria-label="Message actions"]')!
  expect([...footer.children]).toEqual([group, actions])
  expect(button.querySelector('[data-semantic-icon="conversation.interrupt-turn"]')).not.toBeNull()
  expect(button.title).toContain('Keep this session')
  const identity = group.querySelector('.composer-agent-identity')!
  const mailbox = actions.querySelector('.composer__mailbox')!
  expect([...actions.querySelectorAll(':scope > button')].map(element => element.getAttribute('aria-label'))).toEqual([
    mailbox.getAttribute('aria-label'), 'Interrupt the current turn', 'Send options', 'Send'
  ])
  expect(identity.contains(mailbox)).toBe(false)
  // 两个 disclosure 依旧各自独立，只是机制不同了：身份走 AgentAvatar 的 hover/focus 门户
  // （`aria-describedby` 指向它自己的面板），mailbox 仍走原生 popover。要守的是"互不相干"，
  // 不是"都用 popovertarget"——旧断言钉的是后者，而那个机制已经不在身份这一侧了。
  const mailboxTarget = mailbox.getAttribute('popovertarget')
  expect(mailboxTarget).toBeTruthy()
  expect(identity.getAttribute('popovertarget')).toBeNull()
  const avatar = identity.querySelector('.agent-avatar')!
  expect(avatar.getAttribute('aria-describedby')).toBeNull()
  await dom.hover('.composer-agent-identity .agent-avatar')
  const describedBy = avatar.getAttribute('aria-describedby')
  expect(describedBy).toBeTruthy()
  expect(describedBy).not.toBe(mailboxTarget)
  expect(document.getElementById(describedBy!)?.classList.contains('agent-identity-popover')).toBe(true)
  expect(interrupt).not.toHaveBeenCalled()
  await dom.click('.composer__mailbox')
  expect(interrupt).not.toHaveBeenCalled()
  await dom.click('[aria-label="Interrupt the current turn"]')
  expect(interrupt).toHaveBeenCalledExactlyOnceWith('agent-1')
  expect(useAppStore.getState().sessions).toEqual([session])
  expect(dom.draft()).toBe('Keep my draft')
})

it('sends or queues the working Agent draft from pointer and keyboard controls without interrupting', async () => {
  const state = useAppStore.getState()
  const send = vi.spyOn(state, 'send').mockReturnValue(false)
  const enqueue = vi.spyOn(state, 'enqueueAgentSteer').mockReturnValue(false)
  const interrupt = vi.spyOn(state, 'interrupt').mockResolvedValue()
  const session = { ...composerSession(), status: workingStatus }
  useAppStore.setState({ sessions: [session] })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('[aria-label="Send"]')
  expect(send).toHaveBeenCalledExactlyOnceWith(session.id, 'Keep my draft', expect.any(Function), 'manual', undefined,
    expect.objectContaining({ originalSession: expect.objectContaining({ control: session.control }) }))
  expect(enqueue).not.toHaveBeenCalled()

  async function choose(label: string, opening: Event) {
    const options = dom.container.querySelector<HTMLButtonElement>('[aria-label="Send options"]')!
    await act(async () => options.dispatchEvent(opening))
    const menu = document.getElementById(options.getAttribute('aria-controls')!)
    expect(menu?.getAttribute('role')).toBe('menu')
    const items = [...menu!.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter(item => item.textContent === label)
    expect(items, label).toHaveLength(1)
    await act(async () => items[0]!.click())
    await vi.waitFor(() => {
      expect(menu!.isConnected).toBe(false)
      expect(document.activeElement).toBe(options)
    })
  }
  await choose('Queue for later', new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
  expect(enqueue).toHaveBeenCalledExactlyOnceWith(session.id, 'Keep my draft', expect.any(Function), undefined, 'manual', undefined, expect.any(Object))
  expect(send).toHaveBeenCalledTimes(1)
  await choose('Send now', new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }))
  expect(send).toHaveBeenCalledTimes(2)
  expect(enqueue).toHaveBeenCalledTimes(1)
  expect(interrupt).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('Keep my draft')
})

it('offers a second delivery choice only when a pending request has its native message queue', async () => {
  const state = useAppStore.getState()
  const send = vi.spyOn(state, 'send').mockReturnValue(false)
  const interrupt = vi.spyOn(state, 'interrupt').mockResolvedValue()
  const original = composerSession()
  const pending = {
    ...original,
    status: workingStatus,
    pendingInteraction: { kind: 'permission', id: 'request', agentSessionId: original.id, title: 'Review request', options: [],
      evidence: { source: 'native-hook', run: original.control.run, hookReceiptId: 'request', observedAt: 1 } }
  } satisfies ReturnType<typeof composerSession>
  useAppStore.setState({ sessions: [pending] })
  await dom.render(<AgentSessionComposer sessionId={original.id} />)
  expect(dom.container.querySelector('[aria-label="Send options"]')).toBeNull()
  await dom.click('[aria-label="Send after the Agent request ends"]')
  expect(send).toHaveBeenCalledOnce()
  expect(interrupt).not.toHaveBeenCalled()

  await act(async () => useAppStore.setState({ sessions: [{
    ...pending,
    nativeHandle: { kind: 'provider', providerId: original.providerId, sessionId: 'original-native' },
    capabilities: { ...pending.capabilities, nativeConversationInput: { managedRuns: true, interactionQueue: true, idleQueue: false } }
  }] }))
  expect(dom.container.querySelector('[aria-label="Send options"]')).not.toBeNull()
  await dom.click('[aria-label="Send to the Agent’s message queue"]')
  expect(send).toHaveBeenCalledTimes(2)
  expect(interrupt).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('Keep my draft')
})
