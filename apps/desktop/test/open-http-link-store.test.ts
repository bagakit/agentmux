const { fixtureFileUrl: _hygiene_fixtureFileUrl, fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true)
})

import type { BrowserSnapshot, SessionSnapshot } from '../src/shared/contracts.js'
import { api } from '../src/renderer/src/lib/api.js'
import type { OpenDestination, OpenHttpLinkOrigin } from '../src/renderer/src/lib/open-destination.js'
import { createWorkspaceLayout } from '@agentmux/layout'
import {
  createWorkbenchTab,
  replaceWorkbenchRegion,
  workbenchSurfaces
} from '../src/renderer/src/lib/workbench-tabs.js'
import { useAppStore } from '../src/renderer/src/store.js'

const initialState = useAppStore.getState()

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function browserSnapshot(id: string, url: string): BrowserSnapshot {
  return {
    id,
    navigationId: `${id}:navigation`,
    mode: 'normal',
    profileId: 'profile:default',
    url,
    title: 'Example',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    viewport: 'responsive',
    error: null,
    driving: false,
    appLinkPrompt: null
  }
}

function setupOrigin(): OpenHttpLinkOrigin {
  const tabId = 'terminal-tab'
  const regionId = 'terminal-region'
  const tab = createWorkbenchTab(tabId, {
    regionId,
    kind: 'terminal',
    phase: 'attached',
    workspaceId: 'workspace',
    sessionId: 'terminal-session'
  })
  useAppStore.setState({
    activeWorkspaceId: 'workspace',
    tabs: { [tabId]: tab },
    layouts: { workspace: createWorkspaceLayout('pane', [tabId]) },
    closingWorkbenchViews: {},
    error: null
  })
  return { workspaceId: 'workspace', tabGroupId: 'pane', tabId, regionId }
}

function terminalSession(): SessionSnapshot {
  return {
    id: 'terminal-session',
    kind: 'terminal',
    hostId: 'host-a',
    workspacePath: _hygiene_fixturePath("workspace"),
    label: 'Terminal Session',
    createdAt: 1,
    updatedAt: 1,
    processState: 'running',
    status: { state: 'running', source: 'run-process', observedAt: 1 },
    latestOutputBytes: 0,
    providerId: null,
    control: {
      kind: 'terminal',
      hostId: 'host-a',
      sessionId: 'terminal-session',
      run: { runId: 'run-terminal-session' }
    }
  } as unknown as SessionSnapshot
}

afterEach(() => {
  vi.restoreAllMocks()
  useAppStore.setState(initialState, true)
})

