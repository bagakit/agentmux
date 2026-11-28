import { resolveFocusMapPreferences, type FocusMapPreferences } from './focus-map-preferences'
import type { FocusProjectPreference } from './focus-project-preferences'
import type { FocusZonePresentation } from './focus-zone-presentation'

import { resolveFocusRecentActivityHours, type FocusRecentActivityHours } from '@agentmux/client-ui/focus-order'
export { FOCUS_RECENT_ACTIVITY_HOURS, DEFAULT_FOCUS_RECENT_ACTIVITY_HOURS, resolveFocusRecentActivityHours, type FocusRecentActivityHours } from '@agentmux/client-ui/focus-order'
export const FOCUS_ADDRESSING_VIEWS = ['list', 'cards', 'map'] as const
export type FocusAddressingView = typeof FOCUS_ADDRESSING_VIEWS[number]
export function resolveFocusDefaultView(value: unknown): FocusAddressingView {
  return value === 'list' || value === 'map' ? value : 'cards'
}

export type FocusPreferences = { defaultView?: FocusAddressingView; recentActivityHours: FocusRecentActivityHours; topicPresentation?: FocusTopicPresentation; defaultAgentPinMode?: FocusAgentPinMode; zonePresentations?: readonly FocusZonePresentation[]; linkDestination?: FocusLinkDestination; replyLines?: FocusReplyLines; previewTrigger?: FocusPreviewTrigger; recentInputs?: FocusRecentInputs; mapMotion?: FocusMapMotion; map?: FocusMapPreferences; projects?: readonly FocusProjectPreference[]; selectionFillPercent?: number; selectionBorderPercent?: number; selectionAccent?: FocusSelectionAccent }
/** Minimum project visibility guarantee, independent of a shorter sorting preference. */
export const FOCUS_RECENT_PROJECT_HOURS = 48

export const FOCUS_TOPIC_PRESENTATIONS = ['cards', 'sections'] as const
export type FocusTopicPresentation = typeof FOCUS_TOPIC_PRESENTATIONS[number]
export function resolveFocusTopicPresentation(value: unknown): FocusTopicPresentation {
  return value === 'cards' ? 'cards' : 'sections'
}

export const FOCUS_AGENT_PIN_MODES = ['both', 'pinned-only'] as const
export type FocusAgentPinMode = typeof FOCUS_AGENT_PIN_MODES[number]
export function resolveFocusAgentPinMode(value: unknown): FocusAgentPinMode {
  return value === 'pinned-only' ? 'pinned-only' : 'both'
}

export const FOCUS_LINK_DESTINATIONS = ['region', 'tab'] as const
export type FocusLinkDestination = typeof FOCUS_LINK_DESTINATIONS[number]
export const DEFAULT_FOCUS_LINK_DESTINATION: FocusLinkDestination = 'region'
export function resolveFocusLinkDestination(value: unknown): FocusLinkDestination {
  return value === 'tab' ? 'tab' : DEFAULT_FOCUS_LINK_DESTINATION
}

export const FOCUS_REPLY_LINES = [1, 2, 3] as const
export type FocusReplyLines = typeof FOCUS_REPLY_LINES[number]
export function resolveFocusReplyLines(value: unknown): FocusReplyLines {
  return FOCUS_REPLY_LINES.includes(value as FocusReplyLines) ? value as FocusReplyLines : 2
}
export const FOCUS_PREVIEW_TRIGGERS = ['quick', 'deliberate', 'keyboard'] as const
export type FocusPreviewTrigger = typeof FOCUS_PREVIEW_TRIGGERS[number]
export function resolveFocusPreviewTrigger(value: unknown): FocusPreviewTrigger {
  return FOCUS_PREVIEW_TRIGGERS.includes(value as FocusPreviewTrigger) ? value as FocusPreviewTrigger : 'quick'
}
/** One intent policy shared by actual Agent cards and their settings example. */
export function focusPreviewDelay(value: FocusPreviewTrigger): number | null {
  return value === 'keyboard' ? null : value === 'deliberate' ? 600 : 180
}
export const FOCUS_RECENT_INPUTS = [3, 6, 10] as const
export type FocusRecentInputs = typeof FOCUS_RECENT_INPUTS[number]
export function resolveFocusRecentInputs(value: unknown): FocusRecentInputs {
  return FOCUS_RECENT_INPUTS.includes(value as FocusRecentInputs) ? value as FocusRecentInputs : 6
}
export const FOCUS_MAP_MOTION = ['system', 'on', 'off'] as const
export type FocusMapMotion = typeof FOCUS_MAP_MOTION[number]
export function resolveFocusMapMotion(value: unknown): FocusMapMotion {
  return FOCUS_MAP_MOTION.includes(value as FocusMapMotion) ? value as FocusMapMotion : 'system'
}
export const FOCUS_SELECTION_FILL_PERCENT = { min: 0, max: 30, default: 20 } as const
export const FOCUS_SELECTION_BORDER_PERCENT = { min: 0, max: 100, default: 35 } as const
export const FOCUS_SELECTION_ACCENTS = ['neutral', 'accent', 'blue', 'purple'] as const
export type FocusSelectionAccent = typeof FOCUS_SELECTION_ACCENTS[number]
export const DEFAULT_FOCUS_SELECTION_ACCENT: FocusSelectionAccent = 'neutral'
function resolveSelectionPercent(value: unknown, range: { min: number; max: number; default: number }): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= range.min && value <= range.max ? value : range.default
}
export function resolveFocusSelectionFillPercent(value: unknown): number { return resolveSelectionPercent(value, FOCUS_SELECTION_FILL_PERCENT) }
export function resolveFocusSelectionBorderPercent(value: unknown): number { return resolveSelectionPercent(value, FOCUS_SELECTION_BORDER_PERCENT) }
export function resolveFocusSelectionAccent(value: unknown): FocusSelectionAccent {
  return FOCUS_SELECTION_ACCENTS.includes(value as FocusSelectionAccent) ? value as FocusSelectionAccent : DEFAULT_FOCUS_SELECTION_ACCENT
}
/** General Focus choices do not own personal project notes, pin order or collapse intent. */
export function resolveFocusPreferences(value: FocusPreferences | undefined): Required<Omit<FocusPreferences, 'projects' | 'zonePresentations'>> {
  return { defaultView: resolveFocusDefaultView(value?.defaultView), recentActivityHours: resolveFocusRecentActivityHours(value?.recentActivityHours), topicPresentation: resolveFocusTopicPresentation(value?.topicPresentation), linkDestination: resolveFocusLinkDestination(value?.linkDestination),
    defaultAgentPinMode: resolveFocusAgentPinMode(value?.defaultAgentPinMode), replyLines: resolveFocusReplyLines(value?.replyLines), previewTrigger: resolveFocusPreviewTrigger(value?.previewTrigger), recentInputs: resolveFocusRecentInputs(value?.recentInputs), mapMotion: resolveFocusMapMotion(value?.mapMotion), map: resolveFocusMapPreferences(value?.map),
    selectionFillPercent: resolveFocusSelectionFillPercent(value?.selectionFillPercent), selectionBorderPercent: resolveFocusSelectionBorderPercent(value?.selectionBorderPercent), selectionAccent: resolveFocusSelectionAccent(value?.selectionAccent) }
}
