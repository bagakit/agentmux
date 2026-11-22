import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import {
  AgentMuxError, isAgentMuxRpcMethod, isAgentMuxRpcStream, routedAgentMuxRpc, type AgentMuxRpcClient, type AgentMuxRpcMethod,
  type AgentMuxRpcParams, type AgentMuxRpcResult, type AgentMuxRpcStreamParams, type AgentMuxRuntimeFence,
} from '@agentmux/core'
import type { HostRouteWorkfaceAccess } from '@agentmux/core/host-route'
import { callOriginalDesktopHost, subscribeOriginalDesktopHost, type DesktopRuntimeClient } from './desktop-host.js'
import { SessionHistoryReadOwners } from './session-history-read.js'
import { sessionInputOperationResult } from '../shared/session-input-result.js'

const appMethods = new Set<string>([
  'runtime.owner.identity', 'runtime.bootstrap', 'runtime.invoke', 'runtime.release-consumer',
  'runtime.events', 'runtime.conversation-watch', 'runtime.history-watch', 'runtime.attachment-watch', 'runtime.replay-watch',
  'agent.output', 'agent.inspect', 'agent.open', 'agent.conversation.read', 'agent.automation.pause',
  'space.ls', 'space.inspect', 'space.watch', 'space.snapshot', 'space.sessions.watch',
  'settings.appearance.watch', 'settings.prompts.ls', 'skill.ls', 'message.dispatch.read',
  'file.upload', 'file.upload.inspect', 'file.list', 'file.read', 'file.write', 'file.create',
])
const appMethodPrefixes = ['space.mote.', 'goal.', 'topic.', 'note.', 'file.note.']
type RemoteWorkfaceRpc = Pick<AgentMuxRpcClient, 'call' | 'subscribe'>
type WorkfaceReadIssue = { message: string; code?: string }
type SignedWorkface = {
  key: string
  readAccess(fence: AgentMuxRuntimeFence, signal?: AbortSignal): Promise<HostRouteWorkfaceAccess>
}

function originalRpc(client: DesktopRuntimeClient, fence?: () => AgentMuxRuntimeFence): RemoteWorkfaceRpc {
  return {
    call: (method, params, options = {}) => callOriginalDesktopHost(client, method, params, options, fence?.() ?? options.runtimeFence),
    subscribe: (method, params, handlers) => subscribeOriginalDesktopHost(client, method, params, handlers, fence?.() ?? handlers.runtimeFence),
  }
}

/** Share source discovery only for one opening. Each hop still reaches its own receiver. */
export function remoteRelayHostViews(client: DesktopRuntimeClient, isCurrent: () => boolean, signal?: AbortSignal) {
  const raw = originalRpc(client)
  const options = signal ? { signal } : {}
  const discovery = raw.call('runtime.owner.identity', {}, options).then(async ({ owner }) => {
    const fence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
    const { actor, routes } = await raw.call('route.choices', {}, { runtimeFence: fence, ...options })
    return { fence, actor, routes }
  })
  return async (edgeId: string, expectedRuntimeId: string) => {
    const { fence, actor, routes } = await discovery
    return await remoteRelayHostView(raw, client, isCurrent, edgeId, expectedRuntimeId, fence, actor, routes, signal)
  }
}

async function remoteRelayHostView(raw: RemoteWorkfaceRpc, client: DesktopRuntimeClient, isCurrent: () => boolean,
  edgeId: string, expectedRuntimeId: string, source: AgentMuxRuntimeFence,
  actor: AgentMuxRpcResult<'route.choices'>['actor'], routes: AgentMuxRpcResult<'route.choices'>['routes'], signal?: AbortSignal) {
  let sourceFence = source
  const matches = routes.filter(({ agentTarget: { runtimeId, adoptedRoute } }) => runtimeId === expectedRuntimeId &&
    adoptedRoute.source.runtimeId === source.runtimeId && adoptedRoute.hops.length === 1 &&
    adoptedRoute.hops[0]?.kind === 'relay' && adoptedRoute.hops[0].edgeId === edgeId)
  if (matches.length !== 1) throw new AgentMuxError('Choose the original adopted signed Relay route to this device in Mesh.', 'HOST_ROUTE_UNKNOWN')
  const { id, agentTarget: { adoptedRoute } } = matches[0]!
  const sourceRpc = originalRpc(client, () => sourceFence)
  const routed = routedAgentMuxRpc(sourceRpc, id, adoptedRoute, { expectedActor: actor })
  async function readAccess(fence: AgentMuxRuntimeFence, signal?: AbortSignal): Promise<HostRouteWorkfaceAccess> {
    let observed: HostRouteWorkfaceAccess | undefined
    const admission = routedAgentMuxRpc(sourceRpc, id, adoptedRoute, { expectedActor: actor,
      observeWorkfaceAccess: value => { observed = value.workfaceAccess } })
    const { owner } = await admission.call('runtime.bootstrap', { consumerId: 'remote-view-admission', fence, agentSessionIds: [] },
      { runtimeFence: fence, ...(signal ? { signal } : {}) })
    if (!isCurrent() || owner.runtimeId !== fence.runtimeId || owner.ownerInstanceId !== fence.ownerInstanceId)
      throw new AgentMuxError('The original workface owner changed during admission.', 'RUNTIME_OWNER_MISMATCH')
    if (!observed) throw new AgentMuxError('The original Relay receiver could not confirm workface access. Check the saved route and receiver version.', 'CONTROL_UNAVAILABLE')
    return observed
  }
  const rpc: RemoteWorkfaceRpc = {
    call: async (method, params, options) => {
      if (method === 'runtime.owner.identity') {
        const { owner } = await raw.call('runtime.owner.identity', { expectedRuntimeId: source.runtimeId }, options?.signal ? { signal: options.signal } : {})
        sourceFence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
      }
      if (!isCurrent()) throw new AgentMuxError('The original Relay route carrier changed.', 'RUNTIME_OWNER_MISMATCH')
      return await routed.call(method, params, options)
    },
    subscribe: (method, params, handlers) => routed.subscribe(method, params, handlers),
  }
  const { owner } = await routed.call('runtime.owner.identity', { expectedRuntimeId }, signal ? { signal } : {})
  const key = createHash('sha256').update(JSON.stringify([id, actor, adoptedRoute])).digest('hex')
  return remoteHostWorkface(rpc, isCurrent, owner, expectedRuntimeId, { key, readAccess })
}

