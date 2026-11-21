import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { parseNodePublishingParams, parseNodePublishingResult } from '@agentmux/core/node-publishing'
import { observeRead } from '@agentmux/core/observation-read'
import { readMeshDeviceLink } from '../shared/mesh-device-link.js'
import type { DeviceNodeReply, DeviceNodeRequest } from '../shared/node-publishing.js'
import { meshDevicePartition } from './mesh-device-partition.js'

/** A finite public Node call using the paired Chromium partition's original credential. */
export async function readMeshDeviceNode(request: DeviceNodeRequest, signal: AbortSignal,
  directory = join(import.meta.dirname, '../mobile')): Promise<DeviceNodeReply<DeviceNodeRequest>> {
  signal.throwIfAborted()
  const { method } = request
  if (method !== 'node.inspect' && (method !== 'node.resources' || typeof request.expectedRuntimeId !== 'string' || !request.expectedRuntimeId))
    throw new Error('Choose an original device identity or its published resources.')
  const params = parseNodePublishingParams(method, { hostId: 'local',
    ...(request.method === 'node.resources' ? { expectedRuntimeId: request.expectedRuntimeId } : {}) })
  const { offer, url } = readMeshDeviceLink(request.link)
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
    const result: unknown = await observeRead(contents.executeJavaScript('window.readPairedDeviceNode(' + JSON.stringify({ link: url, method, params }) + ')'), lifetime)
    lifetime.throwIfAborted()
    return result == null ? null : parseNodePublishingResult(method, result, params)
  } finally { if (!window.isDestroyed()) window.destroy() }
}
