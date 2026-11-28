import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '../store'
import type { WorkspaceTool } from './surface-tool-dock'

export type SpaceContentPresentation = {
  expanded: boolean
  expand(): void
  collapse(): void
}

export const SpaceContentPresentationContext = createContext<SpaceContentPresentation | null>(null)
export function useSpaceContentPresentation() { return useContext(SpaceContentPresentationContext) }

type Expansion = {
  workspaceId: string
  selection: ReturnType<typeof useAppStore.getState>['workbenchSpaceSelection']
  workspaceTool: WorkspaceTool
  toolsOpen: boolean
}

/** An explicit view of the existing content slot. Spatial identity and layout stay with their owner. */
export function useSpaceContentPresentationOwner(): SpaceContentPresentation {
  const [expansion, setExpansion] = useState<Expansion | null>(null)
  const current = useRef<Expansion | null>(null)
  useLayoutEffect(() => useAppStore.subscribe(state => {
    const owner = current.current
    if (owner && (state.mainSurface !== 'workbench' || state.activeWorkspaceId !== owner.workspaceId ||
      state.workbenchSpaceSelection !== owner.selection || state.workspaceTool !== owner.workspaceTool || state.toolsOpen !== owner.toolsOpen)) {
      current.current = null
      setExpansion(null)
    }
  }), [])
  const expand = useCallback(() => {
    const state = useAppStore.getState()
    if (state.mainSurface !== 'workbench' || !state.activeWorkspaceId) return
    const owner = { workspaceId: state.activeWorkspaceId, selection: state.workbenchSpaceSelection,
      workspaceTool: state.workspaceTool, toolsOpen: state.toolsOpen }
    current.current = owner
    setExpansion(owner)
  }, [])
  // Each async caller keeps its original view intent. Its late result cannot close a later home.
  const collapse = useCallback(() => {
    if (current.current !== expansion) return
    current.current = null
    setExpansion(null)
  }, [expansion])
  return useMemo(() => ({ expanded: expansion !== null, expand, collapse }), [expansion, expand, collapse])
}
