// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { AgentMuxPreloadApi } from '../src/shared/contracts'
const bridge = vi.hoisted(() => ({ api: null as AgentMuxPreloadApi | null, invoke: vi.fn() }))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (_key: string, api: AgentMuxPreloadApi) => { bridge.api = api } },
  ipcRenderer: { invoke: bridge.invoke, on: vi.fn(), removeListener: vi.fn() },
  webFrame: { getZoomFactor: () => 1 }
}))
import '../src/preload/index'

it('carries the selected original recording reference and returns the native cancel receipt', async () => {
  const api = bridge.api!.browser
  const ref = { browserId: 'original-browser', id: 'recording', revision: 7 }
  bridge.invoke.mockResolvedValueOnce({ drafts: [ref] }).mockResolvedValueOnce(ref).mockResolvedValueOnce(false)
  expect(await api.listDemonstrations()).toEqual({ drafts: [ref] })
  expect(await api.inspectDemonstration(ref)).toEqual(ref)
  expect(await api.discardDemonstration(ref)).toBe(false)
  expect(bridge.invoke.mock.calls).toEqual([
    ['browser:listDemonstrations'], ['browser:inspectDemonstration', ref], ['browser:discardDemonstration', ref]
  ])
})
