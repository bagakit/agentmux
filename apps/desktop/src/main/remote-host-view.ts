import { pathToFileURL } from 'node:url'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import {
  AgentMuxError, isAgentMuxRpcMethod, isAgentMuxRpcStream, type AgentMuxRpcMethod,
  type AgentMuxRpcParams, type AgentMuxRpcStreamParams, type AgentMuxRuntimeFence,
} from '@agentmux/core'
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

/** Bind the packaged workface to the selected and already authenticated original Host. */
export async function remoteHostView(client: DesktopRuntimeClient, isCurrent: () => boolean, expectedRuntimeId?: string) {
  const original = await callOriginalDesktopHost(client, 'runtime.owner.identity', expectedRuntimeId ? { expectedRuntimeId } : {}, {})
  const runtimeId = original.owner.runtimeId
  let ownerInstanceId = original.owner.ownerInstanceId
  const assertCurrent = () => {
    if (!isCurrent() || expectedRuntimeId && runtimeId !== expectedRuntimeId) throw new AgentMuxError(
      'This saved connection no longer resolves to the original device. Check the connection in Mesh.', 'RUNTIME_OWNER_MISMATCH')
  }
  assertCurrent()
  return { runtimeId, attach(window: BrowserWindow, entry: string) {
    const contents = window.webContents, ipc = contents.ipc, reads = new SessionHistoryReadOwners()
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
            const value = await callOriginalDesktopHost(client, request.method, { expectedRuntimeId: runtimeId }, { signal })
            assertCurrent()
            if (value.owner.runtimeId !== runtimeId) throw new AgentMuxError('Remote View received a different device identity.', 'RUNTIME_OWNER_MISMATCH')
            ownerInstanceId = value.owner.ownerInstanceId
            return value
          }
          const owner = fence(expected)
          return await callOriginalDesktopHost(client, request.method, request.params as AgentMuxRpcParams<typeof request.method>, { signal }, owner)
        })
      }))
    ipc.handle('remote-view:subscribe', (event, token: string, method: unknown, input: unknown, expected?: AgentMuxRuntimeFence) =>
      sessionInputOperationResult(async () => {
        verify(event)
        const request = validate(method, input), name = request.method
        if (!isAgentMuxRpcStream(name, request.params)) throw new AgentMuxError('This request does not open a stream.', 'INVALID_CONTROL_REQUEST')
        const publish = (kind: string, value?: unknown) => {
          if (!contents.isDestroyed() && event.senderFrame === contents.mainFrame) contents.send('remote-view:frame', token, kind, value)
        }
        return reads.read(contents, token, async signal => {
          const owner = fence(expected)
          let end!: () => void
          const completed = new Promise<void>(resolve => { end = resolve; signal.addEventListener('abort', () => end(), { once: true }) })
          const stream = await subscribeOriginalDesktopHost(client, name, request.params as AgentMuxRpcStreamParams<typeof name>, {
            signal, onInitial: value => publish('initial', value), onEvent: value => publish('event', value),
            onEnd: error => { publish('end', error ? { message: error.message, code: 'code' in error ? error.code : undefined } : undefined); end() },
          }, owner)
          try { await completed } finally { await stream.dispose() }
        })
      }))
    ipc.handle('remote-view:cancel', (event, token: string) => { verify(event); reads.cancel(contents.id, token) })
    window.once('closed', () => reads.dispose())
  } }
}
