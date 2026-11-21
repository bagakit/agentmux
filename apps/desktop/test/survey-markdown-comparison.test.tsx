// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseAgentMarkdownDocument } from '@agentmux/client-ui/agent-markdown'
import { createWorkspaceLayout } from '@agentmux/layout'
import { FileSurfaceView } from '../src/renderer/src/components/FileSurfaceView'
import { api } from '../src/renderer/src/lib/api'
import { WorkbenchPresentationContext } from '../src/renderer/src/lib/workbench-presentation'
import { documentKey, fileTabId, type FileWorkbenchSurface } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { createClientUiRoot } from './helpers/client-ui-render'
import { composerConfig } from './helpers/composer-dom-fixture'

vi.mock('../src/renderer/src/monaco', () => ({}))
vi.mock('monaco-editor', () => ({}))
vi.mock('@monaco-editor/react', () => ({ default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) =>
  <textarea value={value} onInput={event => onChange(event.currentTarget.value)} /> }))

const original = useAppStore.getState()
const path = 'research.md', key = documentKey('workspace', path)
const saved = 'Ordinary research opening.\n\n:::card{#findings}\n\n## Result\n\n- Evidence.\n\n:::\n\nOrdinary research ending.'
let host: HTMLDivElement
let root: ReturnType<typeof createClientUiRoot>

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createClientUiRoot(host)
  useAppStore.setState({ config: composerConfig, activeWorkspaceId: 'workspace', mainSurface: 'workbench', tabs: {},
    layouts: { workspace: createWorkspaceLayout('group') }, documents: {}, dirtyDocuments: {}, documentIssues: {},
    documentGenerations: {}, documentObservationGenerations: {}, savingDocuments: {}, editorRegionModes: {} })
  vi.spyOn(api.files, 'observe').mockResolvedValue(undefined)
  vi.spyOn(api.files, 'unobserve').mockResolvedValue(undefined)
  vi.spyOn(api.files, 'read').mockResolvedValue({ status: 'read', document: { path, content: saved, revision: 'original' } })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useAppStore.setState(original, true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function click(label: string) {
  const button = [...host.querySelectorAll<HTMLButtonElement>('.survey-markdown-controls button')].find(node => node.textContent === label)
  expect(button, label).toBeDefined()
  await act(async () => { button!.click(); await vi.dynamicImportSettled() })
}

it('compares the same original Survey draft through Source, Preview and Split', async () => {
  const write = vi.spyOn(api.files, 'write'), graph = vi.spyOn(api.notebooks, 'graph')
  await useAppStore.getState().openFile(path, 'group', undefined, 'workspace')
  const tabId = fileTabId('workspace', path), tab = useAppStore.getState().tabs[tabId]!
  const surface = Object.values(tab.regions)[0] as FileWorkbenchSurface
  const render = async (placement: 'survey' | 'space') => {
    await act(async () => {
      root.render(<WorkbenchPresentationContext.Provider value={{ active: true, retainedRegionId: null, surface: placement }}>
        <FileSurfaceView tabId={tabId} surface={surface} />
      </WorkbenchPresentationContext.Provider>)
      await vi.dynamicImportSettled()
    })
    await act(async () => { await vi.dynamicImportSettled() })
  }
  const pane = (name: string) => host.querySelector<HTMLElement>(`[role="region"][aria-label="Markdown ${name}"]`)!
  await render('survey')
  await click('Source')
  const sourceInput = pane('source').querySelector('textarea')!
  expect(sourceInput.value).toBe(saved)
  expect(pane('preview').hidden).toBe(true)

  await click('Preview')
  expect(pane('source').hidden).toBe(true)
  expect(pane('preview').textContent).toContain(':::card{#findings}')
  expect(pane('preview').querySelector('.recall-knowledge-card')).toBeNull()
  await click('Recall')
  expect(pane('preview').querySelector('.recall-knowledge-card')?.textContent).toBe('ResultEvidence.')
  expect(pane('preview').textContent).toContain('Ordinary research ending.')
  expect(pane('preview').textContent).not.toContain(':::card')

  await click('Split')
  expect(pane('source').hidden).toBe(false)
  expect(pane('source').querySelector('textarea')).toBe(sourceInput)
  expect(pane('preview').hidden).toBe(false)
  expect(host.querySelector('.file-markdown-comparison')?.getAttribute('data-split')).toBe('true')
  const edited = saved.replace('## Result', '## Unsaved finding')
  await act(async () => {
    sourceInput.value = edited
    sourceInput.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await vi.waitFor(() => expect(pane('preview').querySelector('.recall-knowledge-card')?.textContent).toContain('Unsaved finding'))
  await click('Markdown')
  expect(pane('preview').textContent).toContain('Unsaved finding')
  expect(pane('preview').textContent).toContain(':::card{#findings}')
  expect(useAppStore.getState().documents[key]?.content).toBe(edited)
  expect(useAppStore.getState().tabs[tabId]).toBe(tab)
  expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
  expect(write).not.toHaveBeenCalled()
  expect(graph).not.toHaveBeenCalled()
  expect(api.files.read).toHaveBeenCalledTimes(1)

  await render('space')
  expect(host.querySelector('.survey-markdown-controls')).toBeNull()
})

it('keeps fenced markers, incomplete ranges and duplicate identifiers in ordinary Markdown', () => {
  const source = [
    '```markdown\n:::card{#shown-as-code}\n\n:::\n```',
    ':::card{#real}\n\n## Visible\n\n```text\n:::\n```\n\n:::',
    ':::card{#duplicate}\n\nFirst.\n\n:::\n\n:::card{#duplicate}\n\nSecond.\n\n:::',
    ':::card{#incomplete}\n\nStill ordinary prose.'
  ].join('\n\n')
  const view = parseAgentMarkdownDocument(source, { previewCards: true })
  const cards = view.blocks.filter(block => block.kind === 'container' && block.cardId)
  expect(cards).toMatchObject([{ kind: 'container', cardId: 'real',
    children: [{ kind: 'heading' }, { kind: 'code', text: ':::' }] }])
  expect(view.blocks[0]).toMatchObject({ kind: 'code', text: expect.stringContaining('shown-as-code') })
  expect(JSON.stringify(view.blocks)).toContain(':::card{#incomplete}')
  expect(JSON.stringify(view.blocks)).toContain(':::card{#duplicate}')
  expect(parseAgentMarkdownDocument(source).blocks.every(block => block.kind !== 'container' || !block.cardId)).toBe(true)
})
