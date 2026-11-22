import { tmpdir } from 'node:os'
import { fixturePath } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxNotebookStore } from '@agentmux/core/notebook-store'
import { NoteSnapshotTestWorker } from '../../desktop/test/note-snapshot-test-worker'
import { computeNoteLiveMerge } from '@agentmux/client-ui/note/note-live-merge.worker'
import { MobileRegionContent, type MobileRegionContentProps } from '../src/navigation/MobileRegionContent'
import { MobileSurveySurface } from '../src/survey/MobileSurveySurface'
import { readSurveyPresentation } from '../../desktop/src/renderer/src/lib/mobile-presentation'
import { FileReadOwner } from '../../host/src/file-read-owner'
import { NoteFileWriter } from '../../host/src/note-file-writer'
import { parseFileReadResult } from '../../../packages/core/src/public-rpc-files'
import { parseSpaceControlSuccessReceipt } from '../../../packages/core/src/space-control-parser'

class SharedNoteTestWorker extends NoteSnapshotTestWorker {
  override postMessage(request: Parameters<NoteSnapshotTestWorker['postMessage']>[0]) {
    if ('base' in request) {
      const input = request as unknown as { base: string; current: string; proposed: string }
      queueMicrotask(() => this.onmessage?.({ data: computeNoteLiveMerge(input) } as never)); return
    }
    super.postMessage(request)
  }
}
beforeEach(() => vi.stubGlobal('Worker', SharedNoteTestWorker))
afterEach(() => vi.unstubAllGlobals())
/** Author controls decorate the original body; assert its exact readable text separately. */
function noteText(element: Element | null): string | undefined {
  if (!element) return undefined
  const content = element.cloneNode(true) as Element
  content.querySelectorAll('[data-author-block]').forEach(control => control.remove())
  return content.textContent ?? ''
}
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const mounted: { root: Root; element: HTMLDivElement }[] = []
afterEach(async () => { for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() } })
const catalog = {
  spaces: [{ spaceId: 'topic-original', kind: 'topic', name: '原关联课题', hostId: 'local', directoryPath: fixturePath("topic"), projectId: null }],
  zones: ['research', 'uncollected'].map(zoneId => ({ zoneId, workspaceId: 'resource', kind: 'directory', hostId: 'local', directoryPath: fixturePath("original"), branch: null })),
  tabs: [{ tabId: 'tab-original', zoneId: 'research', workspaceId: 'resource', name: '原内容标签', regionIds: ['browser-original', 'agent-original', 'note-original'] }],
  regions: [
    { regionId: 'browser-original', tabId: 'tab-original', kind: 'browser', browserId: 'browser-id-original', agentSessionId: null, runId: null, execution: null },
    { regionId: 'agent-original', tabId: 'tab-original', kind: 'agent', agentSessionId: 'session-original', runId: 'run-original', execution: { hostId: 'local', cwd: fixturePath("execution") } },
    { regionId: 'note-original', tabId: 'tab-original', kind: 'file', file: { workspaceId: 'resource', path: 'original.recall.md', zoneRelativePath: 'original.recall.md' }, agentSessionId: null, runId: null, execution: null }
  ],
  bindings: [{ zoneId: 'research', spaceId: 'topic-original' }],
  locations: ['display-a', 'display-b'].map(displayWorkspaceId => ({ spaceId: 'topic-original', zoneId: 'research', workspaceId: 'resource', displayWorkspaceId, groupId: 'group-original', tabId: 'tab-original', regionId: 'agent-original' })),
  survey: { items: [{ zoneId: 'research', name: '原命名研究' }, { zoneId: 'missing-zone', name: '图暂缺的原研究' }], selection: { zoneId: 'research', selection: [{ tabId: 'tab-original', regionId: 'agent-original' }], active: { tabId: 'tab-original', regionId: 'agent-original' } } },
  agentPresentation: [{ agentSessionId: 'session-original', name: '原 Agent 名称', project: '原项目', detail: '', group: 'working', state: 'working', providerId: 'codex', recap: null }]
}
function parsed(value: unknown) { const receipt = parseSpaceControlSuccessReceipt({ schemaVersion: 5, requestId: 'read', ok: true, operation: 'space.ls', result: { catalog: value } }); return (receipt.result as { catalog: typeof catalog }).catalog }
async function mount(forwardRpc = vi.fn().mockImplementation(async (method: string) => method === 'app.snapshot' ? { workspaces: [{ workspaceId: 'resource', hostId: 'local', path: fixturePath("original") }] } : method === 'file.read' ? { result: { status: 'unknown', message: '原文件待确认' } } : method === 'browser.targets' ? { targets: [] } : { catalog: parsed(catalog) })) {
  const element = document.createElement('div'); document.body.append(element)
  const root = createRoot(element); mounted.push({ root, element })
  const openSession = vi.fn(), openTopic = vi.fn()
  await act(async () => root.render(<MobileSurveySurface client={{ forwardRpc } as any} connected openSession={openSession} openTopic={openTopic} />))
  const click = async (text: string) => { const button = [...element.querySelectorAll('button')].find(button => !button.closest('[hidden]') && (button.textContent?.includes(text) || button.getAttribute('aria-label') === text)); expect(button).toBeDefined(); await act(async () => button!.click()) }
  return { element, forwardRpc, openSession, openTopic, click }
}
describe('original Survey mobile slice', () => {
  it('reads explicit original membership via public RPC and opens the exact Region Session and Topic', async () => {
    const view = await mount()
    expect(view.forwardRpc).toHaveBeenCalledWith('space.ls', { target: {}, presentation: true })
    const list = view.element.querySelector('nav[aria-label="研究列表"]')!
    expect([...list.querySelectorAll('button strong')].map(button => button.textContent)).toEqual(['原命名研究', '图暂缺的原研究'])
    expect(list.textContent).not.toContain('uncollected')
    expect(view.forwardRpc.mock.calls.map(call => call[0])).toEqual(['space.ls'])
    await view.click('原命名研究')
    expect(view.element.textContent).toContain('tab-original / agent-original')
    expect(view.element.textContent).toContain('display-a'); expect(view.element.textContent).toContain('display-b')
    await view.click('原 Agent 名称')
    expect(view.openSession).toHaveBeenCalledWith('session-original', { name: '原 Agent 名称', project: '原项目' })
    await view.click('原关联课题'); expect(view.openTopic).toHaveBeenCalledWith('topic-original')
    expect(view.element.textContent).not.toContain('刷新网页当前网址')
    expect(view.element.textContent).not.toContain('刷新文件')
    await view.click('original.recall.md')
    expect(view.element.textContent).toContain('刷新文件')
  })
  it('retains original selection and healthy conversation on failed or missing presentation reads', async () => {
    const view = await mount()
    await view.click('原命名研究')
    view.forwardRpc.mockRejectedValueOnce(new Error('probe failed'))
    await view.click('刷新研究')
    expect(view.element.textContent).toContain('probe failed')
    await view.click('原 Agent 名称'); expect(view.openSession).toHaveBeenCalledTimes(1)
    const { survey: omitted, ...withoutSurvey } = catalog
    view.forwardRpc.mockResolvedValueOnce({ catalog: parsed(withoutSurvey) })
    await view.click('刷新研究')
    expect(view.element.textContent).toContain('研究列表还没确认')
    expect(view.element.textContent).toContain('原命名研究')
    await view.click('返回研究列表'); await view.click('图暂缺的原研究')
    expect(view.element.textContent).toContain('这项研究的位置还没确认')
    expect(view.element.textContent).not.toContain('继续对话')
  })
  it('reads original Note content only on selection and retains it after observation failure', async () => {
    const view = await mount()
    expect(view.forwardRpc.mock.calls.some(call => call[0] === 'file.read')).toBe(false)
    await view.click('原命名研究'); await view.click('original.recall.md')
    expect(view.forwardRpc).toHaveBeenCalledWith('file.read', { zoneId: 'research', path: 'original.recall.md', expectedResource: { hostId: 'local', workspaceId: 'resource', workspacePath: fixturePath("original") } })
    const content = serializeNoteDocument({ schema: 'agentmux.note.v1', noteId: 'note-id', content: { type: 'doc', content: [{ type: 'paragraph', attrs: { blockId: 'block-id' }, content: [{ type: 'text', text: '原笔记全文' }] }] } })
    view.forwardRpc.mockResolvedValueOnce({ workspaces: [{ workspaceId: 'resource', hostId: 'local', path: fixturePath("original") }] }).mockResolvedValueOnce({ resource: { hostId: 'local', workspaceId: 'resource', workspacePath: fixturePath("original"), zoneId: 'research', zonePath: fixturePath("original"), path: 'original.recall.md' }, result: { status: 'read', document: { path: 'original.recall.md', content, revision: 'rev-original' } } })
    await view.click('刷新文件')
    expect(view.forwardRpc.mock.calls.filter(call => call[0] === 'file.read').at(-1)).toEqual(['file.read', { zoneId: 'research', path: 'original.recall.md', expectedResource: { hostId: 'local', workspaceId: 'resource', workspacePath: fixturePath("original") } }])
    expect(noteText(view.element.querySelector('[data-note-id="note-id"] .mobile-note-body'))).toBe('原笔记全文')
    expect(view.element.querySelector('[data-block-id="block-id"]')).not.toBeNull()
    view.forwardRpc.mockRejectedValueOnce(new Error('file unavailable'))
    await view.click('刷新文件')
    expect(view.element.textContent).toContain('file unavailable')
    expect(noteText(view.element.querySelector('[data-note-id="note-id"] .mobile-note-body'))).toBe('原笔记全文')
  })
  it('opens the exact browserId URL as an independent mobile page', async () => {
    const view = await mount()
    await view.click('原命名研究'); await view.click('查看网页')
    view.forwardRpc.mockResolvedValueOnce({ targets: [{ id: 'wrong-browser', url: 'https://wrong.example', title: 'wrong', status: 'ready' }, { id: 'browser-id-original', url: 'https://original.example/page', title: 'Original page', status: 'ready' }] })
    await view.click('刷新网页当前网址')
    expect(view.forwardRpc).toHaveBeenLastCalledWith('browser.targets', {})
    expect(view.element.querySelector('a')?.getAttribute('href')).toBe('https://original.example/page')
    expect(view.element.textContent).toContain('不会控制 Mac 上的浏览器')
  })
  it('carries original collected and file owner output through the codec into actual reading', async () => {
    const raw = serializeNoteDocument({ schema: 'agentmux.note.v1', noteId: 'owner-note', content: { type: 'doc', content: [{ type: 'heading', attrs: { blockId: 'heading', level: 2 }, content: [{ type: 'text', text: '原标题' }] }, { type: 'paragraph', attrs: { blockId: 'body' }, content: [{ type: 'text', text: '加粗原正文', marks: [{ type: 'bold' }] }] }, { type: 'codeBlock', attrs: { blockId: 'code', language: null }, content: [{ type: 'text', text: 'const original = true' }] }, { type: 'bulletList', content: [{ type: 'listItem', attrs: { blockId: 'item' }, content: [{ type: 'paragraph', attrs: { blockId: 'item-text' }, content: [{ type: 'text', text: '原列表项' }] }] }] }, { type: 'blockReference', attrs: { blockId: 'reference', referenceId: 'ref-original', mode: 'embed', target: { noteId: 'owner-note', blockId: 'body' } } }] } })
    const state = { surveyCollectedZones: { research: true, missing: true }, surveyExplorationNames: { research: '原名中文😀'.repeat(100) }, surveyZoneSelection: catalog.survey.selection, tabs: { 'tab-original': { id: 'tab-original', regions: { 'note-original': { regionId: 'note-original', kind: 'file', workspaceId: 'resource', path: 'original.recall.md' } } } } } as any
    const survey = readSurveyPresentation(state, catalog as any)
    const revision = 'sha256:' + 'a'.repeat(64)
    const read = vi.fn().mockResolvedValue({ status: 'read', document: { path: 'original.recall.md', content: raw, revision } })
    const workspace = { id: 'resource', hostId: 'local', path: fixturePath("original") }
    const owner = new FileReadOwner({ catalog: async () => catalog as any, workspace: id => id === workspace.id ? workspace as any : undefined, files: { read, listFiles: vi.fn(), write: vi.fn(async () => { throw new Error('Unexpected file write while reading') }) } })
    const forward = vi.fn().mockImplementation(async (method: string, params: any) => {
      if (method === 'app.snapshot') return { workspaces: [{ workspaceId: workspace.id, hostId: workspace.hostId, path: workspace.path }] }
      if (method === 'file.read') return parseFileReadResult(await owner.read(params), params)
      return { catalog: parsed({ ...catalog, survey }) }
    })
    const view = await mount(forward)
    expect(read).not.toHaveBeenCalled()
    expect(view.element.querySelector('nav')?.textContent).toContain(state.surveyExplorationNames.research)
    expect(view.element.querySelector('nav')?.textContent).toContain('研究工作面暂未确认')
    await view.click('原名中文'); await view.click('original.recall.md')
    expect(read).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledWith(workspace, 'original.recall.md', undefined)
    expect(noteText(view.element.querySelector('h2[data-block-id="heading"]'))).toBe('原标题')
    expect(view.element.querySelector('.mobile-note-body strong')?.textContent).toBe('加粗原正文')
    expect(view.element.querySelector('.mobile-note-body .note-code-block__source')?.textContent).toBe('const original = true')
    expect(noteText(view.element.querySelector('.mobile-note-body ul li'))).toBe('原列表项')
    expect(view.element.querySelector('.mobile-note-reference .mobile-note-body strong')?.textContent).toBe('加粗原正文')
  })
  it('reads only visible original Regions and isolates late reads after selection changes', async () => {
    const element = document.createElement('div'); document.body.append(element)
    const root = createRoot(element); mounted.push({ root, element })
    let resolveOld!: (value: unknown) => void
    const old = new Promise(resolve => { resolveOld = resolve })
    const forwardRpc = vi.fn().mockImplementation(async (method: string, params: any) => method === 'app.snapshot' ? { workspaces: [{ workspaceId: 'resource', hostId: 'local', path: fixturePath("original") }] } : params.path === 'old.txt' ? old : { resource: { hostId: 'local', workspaceId: 'resource', workspacePath: fixturePath("original"), zoneId: 'research', zonePath: fixturePath("original"), path: 'new.txt' }, result: { status: 'read', document: { path: 'new.txt', content: '新Region原正文', revision: 'new-revision' } } })
    const render = async (path: string, visible: boolean) => act(async () => root.render(<MobileRegionContent client={{ forwardRpc } as any} tabId="tab" regionId={path} zoneId="research" kind="file" file={{ workspaceId: 'resource', path, zoneRelativePath: path }} visible={visible} />))
    await render('old.txt', false); expect(forwardRpc).not.toHaveBeenCalled()
    await render('old.txt', true); expect(forwardRpc).toHaveBeenCalledWith('file.read', expect.objectContaining({ path: 'old.txt' }))
    await render('new.txt', true); expect(element.textContent).toContain('新Region原正文')
    await act(async () => resolveOld({ result: { status: 'read', document: { path: 'old.txt', content: '迟到旧正文', revision: 'old-revision' } } }))
    expect(element.textContent).not.toContain('迟到旧正文'); expect(element.textContent).toContain('新Region原正文')
  })
  it('does not infer a list when presentation is unavailable', async () => {
    const { survey: omitted, ...withoutSurvey } = catalog
    const view = await mount(vi.fn().mockResolvedValue({ catalog: parsed(withoutSurvey) }))
    expect(view.element.querySelector('nav')).toBeNull()
    expect(view.element.textContent).toContain('研究列表还没确认')
  })
})

