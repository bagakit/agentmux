export const NOTE_FONT_SIZE_MIN = 10
export const NOTE_FONT_SIZE_MAX = 24
export const NOTE_FONT_SIZE_DEFAULT = 13
export const NOTE_CONTENT_WIDTHS = ['standard', 'wide'] as const
export type NoteContentWidth = typeof NOTE_CONTENT_WIDTHS[number]

export type NoteRecoveryRoot = { libraryId: string; hostId: string; workspaceId: string; workspacePath: string }
export type NotesPreferences = { fontSize?: number; contentWidth?: NoteContentWidth; autoConfirmMoves?: boolean; recoveryRoots?: NoteRecoveryRoot[] }

export function resolveNotesPreferences(value: NotesPreferences | undefined): Required<NotesPreferences> {
  return { fontSize: value?.fontSize ?? NOTE_FONT_SIZE_DEFAULT, contentWidth: value?.contentWidth ?? 'standard',
    autoConfirmMoves: value?.autoConfirmMoves ?? false, recoveryRoots: value?.recoveryRoots ?? [] }
}

export function validNoteFontSize(value: number): boolean {
  return Number.isInteger(value) && value >= NOTE_FONT_SIZE_MIN && value <= NOTE_FONT_SIZE_MAX
}
