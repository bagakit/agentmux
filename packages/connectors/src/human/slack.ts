import { createHash } from 'node:crypto'
import { AgentMuxError, parseContextSignal, type ContextSignal, type ContextSource, type UserContextChannel } from '@agentmux/core'
import { messageTs, object, slackActivityScope, slackId, SlackRateLimit, userId } from '../adapters/slack/protocol.js'
import { ContextAccessError, readPage, userToken, type TokenAccount } from './access.js'
import { accountIdFor, listAccounts } from './account-store.js'
import { discoveryCursor, discoveryPage, discoverySize } from './discovery.js'
import { fetchMessageResource, resourceReaders, resourceUnavailable } from './message-resource.js'
import { checkSlackResource, slackFileUrl, slackFileLabel, slackMessageParts } from './slack-content.js'
import { historyWindow, openHistoryWindow, openLiveWindow } from './history.js'
import { humanChannelDefinitions } from '../human-catalog.js'
import { chatEvents, commandKey } from './automation.js'
import { slackReactions } from './slack-reactions.js'
import { issue } from './collection-issue.js'

const { id: adapterId, capabilities } = humanChannelDefinitions.slack
const slackAccount = {
  id: adapterId,
  accountPattern: /^T[A-Z0-9]+:[UW][A-Z0-9]+$/u,
  acceptsToken: token => /^xoxp-[\w-]+$/u.test(token),
  createVerifier() {
    const { verify } = createSlackAccess()
    return async (token, signal) => (await verify(token, signal)).accountId
  }
} satisfies TokenAccount

// Unlisted apps can be limited to 15 results. Read a single native page, including short pages.
const pageSize = 15
const invalid = (): never => {
  throw new AgentMuxError('The Slack history page is unconfirmed. Retry the original window.', 'SLACK_CONTEXT_PAGE_INVALID')
}

// Slack ts is the native ID within a conversation. Preserve every digit for identity;
// convert only the time projection, without rounding across a millisecond boundary.
function micros(ts: string) {
  const dot = ts.indexOf('.')
  const fraction = ts.slice(dot + 1)
  const value = Number(ts.slice(0, dot) + fraction.padEnd(6, '0'))
  if (fraction.length > 6 || !Number.isSafeInteger(value)) return invalid()
  return value
}

// Both native bounds are inclusive. The last accepted microsecond belongs
// to the millisecond immediately before the requested exclusive upper bound.
function timestamp(ms: number, tail: '000' | '999') {
  return Math.floor(ms / 1000) + '.' + String(ms % 1000).padStart(3, '0') + tail
}

function checkSource(source: ContextSource) {
  if (source.adapterId !== adapterId || !accountIdFor(slackAccount, source.accountId) || !/^[CGD][A-Z0-9]+$/u.test(source.channelId))
    throw new AgentMuxError('Choose an exact Slack team:user account and conversation ID.', 'SLACK_CONTEXT_SOURCE_INVALID')
}

const mentionId = (id: unknown): id is string => typeof id === 'string' && /^[UW][A-Z0-9]+$/u.test(id)

