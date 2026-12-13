import { act, type ReactNode } from 'react'
import type { Editor } from '@tiptap/core'
import { ClientUiProvider, type ClientUiPlatform } from '../../../packages/client-ui/src/platform'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { MoteGroupConversation, useMoteGroups, type MoteGroupCall } from '../../../packages/client-ui/src/components/MoteGroupConversation'
import { MoteGroupDetails } from '../../../packages/client-ui/src/components/MoteGroupSettings'
import { MoteGroupFiles } from '../../../packages/client-ui/src/components/MoteGroupFiles'
import { MoteDirectThreads, type ReadMoteConversationWork } from '../../../packages/client-ui/src/components/MoteDirectThreads'
import type { MoteGroupDiscussionProgress, MoteGroupMessage, MoteGroupSummary } from '@agentmux/core/mote/group'
import { ipcResult, unwrapIpcResult } from '../src/shared/ipc-result'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const group: MoteGroupSummary = { id: 'room', name: 'Readable original group', lastMessage: null, revision: 1,
  avatarMoteIds: [], announcement: null, topic: null, members: [{ moteId: 'member', name: 'Original member', state: 'active', role: 'member', thread: null,
    target: { spaceId: 'member', zoneId: 'original-zone', expectedResource: { hostId: 'local', workspaceId: 'scratch', workspacePath: '/scratch' } } }] }

const disposals: Array<() => Promise<void>> = []
function mount(renderMessageAvatar: ClientUiPlatform['renderMessageAvatar'] = () => null, copyText: ClientUiPlatform['copyText'] = async () => true) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  disposals.push(async () => { await act(async () => root.unmount()); container.remove() })
  const platform: ClientUiPlatform = { overlayContainer: () => container, copyText,
    bindComposerFocus: () => () => {}, renderMessageAvatar, renderProjectIcon: () => null,
    renderProjectLabel: () => null, renderIcon: () => null }
  return { root: { render: (node: ReactNode) => root.render(<ClientUiProvider platform={platform}>{node}</ClientUiProvider>) },
    container, button: (name: string) => [...container.querySelectorAll('button')].find(button => button.textContent === name || button.getAttribute('aria-label') === name) }
}
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose()
  vi.useRealTimers()
})

it('opens both forms of link for both public authors and copies the exact original body', async () => {
  const openHttpLink = vi.fn(), copyText = vi.fn<ClientUiPlatform['copyText']>(async () => true)
  const { root, container } = mount(undefined, copyText)
  const member = group.members[0]!
  const urls = ['https://example.test/notes', 'https://example.test/source']
  const body = `@Original member 看 [原文](${urls[0]}) 和 ${urls[1]}，再核对 [群中提及的文件](notes/review.md)。\n\n# 原标题\n\n    echo source`
  const human: MoteGroupMessage = { id: 'human-link', groupId: group.id, sequence: 1, createdAt: 1, body,
    author: { kind: 'human', id: 'viewer' }, deliveries: [{ moteId: member.moteId, operationId: 'original-delivery', status: 'accepted' }] }
  const mote: MoteGroupMessage = { ...human, id: 'mote-link', sequence: 2, replyToMessageId: human.id, deliveries: [],
    author: { kind: 'mote', name: member.name, moteId: member.moteId } }
  const rpc = vi.fn(async (_method: string, _input: unknown) => ({ group, viewerId: 'viewer', messages: [human, mote], nextBeforeSequence: null }))
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={group.id} candidates={[]}
    onOpen={() => {}} onClose={() => {}} openHttpLink={openHttpLink} />))
  expect(openHttpLink).not.toHaveBeenCalled()
  for (const message of [human, mote]) {
    const row = container.querySelector(`[data-group-message-id="${message.id}"]`)!
    expect(row.querySelector('.log-turn > [data-speech-heading] .log-turn__who')?.textContent).toBe(
      message.author.kind === 'human' ? '我' : member.name)
    const links = row.querySelectorAll<HTMLAnchorElement>('a[role="link"]')
    expect([...links].map(link => link.title)).toEqual(urls)
    expect(row.querySelector('.md-heading')?.textContent).toBe(message.author.kind === 'human' ? '# 原标题' : '原标题')
    expect(row.querySelector('pre code')?.textContent).toBe('echo source')
    expect(row.querySelector('.mote-group__mention')?.textContent).toBe(message.author.kind === 'human' ? '@Original member' : undefined)
    await act(async () => {
      links[0]!.click()
      links[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      row.querySelector<HTMLButtonElement>('[aria-label="更多消息操作"]')!.click()
    })
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(item => item.textContent === '复制完整消息')!.click())
  }
  expect(openHttpLink.mock.calls.map(([url]) => url)).toEqual([...urls, ...urls])
  expect(container.querySelector('.mote-group__quote')?.textContent).toBe(`我 · @Original member 看 原文 和 ${urls[1]}，再核对 群中提及的文件。`)
  expect(copyText.mock.calls.map(([text]) => text)).toEqual([body, body])
  expect(rpc.mock.calls).toEqual([['space.mote.group.inspect', { groupId: group.id, limit: 60, receiptProjection: 'stored', includeDiscussionProgress: true }]])
})

it('mounts a large published body through the shared reader on demand', async () => {
  const { root, container } = mount()
  const body = '原公屏没有替代摘要。'.repeat(210) + '\n\n查看 [末尾原链接](https://example.test/last)。'
  const original: MoteGroupMessage = { id: 'large', groupId: group.id, sequence: 1, createdAt: 1, body,
    author: { kind: 'human', id: 'viewer' }, deliveries: [] }
  const rpc = vi.fn(async () => ({ group, viewerId: 'viewer', messages: [original], nextBeforeSequence: null }))
  const openHttpLink = vi.fn()
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={group.id} candidates={[]}
    onOpen={() => {}} onClose={() => {}} openHttpLink={openHttpLink} />))
  const reading = container.querySelector('[data-group-message-id="large"] .conversation-progressive-body')!
  expect(reading.getAttribute('data-conversation-body-presented')).toBe('false')
  await act(async () => reading.querySelector<HTMLButtonElement>('button')!.click())
  expect(reading.getAttribute('data-conversation-body-presented')).toBe('true')
  await act(async () => reading.querySelector('a')!.click())
  expect(openHttpLink).toHaveBeenCalledExactlyOnceWith('https://example.test/last', expect.any(Object))
})

it.each([1, 60])('edits the original draft while preserving %i already rendered public messages', async count => {
  const { root, container } = mount()
  const messages = Array.from({ length: count }, (_, index): MoteGroupMessage => ({
    id: `saved-${index}`, sequence: index + 1, groupId: group.id, createdAt: 1000 + index, body: `Original message ${index}`,
    author: { kind: 'human', id: 'viewer' }, deliveries: [],
  }))
  const rpc = vi.fn(async () => ({ group, viewerId: 'viewer', messages, nextBeforeSequence: null }))
  const write = vi.fn()
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={group.id} candidates={[]}
    draft={{ read: () => undefined, write }} onOpen={() => {}} onClose={() => {}} />))
  const input = container.querySelector<HTMLElement & { editor: Editor }>('[aria-label="群消息"]')!
  const first = container.querySelector('[data-group-message-id="saved-0"] .log-turn')!
  expect(first.getAttribute('data-aligned-in-row')).toBe('true')
  await act(async () => input.editor.commands.focus())
  const callsBefore = rpc.mock.calls.length
  const formats = vi.spyOn(Date.prototype, 'toLocaleString')
  try {
    await act(async () => input.editor.commands.insertContent('New original draft'))
    expect(input.textContent).toBe('New original draft')
    expect(container.querySelector('[data-group-message-id="saved-0"] .log-turn')).toBe(first)
    expect(formats.mock.contexts.filter(date => date instanceof Date && date.getTime() >= 1000 && date.getTime() < 1000 + count)).toHaveLength(0)
    expect(rpc).toHaveBeenCalledTimes(callsBefore)
  } finally { formats.mockRestore() }
  await act(async () => first.querySelector<HTMLButtonElement>('[aria-label="更多消息操作"]')!.click())
  await act(async () => [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(item => item.textContent === '回复此消息')!.click())
  expect(write).toHaveBeenLastCalledWith(group.id, expect.objectContaining({ body: 'New original draft', replyToMessageId: 'saved-0' }))
})

