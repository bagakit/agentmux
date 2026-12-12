import { isObjectId } from './object-id.js'

/** A personal destination preference. It does not grant access to any Topic or page. */
export const SURVEY_SITE_NOTES_KEY = 'browser.surveySiteNotes'

export function isSurveySiteNotesPreference(value: unknown): value is string {
  return value === 'off' || value === 'personal' || isObjectId(value)
}
