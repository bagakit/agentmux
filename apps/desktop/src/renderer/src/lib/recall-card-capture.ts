import { NOTEBOOK_JOURNAL_SLOT_OCCUPIED, type NotebookPage, type NoteResource } from '@agentmux/core/notebook-catalog'
import { recallCardBlocks, recallCardHref, type RecallCard } from '@agentmux/core/notebook-observation'
import { readNoteMarkdownHeader } from '@agentmux/core/note-format'
import { noteJournalDay } from '@agentmux/core/note-format-metadata'
import { mintObjectId } from '@agentmux/core/object-id'
import { newNoteDocument, noteBlocksFromMessageMarkdown, readNoteDocument, recallCardNoteBlock, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import { api } from './api'
import { refreshNotebookLibrary, sameNoteResource } from './notebook-library'
import { noteResourceReadParams } from './note-history-target'
import { findRecallDaily, newRecallDailyNote, newRecallDailyResource, recallDailyAddress, registerRecallDaily } from './recall-daily'
import { scratchTopicsForConfig } from './scratch-topic-snapshots'
import { persistRecallCardIntent, useAppStore } from '../store'
import { recallIntentKey, type RecallCardIntent } from './recall-card-intent'
import { readRecallSource } from './recall-card-source'

type CaptureBlocks = NonNullable<Parameters<typeof recallCardNoteBlock>[2]>

type SavedCard = { page: NotebookPage; blockId: string; text: 'saved' | 'partial' | 'link-only' }
const pending = new Map<string, { selection: string | null; saving: Promise<SavedCard> }>()

export function saveRecallCard(card: RecallCard, destination: NotebookPage | null, now = new Date(),
  source?: Awaited<ReturnType<typeof readRecallSource>>): Promise<SavedCard> {
  const key = recallIntentKey(card)
  const selection = destination ? JSON.stringify([destination.noteId, destination.workface?.zoneId,
    destination.resource.hostId, destination.resource.workspaceId, destination.resource.workspacePath, destination.resource.path])
    : recallDailyAddress(now).day
  const inFlight = pending.get(key)
  if (inFlight?.selection === selection) return inFlight.saving
  if (inFlight) return Promise.reject(new Error('A save to another Note is already in progress. Once it finishes, try this destination again.'))
  const retained = useAppStore.getState().recallCardIntents[key]
  if (retained?.phase === 'checking') return Promise.reject(new Error('Check the original Recall save before starting another.'))
  return runCapture(key, selection, async () => {
    if (retained) await persistRecallCardIntent(retained, true)
    return capture({ card, operationId: mintObjectId(), location: await selectTarget(destination, now), phase: 'ready' }, true, source)
  })
}

export function checkRecallCard(card: RecallCard, operationId: string): Promise<SavedCard> {
  const key = recallIntentKey(card)
  const retained = useAppStore.getState().recallCardIntents[key]
  if (retained?.phase !== 'checking' || retained.operationId !== operationId) {
    return Promise.reject(new Error('The original Recall save has changed. Check its latest status.'))
  }
  return pending.get(key)?.saving ?? runCapture(key, null, () => capture(retained))
}

function runCapture(key: string, selection: string | null, run: () => Promise<SavedCard>): Promise<SavedCard> {
  const saving = run().finally(() => pending.delete(key))
  pending.set(key, { selection, saving })
  return saving
}

function originalFileRead(resource: NoteResource, position?: { zoneId: string; exact?: boolean }) {
  const state = useAppStore.getState()
  return noteResourceReadParams(state, scratchTopicsForConfig(state.config, state.scratchTopicSnapshots) ?? [], resource, position)
}

async function selectTarget(destination: NotebookPage | null, now: Date): Promise<RecallCardIntent['location']> {
  if (destination) return {
    resource: destination.resource, noteId: destination.noteId,
    zoneId: originalFileRead(destination.resource, destination.workface).zoneId
  }

  const address = recallDailyAddress(now)
  const catalog = await refreshNotebookLibrary()
  const daily = findRecallDaily(catalog, address.day)
  if (daily) return {
    resource: daily.resource, noteId: daily.noteId, journalDay: address.day,
    zoneId: originalFileRead(daily.resource, daily.workface).zoneId
  }

  const resource = newRecallDailyResource(address.path)
  return { resource, noteId: null, zoneId: originalFileRead(resource).zoneId, journalDay: address.day }
}

async function capture(intent: RecallCardIntent, allowCreate = true, observedSource?: Awaited<ReturnType<typeof readRecallSource>>): Promise<SavedCard> {
  const { resource, zoneId, noteId, journalDay } = intent.location
  const scope = originalFileRead(resource, { zoneId, exact: true })
  const { resource: mapping, result } = await api.files.readPublic(scope)
  if (!mapping || !sameNoteResource(resource, mapping)) throw new Error('The original Note file could not be confirmed.')
  const original = result.status === 'read' ? readNoteDocument(result.document.content) : null
  if (original?.status === 'invalid' || original?.status === 'valid' && noteId && original.note.noteId !== noteId) throw new Error('The original Note identity or contents could not be confirmed.')
  if (result.status !== 'read' && (result.status !== 'deleted' || noteId || !journalDay || !allowCreate)) {
    throw new Error(result.status === 'error' || result.status === 'unknown' ? result.message : 'The original Note cannot be read for this save.')
  }
  if (original?.status === 'valid' && journalDay && noteJournalDay(original.note) !== journalDay) throw new Error('This file does not confirm the original journal day. Choose its exact Note separately.')
  const key = recallIntentKey(intent.card)
  const origins = original?.status === 'valid' ? recallCardBlocks(original.note.content) : []
  const matches = origins.filter(item => recallIntentKey(item.card) === key &&
    (intent.phase !== 'checking' || item.blockId === intent.operationId))
  if (matches.length > 1) throw new Error('This Note contains several cards from the same Reading Point. Open their original blocks before saving another.')
  const [existing] = matches
  if (existing && (recallCardHref(existing.card) !== recallCardHref(intent.card))) {
    throw new Error('The destination already contains this card identity with different content. Its existing card is kept.')
  }
  if (intent.phase === 'checking' && intent.writeAttempt && original?.status === 'valid') {
    const { result: history } = await api.files.historyPublic({ ...scope, expectedResource: mapping, noteId: original.note.noteId, eventId: intent.writeAttempt })
    const receipt = history.status === 'read' ? history.entries.find(entry => entry.eventId === intent.writeAttempt) : undefined
    if (receipt?.status === 'not-applied' && !existing) {
      await persistRecallCardIntent(intent, true)
      throw new Error('The original write did not apply. You can choose a destination and save again.')
    }
    if (receipt?.status !== 'committed') throw new Error('The original Note write is still unconfirmed. Its exact destination and operation are kept.')
  }
  if (!existing && intent.phase === 'checking') throw new Error('The original card could not be confirmed in this Note. This save and its exact destination are kept for checking.')
  const targetId = original?.status === 'valid' ? original.note.noteId : mintObjectId()
  let savedHeader = original?.status === 'valid' ? original.note : undefined
  const blockId = existing?.blockId ?? intent.operationId
  let text: SavedCard['text'] = existing?.body ? intent.partialText ? 'partial' : 'saved' : 'link-only'
  if (!existing) {
    const card = intent.card, href = recallCardHref(card)
    const source = observedSource === undefined ? await readRecallSource(card) : observedSource
    const note = journalDay && result.status === 'deleted'
      ? newRecallDailyNote(journalDay, targetId, blockId) : newNoteDocument('', targetId, blockId)
    const originalText = result.status === 'read' ? result.document.content : undefined
    const candidateWith = (blocks: CaptureBlocks) => {
      note.content.content = [recallCardNoteBlock(card, blockId, blocks)]
      const serialized = serializeNoteDocument(note)
      const header = readNoteMarkdownHeader(serialized)
      if (header.status !== 'valid') throw new Error(header.message)
      const candidate = originalText === undefined ? serialized : originalText + '\n\n' + header.body
      const read = readNoteDocument(candidate)
      const occurrence = read.status === 'valid' ? recallCardBlocks(read.note.content).find(entry => entry.blockId === blockId && recallCardHref(entry.card) === href) : undefined
      if (!occurrence) return undefined
      note.content.content = [recallCardNoteBlock(card, blockId, occurrence.body)]
      return serialized === serializeNoteDocument(note) ? candidate : undefined
    }
    let content: string | undefined
    if (source) {
      const structured = noteBlocksFromMessageMarkdown(source.text)
      const literal: CaptureBlocks = [{ type: 'paragraph', content: [{ type: 'text', text: source.text, marks: [{ type: 'noteWikiLiteral' }] }] }]
      const raw: CaptureBlocks = [{ type: 'noteRawBlock', attrs: { source: source.text, format: 'markdown' } }]
      for (const body of [...structured ? [structured] : [], literal, raw]) {
        try { content = candidateWith(body) } catch { /* Try the source-preserving representation. */ }
        if (content) break
      }
      if (content) text = source.partial ? 'partial' : 'saved'
      else throw new Error('The confirmed message text could not be added to the original Markdown. Check its ending syntax or choose another Note.')
    } else {
      content = candidateWith([])
      if (!content) throw new Error('The card could not be added to the original Markdown. Check its ending syntax or choose another Note.')
    }
    intent = { ...intent, phase: 'checking',
      location: { ...intent.location, noteId: targetId },
      ...(result.status === 'read' ? { writeAttempt: mintObjectId() } : {}),
      ...(text === 'partial' ? { partialText: true } : {}) }
    try { await persistRecallCardIntent(intent) }
    catch (error) {
      await persistRecallCardIntent(intent, true).catch(() => {})
      throw new Error('The Recall save could not start. Try saving again.', { cause: error })
    }
    const query = { ...scope, expectedResource: mapping }
    const saved = result.status === 'read'
      ? await api.files.writePublic({ ...query, content, baseContent: result.document.content, expectedRevision: result.document.revision, operationId: intent.writeAttempt! })
      : await api.files.createPublic({ ...query, content, expectedRevision: null })
    if (result.status === 'deleted' && journalDay && (saved.result.status === 'conflict' ||
        saved.result.status === 'error' && saved.result.code === NOTEBOOK_JOURNAL_SLOT_OCCUPIED)) {
      const { writeAttempt: _attempt, partialText: _partialText, ...originalIntent } = intent
      await persistRecallCardIntent(intent, true)
      // A confirmed conflict left the draft available. Read the winning slot
      // once, including a Daily that has already been moved.
      const winner = findRecallDaily(await refreshNotebookLibrary(), journalDay)
      const location = winner ? { resource: winner.resource, noteId: winner.noteId, journalDay,
        zoneId: originalFileRead(winner.resource, winner.workface).zoneId } : { ...intent.location, noteId: null }
      return capture({ ...originalIntent, location, phase: 'ready' }, false, source)
    }
    if (saved.result.status === 'conflict' || saved.result.status === 'error') {
      await persistRecallCardIntent(intent, true)
      throw new Error(saved.result.status === 'error' ? saved.result.message : 'The destination changed while saving. Choose the destination and save again.')
    }
    if (saved.result.status !== 'written' || !saved.resource || !sameNoteResource(saved.resource, resource)) {
      throw new Error('The original file write is unconfirmed. Check the same capture to see whether the card is present.')
    }
    if (!savedHeader) {
      const confirmed = readNoteDocument(saved.result.content ?? content)
      if (confirmed.status !== 'valid' || confirmed.note.noteId !== targetId || confirmed.note.journalDay !== journalDay)
        throw new Error('The saved Daily address is unconfirmed. Check the original file before repeating this capture.')
      savedHeader = confirmed.note
    }
  }
  let catalog = await refreshNotebookLibrary()
  if (!catalog.pages[targetId] && journalDay && savedHeader) {
    catalog = await registerRecallDaily(catalog, journalDay, savedHeader, resource, zoneId)
  }
  const page = catalog.pages[targetId]
  if (!page || !sameNoteResource(page.resource, resource)) throw new Error('The card is in its original file. The Notebook entry still needs to be confirmed.')
  // The Note and catalog already confirmed the card. An auxiliary cleanup
  // failure must not replace that receipt with an apparent save failure.
  await persistRecallCardIntent(intent, true).catch(() => {})
  return { page, blockId, text }
}
