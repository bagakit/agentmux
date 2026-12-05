import { recallCardHref, readRecallCard, type RecallCard } from '@agentmux/core/notebook-observation'
import type { NoteResource } from '@agentmux/core/notebook-catalog'
import type { NotesResourceChange } from '@agentmux/core/notebook-store'
import { directoryIdentity, workspaceZoneId } from '@agentmux/core/space-identity'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import { isNoteJournalDay } from '@agentmux/core/note-format-metadata'

export type RecallCardIntent = {
  card: RecallCard
  operationId: string
  location: { resource: NoteResource; noteId: string | null; zoneId: string; journalDay?: string }
  phase: 'ready' | 'checking'
  writeAttempt?: string
  partialText?: true
}
export type RecallCardIntents = Record<string, RecallCardIntent>

export const recallIntentKey = (card: RecallCard): string => JSON.stringify([card.routeHostId, card.reference.agentSessionId, card.id])

const directoryZone = (resource: NoteResource) => workspaceZoneId(directoryIdentity(resource.hostId, resource.workspacePath), resource.workspaceId)

/** Only a confirmed storage receipt may move an existing save's readback to a new path. */
export function relocateRecallCardIntents(intents: RecallCardIntents, changes: readonly NotesResourceChange[],
  directoryChanges: readonly { from: string; to: string }[] = []): RecallCardIntents {
  let next = intents
  for (const [key, intent] of Object.entries(intents)) {
    const original = intent.location.resource
    let { resource, zoneId } = intent.location
    for (const change of changes) {
      const { from, to } = change
      if (change.noteId !== intent.location.noteId || change.conversion || from.hostId !== resource.hostId ||
        from.workspaceId !== resource.workspaceId || from.workspacePath !== resource.workspacePath || from.path !== resource.path ||
        to.hostId !== resource.hostId || to.workspaceId !== resource.workspaceId) continue
      if (to.workspacePath !== from.workspacePath) {
        if (from.workspaceId !== NOTES_WORKSPACE_ID || from.hostId !== 'local' || to.path !== from.path ||
          !directoryChanges.some(move => move.from === from.workspacePath && move.to === to.workspacePath)) continue
        // Dedicated Zones follow their binding. Only the factory Zone derives its ID from the library root.
        if (zoneId === directoryZone(from)) zoneId = directoryZone(to)
      }
      resource = to
    }
    if (resource !== original) {
      if (next === intents) next = { ...intents }
      next[key] = { ...intent, location: { ...intent.location, resource, zoneId } }
    }
  }
  return next
}

export function restoreRecallCardIntents(value: unknown): RecallCardIntents {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const validId = (candidate: unknown): candidate is string => typeof candidate === 'string' && candidate.length > 0 && !candidate.includes('\0')
  const result: RecallCardIntents = {}
  for (const [key, input] of Object.entries(value)) {
    const intent = input as (RecallCardIntent & { location: RecallCardIntent['location'] & { dailyTitle?: string } }) | null
    if (!intent || !intent.location || !intent.location.resource || !validId(intent.operationId) || !validId(intent.location.zoneId) ||
      intent.location.noteId !== null && !validId(intent.location.noteId) ||
      intent.location.journalDay !== undefined && !isNoteJournalDay(intent.location.journalDay) ||
      intent.writeAttempt !== undefined && !validId(intent.writeAttempt) || !['ready', 'checking'].includes(intent.phase)) continue
    const { resource } = intent.location
    if (![resource.hostId, resource.workspaceId, resource.workspacePath, resource.path].every(validId) ||
      resource.path.startsWith('/') || resource.path.split(/[\\/]/u).includes('..')) continue
    try {
      const card = readRecallCard(recallCardHref(intent.card), intent.card.title)
      const { partialText, location, ...original } = intent
      const { dailyTitle, ...target } = location
      const priorDay = typeof dailyTitle === 'string' && dailyTitle.startsWith('Daily · ') ? dailyTitle.slice('Daily · '.length) : undefined
      const journalDay = target.journalDay ?? (isNoteJournalDay(priorDay) ? priorDay : undefined)
      if (card && recallIntentKey(card) === key) result[key] = { ...original, card, location: { ...target, ...(journalDay === undefined ? {} : { journalDay }) },
        ...(partialText === true ? { partialText } : {}) }
    } catch { continue }
  }
  return result
}
