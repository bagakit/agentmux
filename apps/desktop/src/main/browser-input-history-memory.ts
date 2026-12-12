import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { BrowserInputHistoryAppearance, BrowserInputHistoryScope, BrowserInputHistorySnapshot } from '../shared/browser-input-history.js'
import type { BrowserRecoveryPreviewStore } from './browser-recovery-preview.js'
import type { BrowserRecoveryPreviewScope } from '../shared/browser-recovery-preview.js'
import { resolveBrowserInput } from '../shared/browser-address.js'
import { coldBrowserDescriptors } from './browser-cold-descriptor.js'
import type { BrowserInputHistoryStore } from './browser-input-history.js'

type Sources = {
  history: Pick<BrowserInputHistoryStore, 'list' | 'fillAppearance'>
  graph(): Promise<AgentMuxSpatialGraph | null>
  knownScopes(): ReadonlyMap<string, BrowserRecoveryPreviewScope | null>
  previews: Pick<BrowserRecoveryPreviewStore, 'readPage' | 'historyCandidates'>
}

/** Enrich an existing history read from original saved facts; never acquire a page. */
export async function listBrowserInputHistoryWithAppearance(scope: BrowserInputHistoryScope, sources: Sources): Promise<BrowserInputHistorySnapshot> {
  if (scope.profileId === null) return { scope, entries: [] }
  // A damaged human-history file retains its original explicit error path.
  const original = await sources.history.list(scope), wanted = new Set<string>()
  for (const entry of original.entries) {
    if (entry.appearance?.title && entry.appearance.faviconDataUrl) continue
    try {
      const resolved = resolveBrowserInput(entry.text)
      if (resolved.kind === 'address') wanted.add(entry.appearance?.url ?? resolved.url)
    } catch { /* An unknown address keeps its exact original text; optional details cannot rewrite it. */ }
  }
  if (!wanted.size) return original

  let failed = false, graph: AgentMuxSpatialGraph | null = null
  try { graph = await sources.graph() } catch { failed = true }
  // Read live/released authority after the await: an owner created or switched meanwhile wins.
  let known: ReturnType<Sources['knownScopes']> | null = null
  try { known = sources.knownScopes() } catch { failed = true }
  const scopes = new Map<string, BrowserRecoveryPreviewScope>()
  const sameScope = (candidate: BrowserRecoveryPreviewScope) => candidate.mode === 'normal' &&
    candidate.workspaceId === scope.workspaceId && candidate.profileId === scope.profileId
  for (const [id, candidate] of known ?? []) if (candidate && sameScope(candidate)) scopes.set(id, candidate)
  if (graph && known) for (const { id, saved } of coldBrowserDescriptors(graph, known)) {
    if (saved?.mode !== 'normal' || saved.capsuleId || !saved.profileId) continue
    const candidate: BrowserRecoveryPreviewScope = { browserId: id, workspaceId: saved.workspaceId, mode: 'normal', profileId: saved.profileId }
    if (sameScope(candidate)) scopes.set(id, candidate)
  }

  const patches = new Map<string, BrowserInputHistoryAppearance>()
  function addDetail(patch: BrowserInputHistoryAppearance) {
    patches.set(patch.url, patch)
    if (patch.title && patch.faviconDataUrl) wanted.delete(patch.url)
  }
  // The preview owner serializes these reads per Profile. Leave room for live page writes.
  for (const candidate of sources.previews.historyCandidates(scopes.values(), wanted)) {
    if (!wanted.size) break
    try {
      const result = await sources.previews.readPage(candidate)
      if (result.warning) failed = true
      if (result.status === 'unavailable') failed = true
      if (result.status !== 'available') continue
      const memory = result.memory
      for (const entry of memory.history?.entries ?? []) if (wanted.has(entry.url) && entry.title) {
        const patch = patches.get(entry.url) ?? { url: entry.url, title: '' }
        if (!patch.title) addDetail({ ...patch, title: entry.title })
      }
      // A historical navigation entry has its own title, never the current document's favicon.
      if (wanted.has(memory.url) && memory.favicon) {
        const patch = patches.get(memory.url) ?? { url: memory.url, title: '' }
        if (!patch.faviconDataUrl) addDetail({ ...patch, faviconDataUrl: memory.favicon.dataUrl })
      }
    } catch { failed = true }
  }

  let current: BrowserInputHistorySnapshot
  try { current = await sources.history.fillAppearance(scope, [...patches.values()]) }
  catch {
    failed = true
    // Read the latest original rows, including a concurrent deletion. Never return a stale saved array.
    current = await sources.history.list(scope)
  }
  return failed ? { ...current, warning: 'Some saved page details could not be read or saved. Your original inputs and browsing remain available; retry history here.' } : current
}
