import { readNoteMarkdownHeader } from '@agentmux/core/note-format'
import type { NoteCorpusHit } from '@agentmux/core'
import { parseFileReadResult, type FileReadParams } from '@agentmux/core/files'
import type { NotebookPage } from '@agentmux/core/notebook-catalog'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { deriveNoteCorpus } from '@agentmux/client-ui/note/note-corpus'
import { useAppStore } from '../store'
import { api } from './api'
import { noteResourceReadParams } from './note-history-target'
import { sameNoteResource } from './notebook-library'
import { scratchTopicsForConfig } from './scratch-topic-snapshots'
import { spatialCatalog } from './space-agent-control'

export const RECALL_SEARCH_PAGE_BATCH = 12
export const RECALL_SEARCH_FILE_BYTES = 128 * 1024
const matchesPerPage = 4

export type RecallSavedMatch = Pick<NoteCorpusHit, 'blockId' | 'excerpt' | 'match'> & { page: NotebookPage }

/** Search the confirmed file at its registered path. A missing file never triggers a relocation scan. */
export async function searchRecallSavedBatch(
  pages: readonly NotebookPage[], query: string, signal: AbortSignal
) {
  const state = useAppStore.getState()
  const topics = scratchTopicsForConfig(state.config, state.scratchTopicSnapshots) ?? []
  const catalog = spatialCatalog(state, topics)
  const hits: RecallSavedMatch[] = []
  let checked = 0, truncated = false
  let firstIssue: { title: string; message: string } | undefined
  const issue = (page: NotebookPage, message: string) => { firstIssue ??= { title: page.title, message } }
  for (const page of pages.slice(0, RECALL_SEARCH_PAGE_BATCH)) {
    signal.throwIfAborted()
    try {
      const params: FileReadParams = {
        ...noteResourceReadParams(state, topics, page.resource, page.workface, catalog),
        maxBytes: RECALL_SEARCH_FILE_BYTES
      }
      const receipt = parseFileReadResult(await api.files.readPublic(params), params)
      signal.throwIfAborted()
      if (receipt.result.status !== 'read') {
        issue(page, 'message' in receipt.result ? receipt.result.message : 'The registered file could not be read as text.')
        continue
      }
      if (!receipt.resource || !sameNoteResource(receipt.resource, page.resource) || receipt.result.document.path !== page.resource.path) {
        issue(page, 'The registered file location could not be confirmed.')
        continue
      }
      const { path, content, revision } = receipt.result.document
      const header = readNoteMarkdownHeader(content)
      if (header.status !== 'valid' || header.noteId !== page.noteId) {
        issue(page, 'The saved file could not confirm this Note identity.')
        continue
      }

      // Only this file's observed text is held during parsing. Keep excerpts and original
      // block addresses for the rendered results, without a second Note body or index.
      const derived = deriveNoteCorpus([{ resource: page.resource, document: { path, content, revision } }], true, query, matchesPerPage)
      const original = derived.pages[0]
      if (!original || derived.invalid.length) {
        issue(page, 'The original Markdown could not be parsed.')
        continue
      }
      checked += 1
      truncated ||= derived.search.truncated
      const blockIds = new Set(original.blocks.map(block => block.blockId))
      for (const { blockId, excerpt, match } of derived.search.hits) {
        hits.push({ page, excerpt, match, blockId: blockId && blockIds.has(blockId) ? blockId : null })
      }
    } catch (cause) {
      signal.throwIfAborted()
      issue(page, presentError(cause))
    }
  }
  return { hits, checked, truncated, firstIssue }
}
