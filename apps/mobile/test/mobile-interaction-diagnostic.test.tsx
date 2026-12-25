import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileConversationSurface } from '../src/conversation/MobileConversationSurface'
import { createLocalDrafts } from '../src/conversation/local-drafts'
import { MobileLocalDraftsOwner, useMobileLocalDrafts } from '../src/conversation/local-drafts-owner'
import { createBrowserPlatform } from '../src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, evidence, fixture, mount, mounted, session } from './conversation-fixture'

afterEach(async () => {
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
  vi.restoreAllMocks()
})

it('keeps a Question diagnostic local to the latest observation and never downgrades a delivered answer', async () => {
  localStorage.clear()
  await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
  const f = fixture(), original = session(), platform = createBrowserPlatform()
  original.pendingInteraction = { request: { kind: 'question', id: 'topic', agentSessionId: original.agentSessionId,
    evidence: { ...evidence, source: 'native-rpc' },
    questions: [{ id: 'choice', prompt: '发送到哪里？', options: [{ id: 'team', label: '工作群' }] }] } }
  f.sessions.set(original.agentSessionId, original)
  const inspect = vi.fn()
  f.client.inspectAgentInteractionOperation = inspect
  f.respond.mockRejectedValueOnce(new Error('answer transport offline'))
  let owner!: ReturnType<typeof useMobileLocalDrafts>
  function Conversation() {
    owner = useMobileLocalDrafts()
    return <MobileConversationSurface client={f.client} agentSessionId={original.agentSessionId}
      connection={{ state: 'connected', message: '已连接' }} platform={platform} />
  }
  const view = await mount(<MobileLocalDraftsOwner><Conversation /></MobileLocalDraftsOwner>)
  await click(button(view.element, '工作群'))
  const attempt = () => owner.responses.values().next().value!
  expect(attempt().phase).toBe('unknown')
  expect(attempt().message).not.toContain('answer transport offline')
  expect(attempt().diagnostic).toContain('answer transport offline')
  expect(owner.exportBackup()).not.toContain('answer transport offline')
  const input = f.respond.mock.calls[0]![0]
  const receipt = { agentSessionId: input.agentSessionId, operationId: input.operationId, expectedRequest: input.expectedRequest,
    run: input.expectedRun, response: input.response, delivery: 'bytes-accepted', nativeAdoption: 'unknown' }
  const check = () => click(button(view.element, '查询答复结果'))
  inspect.mockRejectedValueOnce(new Error('inspection offline')).mockResolvedValueOnce(receipt)
    .mockRejectedValueOnce(new Error('follow-up offline')).mockResolvedValueOnce(null)
  await check()
  expect(attempt().message).not.toContain('inspection offline')
  expect(attempt().diagnostic).toContain('inspection offline')
  await check()
  expect(attempt().phase).toBe('confirmed')
  expect(attempt().diagnostic).toBeUndefined()
  await check()
  expect(attempt().phase).toBe('confirmed')
  expect(attempt().message).toContain('答复已送达')
  expect(attempt().message).not.toContain('follow-up offline')
  expect(attempt().diagnostic).toContain('follow-up offline')
  await owner.save('durable')
  expect(owner.exportBackup()).not.toContain('follow-up offline')
  const cold = createLocalDrafts().responses.values().next().value!
  expect(cold.message).toContain('答复已送达')
  expect(cold.diagnostic).toBeUndefined()
  await check()
  expect(attempt().phase).toBe('confirmed')
  expect(attempt().message).toContain('答复已送达')
  expect(attempt().diagnostic).toBeUndefined()
  expect(f.respond).toHaveBeenCalledOnce()
})
