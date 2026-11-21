import { createRoot } from 'react-dom/client'
import { createWorkspaceLayout } from '@agentmux/layout'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { FileSurfaceView } from '../../../src/renderer/src/components/FileSurfaceView'
import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import { addWorkbenchRegion, createWorkbenchTab, documentKey, fileTabId, initialWorkbenchRegionId } from '../../../src/renderer/src/lib/workbench-tabs'
import { fixturePath } from '../../lib/fixture-values.mjs'
import '../../../src/renderer/src/styles/index.css'

mountThemeRuntime(window, { appAppearance: 'light' })
const workspace = { id: 'structured-reading', name: 'Project', hostId: 'local', path: fixturePath('fixture/project'), kind: 'folder' as const }
const path = 'reading.jsonl'
const tabId = fileTabId(workspace.id, path)
const source = { kind: 'file' as const, workspaceId: workspace.id, path, regionId: initialWorkbenchRegionId(tabId) }
const preview = { ...source, regionId: 'structured-reading-preview' }
const tab = addWorkbenchRegion(createWorkbenchTab(tabId, source), source.regionId, 'right', preview)
const key = documentKey(workspace.id, path)
const content = (value: string) => Array.from({ length: 60 }, (_, index) => JSON.stringify({
  record: index + 1, status: 'Reviewed', details: { label: index === 59 ? value : 'Original observation' },
})).join('\n')
const original = { path, content: content('Before parsing'), revision: 'original-file-revision' }
let writes = 0
api.files.write = async () => { writes++; throw new Error('Reading must not write files') }
api.files.read = async () => ({ status: 'read', document: original })

const BrowserWorker = window.Worker
let holdResult = false
let release: (() => void) | undefined
window.Worker = class extends BrowserWorker {
  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options)
    if (String(url).includes('data-structured.worker')) this.addEventListener('message', event => {
      if (!holdResult) return
      holdResult = false
      event.stopImmediatePropagation()
      release = () => this.onmessage?.(event)
    })
  }
}
useAppStore.setState({
  config: { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Local' }], executors: {},
    workspaces: [workspace], appearance: { terminalTheme: 'graphite' },
    browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } },
  activeWorkspaceId: workspace.id, mainSurface: 'workbench', tabs: { [tabId]: tab }, layouts: { [workspace.id]: createWorkspaceLayout('group', [tabId]) },
  documents: { [key]: original }, dirtyDocuments: {}, documentGenerations: {}, documentIssues: {}, savingDocuments: {}, editorRegionModes: {},
})
Object.assign(window, { structuredReading: {
  theme(appAppearance: 'light' | 'dark') { return updateThemeSelection({ appAppearance }) },
  edit() {
    holdResult = true
    useAppStore.getState().updateDocument(tabId, content('Confirmed after parsing'), source.regionId)
  },
  ready() { return Boolean(release) },
  release() { const finish = release; release = undefined; finish?.() },
  facts() {
    const state = useAppStore.getState()
    return { writes, tabId, sourceRegionId: source.regionId, previewRegionId: preview.regionId,
      originalRegions: state.tabs[tabId]?.regions[source.regionId] === source && state.tabs[tabId]?.regions[preview.regionId] === preview,
      originalRevision: state.documents[key]?.revision === original.revision, dirty: state.dirtyDocuments[key] === true,
      draftMatches: state.documents[key]?.content === content('Confirmed after parsing') }
  },
} })
const root = document.getElementById('root')!
root.style.cssText = 'display:grid;grid-template-columns:minmax(0, 0.9fr) minmax(0, 1.1fr);grid-template-rows:minmax(0, 1fr);gap:1px;height:100vh;background:var(--border);'
createRoot(root).render(<DesktopClientUiProvider>
  <section data-reading-source className="workbench-region"><FileSurfaceView tabId={tabId} surface={source} /></section>
  <section data-reading-preview className="workbench-region"><FileSurfaceView tabId={tabId} surface={preview} /></section>
</DesktopClientUiProvider>)
