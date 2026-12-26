import { useEffect } from 'react'
import { shareModuleLoad } from './module-download'

// Only an active failed slot observes recovery. An online + foreground burst
// starts a single attempt, with no polling or connection lifecycle changes.
export function useModuleRecovery(failed: boolean, retry: () => void) {
  useEffect(() => {
    if (!failed) return
    function stop() {
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
    function resume() {
      if (document.visibilityState === 'hidden') return
      stop()
      retry()
    }
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return stop
  }, [failed, retry])
}

export const loadMobileShell = shareModuleLoad(() => import('../MobileApp'))
export const loadMobileConversation = shareModuleLoad(() => import('../conversation/conversation-content'))

type Workspace = typeof import('../conversation/conversation-workspace')
let prepared: Workspace | undefined
export function preparedMobileWorkspace() { return prepared }
export const loadMobileWorkspace = shareModuleLoad(async () => prepared = await import('../conversation/conversation-workspace'))
