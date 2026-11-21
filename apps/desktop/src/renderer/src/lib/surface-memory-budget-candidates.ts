import { surfaceNavigationVisibility, type SurfaceNavigationInput } from './surface-navigation-visibility'
import { documentKey, type WorkbenchSurface, type WorkbenchTab } from './workbench-tabs'
import { assertUnreachableSurface } from './workbench-surface-kinds'
import type { SurfaceMemoryCandidate } from './surface-memory-budget'

export type SurfaceMemoryCollectionInput = SurfaceNavigationInput & {
  tabs: Readonly<Record<string, WorkbenchTab>>
  layouts: NonNullable<SurfaceNavigationInput['layouts']>
  documents: Readonly<Record<string, unknown>>
  dirtyDocuments: Readonly<Record<string, boolean>>
  savingDocuments: Readonly<Record<string, boolean>>
}

function reclaimableResource(
  surface: WorkbenchSurface,
  input: SurfaceMemoryCollectionInput
): Pick<SurfaceMemoryCandidate, 'kind' | 'ownerPresent' | 'canRebuild' | 'protected'> | null {
  switch (surface.kind) {
    case 'agent':
    case 'terminal':
    case 'launcher':
      // Terminal has its own replay/attachment contract (see surface-memory-budget.ts); agent/launcher
      // carry no releasable native owner in this budget. All three are intentionally not candidates.
      return null
    case 'git':
      if (!surface.selection || !surface.file) return null
      // Inline fixed diffs own the same rebuildable Monaco/payload resource as a Diff Region.
    case 'git-diff':
      return {
        kind: 'monaco',
        ownerPresent: true, canRebuild: true, protected: false
      }
    case 'file': {
      const key = documentKey(surface.workspaceId, surface.path)
      const documentPresent = Object.hasOwn(input.documents, key)
      return {
        kind: 'monaco',
        ownerPresent: documentPresent,
        canRebuild: documentPresent,
        // The in-memory document is the rebuild source, but never release a dirty or actively
        // saving buffer: this keeps the budget from becoming an accidental data-loss path.
        protected: Boolean(input.dirtyDocuments[key] || input.savingDocuments[key])
      }
    }
    case 'browser': {
      return {
        kind: 'browser',
        ownerPresent: Boolean(surface.browserId) && !surface.nativeOwnerDeferred && !surface.nativeOwnerUnavailable,
        // URL, profile and viewport are the complete retained Browser projection needed by Main's
        // restore contract. Keep the viewport in this proof as well: restoring with a default viewport
        // would be a visible identity change even though the native owner could technically be rebuilt.
        canRebuild: Boolean(surface.browserId && surface.url && surface.profileId && surface.viewport),
        // Navigation and a live Agent drive both require this exact Main owner to keep working.
        protected: !surface.nativeOwnerReleased && (surface.loading || surface.driving || surface.retention?.status !== 'eligible')
      }
    }
    default:
      return assertUnreachableSurface(surface)
  }
}

/** Build independent Browser/Monaco candidates from the Renderer projection. */
export function collectSurfaceMemoryCandidates(
  input: SurfaceMemoryCollectionInput
): SurfaceMemoryCandidate[] {
  const candidates: SurfaceMemoryCandidate[] = []
  let navigation: ReturnType<typeof surfaceNavigationVisibility> | undefined
  for (const tab of Object.values(input.tabs)) {
    if (!input.layouts[tab.workspaceId]) continue
    for (const surface of Object.values(tab.regions)) {
      const resource = reclaimableResource(surface, input)
      if (!resource) continue
      navigation ??= surfaceNavigationVisibility(input)
      const { navigationContextActive, tabVisible } = navigation.forSurface(tab, surface.regionId)
      candidates.push({
        ...resource,
        id: surface.regionId,
        visible: tabVisible,
        navigationContextActive,
        hiddenSinceMs: null,
        lastActivatedSeq: 0
      })
    }
  }
  return candidates
}
