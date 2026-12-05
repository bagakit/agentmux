import { expect, it } from 'vitest'
import { layoutFocusCardLinks } from '../src/renderer/src/lib/focus-card-link-layout'
import { FocusCardLinkChannels } from '../src/renderer/src/lib/focus-card-link-channels'
import { FOCUS_RELATION_ARROW_LENGTH, focusCardLink, FocusCardLinkObstacles } from '../src/renderer/src/lib/focus-card-link-path'

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom })
const view = box(0, 0, 660, 145)
const creator = box(456, 42, 643, 124)
const child = box(10, 42, 197, 124)
const interveningCard = box(199, 0, 454, 145)
const from = { rect: creator, badge: { x: 620, y: 106 }, sides: ['bottom', 'right'] } as const
const to = { rect: child, badge: { x: 170, y: 106 }, sides: ['right', 'bottom', 'left'] } as const
const board = { from, to, origin: view, view, radius: 7.5, bidirectional: false, dashed: false,
  obstacles: new FocusCardLinkObstacles([], []) }

function sampleDirectCurve(path: string) {
  const [move, x, y, cubic, firstX, firstY, secondX, secondY, endX, endY] = path.split(' ')
  expect([move, cubic]).toEqual(['M', 'C'])
  return Array.from({ length: 41 }, (_, index) => {
    const t = index / 40, u = 1 - t
    const at = (start: string, first: string, second: string, end: string) =>
      u ** 3 * Number(start) + 3 * u ** 2 * t * Number(first) + 3 * u * t ** 2 * Number(second) + t ** 3 * Number(end)
    return { x: at(x!, firstX!, secondX!, endX!), y: at(y!, firstY!, secondY!, endY!) }
  })
}

it('bows visibly between the original badge rings and points from the creator to the child', () => {
  const { path, samples: points } = focusCardLink(board)!
  const samples = sampleDirectCurve(path)
  expect(samples[0]).toEqual({ x: 620, y: 113.5 })
  const tip = points.at(-1)!, base = points.at(-2)!
  expect(Math.hypot(tip.x - to.badge.x, tip.y - to.badge.y)).toBeCloseTo(board.radius)
  expect(Math.hypot(base.x - tip.x, base.y - tip.y)).toBeCloseTo(FOCUS_RELATION_ARROW_LENGTH)
  expect(samples.at(-1)).toEqual(base)
  expect(path.endsWith(' L ' + tip.x + ' ' + tip.y)).toBe(true)
  expect(Math.abs(samples[20]!.y - samples[0]!.y)).toBeGreaterThan(5)
})

it('keeps a visible curve when every route overlaps the intervening card', () => {
  const curve = focusCardLink({ ...board, obstacles: new FocusCardLinkObstacles([interveningCard], [interveningCard]) })!.path
  expect(curve).toContain(' C ')
  const middle = sampleDirectCurve(curve)[20]!
  expect(middle.x).toBeGreaterThan(interveningCard.left)
  expect(middle.x).toBeLessThan(interveningCard.right)
  expect(middle.y).toBeGreaterThan(view.top)
  expect(middle.y).toBeLessThan(view.bottom)
})

it('takes the clearer side of an overlapping card when text occupies the other side', () => {
  const text = box(199, 106, 454, 145)
  const curve = focusCardLink({ ...board, obstacles: new FocusCardLinkObstacles([interveningCard], [text]) })!.path
  const throughCard = sampleDirectCurve(curve).filter(point => point.x > text.left && point.x < text.right)
  expect(throughCard.length).toBeGreaterThan(10)
  expect(Math.max(...throughCard.map(point => point.y))).toBeLessThan(text.top)
})

it('joins the icon rings from below when the incoming ring has little room on its right', () => {
  const pane = box(0, 0, 655, 230)
  const source = box(8, 14, 202, 86), target = box(474, 80, 658, 152)
  const { path } = focusCardLink({ ...board, origin: pane, view: pane,
    from: { rect: source, badge: { x: 188, y: 71 }, sides: ['bottom'] },
    to: { rect: target, badge: { x: 644, y: 137 }, sides: ['right', 'bottom'] }
  })!
  expect(path.startsWith('M 188 78.5 ')).toBe(true)
  expect(path).toContain(' C ')
  expect(path.endsWith('644 152.5 L 644 144.5')).toBe(true)
})

it('uses the exposed left side if the arrow would otherwise leave the scrollport', () => {
  const pane = box(0, 0, 655, 149)
  const link = focusCardLink({ ...board, view: pane,
    to: { rect: box(474, 80, 658, 152), badge: { x: 644, y: 137 }, sides: ['right', 'bottom', 'left'] }
  })!
  expect(link.path.endsWith('628.5 137 L 636.5 137')).toBe(true)
  expect(link.samples.every(point => point.x <= pane.right && point.y <= pane.bottom)).toBe(true)
})

