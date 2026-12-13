import type { AgentInputImageReference, AgentInputMoteSource, AgentInputSubmissionObservation, AgentPromptInputKey, AgentSessionUserMessage } from '@agentmux/core'
import { conversationInputIdentity, conversationRecordId, projectSessionInputs, type ConversationItemRef } from '@agentmux/core/conversation'
import type { AgentMuxSearchHistoryHit } from '@agentmux/core/search'
import { localInputPresentation, type LocalRetainedInput } from '../lib/local-retained-inputs'
import type { WorkbenchInputArchiveEntry } from '../lib/workbench-input-archive'

export type InputHistoryFilter = 'all' | 'draft' | 'pending' | 'confirmed' | 'other'
type Status = { filter: Exclude<InputHistoryFilter, 'all'>; label: string }
const submissionStatuses: Record<AgentInputSubmissionObservation['status'], Status> = {
  waiting: { filter: 'pending', label: 'Waiting for Agent' },
  stopped: { filter: 'other', label: 'Delivery stopped' },
  'terminal-confirmed': { filter: 'other', label: 'Terminal only · Agent unknown' },
  admitted: { filter: 'confirmed', label: 'Agent accepted' },
  'launch-carried': { filter: 'other', label: 'Carried at launch' },
  'not-applied': { filter: 'other', label: 'Not delivered' },
  unknown: { filter: 'other', label: 'Delivery unknown' },
}

export type InputHistoryRecord = {
  id: string
  text: string
  originalText: string
  images?: readonly AgentInputImageReference[] | undefined
  at?: number | undefined
  status: Status
  source: string
  sourceHostId?: string | undefined
  providerId?: string | undefined
  moteSource?: AgentInputMoteSource | undefined
  moteSourceFrom?: 'core' | 'desktop' | undefined
  message?: AgentSessionUserMessage
  fullTextLoaded?: true
  historyEvidenceIds?: readonly string[]
  resources?: readonly string[] | undefined
  hasOriginalResources?: boolean | undefined
  route?: { hostId: string; agentSessionId: string } | undefined
  draftKey?: string
  original?: ConversationItemRef
  local?: LocalRetainedInput
  observation?: AgentInputSubmissionObservation['observation'] | undefined
  inputIdentity?: string | undefined
}

const localId = (input: LocalRetainedInput) => JSON.stringify([input.kind === 'project' ? 'project' : 'local', input.key, input.entry?.operationId])
export const inputHistoryRecordId = (route: string, original: ConversationItemRef) => JSON.stringify([route, conversationRecordId(original)])
const scopedIdentity = (hostId: string, groupId: string) => JSON.stringify([hostId, groupId])
const inputIdentity = (hostId: string, key: AgentPromptInputKey) =>
  scopedIdentity(hostId, `input:${conversationInputIdentity(hostId, key)}`)

function localStatus(input: LocalRetainedInput): Status {
  const entry = input.entry
  if (!entry) return { filter: 'draft', label: 'Draft' }
  if (entry.movedToDraft) return { filter: 'other', label: 'Moved to draft' }
  if (entry.inputIntakeStopped) return submissionStatuses.stopped
  if (entry.inputReceipt) return entry.inputReceipt.persistence === 'confirmed'
    ? submissionStatuses[entry.inputReceipt.status] : { filter: 'other', label: 'Receipt unconfirmed' }
  switch (entry.resumeInputReceipt?.state) {
    case 'launch-carried': return submissionStatuses['launch-carried']
    case 'native-admitted': return submissionStatuses.admitted
    case 'terminal-confirmed': return submissionStatuses['terminal-confirmed']
    case 'not-applied': return submissionStatuses['not-applied']
    case 'unknown': return submissionStatuses.unknown
  }
  if (entry.inputIntakeStarted) return submissionStatuses.unknown
  if (entry.status === 'failed') return { filter: 'other', label: 'Send failed' }
  if (entry.awaitingExplicitSend) return { filter: 'pending', label: 'Awaiting explicit send' }
  if (entry.status === 'restoring') return { filter: 'pending', label: 'Recovering input' }
  if (entry.status === 'deferred') return { filter: 'pending', label: 'Deferred' }
  return { filter: 'pending', label: 'Queued' }
}