describe('original Region read lifecycle', () => {
  const workspacePath = fixturePath('region-read-lifecycle')
  const file = { workspaceId: 'lifecycle-workspace', path: 'original.recall.md', zoneRelativePath: 'original.recall.md' }
  const resource = { hostId: 'local', workspaceId: file.workspaceId, workspacePath, zoneId: 'lifecycle-zone', zonePath: workspacePath, path: file.path }
  const body = (text: string, revision = text) => ({ resource, result: { status: 'read', document: {
    path: file.path, content: serializeNoteDocument(newNoteDocument(text, 'lifecycle-note', 'lifecycle-block')), revision
  } } })
  function deferred() {
    let resolve!: (value: unknown) => void, reject!: (error: Error) => void
    const promise = new Promise((accept, fail) => { resolve = accept; reject = fail })
    return { promise, resolve, reject }
  }
  async function reader(read: ReturnType<typeof vi.fn>, kind: 'file' | 'browser' = 'file') {
    const forwardRpc = vi.fn(async (method: string) => {
      if (method === 'app.snapshot') return { workspaces: [{ workspaceId: file.workspaceId, hostId: 'local', path: workspacePath }] }
      if (method === 'file.read' || method === 'browser.targets') return read()
      if (method === 'notebook.inspect') return { resourceChanges: [], conversionIssues: [] }
      throw new Error('Unexpected lifecycle RPC: ' + method)
    })
    // The production connector retains this exact client across navigation and reconnects.
    const client = { forwardRpc } as any
    const element = document.createElement('div'); document.body.append(element)
    const root = createRoot(element); mounted.push({ root, element })
    const render = async (props: Partial<MobileRegionContentProps> = {}) => act(async () => root.render(<MobileRegionContent
      client={client} connected visible tabId="lifecycle-tab" regionId="lifecycle-region" zoneId={resource.zoneId}
      kind={kind} {...(kind === 'file' ? { file } : { browserId: 'original-browser' })} {...props} />))
    return { element, forwardRpc, render }
  }
  it.each(['visible', 'connected'] as const)('resumes the same original Note after %s cancels a pending read', async trigger => {
    const old = deferred(), read = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(body('Current original Note', 'current-revision'))
    const view = await reader(read)
    await view.render(); expect(read).toHaveBeenCalledTimes(1)
    await view.render({ [trigger]: false }); expect(read).toHaveBeenCalledTimes(1)
    await view.render(); expect(read).toHaveBeenCalledTimes(2)
    expect(noteText(view.element.querySelector('.mobile-note-body'))).toBe('Current original Note')
    await act(async () => old.resolve(body('Disposed old Note', 'disposed-revision')))
    expect(noteText(view.element.querySelector('.mobile-note-body'))).toBe('Current original Note')
    expect(view.element.textContent).toContain('current-revision')
    expect(view.element.textContent).not.toContain('disposed-revision')
    expect(view.forwardRpc).toHaveBeenCalledWith('file.read', { zoneId: resource.zoneId, path: file.zoneRelativePath,
      expectedResource: { hostId: resource.hostId, workspaceId: file.workspaceId, workspacePath } })
  })
  it.each(['visible', 'connected'] as const)('retains the current Note and issue when an old %s read rejects late', async trigger => {
    const old = deferred(), read = vi.fn().mockResolvedValueOnce(body('Retained original Note', 'retained-revision'))
      .mockReturnValueOnce(old.promise).mockResolvedValue({ result: { status: 'unknown', message: 'Current original observation is unknown' } })
    const view = await reader(read)
    await view.render()
    await act(async () => [...view.element.querySelectorAll('button')].find(button => button.textContent === '刷新文件')!.click())
    expect(read).toHaveBeenCalledTimes(2)
    await view.render({ [trigger]: false }); await view.render()
    expect(read).toHaveBeenCalledTimes(3)
    expect(view.element.textContent).toContain('Current original observation is unknown')
    await act(async () => old.reject(new Error('Disposed observation failed')))
    expect(noteText(view.element.querySelector('.mobile-note-body'))).toBe('Retained original Note')
    expect(view.element.textContent).toContain('retained-revision')
    expect(view.element.textContent).toContain('Current original observation is unknown')
    expect(view.element.textContent).not.toContain('Disposed observation failed')
  })
  it.each(['visible', 'connected'] as const)('reobserves only the exact original Browser after %s resumes', async trigger => {
    const old = deferred(), read = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue({ targets: [
      { id: 'unrelated-browser', url: 'https://unrelated.example', title: 'Unrelated', status: 'ready' },
      { id: 'original-browser', url: 'https://original.example/current', title: 'Current original Browser', status: 'ready' }
    ] })
    const view = await reader(read, 'browser')
    await view.render(); await view.render({ [trigger]: false }); expect(read).toHaveBeenCalledTimes(1)
    await view.render(); expect(read).toHaveBeenCalledTimes(2)
    expect(view.element.querySelector('a')?.getAttribute('href')).toBe('https://original.example/current')
    await act(async () => old.resolve({ targets: [{ id: 'original-browser', url: 'https://original.example/old', title: 'Disposed original Browser', status: 'ready' }] }))
    expect(view.element.querySelector('a')?.getAttribute('href')).toBe('https://original.example/current')
    expect(view.element.textContent).not.toContain('Disposed original Browser')
    expect(view.forwardRpc.mock.calls.map(call => call[0])).toEqual(['browser.targets', 'browser.targets'])
  })
  it('does no work for hidden or stable original props and reenters on the selected file observation change', async () => {
    const old = deferred(), read = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(body('Current selected Note'))
    const view = await reader(read)
    await view.render({ visible: false }); await view.render({ connected: false }); expect(view.forwardRpc).not.toHaveBeenCalled()
    await view.render(); expect(read).toHaveBeenCalledTimes(1)
    await view.render({ file: { ...file }, showTitle: false }); expect(read).toHaveBeenCalledTimes(1)
    await view.render({ file: { ...file, issue: 'Selected original mapping observation changed' } })
    expect(read).toHaveBeenCalledTimes(2)
    expect(noteText(view.element.querySelector('.mobile-note-body'))).toBe('Current selected Note')
    await act(async () => old.resolve(body('Old selected Note')))
    expect(noteText(view.element.querySelector('.mobile-note-body'))).toBe('Current selected Note')
  })
  it('keeps the original Note revision and device draft when reactivation observes a changed Workspace mapping', async () => {
    const read = vi.fn().mockResolvedValue(body('Original mapped Note', 'original-mapped-revision'))
    const view = await reader(read)
    await view.render()
    await act(async () => [...view.element.querySelectorAll('button')].find(button => button.textContent === '编辑原笔记')!.click())
    const editor = view.element.querySelector<HTMLElement>('[contenteditable=true]') as HTMLElement & { editor: { commands: { insertContent(content: string): void } } }
    await act(async () => editor.editor.commands.insertContent('Retained device draft'))
    const draftKey = Object.keys(localStorage).find(key => key.startsWith('agentmux-mobile-note-draft:') && key.includes('lifecycle-note'))!
    expect(localStorage.getItem(draftKey)).toContain('Retained device draft')
    const original = view.forwardRpc.getMockImplementation()!
    view.forwardRpc.mockImplementation(async method => method === 'app.snapshot'
      ? { workspaces: [{ workspaceId: file.workspaceId, hostId: 'local', path: fixturePath('another-original-workspace') }] }
      : original(method))
    await view.render({ visible: false }); await view.render()
    expect(read).toHaveBeenCalledTimes(1)
    expect(view.element.textContent).toContain('文件所在的工作区已改变')
    expect(view.element.textContent).toContain('original-mapped-revision')
    expect(view.element.querySelector('[contenteditable=true]')?.textContent).toContain('Retained device draft')
    expect(localStorage.getItem(draftKey)).toContain('Retained device draft')
    expect(view.forwardRpc.mock.calls.some(call => call[0] === 'file.write')).toBe(false)
    localStorage.removeItem(draftKey)
  })
})

