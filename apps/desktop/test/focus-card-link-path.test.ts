import { expect, it } from 'vitest'
import { FocusCardLinkChannels } from '../src/renderer/src/lib/focus-card-link-channels'
import { FOCUS_RELATION_ARROW_LENGTH, focusCardLink, FocusCardLinkObstacles } from '../src/renderer/src/lib/focus-card-link-path'

const focusCardLinkPath = (...args: Parameters<typeof focusCardLink>) => focusCardLink(...args)?.path ?? null

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom })
const view = box(0, 0, 660, 145)
const creator = box(456, 42, 643, 124)
const child = box(10, 42, 197, 124)
const interveningCard = box(199, 0, 454, 145)
const ringAnchors = { outgoing: { x: 620, y: 106 }, incoming: { x: 170, y: 106 }, outgoingAtRight: true }

function sampleDirectCurve(path: string | null) {
  expect(path).not.toBeNull()
  const [move, x, y, cubic, firstX, firstY, secondX, secondY, endX, endY] = path!.split(' ')
  expect([move, cubic]).toEqual(['M', 'C'])
  return Array.from({ length: 41 }, (_, index) => {
    const t = index / 40, u = 1 - t
    const at = (start: string, first: string, second: string, end: string) =>
      u ** 3 * Number(start) + 3 * u ** 2 * t * Number(first) + 3 * u * t ** 2 * Number(second) + t ** 3 * Number(end)
    return { x: at(x!, firstX!, secondX!, endX!), y: at(y!, firstY!, secondY!, endY!) }
  })
}

it('bows visibly between the original badge rings and points from the creator to the child', () => {
  const path = focusCardLinkPath(creator, child, view, view, [], [], ringAnchors)
  const samples = sampleDirectCurve(path)
  expect(samples[0]).toEqual({ x: 620, y: 113.5 })
  expect(samples.at(-1)).toEqual({ x: 177.5, y: 106 })
  const [, , , , , , lastControlX, lastControlY] = path!.split(' ').map(Number)
  expect(lastControlX).toBeGreaterThan(177.5)
  expect(lastControlY).toBe(106)
  expect(path).not.toContain(' L ')
  expect(Math.abs(samples[20]!.y - samples[0]!.y)).toBeGreaterThan(5)
})

it('keeps a visible curve when every route overlaps the intervening card', () => {
  const curve = focusCardLinkPath(creator, child, view, view, [interveningCard], [interveningCard], ringAnchors)
  expect(curve).toContain(' C ')
  const middle = sampleDirectCurve(curve)[20]!
  expect(middle.x).toBeGreaterThan(interveningCard.left)
  expect(middle.x).toBeLessThan(interveningCard.right)
  expect(middle.y).toBeGreaterThan(view.top)
  expect(middle.y).toBeLessThan(view.bottom)
})

it('takes the clearer side of an overlapping card when text occupies the other side', () => {
  const text = box(199, 106, 454, 145)
  const curve = focusCardLinkPath(creator, child, view, view, [interveningCard], [text], ringAnchors)
  const throughCard = sampleDirectCurve(curve).filter(point => point.x > text.left && point.x < text.right)
  expect(throughCard.length).toBeGreaterThan(10)
  expect(Math.max(...throughCard.map(point => point.y))).toBeLessThan(text.top)
})

it('joins the icon rings from below when the incoming ring has little room on its right', () => {
  const pane = box(0, 0, 655, 230)
  const source = box(8, 14, 202, 86), target = box(474, 80, 658, 152)
  const anchors = { outgoing: { x: 188, y: 71 }, incoming: { x: 644, y: 137 }, outgoingAtRight: false }
  const path = focusCardLinkPath(source, target, pane, pane, [], [], anchors)
  const tokens = path?.split(' ')
  expect(tokens?.slice(0, 3)).toEqual(['M', '188', '78.5'])
  expect(tokens?.slice(-2)).toEqual(['644', '144.5'])
  expect(path?.match(/[MCL]/g)?.at(-1)).toBe('C')
})