function fromLocal(input: LocalRetainedInput): InputHistoryRecord {
  const entry = input.entry, receipt = entry?.inputReceipt
  const key = receipt?.key, target = entry?.directInputControl
  const identity = key?.kind === 'prompt' && target && !entry?.originalMember &&
    key.agentSessionId === target.agentSessionId && key.expectedRun.runId === target.run.runId &&
    key.submissionId === entry?.operationId ? inputIdentity(target.hostId, key) : undefined
  return {
    id: localId(input), text: input.text, originalText: input.text, images: entry?.inputImages, at: entry?.enqueuedAt,
    status: localStatus(input), source: input.kind === 'project' ? 'Project draft' : entry ? 'Desktop queue' : 'Desktop draft', route: input.target,
    moteSource: entry?.moteSource, moteSourceFrom: entry?.moteSource ? 'desktop' : undefined, hasOriginalResources: Boolean(entry?.browserInput),
    ...(input.kind === 'draft' ? { draftKey: input.key } : {}), local: input, observation: receipt?.observation, inputIdentity: identity,
  }
}

export function observedInputHistory(hits: readonly AgentMuxSearchHistoryHit[]): InputHistoryRecord[] {
  return hits.flatMap(({ reference, page }) => (page.userMessages ?? []).flatMap(message => {
    const source = message.source, native = source.kind === 'native'
    const route = { hostId: reference.hostId, agentSessionId: reference.agentSessionId }
    const original = message.sourceRecord?.record ?? { hostId: reference.sourceHostId, agentSessionId: reference.agentSessionId,
      source: native ? { kind: 'native' as const, providerId: source.providerId, nativeSessionId: source.nativeSessionId, recordId: source.recordId }
        : { kind: 'captured' as const, recordId: source.submissionId } }
    const status = message.inputSubmission ? submissionStatuses[message.inputSubmission.status]
      : message.deliveryStatus === 'failed' ? { filter: 'other' as const, label: 'Record failed' }
        : { filter: 'other' as const, label: 'Recorded · delivery unknown' }
    return [{
      id: inputHistoryRecordId(route.hostId, original), text: message.content,
      originalText: native ? message.contentParts.flatMap(part => part.kind === 'text' ? [part.text] : []).join('\n') : message.content,
      images: message.inputImages, at: message.recordedAt, status, source: native ? `${source.providerId} history` : source.channel ?? 'Captured history',
      route, original, sourceHostId: reference.sourceHostId,
      providerId: reference.providerId ?? (native ? source.providerId : undefined),
      moteSource: message.moteSource, moteSourceFrom: message.moteSource ? 'core' : undefined, message,
      resources: message.contentParts.flatMap(part => part.kind === 'resource' && part.resourceType !== 'text' ? [part.label || part.resourceType] : []),
      hasOriginalResources: Boolean(message.inputContext),
      observation: message.inputSubmission?.observation,
    }]
  }))
}

