import { readRecallCard, recallCardHref, type RecallCard } from './recall-card.js'
export { readRecallCard, recallCardHref, recallCardParagraph, recallOriginInCard, recallCardBlocks, recallCardSourceHref, recallDailyDate, RECALL_SOURCE_LINK_TITLE, type RecallCard } from './recall-card.js'
import { AgentMuxError } from './errors.js'
export { AgentMuxError } from './errors.js'
import { isNotebookAddressId, type NotebookLibrarySnapshot, type NotebookState, type NoteResource } from './notebook-catalog.js'
import type { NotebookResolveParams, NotebookResolveResult } from './note-links.js'
import { parseNoteWikiQuery } from './note-links.js'
import { parseNoteProvenanceSnapshot, noteProvenanceResourceKey, type NoteProvenanceSnapshot } from './note-provenance.js'
import { fileUploadRevision } from './public-rpc-files.js'
import { readNoteMarkdownHeader } from './note-format.js'
export type NoteBlockForwarding = { blockId: string; includeBlockId: string; noteId: string }

/** Original file observations, never another Note body or relationship store. */
export type NoteContentObservation = { noteId: string; resource: NoteResource; libraryId?: string | null; kind?: 'shared-block'; fileIdentity?: 'confirmed' | 'unknown' | 'ambiguous'; relocatedFrom?: NoteResource; relocationRoot?: NoteResource } & (
  | { status: 'read'; revision: string; content: string; actualNoteId: string; blockIds: string[]; blockForwardings?: NoteBlockForwarding[]; unanchoredBlockCount?: number; noteProvenance?: NoteProvenanceSnapshot }
  | { status: 'missing' | 'unknown' | 'invalid' | 'identity-mismatch'; message: string; revision?: string; actualNoteId?: string })
export type NoteContentMetadata = NoteContentObservation extends infer O ? O extends NoteContentObservation ? Omit<O, 'content' | 'noteProvenance' | 'libraryId'> : never : never
export type NoteFileIdentity = { resource: NoteResource; revision: string }
export type NoteFileIdentityReview = { libraryId: string | null; coverage: 'complete' | 'partial'; conflicts: {
  noteId: string; files: NoteFileIdentity[]; registered?: NoteResource; possibleCopy: boolean
}[] }
export type NotebookGraphParams = { notebookId?: string; noteId?: string; maxBytes?: number; reviewFileIdentities?: boolean }
export type NotebookGraphScope = { kind: 'catalog' } | { kind: 'notebook'; notebookId: string } | { kind: 'note'; noteId: string }
export type NoteGraphEndpoint = { noteId: string; blockId: string }
export type NoteGraphTarget = { kind: 'page'; noteId: string } | { kind: 'block'; noteId: string; blockId: string } | { kind: 'unbound'; text: string }
export type NoteGraphOccurrence = { kind: 'stored'; referenceId: string } | { kind: 'text'; revision: string; from: number; to: number }
export type NoteGraphReference = { source: NoteGraphEndpoint; sourceResource: NoteResource; target: NoteGraphTarget; occurrence: NoteGraphOccurrence;
  /** A query observed from the saved source; its file binding and occurrence are unchanged. */
  query?: string;
  mode: 'reference' | 'embed' | 'link'; resolution: 'resolved' | 'missing' | 'unknown' | 'ambiguous' | 'unbound' }
