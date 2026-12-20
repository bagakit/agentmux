import type { ReactNode } from 'react'
import { COMPOSER_PREFIX_KEYS, type ComposerInputConfig } from './composer-input-config.js'

export type ComposerSuggestionKind = typeof COMPOSER_PREFIX_KEYS[number] | 'keyword'
export type ComposerSuggestion = {
  text: string
  description: string
  group?: string
  id?: string
  label?: string
  searchText?: string
  insertText?: string
  /** Resolve a durable object link only after the user chooses this item. */
  resolveInsertText?: () => Promise<string>
  contextLabel?: string
  /** Navigation stays within the current completion range and never edits the draft. */
  navigate?: () => void
  related?: { label: string; open(): void }
  accessory?: ReactNode
  unavailableReason?: string
  icon?: ReactNode
  layout?: 'list'
  /** A directory continues the same query rather than terminating it with a space. */
  keepOpen?: boolean
}
export type ComposerCompletionQuery = { kind: ComposerSuggestionKind; query: string }
export type ComposerCaret = { before: string; after?: string; from: number; to: number; composing: boolean }
export type ComposerCompletionRange = ComposerCompletionQuery & { from: number; to: number; expected: string }

export function composerWordBefore(text: string, caret = text.length): string {
  let from = caret
  while (from > 0 && !/[\s\ufffc]/u.test(text[from - 1]!)) from--
  return text.slice(from, caret)
}

/** The configured explicit grammar takes priority over bare Prompt keyword expansion. */
export function hasExplicitComposerTrigger(text: string, caret: number, config: ComposerInputConfig): boolean {
  const word = composerWordBefore(text, caret)
  return COMPOSER_PREFIX_KEYS.some(key => {
    const prefix = config[key]
    return prefix != null && word.startsWith(prefix)
  })
}

/** Only the editor's current, collapsed selection can name a completion range. */
export function completionAtCaret(caret: ComposerCaret | null, config: ComposerInputConfig): ComposerCompletionRange | null {
  if (!caret || caret.composing || caret.from !== caret.to) return null
  const word = composerWordBefore(caret.before)
  // A shell conjunction is ordinary text, including a caret between the two characters.
  for (const kind of COMPOSER_PREFIX_KEYS) {
    const prefix = config[kind]
    if (prefix === '&' && (word.startsWith('&&') || (word === '&' && caret.after === '&'))) return null
    if (prefix && word.startsWith(prefix)) return { kind, query: word.slice(prefix.length), from: caret.from - word.length, to: caret.to, expected: word }
  }
  if (config.keywords && /^[A-Za-z0-9_-]{2,}$/u.test(word)) return { kind: 'keyword', query: word, from: caret.from - word.length, to: caret.to, expected: word }
  return null
}

export function matchingComposerSuggestions(source: readonly ComposerSuggestion[], range: ComposerCompletionQuery): ComposerSuggestion[] {
  const query = range.query.toLocaleLowerCase()
  return source.filter(item => {
    if (range.kind === 'keyword') return item.text.startsWith(range.query)
    if (range.kind === 'command') return [item.text, item.label, item.description, item.searchText].join(' ').toLocaleLowerCase().includes(query)
    return (item.searchText ?? `${item.text.replace(/^[/$@&]/u, '')} ${item.label ?? ''}`).toLocaleLowerCase().includes(query)
  })
}

export function groupComposerSuggestions(suggestions: readonly ComposerSuggestion[]): Map<string, ComposerSuggestion[]> {
  const groups = new Map<string, ComposerSuggestion[]>()
  for (const item of suggestions) {
    const group = item.group ?? ''
    const items = groups.get(group)
    if (items) items.push(item)
    else groups.set(group, [item])
  }
  return groups
}
