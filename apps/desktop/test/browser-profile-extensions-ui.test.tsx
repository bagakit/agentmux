// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { AgentMuxPreloadApi, AgentMuxDesktopApi } from '../src/shared/contracts'
import { BROWSER_PROFILE_RESULT_METHODS, ipcResult, unwrapIpcResultMethods } from '../src/shared/ipc-result'

const bridge = vi.hoisted(() => ({ api: null as AgentMuxPreloadApi | null, invoke: vi.fn(), discard: vi.fn() }))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (_key: string, api: AgentMuxPreloadApi) => { bridge.api = api } },
  ipcRenderer: { invoke: bridge.invoke, on: vi.fn(), removeListener: vi.fn() }, webFrame: { getZoomFactor: () => 1 }
}))
import '../src/preload/index'
vi.mock('../src/renderer/src/lib/api', () => ({
  api: { browser: { get discardProfileExtensionReview() { return bridge.discard } }, ui: { chooseFiles: async () => ['extension.zip'] } }
}))
vi.mock('../src/renderer/src/lib/browser-profiles', () => ({ browserProfiles: { refresh: vi.fn() } }))
import { api } from '../src/renderer/src/lib/api'
import { BrowserProfileExtensions } from '../src/renderer/src/components/settings/BrowserProfileExtensions'

it('closes only the original extension review via the typed preload and keeps failed cleanup retryable', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const profile = { id: 'profile', revision: 'revision', label: 'Work', createdAt: 1, isDefault: true, source: null }
  const host = document.createElement('div'), root = createRoot(host)
  const renderer = unwrapIpcResultMethods(bridge.api!.browser as never, BROWSER_PROFILE_RESULT_METHODS) as AgentMuxDesktopApi['browser']
  Object.assign(api.browser, {
    listProfileExtensions: async () => ({ profileId: profile.id, profileRevision: profile.revision, extensions: [], pending: [] }),
    prepareProfileExtension: async (profileId: string, expectedRevision: string, reviewId: string) => ({
      profileId, expectedRevision, reviewId, name: 'Sample', source: { label: 'Package' }, version: '1',
      permissions: { api: [], hosts: [], contentScripts: [], optional: [] }
    })
  })
  bridge.discard.mockImplementation(renderer.discardProfileExtensionReview)
  bridge.invoke.mockResolvedValueOnce(await ipcResult(() => { throw new Error('Cleanup unconfirmed') }))
    .mockResolvedValue(await ipcResult(() => undefined))
  const click = async (name: string) => {
    const button = [...host.querySelectorAll('button')].find(b => b.textContent?.includes(name))
    expect(button, name).toBeDefined()
    await act(async () => button!.click())
  }
  try {
    await act(async () => root.render(<BrowserProfileExtensions profile={profile} />))
    await click('Extensions')
    await click('Add package')
    await click('Close review')
    expect(bridge.invoke).toHaveBeenCalledExactlyOnceWith('browser:discardProfileExtensionReview', profile.id, expect.any(String))
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Cleanup unconfirmed')
    const review = bridge.invoke.mock.calls[0]![2]
    await click('Close review')
    expect(bridge.invoke).toHaveBeenNthCalledWith(2, 'browser:discardProfileExtensionReview', profile.id, review)
    expect(host.textContent).not.toContain('Review installation')
    expect(bridge.invoke).toHaveBeenCalledTimes(2)
    await click('Add package')
    await click('Add package')
    expect(bridge.invoke).toHaveBeenCalledTimes(3)
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals() }
  expect(bridge.invoke).toHaveBeenCalledTimes(4)
  expect(new Set(bridge.invoke.mock.calls.map(args => args[2])).size).toBe(3)
})
