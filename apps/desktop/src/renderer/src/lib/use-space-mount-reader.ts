import { useCallback, useEffect, useRef } from 'react'
import type { SpaceMountRecord } from '../../../shared/space-mount'
import { useAppStore } from '../store'
import { useWorkbenchDocument } from './workbench-document'
import { useWorkbenchDocumentVisibility } from './workbench-window-registry'

/** A View declares demand only. Region and selection changes within the same
 * Space do not change the subscribed scope. */
export function useSpaceSourceReader(target: SpaceMountRecord | undefined, visible: boolean) {
  const foreground = useWorkbenchDocumentVisibility(useWorkbenchDocument())
  const refresh = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    if (!target || !visible || !foreground) return
    const consumer = new AbortController()
    refresh.current = useAppStore.getState().trackSpaceMountReader(target, consumer.signal)
    return () => { refresh.current = undefined; consumer.abort() }
  }, [target?.hostId, target?.reference.runtimeId, target?.reference.spaceId, target?.zoneId, target?.workspaceId, visible, foreground])
  return useCallback(() => refresh.current?.(), [])
}
