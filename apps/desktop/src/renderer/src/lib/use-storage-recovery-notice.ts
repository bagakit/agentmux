import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { dequal } from 'dequal'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { DesktopStorageRecoveryPoint, DesktopStorageRecoveryRead } from '../../../shared/storage-recovery'
import { api } from './api'
import { storageRecoveryNotice } from './storage-recovery-notice'
import { useLocalRuntimeRecovery } from './use-local-runtime-recovery'

type RecoveryObservation = {
  read: DesktopStorageRecoveryRead | null
  point: DesktopStorageRecoveryPoint | null
  error: string | null
}

/** Only caches exact owner observations for this mounted reader; no backup state or persistence owner. */
export function useStorageRecoveryNotice() {
  const { notice: identityRecovery, refresh: refreshIdentity } = useLocalRuntimeRecovery(!__AGENTMUX_WEB_PREVIEW__)
  const hasIdentityRecoveryNotice = Boolean(identityRecovery)
  const [{ read, point, error }, setObservation] = useState<RecoveryObservation>({ read: null, point: null, error: null })
  const mounted = useRef(false), observation = useRef(0)
  const accept = useCallback((value: DesktopStorageRecoveryRead, generation: number) => {
    if (!mounted.current || generation !== observation.current) return
    setObservation(current => {
      if (current.error === null && dequal(current.read, value)) return current
      const point = value.status.lastGeneration ??
        (current.read?.owner.runtimeId === value.owner.runtimeId ? current.point : null)
      return { read: value, point, error: null }
    })
  }, [])
  const reject = useCallback((cause: unknown, generation: number) => {
    if (!mounted.current || generation !== observation.current) return
    const message = presentError(cause)
    setObservation(current => current.error === message ? current : { ...current, error: message })
  }, [])
  const check = useCallback(async () => {
    const generation = ++observation.current
    try { accept(await api.ui.readStorageRecovery(), generation) }
    catch (error) {
      if (mounted.current && generation === observation.current) {
        reject(error, generation)
        refreshIdentity()
      }
    }
  }, [accept, reject, refreshIdentity])
  useEffect(() => {
    if (__AGENTMUX_WEB_PREVIEW__ || hasIdentityRecoveryNotice) return
    mounted.current = true
    let stopped = false, timer: ReturnType<typeof setTimeout> | undefined
    const observe = async () => { await check(); if (!stopped) timer = setTimeout(() => { void observe() }, 5_000) }
    void observe()
    return () => { stopped = true; mounted.current = false; ++observation.current; clearTimeout(timer) }
  }, [check, hasIdentityRecoveryNotice])
  const retry = useCallback(async () => {
    if (!read) { await check(); return }
    const generation = ++observation.current
    try { accept(await api.ui.createStorageBackup(read.owner), generation) }
    catch (error) { reject(error, generation) }
  }, [read, accept, check, reject])
  const backupNotice = useMemo(() => storageRecoveryNotice(read, point, error, () => { void retry() }, () => { void check() }), [read, point, error, retry, check])
  return identityRecovery ?? backupNotice
}
