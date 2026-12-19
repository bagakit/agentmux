import type { IpcRenderer } from 'electron'
import { mintObjectId } from '@agentmux/core/object-id'
import { USER_CONTEXT_EVENT, type AgentMuxPreloadApi, type UserContextEvent } from '../shared/contracts.js'

/** Reopen only the reader. A new Host opening lets interested views check for missed changes. */
export function createUserContextObserver(ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>): AgentMuxPreloadApi['userContext']['onChange'] {
  return (change, observation) => {
    let token: string | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let delay = 250
    function receive(_event: unknown, event: UserContextEvent) {
      if (!token || event.token !== token) return
      if ('change' in event) change(event.change)
      else {
        delay = 250
        observation('ready')
      }
    }
    function open() {
      const current = token = mintObjectId()
      const ended = () => {
        if (token !== current) return
        token = undefined
        retry = setTimeout(open, delay)
        delay = Math.min(30_000, delay * 2)
        observation('unavailable')
      }
      void ipc.invoke('userContext:watch', current).then(ended, ended)
    }
    ipc.on(USER_CONTEXT_EVENT, receive)
    open()
    return () => {
      ipc.removeListener(USER_CONTEXT_EVENT, receive)
      clearTimeout(retry)
      const previous = token
      token = undefined
      if (previous) void ipc.invoke('userContext:cancel', previous).catch(() => {})
    }
  }
}
