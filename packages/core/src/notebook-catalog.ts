import { isNoteJournalDay, noteJournalDay } from './note-format-metadata.js'

/** Durable knowledge references. Note bodies remain with their original filesystem owner. */
export const DEFAULT_NOTEBOOK_ID = 'quick-notes'
export type NotebookLibrarySnapshot = { libraryId: string | null; state: NotebookState }
export const isNotebookAddressId = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim()) &&
  !/[\u0000-\u001f\u007f]/u.test(value) && value !== '.' && value !== '..'
export const DEFAULT_NOTEBOOK_NAME = '随手记'
export type NotebookActor = { kind: 'user' | 'agent' | 'device'; id: string }
export type NotebookFollower = { actor: NotebookActor; followedAt: number }
export type NotebookWorkface = { zoneId: string; workspaceId: string }
export type NoteResource = { hostId: string; workspaceId: string; workspacePath: string; path: string }
export type NoteSource = { sourceId: string; url: string; title: string | null; recordedAt: number;
  operator?: NotebookActor; position?: { zoneId: string; tabId: string; regionId: string } }
export type Notebook = { notebookId: string; name: string; createdAt: number; workface?: NotebookWorkface }
export type NotebookPage = { noteId: string; notebookId: string; parentNoteId: string | null; title: string;
  resource: NoteResource; workface?: NotebookWorkface; journalDay?: string; createdAt: number; updatedAt: number; archivedAt?: number; sources: NoteSource[];
  topics: { spaceId: string; topicId?: string }[]; followers?: NotebookFollower[] }
export type NoteTrailEvent = { eventId: string; operationId: string; noteId: string; at: number; actor: NotebookActor;
  action: 'created' | 'moved' | 'renamed' | 'source-added' | 'organized' | 'relocated' | 'archived' | 'restored' | 'followed' | 'unfollowed';
  before: { notebookId: string; notebookName?: string; parentNoteId: string | null; title: string; resource: NoteResource; archivedAt?: number } | null;
  after: { notebookId: string; notebookName?: string; parentNoteId: string | null; title: string; resource: NoteResource; archivedAt?: number };
  source?: NoteSource; topic?: { spaceId: string; topicId?: string }; locationSource?: 'external' }
export type NotebookCopy = { kind: 'copy'; mode: 'duplicate' | 'adopt'; libraryId: string; noteId: string; title: string;
  resource: NoteResource; notebookId: string; source: { noteId: string; resource: NoteResource; revision: string } }
export type NotebookRelocation = { kind: 'relocate'; noteId: string; resource: NoteResource; from?: NoteResource; external?: { libraryId: string; revision: string } }
export type NotebookExternalMove = { noteId: string; from: NoteResource; resource: NoteResource; revision: string }
export type NotebookBatchRelocation = { kind: 'relocate-many'; libraryId: string; moves: NotebookExternalMove[] }
export type NotebookChange =
  | NotebookBatchRelocation
  | NotebookCopy
  | { kind: 'create'; notebookId: string; name: string; workface?: NotebookWorkface }
  | { kind: 'rename'; notebookId: string; name: string }
  | { kind: 'delete'; notebookId: string }
  | { kind: 'bind'; notebookId: string; workface: NotebookWorkface }
  | { kind: 'register'; noteId: string; notebookId?: string; parentNoteId?: string | null; title: string;
      resource: NoteResource; workface?: NotebookWorkface; journalDay?: string; source?: NoteSource }
  | { kind: 'move'; noteId: string; notebookId: string; parentNoteId: string | null }
  | { kind: 'rename-page'; noteId: string; title: string }
  | { kind: 'archive' | 'restore' | 'follow' | 'unfollow'; noteId: string }
  | { kind: 'source'; noteId: string; source: NoteSource }
  | { kind: 'organize'; noteId: string; topic: { spaceId: string; topicId?: string } }
  | NotebookRelocation
export type NotebookWrite = { expectedRevision: number; operationId: string; change: NotebookChange }
export type NotebookState = { schemaVersion: 1; revision: number; notebooks: Record<string, Notebook>;
  pages: Record<string, NotebookPage>; trail: NoteTrailEvent[];
  operations: Record<string, { fingerprint: string; actor: NotebookActor }> }
