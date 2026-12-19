import { useContextSyncUnavailable } from '../lib/context-observation'

export function ContextSyncStatus() {
  return useContextSyncUnavailable()
    ? <p role="status">Live updates interrupted. Reconnecting… Refresh to check now.</p>
    : null
}
