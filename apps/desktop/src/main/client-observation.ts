import { readFile } from 'node:fs/promises'
import type { IpcMainInvokeEvent } from 'electron'
import { AgentMuxError, type AgentMuxControlRequest, type AgentMuxControlResult } from '@agentmux/core'
import {
  desktopPackageIdentitySchema, desktopWorkbenchObservationSchema,
  parseDesktopClientObservation, type DesktopLoadedRenderer, type DesktopPackageIdentity,
  type DesktopClientObservation, type DesktopLoadedIdentity
} from '../shared/client-observation.js'
import { conversationConsumerObservationSchema, desktopConversationConsumerObservationSchema } from '../shared/conversation-consumer-observation.js'
import type { BrowserRestoreOwner } from './browser-restore-digest.js'
import type { WorkbenchUserStateStore } from './workbench-user-state.js'

/** Read only through the original Main owner, exposing metadata and its historical writer receipt. */
export async function observeWorkbenchUserState(owner: Pick<WorkbenchUserStateStore, 'read' | 'observe'>): Promise<DesktopClientObservation['main']['storage']> {
  try { await owner.read() } catch { /* The owner retains safe failure metadata; healthy workfaces remain observable. */ }
  return { userState: owner.observe() }
}

/** Capture at Main startup. Missing metadata stays unknown; it is never reread during observation. */
export async function readLoadedPackageIdentity(path: string): Promise<DesktopPackageIdentity | null> {
  try { return Object.freeze(desktopPackageIdentitySchema.parse(JSON.parse(await readFile(path, 'utf8')))) }
  catch { return null }
}

/** The same loaded owners as app.inspect, without scanning the workbench or current disk package. */
export function registerLoadedIdentityIpc(owner: {
  handleWithEvent(channel: string, handler: (event: IpcMainInvokeEvent) => DesktopLoadedIdentity): void
  appVersion?: string
  package: DesktopPackageIdentity | null
  renderer(): DesktopLoadedRenderer | null
}): void {
  owner.handleWithEvent('ui:readLoadedIdentity', event => {
    const p = owner.package, r = owner.renderer()
    return {
      ...(owner.appVersion ? { appVersion: owner.appVersion } : {}),
      package: p ? { schema: p.schema, sourceCommit: p.sourceCommit, sourceTree: p.sourceTree, appVersion: p.appVersion, platform: p.platform, arch: p.arch } : null,
      renderer: r ? { kind: r.kind, id: r.id, identity: { shell: r.identity.shell, ctxmux: r.identity.ctxmux } } : null
    }
  })
}

/** One existing IPC request, bound to the same successful loader and navigation owner. */
export async function inspectDesktopClient(request: AgentMuxControlRequest, owner: {
  pid: number
  package: DesktopPackageIdentity | null
  renderer(): DesktopLoadedRenderer | null
  generation(): number | null
  storage?(): Promise<DesktopClientObservation['main']['storage']>
  browserRestoreOwner?(browserId: string): BrowserRestoreOwner | undefined
  runtimes(): DesktopClientObservation['main']['runtimes']
  execute(request: AgentMuxControlRequest): Promise<AgentMuxControlResult>
}): Promise<AgentMuxControlResult> {
  const renderer = owner.renderer()
  const generation = owner.generation()
  if (!renderer || generation === null) throw new AgentMuxError('Loaded Desktop owner is unavailable.', 'CONTROL_UNAVAILABLE')
  // Storage qualification is local. A failed observation cannot hide the original workbench.
  const [result, storage] = await Promise.all([owner.execute(request), request.operation === 'inspect.client' && request.conversation
    ? undefined : Promise.resolve().then(() => owner.storage?.()).catch(() => undefined)])
  if (owner.renderer() !== renderer || owner.generation() !== generation) {
    throw new AgentMuxError('Desktop navigated while its workbench was being observed.', 'CONTROL_UNAVAILABLE')
  }
  if (result.operation !== 'inspect.client') throw new AgentMuxError('Desktop returned an unexpected operation.', 'CONTROL_PROTOCOL_ERROR')
  if (request.operation === 'inspect.client' && request.conversation) {
    const sampled = conversationConsumerObservationSchema.parse(result.observation)
    if (JSON.stringify(sampled.query) !== JSON.stringify(request.conversation)) throw new AgentMuxError('Conversation consumer observation returned another query.', 'CONTROL_PROTOCOL_ERROR')
    return { operation: 'inspect.client', observation: desktopConversationConsumerObservationSchema.parse({ ...sampled,
      main: { pid: owner.pid, package: owner.package, renderer, documentGeneration: generation } }) }
  }
  const workbench = desktopWorkbenchObservationSchema.parse(result.observation)
  // Keep the default v1 response unchanged for older strict readers. Ask only about
  // ordinary pages in this Renderer sample, without acquiring a hidden native view.
  const receipts = new Map<string, string | null>()
  if (request.operation === 'inspect.client' && request.browserRestore && owner.browserRestoreOwner) {
    for (const tab of workbench.tabs) for (const region of tab.regions) {
      if (region.kind !== 'browser' || region.mode !== 'normal' || !region.profileId) continue
      const page = owner.browserRestoreOwner(region.browserId)
      if (!page) continue
      // A confirmed binding conflict must survive even when the Renderer still
      // shows the old address or another projection of this Browser matches.
      if (page.workspaceId !== region.workspaceId || page.mode !== region.mode || page.profileId !== region.profileId) {
        receipts.set(region.browserId, null)
      } else if (page.digest && !receipts.has(region.browserId)) receipts.set(region.browserId, page.digest)
    }
  }
  const observation = parseDesktopClientObservation({
    schema: 'agentmux.desktop-client-observation.v1',
    main: { pid: owner.pid, package: owner.package, renderer, runtimes: owner.runtimes(),
      ...(receipts.size ? { browserRestoreDigests: Object.fromEntries(receipts) } : {}), ...(storage ? { storage } : {}) }, workbench
  })
  return { operation: 'inspect.client', observation }
}
