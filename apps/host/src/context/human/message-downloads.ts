import { randomUUID } from 'node:crypto'
import { AgentMuxError, CONTEXT_RESOURCE_CHUNK_LIMIT, CONTEXT_RESOURCE_LIMIT, observeRead, type ContextSignal, type UserContextCaller,
  type UserContextChannel, type UserContextParamsMap, type UserContextResultMap } from '@agentmux/core'
import type { ContextStore } from '../store.js'
import { sourceKey } from './sources.js'

type Request = UserContextParamsMap['context.resource']
type Response = UserContextResultMap['context.resource']
type Transfer = {
  id: string
  target: Request
  generation: number
  offset: number
  busy: boolean
  stop: AbortController
  reader: AsyncGenerator<Uint8Array, void>
  pending?: Promise<IteratorResult<Uint8Array, void>>
  idle?: NodeJS.Timeout
}

// The connector may still be staging a file when its first RPC finishes.
// It owns a transfer signal and the saved source, never an expired RPC caller.
async function* chunks(store: ContextStore, channel: UserContextChannel, target: Request, generation: number, signal: AbortSignal) {
  const event = store.resourceEvent(target, generation)
  const current = async () => {
    signal.throwIfAborted()
    store.resourceEvent(target, generation)
  }
  const saved = await store.mediaFiles?.open(target, signal)
  if (saved) {
    yield* saved
    return
  }
  await current()
  yield* sourceChunks(channel, target, event, current, signal)
}

export async function* sourceChunks(channel: UserContextChannel, target: Request, event: ContextSignal,
  current: () => Promise<void>, signal: AbortSignal, staging?: Parameters<NonNullable<UserContextChannel['streamResource']>>[5]) {
  const { source, resourceId } = target
  if (channel.streamResource) {
    yield* channel.streamResource(source, event, resourceId, current, signal, staging)
    return
  }
  if (!channel.resource)
    throw new AgentMuxError('Open this attachment in the original conversation.', 'CONTROL_UNAVAILABLE')
  // Keep bounded, older channels usable without re-fetching for each part.
  const bytes = await channel.resource(source, event, resourceId, current, signal)
  if (bytes.byteLength > CONTEXT_RESOURCE_LIMIT)
    throw new AgentMuxError('This connector cannot stream large files. Open the attachment in the original conversation.', 'CONTROL_UNAVAILABLE')
  for (let i = 0; i < bytes.byteLength; i += CONTEXT_RESOURCE_CHUNK_LIMIT)
    yield bytes.subarray(i, i + CONTEXT_RESOURCE_CHUNK_LIMIT)
}

/** One iterator per explicit download. Only the original local user can reach
 * this owner. An id locates work, never grants permission to see any bytes. */
export class MessageDownloads {
  private readonly active = new Map<string, Transfer>()

  private open(store: ContextStore, channel: UserContextChannel, input: Request) {
    // Bound open files, staged downloads and legacy in-memory readers together.
    if (this.active.size >= 4)
      throw new AgentMuxError('Finish or cancel an attachment download, then retry Save.', 'CONTROL_UNAVAILABLE')
    const target = { source: { ...input.source }, sequence: input.sequence, resourceId: input.resourceId }
    const key = sourceKey(target.source)
    const { generation } = store.sources.access(target.source)
    const stop = new AbortController()
    const task: Transfer = {
      id: randomUUID(), target, generation, offset: 0, busy: false, stop,
      reader: chunks(store, channel, target, generation, stop.signal)
    }
    store.signal.addEventListener('abort', () => this.close(task, store.signal.reason), { once: true, signal: stop.signal })
    store.changes.watch(change => {
      if ((change.kind !== 'source' && change.kind !== 'collection') || sourceKey(change.source) !== key) return
      try { store.resourceEvent(target, generation) }
      catch (error) {
        // Only a confirmed withdrawal or policy change interrupts a live read.
        // Independent of this hint, every reply must pass its own fresh check.
        if (error instanceof AgentMuxError) this.close(task, error)
      }
    }, () => { /* A lost notification cannot cancel a healthy transfer. */ }, stop.signal)
    this.active.set(task.id, task)
    return task
  }

  private close(task: Transfer, reason?: unknown) {
    if (!this.active.delete(task.id)) return
    clearTimeout(task.idle)
    task.stop.abort(reason)
    void task.reader.return().catch(() => { /* The connector owns cancellation cleanup. */ })
  }

  async pull(store: ContextStore, channel: UserContextChannel, input: Request, caller: UserContextCaller): Promise<Response> {
    store.signal.throwIfAborted()
    caller.signal?.throwIfAborted()
    const { id, offset, cancel } = input.transfer!
    const task = id ? this.active.get(id) : this.open(store, channel, input)
    if (!task || task.offset !== offset || task.target.sequence !== input.sequence ||
        task.target.resourceId !== input.resourceId || sourceKey(task.target.source) !== sourceKey(input.source))
      throw new AgentMuxError('This attachment download changed or expired. Retry Save from the original message.', 'INVALID_CONTROL_REQUEST')
    const reply = { ...input, mimeType: 'application/octet-stream', base64: '' }
    const transfer = { id: task.id, offset, done: false }
    if (cancel) {
      this.close(task, new AgentMuxError('Attachment download cancelled.', 'CONTROL_CANCELLED'))
      return { ...reply, transfer: { ...transfer, done: true, cancelled: true } }
    }
    if (task.busy)
      throw new AgentMuxError('Wait for the active attachment read before requesting more bytes.', 'INVALID_CONTROL_REQUEST')

    task.busy = true
    clearTimeout(task.idle)
    const signal = caller.signal ? AbortSignal.any([caller.signal, task.stop.signal]) : task.stop.signal
    let heartbeat: NodeJS.Timeout | undefined
    try {
      const check = () => { store.resourceEvent(task.target, task.generation) }
      check()
      // Return a progress receipt inside the transport's observation deadline.
      // A subsequent poll resumes this exact read without pulling ahead.
      task.pending ??= task.reader.next()
      const result = await observeRead(Promise.race([
        task.pending, new Promise<undefined>(resolve => { heartbeat = setTimeout(() => resolve(undefined), 10_000) })
      ]), signal)
      await caller.assertCurrent()
      signal.throwIfAborted()
      check()
      // A slower sibling in the same RPC batch can outlive this permission.
      const scope = 'context.resource/' + task.id
      caller.beforeReply?.({ target: scope, scope, withRole: work => work(), authorize: () => caller.assertCurrent(), check })
      if (!result) return { ...reply, transfer: { ...transfer, pending: true } }
      delete task.pending
      if (result.done) {
        if (!offset) throw new AgentMuxError('The attachment was empty. Check the original conversation.', 'CONTROL_UNAVAILABLE')
        this.close(task)
        return { ...reply, transfer: { ...transfer, done: true } }
      }
      const bytes = result.value
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > CONTEXT_RESOURCE_CHUNK_LIMIT)
        throw new AgentMuxError('Could not confirm the next attachment block. Retry Save.', 'CONTROL_UNAVAILABLE')
      task.offset += bytes.byteLength
      return { ...reply, transfer, base64: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64') }
    } catch (error) {
      this.close(task, error)
      throw error
    } finally {
      clearTimeout(heartbeat)
      task.busy = false
      // The limit only covers a missing consumer, never cumulative download time.
      if (!task.stop.signal.aborted) task.idle = setTimeout(() => this.close(task), 90_000).unref()
    }
  }
}
