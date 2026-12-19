import type { IpcMainInvokeEvent } from 'electron'
import { AgentMuxError, parseUserContextParams, type AgentMuxRpcParams } from '@agentmux/core'
import { DESKTOP_CONTEXT_METHODS, USER_CONTEXT_EVENT, type DesktopContextMethod, type UserContextEvent } from '../shared/contracts.js'
import { ipcResult } from '../shared/ipc-result.js'
import type { RuntimeController } from './runtime-controller.js'
import { SessionHistoryReadOwners } from './session-history-read.js'

/** The trusted document borrows a local Host reader. Calls never wait for the watch. */
export function registerUserContextIpc(ports: {
  handle<T extends unknown[], R>(channel: string, listener: (event: IpcMainInvokeEvent, ...values: T) => R | Promise<R>): void
  runtime: Pick<RuntimeController, 'callOriginalCore' | 'subscribeOriginalCore'>
}) {
  const reads = new SessionHistoryReadOwners()
  ports.handle('userContext:call', (_event, method: DesktopContextMethod, params: unknown) => ipcResult(async () => {
    if (!DESKTOP_CONTEXT_METHODS.includes(method))
      throw new AgentMuxError('Choose a supported User Context settings action.', 'INVALID_CONTROL_REQUEST')
    return ports.runtime.callOriginalCore('local', method, parseUserContextParams(method, params), { transport: 'unix' })
  }))
  ports.handle('userContext:cancel', ({ sender }, token: string) => reads.cancel(sender.id, token))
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
