import { useRef } from 'react'
import { useAppStore } from '../store'
import { moteConnectionTarget } from './mote-connection-default'
import type { MoteWorkfaceScope } from './mote-workface'
import { useScheduleRecords, type ScheduleQuery } from './schedule-controller'

/** Preserve observations only for the same original Mote while its address is unavailable. */
export function useMoteScheduleRecords(scope: MoteWorkfaceScope, active: boolean) {
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const target = moteConnectionTarget(scope, bindings)
  const identity = JSON.stringify([scope.workspace.hostId, scope.workspace.id, scope.workspace.path, scope.topic.id])
  const retained = useRef<{ identity: string; query: ScheduleQuery } | undefined>(undefined)
  if (target) retained.current = { identity, query: { mote: target } }
  const query = retained.current?.identity === identity ? retained.current.query : undefined
  const source = useScheduleRecords(query, active && Boolean(target))
  return { target, query, source }
}
