import type { ConversationActivity } from '../connection-receivers.js'

/** Leave the transport callback before waking a reader. Bound bursts per receiver.
 * Neither missing hints nor a failed observer can change custody or ACK. */
export function activityReporter(scope: string, notify: ((value: ConversationActivity) => void) | undefined,
  current: () => boolean) {
  if (!notify) return
  const pending = new Set<string>()
  return (channelId: string) => {
    if (pending.size >= 128 || pending.has(channelId)) return
    pending.add(channelId)
    setImmediate(async () => {
      pending.delete(channelId)
      try { if (current()) await notify({ scope, channelId }) }
      catch { /* The reader's normal schedule remains active. */ }
    }).unref()
  }
}