import { mkdtemp, realpath, writeFile, readFile, rm, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { WorkspaceFiles } from '../../desktop/src/main/workspace-files'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service'
import { MobileNoteFile } from '../src/navigation/MobileNoteFile'
import { newNoteDocument, readNoteDocument, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
const fileCleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const cleanup of fileCleanups.splice(0).reverse()) await cleanup() })
async function realNoteView(extra = false, crossScope = false, registeredSameScope = false) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'amx-note-mobile-')))
  fileCleanups.push(() => rm(directory, { recursive: true, force: true }))
  const workspace = { id: 'note-workspace', hostId: 'local', path: directory, name: 'Original', kind: 'folder' as const }
  const original = newNoteDocument('原始正文', 'note-original', 'block-original')
  if (extra) original.content.content!.push({ type: 'blockReference', attrs: { blockId: 'block-reference', referenceId: 'reference-original', mode: 'embed', target: { noteId: 'note-target', blockId: 'block-target' } } })
  await writeFile(join(directory, 'original.recall.md'), serializeNoteDocument(original))
  await writeFile(join(directory, 'target.recall.md'), serializeNoteDocument(newNoteDocument('跨文件引用正文😀', 'note-target', 'block-target')))
  await writeFile(join(directory, 'unrelated.recall.md'), serializeNoteDocument(newNoteDocument('无关正文不得批量读取', 'note-unrelated', 'block-unrelated')))
  const otherDirectory = join(directory, 'other-workspace')
  if (crossScope) {
    await mkdir(otherDirectory)
    await writeFile(join(otherDirectory, 'target.recall.md'), serializeNoteDocument(newNoteDocument('准确跨 Workspace 原块', 'note-target', 'block-target')))
  }
  const other = { ...workspace, id: 'other-note-workspace', path: otherDirectory }
  const workspaces = crossScope ? [workspace, other] : [workspace]
  let receiptFailure = false
  const files = new WorkspaceFiles(() => ({ id: 'local', kind: 'local' }) as never, { localWriteFault: () => receiptFailure ? 'receipt' : undefined })
  fileCleanups.push(async () => files.dispose())
  let mappedDirectory = directory
  const fileRead = vi.spyOn(files, 'read'), fileWrite = vi.spyOn(files, 'write')
  const noteWriter = new NoteFileWriter(files, undefined, new AgentMuxNotebookStore(join(directory, 'state', 'notes.sqlite')))
  const owner = new FileReadOwner({ files: { read: noteWriter.read.bind(noteWriter), write: noteWriter.write.bind(noteWriter), listFiles: files.listFiles.bind(files) }, workspace: id => workspaces.find(value => value.id === id), catalog: async () => ({ spaces: [], zones: workspaces.map(value => ({ zoneId: value.id === workspace.id ? 'note-zone' : 'cross-zone', workspaceId: value.id, hostId: value.hostId, kind: 'home', directoryPath: value.id === workspace.id ? mappedDirectory : value.path, branch: null })), tabs: [], regions: [], locations: [], bindings: [] }) })
  const service = new AgentMuxRpcService({ files: owner, coreClients: () => [] })
  const params = { zoneId: 'note-zone', path: 'original.recall.md', expectedResource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: directory }, maxBytes: 1024 * 1024 }
  const rpc = vi.fn().mockImplementation(async (method: string, input: any) => method === 'notebook.inspect' ? { pages: crossScope ? [{ noteId: 'note-target', resource: { hostId: 'local', workspaceId: other.id, workspacePath: other.path, path: 'target.recall.md' }, workface: { zoneId: 'cross-zone', workspaceId: other.id } }] : registeredSameScope ? [{ noteId: 'note-target', resource: { hostId: 'local', workspaceId: workspace.id, workspacePath: directory, path: 'target.recall.md' } }] : [] } : service.call(method as any, input))
  const originalRead = await service.call('file.read', params)
  const element = document.createElement('div'); document.body.append(element)
  const root = createRoot(element); mounted.push({ root, element })
  const render = async () => act(async () => root.render(<MobileNoteFile rpc={rpc as any} params={params} read={originalRead} />))
  await render()
  const click = async (text: string, pendingWrite = false) => { const button = [...element.querySelectorAll('button')].find(value => value.textContent === text); expect(button, text).toBeDefined(); await act(async () => {
    const start = rpc.mock.calls.length
    button!.click()
    if (text === '核对当前原文') {
      const readIndex = rpc.mock.calls.findIndex((call, index) => index >= start && call[0] === 'file.read')
      expect(readIndex).toBeGreaterThanOrEqual(start)
      await rpc.mock.results[readIndex]!.value
    } else {
      await new Promise(resolve => setTimeout(resolve, 80))
      const writeIndex = rpc.mock.calls.findIndex((call, index) => index >= start && call[0] === 'file.write')
      if (text === '保存原笔记' && !pendingWrite && writeIndex >= start) await Promise.allSettled([rpc.mock.results[writeIndex]!.value])
    }
  }) }
  const edit = async (text: string) => {
    const node = element.querySelector<HTMLElement>('[contenteditable="true"]') as HTMLElement & { editor: { commands: { insertContent(content: string): void } } }
    expect(node).not.toBeNull(); expect(node.editor).toBeDefined()
    await act(async () => node.editor.commands.insertContent(text))
  }
  const remount = async () => {
    await act(async () => root.render(null))
    await render()
  }
  return { element, root, directory, other, original, originalRead, params, files, fileRead, fileWrite, rpc, click, edit, render, remount, remap: (path: string) => { mappedDirectory = path }, failReceipt: () => { receiptFailure = true } }
}
describe('T-006 existing Note editing and original cross-file references', () => {
  it('edits through the shared schema and saves the exact existing Note via file.write without reallocating identity', async () => {
    localStorage.clear()
    const view = await realNoteView()
    await view.click('编辑原笔记'); await view.edit('手机新增文字😀')
    await view.click('保存原笔记')
    await vi.waitFor(async () => { await act(async () => new Promise(resolve => setTimeout(resolve, 20))); expect(view.element.textContent).toContain('原文件保存已确认') })
    const saved = readNoteDocument(await readFile(join(view.directory, 'original.recall.md'), 'utf8'))
    expect(saved.status).toBe('valid')
    if (saved.status !== 'valid') throw new Error('Saved original Note must validate')
    expect(saved.note.noteId).toBe('note-original')
    expect(saved.note.content.content![0]!.attrs!.blockId).toBe('block-original')
    expect(JSON.stringify(saved.note.content)).toContain('手机新增文字😀')
    expect(view.fileWrite).toHaveBeenCalledTimes(1)
    await view.edit('<p>新增第二个块</p>'); await view.click('保存原笔记')
    const expanded = readNoteDocument(await readFile(join(view.directory, 'original.recall.md'), 'utf8'))
    expect(expanded.status).toBe('valid')
    if (expanded.status !== 'valid') throw new Error('New semantic blocks must keep the original schema')
    const blockIds = expanded.note.content.content!.map(node => node.attrs?.blockId)
    expect(blockIds).toContain('block-original'); expect(blockIds.length).toBeGreaterThan(1); expect(new Set(blockIds).size).toBe(blockIds.length)
    expect(view.rpc).toHaveBeenCalledWith('file.write', expect.objectContaining({ zoneId: 'note-zone', path: 'original.recall.md', expectedRevision: view.originalRead.result.status === 'read' ? view.originalRead.result.document.revision : '' }))
    expect(view.params.maxBytes).toBe(1024 * 1024)
    for (const [method, input] of view.rpc.mock.calls) if (method === 'file.write') expect(input).not.toHaveProperty('maxBytes')
  })
  it('preserves a conflict draft and never resends an unknown write; an equal read retains the original unknown receipt', async () => {
    localStorage.clear()
    const view = await realNoteView()
    await view.click('编辑原笔记'); await view.edit('保留草稿')
    await writeFile(join(view.directory, 'original.recall.md'), serializeNoteDocument(newNoteDocument('别人已经更新', 'note-original', 'block-original')))
    await view.click('保存原笔记')
    expect(view.element.textContent).toContain('原文件已改变')
    expect(view.element.querySelector('[contenteditable="true"]')?.textContent).toContain('保留草稿')
    await view.click('核对当前原文'); await view.click('以当前修订继续保存本草稿')
    view.failReceipt()
    await view.click('保存原笔记')
    expect(view.element.textContent).toContain('保存回执未知')
    const writes = view.fileWrite.mock.calls.length
    await view.remount()
    expect(view.element.querySelector('[contenteditable="true"]')?.textContent).toContain('保留草稿')
    expect(view.element.textContent).toContain('原保存回执未确认')
    await view.click('保存原笔记'); expect(view.fileWrite).toHaveBeenCalledTimes(writes)
    await view.click('核对当前原文')
    expect(view.element.textContent).toContain('即使字节相同，原回执仍未知')
    expect(await readFile(join(view.directory, 'original.recall.md'), 'utf8')).toContain('保留草稿')
    expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find(key => key.startsWith('agentmux-mobile-note-draft:'))!)!).attempt.phase).toBe('unknown')
    expect(view.fileWrite).toHaveBeenCalledTimes(writes)
  })
  it('reads only the explicitly selected standalone reference from original Scope filenames, retaining wrong-file identity refusal', async () => {
    localStorage.clear()
    const view = await realNoteView(true)
    expect(view.fileRead).toHaveBeenCalledTimes(1)
    await view.click('读取引用原文')
    expect(view.rpc).toHaveBeenCalledWith('notebook.inspect', { noteId: 'note-target' })
    expect(view.rpc).toHaveBeenCalledWith('file.list', { zoneId: view.params.zoneId, expectedResource: view.params.expectedResource, path: '.' })
    expect(view.fileRead).toHaveBeenCalledTimes(1)
    await vi.waitFor(async () => { await act(async () => new Promise(resolve => setTimeout(resolve, 20))); expect([...view.element.querySelectorAll('button')].some(button => button.textContent === 'original.recall.md')).toBe(true) })
    await view.click('original.recall.md')
    await vi.waitFor(async () => { await act(async () => {}); expect(view.element.textContent).toContain('所选文件不是这条引用对应的笔记，请重新选择') })
    await view.click('target.recall.md')
    await vi.waitFor(() => expect(noteText(view.element.querySelector('.mobile-note-reference .mobile-note-body'))).toBe('跨文件引用正文😀'))
    expect(view.fileRead.mock.calls.map(call => call[1])).toEqual(['original.recall.md', 'original.recall.md', 'target.recall.md'])
    expect(view.rpc).toHaveBeenCalledWith('file.read', { ...view.params, path: 'target.recall.md' })
  })
  it.each(['unknown', 'directory-listed'] as const)('keeps the Note edit and original draft when names-only reference discovery receives %s, without reading another body', async status => {
    localStorage.clear()
    const view = await realNoteView(true)
    await view.click('读取引用原文')
    const candidates = () => view.element.querySelectorAll('section[aria-label="选择引用的文件"] ul button')
    await vi.waitFor(() => expect(candidates().length).toBe(3))
    await view.click('编辑原笔记'); await view.edit('保留尚未保存的手机笔记')
    const drafts = () => Object.fromEntries(Object.keys(localStorage).filter(key => key.startsWith('agentmux-mobile-note-draft:')).map(key => [key, localStorage.getItem(key)]))
    await vi.waitFor(() => expect(Object.keys(drafts()).length).toBeGreaterThan(0))
    const before = drafts(), bodyReads = view.fileRead.mock.calls.length, invoke = view.rpc.getMockImplementation()!
    // The actual owner still supplies ordinary names. Only this reply leaf is
    // controlled; the public codec would reject directory mode for this request.
    view.rpc.mockImplementation(async (method: string, input: unknown) => {
      const value = await invoke(method, input)
      if (method !== 'file.list') return value
      return { ...value, result: status === 'unknown'
        ? { status, code: 'FILE_OBSERVATION_UNCONFIRMED', message: '原文件名称观察暂未确认' }
        : { status, entries: [{ name: 'not-a-recursive-name.recall.md', path: 'not-a-recursive-name.recall.md', isDirectory: false, isSymlink: false }], complete: true, partialReason: null } }
    })
    await view.click('刷新引用来源')
    if (status === 'directory-listed') {
      await vi.waitFor(() => expect(view.element.textContent).toContain('引用需要的文件名称列表尚未确认'))
      expect(candidates().length).toBe(0)
      expect(view.element.textContent).not.toContain('not-a-recursive-name.recall.md')
    } else {
      await vi.waitFor(() => expect(view.element.textContent).toContain('原文件名称观察暂未确认'))
      expect(candidates().length).toBe(3)
    }
    expect(view.element.querySelector('[contenteditable=true]')?.textContent).toContain('保留尚未保存的手机笔记')
    expect(drafts()).toEqual(before)
    expect(view.fileRead).toHaveBeenCalledTimes(bodyReads); expect(view.fileWrite).not.toHaveBeenCalled()
    expect(view.rpc.mock.calls.filter(([method]) => method === 'file.list').every(([, input]) => input.mode === undefined)).toBe(true)
    expect(view.rpc.mock.calls.some(([method]) => method === 'file.write')).toBe(false)
  })
  it('maps an exact registered same Scope reference through strict file.list while retaining the original read byte cap', async () => {
    localStorage.clear()
    const view = await realNoteView(true, false, true)
    await view.click('读取引用原文')
    await vi.waitFor(() => expect(noteText(view.element.querySelector('.mobile-note-reference .mobile-note-body'))).toBe('跨文件引用正文😀'))
    expect(view.rpc).toHaveBeenCalledWith('file.list', { zoneId: view.params.zoneId, expectedResource: view.params.expectedResource, path: '.' })
    expect(view.rpc).toHaveBeenCalledWith('file.read', { ...view.params, path: 'target.recall.md' })
    expect(view.fileRead.mock.calls.map(call => call[1])).toEqual(['original.recall.md', 'target.recall.md'])
  })
})


