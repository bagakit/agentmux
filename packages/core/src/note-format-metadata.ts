/** Note format metadata; importing it never loads a parser. */
export const NOTE_MARKDOWN_SCHEMA = 'agentmux.note.md.v1'
export const NOTE_FILE_EXTENSION = '.recall.md'
export const LEGACY_NOTE_FILE_EXTENSION = '.note.md'
export const NOTE_STORAGE_BACKUP_DIRECTORY = '.agentmux-note-backups'
const noteDeletionClaim = /^\.agentmux-reclaim-[a-f0-9]{64}\.note\.md$/u

function noteMarkdownExtension(path: string) {
  const lower = path.toLowerCase()
  if (lower.endsWith(NOTE_FILE_EXTENSION)) return NOTE_FILE_EXTENSION
  if (lower.endsWith(LEGACY_NOTE_FILE_EXTENSION)) return LEGACY_NOTE_FILE_EXTENSION
}

export function isNoteMarkdownPath(path: string | undefined): boolean {
  return path != null && noteMarkdownExtension(path) !== undefined
}

/** Recovery copies keep their exact Files addresses outside the active corpus. */
export function isNoteRecoveryPath(path: string): boolean {
  return path.includes('.agentmux-') && path.split('/').some(part => part === NOTE_STORAGE_BACKUP_DIRECTORY || noteDeletionClaim.test(part))
}

export function isDiscoverableNotePath(path: string): boolean {
  return isNoteMarkdownPath(path) && !isNoteRecoveryPath(path)
}

export function noteMarkdownStem(fileName: string): string {
  const extension = noteMarkdownExtension(fileName)
  return extension ? fileName.slice(0, -extension.length) : fileName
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
