import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { AgentMuxError, parseUserContextParams, type AgentMuxRpcParams } from '@agentmux/core'
import { DESKTOP_CONTEXT_METHODS, USER_CONTEXT_EVENT, USER_CONTEXT_SAVE_PROGRESS, type ContextSaveResult, type DesktopContextMethod, type UserContextEvent } from '../shared/contracts.js'
import type { WorkbenchWindowDocument } from '../shared/workbench-windows.js'
import { saveContextResource } from './context-resource-save.js'
import { ipcResult } from '../shared/ipc-result.js'
import type { RuntimeController } from './runtime-controller.js'
import { SessionHistoryReadOwners } from './session-history-read.js'

/** The trusted document borrows a local Host reader. Calls never wait for the watch. */
export function registerUserContextIpc(ports: {
  handle<T extends unknown[], R>(channel: string, listener: (event: IpcMainInvokeEvent, ...values: T) => R | Promise<R>): void
  windowForDocument(scope?: WorkbenchWindowDocument): BrowserWindow
  runtime: Pick<RuntimeController, 'callOriginalCore' | 'subscribeOriginalCore'>
}) {
  const reads = new SessionHistoryReadOwners()
  ports.handle('userContext:call', (_event, method: DesktopContextMethod, params: unknown) => ipcResult(async () => {
    if (!DESKTOP_CONTEXT_METHODS.includes(method))
      throw new AgentMuxError('Choose a supported User Context settings action.', 'INVALID_CONTROL_REQUEST')
    return ports.runtime.callOriginalCore('local', method, parseUserContextParams(method, params), { transport: 'unix' })
  }))
  ports.handle('userContext:cancel', ({ sender }, token: string) => reads.cancel(sender.id, token))
  ports.handle('userContext:save', ({ sender }, token: string, target: unknown, name: unknown, scope?: WorkbenchWindowDocument) =>
    ipcResult(async () => {
      let outcome: ContextSaveResult | undefined
      try {
        return await reads.read(sender, token, async signal => {
          const parent = ports.windowForDocument(scope)
          const cancel = () => reads.cancel(sender.id, token)
          // The main document is tracked by reads. A detached window can close independently.
          if (scope) parent.once('closed', cancel)
          sender.once('render-process-gone', cancel)
          try {
            outcome = await saveContextResource(parent, target, name, (params, current) =>
              ports.runtime.callOriginalCore('local', 'context.resource', params, { transport: 'unix', ...(current && { signal: current }) }),
            bytes => {
              if (!signal.aborted && !sender.isDestroyed()) sender.send(USER_CONTEXT_SAVE_PROGRESS, { token, bytes })
            }, signal)
            return outcome
          } finally {
            if (signal.aborted) outcome ??= { status: 'cancelled' }
            sender.removeListener('render-process-gone', cancel)
            if (scope) parent.removeListener('closed', cancel)
          }
        })
      } catch (cause) {
        // Cancellation may race the final atomic filesystem operation.
        if (outcome) return outcome
        throw cause
      }
    }))
  // The invocation stays open for this reader's lifetime. Only the Host's initial
  // frame confirms readiness. Either a refusal or a later end closes the invocation.
  ports.handle('userContext:watch', ({ sender }, token: string) => ipcResult(() => reads.read(sender, token, async signal => {
    const cancel = () => reads.cancel(sender.id, token)
    let finish!: () => void
    const ended = new Promise<void>(resolve => { finish = resolve })
    const publish = (event: UserContextEvent) => {
      if (!signal.aborted && !sender.isDestroyed()) sender.send(USER_CONTEXT_EVENT, event)
    }
    sender.once('render-process-gone', cancel)
    signal.addEventListener('abort', finish, { once: true })
    try {
      let opened = false
      const open = (params: AgentMuxRpcParams<'context.watch'>) => ports.runtime.subscribeOriginalCore('local', 'context.watch', params, {
        onInitial: () => { opened = true; publish({ token, ready: true }) },
        onEvent: event => { if (event.type === 'change') publish({ token, change: event.data }) },
        onEnd: () => { if (opened) finish() }
      }, { transport: 'unix', signal })
      const reader = await open({ review: true }).catch(error => {
        // Older Hosts reject the extra parameter before admitting a reader.
        if (opened || signal.aborted || error?.rpcCode !== -32602 ||
          error.code !== 'INVALID_CONTROL_REQUEST' || error.controlFailure) throw error
        return open({})
      })
      try { await ended }
      finally { await reader.dispose() }
    } finally {
      signal.removeEventListener('abort', finish)
      sender.removeListener('render-process-gone', cancel)
    }
  })))
  return reads
}
