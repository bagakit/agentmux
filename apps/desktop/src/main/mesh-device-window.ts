import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { meshDevicePartition } from './mesh-device-partition.js'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { connectionOfferUrl, readPinnedConnectionOffer } from '@agentmux/relay/offer'
import type { RuntimeController } from './runtime-controller.js'
import { meshDeviceMapId, readMeshDeviceLink, readPinnedMeshDeviceLink, type RemoteViewOpeningReceipt } from '../shared/mesh-device-link.js'

const windows = new Map<string, { window: BrowserWindow; loaded: Promise<RemoteViewOpeningReceipt | undefined> }>()
type DeviceOpening = { expectedRuntimeId?: string; links: string[] }
// Shared wait for the packaged document and its original workface admission.
const WORKFACE_OPEN_WAIT_MS = 15_000

export async function resolvePinnedMeshDeviceLink(input: string): Promise<string> {
  const pinned = readPinnedMeshDeviceLink(input)
  if (!pinned) throw new Error('Choose an original pinned access link.')
  const offer = await readPinnedConnectionOffer(pinned.url, pinned.pin, AbortSignal.timeout(WORKFACE_OPEN_WAIT_MS))
  return connectionOfferUrl(new URL(pinned.url).origin, offer)
}

export function existingMeshDeviceWindow(url: string): BrowserWindow | undefined {
  const window = windows.get(url)?.window
  return window && !window.isDestroyed() ? window : undefined
}

/** Each endpoint retains its original device credential and workface in this Desktop profile. */
export async function openMeshDeviceWindow(input: string, directory = join(import.meta.dirname, '../mobile')): Promise<void> {
  const { url, offer } = readMeshDeviceLink(input)
  await openDeviceWindow(url, offer.serverId, meshDevicePartition(offer), { link: url }, directory)
}

export async function openRemoteView(runtime: Pick<RuntimeController, 'openRemoteHostView' | 'callHostRoute'>, input: unknown, directory = join(import.meta.dirname, '../mobile')): Promise<RemoteViewOpeningReceipt | undefined> {
  if (typeof input === 'string') { await openMeshDeviceWindow(input, directory); return }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Choose a saved device in Mesh.')
  const target = input as Record<string, unknown>
  const expected = typeof target.expectedRuntimeId === 'string' && target.expectedRuntimeId ? target.expectedRuntimeId : undefined
  if (Array.isArray(target.deviceLinks) && target.deviceLinks.length > 0 &&
      (target.expectedRuntimeId === undefined || expected) &&
      Object.keys(target).every(key => key === 'deviceLinks' || key === 'expectedRuntimeId')) {
    const links = [...new Set<string>(target.deviceLinks)].map(readMeshDeviceLink)
    const { offer } = links[0]!
    const device = meshDeviceMapId(offer)
    if (links.some(link => meshDeviceMapId(link.offer) !== device)) {
      throw new Error('The saved links must identify the same encrypted device endpoint.')
    }
    const opening = { ...(expected ? { expectedRuntimeId: expected } : {}), links: links.map(link => link.url) }
    return await openDeviceWindow(JSON.stringify([device, opening.links]), offer.serverId, meshDevicePartition(offer),
      { opening: JSON.stringify(opening) }, directory, undefined, opening)
  }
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
    await openMeshDeviceWindow(connectionOfferUrl(origin, edge.offer), directory)
    return
  }
  throw new Error('Choose a verified device connection in Mesh.')
}

async function openDeviceWindow(url: string, title: string, partition: string, input: Record<string, string>, directory: string,
  host?: Awaited<ReturnType<RuntimeController['openRemoteHostView']>>, opening?: DeviceOpening): Promise<RemoteViewOpeningReceipt | undefined> {
  const existing = windows.get(url)
  if (existing && !existing.window.isDestroyed()) {
    const receipt = await existing.loaded
    if (opening?.expectedRuntimeId && receipt?.runtimeId !== opening.expectedRuntimeId) {
      throw new Error('The open workface belongs to a different original Runtime. Its window is retained.')
    }
    existing.window.show(); existing.window.focus()
    return receipt
  }
  const window = new BrowserWindow({ title: 'Remote View · ' + title, width: 1060, height: 760, show: false,
    webPreferences: { partition, ...(host || opening ? { preload: join(import.meta.dirname, '../preload/remote-view.cjs') } : {}), sandbox: true, contextIsolation: true, nodeIntegration: false } })
  let adoptedLink: string | undefined
  window.once('closed', () => {
    if (windows.get(url)?.window === window) windows.delete(url)
    if (adoptedLink && windows.get(adoptedLink)?.window === window) windows.delete(adoptedLink)
  })
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('will-redirect', event => event.preventDefault())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  try {
    const entry = join(directory, 'device.html')
    host?.attach(window, entry)
    const admitted = opening ? readDeviceOpening(window, entry, opening) : Promise.resolve(undefined)
    const document = window.loadFile(entry, { hash: new URLSearchParams(input).toString() })
    const loaded = Promise.all([document, admitted]).then(([, receipt]) => receipt)
    windows.set(url, { window, loaded })
    const receipt = await loaded
    adoptedLink = receipt?.link
    if (adoptedLink && !existingMeshDeviceWindow(adoptedLink)) windows.set(adoptedLink, { window, loaded })
    window.show()
    return receipt
  } catch (cause) {
    if (!window.isDestroyed()) window.destroy()
    throw cause
  }
}

function readDeviceOpening(window: BrowserWindow, entry: string, opening: DeviceOpening): Promise<RemoteViewOpeningReceipt> {
  const contents = window.webContents
  const entryUrl = pathToFileURL(entry).href
  const verifies = (event: IpcMainInvokeEvent) => event.sender === contents && event.senderFrame === contents.mainFrame &&
    event.senderFrame?.url.split('#', 1)[0] === entryUrl
  return new Promise<RemoteViewOpeningReceipt>((resolve, reject) => {
    function dispose() {
      clearTimeout(timer)
      window.removeListener('closed', closed)
      if (!contents.isDestroyed()) {
        contents.ipc.removeHandler('remote-view:admitted')
        contents.ipc.removeHandler('remote-view:opening-unavailable')
      }
    }
    function fail(message: string) { dispose(); reject(new Error(message)) }
    const closed = () => fail('This Remote View opening was cancelled. The saved device is retained.')
    const timer = setTimeout(() => fail('The saved device did not confirm workface access in time. Try an individual connection from Devices.'), WORKFACE_OPEN_WAIT_MS)
    window.once('closed', closed)
    contents.ipc.handle('remote-view:admitted', (event, runtimeId: unknown, link: unknown) => {
      if (!verifies(event)) return false
      if (typeof runtimeId !== 'string' || !runtimeId || opening.expectedRuntimeId && runtimeId !== opening.expectedRuntimeId ||
          typeof link !== 'string' || !opening.links.includes(link)) {
        fail('The workface reply belongs to a different device or saved connection.')
        return false
      }
      dispose()
      resolve({ runtimeId, link })
      return true
    })
    contents.ipc.handle('remote-view:opening-unavailable', (event, message: unknown) => {
      if (verifies(event)) fail(typeof message === 'string' ? message : 'The saved connections could not open the original workface.')
    })
  })
}
