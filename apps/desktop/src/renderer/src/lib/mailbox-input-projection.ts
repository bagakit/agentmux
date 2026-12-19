import type { AgentSessionUserMessage } from '@agentmux/core'
import type { AgentInputMailboxItem } from '@agentmux/core/agent-input-mailbox'
import type { SessionInputGroup } from '@agentmux/core/conversation'
import { inputMailboxItemKey, inputMailboxKey } from '@agentmux/client-ui/use-agent-input-mailbox'
import { restoreComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import type { ComposerQueuedMessage } from './queued-message'
import { mailboxMessageKey } from './session-mailbox-messages'

export type MailboxInputRow =
  | { kind: 'journal'; key: string; time: number; item: AgentInputMailboxItem; group: SessionInputGroup; local: readonly ComposerQueuedMessage[] }
  | { kind: 'history'; key: string; time: number | undefined; group: SessionInputGroup }
  | { kind: 'local'; key: string; time: number | undefined; item: ComposerQueuedMessage; history?: AgentSessionUserMessage }

export function mailboxJournalDraft({ item, local }: Extract<MailboxInputRow, { kind: 'journal' }>, text: string) {
  const original = item.kind === 'controlled'
    ? item.intent.source.kind === 'prompt' ? item.intent.source : undefined
    : item.record?.admission?.intent?.message ?? item.record?.launch?.message
  const images = original?.inputImages ?? local.find(entry => entry.inputImages?.length && entry.text === text)?.inputImages
  return restoreComposerInput(text, images)
}

/** Presentation only: Core supplies membership; the queue owner supplies delivery and actions. */
export function projectMailboxInputs({ hostId, sourceHostId, groups, queued, retainedLocal }: {
  hostId: string; sourceHostId?: string | undefined; groups: readonly SessionInputGroup[]; queued: readonly ComposerQueuedMessage[]; retainedLocal?: ComposerQueuedMessage | undefined
}) {
  const originalKey = (item: ComposerQueuedMessage) => item.inputOrigin ? inputMailboxKey(item.inputOrigin.hostId, item.inputOrigin.key) : undefined
  const nativeInputs = new Set<string>()
  const originalHistory = new Map<string, AgentSessionUserMessage | null>()
  for (const group of groups) for (const message of group.messages) {
    if (!group.primary || !sourceHostId || message.source.kind !== 'captured' || message.publicContent !== 'confirmed' ||
      !message.inputRef || message.sourceRecord?.record.hostId !== sourceHostId ||
      message.sourceRecord.record.agentSessionId !== message.inputRef.agentSessionId) continue
    const key = inputMailboxKey(hostId, message.inputRef)
    if (group.nativeAdmitted) nativeInputs.add(key)
    const previous = originalHistory.get(key)
    originalHistory.set(key, previous === undefined || previous === group.primary ? group.primary : null)
  }
  for (const group of groups) if (group.nativeAdmitted) {
    for (const item of group.mailbox) nativeInputs.add(inputMailboxItemKey(hostId, item))
  }
  // The queue and all action keys stay with their owner. Only the reading projection gains the fact.
  const visibleQueue = queued.map(item => {
    const key = originalKey(item)
    return key && nativeInputs.has(key) ? { ...item, nativeAdmitted: true as const } : item
  })
  const localByInput = new Map<string, ComposerQueuedMessage[]>()
  for (const item of visibleQueue) {
    const key = originalKey(item)
    if (key === undefined) continue
    const originals = localByInput.get(key) ?? []
    originals.push(item); localByInput.set(key, originals)
  }
  const journalKeys = new Set<string>()
  const rows: MailboxInputRow[] = []
  const journalRows: Extract<MailboxInputRow, { kind: 'journal' }>[] = []
  for (const group of groups) {
    for (const item of group.mailbox) {
      const key = inputMailboxItemKey(hostId, item)
      journalKeys.add(key)
      const row: Extract<MailboxInputRow, { kind: 'journal' }> = { kind: 'journal', key, time: item.recordedAt, item, group, local: localByInput.get(key) ?? [] }
      journalRows.push(row)
      if (!retainedLocal || !row.local.some(item => item.id === retainedLocal.id)) rows.push(row)
    }
    if (!group.mailbox.length && group.primary) rows.push({ kind: 'history',
      key: mailboxMessageKey({ message: group.primary }), time: group.primary.recordedAt, group })
  }
  const pendingIntents: ComposerQueuedMessage[] = [], pending: ComposerQueuedMessage[] = []
  for (const item of visibleQueue) {
    const key = originalKey(item)
    const journaled = key !== undefined && journalKeys.has(key)
    if (item.archived) {
      if (!journaled || item.id === retainedLocal?.id) {
        const history = key === undefined ? undefined : originalHistory.get(key)
        rows.push({ kind: 'local', key: `queue:${item.id}`, time: item.enqueuedAt, item, ...(history ? { history } : {}) })
      }
    } else if (item.inputControlled || !item.confirmed) {
      pendingIntents.push(item)
      if (!journaled || item.id === retainedLocal?.id) pending.push(item)
    }
  }
  rows.sort((a, b) => a.time === undefined ? b.time === undefined ? 0 : 1 : b.time === undefined ? -1 : b.time - a.time)
  return { rows, journalRows, journalKeys, pending, pendingIntents, visibleQueue }
}