it('uses the configured profile for the confirmed viewer and the Mote face for original members', async () => {
  const avatar = vi.fn(() => <span data-profile-avatar />)
  const { root, container } = mount(avatar)
  const sender = group.members[0]!
  const message = { id: 'own', sequence: 1, groupId: group.id, createdAt: 1, body: 'Original', deliveries: [] } as const
  const messages = [{ ...message, author: { kind: 'human', id: 'viewer' } },
    { ...message, id: 'visitor', sequence: 2, author: { kind: 'human', id: 'other' } },
    { ...message, id: 'mote', sequence: 3, author: { kind: 'mote', moteId: sender.moteId, name: sender.name } }]
  const rpc = vi.fn(async () => ({ group, viewerId: 'viewer', messages, nextBeforeSequence: null }))
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={group.id} candidates={[]}
    renderMoteAvatar={id => <span data-member-avatar={id} />} onOpen={() => {}} onClose={() => {}} />))
  expect(avatar).toHaveBeenCalledWith({ speaker: { role: 'human', id: 'viewer' }, name: '我', size: 22 })
  expect(container.querySelector('[data-group-message-id=own] [data-profile-avatar]')).not.toBeNull()
  expect(container.querySelector('[data-group-message-id=visitor] [data-profile-avatar]')).toBeNull()
  expect(container.querySelector('[data-group-message-id=mote] [data-member-avatar]')?.getAttribute('data-member-avatar')).toBe(sender.moteId)
})

it('reads an older public message’s private progress by its exact source', async () => {
  const { root, container } = mount()
  const member = group.members[0]!
  const room = { ...group, members: [member, { ...member, moteId: 'peer', name: 'Peer' }] }
  const original: MoteGroupMessage = { id: 'older-original', sequence: 1, groupId: room.id, createdAt: 1, author: { kind: 'human', id: 'viewer' },
    body: 'Public question', deliveries: [] }
  const messages = [original, ...Array.from({ length: 13 }, (_, i) => ({ ...original, sequence: i + 2, id: 'newer-' + i }))]
  const reference: MoteGroupDiscussionProgress = { messageId: 'original-a2a', sourceMessageId: original.id, sequence: 1, canAdvance: true,
    senderMoteId: member.moteId, recipientMoteId: 'peer', state: 'unconfirmed' }
  const rpc = vi.fn(async (method: string) => method === 'space.mote.group.progress'
    ? { groupId: room.id, messages: [original], discussionProgress: [{ ...reference, state: 'notified' }] }
    : { group: room, viewerId: 'viewer', nextBeforeSequence: null, messages, discussionProgress: [reference] })
  await act(async () => root.render(<MoteGroupConversation groupId={room.id} call={rpc as MoteGroupCall}
    candidates={[]} onOpen={() => {}} onClose={() => {}} />))
  const disclosure = container.querySelector<HTMLButtonElement>('[data-group-message-id="older-original"] .mote-group__progress')!
  expect(disclosure.getAttribute('aria-label')).toContain('Original member → Peer')
  expect(disclosure.getAttribute('aria-label')).toContain('待核对')
  await act(async () => disclosure.click())
  expect(rpc).toHaveBeenCalledWith('space.mote.group.progress', { groupId: room.id, messageIds: [original.id] })
  expect(container.querySelector('.mote-group__receipt-popover [aria-label="群内讨论进展"]')?.textContent).toContain('已通知')
  expect(disclosure.getAttribute('aria-label')).not.toContain('待核对')
})

it('selects an exact active recipient from a typed group mention and sends by keyboard', async () => {
  const { root, container } = mount()
  const removed = { ...group.members[0]!, moteId: 'removed', name: 'Original departed', state: 'removed' as const }
  const room = { ...group, members: [...group.members, removed] }
  const rpc = vi.fn(async (method: string, params: { body?: string }) => method === 'space.mote.group.send'
    ? { message: { id: 'sent', groupId: room.id, sequence: 1, createdAt: 1, body: params.body,
      author: { kind: 'human', id: 'user' }, deliveries: [] } }
    : { group: room, viewerId: 'user', messages: [], nextBeforeSequence: null })
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={room.id}
    candidates={[]} onOpen={() => {}} onClose={() => {}} />))
  const input = container.querySelector<HTMLElement & { editor: Editor }>('[aria-label="群消息"]')!
  expect(input.closest('[data-agent-composer]')?.querySelector('.composer-tools')?.getAttribute('data-mode')).toBe('collapsed')
  await act(async () => { input.editor.commands.focus(); input.editor.commands.insertContent('请 @Original') })
  const menu = container.querySelector('[aria-label="点名成员"]')!
  expect(menu.textContent).toBe('Original member')
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  expect(document.activeElement).toBe(menu.querySelector('button'))
  await act(async () => menu.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(input.querySelector('[data-tool-reference="mote"]')?.textContent).toBe('@Original member')
  expect(container.querySelector('[aria-label="选择参与成员"]')).toBeNull()
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })))
  expect(rpc.mock.calls.filter(([method]) => method === 'space.mote.group.send')).toHaveLength(0)
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(rpc).toHaveBeenCalledWith('space.mote.group.send', expect.objectContaining({ groupId: room.id,
    body: expect.stringMatching(/^请\s+@Original member\s*$/u), recipientIds: ['member'], receiptProjection: 'stored' }))
  expect(rpc.mock.calls.find(([method]) => method === 'space.mote.group.send')?.[1]).not.toHaveProperty('selectedMentions')
})

