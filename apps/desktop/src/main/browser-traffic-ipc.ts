import { app, BrowserWindow, dialog, type IpcMainInvokeEvent } from 'electron'
import { writeNewCliFile } from '@agentmux/core/cli-atomic-file'
import type { BrowserTrafficPage } from '../shared/browser-traffic.js'
import { BrowserTraffic } from './browser-traffic.js'
import type { BrowserViewManager } from './browser-view-manager.js'

export function registerBrowserTrafficIpc(ports: {
  handle<Args extends unknown[], Result>(channel: string, listener: (event: IpcMainInvokeEvent, ...args: Args) => Result | Promise<Result>): void
  browsers: Pick<BrowserViewManager, 'trafficTargets' | 'openTrafficCapture'>
  changed(): void
}): () => Promise<void> {
  const owner = new BrowserTraffic({ targets: () => ports.browsers.trafficTargets(),
    attach: (id, signal) => ports.browsers.openTrafficCapture(id, signal), changed: ports.changed })
  ports.handle('browser:trafficTargets', () => owner.targets())
  ports.handle('browser:inspectTraffic', (_event, page?: BrowserTrafficPage) => owner.inspect(page))
  ports.handle('browser:startTraffic', (_event, ids: unknown) => owner.start(ids))
  ports.handle('browser:stopTraffic', async (_event, id: string) => await owner.stop(id))
  ports.handle('browser:exportTraffic', async (event, id: string) => {
    const har = owner.har(id)
    const parent = BrowserWindow.fromWebContents(event.sender)
    if (!parent) throw new Error('Open the original Browser window to save this HAR.')
    const choice = await dialog.showSaveDialog(parent, { title: 'Export original traffic',
      defaultPath: 'traffic.har', filters: [{ name: 'HTTP archive', extensions: ['har'] }] })
    if (choice.canceled || !choice.filePath) return null
    return await writeNewCliFile(choice.filePath, JSON.stringify(har) + '\n')
  })
  const shutdown = () => void owner.shutdown().catch(error => console.warn('Browser traffic shutdown remains unconfirmed', error))
  app.once('will-quit', shutdown)
  return async () => {
    app.off('will-quit', shutdown)
    await owner.shutdown()
  }
}
