import { meshDeviceMapId, readMeshDeviceLink } from '../../../../shared/mesh-device-link'
import { api } from '../../lib/api'
import { setAuthoredWorkbench, useAppStore } from '../../store'

export type SavedDevice = { id: string; serverId: string; runtimeId?: string; alias?: string; routes: { url: string; gateway: string }[] }

export function savedDeviceSettingsField(id: string) { return 'saved-device:' + id }

export function savedMeshDevices(urls: readonly string[], bindings?: Record<string, { runtimeId: string; alias: string }>) {
  const devices = new Map<string, SavedDevice>()
  for (const source of urls) {
    let link: ReturnType<typeof readMeshDeviceLink>
    try { link = readMeshDeviceLink(source) } catch { continue }
    const id = meshDeviceMapId(link.offer)
    const device: SavedDevice = devices.get(id) ?? { id, serverId: link.offer.serverId, ...bindings?.[id], routes: [] }
    device.routes.push({ url: link.url, gateway: link.offer.relay.endpoint })
    devices.set(id, device)
  }
  return [...devices.values()]
}

/** Exact saved offer only. An absent alias leaves the last published alias intact. */
export function recordSavedDeviceIdentity(link: string, identity: { runtimeId: string; alias?: string }): string | undefined {
  const saved = useAppStore.getState().meshDeviceLinks
  if (!saved.saved.includes(link)) return
  const id = meshDeviceMapId(readMeshDeviceLink(link).offer), previous = saved.bindings?.[id]
  if (previous && previous.runtimeId !== identity.runtimeId) return
  const alias = identity.alias ?? previous?.alias ?? ''
  if (!previous || previous.alias !== alias) {
    setAuthoredWorkbench({ meshDeviceLinks: { ...saved, bindings: { ...saved.bindings, [id]: { runtimeId: identity.runtimeId, alias } } } })
  }
  return id
}

/** A connection event only requests a read. Only the original Node can confirm its binding. */
export async function verifySavedDeviceIdentity(link: string, signal: AbortSignal): Promise<string | undefined> {
  if (!useAppStore.getState().meshDeviceLinks.saved.includes(link)) return
  const reply = await api.nodePublishing.readDevice({ link, method: 'node.inspect' }, signal)
  if (reply && !signal.aborted) return recordSavedDeviceIdentity(link, reply.node)
}

/** Stop at the first accepted route for each device, with independent bounded reads across devices. */
export async function visitSavedDeviceRoutes(links: readonly string[], signal: AbortSignal,
  read: (device: SavedDevice, link: string) => Promise<boolean>) {
  const devices = savedMeshDevices(links)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(devices.length, 3) }, async () => {
    while (!signal.aborted && next < devices.length) {
      const device = devices[next++]!
      for (const { url } of device.routes) {
        if (signal.aborted || await read(device, url)) break
      }
    }
  }))
}
