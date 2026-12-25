// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { AgentMuxPreloadApi } from '../src/shared/contracts'
import type { StorageObservation } from '../src/shared/storage-observation'
import type { ProcessResourceSampler } from '../src/main/process-resource-sampler'
import { createResourceMetricsPort } from '../src/main/resource-usage-control'
import { registerPerformanceCaptureIpc } from '../src/main/performance-capture-ipc'

const bridge = vi.hoisted(() => ({ api: null as AgentMuxPreloadApi | null, invoke: vi.fn() }))
vi.mock('electron', () => ({ contextBridge: { exposeInMainWorld(_key: string, value: AgentMuxPreloadApi) { bridge.api = value } },
  ipcRenderer: { invoke: bridge.invoke, on: vi.fn(), off: vi.fn(), removeListener: vi.fn(), send: vi.fn() }, webFrame: {} }))
import '../src/preload/index'

it('routes Storage through the same application observer across window disposal, without resource polling', async () => {
  const value: StorageObservation = { latest: null, previous: null, scanning: false, scannedFiles: 0, error: null }
  const storage = { inspectStorage: vi.fn(async ({ refresh }: { refresh?: boolean }) => {
    if (refresh) value.scanning = true
    return value
  }) }
  const subscribe = vi.fn()
  const window = () => createResourceMetricsPort({ storage, sampler: { subscribe } as unknown as ProcessResourceSampler, currentWindow: () => null })
  const first = window(), second = window()
  const handlers = new Map<string, (event: never, input: unknown) => unknown>()
  registerPerformanceCaptureIpc(first, (name, handler) => handlers.set(name, handler))
  bridge.invoke.mockImplementation((name: string, raw: unknown) => handlers.get(name)!({} as never, raw))
  const api = bridge.api!.performance
  await expect(api.storage('read')).resolves.toMatchObject({ scanning: false })
  await expect(bridge.invoke('metrics:storage', { refresh: true, path: '/' })).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  await expect(api.storage('refresh')).resolves.toMatchObject({ scanning: true })
  first.dispose()
  await expect(api.storage('refresh')).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  await expect(second.inspectStorage!({})).resolves.toMatchObject({ scanning: true })
  expect(storage.inspectStorage.mock.calls.map(([input]) => input)).toEqual([{ refresh: false }, { refresh: true }, {}])
  expect(subscribe).not.toHaveBeenCalled()
  second.dispose()
})