function project(row: Record<string, unknown>, channel: string, authored: ReadonlySet<string> | undefined) {
  if (row.type !== 'message' || row.hidden || row.channel !== undefined && row.channel !== channel) return invalid()
  const id = messageTs(row.ts)
  const event: ContextSignal = {
    id, at: Math.floor(micros(id) / 1000), senderId: row.user === undefined ? slackId(row.bot_id, /^B[A-Z0-9]+$/u) : userId(row.user),
    kind: 'text', text: typeof row.text === 'string' ? row.text : ''
  }
  const profile = row.user === undefined ? row.bot_profile : row.user_profile
  if (profile && typeof profile === 'object' && !Array.isArray(profile)) {
    const {id,display_name,real_name,name} = object(profile)
    const label = [display_name,real_name,name].find(v => typeof v === 'string' && v.trim())
    if ((id === undefined || id === event.senderId) && typeof label === 'string' && label.length <= 256 && !/[\p{Cc}]/u.test(label))
      event.senderName = label.trim()
  }
  // The fallback text may omit native user elements. Both forms restrict summaries,
  // but a mrkdwn reference alone is never proof of an inbound mention.
  let mentions: Set<string> | undefined
  for (const match of event.text.matchAll(/<(?:@([^|<>\n]*)|!(?:here|channel|everyone|subteam(?:\^[^|<>\n]*)?))(?:\|[^<>\n]*)?>/gu)) {
    mentions ??= new Set()
    if (mentionId(match[1])) mentions.add(match[1])
  }
  if (mentions || authored) event.mentions = [...new Set([...(mentions ?? []), ...(authored ?? [])])]
  if (row.edited !== undefined) {
    event.updatedAtUs = micros(messageTs(object(row.edited).ts))
    event.updatedAt = Math.floor(event.updatedAtUs / 1000)
  }
  if (row.thread_ts !== undefined) {
    event.threadId = messageTs(row.thread_ts)
    if (event.threadId !== id) event.parentId = event.threadId
  }
  if (row.files !== undefined) {
    if (!Array.isArray(row.files)) return invalid()
    if (row.files.length) {
      event.kind = 'file'
      const labels = new Map<string,string>()
      for (const raw of row.files) {
        const file = object(raw)
        const id = slackId(file.id, /^F[A-Z0-9]+$/u)
        if (!labels.get(id)) labels.set(id, slackFileLabel(file,id))
      }
      event.resources = [...labels.keys()]
      const text = [event.text,...labels.values()].filter(Boolean).join('\n')
      if (text.length <= 65536 && JSON.stringify({...event,text}).length <= 131072) event.text = text
    }
  }
  if (typeof row.text !== 'string' && !event.resources) return invalid()
  return parseContextSignal(event)
}

function authoredMessage(row: Record<string, unknown>) {
  return typeof row.user === 'string' && row.user !== 'USLACKBOT' &&
    !('bot_id' in row || 'bot_profile' in row || 'app_id' in row || 'edited' in row) &&
    (row.subtype === undefined || row.subtype === 'file_share' || row.subtype === 'thread_broadcast')
}

// Only rich-text user elements in authored sections (including lists) are
// references for automation. Quoted content, code and mrkdwn text are not.
function authoredMentions(blocks: unknown) {
  // An empty set marks a real mention with no confirmed personal recipient.
  let users: Set<string> | undefined
  let broadcast = false
  const section = (part: unknown) => {
    const item = part as { type?: unknown; elements?: unknown } | null
    if (item?.type !== 'rich_text_section' || !Array.isArray(item.elements)) return
    for (const element of item.elements) {
      if (element?.style?.code) continue
      if (element?.type === 'broadcast' && (element.range === 'channel' || element.range === 'everyone')) broadcast = true
      if (element?.type === 'user') {
        users ??= new Set()
        if (mentionId(element.user_id)) users.add(element.user_id)
      } else if (element?.type === 'broadcast' || element?.type === 'usergroup') users ??= new Set()
    }
  }
  if (!Array.isArray(blocks)) return { users, broadcast }
  for (const block of blocks) {
    if (block?.type !== 'rich_text' || !Array.isArray(block.elements)) continue
    for (const part of block.elements) {
      if (part?.type === 'rich_text_list' && Array.isArray(part.elements)) part.elements.forEach(section)
      else section(part)
    }
  }
  return { users, broadcast }
}

function command(blocks: unknown, self: string) {
  if (!Array.isArray(blocks) || blocks[0]?.type !== 'rich_text') return
  const first = blocks[0].elements?.[0]
  if (first?.type !== 'rich_text_section' || !Array.isArray(first.elements)) return
  const [at, next] = first.elements
  if (at?.type !== 'user' || at.user_id !== self || at.style?.code ||
      next?.type !== 'text' || typeof next.text !== 'string' || next.style?.code) return
  if (first.elements.length > 2 && !/\s/u.test(next.text.trimStart())) return
  return commandKey(next.text)
}