it('uses the saved group identity and retains it against an older observation', async () => {
  const { root, container, button } = mount()
  const member = group.members[0]!
  const topic = { ...member.target, zoneId: 'files-origin' }
  const saved = { ...group, revision: 4, avatarMoteIds: [member.moteId], topic,
    announcement: { body: 'Publish the original scope', operationId: 'saved-announcement', updatedAt: 1 } }
  const rpc = vi.fn(async () => ({ group, messages: [], nextBeforeSequence: null, viewerId: 'user' }))
  await act(async () => root.render(<MoteGroupConversation initialGroup={saved} call={rpc as MoteGroupCall} groupId={group.id}
    candidates={[]} topicCandidates={[{ target: topic, name: 'Research sources' }]} onOpenTopicFiles={() => {}}
    renderMoteAvatar={id => <span data-original-face={id} />} onOpen={() => {}} onClose={() => {}} />))
  expect(container.querySelector('.mote-group__identity [data-original-face="member"]')).not.toBeNull()
  expect(container.querySelector('[aria-label="群文件"]')?.textContent).toBe('Research sources')
  expect(container.querySelector('.mote-group__current-announcement summary')?.textContent).toContain('Publish the original scope')
  const input = container.querySelector<HTMLElement & { editor: Editor }>('[aria-label="群消息"]')!
  await act(async () => { input.editor.commands.focus(); input.editor.commands.insertContent('@Original') })
  expect(container.querySelector('[aria-label="点名成员"] [data-original-face="member"]')).not.toBeNull()
  await act(async () => { input.editor.commands.clearContent() })
  expect(container.querySelector('[role="tablist"]')).toBeNull()
  expect(button('Club 成员')?.getAttribute('aria-expanded')).toBe('false')
  await act(async () => button('Club 成员')!.click())
  expect(button('Club 成员')?.getAttribute('aria-expanded')).toBe('true')
  expect(container.querySelector('[role="tablist"] [role="tab"]:last-child')?.textContent).toBe('Original member')
  await act(async () => container.querySelector('[role="tablist"] [role="tab"]:last-child')!
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(container.querySelector('[role="tablist"]')).toBeNull()
  expect(document.activeElement).toBe(button('Club 成员'))
})

it('opens the original Group Thread on selection and restores the public draft', async () => {
  const { root, container, button } = mount()
  const member = group.members[0]!
  const original = { hostId: 'local', agentSessionId: 'exact-group-thread' }
  const room = { ...group, members: [{ ...member, thread: original }, { ...member, moteId: 'idle', name: 'Idle member' }] }
  const messages = [{ id: 'original-public', sequence: 1, groupId: group.id, createdAt: 1, body: 'Original public record', deliveries: [],
    author: { kind: 'human', id: 'viewer' } }]
  const rpc = vi.fn(async () => ({ group: room, messages, nextBeforeSequence: null, viewerId: 'viewer' }))
  const renderThread = vi.fn(() => <p>Original Thread record</p>)
  const write = vi.fn()
  await act(async () => root.render(<MoteGroupConversation initialGroup={room} call={rpc as MoteGroupCall} groupId={room.id} candidates={[]}
    renderThread={renderThread} draft={{ read: () => ({ body: 'Keep this draft', recipientIds: [] }), write }} onOpen={() => {}} onClose={() => {}} />))
  expect(renderThread).not.toHaveBeenCalled()
  await act(async () => button('Club 成员')!.click())
  await act(async () => button('群聊')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })))
  expect(renderThread).toHaveBeenLastCalledWith(original)
  expect(document.activeElement).toBe(button(member.name))
  expect(container.querySelector('[role="tabpanel"]')?.textContent).toBe('Original Thread record')
  expect(container.querySelector('.mote-group__timeline, .mote-group__composer')).toBeNull()
  await act(async () => button('Idle member')!.click())
  expect(container.querySelector('[role="tabpanel"]')?.textContent).toContain('暂无群内会话')
  await act(async () => button('群聊')!.click())
  expect(container.querySelector('[data-group-message-id="original-public"]')).not.toBeNull()
  expect(container.querySelector('[aria-label="群消息"]')?.textContent).toBe('Keep this draft')
  expect(write).not.toHaveBeenCalled()
})

it.each([
  [[], undefined, 'contextual'],
  [[], 'original-frozen', undefined],
  [['departed-member'], undefined, undefined],
] as const)('uses contextual participation for a new unaddressed draft only (%j, %j)', async (recipientIds, operationId, participation) => {
  const { root, button } = mount()
  const rpc = vi.fn(async (method: string, request: { body?: string; participation?: string }) => method === 'space.mote.group.send'
    ? { message: { id: 'sent', groupId: group.id, sequence: 1, body: request.body, createdAt: 1, author: { kind: 'human', id: 'user' }, deliveries: [] } }
    : { group, viewerId: 'user', messages: [], nextBeforeSequence: null })
  await act(async () => root.render(<MoteGroupConversation initialGroup={group} groupId={group.id} call={rpc as MoteGroupCall} candidates={[]}
    draft={{ read: () => ({ body: 'Can anyone confirm the result?', recipientIds: [...recipientIds], ...(operationId ? { operationId } : {}) }), write() {} }}
    onOpen={() => {}} onClose={() => {}} />))
  await act(async () => button(operationId ? '继续原发送' : '发送')!.click())
  const sent = rpc.mock.calls.find(([method]) => method === 'space.mote.group.send')?.[1]
  expect(sent).toMatchObject({ body: 'Can anyone confirm the result?', recipientIds: [] })
  expect(sent?.participation).toBe(participation)
})

it('shows an unavailable recipient and clears its selection only on explicit request', async () => {
  const { root, button, container } = mount()
  const room = { ...group, members: [{ ...group.members[0]!, state: 'removed' as const }] }
  const rpc = vi.fn(async (method: string, request: { body?: string; participation?: string }) => method === 'space.mote.group.send'
    ? { message: { id: 'sent', groupId: group.id, sequence: 1, body: request.body, createdAt: 1, author: { kind: 'human', id: 'user' }, deliveries: [] } }
    : { group: room, viewerId: 'user', messages: [], nextBeforeSequence: null })
  await act(async () => root.render(<MoteGroupConversation initialGroup={room} groupId={room.id} call={rpc as MoteGroupCall} candidates={[]}
    draft={{ read: () => ({ body: 'Keep my original wording', recipientIds: ['member'] }), write() {} }} onOpen={() => {}} onClose={() => {}} />))
  expect(container.querySelector('.mote-group__composer [role="status"]')?.textContent).toContain('1 个点名已失效')
  await act(async () => button('清除失效点名')!.click())
  expect(button('清除失效点名')).toBeUndefined()
  await act(async () => button('发送')!.click())
  expect(rpc.mock.calls.find(([method]) => method === 'space.mote.group.send')?.[1]).toMatchObject({
    body: 'Keep my original wording', recipientIds: [], participation: 'contextual'
  })
})

it('uses the precise original reply and shows each member’s delivery milestone', async () => {
  const { root, container, button } = mount()
  const member = group.members[0]!
  const other = { ...member, moteId: 'other', name: 'Other member' }
  const alsoWaiting = { ...member, moteId: 'also-waiting', name: 'Another waiting member' }
  const failed = { ...member, moteId: 'failed', name: 'Failed member' }
  const sent: MoteGroupMessage = { id: 'original', groupId: group.id, sequence: 1, createdAt: 1, body: '@Original member See this note about @Other member',
    author: { kind: 'human', id: 'viewer' }, deliveries: [
      { moteId: member.moteId, operationId: 'first-delivery', status: 'accepted' },
      { moteId: other.moteId, operationId: 'other-delivery', status: 'pending', participation: 'contextual' },
      { moteId: alsoWaiting.moteId, operationId: 'also-waiting-delivery', status: 'pending' },
      { moteId: failed.moteId, operationId: 'failed-delivery', status: 'failed' },
    ] }
  const reply: MoteGroupMessage = { ...sent, id: 'known-reply', sequence: 2, body: 'Original result\n\n- Read the `evidence`', deliveries: [], replyToMessageId: sent.id,
    author: { kind: 'mote', moteId: member.moteId, name: member.name } }
  const unrelated: MoteGroupMessage = { ...reply, id: 'unrelated', sequence: 3, replyToMessageId: 'another-original', body: 'Unrelated result',
    author: { kind: 'mote', moteId: other.moteId, name: other.name } }
  const rpc = vi.fn(async () => ({ group: { ...group, members: [member, other, alsoWaiting, failed] }, messages: [sent, reply, unrelated], nextBeforeSequence: null, viewerId: 'viewer' }))
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={group.id} candidates={[]} onOpen={() => {}} onClose={() => {}} />))
  const disclosure = container.querySelector<HTMLButtonElement>('[data-group-message-id="original"] .mote-group__progress')!
  const timeline = container.querySelector<HTMLElement>('.mote-group__timeline')!
  const before = [timeline.scrollTop, timeline.scrollHeight, timeline.childElementCount]
  expect(disclosure.getAttribute('aria-expanded')).toBe('false')
  expect(disclosure.getAttribute('aria-label')).toContain('1 位成员已回报')
  expect(disclosure.getAttribute('aria-label')).toContain('2 位成员等待接收')
  expect(disclosure.getAttribute('aria-label')).toContain('1 位成员投递失败')
  expect(disclosure.querySelector<HTMLElement>('.mote-group__receipt-pie')?.style.getPropertyValue('--receipt-fill')).toBe(
    'conic-gradient(color-mix(in srgb, var(--green) 55%, var(--blue)) 0% 25%, var(--text-3) 25% 75%, var(--red) 75% 100%)'
  )
  expect(disclosure.textContent).toBe('')
  expect(disclosure.parentElement?.querySelector('.log-turn')).toBeTruthy()
  expect([...disclosure.parentElement!.querySelectorAll('.mote-group__mention')].map(node => node.textContent)).toEqual(['@Original member'])
  expect(container.querySelector('.mote-group__receipt-popover')).toBeNull()
  await act(async () => disclosure.click())
  const progress = container.querySelector('.mote-group__receipt-popover [aria-label="投递进展"]')!
  expect([...progress.querySelectorAll('h4')].map(title => title.textContent)).toEqual(['1 已回报', '2 等待接收', '1 投递失败'])
  expect(timeline.contains(progress)).toBe(false)
  expect([timeline.scrollTop, timeline.scrollHeight, timeline.childElementCount]).toEqual(before)
  expect(container.querySelector('[data-group-message-id="known-reply"] .log-turn[data-speaker-role="agent"]')).toBeTruthy()
  expect(container.querySelector('[data-group-message-id="known-reply"] li code')?.textContent).toBe('evidence')
  expect(progress.querySelector('[data-status="reported"]')?.textContent).toContain('Original result')
  expect(progress.querySelector('[data-status="pending"] .mote-group__progress-line button')?.textContent).toBe('核对投递')
  expect(progress.querySelector('[data-status="pending"]')?.textContent).toContain('Other member按需参与')
  expect(progress.textContent).not.toContain('正在送往群内会话')
  expect(progress.textContent).not.toContain('Unrelated result')
  await act(async () => progress.querySelector('button')!.click())
  expect(container.querySelector('.mote-group__receipt-popover')).toBeNull()
  expect(document.activeElement?.getAttribute('data-group-message-id')).toBe(reply.id)
  await act(async () => container.querySelector<HTMLButtonElement>('[data-group-message-id="known-reply"] [aria-label="更多消息操作"]')!.click())
  await act(async () => [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(item => item.textContent === '回复此消息')!.click())
  expect(document.activeElement?.getAttribute('aria-label')).toBe('群消息')
  expect(container.querySelector('.mote-group__quote-preview')?.textContent).toContain('Original result')
  await act(async () => button('Club 成员')!.click())
  const tab = container.querySelector<HTMLButtonElement>('[role="tab"]')!
  await act(async () => tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })))
  expect(document.activeElement?.textContent).toBe(member.name)
  expect(document.activeElement?.getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement?.getAttribute('title')).toBe(`${member.name}的群内会话`)
})

