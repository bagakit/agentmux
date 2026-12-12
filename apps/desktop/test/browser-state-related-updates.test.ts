// @vitest-environment happy-dom
import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { describe, expect, it } from 'vitest'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkspaceLayout, moveTabToNewGroup, type SplitDirection } from '@agentmux/layout'
import type { BrowserSnapshot } from '../src/shared/contracts'
import { reduceBrowserEvent } from '../src/renderer/src/lib/browser-state'
import { addWorkbenchRegion, createWorkbenchTab, initialWorkbenchRegionId, titleWorkbenchSurface, type BrowserWorkbenchSurface } from '../src/renderer/src/lib/workbench-tabs'

function browser(regionId: string, browserId: string): BrowserWorkbenchSurface {
  return {
    regionId, browserId, id: browserId, kind: 'browser', mode: 'normal', workspaceId: 'workspace',
    navigationId: `navigation-${browserId}`, url: 'https://example.test/original', title: 'Original',
    profileId: 'original-profile', driving: false, appLinkPrompt: null,
    loading: false, canGoBack: false, canGoForward: false, viewport: 'responsive', error: null
  }
}
const agent = (regionId: string) => ({
  regionId, kind: 'agent' as const, phase: 'attached' as const,
  workspaceId: 'workspace', sessionId: `session-${regionId}`
})
function fixture(direction: SplitDirection) {
  const primary = { ...browser('primary', 'related'), bookmarkOrigin: { path: _hygiene_fixturePath("workspace/page.html"), binary: false } }
  let mixed = createWorkbenchTab('mixed', primary, 'Original tab')
  mixed = addWorkbenchRegion(mixed, 'primary', direction, agent('agent-mixed'))
  mixed = addWorkbenchRegion(mixed, 'agent-mixed', 'down', browser('unrelated-mixed', 'other'))
  mixed = addWorkbenchRegion(mixed, 'primary', 'down', browser('mirror', 'related'))
  const related = createWorkbenchTab('related-tab', browser('second-tab', 'related'))
  let unrelated = createWorkbenchTab('unrelated-tab', browser('unrelated-tab-region', 'third'))
  unrelated = addWorkbenchRegion(unrelated, 'unrelated-tab-region', direction, agent('agent-unrelated'))
  const agentOnly = createWorkbenchTab('agent-tab', agent('agent-only'))
  const tabs = { mixed, 'related-tab': related, 'unrelated-tab': unrelated, 'agent-tab': agentOnly }
  let layout = createWorkspaceLayout('group', Object.keys(tabs))
  layout = moveTabToNewGroup(layout, 'unrelated-tab', 'group', 'group', direction, 'other-group')
  const state = { tabs, layouts: { workspace: layout } }
  const updated: BrowserSnapshot = {
    id: 'related', mode: 'normal', navigationId: 'navigation-new', url: 'https://example.test/updated', title: 'Updated',
    profileId: 'selected-profile', driving: true, appLinkPrompt: null,
    loading: true, canGoBack: true, canGoForward: false, viewport: 'responsive', error: null
  }
  return { state, updated }
}