export type RecallCardOccurrence = { source: NoteGraphEndpoint; card: RecallCard }
export type NotebookGraph = {
  catalogRevision: number
  scope: NotebookGraphScope
  /** Incoming links require examining the catalog, including closed pages in other Notebooks. */
  scannedScope: 'catalog'
  completeness: 'complete' | 'partial' | 'unknown'
  observations: NoteContentMetadata[]
  duplicateNoteIds: string[]
  hierarchy: { parentNoteId: string; noteId: string }[]
  references: NoteGraphReference[]
  recallCards?: RecallCardOccurrence[]
  fileIdentities?: NoteFileIdentityReview
}
export type NotebookReadOptions = { signal?: AbortSignal; libraryId?: string }
export type NotebookObservationPort = {
  scan?(params: import('./note-corpus.js').NoteCorpusParams, options?: { signal?: AbortSignal }): Promise<import('./note-corpus.js').NoteCorpusResult>
  resolve(state: NotebookState, params: NotebookResolveParams, options?: NotebookReadOptions): Promise<NotebookResolveResult>
  content(state: NotebookState, noteId: string, options?: NotebookReadOptions & { maxBytes?: number }): Promise<NoteContentObservation>
  graph(state: NotebookState, params: NotebookGraphParams, options?: NotebookReadOptions): Promise<NotebookGraph>
}
/** Explicit saved forwarding declarations never create virtual host content nodes. */
export function resolveObservedNoteBlock(sources: readonly { noteId: string; actualNoteId?: string; status: string; blockIds?: readonly string[]; blockForwardings?: readonly NoteBlockForwarding[]; kind?: 'shared-block'; fileIdentity?: 'confirmed' | 'unknown' | 'ambiguous' }[], target: NoteGraphEndpoint): { status: 'resolved'; target: NoteGraphEndpoint } | { status: 'ambiguous' | 'missing' | 'unknown' } {
  const trail = new Set<string>()
  let current = target
  while (true) {
    const key = JSON.stringify(current)
    if (trail.has(key)) return { status: 'unknown' }
    trail.add(key)
    const candidates = sources.filter(source => source.noteId === current.noteId || source.actualNoteId === current.noteId)
    if (candidates.length > 1) return { status: 'ambiguous' }
    const source = candidates[0]
    if (!source || source.status !== 'read') return { status: source?.status === 'missing' ? 'missing' : 'unknown' }
    const present = source.blockIds?.includes(current.blockId) ?? false
    const forwards = source.blockForwardings?.filter(item => item.blockId === current.blockId) ?? []
    if (forwards.length > 1 || present && forwards.length) return { status: 'ambiguous' }
    if (present) return { status: 'resolved', target: current }
    if (!forwards.length) return { status: trail.size > 1 ? 'unknown' : 'missing' }
    const forward = forwards[0]!, destinations = sources.filter(item => item.noteId === forward.noteId || item.actualNoteId === forward.noteId)
    if (destinations.length > 1 || destinations[0]?.fileIdentity === 'ambiguous') return { status: 'ambiguous' }
    const destination = destinations[0]
    if (destination?.status !== 'read' || destination.kind !== 'shared-block' || destination.fileIdentity !== 'confirmed') return { status: 'unknown' }
    current = { noteId: forward.noteId, blockId: current.blockId }
  }
}
const sameNoteWorkspace = (a: NoteResource, b: NoteResource): boolean =>
  a.hostId === b.hostId && a.workspaceId === b.workspaceId && a.workspacePath === b.workspacePath
const withinNoteRoot = (file: NoteResource, root: NoteResource): boolean =>
  sameNoteWorkspace(file, root) && (root.path === '.' || file.path.startsWith(root.path + '/'))
const validRelocation = (file: NoteResource, from: NoteResource, root?: NoteResource): boolean =>
  noteProvenanceResourceKey(file) !== noteProvenanceResourceKey(from) &&
  (root ? withinNoteRoot(file, root) : sameNoteWorkspace(file, from))

/** Validate a content receipt against the exact catalog used for the read. */
export function noteContentInCatalogScope(state: NotebookState, observation: NoteContentMetadata): boolean {
  const page = state.pages[observation.noteId]
  if (observation.relocatedFrom) {
    const target = noteProvenanceResourceKey(observation.resource)
    return Boolean(page && noteProvenanceResourceKey(page.resource) === noteProvenanceResourceKey(observation.relocatedFrom) &&
      validRelocation(observation.resource, page.resource, observation.relocationRoot) &&
      !Object.values(state.pages).some(other => other.noteId !== page.noteId && noteProvenanceResourceKey(other.resource) === target))
  }
  if (page) return noteProvenanceResourceKey(page.resource) === noteProvenanceResourceKey(observation.resource)
  return observation.status === 'read' ? observation.kind === 'shared-block' : true
}
export function requireNotebookLibrary(snapshot: NotebookLibrarySnapshot, expectedLibraryId?: string): void {
  if (expectedLibraryId !== undefined && snapshot.libraryId !== expectedLibraryId)
    throw new AgentMuxError('The linked Notes library is unavailable on this owner. Use the device or authorized Host serving the original library and retry.', 'NOTEBOOK_READ_UNCONFIRMED')
}

