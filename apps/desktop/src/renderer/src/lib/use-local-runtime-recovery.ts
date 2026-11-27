import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { LocalRuntimeRecoveryStatus } from '../../../shared/contracts'
import { api } from './api'
import type { ServiceNoticeItem } from './use-service-notices'

type Snapshot = { result: LocalRuntimeRecoveryStatus; action?: 'retry'; failed?: boolean }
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
  if (result?.state === 'connecting') return result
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

async function perform() {
  if (snapshot.action) return
  publish({ result: snapshot.result, action: 'retry' })
  try {
    const result = await api.ui.retryLocalRuntimeRecovery()
    publish({ result: observed(result) })
  } catch { publish({ result: snapshot.result, failed: true }) }
}
const retry = () => { void perform() }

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
    if (active && result?.state === 'restored' && prior?.state !== 'restored') onRestored?.()
  }, [active, result, onRestored])

  const issue = active ? problem(result) : null
  const guidance = 'Reconnect to the background service on this Mac. Your saved work stays in place.'
  const notice: ServiceNoticeItem | null = issue ? {
    id: 'local-runtime-connection', cause: issue.code ?? issue.state,
    notice: { kind: 'indeterminate', notice: {
      step: 'Reconnect this Mac’s Node',
      mode: 'This Mac’s Node hasn’t responded.', restore: guidance
    } },
    ...(issue.code ? { detail: issue.code } : {}),
    action: { label: 'Reconnect', run: retry }
  } : null
  return { notice, issue, guidance, action, failed, restoring: Boolean(action), refresh: observe, retry }
}
