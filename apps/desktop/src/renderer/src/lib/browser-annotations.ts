import type {
  BrowserAnnotationMarker,
  BrowserElementSelection
} from '../../../shared/contracts'
import { formatAmuxSharing } from '@agentmux/core/sharing'

export const BROWSER_ANNOTATION_NOTE_MAX_LENGTH = 1_000
export const BROWSER_CONTEXT_MAX_LENGTH = 12_000

export type BrowserAnnotation = {
  id: string
  workspaceId: string
  browserId: string
  navigationId: string
  selection: BrowserElementSelection
  note: string
}

function line(label: string, value: string): string[] {
  return value ? [`${label}: ${value}`] : []
}

export function normalizeBrowserAnnotationNote(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, BROWSER_ANNOTATION_NOTE_MAX_LENGTH)
}

function elementContext(selection: BrowserElementSelection, note: string, heading = '') {
  const summary = [
    heading,
    ...line('Annotation', normalizeBrowserAnnotationNote(note)),
    ...line('URL', selection.pageUrl),
    ...line('Element', `<${selection.tagName}>${selection.role ? ` role=${selection.role}` : ''}`)
  ].filter(Boolean).join('\n')
  const details = [
    ...line('Page', selection.pageTitle),
    ...line('Accessible name', selection.accessibleName),
    ...line('Selector', selection.selector),
    ...line('Text', selection.text),
    ...line('Nearby text', selection.nearbyText.join(' | ')),
    ...line('Attributes', Object.entries(selection.attributes).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(' ')),
    ...line('HTML', selection.html)
  ]
  return { summary, details: details.length ? '\n' + details.join('\n') : '' }
}

function shareBrowserContext(sections: ReturnType<typeof elementContext>[]): string {
  const budget = BROWSER_CONTEXT_MAX_LENGTH - formatAmuxSharing('Browser', '').length
  const summaries = sections.reduce((used, section, index) => used + section.summary.length + (index ? 2 : 0), 0)
  const length = sections.reduce((used, section) => used + section.details.length, summaries)
  // Reserve the person's notes and their sources before allocating space to the page's DOM.
  const warning = length > budget ? '\n[Browser context truncated. Some details or annotations were omitted.]' : ''
  let available = budget - warning.length - summaries
  const body = sections.map(({ summary, details }) => {
    const take = Math.max(0, Math.min(available, details.length))
    available -= take
    return summary + details.slice(0, take).replace(/[\uD800-\uDBFF]$/u, '')
  }).join('\n\n')
  return formatAmuxSharing('Browser', body.slice(0, budget - warning.length).replace(/[\uD800-\uDBFF]$/u, '') + warning)
}

export function formatBrowserElementContext(selection: BrowserElementSelection, note = '', stale = false): string {
  return shareBrowserContext([elementContext(selection, note, stale ? 'Selection from a previous page' : '')])
}

export function browserAnnotationDisplayNumbers(annotations: readonly BrowserAnnotation[]): number[] {
  const counts = new Map<string, number>()
  return annotations.map(({ browserId, navigationId }) => {
    const key = JSON.stringify([browserId, navigationId])
    const index = (counts.get(key) ?? 0) + 1
    counts.set(key, index)
    return index
  })
}

export function formatBrowserAnnotationsContext(annotations: readonly BrowserAnnotation[]): string {
  const numbers = browserAnnotationDisplayNumbers(annotations)
  return shareBrowserContext(annotations.map((annotation, index) =>
    elementContext(annotation.selection, annotation.note, `## Element ${numbers[index]}`)))
}

export function browserAnnotationMarkers(
  annotations: readonly BrowserAnnotation[]
): BrowserAnnotationMarker[] {
  return annotations.slice(0, 50).map((annotation, index) => ({
    id: annotation.id,
    index,
    rectViewport: annotation.selection.rectViewport,
    rectPage: annotation.selection.rectPage,
    isFixed: annotation.selection.isFixed
  }))
}
