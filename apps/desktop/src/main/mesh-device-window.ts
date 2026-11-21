import { BrowserWindow } from 'electron'
import { meshDevicePartition } from './mesh-device-partition.js'
import { join } from 'node:path'
import { connectionOfferUrl } from '@agentmux/relay/offer'
import type { RuntimeController } from './runtime-controller.js'
import { readMeshDeviceLink } from '../shared/mesh-device-link.js'

const windows = new Map<string, { window: BrowserWindow; loaded: Promise<void> }>()

export function existingMeshDeviceWindow(url: string): BrowserWindow | undefined {
  const window = windows.get(url)?.window
  return window && !window.isDestroyed() ? window : undefined
}

/** Each endpoint retains its original device credential and workface in this Desktop profile. */
export async function openMeshDeviceWindow(input: string, directory = join(import.meta.dirname, '../mobile')): Promise<void> {
  const { url, offer } = readMeshDeviceLink(input)
  return openDeviceWindow(url, offer.serverId, meshDevicePartition(offer), { link: url }, directory)
}

export async function openRemoteView(runtime: Pick<RuntimeController, 'openRemoteHostView' | 'callHostRoute'>, input: unknown, directory = join(import.meta.dirname, '../mobile')): Promise<void> {
  if (typeof input === 'string') return openMeshDeviceWindow(input, directory)
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Choose a saved device in Mesh.')
  const target = input as Record<string, unknown>
  const expected = typeof target.expectedRuntimeId === 'string' && target.expectedRuntimeId ? target.expectedRuntimeId : undefined
  if (typeof target.hostId === 'string' && Object.keys(target).every(key => key === 'hostId' || key === 'expectedRuntimeId') &&
    (target.expectedRuntimeId === undefined || expected)) {
    const view = await runtime.openRemoteHostView(target.hostId, expected)
    const id = 'host:' + view.runtimeId
    return openDeviceWindow(id, view.runtimeId, 'persist:amux-remote-host-' + encodeURIComponent(view.runtimeId),
      { runtime: view.runtimeId }, directory, view)
  }
  if (typeof target.relayEdgeId === 'string' && expected && Object.keys(target).every(key => key === 'relayEdgeId' || key === 'expectedRuntimeId')) {
    const local = await runtime.callHostRoute({ hostId: 'local' }, 'route.identity', {})
    const settings = await runtime.callHostRoute({ hostId: 'local', expectedRuntimeId: local.runtimeId }, 'route.inspect', {})
    const edge = settings.relayEdges?.find(edge => edge.edgeId === target.relayEdgeId && edge.target.runtimeId === expected)
    if (!edge) throw new Error('This saved Relay route needs verification. Add a device access link from the original device or check the saved route.')
    const origin = (edge.offer.relay.useTls ? 'https://' : 'http://') + edge.offer.relay.endpoint
    return openMeshDeviceWindow(connectionOfferUrl(origin, edge.offer), directory)
  }
  throw new Error('Choose a verified device connection in Mesh.')
}

async function openDeviceWindow(url: string, title: string, partition: string, input: Record<string, string>, directory: string,
  host?: Awaited<ReturnType<RuntimeController['openRemoteHostView']>>): Promise<void> {
  const existing = windows.get(url)
  if (existing && !existing.window.isDestroyed()) {
    await existing.loaded
    existing.window.show(); existing.window.focus()
    return
  }
  const window = new BrowserWindow({ title: 'Remote View · ' + title, width: 1060, height: 760, show: false,
    webPreferences: { partition, ...(host ? { preload: join(import.meta.dirname, '../preload/remote-view.cjs') } : {}), sandbox: true, contextIsolation: true, nodeIntegration: false } })
  window.once('closed', () => { if (windows.get(url)?.window === window) windows.delete(url) })
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('will-redirect', event => event.preventDefault())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  try {
    const entry = join(directory, 'device.html')
    host?.attach(window, entry)
    const loaded = window.loadFile(entry, { hash: new URLSearchParams(input).toString() })
    windows.set(url, { window, loaded })
    await loaded
    window.show()
  } catch (cause) {
    if (!window.isDestroyed()) window.destroy()
    throw cause
  }
}