it('keeps the painted route and bounds reads of unrelated card geometry', () => {
  const pane = box(0, 0, 1200, 1600)
  const source = box(56, 62, 235, 144), target = box(420, 102, 602, 182)
  const anchors = { outgoing: { x: 220, y: 129 }, incoming: { x: 588, y: 167 }, outgoingAtRight: true }
  const text = box(285, 82, 388, 157)
  const original = focusCardLinkPath(source, target, pane, pane, [], [text], anchors)
  expect(original).toContain(' C ')
  let farLeftReads = 0
  const unrelated = Array.from({ length: 240 }, (_, index) => ({
    get left() { farLeftReads++; return 1000 },
    right: 1180, top: 220 + index * 5, bottom: 260 + index * 5
  }))
  expect(focusCardLinkPath(source, target, pane, pane, unrelated, [text, ...unrelated], anchors)).toBe(original)
  // The original route loops over many candidate samples. Unrelated boxes
  // should only be read once to put them into the broad phase.
  expect(farLeftReads).toBe(unrelated.length * 4)
})

it.each(['forward', 'both'] as const)('aligns the full painted arrow with its solid message approach (%s)', message => {
  const route = focusCardLink(creator, child, view, view, [], [],
    { ...ringAnchors, radius: 3.5 }, message)!
  const terminals = route.terminals.slice(2).split(' M ')
  expect(terminals).toHaveLength(message === 'both' ? 2 : 1)
  for (const [index, terminal] of terminals.entries()) {
    const tip = route.samples.at(index ? 0 : -1)!, join = route.samples.at(index ? 1 : -2)!
    const badge = index ? ringAnchors.outgoing : ringAnchors.incoming
    expect(Math.hypot(tip.x - badge.x, tip.y - badge.y)).toBeCloseTo(3.5)
    expect(Math.hypot(join.x - tip.x, join.y - tip.y)).toBeCloseTo(FOCUS_RELATION_ARROW_LENGTH)
    const [x, y, , firstX, firstY] = terminal.split(' ').map(Number)
    expect({x, y}).toEqual(tip)
    expect(Math.atan2(firstY! - y!, firstX! - x!)).toBeCloseTo(Math.atan2(join.y - tip.y, join.x - tip.x), 7)
  }
})

it('spreads six relations between alternate slots and around a crowded card corridor', () => {
  const pane = box(0, 0, 660, 720)
  const from = box(246, 28, 304, 96)
  const obstacles = [box(20, 160, 300, 410), box(306, 160, 640, 410)]
  const channels = new FocusCardLinkChannels()
  const measured = new FocusCardLinkObstacles(obstacles, obstacles)
  const lanes = Array.from({length: 6}, (_, index) => {
    const to = box(229 + index * 3, 491 + index * 9, 296 + index * 3, 568 + index * 9)
    const line = focusCardLink(from, to, pane, pane, obstacles, obstacles, {
      outgoing: {x: 298, y: 78}, incoming: {x: to.right - 8, y: to.bottom - 18}, outgoingAtRight: true, radius: 3.5
    }, 'forward', measured, channels)
    expect(line).not.toBeNull()
    channels.reserve(line!.samples, pane)
    const samples = line!.samples
    const at = samples.findIndex((point, i) => i > 0 && samples[i - 1]!.y < 290 && point.y >= 290)
    expect(at).toBeGreaterThan(0)
    const a = samples[at - 1]!, b = samples[at]!
    return a.x + (b.x - a.x) * (290 - a.y) / (b.y - a.y)
  })
  const gap = lanes.filter(x => x > 300 && x < 306)
  expect(gap.length).toBeGreaterThanOrEqual(2)
  expect(Math.max(...gap) - Math.min(...gap)).toBeGreaterThanOrEqual(2)
  expect(lanes.some(x => x < 20 || x > 640)).toBe(true)
})
