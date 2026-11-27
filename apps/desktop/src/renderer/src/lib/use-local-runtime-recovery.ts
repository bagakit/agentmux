import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { LocalRuntimeRecoveryStatus } from '../../../shared/contracts'
import { api } from './api'
import type { ServiceNoticeItem } from './use-service-notices'

type Snapshot = { result: LocalRuntimeRecoveryStatus; action?: 'import' | 'retry'; failed?: boolean }
let snapshot: Snapshot = { result: null }
let reading: Promise<void> | undefined
const listeners = new Set<() => void>()
const readSnapshot = () => snapshot
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    // Main retains the recovery result between renderer lifetimes.
    if (!listeners.size && !snapshot.action) { snapshot = { result: null }; reading = undefined }
  }
}
function publish(value: Snapshot) {
  snapshot = value
  for (const listener of listeners) listener()
}

function problem(result: LocalRuntimeRecoveryStatus) {
  if (result?.state === 'needs-backup' || result?.state === 'blocked' || result?.state === 'connecting') return result
  return null
}

function observed(result: LocalRuntimeRecoveryStatus) {
  // A gap in the observation cannot close an existing recovery notice.
  return (!result || result.state === 'deferred') && problem(snapshot.result) ? snapshot.result : result
}

function observe() {
  if (snapshot.action || reading) return reading
  const original = snapshot
  const request = api.ui.readLocalRuntimeRecovery().then(result => {
    if (snapshot !== original) return
    const next = observed(result)
    publish({ result: next, ...(original.failed && next?.state === original.result?.state ? { failed: true } : {}) })
  }, () => {}).finally(() => { if (reading === request) reading = undefined })
  reading = request
  return request
}

async function perform(action: 'import' | 'retry') {
  if (snapshot.action) return
  publish({ result: snapshot.result, action })
  try {
    const result = action === 'import' ? await api.ui.restoreLocalRuntimeIdentity() : await api.ui.retryLocalRuntimeRecovery()
    publish({ result: observed(result) })
  } catch { publish({ result: snapshot.result, failed: true }) }
}
const retry = () => { void perform('retry') }
const choose = () => { void perform('import') }

export function useLocalRuntimeRecovery(active: boolean, onRestored?: () => void, follow = false) {
  const { result, action, failed } = useSyncExternalStore(subscribe, readSnapshot)
  const previous = useRef(result)
  useEffect(() => { if (active) void observe() }, [active])
  useEffect(() => {
    if (!active || !follow || action || result?.state === 'restored' || result?.state === 'unchanged') return
    // Follow startup and reconnection while Settings is visible. Each read settles
    // before the next delay; explicit checks stay available after the window ends.
    const delays = [750, 1500, 3000, 6000, 12000]
    let stopped = false, timer: ReturnType<typeof setTimeout>
    function schedule(index: number) {
      const delay = delays[index]
      if (stopped || delay === undefined) return
      timer = setTimeout(async () => { await observe(); schedule(index + 1) }, delay)
    }
    schedule(0)
    return () => { stopped = true; clearTimeout(timer) }
  }, [active, follow, result?.state, action])
  useEffect(() => {
    const prior = previous.current
    previous.current = result
    if (active && (result?.state === 'restored' && prior?.state !== 'restored' ||
        result?.state === 'unchanged' && prior?.state === 'deferred')) onRestored?.()
  }, [active, result, onRestored])

  const issue = active ? problem(result) : null
  const canImport = issue?.state === 'needs-backup'
  const connecting = issue?.state === 'connecting'
  const guidance = connecting ? 'The original identity is verified. Waiting for the local Node to respond.'
    : canImport ? issue?.code === 'IDENTITY_BACKUP_UNVERIFIED'
      ? 'That backup could not verify this Mac’s original identity. Choose another backup.'
      : 'Choose this Mac’s original identity backup to reconnect to your saved work.'
    : 'The local identity records could not be verified. Check them again to reconnect.'
  const notice: ServiceNoticeItem | null = issue ? {
    id: 'local-runtime-identity', cause: issue.code ?? issue.state,
    notice: { kind: 'indeterminate', notice: {
      step: connecting ? 'Reconnecting this Mac’s Node' : 'Couldn’t verify this Mac’s identity',
      mode: 'Your saved work is still in place.', restore: guidance
    } },
    ...(issue.code ? { detail: issue.code } : {}),
    action: { label: canImport ? 'Import original backup…' : connecting ? 'Reconnect' : 'Check again', run: canImport ? choose : retry }
  } : null
  return { notice, issue, guidance, canImport, action, failed, restoring: Boolean(action), refresh: observe, retry, choose }
}