it('opens Group Topic files by group identity with relative paths and rejects a changed binding', async () => {
  const { root, container, button } = mount()
  const target = group.members[0]!.target
  const resource = { ...target.expectedResource, zoneId: target.zoneId, zonePath: '/scratch/research', path: 'research' }
  const rpc = vi.fn(async (method: string, request: { path?: string }) => method.endsWith('.list')
    ? { resource, result: { status: 'directory-listed', complete: true, entries: [{ name: 'Notes.md', path: 'research/Notes.md', isDirectory: false }] } }
    : { resource: { ...resource, zoneId: 'new-binding' }, result: { status: 'read', document: { path: request.path, content: 'Another Topic content' } } })
  await act(async () => root.render(<MoteGroupFiles groupId={group.id} target={target} call={rpc as MoteGroupCall} onBack={() => {}} />))
  expect(rpc).toHaveBeenCalledWith('space.mote.group.file.list', { groupId: group.id, path: '.', limit: 100 })
  await act(async () => button('Notes.md')!.click())
  expect(rpc).toHaveBeenLastCalledWith('space.mote.group.file.read', { groupId: group.id, path: 'Notes.md' })
  expect(container.textContent).toContain('群文件绑定已变化')
  expect(container.textContent).not.toContain('Another Topic content')
})

it.each([
  [{ status: 'pending' }, 'pending', '等待接收', '核对投递'],
  [{ status: 'pending', continuation: 'rejoin-wait' }, 'continuation', '待接续', '继续投递'],
  [{ status: 'unknown', continuation: 'continue-handoff' }, 'continuation', '待接续', '继续投递'],
] as const)('uses the original message for the visible saved member action %j', async (state, phase, title, label) => {
  const { root, container } = mount(), member = group.members[0]!
  const delivery = { ...state, moteId: member.moteId, operationId: 'original-operation',
    issue: '原会话暂不可接收。消息已保留。' } as const
  const message: MoteGroupMessage = { id: 'waiting-publication', groupId: group.id, sequence: 1, createdAt: 1, body: 'Original question',
    author: { kind: 'human', id: 'viewer' }, deliveries: [delivery] }
  const call = vi.fn(async (method: string, _input: { messageId?: string }) => method === 'space.mote.group.retry'
    ? { delivery: { moteId: member.moteId, operationId: delivery.operationId, status: 'accepted' } }
    : { group, messages: [message], nextBeforeSequence: null, viewerId: 'viewer' })
  await act(async () => root.render(<MoteGroupConversation call={call as MoteGroupCall} groupId={group.id} candidates={[]} onOpen={() => {}} onClose={() => {}} />))
  const trigger = container.querySelector<HTMLButtonElement>('[data-group-message-id="waiting-publication"] .mote-group__progress')!
  expect(trigger.getAttribute('aria-label')).toContain('1 位成员' + title)
  await act(async () => trigger.click())
  const row = container.querySelector(`.mote-group__receipt-popover [aria-label="投递进展"] [data-status="${phase}"]`)!
  expect(row.querySelector('small')?.textContent).toContain(delivery.issue)
  const action = row.querySelector('button')!
  expect(action.textContent).toBe(label)
  call.mockClear()
  await act(async () => action.click())
  const original = { groupId: group.id, messageId: message.id }
  const actions = call.mock.calls.filter(([method]) => method !== 'space.mote.group.inspect')
  expect(actions).toEqual(phase === 'pending'
    ? [['space.mote.group.progress', { groupId: group.id, messageIds: [message.id] }]]
    : [['space.mote.group.retry', { ...original, memberId: member.moteId }]])
})

it('shows the exact group assignment and its reported recipient after unrelated messages', async () => {
  const { root, container } = mount()
  const member = group.members[0]!
  const coordinator = { ...member, moteId: 'coordinator', name: 'Coordinator', target: { ...member.target, spaceId: 'coordinator' } }
  const other = { ...member, moteId: 'other', name: 'Another member', target: { ...member.target, spaceId: 'other' } }
  const assignment: MoteGroupMessage = { id: 'frozen-assignment', groupId: group.id, sequence: 1, createdAt: 1,
    body: 'Review the launch checklist', author: { kind: 'mote', moteId: coordinator.moteId, name: coordinator.name },
    deliveries: [{ moteId: member.moteId, operationId: 'admitted', status: 'accepted' }, { moteId: other.moteId, operationId: 'failed', status: 'failed' }] }
  const report: MoteGroupMessage = { ...assignment, id: 'report', sequence: 2, createdAt: 2, body: 'Ready for launch',
    author: { kind: 'mote', moteId: member.moteId, name: member.name }, deliveries: [], replyToMessageId: assignment.id }
  const differentReport: MoteGroupMessage = { ...report, id: 'other-report', replyToMessageId: 'another-assignment',
    author: { kind: 'mote', moteId: other.moteId, name: other.name } }
  const room = { ...group, members: [coordinator, member, other],
    lastMessage: { ...report, id: 'ordinary', author: { kind: 'human', id: 'user' }, body: 'Unrelated discussion' },
    lastAssignment: { messageId: assignment.id, createdAt: assignment.createdAt } }
  const rpc = vi.fn(async (method: string, params: { messageId?: string; replyToMessageId?: string }) => {
    if (method === 'space.mote.direct.list') return { threads: [], nextBeforeSequence: null }
    if (method === 'space.mote.group.list') return { groups: [room], nextBeforeSequence: null }
    return { group: room, messages: params.messageId === assignment.id ? [assignment] : [report, differentReport], nextBeforeSequence: null }
  })
  const read = rpc as ReadMoteConversationWork
  await act(async () => root.render(<MoteDirectThreads mote={coordinator.target} active read={read} readGroup={read} />))
  const progress = container.querySelector('[aria-label="作业进展"]')!
  expect(progress.textContent).toContain(assignment.body)
  expect([...progress.querySelectorAll('li')].map(item => item.textContent)).toEqual(['Original member已回报', 'Another member交付失败'])
  expect(rpc).toHaveBeenCalledWith('space.mote.group.inspect', { groupId: room.id, messageId: assignment.id })
  expect(rpc).toHaveBeenCalledWith('space.mote.group.inspect', { groupId: room.id, replyToMessageId: assignment.id, limit: 12 })
})