/** Hold only the original RPC acknowledgement after its real file owner has finished. */
function holdOriginalNoteWrite(view: Awaited<ReturnType<typeof realNoteView>>) {
  const invoke = view.rpc.getMockImplementation()!
  let enter!: (value: any) => void, fail!: (error: unknown) => void, resume!: () => void
  const entered = new Promise<any>((resolve, reject) => { enter = resolve; fail = reject })
  const held = new Promise<void>(resolve => { resume = resolve })
  view.rpc.mockImplementation(async (method: string, params: unknown) => {
    try {
      const result = await invoke(method, params)
      if (method === 'file.write') { enter(result); await held }
      return result
    } catch (error) { if (method === 'file.write') fail(error); throw error }
  })
  return { entered, restore: () => view.rpc.mockImplementation(invoke), finish: async () => {
    resume()
    await Promise.allSettled(view.rpc.mock.results.filter(result => result.type === 'return').map(result => result.value))
  } }
}

describe('Note save uncertainty and durable device intent', () => {
  it('does not clear an unsettled write from a matching read or send a second write', async () => {
    localStorage.clear()
    const view = await realNoteView(), pending = holdOriginalNoteWrite(view)
    try {
      await view.click('编辑原笔记'); await view.edit('等待第一次保存')
      await view.click('保存原笔记', true)
      await act(async () => { await pending.entered })
      await view.click('核对当前原文')
      expect(view.element.textContent).toContain('原保存请求仍在等待回执')
      const save = [...view.element.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent === '保存原笔记')!
      expect(save.disabled).toBe(true)
      await view.click('保存原笔记'); expect(view.fileWrite).toHaveBeenCalledTimes(1)
      await act(async () => pending.finish())
      expect(view.element.textContent).toContain('原文件保存已确认'); expect(save.disabled).toBe(false)
    } finally { await act(async () => pending.finish()); pending.restore() }
  })
  it.each([[false, 'none'], [true, 'none'], [true, 'setItem'], [true, 'getItem']])('shares a pending write and preserves the newer draft after ACK (unmount=%s, device fault=%s)', async (unmountFirst, deviceFault) => {
    localStorage.clear()
    const view = await realNoteView(), pending = holdOriginalNoteWrite(view)
    try {
      await view.click('编辑原笔记'); await view.edit('第一工作面提交')
      await act(async () => { [...view.element.querySelectorAll('button')].find(button => button.textContent === '保存原笔记')!.click() })
      const saved = await act(async () => pending.entered)
      view.element.hidden = true
      if (unmountFirst) await act(async () => view.root.render(null))
      const element = document.createElement('div'); document.body.append(element)
      const root = createRoot(element); mounted.push({ element, root })
      const render = () => root.render(<MobileNoteFile rpc={view.rpc as any} params={view.params} read={view.originalRead} />)
      await act(async () => render())
      const click = async (text: string) => act(async () => {
        const start = view.rpc.mock.calls.length
        ;[...element.querySelectorAll('button')].find(button => button.textContent === text)!.click()
        if (text === '核对当前原文') {
          const readIndex = view.rpc.mock.calls.findIndex((call, index) => index >= start && call[0] === 'file.read')
          expect(readIndex).toBeGreaterThanOrEqual(start)
          await view.rpc.mock.results[readIndex]!.value
        } else {
          await new Promise(resolve => setTimeout(resolve, 80))
          const writeIndex = view.rpc.mock.calls.findIndex((call, index) => index >= start && call[0] === 'file.write')
          if (text === '保存原笔记' && writeIndex >= start) await Promise.allSettled([view.rpc.mock.results[writeIndex]!.value])
        }
      })
      await click('核对当前原文')
      expect(element.textContent).toContain('原保存请求仍在等待回执')
      expect([...element.querySelectorAll('button')].find(button => button.textContent === '保存原笔记')!.disabled).toBe(true)
      const node = element.querySelector<HTMLElement>('[contenteditable=true]') as any
      await act(async () => node.editor.commands.insertContent('第二工作面较新编辑'))
      const fault = deviceFault !== 'none' ? vi.spyOn(localStorage, deviceFault as 'getItem' | 'setItem').mockImplementation(() => { throw new Error('ACK durable storage failed') }) : null
      try { await act(async () => pending.finish()) } finally { fault?.mockRestore() }
      if (deviceFault !== 'none') {
        expect(element.textContent).toContain('这台手机没能记下保存结果')
        const key = Object.keys(localStorage).find(key => key.startsWith('agentmux-mobile-note-draft:'))!
        expect(JSON.parse(localStorage.getItem(key)!).attempt.phase).toBe('sending')
        await click('核对当前原文')
        const retained = JSON.parse(localStorage.getItem(key)!)
        expect(retained.attempt).toBeUndefined(); expect(retained.receipt.revision).toBe(saved.result.revision)
        expect(retained.draft).toContain('第二工作面较新编辑'); expect(view.fileWrite).toHaveBeenCalledTimes(1)
      }
      expect(element.querySelector('[contenteditable=true]')?.textContent).toContain('第二工作面较新编辑')
      expect([...element.querySelectorAll('button')].find(button => button.textContent === '保存原笔记')!.disabled).toBe(false)
      await act(async () => root.render(null)); await act(async () => render())
      expect(element.querySelector('[contenteditable=true]')?.textContent).toContain('第二工作面较新编辑')
      pending.restore(); await click('保存原笔记')
      expect(view.fileWrite).toHaveBeenCalledTimes(2)
      await vi.waitFor(async () => { await act(async () => new Promise(resolve => setTimeout(resolve, 20))); expect(await readFile(join(view.directory, 'original.recall.md'), 'utf8')).toContain('第二工作面较新编辑') })
    } finally { await act(async () => pending.finish()); pending.restore() }
  })
  it('keeps a reader’s unretained local edit when another reader publishes after storage recovers', async () => {
    localStorage.clear()
    const view = await realNoteView(); await view.click('编辑原笔记')
    const element = document.createElement('div'); document.body.append(element)
    const root = createRoot(element); mounted.push({ element, root })
    await act(async () => root.render(<MobileNoteFile rpc={view.rpc as any} params={view.params} read={view.originalRead} />))
    const node = element.querySelector('[contenteditable=true]') as any
    const fault = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('unretained local edit') })
    await act(async () => node.editor.commands.insertContent('B未持久原编辑'))
    fault.mockRestore()
    await view.edit('A较新原编辑')
    expect(element.querySelector('[contenteditable=true]')?.textContent).toContain('B未持久原编辑')
    const key = Object.keys(localStorage).find(key => key.startsWith('agentmux-mobile-note-draft:'))!
    const retained = JSON.parse(localStorage.getItem(key)!)
    expect(retained.draft).toContain('B未持久原编辑')
    expect(JSON.stringify(retained.alternates)).toContain('A较新原编辑')
  })
  it('preserves an externally newer device draft and explicitly retains both before continuing', async () => {
    localStorage.clear()
    const view = await realNoteView()
    await view.click('编辑原笔记'); await view.edit('当前未丢编辑')
    const key = Object.keys(localStorage).find(key => key.startsWith('agentmux-mobile-note-draft:'))!
    const latest = { ...JSON.parse(localStorage.getItem(key)!), draft: serializeNoteDocument(newNoteDocument('另一个页面的新草稿', 'note-original', 'block-original')) }
    localStorage.setItem(key, JSON.stringify(latest))
    await view.click('保存原笔记')
    expect(view.fileWrite).not.toHaveBeenCalled()
    expect(view.element.textContent).toContain('另一工作面已保存较新的本机草稿')
    expect(localStorage.getItem(key)).toContain('另一个页面的新草稿')
    await view.click('核对本机笔记草稿'); await view.click('保留当前编辑，采用本机草稿')
    expect(view.element.querySelector('[contenteditable=true]')?.textContent).toContain('另一个页面的新草稿')
    expect(view.element.textContent).toContain('当前未丢编辑')
    await view.click('保存原笔记'); expect(view.fileWrite).toHaveBeenCalledTimes(1)
    await view.remount(); expect(view.element.textContent).toContain('当前未丢编辑')
  })
  it('retains a mismatching unknown write and offers explicit revision recovery without replaying it', async () => {
    localStorage.clear()
    const view = await realNoteView(), invoke = view.rpc.getMockImplementation()!
    view.rpc.mockImplementation(async (method: string, params: unknown) => method === 'file.write' ? { resource: null, result: { status: 'unknown', code: 'LOST', message: 'reply unavailable' } } : invoke(method, params))
    await view.click('编辑原笔记'); await view.edit('不丢手机草稿'); await view.click('保存原笔记')
    await view.click('核对当前原文')
    await view.click('保留原保存记录，以当前修订继续编辑')
    expect(view.fileWrite).not.toHaveBeenCalled()
    expect(view.element.textContent).toContain('原保存记录')
    await view.remount(); expect(view.element.textContent).toContain('原保存记录')
    expect(view.element.querySelector('[contenteditable=true]')?.textContent).toContain('不丢手机草稿')
    view.rpc.mockImplementation(invoke)
    await view.click('保存原笔记')
    expect(view.fileWrite).toHaveBeenCalledTimes(1); expect(view.element.textContent).toContain('原保存记录')
  })
  it('keeps editing during local storage failure and never sends an unretained save intent', async () => {
    localStorage.clear()
    const view = await realNoteView()
    await view.click('编辑原笔记')
    const fault = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('device storage unavailable') })
    await view.edit('存储故障中仍可编辑'); await view.click('保存原笔记')
    expect(view.element.querySelector('[contenteditable=true]')?.textContent).toContain('存储故障中仍可编辑')
    expect(view.fileWrite).not.toHaveBeenCalled(); expect(view.rpc.mock.calls.some(call => call[0] === 'file.write')).toBe(false)
    expect(view.element.textContent).toContain('本机草稿与保存意图未持久保存')
    fault.mockRestore(); await view.click('保存原笔记'); expect(view.fileWrite).toHaveBeenCalledTimes(1)
  })
  it('reads one exact registered cross Workspace reference through its original Zone and File owner', async () => {
    localStorage.clear()
    const view = await realNoteView(true, true)
    await view.click('读取引用原文')
    await vi.waitFor(async () => { await act(async () => new Promise(resolve => setTimeout(resolve, 20))); expect(view.rpc).toHaveBeenCalledWith('file.read', { zoneId: 'cross-zone', path: 'target.recall.md', expectedResource: { hostId: 'local', workspaceId: view.other.id, workspacePath: view.other.path } }) })
    await vi.waitFor(async () => { await act(async () => new Promise(resolve => setTimeout(resolve, 20))); expect(view.element.textContent).toContain('准确跨 Workspace 原块') })
    expect(noteText(view.element.querySelector('.mobile-note-reference .mobile-note-body'))).toBe('准确跨 Workspace 原块')
    expect(view.fileRead.mock.calls.map(call => [call[0].id, call[1]])).toEqual([['note-workspace', 'original.recall.md'], ['other-note-workspace', 'target.recall.md']])
  })
})

