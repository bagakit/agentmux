// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
it('groups real Session controls and interrupts only the current reply', async () => {
  const interrupt = vi.spyOn(useAppStore.getState(), 'interrupt').mockResolvedValue()
  const session = composerSession()
  useAppStore.setState({ sessions: [{ ...session, status: { state: 'working', source: 'native-hook', observedAt: 1 } }] })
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
  expect(button.title).toContain('keep this session')
  const identity = group.querySelector('.composer-agent-identity')!
  const mailbox = actions.querySelector('.composer__mailbox')!
  expect([...actions.querySelectorAll(':scope > button')]).toEqual([mailbox, button])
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
  expect(useAppStore.getState().sessions).toEqual([{ ...session, status: { state: 'working', source: 'native-hook', observedAt: 1 } }])
  expect(dom.draft()).toBe('Keep my draft')
})
