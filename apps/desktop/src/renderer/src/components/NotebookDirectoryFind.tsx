import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { TextInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { NotebookPage } from '@agentmux/core/notebook-catalog'
import { noteJournalDay } from '@agentmux/core/note-format-metadata'
import { isImeCompositionKeyDown, useImeEnterGestureOwnership } from '../lib/ime-composition-keyboard-event'
import { notebookDirectoryRows, notebookPageDirectory, notebookPathHints } from '../lib/notebook-page-tree'
import type { RecallSavedMatch } from '../lib/recall-saved-search'
import '../styles/recall-find.css'

const SearchIcon = semanticIconComponent('action.search')
const CloseIcon = semanticIconComponent('action.close')

export type NotebookSavedSearchScope = { name: string; pages: readonly NotebookPage[] }

type CheckedContents = {
  scope: NotebookSavedSearchScope
  query: string
  considered: number
  checked: number
  hits: RecallSavedMatch[]
  truncated: boolean
  checking: boolean
  issue?: boolean
  firstIssue?: { title: string; message: string } | undefined
}

export function useNotebookFind({ pages, notebookId, notebookName, archived, query, onQuery, onOpen, inDirectory = false, directoryUnconfirmed = false, savedScope, active = true }: {
  pages: readonly NotebookPage[]
  notebookId: string | null
  notebookName?: string | undefined
  archived: boolean
  query: string
  onQuery?: ((value: string) => void) | undefined
  onOpen(page: NotebookPage, blockId?: string): void
  inDirectory?: boolean
  directoryUnconfirmed?: boolean | undefined
  savedScope?: NotebookSavedSearchScope | undefined
  active?: boolean | undefined
}) {
  const id = useId(), field = useRef<HTMLInputElement>(null)
  const directory = useMemo(() => notebookPageDirectory(pages, notebookId ?? '', archived), [pages, notebookId, archived])
  const term = query.trim()
  const rows = useMemo(() => notebookDirectoryRows(directory, term), [directory, term])
  const matches = useMemo(() => rows.filter(row => row.match), [rows])
  const currentScope = useMemo(() => ({
    name: archived ? `archived pages in ${notebookName}` : notebookName ?? 'this Notebook',
    pages: directory.members
  }), [directory, notebookName, archived])
  const [selection, setSelection] = useState<{ term: string; choiceId: string }>()
  const [checkedContents, setCheckedContents] = useState<CheckedContents>()
  const request = useRef<AbortController | null>(null)
  const precedingBatch = useRef<Promise<unknown> | null>(null)
  const ime = useImeEnterGestureOwnership()
  const content = active && checkedContents?.query === term &&
    (checkedContents.scope === currentScope || checkedContents.scope === savedScope) ? checkedContents : undefined
  const choices = useMemo(() => [
    ...(content?.hits ?? []).map((hit, index) => ({ id: `${id}-saved-${index}`, page: hit.page, blockId: hit.blockId ?? undefined })),
    ...matches.map(row => ({ id: `${id}-page-${row.page.noteId}`, page: row.page, blockId: undefined }))
  ], [matches, content?.hits, id])
  const selectedIndex = selection?.term === term ? choices.findIndex(choice => choice.id === selection.choiceId) : -1
  const selected = choices[selectedIndex < 0 ? 0 : selectedIndex]

  useEffect(() => {
    setCheckedContents(previous => {
      if (!previous || previous.query !== term ||
          (previous.scope !== currentScope && previous.scope !== savedScope)) return undefined
      return previous.checking ? { ...previous, checking: false, issue: true } : previous
    })
    setSelection(undefined)
    return () => {
      request.current?.abort()
      request.current = null
    }
  }, [currentScope, savedScope, term, active])
  useEffect(() => {
    if (selectedIndex >= 0 && selected) field.current?.ownerDocument.getElementById(selected.id)?.scrollIntoView?.({ block: 'nearest' })
  }, [selectedIndex, selected])

  function change(value: string) {
    onQuery?.(value)
    setSelection(undefined)
    if (value.trim() !== term) { request.current?.abort(); request.current = null; setCheckedContents(undefined) }
  }
  function clear() { change(''); field.current?.focus() }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (ime.ownsKeyDown(event) || ime.isComposing() || isImeCompositionKeyDown(event)) return
    if (event.key === 'Escape' && query) {
      event.preventDefault()
      event.stopPropagation()
      clear()
    }
    if (!term || !choices.length) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      const index = selectedIndex < 0 ? (step === 1 ? 0 : choices.length - 1) : (selectedIndex + step + choices.length) % choices.length
      setSelection({ term, choiceId: choices[index]!.id })
    } else if (event.key === 'Enter' && selected) {
      event.preventDefault()
      onOpen(selected.page, selected.blockId)
    }
  }

  async function search(scope: NotebookSavedSearchScope, more = false) {
    if (!term || !active || request.current) return
    const abort = new AbortController()
    request.current = abort
    if (!more) setSelection(undefined)
    const before: CheckedContents = more && content?.scope === scope ? content : {
      query: term, scope, considered: 0, checked: 0, hits: [], truncated: false, checking: false
    }
    setCheckedContents({ ...before, issue: false, checking: true })
    const previous = precedingBatch.current
    const pending = (async () => {
      // The Files transport can finish an already-issued read after Cancel. Only start the
      // next batch once that read settles, and skip queued work for any superseded query.
      await previous?.catch(() => {})
      abort.signal.throwIfAborted()
      const { RECALL_SEARCH_PAGE_BATCH, searchRecallSavedBatch } = await import('../lib/recall-saved-search')
      const batch = scope.pages.slice(before.considered, before.considered + RECALL_SEARCH_PAGE_BATCH)
      const result = await searchRecallSavedBatch(batch, term, abort.signal)
      return { ...result, considered: batch.length }
    })()
    precedingBatch.current = pending
    try {
      const result = await pending
      if (!abort.signal.aborted) setCheckedContents({
        ...before,
        considered: before.considered + result.considered,
        checked: before.checked + result.checked,
        hits: [...before.hits, ...result.hits],
        truncated: before.truncated || result.truncated,
        firstIssue: before.firstIssue ?? result.firstIssue,
        checking: false
      })
    } catch {
      if (!abort.signal.aborted) setCheckedContents({ ...before, issue: true, checking: false })
    } finally {
      if (request.current === abort) request.current = null
      if (precedingBatch.current === pending) precedingBatch.current = null
    }
  }

  const hitHints = useMemo(() => {
    const hitPages = new Map(content?.hits.map(({ page }) => [page.noteId, page]))
    return notebookPathHints([...hitPages.values()])
  }, [content?.hits])
  return { inDirectory, hitHints, directory, rows, matchCount: matches.length, directoryUnconfirmed, pageCount: directory.members.length, query, term, id, onOpen, onKeyDown,
    field, ime, change, clear, activeChoice: selectedIndex < 0 ? undefined : selected, content, currentScope, savedScope, search }
}