it('keeps an unknown save when a remapped Zone reads an identical Note in another directory', async () => {
  localStorage.clear()
  const view = await realNoteView()
  await view.click('编辑原笔记'); await view.edit('准确原保存')
  view.failReceipt(); await view.click('保存原笔记')
  await vi.waitFor(() => expect(view.element.textContent).toContain('保存回执未知'))
  await mkdir(join(view.directory, 'other')); await writeFile(join(view.directory, 'other/original.recall.md'), await readFile(join(view.directory, 'original.recall.md')))
  view.remap(join(view.directory, 'other')); await view.click('核对当前原文')
  await vi.waitFor(() => expect(view.element.textContent).toContain('文件位置已改变'))
  expect([...view.element.querySelectorAll('button')].find(value => value.textContent === '保存原笔记')!.disabled).toBe(true)
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find(key => key.startsWith('agentmux-mobile-note-draft:'))!)!).attempt.phase).toBe('unknown')
})
it('reports an exact pre-write mapping refusal as failed while preserving editing and never claiming possible file delivery', async () => {
  localStorage.clear()
  const view = await realNoteView(); await view.click('编辑原笔记'); await view.edit('仍保原草稿')
  await mkdir(join(view.directory, 'other')); await writeFile(join(view.directory, 'other/original.recall.md'), serializeNoteDocument(view.original))
  view.remap(join(view.directory, 'other')); await view.click('保存原笔记')
  await vi.waitFor(() => expect(view.element.textContent).toContain('保存失败'))
  expect(view.fileWrite).not.toHaveBeenCalled()
  expect([...view.element.querySelectorAll('button')].find(value => value.textContent === '保存原笔记')!.disabled).toBe(false)
  expect(view.element.querySelector('[contenteditable=true]')?.textContent).toContain('仍保原草稿')
  expect(view.element.textContent).not.toContain('保存回执未知')
})