export const NOTEBOOK_JOURNAL_SLOT_OCCUPIED = 'NOTEBOOK_JOURNAL_SLOT_OCCUPIED'
export function notebookJournalCandidates(state: NotebookState, day: string): NotebookPage[] {
  return Object.values(state.pages).filter(page => noteJournalDay(page) === day)
}
export type NotebookObservation = { state: NotebookState } | { issue: string }
export type NotebookCopyInspection = {
  operationId: string
  status: 'not-applied' | 'unconfirmed' | 'file-saved' | 'registered'
  fileWrite: 'not-applied' | 'unconfirmed' | 'confirmed'
  noteId: string
  resource: NoteResource
  change: NotebookCopy
}
export type NotebookApi = { actor(): Promise<NotebookActor>; read(): Promise<NotebookState>; readLibrary(): Promise<NotebookLibrarySnapshot>; inspectCopyOperation(operationId: string): Promise<NotebookCopyInspection | null>; apply(input: NotebookWrite): Promise<NotebookState>;
  onChange(listener: (event: NotebookObservation) => void): () => void }
export function emptyNotebookState(): NotebookState {
  return { schemaVersion: 1, revision: 0, notebooks: { [DEFAULT_NOTEBOOK_ID]: { notebookId: DEFAULT_NOTEBOOK_ID,
    name: DEFAULT_NOTEBOOK_NAME, createdAt: 0 } }, pages: {}, trail: [], operations: {} }
}
export class NotebookInputError extends Error {
  readonly code = 'NOTEBOOK_INPUT_INVALID'
}
const invalid = (message: string): never => { throw new NotebookInputError(message) }
function object(value: unknown, fields?: readonly string[]): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('A knowledge object is required. Original pages are retained.')
  if (fields && Object.keys(value).some(key => !fields.includes(key))) invalid('Unexpected knowledge fields were retained outside this operation. Choose the original typed action.')
  return value as Record<string, any>
}
function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) invalid(`An exact ${field} is required.`)
  return value as string
}
function timestamp(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) invalid('A confirmed record time is required.')
  return value as number
}
function resource(value: unknown): NoteResource {
  const r = object(value, ['hostId', 'workspaceId', 'workspacePath', 'path'])
  for (const key of ['hostId', 'workspaceId', 'workspacePath', 'path']) text(r[key], key)
  if (r.path.startsWith('/') || r.path.split(/[\\/]/).includes('..')) invalid('A Note resource uses its original Workspace-relative file path.')
  return { hostId: r.hostId, workspaceId: r.workspaceId, workspacePath: r.workspacePath, path: r.path }
}
export function parseNotebookCopy(value: unknown): NotebookCopy {
  const copy = object(value, ['kind', 'mode', 'libraryId', 'noteId', 'notebookId', 'title', 'resource', 'source'])
  const source = object(copy.source, ['noteId', 'resource', 'revision'])
  if (copy.kind !== 'copy' || !['adopt', 'duplicate'].includes(copy.mode) || !isNotebookAddressId(copy.libraryId) ||
      !isNotebookAddressId(copy.noteId) || !isNotebookAddressId(source.noteId) || copy.noteId === source.noteId ||
      typeof source.revision !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(source.revision)) invalid('The original copy request is invalid.')
  const title = text(copy.title, 'page title')
  if (/[\r\n]/u.test(title)) invalid('The page title must be on one line.')
  return { kind: 'copy', mode: copy.mode, libraryId: copy.libraryId, noteId: copy.noteId, notebookId: text(copy.notebookId, 'Notebook ID'),
    title, resource: resource(copy.resource), source: { noteId: source.noteId, resource: resource(source.resource), revision: source.revision } }
}
function workface(value: unknown): NotebookWorkface {
  const w = object(value, ['zoneId', 'workspaceId']); return { zoneId: text(w.zoneId, 'Zone ID'), workspaceId: text(w.workspaceId, 'resource Workspace ID') }
}
function actor(value: unknown): NotebookActor {
  const a = object(value, ['kind', 'id'])
  if (!['user', 'agent', 'device'].includes(a.kind)) invalid('The recording actor is unconfirmed.')
  return { kind: a.kind, id: text(a.id, 'actor ID') }
}
function follower(value: unknown): NotebookFollower {
  const f = object(value, ['actor', 'followedAt'])
  return { actor: actor(f.actor), followedAt: timestamp(f.followedAt) }
}
function source(value: unknown): NoteSource {
  const s = object(value, ['sourceId', 'url', 'title', 'recordedAt', 'operator', 'position']), url = text(s.url, 'source URL')
  try { new URL(url) } catch { invalid('The source URL is invalid; no source was substituted.') }
  if (s.title !== null && typeof s.title !== 'string') invalid('A source title must be text or explicitly unknown.')
  const result: NoteSource = { sourceId: text(s.sourceId, 'source ID'), url, title: s.title, recordedAt: timestamp(s.recordedAt) }
  if (s.operator !== undefined) result.operator = actor(s.operator)
  if (s.position !== undefined) { const p = object(s.position, ['zoneId', 'tabId', 'regionId']); result.position = { zoneId: text(p.zoneId, 'source Zone ID'), tabId: text(p.tabId, 'source Tab ID'), regionId: text(p.regionId, 'source Region ID') } }
  return result
}
function topic(value: unknown): { spaceId: string; topicId?: string } {
  const t = object(value, ['spaceId', 'topicId']); return { spaceId: text(t.spaceId, 'Topic Space ID'), ...(t.topicId !== undefined ? { topicId: text(t.topicId, 'Topic ID') } : {}) }
}
function parent(state: NotebookState, noteId: string, notebookId: string, parentNoteId: string | null): void {
  if (parentNoteId === null) return
  const candidate = state.pages[text(parentNoteId, 'parent Note ID')]
  if (!candidate || candidate.notebookId !== notebookId) invalid('Choose a confirmed parent page in this Notebook. The original page is kept.')
  const seen = new Set<string>([noteId])
  let current: NotebookPage | undefined = candidate
  while (current) {
    if (seen.has(current.noteId)) invalid('A page cannot be placed inside its own descendants. Original organization is kept.')
    seen.add(current.noteId); current = current.parentNoteId ? state.pages[current.parentNoteId] : undefined
  }
}
/** Canonical parameter order allows exact operation reconciliation across transports. */
export function notebookFingerprint(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(notebookFingerprint).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + notebookFingerprint((value as Record<string, unknown>)[k])).join(',') + '}'
  return JSON.stringify(value)
}
export function parseNotebookState(value: unknown): NotebookState {
  const s = object(value, ['schemaVersion', 'revision', 'notebooks', 'pages', 'trail', 'operations'])
  if (s.schemaVersion !== 1 || !Number.isSafeInteger(s.revision) || s.revision < 0) invalid('The Notebook catalog revision is invalid.')
  const notebooks = object(s.notebooks), pages = object(s.pages), operations = object(s.operations)
  if (!Array.isArray(s.trail)) invalid('The original Note history is missing.')
  if (notebooks[DEFAULT_NOTEBOOK_ID]?.name !== DEFAULT_NOTEBOOK_NAME) invalid('The original 随手记 Notebook is missing.')
  for (const [id, n] of Object.entries(notebooks)) { if (object(n, ['notebookId', 'name', 'createdAt', 'workface']).notebookId !== id) invalid('A Notebook identity is ambiguous.'); text(n.name, 'Notebook name'); timestamp(n.createdAt); if(n.workface) workface(n.workface) }
  for (const [id, p] of Object.entries(pages)) {
    if (object(p, ['noteId', 'notebookId', 'parentNoteId', 'title', 'resource', 'workface', 'journalDay', 'createdAt', 'updatedAt', 'archivedAt', 'sources', 'topics', 'followers']).noteId !== id || !notebooks[p.notebookId]) invalid('A page or Notebook identity is unconfirmed.')
    if (p.journalDay !== undefined && !isNoteJournalDay(p.journalDay)) invalid('A page has an invalid original journal day.')
    text(p.title, 'page title'); resource(p.resource); timestamp(p.createdAt); timestamp(p.updatedAt); if (p.archivedAt !== undefined) timestamp(p.archivedAt); if(p.workface) workface(p.workface)
    if (!Array.isArray(p.sources) || !Array.isArray(p.topics)) invalid('A page has invalid source or Topic records.')
    if (p.followers !== undefined) {
      if (!Array.isArray(p.followers)) invalid('A page has invalid follower records.')
      const followers = p.followers.map(follower)
      if (new Set(followers.map((f: NotebookFollower) => notebookFingerprint(f.actor))).size !== followers.length) invalid('A follower identity is duplicated.')
    }
    p.sources.forEach(source); p.topics.forEach(topic); parent(s as NotebookState, id, p.notebookId, p.parentNoteId)
    if (new Set(p.sources.map((s: NoteSource) => s.sourceId)).size !== p.sources.length) invalid('A source identity is duplicated.')
  }
  const events = new Set<string>()
  for (const e of s.trail) { object(e, ['eventId', 'operationId', 'noteId', 'at', 'actor', 'action', 'before', 'after', 'source', 'topic', 'locationSource']); if (e.locationSource !== undefined && (e.locationSource !== 'external' || e.action !== 'relocated' || !e.before)) invalid('The recorded location source is invalid.'); if(!pages[e.noteId] || events.has(text(e.eventId,'event ID'))) invalid('A Note history identity is invalid.');events.add(e.eventId);text(e.operationId,'operation ID');timestamp(e.at);actor(e.actor);if(!['created','moved','renamed','source-added','organized','relocated','archived','restored','followed','unfollowed'].includes(e.action))invalid('Unknown Note history action.');for (const point of e.before === null ? [e.after] : [e.before, e.after]) { object(point, ['notebookId', 'notebookName', 'parentNoteId', 'title', 'resource', 'archivedAt']); if (point.notebookName !== undefined) text(point.notebookName, 'recorded Notebook name'); if (point.archivedAt !== undefined) timestamp(point.archivedAt); text(point.notebookId, 'Notebook ID'); if (point.parentNoteId !== null) text(point.parentNoteId, 'parent Note ID'); text(point.title, 'page title'); resource(point.resource) }if(e.source)source(e.source);if(e.topic)topic(e.topic) }
  for (const [id, o] of Object.entries(operations)) { text(id,'operation ID');text(object(o, ['fingerprint', 'actor']).fingerprint,'original operation');actor(o.actor) }
  const result = structuredClone(s) as NotebookState
  for (const map of [result.notebooks, result.pages, result.operations]) Object.setPrototypeOf(map, null)
  return result
}
/** One semantic writer shared by Node persistence and the explicitly labelled Renderer preview. */
export function applyNotebookChange(state: NotebookState, input: NotebookWrite, recordedBy: NotebookActor, at: number): NotebookState {
  return applyNotebookChangeOwned(state, input, recordedBy, at, true)
}
/** Files owns one atomic relocation; reuse each original mutation on one private clone. */
export function applyNotebookFileRelocations(state: NotebookState, rows: readonly { noteId: string; from: NoteResource; to: NoteResource }[], operationId: string, recordedBy: NotebookActor, at: number): NotebookState {
  let next: NotebookState | undefined
  for (const [index, row] of rows.entries()) {
    const from = resource(row.from), to = resource(row.to), page = (next ?? state).pages[row.noteId]
    if (!page || !(['hostId', 'workspaceId', 'workspacePath', 'path'] as const).every(key => page.resource[key] === from[key])) continue
    next ??= parseNotebookState(state)
    // Serialization order is not a resource identity; the mutation keeps its
    // original exact from check after canonicalizing this owned resource only.
    next.pages[row.noteId]!.resource = resource(next.pages[row.noteId]!.resource)
    next = applyNotebookChangeOwned(next, { expectedRevision: next.revision, operationId: operationId + '/note/' + index,
      change: { kind: 'relocate', noteId: row.noteId, from, resource: to } }, recordedBy, at, false)
  }
  return next ? parseNotebookState(next) : state
}
function applyNotebookChangeOwned(state: NotebookState, input: NotebookWrite, recordedBy: NotebookActor, at: number, validate: boolean): NotebookState {
  object(input, ['operationId', 'expectedRevision', 'change'])
  const fields: Record<string, readonly string[]> = { create: ['notebookId', 'name', 'workface'], rename: ['notebookId', 'name'], delete: ['notebookId'], bind: ['notebookId', 'workface'], register: ['noteId', 'notebookId', 'parentNoteId', 'title', 'resource', 'workface', 'journalDay', 'source'], move: ['noteId', 'notebookId', 'parentNoteId'], 'rename-page': ['noteId', 'title'], archive: ['noteId'], restore: ['noteId'], follow: ['noteId'], unfollow: ['noteId'], source: ['noteId', 'source'], organize: ['noteId', 'topic'], relocate: ['noteId', 'resource', 'from', 'external'], 'relocate-many': ['libraryId', 'moves'], copy: ['mode', 'libraryId', 'noteId', 'title', 'resource', 'notebookId', 'source'] }
  const changeKind = object(input.change).kind
  if (!Object.hasOwn(fields, changeKind)) invalid('Unknown Notebook action. Original knowledge is kept.')
  object(input.change, ['kind', ...fields[changeKind]!])
  const operationId = text(input.operationId, 'operation ID'), change = object(input.change), recorded = actor(recordedBy)
  const fingerprint = notebookFingerprint(input.change), existing = Object.hasOwn(state.operations, operationId) ? state.operations[operationId] : undefined
  if (existing) {
    if (existing.fingerprint !== fingerprint || notebookFingerprint(existing.actor) !== notebookFingerprint(recorded)) invalid('This operation ID belongs to different knowledge changes. Read the original result; all pages are kept.')
    return state
  }
  if (input.expectedRevision !== state.revision) throw Object.assign(new Error('The Notebook changed. Refresh its directory before retrying this same operation; the Note file is kept.'), { code: 'NOTEBOOK_CONFLICT' })
  timestamp(at)
  const next = validate ? parseNotebookState(state) : state, location = (p: NotebookPage) => ({ notebookId:p.notebookId,notebookName:next.notebooks[p.notebookId]!.name,parentNoteId:p.parentNoteId,title:p.title,resource:structuredClone(p.resource),...(p.archivedAt !== undefined ? { archivedAt: p.archivedAt } : {}) })
  const getPage = (id: unknown): NotebookPage => { const p = next.pages[text(id,'Note ID')]; if(!p)return invalid('The exact Note is not in the catalog. Keep its file and refresh the directory.'); return p }
  const getBook = (id: unknown): Notebook => { const n = next.notebooks[text(id,'Notebook ID')]; if(!n)return invalid('The exact Notebook is unavailable. Its pages and resources are kept.'); return n }
  const event = (p: NotebookPage, action: NoteTrailEvent['action'], before: NoteTrailEvent['before'], extra: Partial<Pick<NoteTrailEvent,'source'|'topic'|'locationSource'>> = {}) => { p.updatedAt=at;next.trail.push({eventId:operationId+':'+p.noteId,operationId,noteId:p.noteId,at,actor:recorded,action,before,after:location(p),...extra}) }
  const relocate = (move: { noteId: string; from?: NoteResource; resource: NoteResource }, external = false) => {
    const p = getPage(move.noteId), before = location(p), target = resource(move.resource)
    if (move.from && notebookFingerprint(p.resource) !== notebookFingerprint(resource(move.from)))
      invalid('The Note resource changed after this file operation. Inspect its original move.')
    if (notebookFingerprint(p.resource) === notebookFingerprint(target)) return
    if (p.workface && p.resource.workspaceId !== target.workspaceId) delete p.workface
    p.resource = target
    event(p, 'relocated', before, external ? { locationSource: 'external' } : {})
  }
  const validateExternal = (libraryId: unknown, revision: unknown, from: unknown) => {
    if (!from || !isNotebookAddressId(libraryId) || typeof revision !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(revision))
      invalid('An external relocation requires the old resource, original library and observed file revision.')
  }
  switch (change.kind) {
    case 'create': {
      const id=text(change.notebookId,'Notebook ID');if(next.notebooks[id])invalid('This Notebook identity already exists. Open the original Notebook instead.');
      next.notebooks[id]={notebookId:id,name:text(change.name,'Notebook name').trim(),createdAt:at,...(change.workface?{workface:workface(change.workface)}:{})};break
    }
    case 'rename': { const n=getBook(change.notebookId);if(n.notebookId===DEFAULT_NOTEBOOK_ID)invalid('随手记 keeps its default name. Choose another Notebook to rename.');n.name=text(change.name,'Notebook name').trim();break }
    case 'delete': {
      const book = getBook(change.notebookId)
      if (book.notebookId === DEFAULT_NOTEBOOK_ID) invalid('随手记 is the default destination for saved notes and cannot be deleted. Other Notebooks can be removed without deleting their pages.')
      // Remove the container in one durable transaction; content and spatial owners stay intact.
      for (const page of Object.values(next.pages)) if (page.notebookId === book.notebookId) {
        const before = location(page)
        page.notebookId = DEFAULT_NOTEBOOK_ID
        event(page, 'moved', before)
      }
      delete next.notebooks[book.notebookId]
      break
    }
    case 'bind': getBook(change.notebookId).workface=workface(change.workface);break
    case 'register': {
      const id=text(change.noteId,'Note ID'),book=getBook(change.notebookId??DEFAULT_NOTEBOOK_ID),old=next.pages[id],r=resource(change.resource)
      if (change.journalDay !== undefined && !isNoteJournalDay(change.journalDay)) invalid('Registration requires a valid original journal day.')
      if(old){if (change.notebookId !== undefined && change.notebookId !== old.notebookId || change.parentNoteId !== undefined && change.parentNoteId !== old.parentNoteId) invalid('This Note already has a confirmed Notebook location. Use move to change it; original placement is kept.'); if(notebookFingerprint(old.resource)!==notebookFingerprint(r))invalid('This Note ID already has another resource. Use its confirmed relocation operation; original references are kept.');break}
      const parentId=change.parentNoteId??null;parent(next,id,book.notebookId,parentId)
      const p:NotebookPage={noteId:id,notebookId:book.notebookId,parentNoteId:parentId,title:text(change.title,'page title').trim(),resource:r,
        ...(change.journalDay === undefined ? {} : { journalDay: change.journalDay }),
        ...(change.workface?{workface:workface(change.workface)}:{}),createdAt:at,updatedAt:at,sources:change.source?[source(change.source)]:[],topics:[]};next.pages[id]=p;event(p,'created',null,change.source?{source:p.sources[0]!}:{});break
    }
    case 'copy': {
      const copy = parseNotebookCopy(change), { noteId: id, resource: target, source } = copy
      const book = getBook(copy.notebookId), original = getPage(source.noteId)
      const same = (a: NoteResource, b: NoteResource) => notebookFingerprint(a) === notebookFingerprint(b)
      if (id in next.pages ||
          (copy.mode === 'adopt' ? !same(source.resource, target) || same(source.resource, original.resource) : same(source.resource, target)) ||
          Object.values(next.pages).some(page => same(page.resource, target))) invalid('Choose an exact original, an unused Note ID and an unused destination.')
      const title = copy.title.trim()
      const page: NotebookPage = { noteId: id, notebookId: book.notebookId, parentNoteId: null, title,
        resource: target, createdAt: at, updatedAt: at, sources: [], topics: [] }
      next.pages[id] = page
      event(page, 'created', null)
      break
    }
    case 'move': {
      const p=getPage(change.noteId),book=getBook(change.notebookId);if(p.notebookId===book.notebookId&&p.parentNoteId===change.parentNoteId)break;if(change.parentNoteId!==null)text(change.parentNoteId,'parent Note ID');parent(next,p.noteId,book.notebookId,change.parentNoteId)
      const members=new Set<string>([p.noteId]);let changed=true;while(changed){changed=false;for(const page of Object.values(next.pages))if(page.parentNoteId&&members.has(page.parentNoteId)&&!members.has(page.noteId)){members.add(page.noteId);changed=true}}
      for(const id of members){const page=next.pages[id]!,before=location(page);page.notebookId=book.notebookId;if(id===p.noteId)page.parentNoteId=change.parentNoteId;event(page,'moved',before)}break
    }
    case 'rename-page': {const p=getPage(change.noteId),before=location(p);const title=text(change.title,'page title').trim();if(title===p.title)break;p.title=title;event(p,'renamed',before);break}
    case 'archive':
    case 'restore': {
      const page = getPage(change.noteId)
      const archived = page.archivedAt !== undefined
      if (archived === (change.kind === 'archive')) break
      const before = location(page)
      if (change.kind === 'archive') page.archivedAt = at
      else delete page.archivedAt
      event(page, change.kind === 'archive' ? 'archived' : 'restored', before)
      break
    }
    case 'follow':
    case 'unfollow': {
      const page = getPage(change.noteId), followers = page.followers ?? []
      const index = followers.findIndex(f => f.actor.kind === recorded.kind && f.actor.id === recorded.id)
      if (change.kind === 'follow' ? index !== -1 : index === -1) break
      const before = location(page)
      page.followers = change.kind === 'follow' ? [...followers, { actor: recorded, followedAt: at }] : followers.filter((_, i) => i !== index)
      event(page, change.kind === 'follow' ? 'followed' : 'unfollowed', before)
      break
    }
    case 'source': {const p=getPage(change.noteId),added=source(change.source),old=p.sources.find(s=>s.sourceId===added.sourceId);if(old){if(notebookFingerprint(old)!==notebookFingerprint(added))invalid('The original source identity cannot be overwritten.');break}const before=location(p);p.sources.push(added);event(p,'source-added',before,{source:added});break}
    case 'organize': {const p=getPage(change.noteId),added=topic(change.topic);if(!p.topics.some(t=>t.spaceId===added.spaceId)){const before=location(p);p.topics.push(added);event(p,'organized',before,{topic:added})}break}
    case 'relocate': {
      if (change.external !== undefined) {
        const evidence = object(change.external, ['libraryId', 'revision'])
        validateExternal(evidence.libraryId, evidence.revision, change.from)
      }
      relocate(change as NotebookRelocation, change.external !== undefined)
      break
    }
    case 'relocate-many': {
      if (!Array.isArray(change.moves) || !change.moves.length) invalid('Select at least one checked Note move.')
      const notes = new Set<string>(), destinations = new Set<string>()
      for (const value of change.moves) {
        const move = object(value, ['noteId', 'from', 'resource', 'revision']) as NotebookExternalMove
        validateExternal(change.libraryId, move.revision, move.from)
        const target = notebookFingerprint(resource(move.resource))
        if (notes.has(move.noteId) || destinations.has(target)) invalid('A file or Note occurs twice in the selected moves.')
        relocate(move, true)
        notes.add(move.noteId); destinations.add(target)
      }
      break
    }
    default: invalid('Unknown Notebook action. Original knowledge is kept.')
  }
  next.operations[operationId]={fingerprint,actor:recorded};next.revision=state.revision+1
  return validate ? parseNotebookState(next) : next
}

