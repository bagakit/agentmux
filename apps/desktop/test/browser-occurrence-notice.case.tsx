// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { WorkbenchBrowserPresentation } from '../src/renderer/src/components/BrowserPresentationStage'
import { BrowserPane } from '../src/renderer/src/components/BrowserPane'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createClientUiRoot } from './helpers/client-ui-render'

it('keeps concurrent preview notices in their own Browser workfaces when one workface closes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const initial = useAppStore.getState()
  const config = await api.config.get()
  const page = await api.browser.create('shared-page', 'https://example.invalid/page', 'workspace')
  const tab = { ...page, kind: 'browser' as const, browserId: page.id, regionId: 'region', workspaceId: 'workspace' }
  function presentation(groupId: string): WorkbenchBrowserPresentation {
    const hostId = `browser-${groupId}`
    const location = { displayWorkspaceId: tab.workspaceId, tabId: 'tab', regionId: tab.regionId, groupId }
    return { stageHostId: hostId, occurrence: { presentationId: hostId, location },
      active: true, visible: true, yieldToFocusRing: false,
      target: { hostId, reference: location, surface: 'space', active: true, visible: true } }
  }
  const original = presentation('original'), secondary = presentation('secondary')
  const register = vi.spyOn(api.browser, 'registerPresentation').mockImplementation(request =>
    request.occurrence.presentationId === original.occurrence.presentationId
      ? Promise.reject(new Error('Original preview receiver unavailable'))
      : new Promise(() => {}))
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 720, 480))
  const event = vi.spyOn(api.browser, 'onPresentationEvent').mockReturnValue(() => {})
  useAppStore.setState({ config, toolsOpen: false })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createClientUiRoot(container)
  const render = async (presentations: WorkbenchBrowserPresentation[]) => {
    await act(async () => root.render(<>
      <div id={secondary.stageHostId} />
      <BrowserPane tab={tab} visible presentations={presentations} presentationTargetId={original.target.hostId}
        renderPresentationFrame={content => content} onRegionClose={() => {}} />
    </>))
  }
  const notice = (workface: WorkbenchBrowserPresentation) => {
    const stage = container.querySelector(`[data-browser-presentation-id="${workface.occurrence.presentationId}"]`)
    const toolbar = stage?.closest('.browser-surface')?.querySelector('.browser-toolbar')
    expect(toolbar).toBeDefined()
    return [...toolbar!.querySelectorAll<HTMLButtonElement>('.browser-presentation-notice > button')].map(button => button.title)
  }
  try {
    await render([original, secondary])
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(new Set(register.mock.calls.map(([request]) => request.occurrence.presentationId))).toEqual(new Set([
        original.occurrence.presentationId, secondary.occurrence.presentationId
      ]))
    })
    expect(notice(original)).toEqual(['Page connection needs attention'])
    expect(notice(secondary)).toEqual(['Connecting page preview'])
    await render([original])
    expect(container.querySelector(`[data-browser-presentation-id="${secondary.occurrence.presentationId}"]`)).toBeNull()
    expect(notice(original)).toEqual(['Page connection needs attention'])
  } finally {
    await act(async () => root.unmount())
    container.remove()
    useAppStore.setState(initial, true)
    register.mockRestore(); geometry.mockRestore(); event.mockRestore()
    vi.unstubAllGlobals()
  }
})
