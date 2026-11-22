/** Note format metadata; importing it never loads a parser. */
export const NOTE_MARKDOWN_SCHEMA = 'agentmux.note.md.v1'
export const NOTE_FILE_EXTENSION = '.recall.md'
export const LEGACY_NOTE_FILE_EXTENSION = '.note.md'

export function isNoteMarkdownPath(path: string | undefined): boolean {
  const lower = path?.toLowerCase()
  return !!lower && (lower.endsWith(NOTE_FILE_EXTENSION) || lower.endsWith(LEGACY_NOTE_FILE_EXTENSION))
}

export function isNoteJournalDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false
  const day = new Date(value + 'T00:00:00Z')
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value
}

/** Older Daily files recorded their original journal day in the persisted Note ID. */
export function noteJournalDay(note: { noteId: string; journalDay?: string }): string | undefined {
  if (note.journalDay !== undefined) return note.journalDay
  const oldDay = note.noteId.startsWith('daily-') ? note.noteId.slice('daily-'.length) : undefined
  return isNoteJournalDay(oldDay) ? oldDay : undefined
}