it('preserves the previous Note identity’s draft and unknown save when the same file becomes another Note', async () => {
  localStorage.clear()
  const view = await realNoteView(); await view.click('编辑原笔记'); await view.edit('Note A原草稿')
  view.failReceipt(); await view.click('保存原笔记')
  await vi.waitFor(() => expect(view.element.textContent).toContain('保存回执未知'))
  const keyA = Object.keys(localStorage).find(key => key.startsWith('agentmux-mobile-note-draft:'))!, savedA = localStorage.getItem(keyA)
  await writeFile(join(view.directory, 'original.recall.md'), serializeNoteDocument(newNoteDocument('Note B原正文', 'note-B', 'block-B')))
  const replaced = await view.rpc('file.read', view.params)
  await act(async () => view.root.render(<MobileNoteFile rpc={view.rpc as any} params={view.params} read={replaced} />))
  await view.click('编辑原笔记'); await view.edit('Note B的新草稿')
  expect(localStorage.getItem(keyA)).toBe(savedA)
  expect(Object.keys(localStorage).filter(key => key.startsWith('agentmux-mobile-note-draft:'))).toHaveLength(2)
  await act(async () => view.root.render(<MobileNoteFile rpc={view.rpc as any} params={view.params} read={view.originalRead} />))
  expect(view.element.querySelector('[contenteditable=true]')?.textContent).toContain('Note A原草稿')
  expect(view.element.textContent).toContain('原保存回执未确认')
})

