import { createClientUiRoot } from '../../../test/helpers/client-ui-render'
import { flushSync } from 'react-dom'
import { App } from '../../../src/renderer/src/App'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { changeNotebook } from '../../../src/renderer/src/lib/notebook-library'
import { prepareNotebookWorkface } from '../../../src/renderer/src/lib/recall-notebooks'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import { newNoteDocument, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import type { FileDeleteParams, FileReadParams } from '@agentmux/core/files'
import '../../../src/renderer/src/styles/index.css'
import { fixturePath } from '../../lib/fixture-values.mjs'

// Normalize controlled transport resources before the real initialization and spatial writer.
const getConfig = api.config.get, getSnapshot = api.sessions.snapshot
api.config.get = async () => { const config = await getConfig(); return { ...config, workspaces: config.workspaces.map(w => ({ ...w, path: w.path.startsWith('/') ? w.path : fixturePath('preview/' + w.path) })) } }
api.sessions.snapshot = async () => { const snapshot = await getSnapshot(); return { ...snapshot, sessions: snapshot.sessions.map(s => ({ ...s, workspacePath: s.workspacePath.startsWith('/') ? s.workspacePath : fixturePath('preview/' + s.workspacePath) })) } }
await useAppStore.getState().initialize()
const initial = useAppStore.getState(), files = new Map<string, string>()
const directory = (await api.notesStorage.inspect()).directory
const workspace = { id: NOTES_WORKSPACE_ID, name: 'Notes', path: directory, hostId: 'local', kind: 'folder' as const }
useAppStore.setState({ initialize: async () => () => {}, loading: false, config: { ...initial.config!, workspaces: [...initial.config!.workspaces.filter(w => w.id !== NOTES_WORKSPACE_ID).map(w => ({ ...w, path: w.path.startsWith('/') ? w.path : fixturePath('preview/' + w.path) })), workspace] },
  sessions: initial.sessions.map(s => ({ ...s, workspacePath: s.workspacePath.startsWith('/') ? s.workspacePath : fixturePath('preview/' + s.workspacePath) })),
  mainSurface: 'recall', recallNotebookId: 'quality-research', recallNoteId: null, recallSidebarCollapsed: false, recallSidebarWidth: 220, error: null,
  environmentWarning: undefined, workbenchSaveWarning: null })
let catalog = await changeNotebook({ kind: 'create', notebookId: 'quality-research', name: 'Research notebook' })
await changeNotebook({ kind: 'create', notebookId: 'quality-reading', name: 'Reading & observations' })
const workface = await prepareNotebookWorkface(catalog.notebooks['quality-research']!, workspace.id)
const titles = ['A quieter place to think', 'Keep the original work intact', 'Small details that make a tool feel finished', 'Notes from a long conversation', 'Questions worth returning to', 'A clear next step']
for (const [index, title] of titles.entries()) {
  const noteId = `quality-note-${index}`, path = `research/${index}.note.json`
  files.set(path, JSON.stringify(newNoteDocument(title + '\n\nKeep the original words, context, and the space to continue.', noteId, `quality-block-${index}`)))
  catalog = await changeNotebook({ kind: 'register', noteId, notebookId: 'quality-research', parentNoteId: index === 1 ? 'quality-note-0' : null,
    title, resource: { hostId: 'local', workspaceId: workspace.id, workspacePath: workspace.path, path }, workface })
}
const readFile = api.files.read
api.files.read = async (id, path) => files.has(path) ? { status: 'read', document: { path, content: files.get(path)!, revision: 'fixture-original' } } : readFile(id, path)

// Only the file transport stalls. The menu, exact resource admission and
// retained-request inspection still run in the original Desktop App.
const exerciseDelete = () => {
  const page = catalog.pages['quality-note-0']!, revision = 'sha256:' + 'a'.repeat(64)
  const reply = Promise.withResolvers<void>()
  const entry = { device: '1', inode: '2', size: '92', ctimeNs: '1', mtimeNs: '1', birthtimeNs: '1' }
  const directory = { ...entry, inode: '1' }
  const descriptor = (query: FileReadParams) => ({ ...page.resource, zoneId: query.zoneId, zonePath: workspace.path })
  const readPublic = api.files.readPublic, callSpaces = api.spaceMounts.call, callFiles = api.sourceFiles.call
  const calls = { deletes: 0, inspections: 0 }
  let admitted: FileDeleteParams
  api.files.readPublic = async query => query.path === page.resource.path ? {
    resource: descriptor(query), result: { status: 'read', document: { path: page.resource.path, revision,
      content: serializeNoteDocument(newNoteDocument('Original body', page.noteId, 'quality-block-0', page.title)) } }
  } : readPublic(query)
  api.spaceMounts.call = ((method, input, signal) => method === 'resources'
    ? Promise.resolve({ runtimeId: 'quality-runtime' }) : callSpaces(method, input, signal)) as typeof callSpaces
  api.sourceFiles.call = (async (target, method, params, signal) => {
    const result = { action: 'delete', phase: 'deleted', filesystem: 'deleted', durability: 'confirmed',
      deletedWitness: entry, noteHistory: { status: 'recorded' } }
    if (method === 'file.delete') {
      calls.deletes++; admitted = params as FileDeleteParams
      await reply.promise
      return { carrierCurrent: true, result: { operationId: admitted.operationId, resource: admitted.expectedResource, result } }
    }
    if (method === 'file.mutation.inspect') {
      calls.inspections++
      if (!admitted || !('operationId' in params) || admitted.operationId !== params.operationId) throw new Error('Wrong original deletion request')
      return { carrierCurrent: true, result: { operationId: admitted.operationId, resource: admitted.expectedResource, result: { ...result, original: admitted } } }
    }
    if (method === 'file.stat') return { carrierCurrent: true, result: { resource: descriptor(params as FileReadParams),
      result: { status: 'observed', observation: { root: directory, parent: directory, entry: { kind: 'file', witness: entry }, revision: { status: 'observed', revision } } } } }
    return callFiles(target, method, params, signal)
  }) as typeof callFiles
  return { finish: () => reply.resolve(), calls }
}
const root = createClientUiRoot(document.getElementById('root')!)
root.render(<App />)
Object.assign(window, { recallQuality: {
  ready: true,
  exerciseDelete,
  archiveExample: () => changeNotebook({ kind: 'archive', noteId: 'quality-note-5' }),
  theme: (appAppearance: 'dark' | 'light') => flushSync(() => useAppStore.setState(state => ({ config: { ...state.config!, appearance: { ...state.config!.appearance, appAppearance } } }))),
  notice: () => flushSync(() => useAppStore.setState({ workbenchSaveWarning: 'The storage folder is temporarily unavailable.' })),
  facts: () => { const s = useAppStore.getState(); return { book: s.recallNotebookId, note: s.recallNoteId, tabs: s.tabs, layouts: s.layouts, dirty: s.dirtyDocuments } },
  launcher: () => { const s=useAppStore.getState(), workspaceId=s.config!.workspaces.find(w=>w.id!==NOTES_WORKSPACE_ID)!.id; s.setMainSurface('workbench'); useAppStore.setState({ projectRailOpen: false, toolsOpen: false, workbenchSaveWarning: null }); return s.openLauncher({ workspaceId, reveal: true }) },
  focus: () => useAppStore.getState().setMainSurface('agents')
} })
