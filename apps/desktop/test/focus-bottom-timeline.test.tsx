import { fixtureIso as _hygiene_fixtureIso } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { api } from '../src/renderer/src/lib/api'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { useAppStore } from '../src/renderer/src/store'
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
const now = new Date(_hygiene_fixtureIso(23716800000, "second")).getTime()
const baseline = useAppStore.getState()
let root: Root, container: HTMLDivElement
beforeEach(async () => {
  vi.spyOn(Date, 'now').mockReturnValue(now); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  const sessions = [composerSession('first'), composerSession('second')]
  const tabs = Object.fromEntries(sessions.map(({ id }) => [id, createWorkbenchTab(id, {
    workspaceId: 'workspace', regionId: 'region-' + id, kind: 'agent', phase: 'attached', sessionId: id
  })]))
  useAppStore.setState({ config: composerConfig, sessions, timelines: {}, tabs, layouts: { workspace: createWorkspaceLayout('group', Object.keys(tabs)) },
    activeWorkspaceId: 'workspace', mainSurface: 'agents', agentNames: {},
    agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } })
  vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), []) })
  await initializeSpatialControlFixture()
  vi.mocked(Date.now).mockReturnValue(now - 60_000)
  useAppStore.getState().focusExecutionSession('first')
  vi.mocked(Date.now).mockReturnValue(now)
  useAppStore.getState().focusExecutionSession('second')
  await act(async () => root.render(createElement(GlobalFocusSurface)))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(baseline, true); vi.restoreAllMocks() })
it('places one bounded history after both work areas using only known focus times', () => {
  const surface = container.querySelector('.global-focus-surface')!, history = container.querySelector('.recent-focus')!, work = container.querySelector('.global-focus-layout')!
  expect(container.querySelectorAll('.recent-focus')).toHaveLength(1)
  expect(history.parentElement?.parentElement).toBe(surface)
  const visibleAreas = [...surface.children].filter(node => !node.hasAttribute('hidden'))
  expect(visibleAreas[visibleAreas.indexOf(history.parentElement!) - 1]).toBe(work)
  expect(work.querySelector('.global-session-workspace')).toBeTruthy()
  const clips = [...history.querySelectorAll<HTMLButtonElement>('.recent-focus__segment')].sort((a, b) => Number(a.dataset.focusedAt) - Number(b.dataset.focusedAt))
  expect(clips).toHaveLength(2); expect(clips[0]!.dataset).toMatchObject({ focusedAt: String(now - 60_000), knownEnd: String(now) }); expect(Number.parseFloat(clips[0]!.style.width)).toBeCloseTo(100 / 240)
  expect(clips[1]!.dataset.focusedAt).toBe(String(now)); expect(clips[1]!.hasAttribute('data-known-end')).toBe(false); expect(clips[1]!.style.left).toBe('75%'); expect(clips[1]!.style.width).toBe(''); expect(clips[1]!.getAttribute('aria-label')).toContain('next focus not recorded')
  expect(history.querySelector<HTMLElement>('.recent-focus__playhead')!.style.left).toBe('75%')
})
it('resizes windows, expands and collapses without changing original focus or creating another history owner', async () => {
  const before = useAppStore.getState().agentFocus, history = container.querySelector<HTMLElement>('.recent-focus')!
  const click = (label: string) => act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click())
  await act(async () => { const select = container.querySelector<HTMLSelectElement>('[aria-label="Focus window size"]')!; select.value = '1'; select.dispatchEvent(new Event('change', { bubbles: true })) }); expect(Number(history.dataset.windowEnd) - Number(history.dataset.windowStart)).toBe(3_600_000)
  await click('Expand focus history'); expect(history.dataset.mode).toBe('expanded')
  await click('Collapse focus history'); expect(history.dataset.mode).toBe('collapsed'); expect(history.querySelector('.recent-focus__viewport')).toBeNull()
  await click('Show focus history'); expect(history.querySelectorAll('.recent-focus__segment')).toHaveLength(2); expect(useAppStore.getState().agentFocus).toBe(before)
  const first = history.querySelector<HTMLButtonElement>('[data-focus-timeline-id="first"] .recent-focus__segment')!; await act(async () => first.focus()); expect(document.activeElement).toBe(first)
  await act(async () => first.click()); expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(useAppStore.getState().sessions[0]!.id)
})