/** Combine only exact original identities. Repeated text is an independent record. */
export function inputHistoryFeed(local: readonly LocalRetainedInput[], archive: readonly WorkbenchInputArchiveEntry[],
  history: readonly InputHistoryRecord[]): InputHistoryRecord[] {
  const localRecords = new Map<string, InputHistoryRecord>()
  for (const { ownerKey, entry } of archive) {
    const control = entry.directInputControl
    const record = fromLocal({ kind: 'queue', key: ownerKey, entry, text: entry.text,
      ...(control ? { target: { hostId: control.hostId, agentSessionId: control.agentSessionId } } : {}) })
    localRecords.set(record.id, record)
  }
  for (const input of local) {
    const record = fromLocal(input)
    localRecords.set(record.id, record)
  }
  const indexedLocal = new Map<string, InputHistoryRecord | null>()
  for (const record of localRecords.values()) if (record.inputIdentity) {
    indexedLocal.set(record.inputIdentity, indexedLocal.has(record.inputIdentity) ? null : record)
  }
  const sources = new Map<string, { hostId: string; sourceHostId: string; agentSessionId: string; messages: AgentSessionUserMessage[] }>()
  const byMessage = new Map<AgentSessionUserMessage, InputHistoryRecord>()
  for (const record of history) {
    if (!record.message || !record.route || !record.sourceHostId) continue
    const { hostId, agentSessionId } = record.route, sourceHostId = record.sourceHostId
    const key = JSON.stringify([hostId, sourceHostId, agentSessionId])
    const source = sources.get(key)
    if (source) source.messages.push(record.message)
    else sources.set(key, { hostId, sourceHostId, agentSessionId, messages: [record.message] })
    byMessage.set(record.message, record)
  }
  const originals: InputHistoryRecord[] = []
  for (const source of sources.values()) for (const group of projectSessionInputs(source)) {
    if (group.author.kind === 'agent') continue
    const visible = group.messages.filter(message => message.author.kind !== 'agent')
    const captured = visible.find(message => message.source.kind === 'captured')
    const selected = group.primary && group.primary.author.kind !== 'agent' ? group.primary : visible[0]
    if (!selected) continue
    const record = byMessage.get(selected)!
    // Keep the already-read card identity when its exact native representation arrives.
    const capture = captured ? byMessage.get(captured) : undefined
    const related = visible.map(message => byMessage.get(message)!)
    const key = scopedIdentity(source.hostId, group.id)
    const retained = indexedLocal.get(key)
    if (retained) localRecords.delete(retained.id)
    const location = record.moteSource ? record : related.find(item => item.moteSource) ?? retained
    const images = [...record.images ?? [], ...related.filter(item => item !== record).flatMap(item => item.images ?? []), ...retained?.images ?? []]
    const receipt = related.find(item => item.message?.inputSubmission) ??
      (retained?.local?.entry?.inputReceipt?.persistence === 'confirmed' ? retained : undefined)
    originals.push({
      ...record,
      id: capture?.id ?? record.id,
      historyEvidenceIds: related.map(item => item.id),
      at: record.at ?? capture?.at ?? retained?.at,
      images: images.length ? images.sort((a, b) => a.start - b.start) : undefined,
      resources: related.flatMap(item => item.resources ?? []),
      moteSource: location?.moteSource, moteSourceFrom: location?.moteSourceFrom,
      ...(retained?.local ? { local: retained.local } : {}),
      hasOriginalResources: Boolean(retained?.hasOriginalResources || related.some(item => item.hasOriginalResources)),
      status: group.nativeAdmitted ? submissionStatuses.admitted : receipt?.status ?? capture?.status ?? record.status,
      observation: receipt?.observation ?? record.observation,
    })
  }
  return [...originals, ...localRecords.values()].sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity))
}

export function describeInputHistoryRecord(record: InputHistoryRecord, options?: { search?: boolean }) {
  const presentation = localInputPresentation(record.text, options)
  return { ...presentation, attachments: [...new Set([
    ...presentation.attachments, ...(record.resources ?? []), ...(record.images ?? []).map(image => image.upload.name),
  ])] }
}

/** A display rule applies only to retained plain-text submissions, never to editable input. */
export function blockableInputPhrase(record: InputHistoryRecord, presentation = describeInputHistoryRecord(record)): string | undefined {
  if (record.status.filter === 'draft' || record.status.filter === 'pending' ||
    (!record.original && !record.local?.entry?.archived) ||
    record.hasOriginalResources || record.resources?.length || record.images?.length || presentation.hasResources ||
    (!record.fullTextLoaded && record.message?.contentParts.some(part => part.kind === 'resource' && part.resourceType === 'text'))) return
  return record.text.trim() || undefined
}

export function filterBlockedInputHistory(records: readonly InputHistoryRecord[], rules: Readonly<Record<string, true>>) {
  if (!Object.keys(rules).length) return { visible: records, hidden: 0 }
  const visible = records.filter(record => {
    const phrase = record.text.trim()
    return !Object.hasOwn(rules, phrase) || blockableInputPhrase(record) !== phrase
  })
  return { visible, hidden: records.length - visible.length }
}
