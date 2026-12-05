import type { BrowserFrameDocument } from './browser-frame-documents.js'
import type { NormalizedBrowserSnapshotQuery } from './browser-snapshot-query.js'
import type { BrowserScopedSnapshot } from './model/browser-snapshot-query.js'
import type { BrowserElementRect, BrowserPageFrameFailure, BrowserPageNode } from './model/page.js'

/** Private capture facts. An empty frame can navigate even when no matched node mentions it. */
export type BrowserSnapshotIdentity = {
  documents: Pick<BrowserFrameDocument, 'frameId' | 'loaderId' | 'sessionId'>[]
  /** Original read failures keyed by discovered document, only for local queries. */
  documentFailures?: ReadonlyMap<string, BrowserPageFrameFailure>
  supplementIncomplete: boolean
  regionBackendNodeId?: number
  viewport?: BrowserElementRect
}

export type BrowserSnapshotBaseline = {
  snapshot: BrowserScopedSnapshot
  identity: BrowserSnapshotIdentity
  interactiveOnly: boolean
  maxNodes: number
}

/** Retain a bounded projection, never the full graph, scope membership or CDP senders. */
export function browserSnapshotBaseline(
  snapshot: BrowserScopedSnapshot,
  identity: BrowserSnapshotIdentity,
  { interactiveOnly, maxNodes }: NormalizedBrowserSnapshotQuery
): BrowserSnapshotBaseline {
  return { snapshot, identity, interactiveOnly, maxNodes }
}

function sameScope(a: BrowserSnapshotBaseline, b: BrowserSnapshotBaseline): boolean {
  const left = a.snapshot.observation.scope
  const right = b.snapshot.observation.scope
  const va = a.identity.viewport
  const vb = b.identity.viewport
  // Ref tokens expire on every publication. Compare their resolved document and root.
  return left.kind === right.kind && left.document === right.document && left.within === right.within &&
    a.identity.regionBackendNodeId === b.identity.regionBackendNodeId &&
    va?.x === vb?.x && va?.y === vb?.y && va?.width === vb?.width && va?.height === vb?.height &&
    a.interactiveOnly === b.interactiveOnly && a.maxNodes === b.maxNodes
}

function indexSnapshot({ snapshot, identity }: BrowserSnapshotBaseline) {
  const documents = new Map<string, BrowserSnapshotIdentity['documents'][number]>()
  for (const document of identity.documents) {
    if (!document.frameId || !document.loaderId || document.sessionId === '' || documents.has(document.frameId)) return null
    documents.set(document.frameId, document)
  }
  const { scope } = snapshot.observation
  if (!documents.size || (scope.document !== null && !documents.has(scope.document))) return null
  if ((scope.within || scope.withinRef) && !identity.regionBackendNodeId) return null
  if ((scope.kind === 'viewport' || scope.kind === 'subtree-viewport') && !identity.viewport) return null

  const nodes = new Map<string, BrowserPageNode>()
  for (const node of snapshot.nodes) {
    const document = node.frameId && documents.get(node.frameId)
    if (!document || document.sessionId !== node.sessionId || !Number.isSafeInteger(node.backendNodeId) || node.backendNodeId <= 0) return null
    // Exactly one verified sender/loader per frame. The numeric suffix cannot alias another frame.
    const key = `${node.frameId}:${node.backendNodeId}`
    if (nodes.has(key)) return null
    nodes.set(key, node)
  }
  return { documents, nodes }
}

function sameSemantics(a: BrowserPageNode, b: BrowserPageNode): boolean {
  return a.role === b.role && a.name === b.name && a.depth === b.depth && (a.ref === '') === (b.ref === '') &&
    a.state?.checked === b.state?.checked && a.state?.pressed === b.state?.pressed &&
    a.state?.selected === b.state?.selected && a.state?.disabled === b.state?.disabled &&
    a.state?.expanded === b.state?.expanded && a.state?.required === b.state?.required
}

type FullReason = Extract<BrowserScopedSnapshot['changes'], { kind: 'full' }>['reason']

/** Compare two complete projections in linear work. Missing evidence never proves removal. */
export function projectBrowserChanges(
  previous: BrowserSnapshotBaseline | null,
  next: BrowserSnapshotBaseline
): BrowserScopedSnapshot {
  const { snapshot } = next
  const full = (reason: FullReason): BrowserScopedSnapshot => ({ ...snapshot, changes: { kind: 'full', reason } })
  if (!previous) return full('no-baseline')
  if (previous.snapshot.navigationId !== snapshot.navigationId) return full('navigation-changed')
  if (!sameScope(previous, next)) return full('scope-changed')
  for (const { snapshot: page, identity } of [previous, next]) {
    if (page.observation.truncated) return full('truncated')
    const scopedDocument = page.observation.scope.document
    // Only the capture owner's exact failure record can prove an out-of-scope read.
    const missing = page.missingFrames.some(failure => !scopedDocument || failure.frameId === scopedDocument ||
      identity.documentFailures?.get(failure.frameId) !== failure)
    if (identity.supplementIncomplete || missing || page.observation.unlocated ||
      page.nodes.length !== page.observation.matched) return full('incomplete')
    if (!page.navigationId) return full('identity-unavailable')
  }

  const before = indexSnapshot(previous)
  const after = indexSnapshot(next)
  if (!before || !after) return full('identity-unavailable')
  if (before.documents.size !== after.documents.size) return full('document-changed')
  for (const [frameId, document] of before.documents) {
    const current = after.documents.get(frameId)
    if (!current || current.loaderId !== document.loaderId || current.sessionId !== document.sessionId) return full('document-changed')
  }

  // Rank among survivors catches reorders without turning a leading insertion/removal into N updates.
  const retained = [...before.nodes.keys()].filter(key => after.nodes.has(key))
  const nodes: BrowserPageNode[] = []
  let rank = 0
  let added = 0
  for (const [key, node] of after.nodes) {
    const prior = before.nodes.get(key)
    if (!prior) added += 1
    else if (retained[rank++] === key && sameSemantics(prior, node)) continue
    nodes.push(node)
  }
  return {
    ...snapshot,
    nodes,
    observation: { ...snapshot.observation, returned: nodes.length },
    changes: { kind: 'delta', added, updated: nodes.length - added, removed: before.nodes.size - retained.length }
  }
}
