import { formatAmuxObjectLink, type AmuxObjectLinkTarget } from '@agentmux/core/sharing'
import type { Conversation, readMessages } from '../components/human-context/inboxPages'
import { api } from './api'
import { sourceKey } from './context-source'

type Address = Extract<AmuxObjectLinkTarget, { kind: 'human-chat' }>
export type HumanLinkReading = {
  item: Conversation
  location?: { anchor: { sequence: number; id: string }; initial: Awaited<ReturnType<typeof readMessages>> }
}

// Validate on the original local archive before moving the workface. Never
// discover, collect or fall back to the latest message when an anchor is absent.
export async function locateHumanLink(target: Address, signal?: AbortSignal): Promise<HumanLinkReading> {
  signal?.throwIfAborted()
  const { source, message } = await api.userContext.call('context.resolve-link', { url: formatAmuxObjectLink(target) })
  signal?.throwIfAborted()
  if (!!message !== !!target.messageId) throw Error('The original saved message was not confirmed.')
  const { readConversation, readMessages } = await import('../components/human-context/inboxPages')
  signal?.throwIfAborted()
  const item = await readConversation(source)
  signal?.throwIfAborted()
  if (!item || sourceKey(source) !== sourceKey(item.source)) throw Error('The original saved chat could not be verified.')
  if (!message) return { item }
  const initial = await readMessages(source, undefined, undefined, false, message.sequence, item.canReadRichHistory, () => !signal?.aborted)
  signal?.throwIfAborted()
  const event = initial.items.find(row => row.sequence === message.sequence)
  if (!event || event.id !== message.id || event.deleted) throw Error('This saved message is no longer available.')
  return { item, location: { anchor: message, initial } }
}

// One transient hand-off to the lazy inbox. The reader owns the page after
// delivery. A later navigation or a cancelled opening cannot revive a pending link.
type Receiver = (reading: HumanLinkReading) => void
let receiver: Receiver | undefined
let pending: HumanLinkReading | undefined
export function receiveHumanLinks(accept: Receiver) {
  receiver = accept
  if (pending) { const reading = pending; pending = undefined; accept(reading) }
  return () => { if (receiver === accept) receiver = undefined }
}
export function openHumanLink(reading: HumanLinkReading) {
  if (receiver) receiver(reading)
  else pending = reading
}
export function releaseHumanLink(reading: HumanLinkReading) {
  if (pending === reading) pending = undefined
}

const rooms = new WeakMap<HumanLinkReading, HTMLElement>()
export function bindHumanLinkRoom(reading: HumanLinkReading, room: HTMLElement) {
  rooms.set(reading, room)
  return () => { if (rooms.get(reading) === room) rooms.delete(reading) }
}

export function humanLinkVisible(reading: HumanLinkReading) {
  const room = rooms.get(reading)
  if (!room?.isConnected || room.closest('[hidden], [inert]')) return false
  const anchor = reading.location?.anchor
  const element = anchor ? room.querySelector<HTMLElement>('[data-selected="true"][data-message-id]') : room
  if (!element || anchor && element.dataset.messageId !== anchor.id) return false
  const rect = element.getBoundingClientRect()
  const bounds = room.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 && rect.bottom > Math.max(0, bounds.top) && rect.top < Math.min(innerHeight, bounds.bottom)
}
