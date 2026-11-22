import type { ConnectionHostingTarget } from '../../../shared/contracts'
import { readConnectionHostingTarget } from '../../../shared/connection-hosting-target'
import { parseMoteChatParams, type MoteChatAllocate, type MoteChatConfigure, type MoteChatResultMap } from '@agentmux/core/mote-chat'
import { parseMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'

export const moteChatHostingKey = (target: MotePreferencesTarget) =>
  JSON.stringify([target.spaceId, target.zoneId, target.expectedResource.hostId, target.expectedResource.workspaceId, target.expectedResource.workspacePath])

/** The last explicitly selected reading source for an original Mote. It carries no connector authority. */
export function restoredMoteChatHosting(value: unknown): Record<string, ConnectionHostingTarget> {
  const result: Record<string, ConnectionHostingTarget> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result
  for (const [key, raw] of Object.entries(value)) {
    try {
      const [spaceId, zoneId, hostId, workspaceId, workspacePath] = JSON.parse(key) as string[]
      const target = parseMotePreferencesTarget({ spaceId, zoneId, expectedResource: { hostId, workspaceId, workspacePath } })
      const owner = readConnectionHostingTarget(raw)
      if (owner && key === moteChatHostingKey(target)) result[key] = owner
    } catch { /* A malformed client selection does not identify an original Host. */ }
  }
  return result
}

/** Original client input only; configuration, quota and receipts stay with the public chat owner. */
export type MoteChatIntent = (
  | { method: 'space.mote.chat.configure'; input: MoteChatConfigure }
  | { method: 'space.mote.chat.allocate'; input: MoteChatAllocate }
) & { phase: 'not-dispatched' | 'may-have-dispatched'; hostingTarget?: ConnectionHostingTarget }

export type MoteChatIntentOperation = MoteChatResultMap[MoteChatIntent['method']]

export function restoredMoteChatIntents(value: unknown): Record<string, MoteChatIntent> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: Record<string, MoteChatIntent> = {}
  for (const [key, raw] of Object.entries(value)) {
    try {
      const entry = raw as MoteChatIntent
      if (entry.method !== 'space.mote.chat.configure' && entry.method !== 'space.mote.chat.allocate') continue
      const input = parseMoteChatParams(entry.method, entry.input)
      if (key !== input.operationId) continue
      const hostingTarget = readConnectionHostingTarget(entry.hostingTarget)
      result[key] = { method: entry.method, input, ...(hostingTarget ? { hostingTarget } : {}), phase: entry.phase === 'not-dispatched' ? 'not-dispatched' : 'may-have-dispatched' } as MoteChatIntent
    } catch { /* Invalid input correlation cannot dispatch a request or alter owner facts. */ }
  }
  return result
}
