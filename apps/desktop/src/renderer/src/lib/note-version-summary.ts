import type { NoteHistoryEntry } from '@agentmux/core/note-history'
import { clampStep } from '@agentmux/client-ui/activity-step-summary'
import { noteContentSchema } from '@agentmux/client-ui/note/note-content-schema'
import { readNoteDocument } from '@agentmux/client-ui/note/note-document'
import { noteSemanticText } from '@agentmux/client-ui/note/note-wikilinks'

type Change = { label: string; before?: string; after?: string }
export type NoteVersionSummary = { headline: string; changes: Change[] }
type Version = Partial<Pick<NoteHistoryEntry, 'status' | 'operation'>> & { noteId: string; beforeContent: string | null; content: string | null }
type Passage = { text: string; id: string | null }

// Bound synchronous Markdown parsing on the renderer. This optional excerpt
// has no bearing on the original diff, saved bytes or history actions.
const summaryUnits = 32 * 1024
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const words = new Intl.Segmenter('zh', { granularity: 'word' })

function readable(source: string, noteId: string) {
  try {
    const read = readNoteDocument(source)
    if (read.status !== 'valid' || read.note.noteId !== noteId) return null
    const blocks: Passage[] = []
    noteContentSchema.nodeFromJSON(read.note.content).descendants(node => {
      if (!node.isTextblock && node.type.name !== 'noteMathBlock') return
      const text = noteSemanticText(node).replace(/\s+/gu, ' ').trim()
      if (text) blocks.push({ text, id: node.attrs.blockId ?? null })
      return false
    })
    return { title: read.note.title ?? '', blocks }
  } catch {
    // An unavailable text projection must leave the original diff accessible.
    return null
  }
}

// Keep the actual difference in view even when the paragraph starts far earlier.
function excerpt(text: string, offset: number, limit: number) {
  if (text.length <= limit) return text
  const left = Math.max(0, Math.min(offset - Math.floor(limit / 3), text.length - limit + 1))
  const start = graphemes.segment(text).containing(left)!.index
  return start ? '…' + clampStep(text.slice(start), 'head', limit - 1) : clampStep(text, 'head', limit)
}

function changedWords(text: string, start: number, stop: number) {
  // A single character often loses its meaning without the rest of its
  // word. If the dictionary splits it, keep an adjacent character for context.
  if (/^\p{Script=Han}$/u.test(text.slice(start, stop))) {
    const tokens = words.segment(text)
    const word = tokens.containing(start)!
    if (word.index < start || word.index + word.segment.length > stop) return word.segment
    const next = tokens.containing(stop), previous = tokens.containing(start - 1)
    if (next?.isWordLike) return word.segment + next.segment
    if (previous?.isWordLike) return previous.segment + word.segment
  }
  // Keep numbers, dates and words intact, e.g. 15 → 17 instead of 5 → 7.
  for (const token of text.matchAll(/[\p{Script=Latin}\p{N}\p{M}]+(?:[-./,:][\p{Script=Latin}\p{N}\p{M}]+)*/gu)) {
    if (token.index >= stop) break
    const next = token.index + token[0].length
    if (next <= start) continue
    start = Math.min(start, token.index)
    stop = Math.max(stop, next)
  }
  // A shared code-unit prefix or suffix can end inside an emoji or combining mark.
  const segments = graphemes.segment(text)
  const first = segments.containing(start)!, last = segments.containing(stop - 1)!
  return text.slice(first.index, last.index + last.segment.length).trim()
}

function contrast(before: string, after: string, offset: number) {
  const shorter = Math.min(before.length, after.length)
  let end = 0
  while (end < shorter - offset && before.at(-end - 1) === after.at(-end - 1)) end++
  if (offset + end === shorter) {
    // An insertion or deletion can share letters with a neighbouring word.
    // Try both equivalent boundaries before falling back to the full context.
    const added = before.length < after.length, longer = added ? after : before
    const count = longer.length - shorter
    const isolated = (at: number) => {
      const fragment = longer.slice(at, at + count).trim()
      return fragment && changedWords(longer, at, at + count) === fragment ? fragment : ''
    }
    let fragment = isolated(offset)
    if (!fragment) {
      let start = offset
      while (start > 0 && longer[start - 1] === longer[start + count - 1]) start--
      if (start < offset) fragment = isolated(start)
    }
    if (fragment) return { kind: added ? 'added' : 'removed', detail: clampStep(fragment, 'head', 28) }
  } else {
    const from = changedWords(before, offset, before.length - end)
    const to = changedWords(after, offset, after.length - end)
    if (from && to) return replacement(clampStep(from, 'head', 28), clampStep(to, 'head', 28))
  }
  return replacement(excerpt(before, offset, 28), excerpt(after, offset, 28))
}

function replacement(left: string, right: string) {
  return { kind: 'changed', detail: left === right ? '' : left + ' → ' + right }
}

/** Compare one already verified event. This never compares against the current draft. */
export function summarizeNoteVersion({ noteId, beforeContent, content, status, operation }: Version): NoteVersionSummary {
  if ((beforeContent?.length ?? 0) + (content?.length ?? 0) > summaryUnits) {
    return { headline: 'Version too large for a text summary', changes: [] }
  }
  const before = beforeContent === null ? null : readable(beforeContent, noteId)
  const after = content === null ? null : readable(content, noteId)
  if ((!before && beforeContent !== null) || (!after && content !== null) || (!before && !after)) {
    return { headline: 'Text comparison unavailable', changes: [] }
  }
  if (beforeContent === content) return { headline: 'Identical file contents', changes: [] }

  const initial = status === 'committed' && operation === 'edit' ? 'New note' : 'No prior text available'
  const changes: Change[] = []
  let headline = ''
  function add(label: string, from: string, to: string, paired = true) {
    if (from === to || changes.length >= 2) return
    let offset = 0
    while (offset < from.length && from[offset] === to[offset]) offset++
    const change = { label, ...(from ? { before: excerpt(from, offset, 92) } : {}), ...(to ? { after: excerpt(to, offset, 92) } : {}) }
    if (change.before !== change.after) changes.push(change)
    if (!headline) {
      const { kind: edit, detail } = paired ? contrast(from, to, offset) : { kind: 'changed', detail: excerpt(to, offset, 28) }
      const kind = !before ? initial : !after ? 'Note removal' : label + ' ' + edit
      headline = detail ? kind + ' · ' + detail : kind
    }
  }
  add('Title', before?.title ?? '', after?.title ?? '')
  const left = before?.blocks ?? [], right = after?.blocks ?? []
  let start = 0, endLeft = left.length, endRight = right.length
  while (start < endLeft && left[start]!.text === right[start]?.text) start++
  while (endLeft > start && endRight > start && left[endLeft - 1]!.text === right[endRight - 1]!.text) { endLeft--; endRight-- }
  // Use excerpts at the edges of the changed passage. Only contrast specific
  // words for an aligned block or a single unanchored paragraph on each side.
  const first = start < endLeft ? left[start] : undefined, second = start < endRight ? right[start] : undefined
  const paired = !first || !second || first.id === second.id && (first.id !== null || endLeft === start + 1 && endRight === start + 1)
  add('Text', first?.text ?? '', second?.text ?? '', paired)
  if (endLeft - start !== 1 && endRight - start !== 1) {
    add('Text', endLeft > start ? left[endLeft - 1]!.text : '', endRight > start ? right[endRight - 1]!.text : '')
  }
  return { headline: headline || (!before ? initial : !after ? 'Note removal' : 'Source changed without a readable text difference'), changes }
}
