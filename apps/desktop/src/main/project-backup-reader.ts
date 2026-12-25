import { fileSourceDisplayWorkspaceId } from '../shared/file-source-scope.js'
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProjectBackupItem, ProjectBackupPreview, ProjectBackupSummary } from '../shared/project-backup.js'
import { migrationDigest } from './project-migration-backup.js'

const digestName = /^[a-f0-9]{64}$/
const invalid = () => new Error('This backup could not be verified. Choose another copy. The original files are unchanged.')
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}
function required(value: unknown) {
  if (typeof value !== 'string' || !value) throw invalid()
  return value
}
function rows(value: unknown) {
  if (!Array.isArray(value)) throw invalid()
  return value.map(record)
}

/** Listing is metadata only. Never accept a renderer-supplied path or read an unrelated backup body. */
export async function readProjectBackups(
  directory: string,
  digest?: string
): Promise<ProjectBackupSummary[] | ProjectBackupPreview> {
  if (digest === undefined) {
    const files = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    const result: ProjectBackupSummary[] = []
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.json') || !digestName.test(file.name.slice(0, -5))) continue
      const info = await lstat(join(directory, file.name))
      if (info.isFile()) result.push({ digest: file.name.slice(0, -5), savedAt: info.mtimeMs, bytes: info.size })
    }
    return result.sort((a, b) => b.savedAt - a.savedAt)
  }
  if (typeof digest !== 'string' || !digestName.test(digest)) throw invalid()
  const input = await open(
    join(directory, digest + '.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  )
  try {
    if (!(await input.stat()).isFile()) throw invalid()
    const bytes = await input.readFile('utf8')
    let payload: unknown
    try {
      payload = JSON.parse(bytes)
    } catch {
      throw invalid()
    }
    const body = record(payload)
    if (body.digest !== digest || !body.payload || migrationDigest(body.payload) !== digest) throw invalid()
    return preview(digest, record(body.payload))
  } finally {
    await input.close()
  }
}

// Only user-facing data crosses IPC. Never hydrate an old configuration, queue, executable or launch request.
function preview(digest: string, data: Record<string, unknown>): ProjectBackupPreview {
  const host = record(data.source)
  if (data.schema !== 'agentmux.project-workface.v1' || host.kind !== 'ssh') throw invalid()
  const source = { id: required(host.id), label: required(host.label), runtimeId: required(host.runtimeId) }
  const workspaces = new Map(
    rows(data.workspaces).map((w) => {
      if (w.hostId !== source.id) throw invalid()
      return [required(w.id), required(w.path)]
    })
  )
  const graph = record(data.graph),
    client = record(data.client)
  const tabs = rows(graph.tabs)
  const names = new Map(tabs.map((t) => [required(t.tabId), t]))
  const views = { ...record(client.tabs), ...record(record(client.restoredWorkbench).tabs) }
  const drafts = record(record(data.launcher).drafts)
  const items: ProjectBackupItem[] = []
  const add = (workspaceId: string, item: Omit<ProjectBackupItem, 'id' | 'workspaceId' | 'workspacePath'>) => {
    const workspacePath = workspaces.get(workspaceId)
    if (workspacePath) items.push({ ...item, id: String(items.length), workspaceId, workspacePath })
  }
  for (const region of rows(graph.regions)) {
    const tabId = required(region.tabId),
      regionId = required(region.regionId),
      tab = names.get(tabId)
    if (!tab) throw invalid()
    const metadata = record(record(graph.resources)['region:' + regionId])
    const saved = record(record(record(views[tabId]).regions)[regionId])
    const view = { ...saved, ...metadata }
    const presentation = record(metadata.agentPresentation)
    const workspaceId = required(tab.workspaceId)
    const kind = region.kind
    const label = typeof tab.name === 'string' && tab.name ? tab.name : undefined
    const base = { tabId, regionId }
    // The original Core agent ID and Desktop session ID can differ.
    const identity =
      kind === 'agent' && presentation.sessionId
        ? presentation.agentSessionId === region.agentSessionId && presentation.hostId === source.id
          ? presentation.sessionId
          : undefined
        : (view.sessionId ?? region.agentSessionId)
    if (kind === 'agent' || kind === 'terminal') {
      add(workspaceId, {
        ...base,
        kind,
        title: label || (kind === 'agent' ? 'Agent' : 'Terminal'),
        ...(typeof identity === 'string' ? { sessionId: identity } : {})
      })
    } else if (kind === 'file' && view.workspaceId === workspaceId && typeof view.path === 'string') {
      add(workspaceId, { ...base, kind, path: view.path, title: view.path })
    } else if (kind === 'launcher') {
      add(workspaceId, { ...base, kind, title: label || 'Launcher' })
    } else add(workspaceId, { ...base, kind: 'view', title: label || required(kind) })
    const composers = record(client.agentComposerDrafts)
    const composer = typeof identity === 'string' ? composers[identity] : undefined
    const prompt = record(drafts['region:' + regionId]).prompt
    for (const text of new Set([composers[regionId], composer, prompt]))
      if (typeof text === 'string' && text) {
        add(workspaceId, { kind: 'draft', content: text, title: label || 'Unsent draft' })
      }
  }
  const documents = record(client.documents)
  const retained = record(client.retainedDocumentDrafts)
  for (const key of new Set([...Object.keys(documents), ...Object.keys(retained)])) {
    const split = key.indexOf('\0')
    if (split < 1) continue
    const path = key.slice(split + 1),
      workspaceId = fileSourceDisplayWorkspaceId(key.slice(0, split))
    const saved = retained[key]
    const bodies = new Set<string>()
    for (const entry of [documents[key], ...(Array.isArray(saved) ? saved : [])]) {
      const doc = record(entry)
      if (typeof doc.content !== 'string' || doc.path !== path || bodies.has(doc.content)) continue
      bodies.add(doc.content)
      add(workspaceId, {
        kind: 'draft',
        path,
        title: path,
        content: doc.content,
        ...(typeof doc.revision === 'string' ? { revision: doc.revision } : {})
      })
    }
  }
  return {
    digest,
    source,
    items,
    projectCount: workspaces.size,
    tabCount: tabs.length,
    queuedCount: Object.keys(record(client.agentSteerQueues)).length
  }
}