describe('Browser updated projection preserves unrelated work surfaces', () => {
  for (const direction of ['right', 'down'] as const) {
    it(`updates every owning Region while preserving unrelated references in a ${direction} split`, () => {
      const { state, updated } = fixture(direction)
      expect(Object.keys(state.tabs)).toEqual(['mixed', 'related-tab', 'unrelated-tab', 'agent-tab'])
      expect(Object.keys(state.tabs.mixed.regions)).toEqual(['primary', 'agent-mixed', 'unrelated-mixed', 'mirror'])
      expect(state.layouts.workspace.root).toMatchObject({ type: 'split', direction: direction === 'right' ? 'horizontal' : 'vertical' })
      expect(state.layouts.workspace.groups.map(group => group.id)).toEqual(['group', 'other-group'])
      const next = reduceBrowserEvent(state, { type: 'updated', browser: updated })
      expect(next).not.toBe(state)
      expect(next.tabs).not.toBe(state.tabs)
      for (const [tabId, regionId] of [['mixed', 'primary'], ['mixed', 'mirror'], ['related-tab', 'second-tab']] as const) {
        const previous = state.tabs[tabId].regions[regionId]!
        const current = next.tabs[tabId]!.regions[regionId]!
        expect(current).not.toBe(previous)
        expect(current).toMatchObject({ ...updated, browserId: 'related', regionId, workspaceId: 'workspace', kind: 'browser' })
      }
      expect(next.tabs.mixed!.regions.primary).toMatchObject({ bookmarkOrigin: { path: _hygiene_fixturePath("workspace/page.html"), binary: false } })
      expect(next.tabs.mixed!.regions['agent-mixed']).toBe(state.tabs.mixed.regions['agent-mixed'])
      expect(next.tabs.mixed!.regions['unrelated-mixed']).toBe(state.tabs.mixed.regions['unrelated-mixed'])
      for (const tabId of ['unrelated-tab', 'agent-tab'] as const) {
        expect(next.tabs[tabId]).toBe(state.tabs[tabId])
        expect(next.tabs[tabId]!.regions).toBe(state.tabs[tabId].regions)
        expect(next.tabs[tabId]!.layout).toBe(state.tabs[tabId].layout)
      }
      expect(next.tabs.mixed!.layout).toBe(state.tabs.mixed.layout)
      expect(next.layouts).toBe(state.layouts)
      expect(state.tabs.mixed.regions.primary).toMatchObject({ title: 'Original', loading: false })
    })
  }

  it('returns the exact nonempty original state for an unknown Browser', () => {
    const { state, updated } = fixture('right')
    expect(Object.keys(state.tabs)).toEqual(['mixed', 'related-tab', 'unrelated-tab', 'agent-tab'])
    expect(state.tabs['agent-tab'].regions['agent-only']).toMatchObject({ kind: 'agent', sessionId: 'session-agent-only' })
    expect(reduceBrowserEvent(state, { type: 'updated', browser: { ...updated, id: 'unknown' } })).toBe(state)
  })

  it('preserves every reference when a repeated snapshot has no changed shallow facts', () => {
    const { state, updated } = fixture('down')
    expect(Object.keys(state.tabs.mixed.regions)).toEqual(['primary', 'agent-mixed', 'unrelated-mixed', 'mirror'])
    const current = reduceBrowserEvent(state, { type: 'updated', browser: updated })
    expect(current.tabs.mixed!.regions.primary).toMatchObject({ title: 'Updated', navigationId: 'navigation-new' })
    expect(reduceBrowserEvent(current, { type: 'updated', browser: { ...updated } })).toBe(current)
  })

  it('compares cloned Main facts by value and still delivers changed nested observations', () => {
    const { state, updated } = fixture('right')
    const page: BrowserSnapshot = { ...updated, dialogTypes: ['alert', 'confirm', 'beforeunload'],
      retention: { status: 'retained', reasons: ['loading'] },
      control: { owner: 'human', revision: 5, inputIsolation: 'inactive', activeOperationId: null },
      activity: { operation: null, control: 'human' }, presentationRevision: 1 }
    const before = reduceBrowserEvent(state, { type: 'updated', browser: page })
    const cloned = structuredClone({ ...page, presentationRevision: 2 })
    expect(cloned.control).not.toBe(page.control)
    expect(reduceBrowserEvent(before, { type: 'updated', browser: cloned })).toBe(before)
    const next = reduceBrowserEvent(before, { type: 'updated', browser: {
      ...cloned, retention: { status: 'retained', reasons: ['media'] }
    } })
    expect(next.tabs.mixed!.regions.mirror).toMatchObject({ retention: { reasons: ['media'] } })
    expect(next.tabs['related-tab']!.regions['second-tab']).toMatchObject({ retention: { reasons: ['media'] } })
  })

  it('skips task history when a live field changes and publishes a task-only update', () => {
    const { state, updated } = fixture('right')
    const page: BrowserSnapshot = { taskAssets: { assets: [], runs: [] }, ...updated }
    const before = reduceBrowserEvent(state, { type: 'updated', browser: page })
    let reads = 0
    const live = { ...page, loading: false, taskAssets: { get assets() { reads++; return [] }, runs: [] } }
    const current = reduceBrowserEvent(before, { type: 'updated', browser: live })
    expect(current.tabs.mixed!.regions.mirror).toMatchObject({ loading: false })
    expect(reads).toBe(0)
    const cloned = structuredClone(live)
    expect(reduceBrowserEvent(current, { type: 'updated', browser: cloned })).toBe(current)
    const taskAssets = { ...cloned.taskAssets, warning: 'Run history unavailable' }
    const next = reduceBrowserEvent(current, { type: 'updated', browser: { ...cloned, taskAssets } })
    expect(next.tabs.mixed!.regions.mirror).toMatchObject({ taskAssets })
  })

  it('reuses Browser locations only within the same topology, including unplaced and Source Tabs', () => {
    const { state, updated } = fixture('right')
    const initial = reduceBrowserEvent(state, { type: 'updated', browser: updated })
    const source = { reference: { runtimeId: 'runtime', spaceId: 'space' }, workspaceId: 'workspace', zoneId: 'zone', tabId: 'original' }
    const unplaced = { ...createWorkbenchTab('unplaced', browser('source-region', updated.id)), source }
    const unrelated = initial.tabs['agent-tab']!
    let reads = 0
    const replacement = { ...initial, tabs: { ...initial.tabs, unplaced,
      'related-tab': createWorkbenchTab('related-tab', browser('second-tab', 'replacement')),
      'agent-tab': { ...unrelated, get regions() { reads++; return unrelated.regions } } } }
    const current = reduceBrowserEvent(replacement, { type: 'updated', browser: updated })
    expect(current.tabs.unplaced!.regions['source-region']).toMatchObject({ title: updated.title })
    expect(current.tabs['related-tab']).toBe(replacement.tabs['related-tab'])
    reads = 0
    const changed = reduceBrowserEvent(current, { type: 'updated', browser: { ...updated, loading: false } })
    expect(changed.tabs.unplaced!.regions['source-region']).toMatchObject({ loading: false, browserId: updated.id })
    expect(changed.tabs.mixed!.regions.mirror).toMatchObject({ loading: false })
    expect(changed.tabs.unplaced!.source).toBe(source)
    expect(reduceBrowserEvent(changed, { type: 'unavailable', id: 'missing', error: 'No owner' })).toBe(changed)
    expect(reads).toBe(0)
  })

  it('preserves every Region reference for equal custom dimensions cloned across IPC', () => {
    const { state, updated } = fixture('right')
    const viewport = { width: 412, height: 915, screenPosition: 'mobile' as const }
    const current = reduceBrowserEvent(state, { type: 'updated', browser: { ...updated, viewport } })
    const cloned = { ...updated, viewport: structuredClone(viewport) }
    expect(cloned.viewport).not.toBe(viewport)
    expect(reduceBrowserEvent(current, { type: 'updated', browser: cloned })).toBe(current)
    const changed = reduceBrowserEvent(current, { type: 'updated', browser: { ...cloned, viewport: { ...viewport, width: 430 } } })
    expect(changed).not.toBe(current)
    expect(changed.tabs.mixed!.regions.primary).toMatchObject({ viewport: { width: 430, height: 915, screenPosition: 'mobile' } })
    expect(changed.tabs.mixed!.regions['unrelated-mixed']).toBe(current.tabs.mixed!.regions['unrelated-mixed'])
    expect(changed.tabs['agent-tab']).toBe(current.tabs['agent-tab'])
    expect(changed.layouts).toBe(current.layouts)
  })

  it('preserves unrelated projections while applying real page and control updates through the Store', () => {
    const { state, updated } = fixture('right')
    const original = useAppStore.getState()
    const { applyBrowserEvent, applyBrowserControl } = original
    const appLinkPrompt = { requestId: 'pending', url: 'example-app://open', scheme: 'example-app' }
    const control = { revision: 7, owner: 'agent' as const, activeOperationId: 'running', inputIsolation: 'isolated' as const }
    const receipt = { id: updated.id, navigationId: updated.navigationId,
      control: { ...control, activeOperationId: null, agent: { hostId: 'local', agentSessionId: 'original' } } }
    const browser = { ...updated, appLinkPrompt, control, presentationRevision: 1 }
    try {
      useAppStore.setState(state)
      applyBrowserEvent({ type: 'updated', browser })
      const current = useAppStore.getState()
      applyBrowserEvent({ type: 'updated', browser: { ...browser, presentationRevision: 2 } })
      applyBrowserControl({ ...receipt, navigationId: 'foreign' })
      applyBrowserControl({ ...receipt, control: { ...control, revision: 6 } })
      expect(useAppStore.getState()).toBe(current)
      applyBrowserControl(receipt)
      const confirmed = useAppStore.getState()
      expect(confirmed.tabs.mixed!.regions.primary).toMatchObject({ title: 'Updated', appLinkPrompt,
        control: { ...control, agent: receipt.control.agent } })
      applyBrowserControl({ ...receipt, control: { ...receipt.control, agent: null } })
      expect(useAppStore.getState()).toBe(confirmed)
      applyBrowserControl({ ...receipt, control: { ...receipt.control, revision: 8, agent: null } })
      const projected = useAppStore.getState()
      expect(projected.tabs.mixed!.regions.primary).toMatchObject({ appLinkPrompt, control: { agent: null, revision: 8 } })
      expect(projected.tabs['unrelated-tab']).toBe(state.tabs['unrelated-tab'])
      expect(projected.tabs['agent-tab']).toBe(state.tabs['agent-tab'])
      expect(projected.layouts).toBe(state.layouts)
    } finally { useAppStore.setState(original, true) }
  })

  it('fills only cold owners when the same-navigation restore reply follows a live update', () => {
    const { state, updated } = fixture('right')
    const current = reduceBrowserEvent(state, { type: 'updated', browser: updated })
    const released = reduceBrowserEvent(current, { type: 'released', id: updated.id, navigationId: updated.navigationId })
    const cold = reduceBrowserEvent(released, { type: 'updated', browser: updated }, updated.navigationId)
    expect(cold.tabs.mixed!.regions.primary).not.toHaveProperty('nativeOwnerReleased')
    const live = reduceBrowserEvent(released, { type: 'updated', browser: { ...updated, title: 'Latest' } })
    expect(reduceBrowserEvent(live, { type: 'updated', browser: updated }, updated.navigationId)).toBe(live)
  })

})


