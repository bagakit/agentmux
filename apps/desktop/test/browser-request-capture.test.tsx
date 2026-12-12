// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { collectBrowserHar } from '../../../packages/browser/src/browser-har-capture'
import { createClientUiRoot } from './helpers/client-ui-render'
import type { AgentMuxPreloadApi } from '../src/shared/contracts'

const wire = vi.hoisted(() => ({ api: null as AgentMuxPreloadApi | null, invoke: vi.fn(), notify: null as (() => void) | null }))
vi.mock('electron', () => ({
  app: { once: vi.fn(), off: vi.fn() }, BrowserWindow: {}, dialog: {}, webFrame: {},
  contextBridge: { exposeInMainWorld(_key: string, api: AgentMuxPreloadApi) { wire.api = api } },
  ipcRenderer: { invoke: wire.invoke, on: vi.fn(), off: vi.fn(), send: vi.fn() }
}))
import '../src/preload/index'
import { registerBrowserTrafficIpc } from '../src/main/browser-traffic-ipc'
import { api } from '../src/renderer/src/lib/api'
import { BrowserTrafficPanel } from '../src/renderer/src/components/BrowserTrafficPanel'

it('filters retained requests before paging in both the live and stopped capture', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const collector = collectBrowserHar()
  const attach = vi.fn(async () => ({
    startedAt: collector.startedAt,
    snapshot: (limit?: number) => collector.snapshot(null, undefined, limit),
    finish: async () => collector.snapshot(null)
  }))
  const add = (index: number) => collector.observe('Network.requestWillBeSent', {
    requestId: String(index), request: { method: 'GET', url: `https://demo.example.test/request-${index}` },
    timestamp: index, wallTime: index
  })
  const handlers = new Map<string, (...args: any[]) => unknown>()
  const shutdown = registerBrowserTrafficIpc({ browsers: {
    trafficTargets: () => [{ id: 'page', url: 'https://demo.example.test/', title: 'Original page' }],
    openTrafficCapture: attach
  }, changed: () => wire.notify?.(), handle: (name, listener) => handlers.set(name, listener) })
  wire.invoke.mockImplementation(async (name: string, ...args: unknown[]) => handlers.get(name)!({}, ...args))
  vi.spyOn(api.browser, 'onTrafficChanged').mockImplementation(listener => {
    wire.notify = listener
    return () => { wire.notify = null }
  })
  vi.spyOn(api.browser, 'trafficTargets').mockImplementation(wire.api!.browser.trafficTargets)
  vi.spyOn(api.browser, 'startTraffic').mockImplementation(wire.api!.browser.startTraffic)
  vi.spyOn(api.browser, 'stopTraffic').mockImplementation(wire.api!.browser.stopTraffic)
  vi.spyOn(api.browser, 'inspectTraffic').mockImplementation(wire.api!.browser.inspectTraffic)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createClientUiRoot(host)
  const click = (label: string) => act(async () => {
    const button = [...host.querySelectorAll('button')].find(node => node.textContent?.trim() === label)
    expect(button, label).toBeDefined()
    button!.click()
  })
  const rows = () => [...host.querySelectorAll<HTMLButtonElement>('.browser-traffic__requests button')]
  const type = (query: string) => act(async () => {
    const field = host.querySelector<HTMLInputElement>('input[type="search"]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, query)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  try {
    await act(async () => root.render(<BrowserTrafficPanel browserId="page" visible onClose={vi.fn()} />))
    await click('Record requests')
    for (let i = 0; i <= 80; i++) add(i)
    await act(async () => wire.notify?.())
    expect(rows()).toHaveLength(80)
    expect(rows()[0]!.title).toContain('/request-1')
    expect(host.textContent).toContain('2–81 of 81')
    await type('request-0')
    expect(rows().map(row => row.title)).toEqual(['https://demo.example.test/request-0'])
    await act(async () => rows()[0]!.click())
    await type('')
    expect(host.querySelector('.browser-traffic__detail')?.textContent).toContain('/request-0')
    expect(host.textContent).toContain('1–1 of 81')
    await click('Newer')
    expect(rows()).toHaveLength(80)
    await click('Stop')
    await click('Older')
    expect(rows()).toHaveLength(1)
    expect(rows()[0]!.title).toContain('/request-0')
    await type('does not exist')
    expect(rows()).toHaveLength(0)
    await type('request-0')
    expect(rows()[0]!.title).toContain('/request-0')
    expect(attach).toHaveBeenCalledOnce()
    await act(async () => root.render(<BrowserTrafficPanel browserId="page" visible={false} onClose={vi.fn()} />))
    expect(wire.notify).toBeNull()
    for (const call of vi.mocked(api.browser.inspectTraffic).mock.results) {
      expect((await call.value)?.rows.length ?? 0).toBeLessThanOrEqual(80)
    }
  } finally {
    await act(async () => root.unmount())
    await shutdown()
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
