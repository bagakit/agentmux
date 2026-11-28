import type { AgentSessionHistoryContentPart } from '@agentmux/core'
import { fileUploadRevision } from '@agentmux/core/files'
import { conversationInputKey, type ConversationSourceRecord } from '@agentmux/core/conversation'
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
  const body = parts[0]
  if (body?.kind !== 'text' || body.readingRange) return
  const witness = records.find(record => {
    if (record.original.kind !== 'native') return false
    const fact = record.original.item.conversation
    return fact?.adoptedInput?.key.kind === 'prompt' && Boolean(fact.nativeInput?.images?.length) &&
      (fact.nativeInput?.userMessageRecordId ?? fact.nativeInput?.semanticItemId) === recordId
  })
  if (witness?.original.kind !== 'native') return
  const nativeBody = witness.original.item.contentParts[0]
  if (nativeBody?.kind !== 'text' || nativeBody.text !== body.text) return
  const images = witness.original.item.conversation!.nativeInput!.images!
  const key = conversationInputKey(witness)
  const original = key && records.find(record => record.original.kind === 'captured' && conversationInputKey(record) === key)
  if (!original || original.original.kind !== 'captured') return
  const saved = original.original.item
  const authoredText = saved.content
  const selected = saved.inputImages
  if (authoredText === undefined || selected?.length !== images.length || parts.length !== images.length + 1) return

  const bodyRevision = fileUploadRevision(new TextEncoder().encode(authoredText))
  const mentions = new Map<string, number>()
  for (const part of splitPastedImageReferences(authoredText)) {
    if (part.kind === 'image') mentions.set(part.path, (mentions.get(part.path) ?? 0) + 1)
  }
  const rendered = new Set(markdownImageReferences(authoredText, parseAgentMarkdown(authoredText), true, () => false).map(part => part.path))
  const result = new Map<string, AdoptedImagePart>()
  for (const [i, image] of selected.entries()) {
    const part = parts[i + 1], native = images[i]!
    if (part?.kind !== 'resource' || part.resourceType !== 'image' || image.observation !== 'confirmed' || image.bodyRevision !== bodyRevision ||
      image.upload.revision !== native.revision || image.upload.mimeType !== native.mimeType || image.upload.byteLength !== native.byteLength) return
    const token = splitPastedImageReferences(authoredText.slice(image.start, image.end).trimEnd())
    if (token.length !== 1 || token[0]?.kind !== 'image') continue
    const path = token[0].path
    // An inert or repeated mention has no unique inline reader. Keep the recorded part in its original position.
    if (rendered.has(path) && mentions.get(path) === 1) result.set(path, { part, index: i + 1 })
  }
  return result.size ? { body: authoredText, parts: result } : undefined
}