it('shows valid slow observations without overlapping background polls', async () => {
  vi.useFakeTimers()
  const { root, container } = mount()
  let inFlight = 0, peak = 0, resolved = 0
  const result = { group, viewerId: 'user', messages: [], nextBeforeSequence: null }
  const request = vi.fn(async (_method, input) => input.receiptProjection !== 'stored' ? result : new Promise(resolve => {
    peak = Math.max(peak, ++inFlight)
    setTimeout(() => {
      --inFlight
      ++resolved
      resolve(result)
    }, 3500)
  }))
  await act(async () => root.render(<MoteGroupConversation call={request as MoteGroupCall} groupId={group.id} candidates={[]} onOpen={() => {}} onClose={() => {}} />))
  await act(async () => { await vi.advanceTimersByTimeAsync(10500) })
  expect(resolved).toBeGreaterThanOrEqual(2)
  expect(container.textContent).toContain(group.name)
  expect(peak).toBe(1)
})

it('batches original messages and keeps fresh history independent of a stalled progress read', async () => {
  vi.useFakeTimers()
  const { root, container } = mount()
  const delivery = { moteId: 'member', operationId: 'original-delivery', status: 'accepted' as const }
  const start: MoteGroupMessage = { id: 'asked', groupId: group.id, sequence: 1, createdAt: 1, body: 'Original question',
    author: { kind: 'human', id: 'viewer' }, deliveries: [delivery] }
  const waiting: MoteGroupMessage = { ...start, id: 'also-asked', sequence: 2,
    deliveries: [{ ...delivery, operationId: 'second-delivery' }] }
  const follow: MoteGroupMessage = { ...start, id: 'later-post', sequence: 3, body: 'Independent new post', deliveries: [] }
  const live = Promise.withResolvers<unknown>()
  let history = [start, waiting]
  const response = (messages: MoteGroupMessage[]) => ({ group, messages, viewerId: 'viewer', nextBeforeSequence: null })
  const call = vi.fn(async (_method, input) => input.receiptProjection === 'stored' ? response(history) : live.promise)
  await act(async () => root.render(<MoteGroupConversation call={call as MoteGroupCall} groupId={group.id} candidates={[]} onOpen={() => {}} onClose={() => {}} />))
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(container.querySelector('[data-group-message-id="asked"] .mote-group__progress')?.getAttribute('aria-label')).toContain('1 位成员已送达')
  expect(call).toHaveBeenCalledWith('space.mote.group.progress', { groupId: group.id, messageIds: [start.id, waiting.id] })
  history = [start, waiting, follow]
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(container.querySelector('[data-group-message-id="later-post"]')?.textContent).toContain(follow.body)
  expect(call.mock.calls.filter(([, input]) => input.receiptProjection !== 'stored')).toHaveLength(1)
  await act(async () => { live.resolve({ groupId: group.id, messages: [
    { ...start, deliveries: [{ ...delivery, turn: 'completed', read: true }] }, waiting,
  ] }) })
  expect(container.querySelector('[data-group-message-id="asked"] .mote-group__progress')?.getAttribute('aria-label')).toContain('1 位成员已读')
  expect(container.querySelector('[data-group-message-id="later-post"]')?.textContent).toContain(follow.body)
})

it('leaves off-page history untouched on an unchanged quiet snapshot', async () => {
  vi.useFakeTimers()
  const { root } = mount()
  let offPageIdsRead = 0
  const history = Array.from({ length: 60 }, (_, index): MoteGroupMessage => ({
    get id() {
      if (index < 48) ++offPageIdsRead
      return 'original-' + index
    },
    groupId: group.id, sequence: index + 1, createdAt: index, body: 'Older message',
    author: { kind: 'human', id: 'viewer' }, deliveries: [],
  }))
  const rpc = vi.fn(async (_method: string, input: { limit: number }) => ({
    group, viewerId: 'viewer', nextBeforeSequence: null, messages: history.slice(-input.limit),
  }))
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={group.id} candidates={[]}
    onOpen={() => {}} onClose={() => {}} />))
  offPageIdsRead = 0
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(rpc).toHaveBeenLastCalledWith('space.mote.group.inspect', { groupId: group.id, limit: 12, receiptProjection: 'stored', includeDiscussionProgress: true })
  expect(offPageIdsRead).toBe(0)
})

it.each([1, 60])('queries only the live delivery with %i completed messages in the original public history', async count => {
  vi.useFakeTimers()
  const { root, container } = mount()
  const delivery = { moteId: 'member', operationId: 'original-delivery', status: 'accepted' as const }
  const waiting: MoteGroupMessage = { id: 'waiting', groupId: group.id, sequence: count + 1, createdAt: 1, body: 'Original question',
    author: { kind: 'human', id: 'viewer' }, deliveries: [delivery] }
  const saved = Array.from({ length: count }, (_, index): MoteGroupMessage => ({
    ...waiting, id: `saved-${index}`, sequence: index + 1,
    deliveries: [{ ...delivery, operationId: `sent-${index}`, read: true, turn: 'completed' }],
  }))
  const finished = { ...waiting, deliveries: [{ ...delivery, read: true as const, turn: 'completed' as const }] }
  let history = [...saved, waiting]
  const rpc = vi.fn(async (method: string, _input: unknown) => method === 'space.mote.group.progress'
    ? { groupId: group.id, messages: [finished] }
    : { group, viewerId: 'viewer', nextBeforeSequence: null, messages: history })
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={group.id} candidates={[]}
    onOpen={() => {}} onClose={() => {}} />))
  const liveRequests = () => rpc.mock.calls.filter(([method]) => method === 'space.mote.group.progress').map(([, input]) => input)
  for (const _tick of [1, 2, 3]) await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  const selected = { groupId: group.id, messageIds: [waiting.id] }
  expect(liveRequests()).toEqual([selected])
  const button = container.querySelector<HTMLButtonElement>('[data-group-message-id="waiting"] .mote-group__progress')!
  expect(button.getAttribute('aria-label')).toContain('已读')
  history = [...history, { ...waiting, id: 'new-public-post', sequence: count + 2, deliveries: [] }]
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(container.querySelector('[data-group-message-id="new-public-post"]')).not.toBeNull()
  expect(liveRequests()).toHaveLength(1)
  await act(async () => button.click())
  expect(liveRequests()).toEqual([selected, selected])
})

