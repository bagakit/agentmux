import type { editor, IRange } from 'monaco-editor'
import { noteCardAddresses, readNoteDocument, type inspectNoteCardSource } from '@agentmux/client-ui/note/note-document'
import '../styles/recall-source-markers.css'

const markerOwner = 'agentmux.recall-card'

/** Mark the active Source model with the same boundaries as the Note reader. */
export function attachRecallSourceMarkers(editor: editor.IStandaloneCodeEditor, monaco: Pick<typeof import('monaco-editor'), 'editor' | 'MarkerSeverity'>,
  original: () => string | undefined, visible: () => boolean) {
  const activeModel = editor.getModel()
  if (!activeModel) return null
  const model = activeModel
  const highlights = editor.createDecorationsCollection()
  let timer: ReturnType<typeof setTimeout> | undefined
  let baseline: string | undefined
  let saved: ReturnType<typeof noteCardAddresses> | undefined

  function range(start: number, end: number): IRange {
    const first = model.getPositionAt(start), last = model.getPositionAt(end)
    return { startLineNumber: first.lineNumber, startColumn: first.column, endLineNumber: last.lineNumber, endColumn: last.column }
  }

  function draw() {
    if (model.isDisposed()) return
    const source = model.getValue()
    const base = original()
    let cardSource: ReturnType<typeof inspectNoteCardSource> = { bodyOffset: 0, cards: [], issues: [] }
    const read = readNoteDocument(source, { locateSource: true, onCardSource: original => { cardSource = original } })
    const { bodyOffset, cards, issues } = cardSource
    const markers = issues.filter(issue => read.status !== 'invalid' || issue.start !== read.sourceRange?.start || issue.end !== read.sourceRange?.end)
      .map(issue => ({ ...range(issue.start, issue.end), message: issue.message }))
    if (base !== baseline) {
      baseline = base
      saved = base?.includes(':::card{#') ? noteCardAddresses(base) : null
    }
    if (read.status === 'valid' && !issues.length && saved?.cards.size && baseline !== source) {
      const draft = noteCardAddresses(read.note)
      if (draft?.noteId === saved.noteId) {
        const openings = new Map(cards.map(card => [card.id, card.opening]))
        for (const [cardId, children] of saved.cards) {
          const opening = openings.get(cardId)
          if (!draft.addresses.has(cardId)) {
            markers.push({ ...range(bodyOffset, bodyOffset + 1), message: `This edit removes the saved Recall card address #${cardId}.` })
          } else if (opening) {
            const removed = children.filter(id => !draft.addresses.has(id))
            if (removed.length) {
              const list = removed.slice(0, 4).map(id => '#' + id).join(', ') + (removed.length > 4 ? ` and ${removed.length - 4} more` : '')
              markers.push({ ...range(opening.start, opening.end), message: `This edit removes saved block addresses from the Note: ${list}.` })
            }
          }
        }
      }
    }
    highlights.set(cards.flatMap(card => [card.opening, card.closing].map(marker => ({
      range: range(marker.start, marker.end),
      options: { inlineClassName: 'recall-source-boundary', linesDecorationsClassName: 'recall-source-edge' }
    }))))
    const diagnostics: editor.IMarkerData[] = markers.map(marker => ({
      ...marker, severity: monaco.MarkerSeverity.Warning, source: 'Recall card'
    }))
    if (read.status === 'invalid' && (read.sourceRange || !issues.length)) {
      diagnostics.push({ ...range(read.sourceRange?.start ?? 0, read.sourceRange?.end ?? Math.min(source.length, 1)),
        message: read.sourceRange ? read.message : `Document-wide issue. ${read.message}`, severity: monaco.MarkerSeverity.Error, source: 'Recall Markdown' })
    }
    monaco.editor.setModelMarkers(model, markerOwner, diagnostics)
  }

  function clear() {
    clearTimeout(timer)
    if (!model.isDisposed()) monaco.editor.setModelMarkers(model, markerOwner, [])
    highlights.clear()
  }

  function refresh() {
    clearTimeout(timer)
    if (visible()) timer = setTimeout(draw, 160)
    else clear()
  }

  const change = model.onDidChangeContent(refresh)
  refresh()
  return { refresh, dispose() { change.dispose(); clear() } }
}
