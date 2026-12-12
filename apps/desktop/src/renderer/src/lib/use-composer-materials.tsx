import { useMemo } from 'react'
import type { ComposerSuggestion } from '@agentmux/client-ui/components/AgentComposer'
import { formatFileReferences } from '@agentmux/client-ui/composer-file-reference'
import { useComposerDirectory } from './use-composer-directory'
import type { WorkspaceRecord } from '../../../shared/contracts'
import type { SpaceMountRecord } from '../../../shared/space-mount'
import { SemanticIcon } from '../components/semantic-icons'
import { listComposerDirectory, listComposerFileNames } from './source-files-discovery'
import { materialGroupLimit, useComposerMaterialSources } from './composer-material-sources'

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
  const sources = useComposerMaterialSources({ active, scope, workspace, recipientHostId, query: query ?? '' })
  const requested = query?.slice(0, Math.max(0, query.lastIndexOf('/'))) ?? ''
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
  const searchKey = query && !query.includes('/') ? key : null
  const names = useComposerDirectory(searchKey, async signal => {
    const result = await listComposerFileNames(workspace!, projectMount, signal)
    return { rows: result.files, issue: result.complete ? undefined : 'Partial search (' + result.partialReason + ')' }
  })
  const entries = children.result?.rows
  const paths = names.result?.rows
  const matches = useMemo(() => {
    if (query === null) return []
    const word = query.toLocaleLowerCase()
    const found: FileRow[] = []
    const matchesPath = (path: string) => path.startsWith(root) && (!word || path.slice(root.length).toLocaleLowerCase().includes(word))
    for (const entry of entries ?? []) {
      if (!matchesPath(entry.path)) continue
      found.push(entry)
      if (found.length > materialGroupLimit) return found
    }
    for (const path of paths ?? []) {
      if (!matchesPath(path) || found.some(entry => entry.path === path)) continue
      found.push({ path, isDirectory: false, name: path.slice(path.lastIndexOf('/') + 1) })
      if (found.length > materialGroupLimit) break
    }
    return found
  }, [entries, paths, query, root])
  const files = useMemo(() => matches.slice(0, materialGroupLimit).map<ComposerSuggestion>(entry => {
    const path = entry.path.slice(root.length)
    const follow = entry.isDirectory && (surface === 'picker' || !!prefix && !/\s/u.test(path))
    return { id: JSON.stringify(['file', key, path]), text: path, label: entry.name, description: entry.path,
      group: 'Files / Folders', searchText: path,
      insertText: follow ? (prefix ?? '') + path + '/' : formatFileReferences([path], workspace?.path),
      keepOpen: follow, icon: <SemanticIcon name={entry.isDirectory ? 'object.folder' : 'object.file'} size={15} /> }
  }), [matches, surface, key, prefix, root, workspace?.path])
  const items = useMemo(() => {
    if (!active) return empty
    // Entering a folder is reversible. Referencing the directory itself is a separate choice.
    if (requested && query === requested + '/' && children.result?.received) {
      const folder: ComposerSuggestion = { id: 'folder:' + key, text: query, label: 'Reference this folder',
        description: query, group: 'Files / Folders', searchText: query, icon: <SemanticIcon name="object.folder" size={15} />,
        insertText: formatFileReferences([requested], workspace?.path) }
      return [...sources.items, ...files, folder]
    }
    return [...sources.items, ...files]
  }, [active, files, sources.items, requested, query, children.result?.received, key, workspace?.path])
  const status = !workspace ? resourceIssue : !children.result || children.result.pending ? 'Reading this directory…'
    : searchKey && (!names.result || names.result.pending) ? 'Finding project files…'
    : matches.length > materialGroupLimit ? 'Showing the first ' + materialGroupLimit + ' files and folders. Type more to narrow results.' : null
  const notices = [children, names].filter(source => source.result?.issue)
  const feedback = active && (status || notices.length || sources.feedback) ? <>
    {status ? <span role="status">{status}</span> : null}
    {notices.map(source => <span role="status" key={source === names ? 'names' : 'children'}>
      {source === names ? 'File search' : 'Files'}: {source.result!.issue} <button type="button" onClick={source.retry}>Retry</button>
    </span>)}
    {sources.feedback}
  </> : null
  return { items, feedback }
}
