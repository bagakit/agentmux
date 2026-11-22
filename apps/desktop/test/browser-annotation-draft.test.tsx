// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { BrowserToolsPanel } from '../src/renderer/src/components/BrowserToolsPanel'
import { api } from '../src/renderer/src/lib/api'
import { formatBrowserAnnotationsContext, type BrowserAnnotation } from '../src/renderer/src/lib/browser-annotations'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { prepareRendererUpdate, useAppStore } from '../src/renderer/src/store'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { historySourcesReader, providerCatalogReader } from './helpers/startup-observation-api-fixture'

// These sibling panels do not read or write annotation drafts.
vi.mock('../src/renderer/src/components/BrowserProfilesPanel', () => ({ BrowserProfilesPanel: () => null }))
vi.mock('../src/renderer/src/components/BrowserToolbarPreferences', () => ({ BrowserToolbarPreferences: () => null }))

const dom = composerDOM()

it.each([
  { tagName: 'button', role: 'button', page: 'form', extraTarget: false },
  { tagName: 'h2', role: 'heading', page: 'article', extraTarget: true }
])('adds current annotations to the original writable draft from a $page without sending', async ({ tagName, role, page, extraTarget }) => {
  const b = await owningBridge()
  let stop: (() => void) | undefined
  try {
    const original = composerSession('original-agent')
    original.processState = 'exited'
    original.status = { state: 'exited', source: 'run-process', observedAt: 2,
      continuity: 'unavailable', continuityReason: 'native-conversation-absent' }
    const sessions = extraTarget ? [original, composerSession('other-agent', 'claude')] : [original]
    const workspace = composerConfig.workspaces[0]!
    const beforeDrafts = { [original.id]: 'Keep the original draft', 'other-agent': 'Leave the other draft alone' }
    await b.workbenchUserState.write(JSON.stringify({ version: 1, state: {} }))
    vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => bridge.api!.ui.readWorkbenchState())
    vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(value => bridge.api!.ui.writeWorkbenchState(value))
    vi.spyOn(api.ui, 'importWorkbenchState').mockImplementation(value => bridge.api!.ui.importWorkbenchState(value))
    vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
    vi.spyOn(api.config, 'get').mockResolvedValue(composerConfig)
    vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
    vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
    vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions, timelines: {}, recoveryCandidates: [] })
    const send = vi.spyOn(api.sessions, 'submitPrompt')
    const resume = vi.spyOn(api.sessions, 'resume')
    const start = vi.spyOn(api.sessions, 'launchAgent')
    stop = await useAppStore.getState().initialize()

    const target = createWorkbenchTab('original-tab', { kind: 'agent', phase: 'attached', workspaceId: workspace.id,
      regionId: 'original-region', sessionId: original.id })
    const url = `https://example.invalid/${page}`
    const browser = createWorkbenchTab('browser-tab', { kind: 'browser', regionId: 'browser-region', workspaceId: workspace.id,
      id: 'browser', browserId: 'browser', navigationId: page, profileId: 'default', mode: 'normal', url, title: page,
      viewport: 'responsive', loading: false, canGoBack: false, canGoForward: false, error: null, driving: false, appLinkPrompt: null })
    const annotation: BrowserAnnotation = { id: 'current', workspaceId: workspace.id, browserId: 'browser', navigationId: page,
      note: `Inspect this ${role}`, selection: { browserId: 'browser', navigationId: page, pageUrl: url, pageTitle: page,
        tagName, role, accessibleName: 'Original element', selector: `main > ${tagName}`, text: 'Original element',
        nearbyText: [], attributes: {}, html: `<${tagName}>Original element</${tagName}>`,
        rectViewport: { x: 0, y: 0, width: 20, height: 20 }, rectPage: { x: 0, y: 0, width: 20, height: 20 }, isFixed: false } }
    const stale = { ...annotation, id: 'stale', navigationId: 'previous', note: 'Stale notes must stay out' }
    useAppStore.setState({ loading: false, config: composerConfig, sessions,
      tabs: { [target.id]: target, [browser.id]: browser }, layouts: { [workspace.id]: createWorkspaceLayout('group', [target.id, browser.id]) },
      activeWorkspaceId: workspace.id, browserAnnotationsByBrowserId: { browser: [annotation, stale] },
      agentComposerDrafts: beforeDrafts, agentSteerQueues: {} })
    await prepareRendererUpdate()
    expect(JSON.parse((await b.workbenchUserState.read())!).state.agentComposerDrafts).toEqual(beforeDrafts)

    await dom.render(<BrowserToolsPanel workspace={workspace} />)
    const select = dom.container.querySelector<HTMLSelectElement>('.browser-annotations select')!
    const add = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Add to Composer'))!
    expect(select.querySelector(`option[value="${original.id}"]`), 'Ended Agent still owns an editable draft').not.toBeNull()
    expect(dom.container.textContent).toContain('Add current-page notes to an Agent’s draft.')
    if (extraTarget) {
      expect(add.disabled).toBe(true)
      await act(async () => add.click())
      expect(dom.draft(original.id)).toBe(beforeDrafts[original.id])
      await act(async () => { select.value = original.id; select.dispatchEvent(new Event('change', { bubbles: true })) })
    }
    expect(add.disabled).toBe(false)
    await act(async () => add.click())
    const expected = { ...beforeDrafts, [original.id]: beforeDrafts[original.id] + '\n\n' + formatBrowserAnnotationsContext([annotation]) }
    expect(useAppStore.getState().agentComposerDrafts).toEqual(expected)
    expect(useAppStore.getState().agentSteerQueues).toEqual({})
    expect(send).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()

    await prepareRendererUpdate()
    const saved = await new WorkbenchUserStateStore(b.workbenchUserState.path).read()
    expect(JSON.parse(saved!).state.agentComposerDrafts).toEqual(expected)
  } finally {
    await dom.render(null)
    stop?.()
    await b.dispose()
  }
})