/** Bind the packaged workface to the selected and already authenticated original Host. */
export async function remoteHostView(client: DesktopRuntimeClient, isCurrent: () => boolean, expectedRuntimeId?: string, signal?: AbortSignal) {
  const rpc = originalRpc(client)
  const { owner } = await rpc.call('runtime.owner.identity', expectedRuntimeId ? { expectedRuntimeId } : {}, signal ? { signal } : {})
  return remoteHostWorkface(rpc, isCurrent, owner, expectedRuntimeId)
}

function remoteHostWorkface(rpc: RemoteWorkfaceRpc, isCurrent: () => boolean,
  original: AgentMuxRuntimeFence, expectedRuntimeId?: string, signed?: SignedWorkface) {
  const { runtimeId } = original
  let { ownerInstanceId } = original
  let identityRead = 0
  let eventsToken: string | undefined
  let eventsOwner: string | undefined
  let confirmedOwner: string | undefined
  let eventsIssue: AgentMuxError | undefined
  const assertCurrent = () => {
    if (!isCurrent() || expectedRuntimeId && runtimeId !== expectedRuntimeId) throw new AgentMuxError(
      'This saved connection no longer resolves to the original device. Check the connection in Mesh.', 'RUNTIME_OWNER_MISMATCH')
  }
  assertCurrent()
  function attach(window: BrowserWindow, entry: string, adopted?: Promise<boolean>) {
    const contents = window.webContents, ipc = contents.ipc, reads = new SessionHistoryReadOwners()
    let admit: (() => void) | undefined, refuse: ((cause: AgentMuxError) => void) | undefined
    const ready = new Promise<void>((resolve, reject) => { admit = resolve; refuse = reject })
    const entryUrl = pathToFileURL(entry).href
    const verify = (event: IpcMainInvokeEvent) => {
      const frame = event.senderFrame
      if (event.sender !== contents || !frame || frame !== contents.mainFrame || frame.url.split('#', 1)[0] !== entryUrl) {
        throw new AgentMuxError('Remote View is available only in its packaged window.', 'CONTROL_PERMISSION_DENIED')
      }
      assertCurrent()
    }
    function validate(method: unknown, input: unknown): { method: AgentMuxRpcMethod; params: Record<string, unknown> } {
      if (!isAgentMuxRpcMethod(method) || !appMethods.has(method) && !appMethodPrefixes.some(prefix => method.startsWith(prefix)) ||
        input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new AgentMuxError('This request is outside the Remote View workface.', 'CONTROL_PERMISSION_DENIED')
      }
      return { method, params: input as Record<string, unknown> }
    }
    function fence(expected?: AgentMuxRuntimeFence): AgentMuxRuntimeFence {
      assertCurrent()
      if (expected && (expected.runtimeId !== runtimeId || expected.ownerInstanceId !== ownerInstanceId)) {
        throw new AgentMuxError('Reconnect Remote View to the original device to confirm this operation.', 'RUNTIME_OWNER_MISMATCH')
      }
      return { runtimeId, ownerInstanceId }
    }
    ipc.handle('remote-view:request', (event, token: string, method: unknown, input: unknown, expected?: AgentMuxRuntimeFence) =>
      sessionInputOperationResult(async () => {
        verify(event)
        const request = validate(method, input)
        if (isAgentMuxRpcStream(request.method, request.params)) throw new AgentMuxError('Use the original stream for this request.', 'INVALID_CONTROL_REQUEST')
        return reads.read(contents, token, async signal => {
          if (request.method === 'runtime.owner.identity') {
            const read = ++identityRead
            const value = await rpc.call(request.method, { expectedRuntimeId: runtimeId }, { signal })
            assertCurrent()
            if (read !== identityRead) throw new AgentMuxError('A newer owner observation superseded this read.', 'CONTROL_CANCELLED')
            if (value.owner.runtimeId !== runtimeId) throw new AgentMuxError('Remote View received a different device identity.', 'RUNTIME_OWNER_MISMATCH')
            if (ownerInstanceId !== value.owner.ownerInstanceId) eventsIssue = undefined
            ownerInstanceId = value.owner.ownerInstanceId
            return value
          }
          const owner = fence(expected)
          return await rpc.call(request.method, request.params as AgentMuxRpcParams<typeof request.method>, { signal, runtimeFence: owner })
        })
      }))
    ipc.handle('remote-view:subscribe', (event, token: string, method: unknown, input: unknown, expected?: AgentMuxRuntimeFence) =>
      sessionInputOperationResult(async () => {
        verify(event)
        const request = validate(method, input), name = request.method
        if (!isAgentMuxRpcStream(name, request.params)) throw new AgentMuxError('This request does not open a stream.', 'INVALID_CONTROL_REQUEST')
        return reads.read(contents, token, async signal => {
          const owner = fence(expected)
          const endEvents = (issue?: WorkfaceReadIssue) => {
            if (eventsToken !== token) return
            if (issue) eventsIssue = new AgentMuxError(issue.message, issue.code ?? 'CONTROL_UNAVAILABLE')
            eventsToken = undefined
            eventsOwner = undefined
            confirmedOwner = undefined
          }
          const publish = (kind: string, value?: unknown) => {
            if (!contents.isDestroyed() && event.senderFrame === contents.mainFrame && (kind === 'end' || owner.ownerInstanceId === ownerInstanceId))
              contents.send('remote-view:frame', token, kind, value)
          }
          let end!: () => void
          const completed = new Promise<void>(resolve => { end = resolve; signal.addEventListener('abort', end, { once: true }) })
          const stream = await rpc.subscribe(name, request.params as AgentMuxRpcStreamParams<typeof name>, {
            signal, onInitial: value => {
              if (name === 'runtime.events' && owner.ownerInstanceId === ownerInstanceId) {
                eventsToken = token
                eventsOwner = owner.ownerInstanceId
                confirmedOwner = undefined
                eventsIssue = undefined
              }
              publish('initial', value)
            }, onEvent: value => { if (value.type === 'error') endEvents(value.error); publish('event', value) },
            onEnd: error => {
              const issue = error ? { message: error.message, ...(typeof (error as WorkfaceReadIssue).code === 'string' ? { code: (error as WorkfaceReadIssue).code } : {}) } : undefined
              endEvents(issue); publish('end', issue); end()
            },
            runtimeFence: owner,
          })
          try { await completed } finally { endEvents(); await stream.dispose() }
        })
      }))
    ipc.handle('remote-view:cancel', (event, token: string) => { verify(event); reads.cancel(contents.id, token) })
    if (signed) ipc.handle('remote-view:input-access', (event, token: string, expected: AgentMuxRuntimeFence) =>
      sessionInputOperationResult(async () => {
        verify(event)
        const owner = fence(expected)
        return reads.read(contents, token, async signal => {
          const { promptInput, terminalInput } = await signed.readAccess(owner, signal)
          fence(owner)
          return { promptInput, terminalInput }
        })
      }))
    ipc.handle('remote-view:host-ready', (event, observed: AgentMuxRuntimeFence | null, token: string | undefined, issue?: WorkfaceReadIssue) => {
      verify(event)
      if (!observed || observed.runtimeId !== runtimeId || observed.ownerInstanceId !== ownerInstanceId ||
        eventsOwner !== ownerInstanceId || !eventsToken || token !== eventsToken) {
        refuse?.(new AgentMuxError(issue?.message ?? 'The original workface state could not be confirmed.', issue?.code ?? 'CONTROL_UNAVAILABLE'))
        return false
      }
      confirmedOwner = ownerInstanceId
      admit?.()
      return adopted ?? true
    })
    window.once('closed', () => { reads.dispose(); refuse?.(new AgentMuxError('The Remote View opening was cancelled.', 'CONTROL_CANCELLED')) })
    return ready
  }
  return { runtimeId, signed, originalOwnerInstanceId: original.ownerInstanceId,
    currentReader: () => isCurrent() && confirmedOwner === ownerInstanceId ? confirmedOwner : undefined,
    readerIssue: () => isCurrent() ? eventsIssue : undefined, attach }
}
