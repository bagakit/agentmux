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
