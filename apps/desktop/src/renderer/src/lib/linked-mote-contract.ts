import { parseAmuxObjectLink } from '@agentmux/core/sharing'
import type { LinkedMote } from '../../../shared/linked-mote'
import { moteInboxKey } from './mote-inbox-organization'

export type { LinkedMote } from '../../../shared/linked-mote'

export function linkedMoteKey(entry: Pick<LinkedMote, 'reference'>): string {
  return moteInboxKey({ kind: 'peer', ...entry.reference })
}

export function parseLinkedMoteAddress(input: string) {
  const target = parseAmuxObjectLink(input.trim())
  if (target.kind !== 'mote' || !target.address) throw Error('请粘贴带原 Runtime 的 Mote 主对话链接。')
  return target.address
}

/** Decode saved reference input without choosing a new Host, Runtime or Space. */
export function parseLinkedMotes(input: unknown): readonly LinkedMote[] | undefined {
  if (input === undefined) return undefined
  const invalid = () => new Error('已链接 Mote 的原引用无法确认。')
  if (!Array.isArray(input)) throw invalid()
  const keys = new Set<string>()
  return input.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
    const entry = value as LinkedMote
    const present = (field: unknown) => typeof field === 'string' && field.trim() !== '' && !/[\0\r\n]/u.test(field)
    if (![entry.hostId, entry.name, entry.baseName, entry.workspaceName, entry.reference?.spaceId, entry.reference?.runtimeId,
      entry.address?.runtimeId, entry.address?.linkId].every(present) || entry.reference.runtimeId !== entry.address.runtimeId || entry.hostId === 'local') throw invalid()
    const key = linkedMoteKey(entry)
    if (keys.has(key)) throw invalid()
    keys.add(key)
    const { hostId, name, baseName, workspaceName, reference, address, avatar } = entry
    if (avatar !== undefined && ![avatar?.workspaceId, avatar?.topicId].every(present)) throw invalid()
    return { hostId, name, baseName, workspaceName, reference: { runtimeId: reference.runtimeId, spaceId: reference.spaceId },
      address: { runtimeId: address.runtimeId, linkId: address.linkId },
      ...(avatar ? { avatar: { workspaceId: avatar.workspaceId, topicId: avatar.topicId } } : {}) }
  })
}
