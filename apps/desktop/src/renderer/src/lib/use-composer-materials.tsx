import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ComposerSuggestion } from '@agentmux/client-ui/components/AgentComposer'
import { formatFileReferences } from '@agentmux/client-ui/composer-file-reference'
import { useComposerDirectory } from './use-composer-directory'
import type { WorkspaceRecord } from '../../../shared/contracts'
import type { SpaceMountRecord } from '../../../shared/space-mount'
import { SemanticIcon } from '../components/semantic-icons'
import { listComposerDirectory, listComposerFileNames } from './source-files-discovery'
import { fileTypeIconId } from '@agentmux/client-ui/icons'
import { materialGroupLimit, materialTypes, type MaterialFilter } from './composer-material-filter'
import { ComposerMaterialFilters } from '../components/ComposerMaterialFilters'
import { useComposerMaterialSources } from './composer-material-sources'

export type ComposerMaterialContext = {
  scope: string
  workspace: WorkspaceRecord | undefined
  recipientHostId: string | undefined
  resourceDirectory: string | undefined
  resourceIssue: string | undefined
  projectMount: SpaceMountRecord | null | undefined
  prefix: string | null | undefined
}

type FileRow = { name: string; path: string; isDirectory: boolean }
const empty: ComposerSuggestion[] = []
/** Both entry points read the original project directory. A closed menu has no active sources. */
export function useComposerMaterials(context: ComposerMaterialContext, query: string | null, surface: 'completion' | 'picker' = 'completion') {
  const { scope, workspace, recipientHostId, resourceDirectory, projectMount, resourceIssue, prefix } = context
  const active = query !== null
  const [filter, setFilter] = useState<MaterialFilter>('All')
  const [page, setPage] = useState(0)
  useLayoutEffect(() => setFilter('All'), [active, scope])
  useLayoutEffect(() => setPage(0), [query, filter, scope])
  const showFiles = filter === 'All' || filter === 'Files / Folders'
  const sources = useComposerMaterialSources({ active, scope, workspace, recipientHostId, query: query ?? '', filter, page })
  // Hold the last Files location while browsing another type. A URL fragment must not trigger a directory walk.
  const lastFilesQuery = useRef<string | null>(null)
  const filesQuery = showFiles || !active ? query : lastFilesQuery.current
  useLayoutEffect(() => { lastFilesQuery.current = filesQuery }, [filesQuery])
  const requested = filesQuery?.slice(0, Math.max(0, filesQuery.lastIndexOf('/'))) ?? ''
  // Queries and references are relative to the execution directory. Only the
  // Workspace reader needs the logical Topic prefix, even for a same-name child.
  const root = resourceDirectory ? resourceDirectory + '/' : ''
  const directory = requested ? root + requested : resourceDirectory ?? ''
  const key = active && workspace ? JSON.stringify({
    scope, workspaceId: workspace.id, hostId: workspace.hostId, path: workspace.path, projectMount, root, directory
  }) : null
  const children = useComposerDirectory(key, async signal => {
    const result = await listComposerDirectory(workspace!, directory, projectMount, signal)
    return { rows: result.entries, issue: result.complete ? undefined : 'Partial directory listing (' + result.partialReason + ')' }
  })
  const searchKey = filesQuery && !filesQuery.includes('/') ? key : null
  const names = useComposerDirectory(searchKey, async signal => {
    const result = await listComposerFileNames(workspace!, projectMount, signal, resourceDirectory)
    return { rows: result.files, issue: result.complete ? undefined : 'Partial search (' + result.partialReason + ')' }
  })
  const entries = children.result?.rows
  const paths = names.result?.rows
  const matches = useMemo(() => {
    if (query === null || !showFiles) return []
    const word = query.toLocaleLowerCase()
    const found: FileRow[] = []
    const seen = new Set<string>()
    const offset = page * materialGroupLimit
    const matchesPath = (path: string) => path.startsWith(root) && (!word || path.slice(root.length).toLocaleLowerCase().includes(word))
    for (const entry of entries ?? []) {
      if (!matchesPath(entry.path)) continue
      seen.add(entry.path)
      if (seen.size <= offset) continue
      found.push(entry)
      if (found.length > materialGroupLimit) return found
    }
    for (const path of paths ?? []) {
      if (!matchesPath(path) || seen.has(path)) continue
      seen.add(path)
      if (seen.size <= offset) continue
      found.push({ path, isDirectory: false, name: path.slice(path.lastIndexOf('/') + 1) })
      if (found.length > materialGroupLimit) break
    }
    return found
  }, [entries, paths, query, root, page, showFiles])
  const files = useMemo(() => matches.slice(0, materialGroupLimit).map<ComposerSuggestion>(entry => {
    const path = entry.path.slice(root.length)
    const follow = entry.isDirectory && (surface === 'picker' || !!prefix && !/\s/u.test(path))
    return { id: JSON.stringify(['file', key, path]), text: path, label: entry.name, description: entry.isDirectory ? 'Folder · ' + entry.path : entry.path === entry.name ? '' : entry.path,
      group: 'Files / Folders', searchText: path,
      insertText: follow ? (prefix ?? '') + path + '/' : formatFileReferences([path], workspace?.path),
      keepOpen: follow, icon: <SemanticIcon name={entry.isDirectory ? 'object.folder' : fileTypeIconId(entry.name)} size={15} /> }
  }), [matches, surface, key, prefix, root, workspace?.path])
  const items = useMemo(() => {
    if (!active) return empty
    // Entering a folder is reversible. Referencing the directory itself is a separate choice.
    if (showFiles && page === 0 && requested && query === requested + '/' && children.result?.received) {
      const folder: ComposerSuggestion = { id: 'folder:' + key, text: query, label: 'Reference this folder',
        description: query, group: 'Files / Folders', searchText: query, icon: <SemanticIcon name="object.folder" size={15} />,
        insertText: formatFileReferences([requested], workspace?.path) }
      return [...sources.items, ...files, folder]
    }
    return [...sources.items, ...files]
  }, [active, files, sources.items, requested, query, children.result?.received, key, workspace?.path, showFiles, page])
  const status = !showFiles ? null : !workspace ? resourceIssue : !children.result || children.result.pending ? 'Reading this directory…'
    : searchKey && (!names.result || names.result.pending) ? 'Finding project files…'
    : filter === 'All' && matches.length > materialGroupLimit ? 'Select Files to browse more matches.' : null
  const notices = showFiles ? [children, names].filter(source => source.result?.issue) : []
  const reporting = Boolean(status || notices.length || sources.feedback)
  // A live refresh can remove the last result on a later page. Keep the page while a retry is pending.
  useLayoutEffect(() => {
    if (page && !items.length && !reporting) setPage(0)
  }, [page, items.length, reporting])
  const feedback = !active ? null : reporting ? <>
    {status ? <span role="status">{status}</span> : null}
    {notices.map(source => <span role="status" key={source === names ? 'names' : 'children'}>
      {source === names ? 'File search' : 'Files'}: {source.result!.issue} <button type="button" onClick={source.retry}>Retry</button>
    </span>)}
    {sources.feedback}
  </> : !items.length ? <span role="status">{materialTypes.find(type => type.group === filter)?.empty}</span> : null
  const controls = active ? <ComposerMaterialFilters group={filter} page={page} onGroup={setFilter} onPage={setPage}
    more={sources.more || matches.length > materialGroupLimit} /> : null
  return { query, items, feedback, controls, listKey: filter + ':' + page }
}
