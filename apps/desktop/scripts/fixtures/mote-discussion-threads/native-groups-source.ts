import type { MoteGroupDiscussionProgress, MoteGroupMessage, MoteGroupParamsMap, MoteGroupResultMap, MoteGroupSummary } from '@agentmux/core/mote/group'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { parseAmuxObjectLink } from '@agentmux/core/sharing'
import { scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import { originalTopicAddress } from '../../../src/shared/space-addresses'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'

export function connectGroupFixture(target: MotePreferencesTarget) {
  const observeConversation = api.conversation.observeConversation
  api.conversation.observeConversation = async (input, listener, options) => {
    if (input.agentSessionId === 'mote-primary' && input.view) throw new Error('名册观察暂不可用，保留最近确认消息。')
    return observeConversation(input, listener, options)
  }
  const avatar = document.createElement('canvas')
  avatar.width = avatar.height = 64
  const drawing = avatar.getContext('2d')!
  drawing.fillStyle = '#12584c'
  drawing.fillRect(0, 0, 64, 64)
  drawing.fillStyle = '#d5ede4'
  drawing.font = 'bold 40px sans-serif'
  drawing.textAlign = 'center'
  drawing.textBaseline = 'middle'
  drawing.fillText('林', 32, 32)
  const ownAvatar = avatar.toDataURL()
  useAppStore.setState(state => ({ config: { ...state.config!, profile: { displayName: '林', about: '', avatar: ownAvatar, shareWithAgents: false } } }))
  const workspace = useAppStore.getState().config!.workspaces.find(item => item.id === target.expectedResource.workspaceId)!
  const topicId = 'launcher:group-shared-files'
  const directoryPath = workspace.path + '/' + scratchTopicDirectoryName(topicId)
  const topic = { id: topicId, directoryPath, topicPath: directoryPath + '/topic.md', kind: 'topic' as const, title: '群研究资料', summary: '', collaborators: [] }
  const savedTopics = api.scratch.listTopics
  api.scratch.listTopics = async (workspaceId, ...options) => {
    const list = await savedTopics(workspaceId, ...options)
    return workspaceId === workspace.id ? [...list, topic] : list
  }
  useAppStore.setState(state => {
    const snapshot = state.scratchTopicSnapshots[workspace.id]!
    return { scratchTopicSnapshots: { ...state.scratchTopicSnapshots, [workspace.id]: { ...snapshot, topics: [...(snapshot.topics ?? []), topic] } } }
  })
  const topicTarget = { ...originalTopicAddress(workspace, topic, useAppStore.getState().spaceZoneBindings)!, expectedResource: target.expectedResource }
  const fileList = api.files.listPublic
  api.files.listPublic = input => {
    if (input.zoneId === topicTarget.zoneId) throw new Error('The requested Space is not bound to this original Zone.')
    return fileList(input)
  }
  const groupId = 'visual-mote-group'
  const viewerId = 'local-owner'
  const createdAt = Date.now() - 120_000
  const calls: { method: string; input: unknown }[] = []
  const members = [
    { moteId: target.spaceId, name: '研究搭档', target, role: 'member' as const, state: 'active' as const, thread: { hostId: 'local', agentSessionId: 'mote-neighbor' } },
    { moteId: 'design-mote', name: '设计搭档', target: { ...target, spaceId: 'design-mote' }, role: 'member' as const, state: 'active' as const,
      thread: { hostId: 'local', agentSessionId: 'visual-design-thread' } },
    { moteId: 'former-copy', name: '内容搭档', target: { ...target, spaceId: 'former-copy' }, role: 'member' as const, state: 'left' as const, thread: null },
    { moteId: 'former-test', name: '测试搭档', target: { ...target, spaceId: 'former-test' }, role: 'member' as const, state: 'left' as const, thread: null }
  ]
  const human = { kind: 'human', id: viewerId } as const
  const researcher = { kind: 'mote', moteId: target.spaceId, name: '研究搭档' } as const
  const earlier: MoteGroupMessage = { id: 'earlier', sequence: 1, groupId, createdAt: createdAt - 45_000, author: researcher,
    body: '上一次讨论确定了初版验证范围。\n\n接下来先收集会话列表、群资料和原消息阅读位置的观察，再决定哪些内容需要写入研究记录。', deliveries: [] }
  const messages: MoteGroupMessage[] = [
    { id: 'initial', sequence: 2, groupId, createdAt, author: human, body: '我们先把新手第一次找到群聊的路径走一遍。研究搭档，能帮忙对照一下现有会话列表吗？详见 [原方案](https://example.test/club-plan)。', deliveries: [{ moteId: target.spaceId, operationId: 'original-input', status: 'accepted', read: true },
      { moteId: 'design-mote', operationId: 'waiting-input', status: 'pending' }] },
    { id: 'public-reply', sequence: 3, groupId, createdAt: createdAt + 45_000, author: researcher, replyToMessageId: 'initial',
      body: '看过了。公开讨论可以先集中在两个可验证的动作。\n\n**会话列表**\n\n- 群聊和私聊按最近消息排在一起。\n- 群成员的进展从原消息就地展开。\n\n**阅读确认**\n\n先用 `open group` 回到原讨论，再验证长回复中的列表和代码在窄窗口中可读。原记录在 https://example.test/club-result。', deliveries: [] },
    { id: 'public-only', sequence: 4, groupId, createdAt: createdAt + 90_000, author: human, body: '好，先用这条路径做第一轮体验验证。', deliveries: [] },
    { id: 'saved-group-wait', sequence: 5, groupId, createdAt: createdAt + 95_000, author: human, body: '再核对一下原会话里的接续情况。', deliveries: [
      { moteId: target.spaceId, operationId: 'original-saved-wait', status: 'pending', continuation: 'rejoin-wait',
        issue: '运行中的 Agent 与历史路径指向不同文件。请保留原会话，核对历史后继续投递。' },
      { moteId: 'design-mote', operationId: 'other-saved-wait', status: 'accepted' },
      { moteId: 'former-copy', operationId: 'copy-saved-wait', status: 'accepted' },
      { moteId: 'former-test', operationId: 'test-saved-wait', status: 'failed', issue: '原投递未应用。' }
    ] }
  ]
  const discussions: MoteGroupDiscussionProgress[] = [
    { messageId: 'private-review', sourceMessageId: 'initial', senderMoteId: target.spaceId, recipientMoteId: 'design-mote', state: 'notified', sequence: 1, canAdvance: true },
    { messageId: 'private-follow-up', sourceMessageId: 'public-only', senderMoteId: 'design-mote', recipientMoteId: target.spaceId, state: 'queued', sequence: 2, canAdvance: true }
  ]
  const group = (): MoteGroupSummary => ({ id: groupId, name: '协作体验研究', members, revision: 1, avatarMoteIds: [target.spaceId], announcement: { body: '比较新成员找到群聊的路径，把验证记录留在群资料。', updatedAt: createdAt, operationId: 'original-announcement' }, topic: topicTarget, lastMessage: messages.at(-1) ?? null })
  const created: MoteGroupSummary[] = []
  const notifications = new Map<string, MoteGroupMessage[]>()
  let revisionConflict = false
  const sendOperations = new Map<string, MoteGroupMessage>()
  api.moteGroup.call = (async (method: keyof MoteGroupResultMap, input: MoteGroupParamsMap[keyof MoteGroupParamsMap]) => {
    calls.push({ method, input })
    if (method === 'space.mote.group.list') {
      const { moteId } = input as MoteGroupParamsMap['space.mote.group.list']
      return { groups: [...created, group()].filter(value => !moteId || value.members.some(member => member.moteId === moteId && member.state === 'active')), nextBeforeSequence: null }
    }
    if (method === 'space.mote.group.inspect') {
      const request = input as MoteGroupParamsMap['space.mote.group.inspect']
      const original = created.find(item => item.id === request.groupId)
      const source = original ? notifications.get(original.id) ?? [] : request.beforeSequence === undefined ? messages : [earlier]
      const visible = source
        .filter(message => !request.messageId || message.id === request.messageId)
      const progress = original ? [] : discussions.filter(entry => visible.some(message => message.id === entry.sourceMessageId))
      return { group: original ?? group(), messages: visible, discussionProgress: request.receiptProjection === 'stored'
        ? progress.map(entry => ({ ...entry, state: 'unconfirmed' as const })) : progress,
        nextBeforeSequence: !original && !request.messageId && request.beforeSequence === undefined ? messages[0]!.sequence : null, viewerId }
    }
    if (method === 'space.mote.group.progress') {
      const request = input as MoteGroupParamsMap[typeof method]
      const original = created.find(item => item.id === request.groupId)
      const source = original ? notifications.get(original.id) ?? [] : [earlier, ...messages]
      const selected = request.messageIds.map(id => {
        const message = source.find(item => item.id === id)
        if (!message) throw new Error('Expected an original Group message')
        return { id, deliveries: message.deliveries }
      })
      return { groupId: request.groupId, messages: selected,
        discussionProgress: original ? [] : discussions.filter(entry => request.messageIds.includes(entry.sourceMessageId)) }
    }
    if (method === 'space.mote.group.file.list' || method === 'space.mote.group.file.read') {
      const request = input as MoteGroupParamsMap[typeof method]
      const original = request.groupId === groupId ? group() : created.find(item => item.id === request.groupId)
      if (original?.topic?.zoneId !== topicTarget.zoneId) throw new Error('Wrong group file owner')
      const resource = { ...topicTarget.expectedResource, zoneId: topicTarget.zoneId, zonePath: directoryPath, path: request.path }
      if (method.endsWith('.list')) return { resource, result: { status: 'directory-listed', complete: true, partialReason: null,
        entries: [{ name: '研究记录.md', path: '原话题/研究记录.md', isDirectory: false, isSymlink: false }] } }
      if (request.path !== '研究记录.md') throw new Error('Expected the original Topic-relative path')
      return { resource, result: { status: 'read', document: { path: request.path, content: '# 研究记录\n\n这一份资料来自群绑定的原 Topic。', revision: 'sha256:' + '1'.repeat(64) } } }
    }
    if (method === 'space.mote.group.create') {
      const request = input as MoteGroupParamsMap['space.mote.group.create']
      const receipt: MoteGroupSummary = { id: 'second-visual-group', name: request.name, members: request.members.map((member, index) => ({
        moteId: member.spaceId, name: index ? '设计搭档' : '研究搭档', target: member, role: 'member', state: 'active', thread: null
      })), revision: 1, avatarMoteIds: request.avatarMoteIds ?? [], topic: request.topic ?? null,
        announcement: request.announcement ? { body: request.announcement, updatedAt: Date.now(), operationId: request.operationId } : null,
        lastMessage: null }
      created.push(receipt)
      return { group: receipt }
    }
    if (method === 'space.mote.group.update') {
      const request = input as MoteGroupParamsMap['space.mote.group.update']
      const original = created.find(item => item.id === request.groupId)!
      if (revisionConflict) {
        revisionConflict = false
        const removed = original.members[1]!.moteId
        original.members = original.members.map(member => member.moteId === removed ? { ...member, state: 'removed' } : member)
        original.avatarMoteIds = (original.avatarMoteIds ?? []).filter(id => id !== removed)
        ++original.revision
        throw Object.assign(new Error('群资料已因另一个操作更新。'), { code: 'MOTE_GROUP_REVISION_CONFLICT' })
      }
      if (request.expectedRevision !== original.revision) throw Error('Wrong original revision')
      if (request.avatarMoteIds !== undefined) original.avatarMoteIds = request.avatarMoteIds
      if (request.topic !== undefined) original.topic = request.topic
      if (request.adminMoteIds !== undefined) original.members = original.members.map(member => ({
        ...member, role: request.adminMoteIds!.includes(member.moteId) ? 'admin' : 'member'
      }))
      if (request.announcement !== undefined) {
        const time = Date.now()
        original.announcement = request.announcement ? { body: request.announcement, updatedAt: time, operationId: request.operationId } : null
        const system: MoteGroupMessage = { id: request.operationId, groupId: original.id, sequence: 1, createdAt: time,
          author: { kind: 'system' }, event: { kind: 'announcement-updated' }, body: request.announcement ?? '公告已清空', deliveries: [] }
        original.lastMessage = system
        notifications.set(original.id, [system])
      }
      ++original.revision
      return { group: structuredClone(original) }
    }
    if (method === 'space.mote.group.members.remove') {
      const request = input as MoteGroupParamsMap['space.mote.group.members.remove']
      const original = created.find(item => item.id === request.groupId)!
      if (request.expectedRevision !== original.revision) throw Error('Wrong original revision')
      original.members = original.members.map(member => request.memberIds.includes(member.moteId) ? { ...member, state: 'removed' } : member)
      original.avatarMoteIds = (original.avatarMoteIds ?? []).filter(id => !request.memberIds.includes(id))
      ++original.revision
      return { group: structuredClone(original) }
    }
    if (method === 'space.mote.group.members.add') {
      const request = input as MoteGroupParamsMap['space.mote.group.members.add']
      const original = created.find(item => item.id === request.groupId)!
      if (request.expectedRevision !== original.revision) throw Error('Wrong original revision')
      original.members = original.members.map(member => request.members.some(candidate => candidate.spaceId === member.moteId)
        ? { ...member, state: 'active', role: 'member' } : member)
      ++original.revision
      return { group: structuredClone(original) }
    }
    if (method === 'space.mote.group.send') {
      const request = input as MoteGroupParamsMap['space.mote.group.send']
      const operation = request.operationId
      const existing = sendOperations.get(operation)
      if (existing) return { message: existing }
      const message: MoteGroupMessage = { id: operation, groupId, sequence: messages.length + 1, createdAt: Date.now(), author: human, body: request.body,
        ...(request.replyToMessageId ? { replyToMessageId: request.replyToMessageId } : {}),
        deliveries: request.recipientIds.map(moteId => ({ moteId, operationId: 'delivery:' + operation, status: 'accepted' })) }
      messages.push(message)
      sendOperations.set(operation, message)
      throw new Error('群消息已保存，首次确认响应中断。')
    }
    throw new Error('Unexpected group method: ' + method)
  }) as typeof api.moteGroup.call
  const clipboard: string[] = []
  const openedLinks: string[] = []
  api.ui.writeClipboardText = async text => { clipboard.push(text) }
  api.ui.openExternal = async url => { openedLinks.push(url) }
  Object.assign(window, { moteNativeGroupsCapture: { calls, groupId, clipboard, openedLinks,
    copiedOriginal: (id: string) => clipboard.at(-1) === messages.find(message => message.id === id)?.body,
    conflictNextUpdate() { revisionConflict = true },
    async openGroupLink(uri: string) {
      const target = parseAmuxObjectLink(uri)
      if (target.kind !== 'mote-group') throw Error('Expected original Group link')
      return useAppStore.getState().executeControl({ schemaVersion: 5, operation: 'focus',
        requestId: 'fixture-group-link', target, inputPolicy: 'preserve' })
    }
  } })
}