it('owns Browser update and close convergence across Tab and Layout', () => {
  const tabId = 'browser-tab'
  const page = { ...browser(initialWorkbenchRegionId(tabId), 'browser-1'), url: 'about:blank', title: '' }
  const updated = reduceBrowserEvent({
    tabs: { [tabId]: createWorkbenchTab(tabId, page) },
    layouts: { workspace: createWorkspaceLayout('pane', [tabId]) }
  }, { type: 'updated', browser: { ...page, title: 'Docs', url: 'https://example.test/docs' } })
  expect(titleWorkbenchSurface(updated.tabs[tabId]!)).toMatchObject({ title: 'Docs', url: 'https://example.test/docs' })

  const closed = reduceBrowserEvent(updated, { type: 'closed', id: page.browserId })
  expect(closed.tabs[tabId]).toBeUndefined()
  expect(closed.layouts.workspace?.groups[0]?.tabOrder).toEqual([])
})

it('confirmed Browser entity closure removes all Group and display placements of its emptied Tab', () => {
  const { state } = fixture('right')
  const closedTabId = 'related-tab', group = state.layouts.workspace.groups[0]!
  const mirror = { ...group, id: 'mirror-group' }
  const workspace = { ...state.layouts.workspace,
    root: { type: 'split' as const, direction: 'vertical' as const, ratio: 0.5,
      first: state.layouts.workspace.root, second: { type: 'leaf' as const, groupId: mirror.id } },
    groups: [...state.layouts.workspace.groups, mirror] }
  const display = createWorkspaceLayout('display-group', [closedTabId, 'agent-tab'])
  const unrelated = createWorkspaceLayout('untouched-group', ['agent-tab'])
  const original = { ...state, layouts: { workspace, display, unrelated } }
  const next = reduceBrowserEvent(original, { type: 'closed', id: 'related' })
  expect(next.tabs[closedTabId]).toBeUndefined()
  for (const layout of Object.values(next.layouts)) for (const placement of layout.groups) {
    expect(placement.tabOrder).not.toContain(closedTabId)
    expect(placement.recentTabIds).not.toContain(closedTabId)
    expect(placement.activeTabId).not.toBe(closedTabId)
  }
  expect(next.tabs.mixed!.regions['agent-mixed']).toBe(state.tabs.mixed.regions['agent-mixed'])
  expect(next.tabs['agent-tab']).toBe(state.tabs['agent-tab'])
  expect(next.layouts.unrelated).toBe(unrelated)
  expect(original.layouts.workspace.groups.at(-1)!.tabOrder).toContain(closedTabId)
  expect(original.layouts.display.groups[0]!.tabOrder).toContain(closedTabId)
})
