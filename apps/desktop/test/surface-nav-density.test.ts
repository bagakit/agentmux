// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { allStyleRules } from './helpers/styles'
import { createMoteApp, type MoteAppFixture } from './fixtures/mote-app'
import { useAppStore } from '../src/renderer/src/store'

// Exercise the actual cascade and state changes here. Chromium owns used rectangles,
// native hit testing and Focus count containment in the mote-navigation-footer fixture.
const css = allStyleRules()
const viewport = (window as unknown as import('happy-dom').Window).happyDOM
const originalWidth = window.innerWidth
function px(value: string) {
  const number = Number.parseFloat(value)
  expect(value).toBe(`${number}px`)
  return number
}

describe.each([{ width: 1024, slot: 26 }, { width: 480, slot: 22 }])('window footer at $width px', ({ width, slot }) => {
  let app: MoteAppFixture
  let sheet: HTMLStyleElement
  let footer: HTMLElement
  let nav: HTMLElement

  beforeEach(async () => {
    viewport.setViewport({ width })
    sheet = document.createElement('style')
    sheet.textContent = css
    document.head.append(sheet)
    app = createMoteApp()
    useAppStore.setState({ environmentWarning: 'Fixture directory service unavailable' })
    await app.mount()
    footer = app.container.querySelector<HTMLElement>('footer.window-status-bar')!
    nav = footer.querySelector<HTMLElement>('nav')!
  })
  afterEach(async () => {
    await app.dispose()
    sheet.remove()
    viewport.setViewport({ width: originalWidth })
  })

  it('fits ordinary navigation and right-side actions in the low bar', async () => {
    const bar = getComputedStyle(footer)
    expect(bar.height).toBe('24px')
    expect(bar.display).toBe('flex')
    expect(bar.alignItems).toBe('center')
    const available = px(bar.height) - px(bar.borderTopWidth)
    const buttons = [...nav.querySelectorAll('button')]
    const utilities = [...footer.querySelectorAll<HTMLButtonElement>('.window-status-bar__right button')]
    expect(buttons).toHaveLength(7)
    expect(nav.querySelector('button[aria-label^="Automation"]')).toBeNull()
    const tools = footer.querySelectorAll<HTMLButtonElement>('.window-status-bar__right [aria-label="Window tools"] button')
    expect(Array.from(tools, button => button.getAttribute('aria-label'))).toEqual(['Keyboard shortcuts', 'Documentation'])
    const builtins = footer.querySelectorAll<HTMLButtonElement>('[aria-label="Toolkit"] [aria-label="Built-in tools"] button')
    expect(builtins[0]?.getAttribute('aria-label')).toMatch(/^Automation/)
    expect(builtins[0]?.getAttribute('aria-haspopup')).toBe('dialog')
    expect(builtins[0]?.tabIndex).toBe(0)
    expect(Array.from(builtins).slice(1).map(button => button.dataset.toolkitId))
      .toEqual(['builtin:agent-observation', 'builtin:mobile-connection', 'performance'])
    expect(utilities.some(button => button.matches('.window-status-bar__utility-button'))).toBe(true)
    expect(utilities.some(button => button.matches('.performance-trigger'))).toBe(true)
    expect(utilities.some(button => button.matches('.global-system-notices__trigger'))).toBe(true)
    const focus = nav.querySelector<HTMLButtonElement>('.surface-navigation__focus')!
    for (const button of [...buttons, ...utilities]) {
      await act(async () => button.focus())
      expect(document.activeElement).toBe(button)
      expect(px(getComputedStyle(button).outlineOffset), button.getAttribute('aria-label')!).toBeLessThan(0)
    }
    const groups = nav.querySelectorAll('[role="group"]')
    expect(groups.length).toBeGreaterThan(0)
    for (const node of [nav, ...groups, ...buttons, ...utilities]) {
      const style = getComputedStyle(node)
      expect(px(style.height)).toBe(22)
      expect(px(style.height)).toBeLessThanOrEqual(available)
    }
    for (const button of buttons) {
      const style = getComputedStyle(button)
      // Focus must grow with real counts. Its icon and padding still reserve a full target at zero.
      if (button === focus) {
        expect(style.width).toBe('auto')
        expect(px(getComputedStyle(button.querySelector('svg')!).width) + px(style.paddingLeft) + px(style.paddingRight)).toBeGreaterThanOrEqual(22)
      } else expect(px(style.width)).toBe(slot)
    }
  })

  it('raises only the round Mote surface and reserves room for its status and focus ring', async () => {
    const button = app.entry(), wrapper = button.parentElement!
    const launcher = button.closest<HTMLElement>('.surface-navigation__slot--launcher')!
    const paint = button.querySelector<HTMLElement>('.pmo-teams-topic-compact-launcher__surface')!
    await act(async () => button.focus())
    const box = getComputedStyle(launcher), surface = getComputedStyle(paint), hit = getComputedStyle(button)
    const size = px(box.width), radius = size / 2
    expect(size).toBe(34)
    expect(size).toBeGreaterThan(slot)
    for (const node of [launcher, wrapper, button, paint]) {
      const style = getComputedStyle(node)
      expect([px(style.width), px(style.height)]).toEqual([size, size])
    }
    expect([px(box.borderRadius), px(surface.borderRadius)]).toEqual([radius, radius])
    expect([px(hit.borderRadius), px(hit.borderTopWidth)]).toEqual([0, 0])
    expect(hit.backgroundColor).toBe('transparent')
    expect(surface.backgroundColor).toBeTruthy()
    expect(surface.backgroundColor).not.toBe('transparent')
    expect(surface.pointerEvents).toBe('none')
    expect(box.position).toBe('fixed')
    const bar = getComputedStyle(footer), clearance = px(getComputedStyle(nav.parentElement!).paddingLeft)
    expect(box.left).toBe(bar.paddingLeft)
    const lift = size + px(box.bottom) - px(bar.height)
    expect(px(box.bottom)).toBeGreaterThan(0)
    expect(lift).toBeGreaterThan(0)
    expect(lift).toBeLessThan(radius)
    expect(document.activeElement).toBe(button)
    expect(hit.outlineStyle).toBe('none')
    expect(px(surface.outlineWidth)).toBeGreaterThan(0)
    const outset = Math.max(0, px(surface.outlineWidth) + px(surface.outlineOffset))
    expect(px(box.bottom)).toBeGreaterThanOrEqual(outset)
    expect(px(box.left)).toBeGreaterThanOrEqual(outset)
    expect(clearance).toBeGreaterThan(size + outset)

    const avatar = getComputedStyle(paint.querySelector('svg')!)
    const border = px(surface.borderTopWidth)
    expect([px(avatar.width), px(avatar.height)]).toEqual([26, 26])
    expect(px(avatar.width) + 2 * border).toBeLessThanOrEqual(size)
    const status = paint.querySelector<HTMLElement>('.pmo-teams-topic-compact-launcher__status')!
    const badge = getComputedStyle(status), dot = getComputedStyle(status.querySelector('.status__dot')!)
    const w = px(dot.width) + px(badge.paddingLeft) + px(badge.paddingRight)
    const h = px(dot.height) + px(badge.paddingTop) + px(badge.paddingBottom)
    expect(Math.min(w, h)).toBeGreaterThan(0)
    const x = radius - border - px(badge.right) - w / 2, y = radius - border - px(badge.bottom) - h / 2
    expect(Math.hypot(x, y) + Math.max(w, h) / 2).toBeLessThanOrEqual(radius - border)
  })

  it('keeps navigation in footer flow and shows a viewport-bounded hint above Focus', async () => {
    const dock = getComputedStyle(nav.parentElement!)
    expect(dock.position).toBe('relative')
    expect(dock.flex).toBe('0 0 auto')
    expect(['', 'auto', '0px']).toContain(dock.left)
    for (const group of nav.querySelectorAll('[role="group"]')) {
      const style = getComputedStyle(group)
      expect(['', 'none']).toContain(style.boxShadow)
      expect(['', 'transparent']).toContain(style.backgroundColor)
      expect(['', '0px']).toContain(style.borderTopWidth)
    }
    const current = nav.querySelectorAll('button[aria-current="page"]')
    expect(current).toHaveLength(1)
    const focus = nav.querySelector<HTMLButtonElement>('.surface-navigation__focus')!
    expect(getComputedStyle(current[0]!).color).not.toBe(getComputedStyle(focus).color)
    vi.spyOn(focus, 'getBoundingClientRect').mockReturnValue(new DOMRect(80, 600, 26, 22))
    await act(async () => focus.focus())
    const hint = document.getElementById(focus.getAttribute('aria-describedby')!)!
    expect(hint.getAttribute('role')).toBe('tooltip')
    expect(footer.contains(hint)).toBe(false)
    const tooltip = getComputedStyle(hint)
    expect(tooltip.position).toBe('fixed')
    expect(px(tooltip.top)).toBe(592)
    expect(tooltip.maxWidth).toBe(`calc(${width}px - 16px)`)
    expect(tooltip.transform).toContain('translateY(-100%)')
  })
})
