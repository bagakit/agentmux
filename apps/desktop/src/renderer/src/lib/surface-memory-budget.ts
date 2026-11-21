/**
 * Independent memory policy for heavyweight non-terminal surfaces.
 *
 * Terminal has a different replay/attachment contract and intentionally does not use this module.
 * Browser and Monaco are selected in separate buckets so a large Browser page can never consume the
 * Monaco hot-retain allowance (or vice versa).  This file only decides which Region-native owners may
 * be released; it never mutates a Session, Run, Region, document, or Browser identity.
 */

const MONACO_MEMORY_RELEASE_DELAY_MS = 60_000
const MONACO_MEMORY_HOT_RETAIN_MS = 5 * 60_000
const MONACO_MEMORY_HOT_RETAIN_LIMIT = 4
const BROWSER_MEMORY_RELEASE_DELAY_MS = 90_000
const BROWSER_MEMORY_HOT_RETAIN_MS = 5 * 60_000
const BROWSER_MEMORY_HOT_RETAIN_LIMIT = 3

export type SurfaceMemoryKind = 'monaco' | 'browser'

export type SurfaceMemoryCandidate = {
  /** Stable Workbench Region identity. */
  id: string
  kind: SurfaceMemoryKind
  visible: boolean
  /** False while another Workspace/Topic is selected; navigation alone never releases a surface. */
  navigationContextActive: boolean
  hiddenSinceMs: number | null
  /** Higher values mean the Region was activated more recently. */
  lastActivatedSeq: number
  /** A native owner currently exists and can be released. */
  ownerPresent: boolean
  /** The Region can be rebuilt without inventing a second source of truth. */
  canRebuild: boolean
  /** Unsaved/pending native work is a correctness boundary, not a memory optimization target. */
  protected: boolean
}

export type SurfaceMemoryPolicy = {
  nowMs: number
  browserAutomaticMemoryRelease?: boolean
  parkingEnabled?: boolean
  measurementActive?: boolean
  releaseDelayMs?: number
  hotRetainMs?: number
  hotRetainLimit?: number
  releaseCooldownUntilMs?: number | null
}

function compareRecentHidden(
  left: SurfaceMemoryCandidate,
  right: SurfaceMemoryCandidate
): number {
  const leftHidden = left.hiddenSinceMs ?? Number.NEGATIVE_INFINITY
  const rightHidden = right.hiddenSinceMs ?? Number.NEGATIVE_INFINITY
  if (leftHidden !== rightHidden) return rightHidden - leftHidden
  if (left.lastActivatedSeq !== right.lastActivatedSeq) {
    return right.lastActivatedSeq - left.lastActivatedSeq
  }
  return left.id.localeCompare(right.id)
}

function reclaimableHiddenSince(candidate: SurfaceMemoryCandidate): number | null {
  if (
    candidate.visible ||
    (candidate.kind !== 'browser' && !candidate.navigationContextActive) ||
    !candidate.ownerPresent ||
    !candidate.canRebuild ||
    candidate.protected
  ) return null
  return candidate.hiddenSinceMs
}

function selectForKind(
  candidates: readonly SurfaceMemoryCandidate[],
  kind: SurfaceMemoryKind,
  policy: SurfaceMemoryPolicy
): Set<string> {
  if (kind === 'browser' && policy.browserAutomaticMemoryRelease === false) return new Set()
  if (policy.parkingEnabled === false || policy.measurementActive === true) return new Set()
  if (policy.releaseCooldownUntilMs != null && policy.nowMs < policy.releaseCooldownUntilMs) return new Set()
  const releaseDelayMs = policy.releaseDelayMs ?? (
    kind === 'monaco' ? MONACO_MEMORY_RELEASE_DELAY_MS : BROWSER_MEMORY_RELEASE_DELAY_MS
  )
  const hotRetainMs = policy.hotRetainMs ?? (
    kind === 'monaco' ? MONACO_MEMORY_HOT_RETAIN_MS : BROWSER_MEMORY_HOT_RETAIN_MS
  )
  const hotRetainLimit = Math.max(0, policy.hotRetainLimit ?? (
    kind === 'monaco' ? MONACO_MEMORY_HOT_RETAIN_LIMIT : BROWSER_MEMORY_HOT_RETAIN_LIMIT
  ))
  const released = new Set<string>()
  const retained: SurfaceMemoryCandidate[] = []
  for (const candidate of candidates) {
    if (candidate.kind !== kind) continue
    const hiddenSince = reclaimableHiddenSince(candidate)
    if (hiddenSince === null) continue
    const hiddenFor = policy.nowMs - hiddenSince
    if (hiddenFor < releaseDelayMs) continue
    if (hiddenFor >= hotRetainMs) {
      released.add(candidate.id)
    } else {
      retained.push(candidate)
    }
  }
  if (retained.length > hotRetainLimit) {
    retained.sort(compareRecentHidden)
    for (const candidate of retained.slice(hotRetainLimit)) released.add(candidate.id)
  }
  return released
}

/** Select both buckets while keeping each bucket's limit and TTL separate. */
export function selectSurfaceMemoryReleases(
  candidates: readonly SurfaceMemoryCandidate[],
  policy: SurfaceMemoryPolicy
): { monacoRegionIds: ReadonlySet<string>; browserRegionIds: ReadonlySet<string> } {
  return {
    monacoRegionIds: selectForKind(candidates, 'monaco', policy),
    browserRegionIds: selectForKind(candidates, 'browser', policy)
  }
}

function nextForKind(
  candidates: readonly SurfaceMemoryCandidate[],
  kind: SurfaceMemoryKind,
  policy: SurfaceMemoryPolicy
): number | null {
  if (kind === 'browser' && policy.browserAutomaticMemoryRelease === false) return null
  if (policy.parkingEnabled === false || policy.measurementActive === true) return null
  const releaseDelayMs = policy.releaseDelayMs ?? (
    kind === 'monaco' ? MONACO_MEMORY_RELEASE_DELAY_MS : BROWSER_MEMORY_RELEASE_DELAY_MS
  )
  const hotRetainMs = policy.hotRetainMs ?? (
    kind === 'monaco' ? MONACO_MEMORY_HOT_RETAIN_MS : BROWSER_MEMORY_HOT_RETAIN_MS
  )
  let next = Infinity
  const cooldown = policy.releaseCooldownUntilMs
  for (const candidate of candidates) {
    if (candidate.kind !== kind) continue
    const hiddenSince = reclaimableHiddenSince(candidate)
    if (hiddenSince === null) continue
    const releaseAt = hiddenSince + releaseDelayMs
    const expiresAt = hiddenSince + hotRetainMs
    if (releaseAt > policy.nowMs) next = Math.min(next, releaseAt)
    if (expiresAt > policy.nowMs) next = Math.min(next, expiresAt)
    if (cooldown != null && cooldown > policy.nowMs) next = Math.min(next, cooldown)
  }
  return next === Infinity ? null : Math.max(1, next - policy.nowMs)
}

/** Wake the coordinator at the soonest Browser or Monaco deadline. */
export function nextSurfaceMemoryDeadlineMs(
  candidates: readonly SurfaceMemoryCandidate[],
  policy: SurfaceMemoryPolicy
): number | null {
  const deadlines = [
    nextForKind(candidates, 'monaco', policy),
    nextForKind(candidates, 'browser', policy)
  ].filter((value): value is number => value !== null)
  return deadlines.length > 0 ? Math.min(...deadlines) : null
}
