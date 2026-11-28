import { notebookPageArchiveRoot, type NotebookPage } from '@agentmux/core/notebook-catalog'

export type NotebookFindMatch = { kind: 'title' | 'source'; value: string; from: number; to: number }
type NotebookDirectoryRow = {
  page: NotebookPage; depth: number; hasChildren: boolean; expanded: boolean; match?: NotebookFindMatch
}

export function notebookPageDirectory(pages: readonly NotebookPage[], notebookId: string, archived?: boolean) {
  const catalog = Object.fromEntries(pages.map(page => [page.noteId, page]))
  const members = pages.filter(page => page.notebookId === notebookId &&
    (archived === undefined || Boolean(notebookPageArchiveRoot(catalog, page.noteId)) === archived))
  const byId = new Map(members.map(page => [page.noteId, page]))
  const children = new Map<string | null, NotebookPage[]>()
  for (const page of members) {
    const parentId = page.parentNoteId && byId.has(page.parentNoteId) ? page.parentNoteId : null
    const siblings = children.get(parentId) ?? []
    siblings.push(page)
    children.set(parentId, siblings)
  }
  return { members, byId, children }
}

/** The durable parent links form this directory. Open Tabs never participate. */
export function notebookDirectoryRows(directory: ReturnType<typeof notebookPageDirectory>, query = '', collapsed: ReadonlySet<string> = new Set()) {
  const { members, byId, children } = directory
  const term = query.trim()
  const matches = new Map<string, NotebookFindMatch>(), visible = new Set<string>()
  if (term) {
    const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
    const find = (value: string, kind: NotebookFindMatch['kind']): NotebookFindMatch | undefined => {
      const match = pattern.exec(value)
      return match && { value, kind, from: match.index, to: match.index + match[0].length } || undefined
    }
    for (const page of members) {
      let match = find(page.title, 'title')
      for (const source of page.sources) {
        if (match) break
        match = (source.title ? find(source.title, 'source') : undefined) ?? find(source.url, 'source')
      }
      if (!match) continue
      matches.set(page.noteId, match)
      let current: NotebookPage | undefined = page
      while (current && !visible.has(current.noteId)) {
        visible.add(current.noteId)
        current = current.parentNoteId ? byId.get(current.parentNoteId) : undefined
      }
    }
  }

  const rows: NotebookDirectoryRow[] = []
  function visit(parent: string | null, depth: number) {
    for (const page of children.get(parent) ?? []) {
      if (term && !visible.has(page.noteId)) continue
      const expanded = Boolean(term) || !collapsed.has(page.noteId)
      const hasChildren = (children.get(page.noteId) ?? []).some(child => !term || visible.has(child.noteId))
      const match = matches.get(page.noteId)
      rows.push({ page, depth, hasChildren, expanded, ...(match ? { match } : {}) })
      if (expanded && hasChildren) visit(page.noteId, depth + 1)
    }
  }
  visit(null, 0)
  return rows
}

export function notebookPageRows(pages: readonly NotebookPage[], notebookId: string, query = '', collapsed?: ReadonlySet<string>, archived?: boolean) {
  return notebookDirectoryRows(notebookPageDirectory(pages, notebookId, archived), query, collapsed)
}

export function notebookDescendants(pages: NotebookPage[], noteId: string): Set<string> {
  const members = new Set([noteId]); let added = true
  while (added) { added = false; for (const page of pages) if (page.parentNoteId && members.has(page.parentNoteId) && !members.has(page.noteId)) { members.add(page.noteId); added = true } }
  return members
}

/** Group only by the clues that a particular view actually displays. */
export function notebookPathHints(pages: readonly NotebookPage[], label = (page: NotebookPage) => page.title) {
  const hints = new Map<string, string>()
  const groups = new Map<string, NotebookPage[]>()
  for (const page of pages) {
    const identity = label(page)
    const group = groups.get(identity)
    if (group) group.push(page)
    else groups.set(identity, [page])
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const counts = new Map<string, number>()
    const candidates = group.map(({ resource }) => {
      const parts = [resource.hostId, ...`${resource.workspacePath}/${resource.path}`.split('/').filter(Boolean)]
      const suffixes = parts.map((_, start) => parts.slice(start).join('/')).reverse()
      if (resource.path.includes('/')) suffixes.shift()
      for (const suffix of suffixes) counts.set(suffix, (counts.get(suffix) ?? 0) + 1)
      return suffixes
    })
    group.forEach((page, index) => {
      hints.set(page.noteId, candidates[index]!.find(suffix => counts.get(suffix) === 1) ?? `${page.resource.path} · ${page.noteId}`)
    })
  }
  return hints
}
