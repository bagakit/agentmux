import { expect, it } from 'vitest'
import { FocusCardLinkChannels } from '../src/renderer/src/lib/focus-card-link-channels'
import { focusCardLink, FocusCardLinkObstacles } from '../src/renderer/src/lib/focus-card-link-path'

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

it('shares the exact painted endpoint and tangent for both solid message arrivals', () => {
  const route = focusCardLink(creator, child, view, view, [], [],
    { ...ringAnchors, radius: 3.5 }, 'both')!
  const main = route.path.split(' ')
  const [end, start] = route.terminals.slice(2).split(' M ').map(segment => segment.split(' '))
  expect(end?.slice(0, 2)).toEqual(main.slice(-2))
  expect(start?.slice(0, 2)).toEqual(main.slice(1, 3))
  const angle = (dx: number, dy: number) => Math.atan2(dy, dx)
  expect(angle(Number(end![1]) - Number(end![4]), Number(end![0]) - Number(end![3])))
    .toBeCloseTo(angle(Number(main.at(-1)) - Number(main.at(-3)), Number(main.at(-2)) - Number(main.at(-4))), 7)
  expect(angle(Number(start![4]) - Number(start![1]), Number(start![3]) - Number(start![0])))
    .toBeCloseTo(angle(Number(main[5]) - Number(main[2]), Number(main[4]) - Number(main[1])), 7)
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
