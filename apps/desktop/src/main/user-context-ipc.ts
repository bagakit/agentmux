import type { IpcMainInvokeEvent } from 'electron'
import { AgentMuxError, parseUserContextParams } from '@agentmux/core'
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
      const reader = await ports.runtime.subscribeOriginalCore('local', 'context.watch', {}, {
        onInitial: () => publish({ token, ready: true }),
        onEvent: event => { if (event.type === 'change') publish({ token, change: event.data }) },
        onEnd: finish
      }, { transport: 'unix', signal })
      try { await ended }
      finally { await reader.dispose() }
    } finally {
      signal.removeEventListener('abort', finish)
      sender.removeListener('render-process-gone', cancel)
    }
  })))
  return reads
}
