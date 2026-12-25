import type { WebContents } from 'electron'
import { AgentMuxError, conversationRouteReader, forwardConversationInput, mintObjectId, readRoutedConversation, type AgentMuxRpcSubscriptionOptions } from '@agentmux/core'
import { observeRead } from '@agentmux/core/observation-read'
import { parseConversationWatchOpening, parseConversationViewReleaseResult,
  type ConversationChangesInput, type ConversationTimelineReadInput, type ConversationViewReleaseInput,
  type ConversationWatchInput } from '@agentmux/core/conversation'
import { retainDocumentRead } from './session-history-read.js'
import type { RuntimeController } from './runtime-controller.js'

type Open = RuntimeController['connectConfiguredConversation']
type Device = NonNullable<Awaited<ReturnType<Open>>>
type Ref = { hostId: string; agentSessionId: string }
type Read = ConversationTimelineReadInput | ConversationChangesInput
type Watch = AgentMuxRpcSubscriptionOptions<'agent.conversation.watch'>

/** The ordinary bridge owns only the windows it opened over a device.
 * Core retains the signed route, source identity, byte budget and page state. */
function deviceReader(device: Device, ref: Ref) {
  const readerId = mintObjectId()
  const local = { ...ref, hostId: 'local' }
  const views = new Map<string, string>()
  const pending = new Set<Set<string>>()
  const giveBack = (view: string) => device.releaseView({ ...local, view })
  async function release(input: ConversationViewReleaseInput) {
    const { input: original, sourceHostId, viewId: id } = forwardConversationInput(input, readerId)
    // Transfer custody once. Losing the reply must not replay this return.
    if (!id || !views.delete(id)) throw new AgentMuxError('The original conversation window closed.', 'CONTROL_CANCELLED')
    for (const returned of pending) returned.add(id)
    const result = parseConversationViewReleaseResult(await giveBack(original.view), original)
    if (result.viewId !== id || result.sourceHostId !== sourceHostId)
      throw new AgentMuxError('Another conversation window was returned.', 'CONTROL_PROTOCOL_ERROR')
    return { ...result, hostId: ref.hostId }
  }
  async function read(input: Read, signal?: AbortSignal) {
    device.assertCurrent()
    const context = { runtimeFence: device.fence, ...(signal ? { signal } : {}) }
    const returned = new Set<string>()
    pending.add(returned)
    try {
      const page = await readRoutedConversation(input, request => 'checkpoint' in request
        ? device.rpc.call('agent.conversation.changes', request, context)
        : device.rpc.call('agent.conversation.inspect', request, context), giveBack, signal, readerId)
      const { id, view, replay } = page.window
      if (returned.has(id)) throw new AgentMuxError('The original conversation window closed.', 'CONTROL_CANCELLED')
      views.set(id, view ?? replay)
      device.assertCurrent()
      return page
    } finally { pending.delete(returned) }
  }
  async function watch(input: ConversationWatchInput, handlers: Watch) {
    device.assertCurrent()
    const { input: original, sourceHostId } = forwardConversationInput(input, readerId)
    const signal = handlers.signal ? AbortSignal.any([handlers.signal, device.closed]) : device.closed
    signal.throwIfAborted()
    let ended = false
    let subscription: import('@agentmux/core').AgentMuxRpcSubscription | undefined
    function end(error?: Error) {
      if (ended) return
      ended = true
      signal.removeEventListener('abort', abort)
      handlers.onEnd?.(error)
    }
    function abort() {
      end(device.closed.aborted ? new AgentMuxError('The original conversation Host changed.', 'RUNTIME_OWNER_MISMATCH') : undefined)
      void subscription?.dispose().catch(() => {})
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      subscription = await device.rpc.subscribe('agent.conversation.watch', original, { ...handlers, signal, runtimeFence: device.fence,
        onInitial: initial => {
          if (ended) return
          device.assertCurrent()
          const opening = parseConversationWatchOpening(initial, original)
          if (sourceHostId && sourceHostId !== opening.sourceHostId)
            throw new AgentMuxError('The conversation observation changed its original source.', 'CONTROL_PROTOCOL_ERROR')
          handlers.onInitial({ ...opening, hostId: ref.hostId })
        },
        onEvent: event => {
          if (ended) return
          device.assertCurrent()
          if (event.type !== 'snapshot') return handlers.onEvent(event)
          if (event.data.hostId !== 'local' || event.data.agentSessionId !== ref.agentSessionId ||
            sourceHostId && event.data.sourceHostId !== sourceHostId)
            throw new AgentMuxError('The conversation observation returned another Session.', 'CONTROL_PROTOCOL_ERROR')
          handlers.onEvent({ ...event, data: { ...event.data, hostId: ref.hostId } })
        },
        onEnd: end
      })
      if (ended) await subscription.dispose()
    } catch (error) { signal.removeEventListener('abort', abort); throw error }
  }
  async function close() {
    try { await Promise.allSettled(Array.from(views.values(), view => release({ ...ref, view }))) }
    finally { device.dispose() }
  }
  return { read, watch, release, close, hasViews: () => views.size > 0,
    owns: (id: string, viewId: string) => readerId === id && views.has(viewId) }
}

/** Share a single opening between the first watch and initial page. No
 * background connections, and no selection for another reader's continuation. */
export function configuredConversationReaders(open?: Open) {
  const active = new Map<string, ReturnType<typeof create>>()
  function create(sender: WebContents, ref: Ref, key: string) {
    const controller = new AbortController()
    let calls = 0, closing = false
    let ready: ReturnType<typeof deviceReader> | undefined
    const detach = retainDocumentRead(sender, close)
    const opening = open!(ref.hostId, controller.signal).then(device => {
      if (!device) return
      if (closing || device.closed.aborted) {
        device.dispose()
        throw new AgentMuxError('The original conversation Host changed.', 'RUNTIME_OWNER_MISMATCH')
      }
      device.closed.addEventListener('abort', close, { once: true })
      return ready = deviceReader(device, ref)
    })
    function drain() {
      if (ready && calls === 0) void ready.close().finally(() => controller.abort())
    }
    function close() {
      if (closing) return
      closing = true
      active.delete(key)
      detach()
      // Return already opened views through the retained connection before
      // cancelling it. An unfinished identity check owns no windows.
      if (ready) drain()
      else controller.abort()
    }
    async function borrow(signal?: AbortSignal) {
      calls++
      const done = () => {
        if (--calls !== 0) return
        if (closing) drain()
        else if (!ready?.hasViews()) close()
      }
      try {
        const reader = await observeRead(opening, signal)
        signal?.throwIfAborted()
        if (reader) return { reader, done }
      } finally { if (!ready || signal?.aborted) done() }
    }
    return { borrow, close, owns: (id: string, viewId: string) => ready?.owns(id, viewId) }
  }
  function borrow(sender: WebContents, input: Read, signal?: AbortSignal) {
    if (!open || input.hostId === 'local') return
    const { hostId, agentSessionId } = input
    const key = JSON.stringify([sender.id, hostId, agentSessionId])
    let entry = active.get(key)
    if (input.view || input.cursor || 'checkpoint' in input) {
      const reader = conversationRouteReader(input)
      if (!reader) return
      if (!entry?.owns(reader.id, reader.viewId))
        throw new AgentMuxError('Keep the position with its original conversation reader.', 'CONTROL_PERMISSION_DENIED')
    } else if (!entry) {
      entry = create(sender, { hostId, agentSessionId }, key)
      active.set(key, entry)
    }
    return entry.borrow(signal)
  }
  return { borrow, dispose() { for (const entry of active.values()) entry.close() } }
}
