import { expect, it } from 'vitest'
import { focusCardLinkPath } from '../src/renderer/src/lib/focus-card-link-path'

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom })
const view = box(0, 0, 660, 145)
const creator = box(456, 42, 643, 124)
const child = box(10, 42, 197, 124)
const interveningCard = box(199, 0, 454, 145)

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

it('bows visibly between facing ports and points from the creator to the child', () => {
  const path = focusCardLinkPath(creator, child, view, view, [])
  const samples = sampleDirectCurve(path)
  expect(samples[0]?.x).toBe(creator.left)
  expect(samples.at(-1)).toEqual({ x: child.right, y: 83 })
  const [, , , , , , lastControlX, lastControlY] = path!.split(' ').map(Number)
  expect(lastControlX).toBeGreaterThan(child.right)
  expect(lastControlY).toBe(83)
  expect(path).not.toContain(' L ')
  expect(Math.abs(samples[20]!.y - samples[0]!.y)).toBeGreaterThan(5)
})

it('keeps a visible curve when every route overlaps the intervening card', () => {
  const curve = focusCardLinkPath(creator, child, view, view, [interveningCard], [interveningCard])
  expect(curve).toContain(' C ')
  const middle = sampleDirectCurve(curve)[20]!
  expect(middle.x).toBeGreaterThan(interveningCard.left)
  expect(middle.x).toBeLessThan(interveningCard.right)
  expect(middle.y).toBeGreaterThan(view.top)
  expect(middle.y).toBeLessThan(view.bottom)
})

it('takes the clearer side of an overlapping card when text occupies the other side', () => {
  const text = box(199, 85, 454, 125)
  const curve = focusCardLinkPath(creator, child, view, view, [interveningCard], [text])
  const throughCard = sampleDirectCurve(curve).filter(point => point.x > text.left && point.x < text.right)
  expect(throughCard.length).toBeGreaterThan(20)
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
  expect(farLeftReads / unrelated.length).toBeLessThan(110)
})
