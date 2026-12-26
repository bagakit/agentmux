import type { MountedRecovery } from './desktop-focus-observation'

/** An impact on the saved view, never authority to control a Run or discard a view.
 * Checking is the absence of a decision. It has no expiry or automatic escalation. */
export type BindingStatus = 'session' | 'history' | 'device' | 'recovery' | 'checking'
export type BindingEvidence = {
  placed?: boolean | undefined
  mounted?: boolean | undefined
  check?: MountedRecovery | undefined
  disconnected?: boolean | undefined
  retired?: boolean | undefined
  run?: 'matched' | 'priorRun' | 'sessionOnly' | 'otherRun' | 'otherSession' | undefined
}

export function bindingStatus({ placed, mounted, check, disconnected, retired, run }: BindingEvidence): BindingStatus {
  // A current original reader is independent of a failed secondary route.
  if (mounted) return 'session'
  if (retired || check === 'creationRetired') return placed === false ? 'history' : 'recovery'
  if (check === 'accessDenied') return 'recovery'
  if (run === 'matched' || run === 'priorRun' || check === 'priorRun') return 'session'
  if (disconnected || check === 'sourceTimeout' || check === 'sourceUnavailable') return 'device'
  if (check === 'sessionMissing' || check === 'otherRun' || run === 'otherRun' || run === 'otherSession') return 'recovery'
  return 'checking'
}

/** A missing layout is not proof of detachment. */
export function placedTabIds(layouts: Record<string, { groups: readonly { tabOrder: readonly string[] }[] }> | undefined) {
  if (!layouts) return
  const placed = new Set<string>()
  for (const layout of Object.values(layouts)) for (const group of layout.groups) {
    for (const id of group.tabOrder) placed.add(id)
  }
  return placed
}
