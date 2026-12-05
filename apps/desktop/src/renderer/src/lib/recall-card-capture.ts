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
  // The event belongs to the original submission, even if the file was
  // subsequently removed or its path was reused by a different Note.
  const checkingEdit = intent.phase === 'checking' && noteId && intent.writeAttempt
  if (checkingEdit) {
    const { result: history } = await api.files.historyPublic({ ...scope, expectedResource: mapping, noteId, eventId: checkingEdit })
    const receipt = history.status === 'read' ? history.entries.find(entry => entry.eventId === checkingEdit) : undefined
    if (receipt?.status === 'not-applied') {
      await persistRecallCardIntent(intent, true)
      throw new Error('上次收藏未写入笔记。阅读点已保留，可以重新收藏。')
    }
    if (receipt?.status !== 'committed') throw new Error('原笔记的写入结果尚未确认，请稍后再检查。')
  }
  const original = result.status === 'read' ? readNoteDocument(result.document.content) : null
  if (checkingEdit && (result.status === 'deleted' || original?.status === 'valid' && original.note.noteId !== noteId)) {
    await persistRecallCardIntent(intent, true)
    throw new Error('上次收藏已写入，但原笔记已被移走或替换。请在笔记库中查看原件。')
  }
  if (original?.status === 'invalid' || original?.status === 'valid' && noteId && original.note.noteId !== noteId) throw new Error('The original Note identity or contents could not be confirmed.')
  if (result.status !== 'read' && (result.status !== 'deleted' || noteId || !journalDay || !allowCreate)) {
    throw new Error(result.status === 'error' || result.status === 'unknown' ? result.message : 'The original Note cannot be read for this save.')
  }
  if (original?.status === 'valid' && journalDay && noteJournalDay(original.note) !== journalDay) throw new Error('This file does not confirm the original journal day. Choose its exact Note separately.')
  const key = recallIntentKey(intent.card)
  const origins = original?.status === 'valid' ? recallCardBlocks(original.note.content) : []
  const matches = origins.filter(item => recallIntentKey(item.card) === key)
  if (matches.length > 1) throw new Error('This Note contains several cards from the same Reading Point. Open their original blocks before saving another.')
  const [existing] = matches
  if (existing && (recallCardHref(existing.card) !== recallCardHref(intent.card))) {
    throw new Error('The destination already contains this card identity with different content. Its existing card is kept.')
  }
  if (intent.phase === 'checking' && existing?.blockId !== intent.operationId) {
    if (checkingEdit) {
      await persistRecallCardIntent(intent, true)
      throw new Error('上次收藏已写入，但原卡片已被修改或移除。请查看笔记历史。')
    }
    throw new Error('尚未在原笔记中确认这张卡片。请稍后再检查。')
  }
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
      throw new Error('本机未能确认收藏请求。阅读点已保留，笔记尚未写入，请稍后重试。', { cause: error })
    }
    const query = { ...scope, expectedResource: mapping }
    const saved = result.status === 'read'
      ? await api.files.writePublic({ ...query, content, baseContent: result.document.content, expectedRevision: result.document.revision, operationId: intent.writeAttempt! })
      : await api.files.createPublic({ ...query, content, expectedRevision: null })
    // These exact Note writer diagnostics precede journal preparation and
    // file IO. Never infer non-delivery from a timeout or an empty history.
    if (saved.result.status === 'unknown' && saved.resource && sameNoteResource(saved.resource, resource) &&
        (result.status === 'deleted' && saved.result.code === 'NOTEBOOK_JOURNAL_UNCONFIRMED' && !saved.result.noteHistory ||
          result.status === 'read' && saved.result.noteHistory?.status === 'unconfirmed' && saved.result.noteHistory.eventId === intent.writeAttempt &&
          (saved.result.code === 'NOTE_BASELINE_UNAVAILABLE' || saved.result.code === 'NOTE_MERGE_UNAVAILABLE'))) {
      await persistRecallCardIntent(intent, true)
      throw new Error('暂时无法核对目标笔记，尚未写入。阅读点已保留，请稍后重试。')
    }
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
    // The writer can merge edits and rewrite block metadata. Confirm the
    // resulting document, never the proposed bytes or a later revision.
    let canonical = saved.result.content
    if (canonical === undefined) {
      const observed = await api.files.readPublic(scope)
      if (!observed.resource || !sameNoteResource(observed.resource, resource) || observed.result.status !== 'read' ||
          observed.result.document.revision !== saved.result.revision) throw new Error('尚未读到这次写入的笔记版本，请检查上次保存。')
      canonical = observed.result.document.content
    }
    const confirmed = readNoteDocument(canonical)
    if (confirmed.status !== 'valid' || confirmed.note.noteId !== targetId || journalDay && noteJournalDay(confirmed.note) !== journalDay)
      throw new Error('写入回执与原笔记或日记日期不一致，请检查上次保存。')
    const captured = recallCardBlocks(confirmed.note.content).filter(entry => recallIntentKey(entry.card) === key)
    if (captured.length !== 1 || captured[0]!.blockId !== blockId || recallCardHref(captured[0]!.card) !== href)
      throw new Error('写入后的笔记未能确认唯一的原卡片，请检查上次保存。')
    if (!captured[0]!.body?.length) text = 'link-only'
    savedHeader = confirmed.note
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
