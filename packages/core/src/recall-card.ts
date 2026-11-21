import { parseConversationLandmark } from './conversation-landmarks.js'
import type { ConversationItemRef } from './conversation.js'

/** A portable reference in Note Markdown. Opening it still requires the original route. */
export type RecallCard = { id: string; title: string; reference: ConversationItemRef; routeHostId: string }

export function recallCardHref(card: RecallCard): string {
  const point = parseConversationLandmark({ id: card.id, name: card.title, reference: card.reference, routeHostId: card.routeHostId })
  const url = new URL('amux://recall-card')
  url.pathname = '/' + encodeURIComponent(point.id)
  url.searchParams.set('record', JSON.stringify(point.reference))
  url.searchParams.set('route', point.routeHostId!)
  return url.href
}

export function readRecallCard(href: string, title: string): RecallCard | null {
  if (!href.startsWith('amux://recall-card/') || href.length > 16000) return null
  try {
    const url = new URL(href)
    if (url.hash || url.username || url.password || url.port || url.hostname !== 'recall-card' || [...url.searchParams.keys()].length !== 2) return null
    const id = decodeURIComponent(url.pathname.slice(1))
    const routeHostId = url.searchParams.get('route')
    const reference = JSON.parse(url.searchParams.get('record') ?? 'null')
    const point = parseConversationLandmark({ id, name: title, reference, routeHostId })
    return { id: point.id, title: point.name, reference: point.reference, routeHostId: point.routeHostId! }
  } catch { return null }
}

type CardBlock<Child> = {
  type?: string | undefined
  attrs?: Record<string, unknown> | undefined
  text?: string | undefined
  marks?: readonly { type?: string | undefined; attrs?: Record<string, unknown> | undefined }[] | undefined
  content?: readonly Child[] | undefined
}

export const RECALL_SOURCE_LINK_TITLE = 'Recall source'

function sourceLink(fragment: CardBlock<unknown>) {
  const attrs = fragment.type === 'text' ? fragment.marks?.find(mark =>
    mark.type === 'link' && typeof mark.attrs?.href === 'string' && mark.attrs.href.startsWith('amux://recall-card/'))?.attrs : undefined
  return attrs && typeof attrs.href === 'string' ? { href: attrs.href, separate: attrs.title === RECALL_SOURCE_LINK_TITLE } : undefined
}

export function recallCardParagraph<Block extends CardBlock<Block>>(block: Block) {
  const blockId = block.attrs?.blockId
  if (block.type !== 'paragraph' || typeof blockId !== 'string' || !block.content?.length) return null
  if (!block.content.some(sourceLink)) return null
  const fields = block.content.map(fragment => ({ fragment, link: sourceLink(fragment) }))
  const explicit = fields.filter(field => field.link?.separate)
  const links = new Set((explicit.length ? explicit : fields).flatMap(field => field.link ? [field.link.href] : []))
  if (links.size !== 1) return null
  const [href] = links
  const title = fields.map(({ fragment, link }) => link?.separate ? ''
    : fragment.type === 'hardBreak' ? ' ' : fragment.text ?? '').join('').replace(/[\u0000-\u001f\u007f]/gu, ' ').trim()
  const card = readRecallCard(href!, title || 'Reading point')
  return card ? { blockId, card, sourceSeparated: explicit.length > 0 } : null
}

/** The first source paragraph of an anchored quote owns the card and its remaining Note blocks. */
export function recallCardBlocks<Block extends CardBlock<Block>>(
  node: Block
): { blockId: string; card: RecallCard; body?: readonly Block[] }[] {
  const cards: { blockId: string; card: RecallCard; body?: readonly Block[] }[] = []
  function visit(block: Block, container?: readonly Block[]): void {
    const occurrence = recallCardParagraph(block)
    if (occurrence) cards.push({ blockId: occurrence.blockId, card: occurrence.card,
      ...(container && container.length > 1 ? { body: container.slice(1) } : {}) })
    const children = block.content
    const quote = block.type === 'blockquote' && typeof block.attrs?.blockId === 'string' ? children : undefined
    children?.forEach((child, index) => visit(child, index === 0 ? quote : undefined))
  }
  visit(node)
  return cards
}

export function recallDailyDate(now: Date): string {
  return [String(now.getFullYear()).padStart(4, '0'), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
}
