import type { RoomDiscoveryAdapter } from '../../room-discovery-adapter.js'
import { type SlackClient } from './client.js'
import { channelId, object, slackFailure, userId } from './protocol.js'

const ready = { state: 'ready' } as const
function next(data: Record<string, unknown>): string | null {
  const cursor = data.response_metadata && object(data.response_metadata).next_cursor
  return typeof cursor === 'string' && cursor ? cursor : null
}
function summary(room: Record<string, unknown>) {
  return { externalConversationId: channelId(room.id), name: typeof room.name === 'string' ? room.name : null, state: 'active' as const }
}
function supported(room: Record<string, unknown>) {
  return !room.is_im && !room.is_mpim && room.is_archived === false && room.is_shared === false && !room.is_ext_shared && !room.is_org_shared
}
export async function readChannel(client: SlackClient, credential: string, id: string, signal?: AbortSignal) {
  const result = await client.read(credential, 'conversations.info', { channel: channelId(id) }, signal)
  const channel = object(result.channel)
  if (channel.id !== id || channel.is_member !== true || !supported(channel)) slackFailure('SLACK_CHANNEL_UNCONFIRMED')
  return summary(channel)
}
export function slackRooms(client: SlackClient): RoomDiscoveryAdapter {
  return {
    async list(input, credential, signal) {
      await client.identity(input.config, credential, signal)
      const result = await client.read(credential, 'users.conversations', { types: 'public_channel,private_channel',
        exclude_archived: 'true', limit: String(input.limit ?? 50), cursor: input.cursor ?? '' }, signal)
      if (!Array.isArray(result.channels)) slackFailure()
      return { observation: ready, rooms: result.channels.map(object).filter(supported).map(summary), next: next(result) }
    },
    async search(input, credential, signal) {
      await client.identity(input.config, credential, signal)
      return { observation: ready, rooms: [await readChannel(client, credential, input.query, signal)], next: null }
    },
    async get(input, credential, signal) {
      await client.identity(input.config, credential, signal)
      const room = await readChannel(client, credential, input.externalConversationId, signal)
      return { observation: ready, room: { ...room, mode: 'group', membershipApproval: 'unknown' } }
    },
    async members(input, credential, signal) {
      await client.identity(input.config, credential, signal)
      await readChannel(client, credential, input.externalConversationId, signal)
      const result = await client.read(credential, 'conversations.members', { channel: channelId(input.externalConversationId),
        limit: String(input.limit ?? 50), cursor: input.cursor ?? '' }, signal)
      if (!Array.isArray(result.members)) slackFailure()
      return { observation: ready, members: result.members.map(id => ({ idType: 'user_id', userId: userId(id), name: null })), next: next(result) }
    }
  }
}
