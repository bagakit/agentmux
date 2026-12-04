import { AgentMuxError, type AgentMuxRpcClient, type AgentMuxRuntimeFence } from '@agentmux/core'
import type { AgentConversationReadPage, ConversationViewReleaseResult } from '@agentmux/core/conversation'
import type { SpaceMemberParams, SpaceMemberRoute } from '@agentmux/core/space-member'
import { connectSpaceMember, type SpaceMemberClient } from '@agentmux/core/space-member-client'

export type MemberReadingTransport = {
  rpc: Pick<AgentMuxRpcClient, 'call' | 'subscribe'>
  retainedRpc?: Pick<AgentMuxRpcClient, 'call' | 'subscribe'>
  assertCurrent(): void
  retainReader?(dispose: () => Promise<void>): () => void
  readingFence?(): AgentMuxRuntimeFence | undefined
  acquireReadingFence?(signal?: AbortSignal): Promise<AgentMuxRuntimeFence>
  viewReleasePort?(fence: AgentMuxRuntimeFence | undefined): AgentMuxRpcClient['call']
}

/** One surface owns the windows it opened. Renderer pages refer to stable
 * window IDs. Only the issuing SDK carries a revision back to Core. */
export function createMemberConversation(target: SpaceMemberRoute, ports: MemberReadingTransport, check: () => void) {
  const reference = { hostId: 'local', agentSessionId: target.agentSessionId }
  const rpc = ports.retainedRpc ?? ports.rpc
  const views = new Map<string, { token: string; sourceHostId: string; origin: ReturnType<typeof generation> }>()
  const reads = new Map<Promise<unknown>, Set<string> | undefined>()
  const returns = new Map<string, { id: string; result: Promise<ConversationViewReleaseResult> }>()
  let draining: Promise<void> | undefined, unregister: (() => void) | undefined

  // Bind the carrier on the first actual page request. Reconnecting the
  // carrier does not entitle it to return windows it has never read.
  function generation() {
    let fence: AgentMuxRuntimeFence | null | undefined
    const sdk = connectSpaceMember({
      subscribe: rpc.subscribe.bind(rpc),
      retainConversationReturn: returning => {
        void trackRead(returning).catch(cause => console.warn('[space-member] Late conversation view return unconfirmed',
          target.agentSessionId, cause instanceof AgentMuxError ? cause.code : 'CONTROL_UNAVAILABLE'))
      },
      call: async (method, params, context = {}) => {
        const call = method === 'space.member.call' && (params as SpaceMemberParams['space.member.call']).call
        if (call && call.method === 'runtime.invoke') {
          const op = call.params.invocation
          if (op.method === 'releaseConversationView') {
            const send = ports.viewReleasePort?.(fence ?? undefined) ?? rpc.call.bind(rpc)
            const pending = returns.get(op.args[0].view)
            // Transfer custody at dispatch. A reply lost afterwards gives no
            // authority to retry during teardown or to adopt a late page.
            if (pending) {
              views.delete(pending.id)
              for (const released of reads.values()) released?.add(pending.id)
            }
            return send(method, params, { ...context, ...(fence && { runtimeFence: fence }) })
          }
          if (op.method === 'readAgentConversation' || op.method === 'readConversationChanges') {
            if (fence === undefined) fence = ports.acquireReadingFence
              ? await ports.acquireReadingFence(context.signal) : ports.readingFence?.() ?? null
            if (fence) context = { ...context, runtimeFence: fence }
          }
        }
        return rpc.call(method, params, context)
      }
    }, target) as Promise<SpaceMemberClient>
    return { sdk, replaced() {
      const now = ports.readingFence?.()
      if (ports.acquireReadingFence) return fence !== undefined && fence !== now
      return fence !== undefined && now && (now.runtimeId !== fence?.runtimeId || now.ownerInstanceId !== fence.ownerInstanceId)
    } }
  }
  let current = generation()
  const initial = current.sdk

  async function release(id: string) {
    const view = views.get(id)
    if (!view) throw new AgentMuxError('This surface holds no matching conversation window. Its original Session remains available.', 'SPACE_MEMBER_TARGET_MISMATCH')
    const pending = returns.get(view.token)
    if (pending) return pending.result
    const result = Promise.resolve().then(async () => {
      const reader = await view.origin.sdk
      // A rejected Hosted owner would otherwise trigger discovery on the new
      // device before the original SDK even invokes releaseConversationView.
      if (ports.acquireReadingFence && view.origin.replaced()) throw new AgentMuxError(
        'The original Mesh reader changed. Its window release is unconfirmed.', 'RUNTIME_OWNER_MISMATCH')
      const receipt = await reader.releaseConversationView({ ...reference, view: view.token })
      if (receipt.viewId !== id || receipt.sourceHostId !== view.sourceHostId)
        throw new AgentMuxError('The original reading window release is unconfirmed. Its receipt names another window or source.', 'CONTROL_PROTOCOL_ERROR')
      return receipt
    })
    returns.set(view.token, { id, result })
    try { return await result }
    catch (cause) { console.warn('[space-member] Conversation view release unconfirmed', cause); throw cause }
    finally { returns.delete(view.token) }
  }

  async function readPage<T extends AgentConversationReadPage>(read: (reader: SpaceMemberClient) => Promise<T>) {
    // A full member can start reading after its Terminal is already live.
    if ('expectedRun' in target) unregister ??= ports.retainReader?.(drain)
    if (current.replaced()) current = generation()
    const origin = current, released = new Set<string>()
    const result = origin.sdk.then(async reader => {
      const page = await read(reader)
      const { id, view, replay } = page.window
      const held = views.get(id)
      if (!released.has(id) && (!held || origin === current && !returns.has(held.token))) {
        views.set(id, { token: view ?? replay, sourceHostId: page.sourceHostId, origin })
        if (draining) await release(id)
      }
      check()
      return page
    })
    return trackRead(result, released)
  }

  async function trackRead<T>(result: Promise<T>, released?: Set<string>) {
    reads.set(result, released)
    try { return await result } finally { reads.delete(result) }
  }

  async function releaseAll() {
    // A cancelled read can hand off its late return while the first reads settle.
    await Promise.allSettled([...reads.keys(), ...Array.from(returns.values(), entry => entry.result), ...Array.from(views.keys(), release)])
    if (reads.size) await Promise.allSettled(reads.keys())
    unregister?.()
    unregister = undefined
    draining = undefined
  }
  function drain() { return draining ??= Promise.resolve().then(releaseAll) }
  async function close() {
    await drain()
    if (current.sdk !== initial) await (await current.sdk).dispose()
  }
  return { initial, reference, readPage, release, close }
}
