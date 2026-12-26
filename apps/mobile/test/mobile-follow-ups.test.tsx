import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MobileConversationSurface } from '../src/conversation/MobileConversationSurface'
import { createBrowserPlatform } from '../src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, deferred, editor, fixture, mount, mounted, paste, waitForElement } from './conversation-fixture'
import { activityStatus } from './activity-status-fixture'

beforeEach(async () => { localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
afterEach(async () => {
  for (const item of mounted.splice(0)) { await act(async () => item.root.unmount()); item.element.remove() }
})

function original() {
  const f = fixture(), session = f.sessions.get('session-original')!
  const nativeSource = { providerId: session.providerId, nativeSessionId: 'native-session-original' }
  Object.assign(session, { nativeHandle: { kind: 'provider', providerId: session.providerId, sessionId: nativeSource.nativeSessionId },
    semanticStatus: { state: 'done', source: 'native-hook', nativeTurnId: 'turn', observedAt: Date.now(), run: session.run } })
  const reply = { hostId: 'local', agentSessionId: session.agentSessionId, nativeSource, revision: 'revision', kind: 'follow-ups',
    followUpReply: { recordId: 'reply', atHead: true, turnId: 'turn', prompts: ['核对这次变更', '继续检查边界'] } }
  const read = vi.fn(async () => reply)
  Object.assign(f.client, { readAgentSessionHistory: read, statusAgent: async (id: string) => activityStatus(f.sessions.get(id)!) })
  const platform = createBrowserPlatform()
  const surface = (agentSessionId = session.agentSessionId, visible = true) => <MobileConversationSurface client={f.client}
    agentSessionId={agentSessionId} visible={visible} connection={{ state: 'connected', message: '原 Host' }} platform={platform} />
  return { f, session, surface, read, reply }
}

it('reveals recovery actions on tap without putting a temporary outage over the conversation', async () => {
  const { f, surface, read, reply } = original()
  read.mockRejectedValue(new Error('temporary failure'))
  const { element } = await mount(surface())
  const icon = await waitForElement(element, 'button[aria-label="追问暂时无法读取"]')
  expect(element.querySelector('.composer-follow-ups__status')).toBeNull()
  await click(icon)
  const retry = await waitForElement(element, '.composer-follow-ups__retry')
  read.mockResolvedValue(reply)
  await click(retry)
  expect((await waitForElement(element, '.composer-follow-ups__choice')).textContent).toContain('核对这次变更')
  expect(element.contains(icon)).toBe(false)
  expect(f.submit).not.toHaveBeenCalled()
})

it('appends original follow-ups in tap order to the latest draft once, with no automatic send', async () => {
  const { f, surface, read, reply, session } = original()
  const { element } = await mount(surface())
  const first = await waitForElement(element, '.composer-follow-ups__choice')
  expect(read).toHaveBeenCalledWith({ hostId: 'local', agentSessionId: session.agentSessionId, source: 'native',
    kind: 'follow-ups', limit: 12, expectedRun: session.run }, expect.objectContaining({ signal: expect.anything() }))
  const originalEditor = editor(element)
  await paste(element, '已有草稿')
  const pending = deferred<typeof reply>()
  read.mockReturnValueOnce(pending.promise)
  await click(button(element, '还有 1 条追问'))
  await click(first)
  await click(first)
  await click(button(element, '加入草稿: 继续检查边界'))
  await paste(element, '，手动补充')
  expect(originalEditor.textContent).not.toContain('核对这次变更')
  await act(async () => pending.resolve(reply))
  await click(first)
  expect(editor(element)).toBe(originalEditor)
  expect(originalEditor.textContent).toMatch(/已有草稿，手动补充\s*核对这次变更\s*继续检查边界$/u)
  expect(originalEditor.textContent?.match(/核对这次变更/gu)).toHaveLength(1)
  expect(f.submit).not.toHaveBeenCalled()
})

it.each(['revision', 'turn', 'source'] as const)('drops a choice if the original %s changed while checking', async change => {
  const { f, surface, read, reply } = original()
  const { element } = await mount(surface())
  const first = await waitForElement(element, '.composer-follow-ups__choice')
  await paste(element, '原草稿')
  read.mockResolvedValueOnce(change === 'revision' ? { ...reply, revision: 'new-revision' } : change === 'turn'
    ? { ...reply, followUpReply: { ...reply.followUpReply, turnId: 'new-turn' } }
    : { ...reply, nativeSource: { ...reply.nativeSource, nativeSessionId: 'other-native' } })
  await click(first)
  expect(editor(element).textContent).toBe('原草稿')
  expect(element.querySelector('.composer-follow-ups__status')?.textContent).toContain(change === 'revision' ? '回复已更新' : '未写入')
  expect(f.submit).not.toHaveBeenCalled()
})

it('suspends hidden work and fences a late result to its own draft and original Agent', async () => {
  const { f, surface, read, reply } = original()
  const view = await mount(surface('session-original', false))
  expect(read).not.toHaveBeenCalled()
  await view.render(surface())
  const first = await waitForElement(view.element, '.composer-follow-ups__choice')
  await paste(view.element, '原草稿')
  const pending = deferred<typeof reply>()
  read.mockReturnValueOnce(pending.promise)
  await click(first)
  await view.render(surface('other'))
  await paste(view.element, '另一份草稿')
  await act(async () => pending.resolve(reply))
  expect(editor(view.element).textContent).toBe('另一份草稿')
  await view.render(surface())
  expect(editor(view.element).textContent).toBe('原草稿')
  expect(f.submit).not.toHaveBeenCalled()
})