describe('HTTP link routing ownership', () => {
  it('resolves a Session origin from its durable owner even when another workspace is active', async () => {
    const origin = setupOrigin()
    useAppStore.setState({ activeWorkspaceId: 'unrelated-workspace', sessions: [terminalSession()] })
    const create = vi.spyOn(api.browser, 'create').mockImplementation(async (regionId, url) => browserSnapshot(regionId, url))

    await useAppStore.getState().openHttpLink(
      { ...origin, sessionId: 'terminal-session' },
      'https://example.com/session-owned',
      'tab'
    )

    const created = Object.values(useAppStore.getState().tabs).find((tab) => tab.id !== origin.tabId)
    expect(created).toMatchObject({ workspaceId: 'workspace' })
    expect(create).toHaveBeenCalledOnce()
  })

  it('reports a stale Session origin instead of attaching to another surface', async () => {
    const origin = setupOrigin()
    useAppStore.setState({ sessions: [terminalSession()] })
    const create = vi.spyOn(api.browser, 'create')

    await expect(useAppStore.getState().openHttpLink(
      { ...origin, sessionId: 'terminal-session', tabId: 'closed-tab', regionId: 'closed-region' },
      'https://example.com/stale',
      'tab'
    )).rejects.toThrow('target Session surface moved or was closed')

    expect(create).not.toHaveBeenCalled()
    expect(Object.keys(useAppStore.getState().tabs)).toEqual([origin.tabId])
  })

  it('opens a canonical HTTP(S) URL through the system boundary without creating Browser state', async () => {
    const openExternal = vi.spyOn(api.ui, 'openExternal').mockResolvedValue()
    const create = vi.spyOn(api.browser, 'create')

    await useAppStore.getState().openHttpLink(
      { workspaceId: 'workspace', tabGroupId: 'pane' },
      'https://example.com/docs',
      'system'
    )

    expect(openExternal).toHaveBeenCalledWith('https://example.com/docs')
    expect(create).not.toHaveBeenCalled()
    expect(useAppStore.getState().tabs).toEqual({})
  })

  it('rejects non-HTTP(S) URLs before either external or internal ownership changes', async () => {
    const openExternal = vi.spyOn(api.ui, 'openExternal')
    const create = vi.spyOn(api.browser, 'create')

    await expect(useAppStore.getState().openHttpLink(
      { workspaceId: 'workspace', tabGroupId: 'pane' },
      _hygiene_fixtureFileUrl("tmp/private"),
      'system'
    )).rejects.toThrow('Link URL protocol is not allowed: file:')
    await expect(useAppStore.getState().openHttpLink(
      { workspaceId: 'workspace', tabGroupId: 'pane' },
      'javascript:alert(1)',
      'tab'
    )).rejects.toThrow('Link URL protocol is not allowed: javascript:')

    expect(openExternal).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(useAppStore.getState().tabs).toEqual({})
  })

  it('atomically publishes a Launcher Tab in the exact origin group before creating its Browser', async () => {
    const origin = setupOrigin()
    const source = useAppStore.getState().tabs[origin.tabId!]!
    const location = { space: { spaceId: 'source-space', zoneId: 'source-zone' }, topicId: 'source-topic' }
    useAppStore.setState({ tabs: { [source.id]: { ...source, ...location } } })
    const pending = deferred<BrowserSnapshot>()
    const create = vi.spyOn(api.browser, 'create').mockImplementation(async (regionId, url) => {
      const state = useAppStore.getState()
      const group = state.layouts.workspace?.groups.find(({ id }) => id === 'pane')
      const pendingTab = Object.values(state.tabs).find((tab) => (
        tab.id !== origin.tabId && tab.regions[regionId]?.kind === 'launcher'
      ))
      expect(group?.activeTabId).toBe(pendingTab?.id)
      expect(group?.tabOrder).toContain(pendingTab?.id)
      expect(url).toBe('https://example.com/docs')
      return await pending.promise
    })

    const opening = useAppStore.getState().openHttpLink(origin, 'https://example.com/docs', 'tab')
    const pendingTab = Object.values(useAppStore.getState().tabs).find((tab) => tab.id !== origin.tabId)!
    const regionId = pendingTab.layout.activeRegionId
    expect(pendingTab).toMatchObject(location)
    expect(pendingTab.regions[regionId]).toMatchObject({ kind: 'launcher', workspaceId: 'workspace' })

    pending.resolve(browserSnapshot(regionId, 'https://example.com/docs'))
    await opening

    expect(useAppStore.getState().tabs[pendingTab.id]).toMatchObject(location)
    expect(create).toHaveBeenCalledWith(regionId, 'https://example.com/docs', origin.workspaceId, undefined, undefined)
    expect(useAppStore.getState().tabs[pendingTab.id]?.regions[regionId]).toMatchObject({
      kind: 'browser',
      browserId: regionId,
      url: 'https://example.com/docs'
    })
  })

  it.each([
    ['left', 'horizontal', 'first'],
    ['right', 'horizontal', 'second'],
    ['up', 'vertical', 'first'],
    ['down', 'vertical', 'second']
  ] as const)(
    'opens %s in a new Browser Region on the requested split side',
    async (destination, axis, addedSide) => {
      const origin = setupOrigin()
      const create = vi.spyOn(api.browser, 'create').mockImplementation(async (id, url) => (
        browserSnapshot(id, url)
      ))

      await useAppStore.getState().openHttpLink(origin, 'https://example.com/path', destination)

      const tab = useAppStore.getState().tabs[origin.tabId!]!
      const browser = workbenchSurfaces(tab).find((surface) => surface.kind === 'browser')!
      expect(create).toHaveBeenCalledWith(browser.regionId, 'https://example.com/path', origin.workspaceId, undefined, undefined)
      expect(tab.layout.activeRegionId).toBe(browser.regionId)
      expect(tab.layout.root).toMatchObject({ type: 'split', direction: axis })
      if (tab.layout.root.type !== 'split') throw new Error('Expected split layout')
      expect(tab.layout.root[addedSide]).toEqual({ type: 'leaf', regionId: browser.regionId })
      expect(tab.layout.root[addedSide === 'first' ? 'second' : 'first']).toEqual({
        type: 'leaf',
        regionId: origin.regionId
      })
    }
  )

  it.each([
    [{ workspaceId: 'workspace', tabGroupId: 'pane' }, 'missing identity'],
    [{
      workspaceId: 'workspace',
      tabGroupId: 'pane',
      tabId: 'terminal-tab',
      regionId: 'missing-region'
    }, 'stale Region']
  ] as const)('rejects a directional destination with a %s origin', async (partialOrigin, reason) => {
    setupOrigin()
    const create = vi.spyOn(api.browser, 'create')

    await expect(useAppStore.getState().openHttpLink(
      partialOrigin,
      'https://example.com/',
      'right'
    )).rejects.toThrow(reason === 'missing identity' ? 'Directional link destinations require' : 'The original link Region is unconfirmed')

    expect(create).not.toHaveBeenCalled()
    expect(workbenchSurfaces(useAppStore.getState().tabs['terminal-tab']!)).toHaveLength(1)
  })

  it.each(['before opening', 'during creation'] as const)('keeps a new Browser when a sibling is closing %s', async stage => {
    const origin = setupOrigin(), tabId = origin.tabId!
    const create = vi.spyOn(api.browser, 'create').mockImplementation(async (id, url) => browserSnapshot(id, url))
    const close = vi.spyOn(api.browser, 'close').mockResolvedValue(undefined)
    await useAppStore.getState().openHttpLink(origin, 'https://example.test/page', 'right')
    const sibling = create.mock.calls[0]![0]
    const reserve = () => useAppStore.setState({ closingWorkbenchViews: {
      [tabId]: { tabId, regionId: sibling, reservedSessionIds: [] }
    } })
    if (stage === 'before opening') reserve()
    const opening = useAppStore.getState().openHttpLink(origin, 'https://example.test/page', 'down')
    if (stage === 'during creation') reserve()
    await opening
    const page = create.mock.calls[1]![0]
    expect(page).not.toBe(sibling)
    const tab = useAppStore.getState().tabs[tabId]!
    expect(tab.regions[page]).toMatchObject({ kind: 'browser', browserId: page })
    expect(tab.regions[sibling]).toMatchObject({ kind: 'browser', browserId: sibling })
    expect(close).not.toHaveBeenCalled()
  })

  it.each(['tab', 'origin'] as const)('does not split the closing %s to open a Browser', async kind => {
    const origin = setupOrigin(), tabId = origin.tabId!
    const create = vi.spyOn(api.browser, 'create')
    useAppStore.setState({ closingWorkbenchViews: {
      [tabId]: { tabId, ...(kind === 'origin' ? { regionId: origin.regionId! } : {}), reservedSessionIds: [] }
    } })
    await expect(useAppStore.getState().openHttpLink(origin, 'https://example.test/page', 'right')).rejects.toThrow()
    expect(create).not.toHaveBeenCalled()
    expect(Object.keys(useAppStore.getState().tabs[tabId]!.regions)).toEqual([origin.regionId])
  })

  it.each(['tab', 'launcher'] as const)('does not publish a late page into its closing %s', async kind => {
    const origin = setupOrigin(), tabId = origin.tabId!
    const create = vi.spyOn(api.browser, 'create').mockImplementation(async (id, url) => browserSnapshot(id, url))
    const close = vi.spyOn(api.browser, 'close').mockResolvedValue(undefined)
    const opening = useAppStore.getState().openHttpLink(origin, 'https://example.test/page', 'right')
    const regionId = create.mock.calls[0]![0]
    useAppStore.setState({ closingWorkbenchViews: {
      [tabId]: { tabId, ...(kind === 'launcher' ? { regionId } : {}), reservedSessionIds: [] }
    } })
    await opening
    expect(close).toHaveBeenCalledExactlyOnceWith(regionId)
    expect(useAppStore.getState().tabs[tabId]!.regions[regionId]?.kind).toBe('launcher')
  })

  it('never attaches or closes a different Browser returned for the link', async () => {
    const origin = setupOrigin()
    const original = useAppStore.getState().tabs[origin.tabId!]!
    vi.spyOn(api.browser, 'create').mockResolvedValue(browserSnapshot('foreign', 'https://other.example/'))
    const close = vi.spyOn(api.browser, 'close').mockResolvedValue()

    await expect(useAppStore.getState().openHttpLink(origin, 'https://example.com/', 'right')).rejects.toThrow('another Browser')
    expect(close).not.toHaveBeenCalled()
    expect(useAppStore.getState().tabs[origin.tabId!]).toEqual(original)
  })

  it('keeps an attached Browser when a second acquisition returns for the same Launcher', async () => {
    const origin = setupOrigin()
    const pending = deferred<BrowserSnapshot>()
    vi.spyOn(api.browser, 'create').mockReturnValueOnce(pending.promise)
      .mockImplementationOnce(async (id, url) => browserSnapshot(id, url))
    const close = vi.spyOn(api.browser, 'close').mockResolvedValue()
    const opening = useAppStore.getState().openHttpLink(origin, 'https://example.com/', 'right')
    const tabId = origin.tabId!
    const { regionId } = workbenchSurfaces(useAppStore.getState().tabs[tabId]!).find(surface => surface.kind === 'launcher')!
    await useAppStore.getState().createBrowser('pane', { tabId, regionId }, 'https://example.com/')
    pending.resolve(browserSnapshot(regionId, 'https://example.com/'))
    await expect(opening).rejects.toThrow('already attached')
    expect(close).not.toHaveBeenCalled()
    expect(useAppStore.getState().tabs[tabId]!.regions[regionId]).toMatchObject({ kind: 'browser', browserId: regionId })
  })

  it.each(['updated', 'closed'] as const)('still observes %s for a pending acquisition when another fails', async outcome => {
    const origin = setupOrigin()
    const first = deferred<BrowserSnapshot>(), second = deferred<BrowserSnapshot>()
    vi.spyOn(api.browser, 'create').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const close = vi.spyOn(api.browser, 'close').mockResolvedValue()
    const app = useAppStore.getState()
    const opening = app.openHttpLink(origin, 'https://example.com/', 'right')
    const tabId = origin.tabId!
    const { regionId } = workbenchSurfaces(useAppStore.getState().tabs[tabId]!).find(surface => surface.kind === 'launcher')!
    const competing = app.createBrowser('pane', { tabId, regionId }, 'https://example.com/')
    second.reject(new Error('Failed acquisition'))
    await expect(competing).rejects.toThrow('Failed acquisition')
    const reply = browserSnapshot(regionId, 'https://example.com/')
    app.applyBrowserEvent(outcome === 'updated'
      ? { type: 'updated', browser: { ...reply, title: 'Published' } }
      : { type: 'closed', id: regionId })
    first.resolve(reply)
    if (outcome === 'updated') {
      await opening
      expect(useAppStore.getState().tabs[tabId]!.regions[regionId]).toMatchObject({ kind: 'browser', title: 'Published' })
    } else {
      await expect(opening).rejects.toThrow('closed')
      expect(useAppStore.getState().tabs[tabId]!.regions[regionId]).toBeUndefined()
    }
    expect(close).not.toHaveBeenCalled()
  })

  it('closes a late Browser instead of replacing a competing owner in the same Region', async () => {
    const origin = setupOrigin()
    const pending = deferred<BrowserSnapshot>()
    vi.spyOn(api.browser, 'create').mockImplementation(async () => await pending.promise)
    const close = vi.spyOn(api.browser, 'close').mockResolvedValue()

    const opening = useAppStore.getState().openHttpLink(origin, 'https://example.com/', 'right')
    const plannedTab = useAppStore.getState().tabs[origin.tabId!]!
    const pendingSurface = workbenchSurfaces(plannedTab).find(({ kind }) => kind === 'launcher')!
    const competitor = { ...pendingSurface }
    useAppStore.setState((state) => ({
      tabs: {
        ...state.tabs,
        [plannedTab.id]: replaceWorkbenchRegion(state.tabs[plannedTab.id]!, pendingSurface.regionId, competitor)
      }
    }))

    pending.resolve(browserSnapshot(pendingSurface.regionId, 'https://example.com/'))
    await opening

    expect(close).toHaveBeenCalledExactlyOnceWith(pendingSurface.regionId)
    expect(useAppStore.getState().tabs[plannedTab.id]?.regions[pendingSurface.regionId]).toBe(competitor)
  })

  it.each(['tab', 'right'] as const)(
    'rolls back only its pending %s destination when Browser creation fails',
    async (destination: Extract<OpenDestination, 'tab' | 'right'>) => {
      const origin = setupOrigin()
      const originalTab = useAppStore.getState().tabs[origin.tabId!]!
      vi.spyOn(api.browser, 'create').mockRejectedValue(new Error('browser create failed'))

      await expect(useAppStore.getState().openHttpLink(
        origin,
        'https://example.com/',
        destination
      )).rejects.toThrow('browser create failed')

      const state = useAppStore.getState()
      expect(Object.keys(state.tabs)).toEqual([origin.tabId])
      expect(state.tabs[origin.tabId!]).toEqual(originalTab)
      expect(state.layouts.workspace?.groups[0]).toMatchObject({
        id: 'pane',
        tabOrder: [origin.tabId],
        activeTabId: origin.tabId
      })
    }
  )

  it('reports both the lost owner and Browser cleanup failure without touching its competitor', async () => {
    const origin = setupOrigin()
    const pending = deferred<BrowserSnapshot>()
    vi.spyOn(api.browser, 'create').mockImplementation(async () => await pending.promise)
    vi.spyOn(api.browser, 'close').mockRejectedValue(new Error('browser close failed'))

    const opening = useAppStore.getState().openHttpLink(origin, 'https://example.com/', 'down')
    const plannedTab = useAppStore.getState().tabs[origin.tabId!]!
    const pendingSurface = workbenchSurfaces(plannedTab).find(({ kind }) => kind === 'launcher')!
    const competitor = { ...pendingSurface }
    useAppStore.setState((state) => ({
      tabs: {
        ...state.tabs,
        [plannedTab.id]: replaceWorkbenchRegion(state.tabs[plannedTab.id]!, pendingSurface.regionId, competitor)
      }
    }))

    pending.resolve(browserSnapshot(pendingSurface.regionId, 'https://example.com/'))
    await expect(opening).rejects.toThrow(
      'Browser launch owner disappeared before it could attach. Cleanup also failed: browser close failed'
    )

    expect(useAppStore.getState().error).toBe(
      'Browser launch owner disappeared before it could attach. Cleanup also failed: browser close failed'
    )
    expect(useAppStore.getState().tabs[plannedTab.id]?.regions[pendingSurface.regionId]).toBe(competitor)
  })
})
