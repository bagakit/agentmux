import { AgentMuxError, parseContextSignal, type ContextSignal, type UserContextChannel } from '@agentmux/core'
import { messageTs, object, slackId, SlackRateLimit, userId } from '../adapters/slack/protocol.js'
import { readPage, userToken } from './access.js'
import { historyWindow, openHistoryWindow } from './history.js'

// Unlisted apps can be limited to 15 results. Read a single native page, including short pages.
const pageSize = 15
const invalid = (): never => {
  throw new AgentMuxError('The Slack history page is unconfirmed. Retry the original window.', 'SLACK_CONTEXT_PAGE_INVALID')
}

async function read(token: string, signal?: AbortSignal, history?: URLSearchParams) {
  const timeout = AbortSignal.timeout(20_000)
  const endpoint = history ? 'conversations.history?' + history : 'auth.test'
  try {
    const response = await fetch('https://slack.com/api/' + endpoint, {
      method: history ? 'GET' : 'POST', redirect: 'error', headers: { authorization: 'Bearer ' + token },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    })
    if (response.status === 429) {
      await response.body?.cancel()
      throw new SlackRateLimit(response.headers.get('retry-after'))
    }
    const reply = object(await readPage(response, history ? 4 * 1024 * 1024 : 512 * 1024))
    if (reply.ok !== true) return invalid()
    return reply
  } catch (error) {
    if (error instanceof SlackRateLimit) throw error
    throw new AgentMuxError('Slack read unconfirmed. Check the original user token and conversation permissions.', 'SLACK_CONTEXT_READ_UNCONFIRMED')
  }
}

async function userIdentity(directory?: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const token = await userToken('slack', directory)
  if (!/^xoxp-[\w-]+$/u.test(token))
    throw new AgentMuxError('Use a Slack user token on this Host.', 'SLACK_CONTEXT_CREDENTIAL_UNAVAILABLE')
  const auth = await read(token, signal)
  if ('bot_id' in auth)
    throw new AgentMuxError('Slack did not confirm a user identity.', 'SLACK_CONTEXT_ACCOUNT_UNCONFIRMED')
  const team = slackId(auth.team_id, /^T[A-Z0-9]+$/u)
  return { token, accountId: team + ':' + userId(auth.user_id) }
}

// Slack ts is the native ID within a conversation. Preserve every digit for identity;
// convert only the time projection, without rounding across a millisecond boundary.
function millis(ts: string) {
  const dot = ts.indexOf('.')
  return Number(ts.slice(0, dot) + ts.slice(dot + 1, dot + 4).padEnd(3, '0'))
}

// Both native bounds are inclusive. The last accepted microsecond belongs
// to the millisecond immediately before the requested exclusive upper bound.
function timestamp(ms: number, tail: '000' | '999') {
  return Math.floor(ms / 1000) + '.' + String(ms % 1000).padStart(3, '0') + tail
}

function project(item: unknown, channel: string) {
  const row = object(item)
  if (row.type !== 'message' || row.hidden || row.channel !== undefined && row.channel !== channel) return invalid()
  const id = messageTs(row.ts)
  const event: ContextSignal = {
    id, at: millis(id), senderId: row.user === undefined ? slackId(row.bot_id, /^B[A-Z0-9]+$/u) : userId(row.user),
    kind: 'text', text: typeof row.text === 'string' ? row.text : ''
  }
  if (row.edited !== undefined) event.updatedAt = millis(messageTs(object(row.edited).ts))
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

/** Read-only user history. Hidden delete events and thread replies are not a history guarantee. */
export function createSlackContextChannel(directory?: string): UserContextChannel {
  return {
    adapterId: 'slack',
    capabilities: ['account', 'history', 'range', 'edits'],
    async account(signal) { return (await userIdentity(directory, signal)).accountId },
    openWindow: openHistoryWindow,
    async collect(input, cursor, assertCurrent, signal) {
      const source = { ...input }
      if (source.adapterId !== 'slack' || !/^T[A-Z0-9]+:[UW][A-Z0-9]+$/u.test(source.accountId) || !/^[CGD][A-Z0-9]+$/u.test(source.channelId))
        throw new AgentMuxError('Choose an exact Slack team:user account and conversation ID.', 'SLACK_CONTEXT_SOURCE_INVALID')
      const window = historyWindow(source, cursor)
      const { token, accountId } = await userIdentity(directory, signal)
      if (source.accountId !== accountId)
        throw new AgentMuxError('Restore the original Slack workspace and user account.', 'SLACK_CONTEXT_ACCOUNT_MISMATCH')
      const query = new URLSearchParams({ channel: source.channelId, limit: String(pageSize), inclusive: 'true',
        oldest: timestamp(window.range?.from ?? window.start * 1000, '000'),
        latest: timestamp((window.range?.to ?? window.end * 1000) - 1, '999') })
      if (window.page) query.set('cursor', window.page)
      await assertCurrent()
      signal?.throwIfAborted()
      const data = await read(token, signal, query)
      if (!Array.isArray(data.messages) || data.messages.length > pageSize || typeof data.has_more !== 'boolean' ||
          data.channel !== undefined && data.channel !== source.channelId) return invalid()
      const next = data.response_metadata === undefined ? undefined : object(data.response_metadata).next_cursor
      if (next !== undefined && typeof next !== 'string' || data.has_more && !next) return invalid()
      return window.result(data.messages.map(item => project(item, source.channelId)).reverse(), next || undefined)
    }
  }
}