it('shares in-flight observation and keeps the confirmed original turn through an older snapshot', async () => {
  vi.useFakeTimers()
  const { root, container } = mount()
  const delivery = { moteId: 'member', operationId: 'same-delivery', status: 'accepted' as const }
  const origin: MoteGroupMessage = { id: 'same-message', groupId: group.id, sequence: 1, createdAt: 1,
    author: { kind: 'human', id: 'viewer' }, body: 'Original question', deliveries: [delivery] }
  const completed = { ...origin, deliveries: [{ ...delivery, read: true as const, turn: 'completed' as const }] }
  const working = { ...origin, deliveries: [{ ...delivery, turn: 'working' as const }] }
  const first = Promise.withResolvers<MoteGroupMessage>()
  let live = 0
  const rpc = vi.fn(async method => method === 'space.mote.group.progress'
    ? { groupId: group.id, messages: [++live === 1 ? await first.promise : working] } : {
    group, viewerId: 'viewer', nextBeforeSequence: null,
    messages: [origin],
  })
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={group.id} candidates={[]}
    onOpen={() => {}} onClose={() => {}} />))
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  const details = container.querySelector<HTMLButtonElement>('.mote-group__progress')!
  await act(async () => details.click())
  expect(live).toBe(1)
  await act(async () => first.resolve(completed))
  expect(details.getAttribute('aria-label')).toContain('已读')
  await act(async () => details.click())
  await act(async () => details.click())
  expect(live).toBe(2)
  expect(details.getAttribute('aria-label')).toContain('已读')
  expect(details.getAttribute('aria-label')).not.toContain('处理中')
})

it.each(['saved first', 'progress first'])('keeps the confirmed original retry when stale failure arrives %s', async order => {
  vi.useFakeTimers()
  const { root, container } = mount()
  const original = { moteId: group.members[0]!.moteId, operationId: 'same-retried-operation' }
  const message: MoteGroupMessage = { id: 'original-retry', groupId: group.id, sequence: 1, createdAt: 1,
    author: { kind: 'human', id: 'viewer' }, body: 'Original question', deliveries: [] }
  let status: MoteGroupMessage['deliveries'][number]['status'] = order === 'saved first' ? 'failed' : 'pending'
  const rpc = vi.fn(async method => method === 'space.mote.group.progress' ? { groupId: group.id, messages: [
    { id: message.id, deliveries: [{ ...original, status: 'accepted', turn: 'completed', read: true }] },
  ] } : { group, viewerId: 'viewer', nextBeforeSequence: null, messages: [{ ...message, deliveries: [{ ...original, status }] }] })
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={group.id} candidates={[]}
    onOpen={() => {}} onClose={() => {}} />))
  const details = container.querySelector<HTMLButtonElement>('.mote-group__progress')!
  await act(async () => details.click())
  status = 'failed'
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(details.getAttribute('aria-label')).toContain('已读')
  expect(container.querySelector('.mote-group__receipt-popover')?.textContent).not.toContain('重试')
})

it('retains a new discussion and a confirmed reply when an older same-source observation arrives', async () => {
  vi.useFakeTimers()
  const { root, container } = mount()
  const member = group.members[0]!
  const room = { ...group, members: [member, { ...member, moteId: 'peer', name: 'Peer' }] }
  const message: MoteGroupMessage = { id: 'discussion-source', groupId: room.id, sequence: 1, createdAt: 1,
    author: { kind: 'human', id: 'viewer' }, body: 'Original topic', deliveries: [] }
  const first: MoteGroupDiscussionProgress = { messageId: 'first-discussion', sourceMessageId: message.id, sequence: 1, canAdvance: false,
    senderMoteId: member.moteId, recipientMoteId: 'peer', state: 'replied' }
  const second: MoteGroupDiscussionProgress = { ...first, messageId: 'second-discussion', sequence: 2, senderMoteId: 'peer',
    recipientMoteId: member.moteId, state: 'unconfirmed', canAdvance: true }
  const late = Promise.withResolvers<unknown>()
  let additions = false, reads = 0
  const progress = { groupId: room.id, messages: [{ id: message.id, deliveries: [] }] }
  const rpc = vi.fn(async method => method === 'space.mote.group.progress'
    ? ++reads === 1 ? { ...progress, discussionProgress: [first] } : late.promise
    : { group: room, viewerId: 'viewer', nextBeforeSequence: null, messages: [message],
      discussionProgress: [{ ...first, state: 'unconfirmed', canAdvance: true }, ...(additions ? [second] : [])] })
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={room.id} candidates={[]}
    onOpen={() => {}} onClose={() => {}} />))
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  const details = container.querySelector<HTMLButtonElement>('.mote-group__progress')!
  expect(details.getAttribute('aria-label')).toContain('已接话')
  await act(async () => { additions = true; details.click(); await vi.advanceTimersByTimeAsync(2000) })
  const visible = () => container.querySelector('.mote-group__receipt-popover [aria-label="群内讨论进展"]')?.textContent
  expect(visible()).toContain('Peer → Original member')
  await act(async () => late.resolve({ ...progress, discussionProgress: [{ ...first, state: 'unconfirmed', canAdvance: true }] }))
  expect(visible()).toContain('Original member → Peer')
  expect(visible()).toContain('已接话')
  expect(visible()).toContain('Peer → Original member')
  expect(visible()).toContain('待核对')
})

it('stops polling a discussion that ages out of the original three-item window', async () => {
  vi.useFakeTimers()
  const { root, container } = mount()
  const member = group.members[0]!
  const room = { ...group, members: [member, { ...member, moteId: 'peer', name: 'Peer' }] }
  const message: MoteGroupMessage = { id: 'long-discussion', groupId: room.id, sequence: 1, createdAt: 1,
    author: { kind: 'human', id: 'viewer' }, body: 'Original topic', deliveries: [] }
  const old: MoteGroupDiscussionProgress = { messageId: 'old-pending', sourceMessageId: message.id, sequence: 1, canAdvance: true,
    senderMoteId: 'peer', recipientMoteId: member.moteId, state: 'queued' }
  const later = Array.from({ length: 3 }, (_, index): MoteGroupDiscussionProgress => ({
    ...old, messageId: 'finished-' + index, sequence: index + 2, senderMoteId: member.moteId, recipientMoteId: 'peer', state: 'replied', canAdvance: false,
  }))
  let window = [old]
  const rpc = vi.fn(async (method: string) => method === 'space.mote.group.progress'
    ? { groupId: room.id, messages: [{ id: message.id, deliveries: [] }], discussionProgress: window }
    : { group: room, viewerId: 'viewer', nextBeforeSequence: null, messages: [message],
      discussionProgress: window.map(entry => ({ ...entry, state: 'queued', canAdvance: true })) })
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={room.id} candidates={[]}
    onOpen={() => {}} onClose={() => {}} />))
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  window = later
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  const details = container.querySelector<HTMLButtonElement>('.mote-group__progress')!
  expect(details.getAttribute('aria-label')).toContain('Original member → Peer')
  expect(details.getAttribute('aria-label')).toContain('已接话')
  expect(rpc.mock.calls.filter(([method]) => method === 'space.mote.group.progress')).toHaveLength(2)
  for (const _tick of [1, 2, 3]) await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(rpc.mock.calls.filter(([method]) => method === 'space.mote.group.progress')).toHaveLength(2)
  await act(async () => details.click())
  expect(container.querySelector('.mote-group__receipt-popover')?.textContent).not.toContain('Peer → Original member')
})

it('leaves a confirmed peer inbox receipt visible when the owner has no later observation', async () => {
  vi.useFakeTimers()
  const { root, container } = mount()
  const member = group.members[0]!
  const room = { ...group, members: [member, { ...member, moteId: 'peer', name: 'Peer' }] }
  const message: MoteGroupMessage = { id: 'peer-source', groupId: room.id, sequence: 1, createdAt: 1,
    author: { kind: 'human', id: 'viewer' }, body: 'Original topic', deliveries: [] }
  const receipt: MoteGroupDiscussionProgress = { messageId: 'peer-inbox', sourceMessageId: message.id, sequence: 1,
    senderMoteId: member.moteId, recipientMoteId: 'peer', state: 'queued', canAdvance: false }
  const rpc = vi.fn(async (method: string) => method === 'space.mote.group.progress'
    ? { groupId: room.id, messages: [{ id: message.id, deliveries: [] }], discussionProgress: [receipt] }
    : { group: room, viewerId: 'viewer', nextBeforeSequence: null, messages: [message], discussionProgress: [receipt] })
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={room.id} candidates={[]}
    onOpen={() => {}} onClose={() => {}} />))
  for (const _tick of [1, 2, 3]) await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(rpc.mock.calls.every(([method]) => method !== 'space.mote.group.progress')).toBe(true)
  const details = container.querySelector<HTMLButtonElement>('.mote-group__progress')!
  expect(details.getAttribute('aria-label')).toContain('已入收件箱')
  await act(async () => details.click())
  expect(rpc.mock.calls.filter(([method]) => method === 'space.mote.group.progress')).toHaveLength(1)
})