it.each([false, true])('preserves the original mapped file’s unknown save across a new reader of an identical Note in another Zone directory (cold=%s)', async cold => {
  localStorage.clear()
  const view = await realNoteView(); await view.click('编辑原笔记'); await view.edit('原目录A保存草稿')
  view.failReceipt(); await view.click('保存原笔记')
  await vi.waitFor(() => expect(view.element.textContent).toContain('保存回执未知'))
  const keyA = Object.keys(localStorage).find(key => key.startsWith('agentmux-mobile-note-draft:'))!, savedA = localStorage.getItem(keyA)
  await mkdir(join(view.directory, 'other')); await writeFile(join(view.directory, 'other/original.recall.md'), await readFile(join(view.directory, 'original.recall.md')))
  view.remap(join(view.directory, 'other'))
  const readB = await view.rpc('file.read', view.params)
  if (cold) await act(async () => view.root.render(null))
  await act(async () => view.root.render(<MobileNoteFile rpc={view.rpc as any} params={view.params} read={readB} />))
  expect(view.element.textContent).not.toContain('原保存回执未确认')
  await view.click('编辑原笔记'); await view.edit('目录B另一草稿')
  await view.click('核对当前原文')
  expect(localStorage.getItem(keyA)).toBe(savedA)
  expect(Object.keys(localStorage).filter(key => key.startsWith('agentmux-mobile-note-draft:'))).toHaveLength(2)
  await act(async () => view.root.render(<MobileNoteFile rpc={view.rpc as any} params={view.params} read={view.originalRead} />))
  expect(view.element.querySelector('[contenteditable=true]')?.textContent).toContain('原目录A保存草稿')
  expect(view.element.textContent).toContain('原保存回执未确认')
})
