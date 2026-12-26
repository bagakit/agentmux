import { feishuMessageParts, feishuMessagePresentation, feishuResourceKeys, feishuResourceType } from './feishu-content.js'
import { fetchMessageResource, resourceReaders } from './message-resource.js'
import { contactsPath, feishuChatProfile, feishuProfiles } from './feishu-avatar.js'
import { feishuMessageDetails, needsFeishuDetails } from './feishu-details.js'
import { discoverFeishuInbox } from './feishu-inbox.js'
import { classifyFeishuPage, feishuEvents, openIdPattern } from './feishu-automation.js'
import { feishuReactionEvents, feishuReactions, type ReactionQuery } from './feishu-reactions.js'
import { createHash } from 'node:crypto'
import { ContextAccessError, readPage, userToken, type TokenAccount } from './access.js'
import { accountIdFor, listAccounts } from './account-store.js'
import { chatPage, chats, directSearchPage, directSearchSize, groupSearchPage, joinedGroupTypes, invalid, laterFeishuTopics, messageContent, messagePage, messagePageBytes, messages, record, topicPage } from './feishu-history.js'
import { openHistoryWindow, openLiveWindow } from './history.js'
import { AgentMuxError, type ContextSource, type UserContextChannel } from '@agentmux/core'
import { FEISHU_MESSAGE_BODY_BYTES, feishuTextBody } from '../adapters/feishu/protocol.js'
import { humanChannelDefinitions } from '../human-catalog.js'
import { issue } from './collection-issue.js'
import { retryAfter } from '../retry-after.js'

const { id: adapterId, capabilities } = humanChannelDefinitions.larkApi
export const feishuAccount = {
  id: adapterId,
  accountPattern: openIdPattern,
  // The native token is opaque. Do not send recognizable credentials for another service.
  acceptsToken: token => !/^(?:xox[a-z]|xapp|xwfp)[.-]/iu.test(token),
  createVerifier: () => verifyFeishuToken
} satisfies TokenAccount

const origin = 'https://open.feishu.cn/open-apis'
export async function request(path: string, token: string, signal?: AbortSignal, post?: { kind: 'send' | 'search' | 'metadata'; body: string }): Promise<Record<string, unknown>> {
  const timeout = AbortSignal.timeout(20_000)
  try {
    const response = await fetch(origin + path, {
      redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      ...(post ? { method: 'POST', body: post.body } : { method: 'GET' })
    })
    if (!post && path.startsWith(messages + '/mget?') && response.status === 429) {
      const { retryAt } = retryAfter(response.headers.get('retry-after'))
      try { await response.body?.cancel() } catch { /* The HTTP status already confirmed the limit. */ }
      throw Object.assign(new ContextAccessError('Feishu original read delayed. Retry the original messages later.',
        'FEISHU_CONTEXT_READ_UNCONFIRMED'), {retryAt})
    }
    // Bound a single decoded page before buffering it. Allow for escaped bodies plus native metadata.
    const limit = path.startsWith(messages) && !post ? messagePageBytes : 512 * 1024
    const reply = record(await readPage(response, limit))
    if (!response.ok || reply.code !== 0) {
      switch (reply.code) {
        case 20006: case 99991677:
          throw new ContextAccessError('Feishu user token expired. Renew the original user token, replace the private Host file and verify the account.', 'FEISHU_CONTEXT_CREDENTIAL_EXPIRED')
        case 99991668: case 99991671:
          throw new ContextAccessError('Feishu rejected authentication. Check the original user token and API support for user access.', 'FEISHU_CONTEXT_CREDENTIAL_REJECTED')
        case 99991672: case 99991676: case 99991679:
          throw new ContextAccessError('Check Feishu application scopes and original user authorization for this operation.', 'FEISHU_CONTEXT_PERMISSION_DENIED')
        default: return invalid()
      }
    }
    return record(reply.data)
  } catch (error) {
    if (post?.kind === 'send') throw new AgentMuxError('Feishu send unconfirmed. Inspect the original operation before any further action.', 'FEISHU_CONTEXT_SEND_UNCONFIRMED')
    if (error instanceof ContextAccessError) throw error
    throw new AgentMuxError('Feishu read unconfirmed. Check the user token and permissions on this Host, then retry.', 'FEISHU_CONTEXT_READ_UNCONFIRMED')
  }
}

const isOpenId = (id: unknown): id is string => accountIdFor(feishuAccount, id)

async function verifyFeishuToken(token: string, signal?: AbortSignal) {
  const identity = await request('/authen/v1/user_info', token, signal)
  if (!isOpenId(identity.open_id) || identity.open_id.includes(token))
    throw new AgentMuxError('Feishu did not confirm the user open ID. Check the original user credential.', 'FEISHU_CONTEXT_ACCOUNT_UNCONFIRMED')
  return identity.open_id
}

