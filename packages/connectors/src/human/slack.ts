import { createHash } from 'node:crypto'
import { AgentMuxError, parseContextSignal, type ContextSignal, type UserContextChannel } from '@agentmux/core'
import { messageTs, object, slackId, SlackRateLimit, userId } from '../adapters/slack/protocol.js'
import { readPage, userToken } from './access.js'
import { historyWindow, openHistoryWindow, openLiveWindow } from './history.js'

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

function project(row: Record<string, unknown>, channel: string) {
  if (row.type !== 'message' || row.hidden || row.channel !== undefined && row.channel !== channel) return invalid()
  const id = messageTs(row.ts)
  const event: ContextSignal = {
    id, at: Math.floor(micros(id) / 1000), senderId: row.user === undefined ? slackId(row.bot_id, /^B[A-Z0-9]+$/u) : userId(row.user),
    kind: 'text', text: typeof row.text === 'string' ? row.text : ''
  }
  // Native mrkdwn references only. A display name or a plain @word is not a user ID.
  const mentions = new Set(Array.from(event.text.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>\n]+)?>/gu), match => match[1]!))
  if (mentions.size) event.mentions = [...mentions]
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
      event.resources = row.files.map(file => slackId(object(file).id, /^F[A-Z0-9]+$/u))
    }
  }
  if (typeof row.text !== 'string' && !event.resources) return invalid()
  return parseContextSignal(event)
}

function inbound(row: Record<string, unknown>, self: string) {
  return typeof row.user === 'string' && row.user !== self && row.user !== 'USLACKBOT' &&
    !('bot_id' in row || 'bot_profile' in row || 'app_id' in row || 'edited' in row) &&
    (row.subtype === undefined || row.subtype === 'file_share' || row.subtype === 'thread_broadcast')
}

// Only rich-text user elements in authored sections (including lists) are
// references for automation. Quoted content, code and mrkdwn text are not.
function mentionsSelf(blocks: unknown, self: string) {
  const section = (part: unknown) => {
    const item = part as { type?: unknown; elements?: unknown } | null
    return item?.type === 'rich_text_section' && Array.isArray(item.elements) &&
      item.elements.some(element => element?.type === 'user' && element.user_id === self)
  }
  return Array.isArray(blocks) && blocks.some(block => block?.type === 'rich_text' &&
    Array.isArray(block.elements) && block.elements.some((part: { type?: unknown; elements?: unknown } | null) =>
      section(part) || part?.type === 'rich_text_list' && Array.isArray(part.elements) && part.elements.some(section)))
}

function conversationMode(channel: Record<string, unknown>, id: string) {
  if (channel.id !== id || channel.is_archived === true) return
  const group = [channel.is_channel, channel.is_group, channel.is_mpim]
  if (channel.is_im === true && group.every(flag => flag === false || flag === undefined)) return 'direct'
  if ((channel.is_im === false || channel.is_im === undefined) && group.includes(true)) return 'group'
}

/** Read-only user history. Hidden delete events and thread replies are not a history guarantee. */
export function createSlackContextChannel(directory?: string): UserContextChannel {
  const blocked = new Map<string, SlackRateLimit>()
  function available(scope: string) {
    const limit = blocked.get(scope)
    if (limit && limit.retryAt! > Date.now()) throw limit
    blocked.delete(scope)
  }

  async function read(scope: string, token: string, signal?: AbortSignal, query?: URLSearchParams,
    method: 'conversations.history' | 'conversations.info' = 'conversations.history') {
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
      if (reply.ok !== true) return invalid()
      return reply
    } catch (error) {
      if (error instanceof SlackRateLimit) throw error
      throw new AgentMuxError('Slack read unconfirmed. Check the original user token and conversation permissions.', 'SLACK_CONTEXT_READ_UNCONFIRMED')
    }
  }

  async function userIdentity(signal?: AbortSignal) {
    signal?.throwIfAborted()
    const token = await userToken('slack', directory)
    if (!/^xoxp-[\w-]+$/u.test(token))
      throw new AgentMuxError('Use a Slack user token on this Host.', 'SLACK_CONTEXT_CREDENTIAL_UNAVAILABLE')
    // Before auth.test succeeds there is no confirmed workspace. Never let
    // an unverified source set a cooldown for another workspace or credential.
    const scope = 'auth.test:' + createHash('sha256').update(token).digest('hex')
    const auth = await read(scope, token, signal)
    if ('bot_id' in auth)
      throw new AgentMuxError('Slack did not confirm a user identity.', 'SLACK_CONTEXT_ACCOUNT_UNCONFIRMED')
    const team = slackId(auth.team_id, /^T[A-Z0-9]+$/u)
    const self = userId(auth.user_id)
    return { token, team, self, accountId: team + ':' + self }
  }

  return {
    adapterId: 'slack',
    capabilities: ['account', 'history', 'range', 'edits', 'automation'],
    async account(signal) { return (await userIdentity(signal)).accountId },
    openWindow: openHistoryWindow,
    openLiveWindow,
    async collect(input, cursor, assertCurrent, signal, options) {
      const automation = options?.automation === true
      const source = { ...input }
      if (source.adapterId !== 'slack' || !/^T[A-Z0-9]+:[UW][A-Z0-9]+$/u.test(source.accountId) || !/^[CGD][A-Z0-9]+$/u.test(source.channelId))
        throw new AgentMuxError('Choose an exact Slack team:user account and conversation ID.', 'SLACK_CONTEXT_SOURCE_INVALID')
      const window = historyWindow(source, cursor, 'exclusive')
      const scope = 'conversations.history:' + source.accountId.split(':')[0]
      available(scope)
      const { token, team, self, accountId } = await userIdentity(signal)
      if (source.accountId !== accountId)
        throw new AgentMuxError('Restore the original Slack workspace and user account.', 'SLACK_CONTEXT_ACCOUNT_MISMATCH')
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
      const events = rows.map(item => project(item, source.channelId))
      const result = window.result(events, next || undefined)
      if (!automation || window.range) return result
      const candidates = rows.map((row, i) => events[i]!.at >= (window.liveFrom ?? 0) && inbound(row, self))
      if (!candidates.some(Boolean)) return result
      await assertCurrent()
      signal?.throwIfAborted()
      const params = new URLSearchParams({ channel: source.channelId })
      const channel = await read('conversations.info:' + team, token, signal, params, 'conversations.info')
        .then(payload => object(payload.channel)).catch(error => error instanceof SlackRateLimit ? error : undefined)
      signal?.throwIfAborted()
      if (channel instanceof SlackRateLimit) return { ...result, automationIssue: channel.message }
      const mode = channel && conversationMode(channel, source.channelId)
      if (!mode || mode === 'direct' && rows.some((row, i) => candidates[i] && row.user !== channel?.user))
        return { ...result, automationIssue: 'Slack conversation type or peer unconfirmed. Check conversation read access and retry the original page.' }
      events.forEach((event, i) => {
        const row = rows[i]!
        if (candidates[i]) event.automationEvent = mode === 'direct' ? 'direct' :
          mentionsSelf(row.blocks, self) ? 'mention' : 'group'
      })
      return result
    }
  }
}