it('releases a definitively refused revision through the desktop error envelope and uses a fresh request only after confirmation', async () => {
  const { root, container, button } = mount()
  const reload = vi.fn()
  const requests: Array<{ operationId: string; expectedRevision: number }> = []
  const call = (async (_method: string, input: { operationId: string; expectedRevision: number }) => {
    requests.push(input)
    // One plain envelope crosses Main->preload->Renderer in Desktop.
    const result = await ipcResult(async () => {
      if (input.expectedRevision === 1)
        throw Object.assign(new Error('Read the current settings before confirming a new operation.'), { code: 'MOTE_GROUP_REVISION_CONFLICT' })
      return { group: { ...group, revision: 3 } }
    })
    return unwrapIpcResult(structuredClone(result))
  }) as MoteGroupCall
  const render = (revision: number) => root.render(<MoteGroupDetails group={{ ...group, revision }} candidates={[]} topicCandidates={[]}
    call={call} onReload={reload} onUpdated={() => {}} onPerspective={() => {}} />)
  await act(async () => render(1))
  await act(async () => { button('移出')!.click() })
  expect(reload).toHaveBeenCalledOnce()
  expect(button('继续移出群聊')).toBeUndefined()
  expect(button('移出')!.disabled).toBe(true)
  await act(async () => render(2))
  expect(container.textContent).toContain('已读取新版本')
  expect(requests.map(request => request.expectedRevision)).toEqual([1])
  expect(button('移出')!.disabled).toBe(false)
  await act(async () => { button('移出')!.click() })
  expect(requests.map(request => request.expectedRevision)).toEqual([1, 2])
  expect(requests[1]?.operationId).not.toBe(requests[0]?.operationId)
})

it('keeps the original management request on unknown outcomes', async () => {
  const copy = vi.fn<ClientUiPlatform['copyText']>(async () => true)
  const { root, button, container } = mount(undefined, copy)
  const reload = vi.fn()
  const rpc = vi.fn(async () => { throw new Error('connection lost') })
  await act(async () => root.render(<MoteGroupDetails group={group} candidates={[]} topicCandidates={[]} call={rpc as MoteGroupCall}
    onReload={reload} onUpdated={() => {}} onPerspective={() => {}} />))
  await act(async () => { button('移出')!.click() })
  expect(button('移出')!.disabled).toBe(true)
  expect(container.querySelector('[role="status"]')?.textContent).toContain('移出群聊 · Original member · 结果未确认')
  await act(async () => button('复制诊断')!.click())
  expect(copy).toHaveBeenCalledWith('connection lost', expect.any(Function))
  expect(rpc).toHaveBeenCalledOnce()
  await act(async () => { button('继续移出群聊')!.click() })
  expect(rpc.mock.calls.length).toBe(2)
  expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0])
  expect(reload).not.toHaveBeenCalled()
})

it('keeps the admin role and member participation in separate readable layers', async () => {
  const { root, container } = mount()
  const admin = { ...group.members[0]!, role: 'admin' as const }
  await act(async () => root.render(<MoteGroupDetails group={{ ...group, members: [admin] }} candidates={[]} topicCandidates={[]}
    call={vi.fn() as MoteGroupCall} onReload={() => {}} onUpdated={() => {}} onPerspective={() => {}} />))
  expect(container.querySelector('.mote-group-settings__member-role')?.textContent).toBe('管理员')
  expect(container.querySelector('.mote-group-settings__member-status')?.textContent).toBe('尚未参与发言')
})

it('invites only selected Motes still available in the current group', async () => {
  const { root, container, button } = mount()
  const original = group.members[0]!
  const longName = '跨端协作研究与可靠性验证：原上下文接续'
  const otherLongName = '跨端协作研究与可靠性验证：跨客户端证据'
  const newMember = { ...original, moteId: 'new-member', name: longName, target: { ...original.target, spaceId: 'new-member' } }
  const other = { ...newMember.target, spaceId: 'other-member' }
  const candidates = [{ name: newMember.name, target: newMember.target }, { name: otherLongName, target: other }]
  const rpc = vi.fn(async () => ({ group }))
  const render = (summary: MoteGroupSummary) => root.render(<MoteGroupDetails group={summary} candidates={candidates} topicCandidates={[]}
    call={rpc as MoteGroupCall} onReload={() => {}} onUpdated={() => {}} onPerspective={() => {}}
    renderMoteAvatar={id => <span data-invite-avatar={id} />} />)
  await act(async () => render(group))
  expect(container.querySelector('[data-invite-avatar="new-member"]')).toBeNull()
  const details = container.querySelector<HTMLDetailsElement>('.mote-group-settings__invite')!
  const setOpen = async (open: boolean) => act(async () => { details.open = open; details.dispatchEvent(new Event('toggle')) })
  await setOpen(true)
  expect(container.querySelector('[data-invite-avatar="new-member"]')).not.toBeNull()
  expect([...container.querySelectorAll('.mote-group-settings__invite-option label')].map(label => label.textContent)).toEqual([longName, otherLongName])
  await act(async () => { container.querySelector('input')!.click() })
  expect(container.querySelector('.mote-group-settings__invite-footer')?.textContent).toContain('已选 1 位')
  expect(container.querySelector('label[data-selected="true"]')?.textContent).toBe(longName)
  await setOpen(false)
  expect(container.querySelector('[data-invite-avatar="new-member"]')).toBeNull()
  await setOpen(true)
  expect(container.querySelector('label[data-selected="true"]')?.textContent).toBe(longName)
  expect(button('邀请成员')!.disabled).toBe(false)
  await act(async () => render({ ...group, revision: 2, members: [...group.members, newMember] }))
  expect(button('邀请成员')!.disabled).toBe(true)
  await act(async () => { container.querySelector('input')!.click() })
  await act(async () => { button('邀请成员')!.click() })
  expect(rpc).toHaveBeenCalledExactlyOnceWith('space.mote.group.members.add', expect.objectContaining({ expectedRevision: 2, members: [other] }))
})