it('keeps the painted route and bounds reads of unrelated card geometry', () => {
  const pane = box(0, 0, 1200, 1600)
  const source = box(56, 62, 235, 144), target = box(420, 102, 602, 182)
  const geometry = { ...board, view: pane, origin: pane,
    from: { ...from, rect: source, badge: { x: 220, y: 129 } }, to: { ...to, rect: target, badge: { x: 588, y: 167 } } }
  const text = box(285, 82, 388, 157)
  const original = focusCardLink({ ...geometry, obstacles: new FocusCardLinkObstacles([], [text]) })!.path
  expect(original).toContain(' C ')
  let farLeftReads = 0
  const unrelated = Array.from({ length: 240 }, (_, index) => ({
    get left() { farLeftReads++; return 1000 },
    right: 1180, top: 220 + index * 5, bottom: 260 + index * 5
  }))
  const obstacles = new FocusCardLinkObstacles(unrelated, [text, ...unrelated])
  expect(focusCardLink({ ...geometry, obstacles })!.path).toBe(original)
  expect(focusCardLink({ ...geometry, obstacles, dashed: true })!.path).toBe(original)
  // The original route loops over many candidate samples. Unrelated boxes
  // should only be read once to put them into the broad phase.
  expect(farLeftReads).toBe(unrelated.length * 4)
})

it.each([false, true])('keeps the exact same geometry for solid and dashed arrows (two ends: %s)', bidirectional => {
  const geometry = { ...board, radius: 3.5, bidirectional }
  const solid = focusCardLink(geometry)!
  const route = focusCardLink({ ...geometry, dashed: true })!
  expect(solid.terminals).toBe('')
  expect({ ...solid, terminals: route.terminals }).toEqual(route)
  const terminals = route.terminals.slice(2).split(' M ')
  expect(terminals).toHaveLength(bidirectional ? 2 : 1)
  for (const [index, terminal] of terminals.entries()) {
    const tip = route.samples.at(index ? 0 : -1)!, join = route.samples.at(index ? 1 : -2)!
    const badge = index ? from.badge : to.badge
    expect(Math.hypot(tip.x - badge.x, tip.y - badge.y)).toBeCloseTo(geometry.radius)
    expect(Math.hypot(join.x - tip.x, join.y - tip.y)).toBeCloseTo(FOCUS_RELATION_ARROW_LENGTH)
    const [x, y, , firstX, firstY] = terminal.split(' ').map(Number)
    expect({x, y}).toEqual(tip)
    expect(Math.atan2(firstY! - y!, firstX! - x!)).toBeCloseTo(Math.atan2(join.y - tip.y, join.x - tip.x), 7)
  }
})

it('keeps only visible routes and invalidates a port when its neighboring badge changes', () => {
  const pane = box(0, 0, 850, 350)
  const link = { ...board, key: 'primary', to: { ...to, sides: ['right'] as const } }
  const { obstacles } = board
  const first = layoutFocusCardLinks([link], pane, pane, obstacles, new Map())
  expect(first.get(link.key)?.route.samples.at(-1)).toEqual({ x: 177.5, y: 106 })
  const same = layoutFocusCardLinks([{ ...link }], pane, pane, obstacles, first)
  expect(same.get(link.key)).toBe(first.get(link.key))
  const changed = { ...link, to: { ...to, sides: ['bottom'] as const } }
  const next = layoutFocusCardLinks([changed], pane, pane, obstacles, same)
  expect(next.get(link.key)?.route.samples.at(-1)).toEqual({ x: 170, y: 113.5 })
  const both = layoutFocusCardLinks([{ ...changed, bidirectional: true, dashed: true }], pane, pane, obstacles, next)
  expect(both.get(link.key)?.route.terminals.match(/M /g)).toHaveLength(2)
  expect(layoutFocusCardLinks([], pane, pane, obstacles, both).size).toBe(0)
})

it('spreads six relations between alternate slots and around a crowded card corridor', () => {
  const pane = box(0, 0, 660, 720)
  const from = box(246, 28, 304, 96)
  const obstacles = [box(20, 160, 300, 410), box(306, 160, 640, 410)]
  const channels = new FocusCardLinkChannels()
  const measured = new FocusCardLinkObstacles(obstacles, obstacles)
  const lanes = Array.from({length: 6}, (_, index) => {
    const to = box(229 + index * 3, 491 + index * 9, 296 + index * 3, 568 + index * 9)
    const line = focusCardLink({ ...board, origin: pane, view: pane, obstacles: measured, channels,
      from: { rect: from, badge: { x: 298, y: 78 }, sides: ['bottom', 'right'] },
      to: { rect: to, badge: { x: to.right - 8, y: to.bottom - 18 }, sides: ['right', 'bottom', 'left'] },
      radius: 3.5, dashed: true })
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
