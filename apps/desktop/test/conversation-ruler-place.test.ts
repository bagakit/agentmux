// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { captureRulerPlace, restoreRulerPlace } from '../src/renderer/src/lib/conversation-ruler-place'

const rect = (top: number, height: number) => new DOMRect(0, top, 360, height)

describe('temporary timeline navigation', () => {
  it.each([12, 1200])('only measures the visible original shells with %i unrelated rows', count => {
    const feed = document.createElement('div')
    const header = document.createElement('div')
    header.className = 'activity-ruler'
    feed.append(header)
    vi.spyOn(header, 'getBoundingClientRect').mockReturnValue(rect(30, 50))
    vi.spyOn(feed, 'getBoundingClientRect').mockReturnValue(rect(30, 400))
    Object.defineProperty(feed, 'clientHeight', { value: 400 })
    const unrelated = vi.fn(() => rect(-600, 40))
    for (let i = 0; i < count; i++) {
      const row = document.createElement('div')
      row.dataset.nativeSource = 'other-source'
      row.dataset.nativeRecordId = String(i)
      row.getBoundingClientRect = unrelated
      feed.append(row)
    }
    const visible = [1, 2].map((id, index) => {
      const row = document.createElement('div')
      row.dataset.nativeSource = 'original-source'
      row.dataset.nativeRecordId = String(id)
      row.getBoundingClientRect = vi.fn(() => rect(65 + index * 70, 70))
      feed.append(row)
      return row
    })
    const place = captureRulerPlace(feed, visible)!
    expect(place.offset).toBe(35)
    const search = vi.spyOn(feed, 'querySelector')
    visible[0]!.getBoundingClientRect = vi.fn(() => rect(-235, 70))
    feed.scrollTop = 500
    expect(restoreRulerPlace(feed, place)).toBe(visible[0])
    expect(feed.scrollTop).toBe(200)
    expect(search).not.toHaveBeenCalled()
    expect(unrelated).not.toHaveBeenCalled()
    visible[0]!.remove()
    expect(restoreRulerPlace(feed, place)).toBeNull()
    expect(feed.scrollTop).toBe(200)
    const replacement = visible[0]!.cloneNode() as HTMLElement
    replacement.getBoundingClientRect = () => rect(75, 70)
    feed.append(replacement)
    expect(restoreRulerPlace(feed, place)).toBe(replacement)
    expect(feed.scrollTop).toBe(210)
    expect(unrelated).not.toHaveBeenCalled()
  })
})
