import { unwrapSessionInputOperationResult } from '../shared/session-input-result'
import { mintObjectId } from '@agentmux/core/object-id'
import { SPACE_MOUNT_EVENT, SPACE_MOUNT_SESSIONS_EVENT, SPACE_MOUNT_MEMBER_EVENT, type SpaceMountPreloadApi, type SpaceMountEvent, type SpaceMountSessionsEvent, type SpaceMountMemberIdentity, type SpaceMountMemberEvent } from '../shared/space-mount'
import type { SessionInputOperationResult } from '../shared/contracts'

type Ipc = Pick<Electron.IpcRenderer, 'invoke' | 'on' | 'removeListener'>
type ReaderEvent = { type: string; error?: { code: string; message: string } }
type Subscribe<E> = (token: string, listener: (event: E) => void) => () => void

/** Share the IPC listener only. Each operation still owns its original token and cancellation. */
function readerEvents<E>(ipc: Ipc, channel: string): Subscribe<E> {
  const readers = new Map<string, (event: E) => void>()
  const receive = (_event: unknown, value: { token: string; observation: E }) => {
    readers.get(value.token)?.(value.observation)
  }
  return (token, listener) => {
    if (!readers.size) ipc.on(channel, receive)
    readers.set(token, listener)
    return () => {
      readers.delete(token)
      if (!readers.size) ipc.removeListener(channel, receive)
    }
  }
}

/** Fixed messages and only this sender's cancellation; no arbitrary public RPC bridge. */
export function createPreloadSpaceMount(ipc: Ipc): SpaceMountPreloadApi {
  const spaces = readerEvents<SpaceMountEvent>(ipc, SPACE_MOUNT_EVENT)
  const sessions = readerEvents<SpaceMountSessionsEvent>(ipc, SPACE_MOUNT_SESSIONS_EVENT)
  const members = readerEvents<SpaceMountMemberEvent>(ipc, SPACE_MOUNT_MEMBER_EVENT)

  async function reader<I, E extends ReaderEvent>(channel: string, subscribe: Subscribe<E>, input: unknown, listener: (event: E) => void,
    context?: { onAbort?: (cancel: () => void) => () => void }, token = mintObjectId()): Promise<SessionInputOperationResult<{ initial: I; dispose(): void }>> {
    let closed = false, failure: Error | undefined, release: (() => void) | undefined
    const dispose = () => {
      if (closed) return
      closed = true
      unsubscribe()
      release?.()
      void ipc.invoke('spaceMounts:cancel', token).catch(() => {})
    }
    const unsubscribe = subscribe(token, observation => {
      listener(observation)
      if (observation.type === 'error' && observation.error) {
        failure = Object.assign(new Error(observation.error.message), observation.error)
        dispose()
      }
    })
    try {
      const pending: Promise<SessionInputOperationResult<I>> = ipc.invoke(channel, token, input)
      release = context?.onAbort?.(dispose)
      if (closed) release?.()
      const result = await pending
      if (!result.ok) { dispose(); return result }
      if (closed) throw failure ?? new Error('The original Space reader closed before its opening was adopted.')
      return { ok: true, value: { initial: result.value, dispose } }
    } catch (error) { dispose(); throw error }
  }
  return {
    member: async (input, listener, context) => {
      const memberToken = mintObjectId()
      const result = await reader<SpaceMountMemberIdentity, SpaceMountMemberEvent>('spaceMounts:member', members, input, listener, context, memberToken)
      if (!result.ok) return result
      return { ok: true, value: { ...result.value, call: async (method, value, context) => {
        const token = mintObjectId(), pending = ipc.invoke('spaceMounts:memberCall', token, memberToken, method, value)
        const release = context?.onAbort?.(() => { void ipc.invoke('spaceMounts:cancel', token).catch(() => {}) })
        try { return unwrapSessionInputOperationResult(await pending) }
        finally { release?.() }
      } } }
    },
    call: async (method, input, context) => {
      const token = mintObjectId(), pending = ipc.invoke('spaceMounts:call', token, method, input)
      const release = context?.onAbort?.(() => { void ipc.invoke('spaceMounts:cancel', token).catch(() => {}) })
      try { return await pending } finally { release?.() }
    },
    watch: (input, listener, context) => reader('spaceMounts:watch', spaces, input, listener, context),
    sessions: (input, listener, context) => reader('spaceMounts:sessions', sessions, input, listener, context)
  }
}
