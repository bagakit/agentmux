import type { ExecutorChoice } from './executors'
import { matchShortcut, type ShortcutEvent } from './shortcut-registry'

interface LauncherReadiness {
  hasWorkspace: boolean
  busy: boolean
  selectedExecutor: Pick<ExecutorChoice, 'detection'> | undefined
}

/** An unsuccessful check is inconclusive. Only the selected command can establish absence. */
export function launcherCanLaunch({ hasWorkspace, busy, selectedExecutor }: LauncherReadiness): boolean {
  return hasWorkspace && !busy && !!selectedExecutor && selectedExecutor.detection?.state !== 'missing'
}

/** Consume the submit chord even while blocked so the editor cannot insert a newline in the saved draft. */
export function launcherSubmitShortcut(event: ShortcutEvent, isMac: boolean): boolean {
  return matchShortcut(event, isMac, { scope: 'launcher' }) === 'launcher.submit'
}
