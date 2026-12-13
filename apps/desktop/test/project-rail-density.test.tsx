// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { PROJECT_RAIL_DENSITY_IDS, type AppConfig, type ProjectRailDensity } from '../src/shared/contracts'
import { readStyleSheet } from './helpers/styles'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))

const initial = useAppStore.getState()
let root: Root | undefined
let container: HTMLDivElement
const config: AppConfig = {
  version: 9,
  hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
  executors: {},
  workspaces: [
    { id: '__scratch__', name: 'Scratch', hostId: 'local', path: fixturePath('scratch'), kind: 'folder' },
    { id: 'project-a', name: 'Alpha', hostId: 'local', path: fixturePath('alpha'), kind: 'folder' },
    { id: 'child', name: 'Tools', hostId: 'local', path: fixturePath('alpha/tools'), kind: 'folder' }
  ],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
}

async function mount(tier?: ProjectRailDensity) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([])
  const save = vi.spyOn(api.config, 'save').mockImplementation(async next => next)
  const original = tier ? { ...config, projectRailDensity: tier } : config
  useAppStore.setState({ config: original, activeWorkspaceId: 'project-a' })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root!.render(createElement(WorkspaceSidebar)))
  const rail = container.querySelector<HTMLElement>('.project-rail')!
  const search = rail.querySelector('.space-tree-search')!
  const control = search.querySelector<HTMLButtonElement>('button[aria-pressed]')!
  expect(search.lastElementChild).toBe(control)
  return { rail, control, original, save }
}

afterAll(() => { vi.unstubAllGlobals() })

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  container?.remove()
  vi.restoreAllMocks()
  useAppStore.setState(initial, true)
})

it('keeps a single density control at the end of search and defaults to standard spacing', async () => {
  const { rail, control } = await mount()
  expect([...PROJECT_RAIL_DENSITY_IDS]).toEqual(['default', 'compact', 'dense'])
  expect(rail.querySelectorAll('.space-tree-search')).toHaveLength(1)
  expect(rail.querySelectorAll('button[aria-label$="project spacing"]')).toHaveLength(1)
  expect(rail.querySelector('.project-rail-titlebar [aria-label="Add Space"]')).not.toBeNull()
  expect([...rail.querySelectorAll('span')].some(node => node.textContent === 'Spaces')).toBe(false)
  expect(rail.hasAttribute('data-rail-density')).toBe(false)
  expect(control.getAttribute('aria-pressed')).toBe('false')
  expect(control.getAttribute('aria-label')).toBe('Use compact project spacing')
})

it.each([
  ['default', 'compact', 'Use compact project spacing'],
  ['compact', 'dense', 'Use extra compact project spacing'],
  ['dense', 'default', 'Use default project spacing']
] as const)('persists the change from %s to %s against the original configuration', async (tier, next, label) => {
  const { rail, control, original, save } = await mount(tier)
  expect(rail.dataset.railDensity).toBe(tier === 'default' ? undefined : tier)
  expect(control.getAttribute('aria-label')).toBe(label)
  expect(control.getAttribute('aria-pressed')).toBe(String(tier !== 'default'))
  await act(async () => control.click())
  expect(save).toHaveBeenCalledTimes(1)
  expect(save).toHaveBeenCalledWith({ ...original, projectRailDensity: next }, original)
})

it('shrinks real rows and icons at each tier without compressing the nested directory indent', async () => {
  await mount()
  const sheet = document.createElement('style')
  sheet.textContent = ['./tokens.css', './chrome.css', './space-tree.css'].map(readStyleSheet).join('\n')
  container.append(sheet)
  function measure() {
    const rail = container.querySelector<HTMLElement>('.project-rail')!
    const parent = rail.querySelector('[data-workspace-id="project-a"]')!.closest('.project-rail-row-shell')!
    const child = rail.querySelector('[data-workspace-id="child"]')!
    const shell = child.closest('.project-rail-row-shell')!
    const icon = child.querySelector('.project-rail-row__icon')!
    const rowStyle = getComputedStyle(child)
    const iconStyle = getComputedStyle(icon)
    const nested = getComputedStyle(shell)
    const outer = getComputedStyle(parent)
    const spacing = getComputedStyle(rail)
    const indent = spacing.getPropertyValue('--rail-indent')
    expect(parseFloat(indent)).toBeGreaterThanOrEqual(12)
    expect(Number(nested.getPropertyValue('--rail-depth'))).toBe(Number(outer.getPropertyValue('--rail-depth')) + 1)
    // happy-dom resolves the depth but leaves the indent variable inside calc().
    expect(nested.paddingLeft).toContain('var(--rail-indent)')
    expect(nested.paddingLeft).not.toBe(outer.paddingLeft)
    expect(iconStyle.width).toBe(iconStyle.height)
    expect(rowStyle.minHeight).toBe(spacing.getPropertyValue('--rail-row-min'))
    expect(iconStyle.width).toBe(spacing.getPropertyValue('--rail-icon'))
    return { indent, row: parseFloat(rowStyle.minHeight), icon: parseFloat(iconStyle.width) }
  }
  let previous = measure()
  for (const projectRailDensity of ['compact', 'dense'] as const) {
    // Mount the stored tier afresh. happy-dom caches inherited variables on existing rows.
    await act(async () => {
      useAppStore.setState({ config: { ...config, projectRailDensity } })
      root!.render(createElement(WorkspaceSidebar, { key: projectRailDensity }))
    })
    const current = measure()
    expect(current.indent).toBe(previous.indent)
    for (const key of ['icon', 'row'] as const) {
      expect(current[key]).toBeGreaterThan(0)
      expect(current[key]).toBeLessThan(previous[key])
    }
    previous = current
  }
})