export type NotebookFind = ReturnType<typeof useNotebookFind>

export function NotebookFindField({ find, variant, notebookName }: {
  find: NotebookFind; variant: 'sidebar' | 'directory'; notebookName: string
}) {
  return <div className={`notebook-find notebook-find--${variant} recall-find-field`}>
    <SearchIcon size={14} aria-hidden="true" />
    <TextInput ref={find.field} type="text" aria-label={variant === 'sidebar' ? `Find pages in ${notebookName}` : 'Search notebook pages'}
      aria-describedby={`${find.id}-scope`} placeholder="Titles & web sources" value={find.query}
      onChange={event => find.change(event.target.value)} onKeyDown={find.onKeyDown} onKeyUp={find.ime.onKeyUp}
      onCompositionStart={() => find.ime.setComposing(true)} onCompositionEnd={() => find.ime.setComposing(false)} onBlur={find.ime.reset} />
    {find.query ? <button type="button" className="recall-find-clear" aria-label="Clear filter" onClick={find.clear}>
      <CloseIcon size={12} aria-hidden="true" />
    </button> : null}
  </div>
}

export function NotebookFindHighlight({ text, match }: { text: string; match?: { from: number; to: number } | undefined }) {
  return match ? <>{text.slice(0, match.from)}<mark className="recall-find-mark">{text.slice(match.from, match.to)}</mark>{text.slice(match.to)}</> : <>{text}</>
}