function conversationMode(channel: Record<string, unknown>, id: string) {
  if (channel.id !== id || channel.is_archived === true) return
  const group = [channel.is_channel, channel.is_group, channel.is_mpim]
  if (channel.is_im === true && group.every(flag => flag === false || flag === undefined)) return 'direct'
  if ((channel.is_im === false || channel.is_im === undefined) && group.includes(true)) return 'group'
}

function createSlackAccess() {
  const blocked = new Map<string, SlackRateLimit>()
  function available(scope: string) {
    const limit = blocked.get(scope)
    if (limit && limit.retryAt! > Date.now()) throw limit
    blocked.delete(scope)
  }

  async function read(scope: string, token: string, signal?: AbortSignal, query?: URLSearchParams,
    method: 'conversations.history' | 'conversations.info' | 'users.conversations' | 'files.info' = 'conversations.history') {
    available(scope)
    const timeout = AbortSignal.timeout(20_000)
    const endpoint = query ? method + '?' + query : 'auth.test'
    try {
      const response = await fetch('https://slack.com/api/' + endpoint, {
        method: query ? 'GET' : 'POST', redirect: 'error', headers: { authorization: 'Bearer ' + token },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      })
      if (response.status === 429) {
        const limit = new SlackRateLimit(response.headers.get('retry-after'))
        if (limit.retryAt !== undefined) {
          const now = Date.now()
          for (const [key, prior] of blocked) if (prior.retryAt! <= now) blocked.delete(key)
          if (limit.retryAt > (blocked.get(scope)?.retryAt ?? now)) blocked.set(scope, limit)
        }
        try { await response.body?.cancel() } catch { /* HTTP 429 is already confirmed. */ }
        throw blocked.get(scope) ?? limit
      }
      const reply = object(await readPage(response, query && method === 'conversations.history' ? 4 * 1024 * 1024 : 512 * 1024))
      if (reply.ok === false) {
        switch (reply.error) {
          case 'invalid_cursor':
            if (method === 'conversations.history' && query?.has('cursor'))
              throw new ContextAccessError('Reopen the original history window.', 'CONTEXT_CONTINUATION_INVALID')
            return invalid()
          case 'token_expired':
            throw new ContextAccessError('Slack user token expired. Renew the original user token, replace the private Host file and verify the account.', 'SLACK_CONTEXT_CREDENTIAL_EXPIRED')
          case 'token_revoked':
            throw new ContextAccessError('Slack user token revoked. Verify workspace access and reauthorize the original user before replacing the private Host file.', 'SLACK_CONTEXT_CREDENTIAL_REVOKED')
          case 'invalid_auth':
            throw new ContextAccessError('Slack rejected authentication. Check the original user token and Host IP restrictions.', 'SLACK_CONTEXT_CREDENTIAL_REJECTED')
          case 'missing_scope': case 'team_access_not_granted':
            throw new ContextAccessError('Check Slack workspace access and user scopes for this operation.', 'SLACK_CONTEXT_PERMISSION_DENIED')
        }
      }
      if (!response.ok || reply.ok !== true) return invalid()
      return reply
    } catch (error) {
      if (error instanceof SlackRateLimit || error instanceof ContextAccessError) throw error
      throw new AgentMuxError('Slack read unconfirmed. Check the original user token and conversation permissions.', 'SLACK_CONTEXT_READ_UNCONFIRMED')
    }
  }

  async function verify(token: string, signal?: AbortSignal) {
    // Before auth.test succeeds there is no confirmed workspace. Never let
    // an unverified source set a cooldown for another workspace or credential.
    const scope = 'auth.test:' + createHash('sha256').update(token).digest('hex')
    const auth = await read(scope, token, signal)
    if ('bot_id' in auth)
      throw new AgentMuxError('Slack did not confirm a user identity.', 'SLACK_CONTEXT_ACCOUNT_UNCONFIRMED')
    const team = slackId(auth.team_id, /^T[A-Z0-9]+$/u)
    const self = userId(auth.user_id)
    const accountId = team + ':' + self
    if (!accountIdFor(slackAccount, accountId)) throw new AgentMuxError('Slack did not confirm a user identity.', 'SLACK_CONTEXT_ACCOUNT_UNCONFIRMED')
    return { team, self, accountId }
  }
  return { available, read, verify }
}

