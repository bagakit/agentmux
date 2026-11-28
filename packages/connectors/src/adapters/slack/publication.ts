import { readChannel } from './rooms.js'
import { createHash } from 'node:crypto'
import type { PublicationAdapter } from '../../publication-adapter.js'
import type { PublicationMapping, PublicationOperation, PublicationReceipt } from '../../publication-store.js'
import { parsePreparedPublication, type PreparedPublication, type PublicationEffectContext } from '../../publication-wire.js'
import { publicationPlainText } from '../../publication-plain-text.js'
import { channelId, credentialRejected, messageTs, slackFailure, SlackRateLimit, type SlackClient } from './client.js'

export const SLACK_PUBLICATION = { adapterId: 'slack', renderVersion: 'slack-text-v1', fragmentBytes: 2800, replyMetadata: true } as const
export function slackRateLimitScopes(prepared: Readonly<PreparedPublication>, target: Readonly<PublicationOperation['target']>) {
  return { request: createHash('sha256').update(JSON.stringify(['slack', target.application, prepared.request.path])).digest('hex') }
}
function original(channel: string, mapping: Readonly<PublicationMapping>) {
  const [room, ts, extra] = mapping.messageId.split(':')
  if (room !== channel || extra !== undefined || mapping.threadId || mapping.nativeCard || mapping.reactionId) slackFailure('SLACK_ORIGINAL_MESSAGE_UNCONFIRMED')
  return messageTs(ts)
}
export function prepareSlackPublication(operation: Readonly<PublicationOperation>): PreparedPublication {
  const channel = channelId(operation.target.externalConversationId)
  const ts = operation.mapping ? original(channel, operation.mapping) : undefined
  const withdraw = operation.effect === 'withdraw'
  if (withdraw && !ts) slackFailure('SLACK_ORIGINAL_MESSAGE_UNCONFIRMED')
  const path = withdraw ? '/chat.delete' : ts ? '/chat.update' : '/chat.postMessage'
  const text = withdraw ? '' : publicationPlainText(operation).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return { adapterId: 'slack', renderVersion: SLACK_PUBLICATION.renderVersion, requestKey: operation.operationId,
    request: { method: 'POST', path, contentType: 'application/json', body: JSON.stringify({ channel, ...(ts ? { ts } : {}),
      ...(withdraw ? {} : { text, parse: 'none', ...(ts ? {} : { mrkdwn: false, unfurl_links: false, unfurl_media: false }) }) }) } }
}
const unknown = { state: 'unknown', reason: 'effect-unconfirmed' } as const
const refused = new Set(['invalid_auth', 'token_revoked', 'missing_scope', 'channel_not_found', 'not_in_channel', 'is_archived',
  'not_authed', 'account_inactive', 'restricted_action', 'no_permission', 'message_not_found', 'cant_update_message', 'cant_delete_message',
  'invalid_arguments', 'invalid_blocks', 'msg_too_long', 'no_text'])
export function slackPublication(client: SlackClient): PublicationAdapter {
  return { ...SLACK_PUBLICATION, supportedRenderVersions: [SLACK_PUBLICATION.renderVersion], prepare: prepareSlackPublication,
    rateLimitScopes: slackRateLimitScopes,
    async dispatch(value, target, credential, signal, mapping, context?: PublicationEffectContext): Promise<PublicationReceipt> {
      const prepared = parsePreparedPublication(value, this)
      const channel = channelId(target.externalConversationId)
      const method = prepared.request.path.slice(1)
      const request = JSON.parse(prepared.request.body!)
      if (request.channel !== channel || (mapping ? request.ts !== original(channel, mapping) || method !== 'chat.update' && method !== 'chat.delete'
        : method !== 'chat.postMessage' || request.ts !== undefined)) slackFailure('SLACK_ORIGINAL_MESSAGE_UNCONFIRMED')
      let attempted = false
      try {
        await client.identity(target, credential, signal)
        await readChannel(client, credential, channel, signal)
        attempted = true
        const result = await client.call(credential, method as 'chat.postMessage' | 'chat.update' | 'chat.delete', prepared.request.body!, signal)
        const data = result.data
        if (result.status === 200 && data.ok === false && refused.has(String(data.error))) return { state: 'not-applied', reason: 'platform-rejected' }
        if (result.status !== 200 || data.ok !== true || data.channel !== channel) return unknown
        const messageId = channel + ':' + messageTs(data.ts)
        if (mapping && messageId !== mapping.messageId) return unknown
        return { state: 'confirmed', mapping: { messageId } }
      } catch (error) {
        if (error instanceof SlackRateLimit) {
          context?.reportRateLimit?.({ scopeKey: slackRateLimitScopes(prepared, target).request, observedAt: Date.now(),
            ...(error.retrySeconds !== undefined ? { resetSeconds: error.retrySeconds } : {}) })
          return { state: 'not-applied', reason: 'rate-limited' }
        }
        if (!attempted) return { state: 'not-applied', reason: 'adapter-unavailable' }
        return credentialRejected(error) ? { state: 'not-applied', reason: 'platform-rejected' } : unknown
      }
    }
  }
}