it('keeps the current avatar when a stale draft selects only an inactive Mote', async () => {
  const { root, container, button } = mount()
  const original = group.members[0]!
  const current = { ...original, moteId: 'current', name: 'Current member', target: { ...original.target, spaceId: 'current' } }
  const rpc = vi.fn(async () => ({ group }))
  const render = (summary: MoteGroupSummary) => root.render(<MoteGroupDetails group={summary} candidates={[]} topicCandidates={[]}
    call={rpc as MoteGroupCall} onReload={() => {}} onUpdated={() => {}} onPerspective={() => {}} />)
  await act(async () => render({ ...group, members: [original, current] }))
  await act(async () => { button('公告与设置')!.click() })
  await act(async () => { button(original.name)!.click() })
  expect(button(original.name)?.getAttribute('aria-pressed')).toBe('true')
  await act(async () => {
    const announcement = container.querySelector('textarea')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(announcement, 'Keep this announcement')
    announcement.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => render({ ...group, revision: 2, avatarMoteIds: [current.moteId], members: [{ ...original, state: 'removed' }, current] }))
  await act(async () => { button('按新版本继续编辑')!.click() })
  expect(button(current.name)?.getAttribute('aria-pressed')).toBe('true')
  await act(async () => { button('保存群资料')!.click() })
  expect(rpc).toHaveBeenCalledExactlyOnceWith('space.mote.group.update', { groupId: group.id, expectedRevision: 2,
    operationId: expect.any(String), announcement: 'Keep this announcement' })
})

it('keeps a failed group directory page on its original cursor while the first page advances', async () => {
  vi.useFakeTimers()
  const { root, button, container } = mount()
  let newest = 51, offline = true
  const read = vi.fn(async (_method: string, input: { beforeSequence?: number }) => {
    if (input.beforeSequence === undefined) return { groups: [group], nextBeforeSequence: newest }
    if (offline) throw Error('directory page offline')
    return { groups: [{ ...group, id: 'second' }], nextBeforeSequence: null }
  })
  function Directory() {
    const groups = useMoteGroups(read as MoteGroupCall)
    return <>{groups.error}{groups.groups.map(item => item.id).join(',')}
      <button onClick={groups.loadMore}>更多群聊</button><button onClick={groups.refresh}>重读群聊</button></>
  }
  await act(async () => root.render(<Directory />))
  await act(async () => button('更多群聊')!.click())
  newest = 52
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(container.textContent).toContain('directory page offline')
  offline = false
  await act(async () => button('重读群聊')!.click())
  expect(read.mock.calls.map(([, input]) => input.beforeSequence)).toEqual([undefined, 51, undefined, 51])
  expect(container.textContent).toContain('room,second')
  expect(container.textContent).not.toContain('directory page offline')
})

it.each(['directory', 'thread'])('retains the exact direct %s page across polls and leaves a separate latest error intact', async section => {
  vi.useFakeTimers()
  const { root, container, button } = mount()
  const owner = group.members[0]!, peer = { kind: 'mote', moteId: 'other', name: 'Another member' }
  const thread = { id: 'first', participants: [owner, peer] }
  const message = { threadId: thread.id, createdAt: 1, author: peer, deliveries: [] }
  const detail = section === 'thread'
  let newest = 45, offline = true, latestOnline = true
  const rpc = vi.fn(async (method: string, params: { beforeSequence?: number }) => {
    const earlier = params.beforeSequence !== undefined
    if (earlier && offline) throw Error('original page failed')
    if (!earlier && !latestOnline) throw Error('latest failed')
    const nextBeforeSequence = earlier ? null : newest
    return method === 'space.mote.direct.list'
      ? { threads: [{ ...thread, id: earlier ? 'second' : thread.id }], nextBeforeSequence }
      : { thread, messages: [{ ...message, sequence: earlier ? 3 : 45, body: earlier ? 'Original reply' : 'Latest reply', id: earlier ? '3' : '45' }], nextBeforeSequence }
  })
  await act(async () => root.render(<MoteDirectThreads mote={owner.target!} active inline read={rpc as ReadMoteConversationWork} />))
  if (detail) await act(async () => container.querySelector<HTMLButtonElement>('[data-direct-thread-id="first"]')!.click())
  const label = detail ? '更早的消息' : '更多私聊'
  await act(async () => button(label)!.click())
  newest = 46
  await act(async () => { await vi.advanceTimersByTimeAsync(detail ? 3500 : 8000) })
  expect(container.textContent).toContain('original page failed')
  latestOnline = false
  await act(async () => { await vi.advanceTimersByTimeAsync(detail ? 3500 : 8000) })
  expect(container.textContent).toContain('latest failed')
  offline = false
  await act(async () => button('重读' + label)!.click())
  expect(rpc.mock.calls.filter(([, params]) => params.beforeSequence !== undefined).map(([, params]) => params.beforeSequence)).toEqual([45, 45])
  expect(container.textContent).toContain('latest failed')
  expect(container.textContent).not.toContain('original page failed')
  expect(container.querySelectorAll(detail ? '[data-direct-message-id]' : '[data-direct-thread-id]')).toHaveLength(2)
})

it('retries only the original public page after quiet refresh and keeps the newest read failure', async () => {
  vi.useFakeTimers()
  const copy = vi.fn<ClientUiPlatform['copyText']>(async () => true)
  const { root, container, button } = mount(undefined, copy)
  const published = { groupId: group.id, createdAt: 1, author: { kind: 'human', id: 'viewer' }, deliveries: [] }
  let latestOnline = true, earlierOnline = false
  const rpc = vi.fn(async (_method: string, input: { beforeSequence?: number }) => {
    const earlier = input.beforeSequence !== undefined
    if (earlier && !earlierOnline) throw Error('older page unavailable')
    if (!earlier && !latestOnline) throw Error('latest page unavailable')
    return { group, viewerId: 'viewer', nextBeforeSequence: earlier ? null : 17,
      messages: [{ ...published, id: earlier ? 'past' : 'now', body: earlier ? 'Earlier reply' : 'Newest reply', sequence: earlier ? 10 : 17 }] }
  })
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={group.id} candidates={[]}
    draft={{ read: () => ({ body: 'Keep my draft', recipientIds: [] }), write() {} }} onOpen={() => {}} onClose={() => {}} />))
  await act(async () => button('更早的消息')!.click())
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(container.textContent).toContain('older page unavailable')
  await act(async () => button('复制诊断')!.click())
  expect(copy).toHaveBeenCalledWith('older page unavailable', expect.any(Function))
  expect(rpc).toHaveBeenCalledTimes(3)
  latestOnline = false
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  earlierOnline = true
  await act(async () => button('重读更早的消息')!.click())
  expect(rpc.mock.calls.at(-1)).toEqual(rpc.mock.calls[1])
  expect(container.textContent).toContain('latest page unavailable')
  expect(container.textContent).not.toContain('older page unavailable')
  expect(container.querySelectorAll('[data-group-message-id]')).toHaveLength(2)
  expect(container.querySelector('[aria-label="群消息"]')?.textContent).toBe('Keep my draft')
})

it('keeps a failed delivery retry at its member and checks that receipt without resending', async () => {
  vi.useFakeTimers()
  const { root, container, button } = mount()
  const delivery = { moteId: 'member', operationId: 'original-action', status: 'failed' }
  const message = { id: 'original-message', groupId: group.id, sequence: 1, createdAt: 1, body: 'Original body',
    author: { kind: 'human', id: 'viewer' }, deliveries: [delivery] }
  let accepted = false
  const rpc = vi.fn(async (method: string, _input: unknown) => {
    if (method === 'space.mote.group.retry') throw Error('same delivery lost')
    if (method === 'space.mote.group.progress') return { groupId: group.id, messages: [{ id: message.id,
      deliveries: [{ ...delivery, status: accepted ? 'accepted' : 'failed' }] }] }
    return { group, viewerId: 'viewer', messages: [message], nextBeforeSequence: null }
  })
  await act(async () => root.render(<MoteGroupConversation call={rpc as MoteGroupCall} groupId={group.id} candidates={[]}
    onOpen={() => {}} onClose={() => {}} />))
  await act(async () => container.querySelector<HTMLButtonElement>('.mote-group__progress')!.click())
  await act(async () => button('重试')!.click())
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(container.querySelector('.mote-group__receipt-popover')?.textContent).toContain('same delivery lost')
  accepted = true
  await act(async () => button('核对投递')!.click())
  expect(rpc.mock.calls.at(-1)).toEqual(['space.mote.group.progress', { groupId: group.id, messageIds: [message.id] }])
  expect(rpc.mock.calls.filter(([method]) => method === 'space.mote.group.retry')).toHaveLength(1)
  expect(container.textContent).not.toContain('same delivery lost')
  expect(container.querySelector('.mote-group__progress')?.getAttribute('aria-label')).toContain('已送达')
})
