import { AgentMuxError } from './errors.js'
import { FOCUS_PAGE_MAX, focusContextReferenceKey, type AgentMuxFocusGroupPage, type AgentMuxFocusMember,
  type AgentMuxFocusReadParams, type AgentMuxFocusTaskReference } from './focus-control.js'
import { focusTaskReadInputs } from './focus-task-guidance.js'

/** Fold the original RPC pages into one observation. A read spans time, even on one source. */
export async function readFocusReference(task: AgentMuxFocusTaskReference,
  readPage: (params: AgentMuxFocusReadParams) => Promise<AgentMuxFocusGroupPage>) {
  const batches = focusTaskReadInputs(task)
  const items = new Map<string, AgentMuxFocusMember>()
  const issues = new Map<string, AgentMuxFocusGroupPage['issues'][number]>()
  const sources = new Map<string, AgentMuxFocusGroupPage['coverage']['sourceStatuses'][number]['status']>()
  const severity = { observed: 0, unconfirmed: 1, changed: 2, unavailable: 3 }
  let first: AgentMuxFocusGroupPage | undefined
  let status: AgentMuxFocusGroupPage['status'] = 'observed'
  let complete = true, pages = 0, finishedBatches = 0, readAt = 0
  let interruption: { code: string; message: string } | undefined
  const recordIssue = (issue: { code: string; message: string }) => { issues.set(JSON.stringify([issue.code, issue.message]), issue) }

  try {
    for (const batch of batches) {
      let cursor: string | null = null
      const cursors = new Set<string>()
      const startSize = items.size
      do {
        const page: AgentMuxFocusGroupPage = await readPage({ ...batch, limit: FOCUS_PAGE_MAX, ...(cursor === null ? {} : { cursor }) })
        first ??= page
        if (JSON.stringify(page.source) !== JSON.stringify(first.source)) {
          throw new AgentMuxError('The original Focus source changed during this read. Read the original reference again.', 'FOCUS_SOURCE_CHANGED')
        }
        pages++
        readAt = page.readAt
        if (severity[page.status] > severity[status]) status = page.status
        for (const issue of page.issues) recordIssue(issue)
        for (const { source, status: observed } of page.coverage.sourceStatuses) {
          if (severity[observed] >= severity[sources.get(source) ?? 'observed']) sources.set(source, observed)
          if (observed !== 'observed') complete = false
        }
        if (task.scope.kind !== 'selection' && page.coverage.total !== first.coverage.total) {
          complete = false
          recordIssue({ code: 'FOCUS_GROUP_SIZE_CHANGED', message: 'Group size changed between reads.' })
          if (severity[status] < severity.changed) status = 'changed'
        }
        for (const item of page.items) {
          const key = focusContextReferenceKey(item.reference)
          if (items.has(key)) throw new AgentMuxError('The source repeated a member between pages. Read the original reference again.', 'FOCUS_CONTINUATION_CHANGED')
          items.set(key, item)
          if (item.availability !== 'observed') complete = false
        }
        cursor = page.nextCursor
        const expected = batch.selection.kind === 'members' ? batch.selection.references.length : first.coverage.selected
        if (cursor !== null && (cursors.has(cursor) || !page.items.length || items.size - startSize >= expected)) {
          throw new AgentMuxError('The continuation did not advance within the original selection. Read the original reference again.', 'FOCUS_CONTINUATION_CHANGED')
        }
        if (cursor !== null) cursors.add(cursor)
        else {
          if (!page.coverage.complete) complete = false
          if (items.size - startSize !== expected) {
            complete = false
            recordIssue({ code: 'FOCUS_SELECTION_INCOMPLETE', message: 'The source returned fewer or more members than the original selection.' })
          }
        }
      } while (cursor !== null)
      finishedBatches++
    }
  } catch (error) {
    if (!first) throw error
    interruption = { code: error instanceof AgentMuxError ? error.code : 'FOCUS_READ_INTERRUPTED',
      message: error instanceof Error ? error.message : String(error) }
    status = interruption.code === 'FOCUS_SOURCE_CHANGED' || interruption.code === 'FOCUS_CONTINUATION_CHANGED' ? 'changed' : 'unavailable'
    recordIssue(interruption)
  }
  if (!complete && status === 'observed') status = 'unconfirmed'
  return { ok: !interruption, result: { ...task, source: first!.source, firstReadAt: first!.readAt, readAt, status,
    coverage: { complete: complete && status === 'observed' && !interruption, total: task.scope.kind === 'selection' && task.selection.kind === 'members' ? task.selection.references.length : first!.coverage.total,
      selected: task.selection.kind === 'members' ? task.selection.references.length : first!.coverage.selected,
      returned: items.size, pages, finishedBatches, batches: batches.length,
      sourceStatuses: Array.from(sources, ([source, status]) => ({ source, status })) },
    items: [...items.values()], issues: [...issues.values()] } }
}
