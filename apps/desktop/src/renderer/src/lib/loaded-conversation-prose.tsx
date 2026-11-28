import { conversationItemRef, type ConversationItemRef } from '@agentmux/core/conversation'
import { readableReadingBody } from '@agentmux/client-ui/reading-find'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { createContext, useRef, type ReactNode, type RefObject } from 'react'

export type LoadedProse = {
  reference: ConversationItemRef
  sourceKey: string
  preview: string
  characters: number
  position: number
  kind: 'Input' | 'Reply'
}

export type LoadedConversationProse = {
  hostId: string
  agentSessionId: string
  read(): LoadedProse[]
  locate(entry: LoadedProse): boolean
}

export const LoadedConversationProseContext = createContext<RefObject<LoadedConversationProse | null> | null>(null)

export function LoadedConversationProseScope({ children }: { children: ReactNode }) {
  const reader = useRef<LoadedConversationProse | null>(null)
  return <LoadedConversationProseContext.Provider value={reader}>{children}</LoadedConversationProseContext.Provider>
}

const proseLimit = 3
const previewLimit = 112
const longProse = 160
const speech = '.log-turn[data-conversation-item-ref]:not([data-process-content], [data-native-collaboration], [data-recorded-identity], [data-reference-evidence], [data-conversation-event-kind], [data-a2a-notification-id])'
const excluded = 'details, script, style, svg, input, textarea, select, summary, button:not(.md-link), [hidden], [inert], [aria-hidden="true"], [data-reading-find-exclude], [data-reading-find-boundary], .md-code-toolbar, .md-footnote-backlinks, .log-turn, .conversation-a2a-notice, [data-protocol-kind], .conversation-protocol, .log-turn__citation, .log-turn__packet-text'
const block = 'p, br, li, td, th, pre, h1, h2, h3, h4, h5, h6, blockquote'

function measureSpeech(row: HTMLElement, feed: HTMLElement): Pick<LoadedProse, 'characters' | 'preview'> {
  let preview = '', characters = 0, previewLength = 0
  let space = false
  const document = row.ownerDocument
  function append(text: string) {
    const normalized = text.replace(/\s+/gu, ' ')
    const body = normalized.trim()
    if (!body) {
      if (normalized) space = characters > 0
      return
    }
    if (characters && (space || normalized.startsWith(' '))) {
      characters++
      if (previewLength < previewLimit) {
        preview += ' '
        previewLength++
      }
    }
    // UTF-16 units agree with code points except for surrogate pairs.
    characters += body.length - (body.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0)
    space = normalized.endsWith(' ')
    if (previewLength < previewLimit) {
      for (const character of body) {
        preview += character
        if (++previewLength === previewLimit) break
      }
    }
  }
  for (const prose of row.querySelectorAll<HTMLElement>('.log-turn__body > .log-turn__text')) {
    if (prose.closest('.log-turn') !== row || !readableReadingBody(prose, feed)) continue
    space = characters > 0
    const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT
        const element = node as HTMLElement
        if (element.matches(excluded)) return NodeFilter.FILTER_REJECT
        if (element.hasAttribute('style') && !readableReadingBody(element, prose)) return NodeFilter.FILTER_REJECT
        if (element.matches('pre > code')) {
          // Syntax colors are spans within the code's one displayed text.
          append(element.textContent ?? '')
          return NodeFilter.FILTER_REJECT
        }
        return element.matches(block) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
      }
    })
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === Node.TEXT_NODE) append((node as Text).data)
      else space = characters > 0
    }
  }
  return { characters, preview: characters > previewLimit ? `${preview.trimEnd()}…` : preview }
}

/** Compare the rendered prose to the reader's accepted original identities; the DOM supplies no authority. */
export function inspectLoadedConversationProse(feed: HTMLElement, records: readonly ConversationRecord[], sessionId: string): LoadedProse[] {
  const eligible = new Map<string, Pick<LoadedProse, 'reference' | 'kind' | 'sourceKey' | 'position'>>()
  for (const [index, record] of records.entries()) {
    if (record.agentSessionId !== sessionId || record.role !== 'message' || record.kind !== 'user-message' && record.kind !== 'assistant-message') continue
    const reference = conversationItemRef(record)
    const sourceKey = reference && conversationMessageSourceKey(sessionId, reference.source)
    if (reference && sourceKey) eligible.set(JSON.stringify(reference), { reference, sourceKey, position: index + 1, kind: record.kind === 'user-message' ? 'Input' : 'Reply' })
  }

  const longest: LoadedProse[] = []
  for (const row of feed.querySelectorAll<HTMLElement>(speech)) {
    const target = eligible.get(row.dataset.conversationItemRef!)
    if (!target || target.sourceKey !== row.dataset.messageSourceKey || row.closest('[hidden], [inert], [aria-hidden="true"]')) continue
    const text = measureSpeech(row, feed)
    if (text.characters < longProse) continue
    longest.push({ ...target, ...text })
    longest.sort((a, b) => b.characters - a.characters)
    if (longest.length > proseLimit) longest.pop()
  }
  return longest
}
