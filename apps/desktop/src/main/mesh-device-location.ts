import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { parseNodePublishingResult } from '@agentmux/core/node-publishing'
import { observeRead } from '@agentmux/core/observation-read'
import { readMeshDeviceLink } from '../shared/mesh-device-link.js'
import type { DeviceLocationIntent } from '../shared/node-publishing.js'
import { existingMeshDeviceWindow } from './mesh-device-window.js'
import { meshDevicePartition } from './mesh-device-partition.js'

/** Borrow an already open, authorized device workface. Observing a map never opens or pairs one. */
export async function readMeshDeviceLocation(link: string, signal: AbortSignal, intent?: DeviceLocationIntent,
  directory = join(import.meta.dirname, '../mobile')) {
  signal.throwIfAborted()
  if (intent === 'verify-pairing') return await readPairedDeviceLocation(link, signal, directory)
  const window = existingMeshDeviceWindow(readMeshDeviceLink(link).url)
  if (!window) return null
  const contents = window.webContents, token = JSON.stringify(randomUUID())
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(6000)])
  let rejectClosed!: (reason: unknown) => void
  const cancelled = new Promise<never>((_, reject) => { rejectClosed = reject })
  const stop = () => {
    rejectClosed(lifetime.reason)
    if (!contents.isDestroyed()) void contents.executeJavaScript('window.cancelNodeLocationRead?.(' + token + ')').catch(() => {})
  }
  lifetime.addEventListener('abort', stop, { once: true })
  try {
    const result: unknown = await Promise.race([contents.executeJavaScript('window.readOriginalNodeLocation?.(' + token + ')'), cancelled])
    lifetime.throwIfAborted()
    return result == null ? null : parseNodePublishingResult('node.location', result, { hostId: 'local' })
  } finally { lifetime.removeEventListener('abort', stop) }
}

/** The original Chromium partition keeps its pairing key. Only a finite Node read runs in this window. */
async function readPairedDeviceLocation(link: string, signal: AbortSignal, directory: string) {
  const { offer, url } = readMeshDeviceLink(link)
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(6000)])
  const window = new BrowserWindow({ show: false, webPreferences: {
    partition: meshDevicePartition(offer), sandbox: true, contextIsolation: true, nodeIntegration: false,
  } })
  try {
    const contents = window.webContents
    contents.on('will-navigate', event => event.preventDefault())
    contents.on('will-redirect', event => event.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    await observeRead(window.loadFile(join(directory, 'device.html'), { hash: 'observe=1' }), lifetime)
    const result: unknown = await observeRead(contents.executeJavaScript('window.readPairedDeviceLocation(' + JSON.stringify(url) + ')'), lifetime)
    return result == null ? null : parseNodePublishingResult('node.location', result, { hostId: 'local' })
  } finally { if (!window.isDestroyed()) window.destroy() }
}