export async function userIdentity(directory?: string, signal?: AbortSignal, expected?: string) {
  signal?.throwIfAborted()
  if (expected !== undefined && !isOpenId(expected))
    throw new AgentMuxError('Select a Feishu user open ID.', 'FEISHU_CONTEXT_SOURCE_INVALID')
  const token = await userToken(feishuAccount, directory, expected)
  const accountId = await verifyFeishuToken(token, signal)
  if (expected !== undefined && accountId !== expected)
    throw new AgentMuxError('Restore the original Feishu user account.', 'FEISHU_CONTEXT_ACCOUNT_MISMATCH')
  return { token, accountId }
}

async function authenticate(source: ContextSource, directory?: string, signal?: AbortSignal) {
  if (source.adapterId !== adapterId || !isOpenId(source.accountId) || !/^oc_[\w-]+$/u.test(source.channelId))
    throw new AgentMuxError('Select a Feishu user open ID and a chat ID.', 'FEISHU_CONTEXT_SOURCE_INVALID')
  return (await userIdentity(directory, signal, source.accountId)).token
}

function matchesText(body: unknown, expected: string) {
  try {
    const { content } = record(body)
    return typeof content === 'string' && feishuTextBody(content) === expected
  } catch { return false }
}

/** Host-only user channel. Never consult a Bot binding, application token or the CLI's active profile. */
export function createFeishuContextChannel(directory?: string): UserContextChannel {
  async function originals(ids: string[], token: string, current: () => Promise<void>, signal?: AbortSignal) {
    const params = new URLSearchParams({ user_id_type: 'open_id', ...messageContent })
    for (const id of ids) params.append('message_ids', id)
    await current()
    signal?.throwIfAborted()
    return request(messages + '/mget?' + params, token, signal)
  }
  async function reactionReader(source: ContextSource, current: () => Promise<void>, signal?: AbortSignal) {
    const token = await authenticate(source, directory, signal)
    return async (query: ReactionQuery) => {
      await current()
      signal?.throwIfAborted()
      return request(messages + '/reactions/batch_query?user_id_type=open_id', token, signal,
        { kind: 'metadata', body: JSON.stringify(query) })
    }
  }
  return {
    adapterId,
    messageParts: feishuMessageParts,
    messagePresentation: feishuMessagePresentation,
    structuredParts: true,
    resourceKeys: feishuResourceKeys,
    ...resourceReaders(async function* (source, event, key, current, signal, inline) {
      const type = feishuResourceType(event, key)
      const token = await authenticate(source, directory, signal)
      await current()
      yield* fetchMessageResource(origin + messages + '/' + event.id + '/resources/' + key + '?type=' + type, token, signal, inline)
    }),
    capabilities, automationEvents: feishuEvents,
    selfSenderId(accountId) { return isOpenId(accountId) ? accountId : undefined },
    nativeAccount(accountId) {
      return isOpenId(accountId) ? { namespace: 'feishu', accountId } : undefined
    },
    accounts() { return listAccounts(directory, feishuAccount) },
    async account(signal, expected?: string) {
      return (await userIdentity(directory, signal, expected)).accountId
    },
    needsMessageDetails: needsFeishuDetails,
    async messageDetails(input, events, current, signal) {
      const source = { ...input }
      return feishuMessageDetails(source.channelId, events, async () => {
        const token = await authenticate(source, directory, signal)
        return async ({event, chatId}) => {
          await current()
          signal.throwIfAborted()
          const path = chatId ? chats + '/' + chatId : messages + '/' + event.id + '?' + new URLSearchParams(messageContent)
          return request(path, token, signal)
        }
      }, current, signal)
    },
    async messageReactions(input, messageIds, current, signal, authors) {
      const source = { ...input }
      return feishuReactions(messageIds, source.accountId, () => reactionReader(source, current, signal), current, signal, authors)
    },
    async reactionEvents(input, messageIds, cursor, current, signal) {
      const source = { ...input }
      return feishuReactionEvents(source, source.accountId, messageIds, cursor,
        () => reactionReader(source, current, signal), current, signal)
    },
    async senderProfiles(source, senderIds, current, signal, options) {
      return feishuProfiles(senderIds, async ids => {
        const token = await authenticate(source, directory, signal)
        const params = new URLSearchParams({user_id_type:'open_id'})
        for (const id of ids) params.append('user_ids',id)
        await current()
        return request(contactsPath + '?' + params, token, signal)
      }, current, signal, options?.skipAvatarFor)
    },
    ...feishuChatProfile(async (source, assertCurrent, signal) => {
      const token = await authenticate(source, directory, signal)
      await assertCurrent()
      return request(chats + '/' + encodeURIComponent(source.channelId), token, signal)
    }),
    async discoverAutomation(accountId, events, since, cursor, current, signal) {
      const { token } = await userIdentity(directory, signal, accountId)
      return discoverFeishuInbox({ adapterId, accountId }, accountId, events, since, cursor, async (params, filter) => {
        await current()
        signal?.throwIfAborted()
        return request(messages + '/search?' + new URLSearchParams(params), token, signal,
          { kind: 'search', body: JSON.stringify({ query: '', filter }) })
      }, ids => originals(ids, token, current, signal))
    },
    async discover(accountId, after, assertCurrent, signal) {
      if (!isOpenId(accountId)) throw new AgentMuxError('Select a Feishu user open ID.', 'FEISHU_CONTEXT_SOURCE_INVALID')
      const page = chatPage(after)
      const { token } = await userIdentity(directory, signal, accountId)
      await assertCurrent()
      signal?.throwIfAborted()
      return page.decode(await request(chats + '?' + new URLSearchParams(page.params), token, signal))
    },
    async searchDirect(accountId, query, assertCurrent, signal) {
      const { token } = await userIdentity(directory, signal, accountId)
      const body = JSON.stringify({ query, filter: { has_contact: true } })
      await assertCurrent()
      signal?.throwIfAborted()
      const data = await request('/contact/v3/users/search?page_size=' + directSearchSize, token, signal, { kind: 'search', body })
      return directSearchPage(data, 'api')
    },
    async searchGroups(accountId, query, after, assertCurrent, signal) {
      const { params } = chatPage(after)
      const { token } = await userIdentity(directory, signal, accountId)
      // Match +chat-search's quoted hyphenated keywords.
      const keyword = query.includes('-') && !/^".*"$/u.test(query) ? JSON.stringify(query) : query
      const body = JSON.stringify({ query: keyword, filter: { search_types: joinedGroupTypes } })
      await assertCurrent()
      signal?.throwIfAborted()
      const data = await request('/im/v2/chats/search?' + new URLSearchParams(params), token, signal, { kind: 'search', body })
      return groupSearchPage(data, after, 'api')
    },
    openWindow: openHistoryWindow,
    openLiveWindow,
    async recheckTopics(input, saved, current, signal) {
      const source = { ...input }
      return laterFeishuTopics(source.channelId, saved, async ids =>
        originals(ids, await authenticate(source, directory, signal), current, signal))
    },
    async collectTopic(input, anchor, cursor, assertCurrent, signal) {
      const source = { ...input }
      const readTopic = topicPage(source, anchor, cursor)
      const token = await authenticate(source, directory, signal)
      return readTopic(async (path, params) => {
        await assertCurrent()
        signal?.throwIfAborted()
        return request(path + '?' + new URLSearchParams(params), token, signal)
      })
    },
    async collect(input, cursor, assertCurrent, signal, options) {
      const automation = options?.automation === true
      const source = { ...input }
      const page = messagePage(source, cursor, !automation && options?.preferLatest)
      const token = await authenticate(source, directory, signal)
      await assertCurrent()
      signal?.throwIfAborted()
      const data = await request(messages + '?' + new URLSearchParams(page.params), token, signal)
      return classifyFeishuPage(page, data, source.accountId, automation, async () => {
        await assertCurrent()
        signal?.throwIfAborted()
        return request(chats + '/' + source.channelId, token, signal)
      }, signal)
    },
    async send(input, { operationId, text }, assertCurrent, signal) {
      const source = { ...input }
      const uuid = createHash('sha256').update(JSON.stringify([source.accountId, source.channelId, operationId])).digest('base64url')
      const body = JSON.stringify({ receive_id: source.channelId, msg_type: 'text', content: JSON.stringify({ text }), uuid })
      if (!operationId.trim() || !text.trim() || Buffer.byteLength(body) > FEISHU_MESSAGE_BODY_BYTES)
        throw new AgentMuxError('Check the approved operation and encoded Feishu message size.', 'FEISHU_CONTEXT_SEND_INVALID')
      const token = await authenticate(source, directory, signal)
      await assertCurrent()
      signal?.throwIfAborted()
      const data = await request(messages + '?receive_id_type=chat_id', token, signal, { kind: 'send', body })
      const sender = data.sender as Record<string, unknown> | undefined
      if (data.msg_type !== undefined && data.msg_type !== 'text' ||
          data.body !== undefined && !matchesText(data.body, text) ||
          data.chat_id !== source.channelId || sender?.sender_type !== 'user' || sender.id !== source.accountId ||
          sender.id_type !== 'open_id' || typeof data.message_id !== 'string' || !/^om_[\w-]+$/u.test(data.message_id))
        throw new AgentMuxError('Feishu receipt does not confirm the user, chat and message. Inspect the original operation.', 'FEISHU_CONTEXT_SEND_UNCONFIRMED')
      return { messageId: data.message_id }
    }
  }
}

export const feishu = {
  create: createFeishuContextChannel,
  credentials: feishuAccount,
  issues: {
    FEISHU_CONTEXT_ACCOUNT_MISMATCH: issue.account,
    FEISHU_CONTEXT_PERMISSION_DENIED: issue.permission,
    FEISHU_CONTEXT_CREDENTIAL_EXPIRED: issue.rejected,
    FEISHU_CONTEXT_CREDENTIAL_REJECTED: issue.rejected,
    FEISHU_CONTEXT_CREDENTIAL_UNAVAILABLE: issue.unavailable,
    FEISHU_CONTEXT_PAGE_INVALID: issue.page,
    FEISHU_CONTENT_INVALID: issue.content,
    FEISHU_EVENT_INVALID: issue.content,
    FEISHU_IDENTITY_INVALID: 'A message reference or identity could not be verified. This page was not saved.'
  }
}
