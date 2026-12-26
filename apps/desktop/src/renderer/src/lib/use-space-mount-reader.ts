import { useEffect, useState } from 'react'
import { observeSpaceSource } from './space-source-reader'
import type { SpaceMountRecord, SpaceMountEvent, SpaceMountSessionsEvent } from '../../../shared/space-mount'
import { api } from './api'
import { useAppStore } from '../store'
import { useWorkbenchDocument } from './workbench-document'
import { useWorkbenchDocumentVisibility } from './workbench-window-registry'

export function useMountedSpaceReader(target: SpaceMountRecord | undefined, active: boolean) {
  const id = JSON.stringify(target), [refresh, setRefresh] = useState(0)
  const foreground = useWorkbenchDocumentVisibility(useWorkbenchDocument())
  useEffect(() => {
    if (!target || !active || !foreground) return
    const controller = new AbortController(), state = useAppStore.getState()
    const observe = state.observeSpaceMount, observeSessions = state.observeSpaceMountSessions
    let generation = 0, spaceGeneration = 0, sessionsGeneration = 0, reopening = false
    const failed = new Set<'space' | 'sessions'>()
    const reopen = () => {
      if (controller.signal.aborted || reopening) return
      reopening = true
      setRefresh(value => value + 1)
    }
    // Connection recovery permits another original read; it is no source-health
    // receipt and never replays a business operation or an Agent input.
    const unsubscribe = api.sessions.onEvent(event => {
      if (event.hostId !== target.hostId || controller.signal.aborted) return
      const original = event.event
      if (!(original.type === 'connection-state' && original.state === 'restored') &&
        !(original.type === 'session-observation-state' && original.observation.state === 'ready')) return
      generation++
      if (failed.size) reopen()
    }, { kind: 'host-observation', hostId: target.hostId })
    const fail = (kind: 'space' | 'sessions', error: unknown) => {
      if (controller.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      const accessDenied = !!error && typeof error === 'object' && 'code' in error && error.code === 'CONTROL_PERMISSION_DENIED'
      if (kind === 'space') observe(target, { reading: false, error: message, accessDenied })
      else observeSessions(target, { error: message, accessDenied })
      if (accessDenied) return
      failed.add(kind)
      // A ready event can precede the old opening's rejection. Consume that
      // opportunity once; the next attempt starts with a fresh generation.
      if (generation > (kind === 'space' ? spaceGeneration : sessionsGeneration)) reopen()
    }
    state.trackSpaceMountReader(target, controller.signal)
    observe(target, { reading: true, accessDenied: false })
    observeSessions(target, { begin: true })
    const { signal } = controller
    const source = { hostId: target.hostId, reference: target.reference }
    const snapshot = (snapshot: Extract<SpaceMountEvent, { type: 'snapshot' }>['snapshot']) => {
      failed.delete('space')
      spaceGeneration = generation
      observe(target, { snapshot, reading: false, error: undefined, accessDenied: false })
    }
    observeSpaceSource(signal, (publish: (event: SpaceMountEvent) => void) => api.spaceMounts.watch(source, publish, signal),
      snapshot, event => snapshot(event.snapshot), error => fail('space', error))
    const observed = () => { failed.delete('sessions'); sessionsGeneration = generation }
    observeSpaceSource(signal, (publish: (event: SpaceMountSessionsEvent) => void) => api.spaceMounts.sessions(source, publish, signal),
      opening => { observeSessions(target, { opening }); observed() },
      (event, isCurrent) => { observeSessions(target, { observation: event.observation, isCurrent }); observed() },
      error => fail('sessions', error))
    return () => { controller.abort(); unsubscribe() }
  }, [id, active, foreground, refresh])
  return () => setRefresh(value => value + 1)
}