/** Use the same original catalog and library for the scope check, body read and result. */
export async function observeNotebookLibraryContent(snapshot: NotebookLibrarySnapshot, owner: NotebookObservationPort,
  noteId: string, options?: { libraryId?: string; maxBytes?: number; signal?: AbortSignal }): Promise<NoteContentObservation> {
  requireNotebookLibrary(snapshot, options?.libraryId)
  options?.signal?.throwIfAborted()
  const body = parseNoteContentObservation(await owner.content(snapshot.state, noteId, {
    ...options, ...(snapshot.libraryId ? { libraryId: snapshot.libraryId } : {})
  }))
  if (body.noteId !== noteId || !noteContentInCatalogScope(snapshot.state, body) ||
      body.libraryId !== undefined && body.libraryId !== snapshot.libraryId)
    throw new AgentMuxError('The original reader returned another Notes library, Note or resource.', 'CONTROL_PROTOCOL_ERROR')
  return { ...body, libraryId: snapshot.libraryId }
}

const bad = (message: string): never => { throw new AgentMuxError(message, 'INVALID_CONTROL_REQUEST') }
const object = (value: unknown, fields: readonly string[]): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) bad('Unexpected Note observation fields.')
  return value as Record<string, unknown>
}
const id = (value: unknown): string => typeof value === 'string' && value.length > 0 && !value.includes('\0') ? value : bad('An exact Note observation identity is required.')
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : bad('A Note observation list is required.')
const member = (value: unknown, values: readonly string[]) => { if (!values.includes(value as string)) bad('Unknown Note observation state.') }
const count = (value: unknown) => { if (!Number.isSafeInteger(value) || (value as number) < 0) bad('Invalid Note observation revision.') }
const resource = (value: unknown): NoteResource => { const r = object(value, ['hostId', 'workspaceId', 'workspacePath', 'path']); for (const key of ['hostId', 'workspaceId', 'workspacePath', 'path']) id(r[key]); if ((r.path as string).startsWith('/') || (r.path as string).split(/[\\/]/).includes('..')) bad('A Note requires its original relative resource.'); return r as NoteResource }
export function parseNotebookObservationParams(value: unknown, inspect = false): NotebookGraphParams & { operationId?: string; content?: boolean; libraryId?: string } {
  const p = object(value, inspect ? ['notebookId', 'noteId', 'operationId', 'content', 'maxBytes', 'libraryId'] : ['notebookId', 'noteId', 'maxBytes', 'reviewFileIdentities'])
  for (const key of ['notebookId', 'noteId', 'operationId']) if (p[key] !== undefined) id(p[key])
  if (p.reviewFileIdentities !== undefined && (typeof p.reviewFileIdentities !== 'boolean' || p.notebookId !== undefined || p.noteId !== undefined))
    bad('File identity review requires the whole Recall library.')
  if (p.libraryId !== undefined && !isNotebookAddressId(p.libraryId)) bad('An exact original Notes library ID is required.')
  if ([p.notebookId, p.noteId, p.operationId].filter(v => v !== undefined).length > 1) bad('Choose exactly one original Notebook, Note or operation.')
  if (p.content !== undefined && typeof p.content !== 'boolean') bad('Note content observation must be explicit.')
  if (p.content === true && p.noteId === undefined) bad('Content requires an exact Note ID.')
  if (p.maxBytes !== undefined && (!Number.isSafeInteger(p.maxBytes) || (p.maxBytes as number) < 1)) bad('The per-file read byte cap must be a positive integer.')
  if (inspect && p.maxBytes !== undefined && p.content !== true) bad('A content byte cap requires --content.')
  return p as ReturnType<typeof parseNotebookObservationParams>
}
function protocolResult<T>(read: () => T): T {
  try { return read() } catch (error) {
    if (error instanceof AgentMuxError && error.code === 'INVALID_CONTROL_REQUEST') throw new AgentMuxError(error.message, 'CONTROL_PROTOCOL_ERROR')
    throw error
  }
}
export function parseNoteContentObservation(value: unknown): NoteContentObservation
export function parseNoteContentObservation(value: unknown, includeContent: true): NoteContentObservation
export function parseNoteContentObservation(value: unknown, includeContent: false): NoteContentMetadata
export function parseNoteContentObservation(value: unknown, includeContent = true): NoteContentObservation | NoteContentMetadata {
  return protocolResult(() => validateNoteContentObservation(value, includeContent))
}
function validateNoteContentObservation(value: unknown, includeContent: boolean): NoteContentObservation | NoteContentMetadata {
  const p = object(value, ['noteId', 'resource', 'libraryId', 'kind', 'fileIdentity', 'status', 'revision', 'content', 'actualNoteId', 'blockIds', 'blockForwardings', 'unanchoredBlockCount', 'noteProvenance', 'message', 'relocatedFrom', 'relocationRoot'])
  id(p.noteId); const observedResource = resource(p.resource)
  if (p.kind !== undefined && p.kind !== 'shared-block') bad('The original Note content kind is invalid.')
  if (p.libraryId !== undefined && (!includeContent || p.libraryId !== null && !isNotebookAddressId(p.libraryId))) bad('The original Notes library observation is invalid.')
  if (p.fileIdentity !== undefined && (p.kind !== 'shared-block' || p.status !== 'read' || typeof p.fileIdentity !== 'string' || !['confirmed','unknown','ambiguous'].includes(p.fileIdentity))) bad('The shared file identity observation is invalid.')
  if (p.relocationRoot !== undefined && p.relocatedFrom === undefined) bad('A relocation root needs the registered Note resource.')
  if (p.relocatedFrom !== undefined) {
    const from = resource(p.relocatedFrom)
    const root = p.relocationRoot === undefined ? undefined : resource(p.relocationRoot)
    const header = typeof p.content === 'string' ? readNoteMarkdownHeader(p.content) : null
    if (!validRelocation(observedResource, from, root) || p.actualNoteId !== p.noteId || typeof p.revision !== 'string' ||
        (p.status === 'read' ? includeContent && (header?.status !== 'valid' || header.noteId !== p.noteId) : p.status !== 'invalid')) bad('The relocated content must confirm the same original Note and Workspace.')
  }
  if (p.status === 'read') {
    if (p.unanchoredBlockCount !== undefined) count(p.unanchoredBlockCount)
    id(p.revision); id(p.actualNoteId); if (p.noteId !== p.actualNoteId) bad('A confirmed Note body belongs to another identity.')
    if (includeContent ? typeof p.content !== 'string' : p.content !== undefined) bad('Invalid Note content payload.')
    list(p.blockIds).forEach(id); if (new Set(p.blockIds as string[]).size !== (p.blockIds as string[]).length) bad('Duplicated observed block identities.'); if (p.message !== undefined) bad('Unexpected read issue.')
    if (p.blockForwardings !== undefined) for (const declared of list(p.blockForwardings)) {
      const forward = object(declared, ['blockId','includeBlockId','noteId']); id(forward.blockId); id(forward.includeBlockId); id(forward.noteId)
      if (!(p.blockIds as string[]).includes(String(forward.includeBlockId)) || forward.blockId === forward.includeBlockId) bad('A forwarded address has no original include owner.')
    }
    if (p.noteProvenance !== undefined) {
      if (!includeContent) bad('A graph metadata observation cannot include per-block authorship.')
      let metadata: NoteProvenanceSnapshot
      try { metadata = parseNoteProvenanceSnapshot(p.noteProvenance) } catch { return bad('The original Note metadata is unconfirmed.') }
      const blockIds = new Set(p.blockIds as string[])
      if (metadata.noteId !== p.noteId || metadata.revision !== p.revision || fileUploadRevision(new TextEncoder().encode(p.content as string)) !== p.revision || noteProvenanceResourceKey(metadata.resource) !== noteProvenanceResourceKey(p.resource as NoteResource) ||
          Object.keys(metadata.blocks).some(id => !blockIds.has(id)) || metadata.status === 'recorded' && Object.keys(metadata.blocks).length !== blockIds.size) bad('The Note metadata belongs to another original body, block set or revision.')
    }
  } else {
    member(p.status, ['missing', 'unknown', 'invalid', 'identity-mismatch']); id(p.message)
    if (p.revision !== undefined) id(p.revision); if (p.actualNoteId !== undefined) id(p.actualNoteId)
    if (p.content !== undefined || p.blockIds !== undefined || p.blockForwardings !== undefined || p.unanchoredBlockCount !== undefined || p.noteProvenance !== undefined) bad('Unconfirmed Note body cannot report parsed content.')
  }
  return value as NoteContentObservation | NoteContentMetadata
}
export function parseNotebookGraph(value: unknown, params: NotebookGraphParams): NotebookGraph {
  return protocolResult(() => validateNotebookGraph(value, params))
}
function validateNotebookGraph(value: unknown, params: NotebookGraphParams): NotebookGraph {
  const p = object(value, ['catalogRevision', 'scope', 'scannedScope', 'completeness', 'observations', 'duplicateNoteIds', 'hierarchy', 'references', 'recallCards', 'fileIdentities'])
  count(p.catalogRevision)
  const expected: NotebookGraphScope = params.noteId ? { kind: 'note', noteId: params.noteId } : params.notebookId ? { kind: 'notebook', notebookId: params.notebookId } : { kind: 'catalog' }
  const s = object(p.scope, ['kind', 'notebookId', 'noteId'])
  if (s.kind !== expected.kind || s.noteId !== ('noteId' in expected ? expected.noteId : undefined) || s.notebookId !== ('notebookId' in expected ? expected.notebookId : undefined)) bad('The graph belongs to another requested scope.')
  if (p.scannedScope !== 'catalog') bad('The incoming graph scan scope is unconfirmed.')
  member(p.completeness, ['complete', 'partial', 'unknown'])
  const observations = list(p.observations).map(v => parseNoteContentObservation(v, false))
  list(p.duplicateNoteIds).forEach(id)
  const resourceKey = (r: NoteResource) => JSON.stringify([r.hostId, r.workspaceId, r.workspacePath, r.path])
  if (new Set(observations.map(o => resourceKey(o.resource))).size !== observations.length) bad('Duplicated original resource observations.')
  const grouped = new Map<string, typeof observations>()
  for (const o of observations) { const list = grouped.get(o.noteId) ?? []; list.push(o); grouped.set(o.noteId, list) }
  const byNoteId = new Map([...grouped].filter(([,list]) => list.length === 1).map(([id,list]) => [id,list[0]!]))
  const byResource = new Map(observations.map(o => [resourceKey(o.resource), o]))
  if (Boolean(params.reviewFileIdentities) !== (p.fileIdentities !== undefined)) bad('The file identity review does not match the request.')
  if (p.fileIdentities !== undefined) {
    const review = object(p.fileIdentities, ['libraryId', 'coverage', 'conflicts']), notes = new Set<string>()
    if (review.libraryId !== null && !isNotebookAddressId(review.libraryId)) bad('The file identity review requires its original library.')
    member(review.coverage, ['complete', 'partial'])
    for (const value of list(review.conflicts)) {
      const group = object(value, ['noteId', 'files', 'registered', 'possibleCopy'])
      const note = id(group.noteId), files = list(group.files), paths = new Set<string>(), revisions = new Set<string>()
      if (notes.has(note) || files.length < 2 || typeof group.possibleCopy !== 'boolean') bad('The file identity conflict is not confirmed.')
      notes.add(note)
      if (group.registered !== undefined) resource(group.registered)
      for (const value of files) {
        const file = object(value, ['resource', 'revision']), path = resourceKey(resource(file.resource))
        if (paths.has(path) || !/^sha256:[a-f0-9]{64}$/u.test(id(file.revision))) bad('Invalid conflicting file resource or revision.')
        paths.add(path); revisions.add(file.revision as string)
      }
      if (group.possibleCopy !== (revisions.size < files.length)) bad('The copy hint must reflect saved bytes.')
    }
  }
  const observedBlocks = new Map(observations.filter(o => o.status === 'read').map(o => [resourceKey(o.resource), new Set(o.blockIds)]))
  const identities = new Map<string, Set<string>>()
  for (const observed of observations) if (observed.actualNoteId) {
    const locations = identities.get(observed.actualNoteId) ?? new Set<string>()
    locations.add(resourceKey(observed.resource)); identities.set(observed.actualNoteId, locations)
  }
  const duplicates = [...identities].filter(([, locations]) => locations.size > 1).map(([noteId]) => noteId)
  if (new Set(p.duplicateNoteIds as string[]).size !== duplicates.length || duplicates.some(noteId => !(p.duplicateNoteIds as string[]).includes(noteId))) bad('The duplicated Note identities do not match their original resources.')
  for (const observed of observations) {
    if (observed.fileIdentity === 'confirmed' && duplicates.includes(observed.noteId) || observed.fileIdentity === 'ambiguous' && !duplicates.includes(observed.noteId) || observed.kind === 'shared-block' && duplicates.includes(observed.noteId) && observed.fileIdentity !== 'ambiguous') bad('The shared file identity contradicts its observed duplicate resources.')
  }
  if (params.noteId && !grouped.has(params.noteId)) bad('The requested Note observation is missing.')
  if (p.completeness === 'complete' && (observations.some(o => o.status !== 'read' || (o.unanchoredBlockCount ?? 0) > 0) || (p.duplicateNoteIds as unknown[]).length > 0)) bad('Incomplete file observations cannot confirm the whole graph.')
  list(p.hierarchy).forEach(v => { const e = object(v, ['parentNoteId', 'noteId']); id(e.parentNoteId); id(e.noteId); if (![e.parentNoteId, e.noteId].every(noteId => grouped.has(noteId as string))) bad('An original hierarchy endpoint is outside the observed catalog.') })
  const endpoint = (v: unknown) => { const e = object(v, ['noteId', 'blockId']); id(e.noteId); id(e.blockId) }
  if (p.recallCards !== undefined) list(p.recallCards).forEach(value => {
    const entry = object(value, ['source', 'card'])
    endpoint(entry.source)
    const source = entry.source as NoteGraphEndpoint
    const original = byNoteId.get(source.noteId)
    const card = object(entry.card, ['id', 'title', 'reference', 'routeHostId']) as RecallCard
    if (!original || original.status !== 'read' || !original.blockIds.includes(source.blockId) ||
      duplicates.includes(source.noteId) || params.noteId && source.noteId !== params.noteId) bad('The card must come from an observed original Note block.')
    try { if (!readRecallCard(recallCardHref(card), card.title)) bad('The original card reference is invalid.') }
    catch { bad('The original card reference is invalid.') }
  })
  list(p.references).forEach(v => {
    const e = object(v, ['source', 'sourceResource', 'target', 'occurrence', 'mode', 'resolution', 'query']); endpoint(e.source); resource(e.sourceResource); member(e.mode, ['reference', 'embed', 'link']); member(e.resolution, ['resolved', 'missing', 'unknown', 'ambiguous', 'unbound'])
    const source = e.source as NoteGraphEndpoint, target = object(e.target, ['kind', 'noteId', 'blockId', 'text'])
    const original = byResource.get(resourceKey(e.sourceResource as NoteResource))
    if (!original || original.noteId !== source.noteId || original.status !== 'read' || !observedBlocks.get(resourceKey(original.resource))?.has(source.blockId)) bad('The reference source is not an accurately observed original block.')
    const occurrence = object(e.occurrence, ['kind', 'referenceId', 'revision', 'from', 'to'])
    if (occurrence.kind === 'stored') { id(occurrence.referenceId); if (occurrence.revision !== undefined || occurrence.from !== undefined || occurrence.to !== undefined) bad('A stored occurrence cannot report derived positions.') }
    else if (occurrence.kind === 'text') {
      if (e.mode !== 'link' || occurrence.referenceId !== undefined || occurrence.revision !== original?.revision || !Number.isSafeInteger(occurrence.from) || Number(occurrence.from) < 0 || !Number.isSafeInteger(occurrence.to) || Number(occurrence.to) <= Number(occurrence.from)) bad('The text occurrence belongs to another original revision.')
    } else bad('The original occurrence identity is missing.')
    const query = e.query === undefined ? null : typeof e.query === 'string' ? parseNoteWikiQuery(e.query) : null
    if (e.query !== undefined && (e.mode !== 'link' || query?.status !== 'valid')) bad('The observed Note query is invalid.')
    if (target.kind === 'unbound') {
      id(target.text)
      if (e.mode !== 'link' || !['unbound', 'missing', 'unknown', 'ambiguous'].includes(String(e.resolution)) || target.noteId !== undefined || target.blockId !== undefined || p.completeness === 'complete' || e.query !== undefined && e.query !== target.text || e.resolution !== 'unbound' && !query) bad('An unbound query cannot grant a confirmed target.')
      return
    }
    if (e.resolution === 'unbound' || occurrence.kind === 'text' && !query) bad('A text target requires its original observed query.')
    id(target.noteId)
    if (target.kind === 'block') id(target.blockId)
    else if (target.kind !== 'page' || target.blockId !== undefined || !['link','embed'].includes(String(e.mode))) bad('Invalid page or block reference target.')
    if (target.text !== undefined || e.mode === 'reference' && target.kind !== 'block') bad('The original target kind is invalid.')
    if (query && (e.resolution !== 'resolved' || query.status !== 'valid' || Boolean(query.query.fragment) !== (target.kind === 'block'))) bad('The observed query does not confirm this target kind.')
    if (params.noteId && source.noteId !== params.noteId && target.noteId !== params.noteId) bad('The returned edge does not touch the requested Note.')
    if (e.resolution === 'resolved') {
      const destination = byNoteId.get(target.noteId as string)
      if (!destination || destination.status !== 'read' || duplicates.includes(target.noteId as string) || target.kind === 'block' && resolveObservedNoteBlock(observations, { noteId: String(target.noteId), blockId: String(target.blockId) }).status !== 'resolved') bad('The reference target is not an accurately observed original target.')
      if (target.kind === 'page' && e.mode === 'embed' && (destination?.kind !== 'shared-block' || destination.fileIdentity !== 'confirmed')) bad('A whole-file include must name shared Markdown content.')
    }
    if (p.completeness === 'complete' && !grouped.has(target.noteId as string)) bad('The graph contains an unobserved external target.')
    if (e.resolution === 'missing') { const destination = byNoteId.get(target.noteId as string); if (!destination || destination.status !== 'missing' && !(target.kind === 'block' && resolveObservedNoteBlock(observations, { noteId: String(target.noteId), blockId: String(target.blockId) }).status === 'missing')) bad('The original target is unknown, not confirmed missing.') }
    if (e.resolution === 'ambiguous' && !duplicates.includes(target.noteId as string) && !(target.kind === 'block' && resolveObservedNoteBlock(observations, { noteId: String(target.noteId), blockId: String(target.blockId) }).status === 'ambiguous')) bad('The ambiguous target has no observed duplicate identity.')
  })
  return value as NotebookGraph
}