/** Exact result selection shared by the public owner and its response consumer. */
export function inspectNotebook(state: NotebookState, selection: { notebookId?: string; noteId?: string; operationId?: string }) {
  const { notebookId, noteId, operationId } = selection
  if ([notebookId, noteId, operationId].filter(value => value !== undefined).length !== 1)
    return invalid('Choose exactly one original Notebook, Note or operation.')
  for (const value of [notebookId, noteId, operationId]) if (value !== undefined) text(value, 'knowledge ID')
  return { state, notebook: notebookId && Object.hasOwn(state.notebooks, notebookId) ? state.notebooks[notebookId]! : null,
    pages: Object.values(state.pages).filter(page => noteId ? page.noteId === noteId : notebookId ? page.notebookId === notebookId : false),
    trail: state.trail.filter(event => noteId ? event.noteId === noteId : notebookId ? event.after.notebookId === notebookId || event.before?.notebookId === notebookId : false),
    recordedOperation: operationId && Object.hasOwn(state.operations, operationId) ? state.operations[operationId]! : null }
}

/** Directory visibility is derived; archiving an ancestor never overwrites a child's own state. */
export function notebookPageArchiveRoot(pages: Readonly<Record<string, NotebookPage>>, noteId: string): NotebookPage | undefined {
  const seen = new Set<string>()
  let page = pages[noteId]
  while (page && !seen.has(page.noteId)) {
    seen.add(page.noteId)
    if (page.archivedAt !== undefined) return page
    page = page.parentNoteId ? pages[page.parentNoteId] : undefined
  }
  return undefined
}