export function NotebookFindFeedback({ find, pageHints, results = true }: { find: NotebookFind; pageHints?: ReadonlyMap<string, string>; results?: boolean }) {
  const { id, term, matchCount, currentScope, savedScope, content, directoryUnconfirmed, search } = find
  const hints = find.hitHints
  const selected = find.activeChoice?.page
  const selectedHint = selected && (hints.get(selected.noteId) ?? pageHints?.get(selected.noteId))
  if (!term) return <span id={`${id}-scope`} className="recall-find-scope-description">Page titles and web sources in {currentScope.name}.</span>
  let metadata = matchCount === 0 ? 'No titles or web sources match.' : `${matchCount} ${matchCount === 1 ? 'matching page' : 'matching pages'} by title or web source.`
  if (directoryUnconfirmed) metadata = matchCount === 0 ? 'Title and source coverage is unconfirmed.' : `${matchCount} known ${matchCount === 1 ? 'match' : 'matches'}. Directory coverage is unconfirmed.`
  if (!results && content) {
    const summary = content.checking ? 'Searching saved text…' : content.hits.length
      ? `${content.hits.length} saved text ${content.hits.length === 1 ? 'match' : 'matches'}.`
      : content.issue || content.checked < content.scope.pages.length ? 'Saved text search incomplete.' : 'No saved text matches.'
    metadata = !matchCount && !directoryUnconfirmed ? summary : metadata + ' ' + summary
  }
  return <div className="recall-find-feedback" onKeyDown={event => {
    if (event.key === 'Escape' && !isImeCompositionKeyDown(event)) {
      event.preventDefault()
      event.stopPropagation()
      find.clear()
    }
  }}>
    <p id={`${id}-scope`} className="recall-find-status" role="status">{metadata}</p>
    <div className="recall-find-actions">
      {content?.scope !== currentScope && currentScope.pages.length ? <button type="button" className="note-text-button"
        onClick={() => void search(currentScope)} aria-label={`Search saved contents in ${currentScope.name}`}>Search saved contents</button> : null}
      {savedScope && content?.scope !== savedScope && savedScope.pages.length ? <button type="button" className="note-text-button"
        onClick={() => void search(savedScope)}>Search Daily in {savedScope.name}</button> : null}
    </div>
    {results ? <NotebookSavedResults find={find} /> : null}
    {selected ? <span className="recall-find-scope-description" role="status">{selected.title}{selectedHint && ` · ${selectedHint}`}</span> : null}
  </div>
}

export function NotebookSavedResults({ find }: { find: NotebookFind }) {
  const { id, content, savedScope, search, hitHints: hints } = find
  if (!content) return null
  const missing = content.considered - content.checked
  const remaining = content.scope.pages.length - content.considered
  const searchedScope = content.scope === savedScope ? `Daily in ${savedScope?.name}` : content.scope.name
  return <div className="recall-find-saved">
    {content.hits.length > 0 && <h3>Saved text <span>{content.hits.length} {content.hits.length === 1 ? 'match' : 'matches'}</span></h3>}
    <p className="recall-find-status" role="status">
      {content.checking ? `Searching saved contents in ${searchedScope}…` :
        `Read ${content.checked} of ${content.scope.pages.length} saved pages in ${searchedScope}.`}
      {missing ? ` ${missing} could not be checked.` : ''}
      {content.issue ? ' The next batch could not be checked.' : ''}
      {content.truncated ? ' Some pages contain more matches.' : ''}
      {!content.checking && !content.issue && !content.hits.length && content.checked > 0 ? ' No matches in the pages read.' : ''}
    </p>
    {content.firstIssue ? <details className="recall-find-status"><summary>Read details</summary>
      <p>{content.firstIssue.title} · {content.firstIssue.message}</p>
    </details> : null}
    {content.hits.length ? <ul className="recall-find-saved-list" aria-label="Saved content matches">
      {content.hits.map(({ page, blockId, excerpt, match }, index) => {
        const resultId = `${id}-saved-${index}`
        const day = noteJournalDay(page)
        const date = day ? (page.title.includes(day) ? '' : ` · ${day}`) :
          ` · Updated ${new Date(page.updatedAt).toLocaleDateString()}`
        return <li key={resultId}><button type="button" id={resultId} className="recall-find-saved-result" data-note-id={page.noteId} data-hit-index={index}
          data-find-active={find.activeChoice?.id === resultId} onClick={() => find.onOpen(page, blockId ?? undefined)}>
          <span><NotebookFindHighlight text={excerpt} match={match} /></span>
          <small>{page.title}{date}
            {blockId ? '' : ' · Opens page'}</small>
          {hints.has(page.noteId) && <small className="recall-find-path" title={hints.get(page.noteId)}>{hints.get(page.noteId)}</small>}
        </button></li>
      })}
    </ul> : null}
    {!content.checking && remaining > 0 ? <button type="button" className="note-text-button"
      onClick={() => void search(content.scope, true)}>{content.issue ? 'Retry batch' : 'Search more pages'}</button> : null}
    {!content.checking && remaining === 0 && missing > 0 ? <button type="button" className="note-text-button"
      onClick={() => void search(content.scope)}>Search again</button> : null}
  </div>
}
