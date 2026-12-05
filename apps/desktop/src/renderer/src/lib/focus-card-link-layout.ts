import { FocusCardLinkChannels } from './focus-card-link-channels'
import { focusCardLink, type CardLinkBox as Box, type CardLinkGeometry, type FocusCardLink, type FocusCardLinkObstacles } from './focus-card-link-path'
import type { RelationPoint } from './relation-curve'

type Link = CardLinkGeometry & { key: string }
type PlacedLink = {
  input: string
  obstacles: string
  outgoing: RelationPoint
  incoming: RelationPoint
  route: FocusCardLink
}
export type CardLinkLayout = ReadonlyMap<string, PlacedLink>

/** Resolve one scrollport. Only the current visible routes survive, in coordinates relative to its SVG. */
export function layoutFocusCardLinks(links: readonly Link[], origin: Box, view: Box,
  obstacles: FocusCardLinkObstacles, previousLayout: CardLinkLayout): CardLinkLayout {
  const relativeCenter = ({ x, y }: RelationPoint) => ({ x: x - origin.left, y: y - origin.top })
  const relativeBox = (rect: Box) =>
    [rect.left - origin.left, rect.top - origin.top, rect.right - origin.left, rect.bottom - origin.top]
  const obstacleSignature = ({ x, y, width, height }: FocusCardLink['bounds']) => {
    const nearby = obstacles.near({ left: origin.left + x, right: origin.left + x + width,
      top: origin.top + y, bottom: origin.top + y + height })
    return JSON.stringify([nearby.surfaces.map(relativeBox), nearby.content.map(relativeBox)])
  }
  const next = new Map<string, PlacedLink>()
  const missing: { link: Link; input: string; outgoing: RelationPoint; incoming: RelationPoint }[] = []
  for (const link of links) {
    const { key, from, to, radius, bidirectional, dashed } = link
    const outgoing = relativeCenter(from.badge), incoming = relativeCenter(to.badge)
    const input = JSON.stringify([relativeBox(from.rect), relativeBox(to.rect), outgoing, incoming, from.sides, to.sides,
      view.left - origin.left, view.right - view.left, view.bottom - view.top, radius, bidirectional, dashed])
    const previous = previousLayout.get(key)
    // Vertical scrolling alone can reuse a route if its full painted extent remains visible.
    if (previous?.input === input) {
      const { y, height } = previous.route.bounds
      if (y + origin.top >= view.top && y + height + origin.top <= view.bottom &&
        obstacleSignature(previous.route.bounds) === previous.obstacles) {
        next.set(key, previous)
        continue
      }
    }
    missing.push({ link, input, outgoing, incoming })
  }
  if (!missing.length) return next

  const channels = links.length > 1 ? new FocusCardLinkChannels() : undefined
  for (const { route } of next.values()) channels?.reserve(route.samples, origin)
  // Downward links need the row gutter. Return paths can turn just above their source badge.
  const turnsBack = ({ from, to }: Link) => Number(to.badge.y < from.badge.y)
  missing.sort((a, b) => turnsBack(a.link) - turnsBack(b.link) || a.link.key.localeCompare(b.link.key))
  for (const { link, input, outgoing, incoming } of missing) {
    const route = focusCardLink({ ...link, origin, view, obstacles, channels })
    if (!route) continue
    next.set(link.key, { input, route, outgoing, incoming, obstacles: obstacleSignature(route.bounds) })
    channels?.reserve(route.samples, origin)
  }
  return next
}
