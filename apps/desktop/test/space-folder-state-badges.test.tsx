const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
import type { SessionSnapshot } from '../src/shared/contracts'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { readStyleSheet } from './helpers/styles'

const initial = useAppStore.getState()
let mounted: ReturnType<typeof createRoot> | undefined
afterEach(async () => {
  if (mounted) await act(async () => mounted!.unmount())
  mounted = undefined
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
  document.body.replaceChildren()
})
function agent(id: string, state: SessionSnapshot['status']['state'], workspacePath = _hygiene_fixturePath("projects/alpha")): SessionSnapshot {
  return {
    id, kind: 'agent', providerId: 'codex', executorId: 'codex', hostId: 'local',
    workspacePath, label: id, createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1, processState: 'running', latestOutputBytes: 0,
    status: { state, source: 'native-hook', observedAt: Date.now() },
    ...(state === 'running' ? { currentActivity: {
      state: 'idle', source: 'native-hook', run: { runId: `run-${id}` },
      sourceId: 'original-source', nativeSessionId: id, nativeTurnId: `turn-${id}`,
      hookReceiptId: `receipt-${id}`, sequence: 1, observedAt: Date.now()
    } } : {}),
    capabilities: { terminal: true, timeline: 'streaming', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: `run-${id}` } }
  }
}
async function renderFolders(sessions: SessionSnapshot[]) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
  useAppStore.setState({ config: { ...initial.config!, version: 9, hosts: [], executors: {}, workspaces: [
    { id: 'alpha', name: 'Alpha', hostId: 'local', path: _hygiene_fixturePath("projects/alpha"), kind: 'folder' },
    { id: 'empty', name: 'Empty folder', hostId: 'local', path: _hygiene_fixturePath("other/empty"), kind: 'folder' }
  ] }, sessions, timelines: {}, agentNames: {}, providerCatalog: [], activeWorkspaceId: 'alpha', mainSurface: 'workbench', collapsedProjectGroups: {}, pinnedItems: {} })
  const container = document.createElement('div')
  document.body.append(container)
  mounted = createRoot(container)
  await act(async () => mounted!.render(createElement(WorkspaceSidebar)))
  const folder = container.querySelector<HTMLButtonElement>('[data-workspace-id="alpha"]')
  expect(folder).not.toBeNull()
  const entry = folder!.closest('.project-rail-entry')!
  expect(entry).not.toBeNull()
  return { container, entry }
}
it('renders exact existing state totals on the Folder row and keeps full accessible labels', async () => {
  const states = [['waiting', 2], ['blocked', 1], ['error', 1], ['working', 12], ['running', 3], ['done', 4]] as const
  const sessions = states.flatMap(([state, count]) => Array.from({ length: count }, (_, i) => agent(`${state}-${i}`, state)))
  sessions.push(agent('unrelated', 'working', _hygiene_fixturePath("elsewhere")))
  const { container, entry } = await renderFolders(sessions)
  const trigger = entry.querySelector<HTMLButtonElement>('.project-activity')
  expect(trigger).not.toBeNull()
  const metrics = [...trigger!.querySelectorAll('.project-activity__metric')]
  expect(metrics.map(metric => [metric.className, metric.querySelector('strong')?.textContent])).toEqual([
    ['project-activity__metric project-activity__metric--needs-you', '3'],
    ['project-activity__metric project-activity__metric--error', '1']
  ])
  expect(metrics.map(metric => metric.querySelectorAll('svg').length)).toEqual([1, 1])
  const fullCounts = '3 Needs you · 1 Error · 12 Working · 3 Idle · 4 Completed'
  expect(trigger!.getAttribute('aria-label')).toContain(fullCounts)
  expect(trigger!.title).toContain(fullCounts)
  const empty = container.querySelector('[data-workspace-id="empty"]')!.closest('.project-rail-entry')!
  expect(empty.querySelector('.project-activity')).toBeNull()
  expect(useAppStore.getState().sessions).toEqual(sessions)
})

it('removes zero-count decorations when the existing Session projection changes', async () => {
  const session = agent('live', 'working')
  const { entry } = await renderFolders([session])
  expect([...entry.querySelectorAll('.project-activity__metric')].map(metric => metric.className)).toEqual(['project-activity__metric project-activity__metric--working'])
  await act(async () => useAppStore.setState({ sessions: [{ ...session, status: { ...session.status, state: 'waiting' } }] }))
  expect([...entry.querySelectorAll('.project-activity__metric')].map(metric => [metric.className, metric.textContent])).toEqual([['project-activity__metric project-activity__metric--needs-you', '1']])
  await act(async () => useAppStore.setState({ sessions: [] }))
  expect(entry.querySelector('.project-activity')).toBeNull()
})

it('overlaps count and icon in the same grid cell with a tighter inter-status gap', async () => {
  const { entry } = await renderFolders([agent('live', 'working')])
  const sheet = document.createElement('style')
  sheet.textContent = readStyleSheet('./tokens.css') + readStyleSheet('./chrome.css')
  document.body.append(sheet)
  const metrics = entry.querySelector('.project-activity__metrics')!
  const metric = metrics.querySelector('.project-activity__metric')!
  const glyph = metric.firstElementChild!
  const count = metric.querySelector('strong')!
  expect(glyph).not.toBe(count)
  const iconWidth = Number(metric.querySelector('svg')!.getAttribute('width'))
  const badge = getComputedStyle(count)
  const cell = getComputedStyle(metric)
  expect(metrics.children).toHaveLength(1)
  expect(metric.children).toHaveLength(2)
  expect(cell.display).toBe('inline-grid')
  expect(getComputedStyle(glyph).gridArea).toBe('1 / 1')
  expect(badge.gridArea).toBe(getComputedStyle(glyph).gridArea)
  expect(badge.alignSelf).toBe('start')
  expect(badge.justifySelf).toBe('end')
  expect(badge.fontSize).toBe(getComputedStyle(document.documentElement).getPropertyValue('--fs-micro').trim())
  // Keep the badge relative to its text. Computed styles resolve em to pixels.
  expect([...sheet.sheet!.cssRules].some(rule => rule instanceof CSSStyleRule &&
    rule.style.minWidth === '1em' && count.matches(rule.selectorText))).toBe(true)
  expect(iconWidth).toBeGreaterThan(0)
  expect(parseFloat(getComputedStyle(metrics).gap)).toBeLessThan(iconWidth / 3)
  expect(parseFloat(cell.minWidth)).toBeLessThan(22)
})
