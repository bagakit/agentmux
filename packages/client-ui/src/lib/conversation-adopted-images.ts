import type { AgentSessionHistoryContentPart } from '@agentmux/core'
import { conversationAdoptedImagePlacements, type ConversationSourceRecord } from '@agentmux/core/conversation'
import { parseAgentMarkdown } from './agent-markdown.js'
import { markdownImageReferences } from './conversation-image-references.js'
import { splitPastedImageReferences } from './pasted-image-reference.js'

type ImagePart = Extract<AgentSessionHistoryContentPart, { kind: 'resource' }>
export type AdoptedImagePart = { part: ImagePart; index: number }
type AdoptedImages = { body: string; parts: Map<string, AdoptedImagePart> }

export function sameAdoptedImageParts(left: AdoptedImages | undefined, right: AdoptedImages | undefined) {
  if (left === right) return true
  if (!left || !right || left.body !== right.body || left.parts.size !== right.parts.size) return false
  return [...left.parts].every(([path, image]) => {
    const next = right.parts.get(path)
    return next?.index === image.index && next.part.reference === image.part.reference
  })
}

/** In a Core-coalesced input, place an exact native resource at its original selected upload token. */
export function conversationAdoptedImages(records: readonly ConversationSourceRecord[], recordId: string,
  parts: readonly AgentSessionHistoryContentPart[]): AdoptedImages | undefined {
  const attachment = conversationAdoptedImagePlacements(records, recordId, parts)
  if (!attachment) return
  const { body, placements } = attachment

  const mentions = new Map<string, number>()
  for (const part of splitPastedImageReferences(body)) {
    if (part.kind === 'image') mentions.set(part.path, (mentions.get(part.path) ?? 0) + 1)
  }
  const rendered = new Set(markdownImageReferences(body, parseAgentMarkdown(body), true, () => false).map(part => part.path))
  const result = new Map<string, AdoptedImagePart>()
  for (const { start, end, part, index } of placements) {
    const token = splitPastedImageReferences(body.slice(start, end).trimEnd())
    if (token.length !== 1 || token[0]?.kind !== 'image') continue
    const path = token[0].path
    // An inert or repeated mention has no unique inline reader. Keep the recorded part in its original position.
    if (rendered.has(path) && mentions.get(path) === 1) result.set(path, { part, index })
  }
  return result.size ? { body, parts: result } : undefined
}