/** Read-only user history. Hidden delete events and thread replies are not a history guarantee. */
export function createSlackContextChannel(directory?: string): UserContextChannel {
  const { available, read, verify } = createSlackAccess()
  async function authenticate(expected?: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (expected !== undefined && !accountIdFor(slackAccount, expected))
      throw new AgentMuxError('Choose an exact Slack team:user account.', 'SLACK_CONTEXT_SOURCE_INVALID')
    const token = await userToken(slackAccount, directory, expected)
    const identity = await verify(token, signal)
    if (expected !== undefined && expected !== identity.accountId)
      throw new AgentMuxError('Restore the original Slack workspace and user account.', 'SLACK_CONTEXT_ACCOUNT_MISMATCH')
    return { token, ...identity }
  }

  return {
    adapterId,
    messageParts: slackMessageParts,
    ...resourceReaders(async function* (source, event, id, current, signal, inline, staging) {
      checkSource(source)
      checkSlackResource(event,id)
      const scope = 'files.info:' + source.accountId.split(':')[0]
      available(scope)
      const {token,team} = await authenticate(source.accountId,signal)
      await current()
      const data = await read(scope,token,signal,new URLSearchParams({file:id}),'files.info')
      const file = object(data.file)
      const url = slackFileUrl(file, team, id)
      // Old messages only retain a filename. A display hint cannot authorize
      // background capture of a document renamed to look like a photo.
      if (staging?.purpose === 'media-archive' &&
          (typeof file.mimetype !== 'string' || !/^(?:image|video)\/[a-z0-9][a-z0-9.+_-]*$/iu.test(file.mimetype)))
        return resourceUnavailable()
      await current()
      yield* fetchMessageResource(url, token, signal, inline, typeof file.size === 'number' ? file.size : undefined)
    }),
    // The sender is local to this exact team:user source. Keep the full account key for archive identity.
    selfSenderId(accountId) { return accountIdFor(slackAccount, accountId) ? accountId.split(':')[1] : undefined },
    activityScope(accountId) { return accountIdFor(slackAccount, accountId) ? slackActivityScope(accountId.split(':')[0]!) : undefined },
    capabilities, automationEvents: chatEvents,
    inlineReactions: true,
    accounts() { return listAccounts(directory, slackAccount) },
    async account(signal, expected?: string) { return (await authenticate(expected, signal)).accountId },
    async discover(accountId, after, assertCurrent, signal) {
      if (!accountIdFor(slackAccount, accountId))
        throw new AgentMuxError('Choose an exact Slack team:user account.', 'SLACK_CONTEXT_SOURCE_INVALID')
      const scope = 'users.conversations:' + accountId.split(':')[0]
      available(scope)
      const query = new URLSearchParams({ types: 'public_channel,private_channel,im,mpim', limit: String(discoverySize) })
      if (after !== undefined) query.set('cursor', discoveryCursor(after))
      const { token } = await authenticate(accountId, signal)
      await assertCurrent()
      signal?.throwIfAborted()
      const data = await read(scope, token, signal, query, 'users.conversations')
      const next = data.response_metadata === undefined ? undefined : object(data.response_metadata).next_cursor
      return discoveryPage(data.channels, next == null || next === '' ? null : discoveryCursor(next), after, 'id', /^[CGD][A-Z0-9]+$/u)
    },
    openWindow: openHistoryWindow,
    openLiveWindow,
    async collect(input, cursor, assertCurrent, signal, options) {
      const automation = options?.automation === true
      const source = { ...input }
      checkSource(source)
      const window = historyWindow(source, cursor, 'exclusive', !automation && options?.preferLatest)
      const scope = 'conversations.history:' + source.accountId.split(':')[0]
      available(scope)
      const { token, team, self } = await authenticate(source.accountId, signal)
      const query = new URLSearchParams({ channel: source.channelId, limit: String(pageSize), inclusive: 'true',
        oldest: timestamp(window.range?.from ?? window.liveFrom ?? window.start * 1000, '000'),
        latest: timestamp((window.range?.to ?? window.end * 1000) - 1, '999') })
      if (window.page) query.set('cursor', window.page)
      await assertCurrent()
      signal?.throwIfAborted()
      const data = await read(scope, token, signal, query)
      if (!Array.isArray(data.messages) || data.messages.length > pageSize || typeof data.has_more !== 'boolean' ||
          data.channel !== undefined && data.channel !== source.channelId) return invalid()
      const next = data.response_metadata === undefined ? undefined : object(data.response_metadata).next_cursor
      if (next !== undefined && typeof next !== 'string' || data.has_more && !next) return invalid()
      const rows = data.messages.map(object).reverse()
      const authored = rows.map(item => authoredMentions(item.blocks))
      const events = rows.map((item, i) => project(item, source.channelId, authored[i]!.users))
      const result = window.result(events, next || undefined)
      if (!automation && options?.reactions) {
        const returned = new Set(result.events.map(event => event.id))
        const reactions = events.flatMap(({ id }, i) => {
          const observed = returned.has(id) && slackReactions(id, rows[i]!.reactions, self)
          return observed ? [observed] : []
        })
        return reactions.length ? { ...result, reactions } : result
      }
      if (!automation || window.range) return result
      const candidates = rows.map((row, i) => {
        if (events[i]!.at < (window.liveFrom ?? 0) || !authoredMessage(row)) return
        if (row.user === self) return command(row.blocks, self)
        return true
      })
      if (!candidates.some(Boolean)) return result
      await assertCurrent()
      signal?.throwIfAborted()
      const params = new URLSearchParams({ channel: source.channelId })
      const channel = await read('conversations.info:' + team, token, signal, params, 'conversations.info')
        .then(payload => object(payload.channel)).catch(error => error instanceof SlackRateLimit ? error : undefined)
      signal?.throwIfAborted()
      if (channel instanceof SlackRateLimit) return { ...result, automationIssue: channel.message }
      const mode = channel && conversationMode(channel, source.channelId)
      if (!mode || mode === 'direct' && rows.some((row, i) => candidates[i] === true && row.user !== channel?.user))
        return { ...result, automationIssue: 'Slack conversation type or peer unconfirmed. Check conversation read access and retry the original page.' }
      events.forEach((event, i) => {
        const candidate = candidates[i]
        if (typeof candidate === 'string') {
          event.automationEvent = 'command'
          event.automationKey = candidate
        } else if (candidate) event.automationEvent = mode === 'direct' ? 'direct' :
          authored[i]!.users?.has(self) ? 'mention' : authored[i]!.broadcast ? 'broadcast' : 'group'
      })
      return result
    }
  }
}

export const slack = {
  create: createSlackContextChannel,
  credentials: slackAccount,
  issues: {
    SLACK_CONTEXT_ACCOUNT_MISMATCH: issue.account,
    SLACK_CONTEXT_PERMISSION_DENIED: issue.permission,
    SLACK_CONTEXT_CREDENTIAL_EXPIRED: issue.rejected,
    SLACK_CONTEXT_CREDENTIAL_REJECTED: issue.rejected,
    SLACK_CONTEXT_CREDENTIAL_REVOKED: issue.rejected,
    SLACK_CONTEXT_CREDENTIAL_UNAVAILABLE: issue.unavailable,
    SLACK_CONTEXT_PAGE_INVALID: issue.page
  }
}
