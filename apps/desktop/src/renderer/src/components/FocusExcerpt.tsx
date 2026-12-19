import { memo, useMemo } from 'react'
import { looksLikeMarkdown, markdownCaption, parseAgentMarkdown } from '@agentmux/client-ui/agent-markdown'
import { MarkdownExcerpt } from '@agentmux/client-ui/components/MarkdownExcerpt'

// Only bounded message excerpts reach this surface. Keep one parse for
// rich type, compact tokens and the accessible label as the ruler moves.
function prepare(text: string) {
  const blocks = parseAgentMarkdown(text)
  const plain = markdownCaption(blocks).replace(/\s+/gu, ' ').trim()
  if (plain) return { plain, formatted: <MarkdownExcerpt content={blocks} /> }
}

export function useClipMarkdown(text?: string) {
  return useMemo(() => text && looksLikeMarkdown(text) ? prepare(text) : undefined, [text])
}

// The group rectangle changes on every zoom. Its first cue owns the
// caption until that record leaves the loaded window.
const shared = new WeakMap<{ text: string }, ReturnType<typeof prepare>>()
export function sharedClipMarkdown(cue: { text: string }) {
  if (!shared.has(cue)) shared.set(cue, looksLikeMarkdown(cue.text) ? prepare(cue.text) : undefined)
  return shared.get(cue)
}

export const FocusExcerpt = memo(function FocusExcerpt({ text }: { text: string }) {
  return useClipMarkdown(text)?.formatted ?? text
})
