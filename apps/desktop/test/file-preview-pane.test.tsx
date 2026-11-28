import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, Profiler, useLayoutEffect, type ReactNode } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// Monaco worker/canvas is a platform boundary; the File router, Editor owner and preview are real.
vi.mock('../src/renderer/src/monaco', () => ({}))
vi.mock('monaco-editor', () => ({}))
vi.mock('@monaco-editor/react', () => ({ default: ({ value, path }: { value: string; path: string }) => <textarea data-monaco-path={path} value={value} readOnly /> }))
import { FilePreviewPane } from '../src/renderer/src/components/FilePreviewPane'
import { FileSurfaceView } from '../src/renderer/src/components/FileSurfaceView'
import { WorkspaceFiles } from '../src/main/workspace-files'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FileObservationRegistry } from '../src/main/file-observation-registry'
import { NoteFileWriter } from '../../host/src/note-file-writer'
import { remoteWorkspaceFiles } from './helpers/remote-workspace-file-fixture'
import { FileReadOwner } from '../../host/src/file-read-owner'
import type { FileReadParams } from '@agentmux/core/files'
import type { SourceFilesInput } from '../src/renderer/src/lib/source-files-workbench'
import { WorkspaceFileSources } from '../src/main/workspace-file-sources'
import { WorkspaceMediaStreams } from '../src/main/workspace-media-streams'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab, documentKey, fileTabId, fileViewPointerKey, initialWorkbenchRegionId, type FileWorkbenchSurface } from '../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout } from '@agentmux/layout'
import { composerConfig } from './helpers/composer-dom-fixture'
import { WorkbenchPresentationContext } from '../src/renderer/src/lib/workbench-presentation'
import { newNoteDocument, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'

const initial = useAppStore.getState()
let root: Root, container: HTMLDivElement
let createUrl: ReturnType<typeof vi.fn>, revokeUrl: ReturnType<typeof vi.fn>
const blobs: Blob[] = []
function surface(path = 'diagram.png', workspaceId = 'workspace'): FileWorkbenchSurface {
  return { regionId: initialWorkbenchRegionId(fileTabId(workspaceId, path)), kind: 'file', path, workspaceId }
}
function seed(path: string, content?: string) {
  const file = surface(path), id = fileTabId(file.workspaceId, path), tab = createWorkbenchTab(id, file)
  useAppStore.setState({ config: composerConfig, activeWorkspaceId: file.workspaceId, mainSurface: 'workbench',
    tabs: { [id]: tab }, layouts: { workspace: createWorkspaceLayout('group', [id]) },
    documents: content === undefined ? {} : { [documentKey(file.workspaceId, path)]: { path, content, revision: 'original' } },
    dirtyDocuments: {}, documentIssues: {}, documentGenerations: {}, savingDocuments: {} })
  return { file, id, key: documentKey(file.workspaceId, path) }
}
function ready(revision = 'image-original') {
  return { status: 'ready' as const, kind: 'image' as const, mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]), revision, byteLength: 3, readCost: { payloadBytes: 3 } }
}
async function render(node: ReactNode) { await act(async () => root.render(node)); await act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => setTimeout(resolve, 0)) }) }
async function click(title: string) {
  const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === title || item.getAttribute('aria-label') === title)
  expect(button).toBeDefined(); await act(async () => button!.click()); await act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => setTimeout(resolve, 0)) })
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  blobs.length = 0
  createUrl = vi.fn((blob: Blob) => { blobs.push(blob); return `blob:fixture-${blobs.length}` })
  revokeUrl = vi.fn()
  vi.stubGlobal('URL', class extends URL { static createObjectURL = createUrl; static revokeObjectURL = revokeUrl })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  vi.spyOn(api.files, 'readPreview').mockResolvedValue(ready())
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove()
  useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

describe('real format preview pane', () => {
  it('reads only when visible, confirms native dimensions on decode, keeps small Fit at 100%, and releases the Blob on hide', async () => {
    const { file } = seed('diagram.png')
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} visible={false} />); expect(api.files.readPreview).not.toHaveBeenCalled()
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} />)
    expect(api.files.readPreview).toHaveBeenCalledExactlyOnceWith('workspace', 'diagram.png', undefined)
    expect(container.querySelector('button[aria-label="Zoom out"]')?.getAttribute('title')).toBe('Zoom out (-)')
    expect(container.querySelector('button[aria-label="Zoom in"]')?.getAttribute('title')).toBe('Zoom in (+)')
    const image = container.querySelector('img')!
    expect(image).not.toBeNull(); expect(container.querySelector('[data-decode-state]')?.getAttribute('data-decode-state')).toBe('loading')
    const viewport = container.querySelector('.image-preview__viewport')!
    Object.defineProperties(viewport, { clientWidth: { value: 800 }, clientHeight: { value: 600 } })
    Object.defineProperties(image, { naturalWidth: { value: 80 }, naturalHeight: { value: 60 } })
    await act(async () => { window.dispatchEvent(new Event('resize')); image.dispatchEvent(new Event('load')) })
    // Happy DOM does not deliver ResizeObserver layout; native geometry is covered by the actual App driver.
    expect(container.querySelector('output')?.textContent).toBe('100%')
    await click('1:1'); expect(container.querySelector('output')?.textContent).toBe('100%')
    expect(container.textContent).toContain('80 × 60 · 3 B'); expect(image.style.width).toBe('80px')
    await click('Zoom in'); expect(container.querySelector('output')?.textContent).toBe('125%'); expect(image.style.width).toBe('100px')
    expect(useAppStore.getState().documents).toEqual({})
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} visible={false} />); expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:fixture-1'); expect(container.querySelector('img')).toBeNull()
  })
  it('discards late bytes across A → B → A and does not re-read for unrelated Session output', async () => {
    const pending: Array<(value: ReturnType<typeof ready>) => void> = []
    vi.mocked(api.files.readPreview).mockImplementation(() => new Promise(resolve => pending.push(resolve)))
    let commits = 0
    const node = (path: string) => <Profiler id="preview" onRender={() => commits++}><FilePreviewPane tabId="test-file-tab" surface={surface(path)} /></Profiler>
    seed('a.png'); await render(node('a.png')); await render(node('b.png')); await render(node('a.png'))
    expect(pending).toHaveLength(3)
    await act(async () => { pending[0]!(ready('old-a')); pending[1]!(ready('old-b')) }); expect(createUrl).not.toHaveBeenCalled()
    await act(async () => pending[2]!(ready('current-a'))); expect(createUrl).toHaveBeenCalledTimes(1)
    const before = commits
    await act(async () => useAppStore.setState({ timelines: { unrelated: { agentSessionId: 'unrelated', revision: 2, items: [] } } }))
    expect(commits).toBe(before); expect(api.files.readPreview).toHaveBeenCalledTimes(3)
  })
  it('never renders the previous image under the next file header, even before passive effects run', async () => {
    const seen: Array<{ path: string; src: string | null }> = []
    function CommitWitness({ path }: { path: string }) {
      useLayoutEffect(() => { seen.push({ path, src: container.querySelector('img')?.getAttribute('src') ?? null }) })
      return <FilePreviewPane tabId="test-file-tab" surface={surface(path)} />
    }
    seed('a.png'); await render(<CommitWitness path="a.png" />); expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:fixture-1')
    await render(<CommitWitness path="b.png" />)
    expect(seen.find(item => item.path === 'b.png')).toEqual({ path: 'b.png', src: null })
  })
  it('keeps both external exits on the saved Source for the previewed file', async () => {
    const { file } = seed('same.png')
    const base = { hostId: 'local', workspaceId: 'original', workspacePath: composerConfig.workspaces[0]!.path }
    const source = { target: { hostId: 'local', expectedRuntimeId: 'original-runtime' },
      resource: { ...base, zoneId: 'original-zone', zonePath: base.workspacePath, path: file.path },
      query: { zoneId: 'original-zone', path: file.path, expectedResource: base } }
    useAppStore.setState(state => ({ sourceFilesInputs: { ...state.sourceFilesInputs,
      readSources: { [fileViewPointerKey('test-file-tab', file.regionId)]: { workspaceId: file.workspaceId, path: file.path, source } }
    } }))
    const open = vi.spyOn(api.files, 'openSystem').mockResolvedValue(undefined)
    const reveal = vi.spyOn(api.files, 'reveal').mockResolvedValue(undefined)
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} />)
    await click('Open file in system application')
    await act(async () => container.querySelector<HTMLButtonElement>('button[title^="Reveal"]')!.click())
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'source', source })
    expect(reveal).toHaveBeenCalledExactlyOnceWith({ kind: 'source', source })
  })
  it('states real read and decoder failures and routes external actions through the existing exact workspace API', async () => {
    const { file } = seed('broken.png')
    const open = vi.spyOn(api.files, 'openSystem').mockResolvedValue(undefined), reveal = vi.spyOn(api.files, 'reveal').mockResolvedValue(undefined)
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} />)
    await act(async () => container.querySelector('img')!.dispatchEvent(new Event('error')))
    expect(container.textContent).toContain('Image could not be decoded'); expect(container.querySelector('[data-decode-state]')?.getAttribute('data-decode-state')).toBe('error')
    await click('Open file in system application'); expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'workspace', workspaceId: 'workspace', path: 'broken.png' })
    const revealButton = container.querySelector<HTMLButtonElement>('button[title^="Reveal"]')!; expect(revealButton).not.toBeNull(); await act(async () => revealButton.click()); expect(reveal).toHaveBeenCalledExactlyOnceWith({ kind: 'workspace', workspaceId: 'workspace', path: 'broken.png' })
    vi.mocked(api.files.readPreview).mockResolvedValue({ status: 'too-large', maxBytes: 16777216, message: 'Preview is limited to 16 MB.' })
    await click('Reload file preview'); expect(container.textContent).toContain('File exceeds the preview budget'); expect(container.textContent).toContain('16 MB'); expect(container.querySelector('img')).toBeNull()
  })
  it.each(['audio', 'video'] as const)('%s plays through one playback lease per visible view, never a bytes snapshot, and releases it when hidden', async kind => {
    const open = vi.spyOn(api.files, 'openMediaStream').mockImplementation(async () => ({ status: 'ready', id: `lease-${kind}`, url: `http://127.0.0.1:1/lease-${kind}/clip`, kind, mimeType: kind === 'audio' ? 'audio/mpeg' : 'video/mp4', byteLength: 55_314_157 }))
    const release = vi.spyOn(api.files, 'releaseMediaStream').mockResolvedValue(undefined)
    const { file } = seed(`clip.${kind === 'audio' ? 'mp3' : 'mp4'}`)
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} visible={false} />)
    expect(open).not.toHaveBeenCalled()
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} />)
    expect(open).toHaveBeenCalledExactlyOnceWith('workspace', file.path)
    expect(api.files.readPreview).not.toHaveBeenCalled(); expect(createUrl).not.toHaveBeenCalled()
    const player = container.querySelector(kind)!
    expect(player).not.toBeNull(); expect(player.getAttribute('src')).toBe(`http://127.0.0.1:1/lease-${kind}/clip`)
    expect(player.hasAttribute('controls')).toBe(false); expect(player.hasAttribute('autoplay')).toBe(false)
    expect(container.querySelector(`[role="group"][aria-label="${kind === 'audio' ? 'Audio' : 'Video'} player: ${file.path}"]`)).not.toBeNull()
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} visible={false} />)
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1); expect(player.hasAttribute('src')).toBe(false)
    expect(release).toHaveBeenCalledExactlyOnceWith(`lease-${kind}`)
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} />)
    expect(open).toHaveBeenCalledTimes(2)
  })
  it('a hidden media File comes back paused where it was, with its volume and speed; another File starts fresh', async () => {
    let issued = 0
    vi.spyOn(api.files, 'openMediaStream').mockImplementation(async () => ({ status: 'ready', id: `lease-${++issued}`, url: `http://127.0.0.1:1/lease-${issued}/clip.mp4`, kind: 'video', mimeType: 'video/mp4', byteLength: 3 }))
    vi.spyOn(api.files, 'releaseMediaStream').mockResolvedValue(undefined)
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const { file } = seed('long.mp4'); seed('other.mp4')
    // Each element reports a 2-hour duration; writes land on the element itself.
    const duration = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'duration')
    Object.defineProperty(HTMLMediaElement.prototype, 'duration', { configurable: true, get: () => 7_200 })
    const at = (element: HTMLMediaElement, time: number) => { let value = time; Object.defineProperty(element, 'currentTime', { configurable: true, get: () => value, set: next => { value = next } }) }
    try {
      await render(<FilePreviewPane tabId="test-file-tab" surface={file} />)
      const first = container.querySelector('video')!
      at(first, 4_800); first.volume = 0.4; first.playbackRate = 1.5
      await render(<FilePreviewPane tabId="test-file-tab" surface={file} visible={false} />)
      await render(<FilePreviewPane tabId="test-file-tab" surface={file} />)
      const again = container.querySelector('video')!
      expect(again).not.toBe(first)
      at(again, 0)
      await act(async () => { again.dispatchEvent(new Event('loadedmetadata')) })
      expect(again.currentTime).toBe(4_800); expect(again.volume).toBe(0.4); expect(again.playbackRate).toBe(1.5)
      expect(play).not.toHaveBeenCalled()
      await render(<FilePreviewPane tabId="test-file-tab" surface={surface('other.mp4')} />)
      const other = container.querySelector('video')!
      at(other, 0)
      await act(async () => { other.dispatchEvent(new Event('loadedmetadata')) })
      expect(other.currentTime).toBe(0); expect(other.volume).toBe(1)
    } finally {
      if (duration) Object.defineProperty(HTMLMediaElement.prototype, 'duration', duration); else delete (HTMLMediaElement.prototype as { duration?: number }).duration
    }
  })
  it('an unrelated store update does not rescan Workspaces for a playing media File', async () => {
    vi.spyOn(api.files, 'openMediaStream').mockResolvedValue({ status: 'ready', id: 'lease-quiet', url: 'http://127.0.0.1:1/lease-quiet/clip.mp4', kind: 'video', mimeType: 'video/mp4', byteLength: 3 })
    vi.spyOn(api.files, 'releaseMediaStream').mockResolvedValue(undefined)
    const { file } = seed('clip.mp4')
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} />)
    const workspaces = useAppStore.getState().config!.workspaces, find = vi.spyOn(workspaces, 'find')
    await act(async () => { for (let index = 0; index < 20; index++) useAppStore.setState({ lastError: `unrelated ${index}` }) })
    expect(find).not.toHaveBeenCalled()
  })
  it('an HLS playlist is source text whose preview plays it through a playback lease', async () => {
    const open = vi.spyOn(api.files, 'openMediaStream').mockResolvedValue({ status: 'ready', id: 'lease-list', url: 'http://127.0.0.1:1/lease-list/live/index.m3u8', kind: 'playlist', mimeType: 'application/vnd.apple.mpegurl', byteLength: 154 })
    vi.spyOn(api.files, 'releaseMediaStream').mockResolvedValue(undefined)
    const { file, id } = seed('live/index.m3u8', '#EXTM3U\n#EXT-X-TARGETDURATION:2\nseg0.ts\n')
    await render(<FileSurfaceView tabId={id} surface={file} />)
    // The preview and its player load lazily; wait for the player, as a person waits for the picture.
    for (let attempt = 0; attempt < 20 && !container.querySelector('video'); attempt++) await render(<FileSurfaceView tabId={id} surface={file} />)
    expect(open).toHaveBeenCalledExactlyOnceWith('workspace', 'live/index.m3u8')
    expect(container.querySelector('video')?.getAttribute('src')).toBe('http://127.0.0.1:1/lease-list/live/index.m3u8')
    await click('Show source')
    expect(container.querySelector('textarea')?.value).toContain('#EXT-X-TARGETDURATION:2')
    expect(container.querySelector('video')).toBeNull()
  })
  it('a playlist with unsaved edits says the saved one plays, and a save plays the new file', async () => {
    let issued = 0
    const open = vi.spyOn(api.files, 'openMediaStream').mockImplementation(async () => ({ status: 'ready', id: `lease-list-${++issued}`, url: `http://127.0.0.1:1/lease-list-${issued}/vod.m3u8`, kind: 'playlist', mimeType: 'application/vnd.apple.mpegurl', byteLength: 40 }))
    const release = vi.spyOn(api.files, 'releaseMediaStream').mockResolvedValue(undefined)
    const { file, id, key } = seed('vod.m3u8', '#EXTM3U\n#EXT-X-TARGETDURATION:2\nseg0.ts\n#EXT-X-ENDLIST\n')
    const settle = async () => { for (let attempt = 0; attempt < 20 && !container.querySelector('video'); attempt++) await render(<FileSurfaceView tabId={id} surface={file} />) }
    await render(<FileSurfaceView tabId={id} surface={file} />); await settle()
    expect(container.textContent).not.toContain('Playing the saved playlist')
    await act(async () => { useAppStore.setState(state => ({ dirtyDocuments: { ...state.dirtyDocuments, [key]: true } })) })
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Playing the saved playlist. Save to play your changes.')
    expect(open).toHaveBeenCalledTimes(1)
    // A save gives the File a new revision: the saved file is what plays now.
    await act(async () => { useAppStore.setState(state => ({ dirtyDocuments: { ...state.dirtyDocuments, [key]: false },
      documents: { ...state.documents, [key]: { ...state.documents[key]!, revision: 'saved-again' } } })) })
    await settle()
    expect(open).toHaveBeenCalledTimes(2)
    expect(release).toHaveBeenCalledWith('lease-list-1')
    expect(container.querySelector('video')?.getAttribute('src')).toBe('http://127.0.0.1:1/lease-list-2/vod.m3u8')
    expect(container.textContent).not.toContain('Playing the saved playlist')
    // An encoder appending to a live list changes the File's revision from outside this view; the player's own
    // reloads read that, and restarting it on every append would stall it at the live edge.
    await act(async () => { useAppStore.setState(state => ({ documents: { ...state.documents, [key]: { ...state.documents[key]!, revision: 'encoder-append' } } })) })
    await settle()
    expect(open).toHaveBeenCalledTimes(2)
    expect(container.querySelector('video')?.getAttribute('src')).toBe('http://127.0.0.1:1/lease-list-2/vod.m3u8')
  })
  it('a lease that arrives after its view was hidden or retargeted is released, never shown', async () => {
    const pending = new Map<string, (value: Awaited<ReturnType<typeof api.files.openMediaStream>>) => void>()
    vi.spyOn(api.files, 'openMediaStream').mockImplementation((_workspace, path) => new Promise(resolve => { pending.set(path, resolve) }))
    const release = vi.spyOn(api.files, 'releaseMediaStream').mockResolvedValue(undefined)
    const answer = (path: string, id: string) => act(async () => { pending.get(path)!({ status: 'ready', id, url: `http://127.0.0.1:1/${id}/${path}`, kind: 'video', mimeType: 'video/mp4', byteLength: 3 }) })
    const { file } = seed('slow.mp4'); seed('next.mp4')
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} />)
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} visible={false} />)
    await answer('slow.mp4', 'late-hidden')
    expect(release).toHaveBeenCalledExactlyOnceWith('late-hidden')
    expect(container.querySelector('video')).toBeNull()
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} />)
    await render(<FilePreviewPane tabId="test-file-tab" surface={surface('next.mp4')} />)
    await answer('slow.mp4', 'late-retargeted'); await answer('next.mp4', 'current')
    await render(<FilePreviewPane tabId="test-file-tab" surface={surface('next.mp4')} />)
    expect(release).toHaveBeenCalledWith('late-retargeted')
    expect(container.querySelector('video')?.getAttribute('src')).toBe('http://127.0.0.1:1/current/next.mp4')
  })
  it('a media file the lease owner cannot open states that reason with Retry, and Retry opens a new lease', async () => {
    const open = vi.spyOn(api.files, 'openMediaStream').mockResolvedValue({ status: 'deleted', message: 'This file no longer exists.' })
    const { file } = seed('gone.mp4')
    await render(<FilePreviewPane tabId="test-file-tab" surface={file} />)
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('File was deleted')
    await click('Retry'); expect(open).toHaveBeenCalledTimes(2)
  })
  it('preview recovery names the remote binary limitation and rechecks the original file', async () => {
    const { file, id, key } = seed('opaque.remote')
    const workspace = { ...composerConfig.workspaces[0]!, hostId: 'remote' }
    useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace] }, documentIssues: {
      [key]: { kind: 'binary', revision: 'original-remote', byteLength: 64 }
    } })
    const read = vi.spyOn(api.files, 'read').mockResolvedValue({ status: 'read', document: { path: file.path, content: 'Recovered original file', revision: 'next-original' } })
    const open = vi.spyOn(api.files, 'openSystem').mockResolvedValue(undefined)
    const reveal = vi.spyOn(api.files, 'reveal').mockResolvedValue(undefined)
    const original = useAppStore.getState().tabs[id]
    await render(<FileSurfaceView tabId={id} surface={file} />)
    expect(container.querySelector('.file-preview-state')?.textContent).toContain('System opening is unavailable for this workspace.')
    expect(container.querySelector('button[aria-label="Open file in system application"]')).toBeNull()
    expect(container.querySelector('button[title^="Reveal"]')).toBeNull()
    await click('Reload file preview')
    await vi.waitFor(() => expect(container.querySelector('textarea')?.value).toBe('Recovered original file'))
    expect(read.mock.calls.map(args => args.slice(0, 2))).toEqual([[workspace.id, file.path]])
    expect(useAppStore.getState().tabs[id]).toBe(original)
    expect(open).not.toHaveBeenCalled(); expect(reveal).not.toHaveBeenCalled()
  })
  it.each([
    { path: 'remote.png', detail: 'Binary preview is unavailable' },
    { path: 'remote.pdf', detail: 'Random-access reading is unavailable' },
    { path: 'remote.mp4', detail: 'Media playback is unavailable' }
  ])('preview recovery uses the real capability failure from the remote file owner for $path', async ({ path, detail }) => {
    const { file, id } = seed(path)
    const workspace = { ...composerConfig.workspaces[0]!, hostId: 'remote' }
    const run = vi.fn(() => { throw new Error('Unexpected remote execution') })
    const owner = new WorkspaceFiles(() => ({ id: workspace.hostId, kind: 'ssh', run }) as unknown as import('@agentmux/core').ExecutionHost)
    const resolveWorkspace = () => workspace
    const sources = new WorkspaceFileSources(owner, resolveWorkspace)
    const streams = new WorkspaceMediaStreams(owner, resolveWorkspace)
    const read = vi.mocked(api.files.readPreview).mockImplementation((_workspace, path, options) => owner.readPreview(workspace, path, options))
    const openSource = vi.spyOn(api.files, 'openSource').mockImplementation((_workspace, path) => sources.open(1, workspace, path))
    const openStream = vi.spyOn(api.files, 'openMediaStream').mockImplementation((_workspace, path) => streams.open(workspace, path))
    const preview = path.endsWith('.pdf') ? openSource : path.endsWith('.mp4') ? openStream : read
    useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace] } })
    try {
      await render(<FileSurfaceView tabId={id} surface={file} />)
      await vi.waitFor(() => expect(container.querySelector('.file-preview-state')?.textContent).toContain(detail))
      expect(container.querySelector('.file-preview-state button')).toBeNull()
      await click('Reload file preview')
      await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(2))
      expect(preview.mock.calls.map(args => args.slice(0, 2))).toEqual([[workspace.id, file.path], [workspace.id, file.path]])
      expect(run).not.toHaveBeenCalled()
    } finally { await Promise.all([streams.dispose(), sources.dispose(), owner.dispose()]) }
  })
  it.each([
    { status: 'directory' },
    { status: 'too-large', maxBytes: 16777216, message: 'Preview is limited to 16 MB.' },
    { status: 'changed', message: 'Original file changed while reading.' }
  ] as const)('preview recovery preserves the same File after $status', async outcome => {
    const { file, id, key } = seed(`same-${outcome.status}.png`)
    vi.mocked(api.files.readPreview).mockResolvedValueOnce(outcome).mockResolvedValue(ready())
    const write = vi.spyOn(api.files, 'write')
    await render(<FileSurfaceView tabId={id} surface={file} />)
    await vi.waitFor(() => expect(container.querySelector('[data-preview-state]')?.getAttribute('data-preview-state')).toBe(outcome.status))
    const retry = container.querySelector<HTMLButtonElement>('.file-preview-state button')
    if (outcome.status === 'changed') {
      expect(retry?.textContent).toBe('Retry')
      await act(async () => retry!.click())
    } else {
      expect(retry).toBeNull()
      await click('Reload file preview')
    }
    await vi.waitFor(() => expect(container.querySelector('img')).not.toBeNull())
    expect(vi.mocked(api.files.readPreview).mock.calls.map(args => args.slice(0, 2))).toEqual([[file.workspaceId, file.path], [file.workspaceId, file.path]])
    expect(useAppStore.getState().tabs[id]?.regions[file.regionId]).toBe(file)
    expect(useAppStore.getState().documents[key]).toBeUndefined()
    expect(write).not.toHaveBeenCalled()
  })
  it('unknown binary has metadata and external actions but no media read or editable model', async () => {
    const { file, id, key } = seed('opaque.bin')
    useAppStore.setState({ documentIssues: { [key]: { kind: 'binary', revision: 'opaque-original', byteLength: 4096 } } })
    await render(<FileSurfaceView tabId={id} surface={file} />)
    expect(container.textContent).toContain('Binary file'); expect(container.textContent).toContain('4 KB')
    expect(container.querySelector('textarea')).toBeNull(); expect(api.files.readPreview).not.toHaveBeenCalled(); expect(useAppStore.getState().documents).toEqual({})
    const tab = useAppStore.getState().tabs[id]
    vi.spyOn(api.files, 'read').mockResolvedValue({ status: 'read', document: { path: file.path, content: 'Now actual UTF-8 text', revision: 'text-now' } })
    await click('Reload file preview'); await render(<FileSurfaceView tabId={id} surface={file} />)
    expect(container.querySelector('textarea')?.value).toBe('Now actual UTF-8 text'); expect(useAppStore.getState().tabs[id]).toBe(tab); expect(useAppStore.getState().documentIssues[key]).toBeUndefined()
  })
  it('Markdown preview reflects the same unsaved document without executing HTML; source returns to the same File/Region projection', async () => {
    const { file, id, key } = seed('README.md', '# Original')
    await render(<FileSurfaceView tabId={id} surface={file} />)
    const modelPath = container.querySelector('textarea')?.dataset.monacoPath
    expect(modelPath).toBeTruthy()
    await act(async () => useAppStore.getState().updateDocument(id, '# Unsaved heading\n\n<script>window.injected = true</script>', file.regionId))
    await click('Preview'); expect(container.querySelector('.file-markdown-preview')?.textContent).toContain('Unsaved heading'); expect(container.querySelector('script')).toBeNull()
    expect(useAppStore.getState().documents[key]?.revision).toBe('original'); expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
    await click('Source'); expect(container.querySelector('textarea')?.value).toContain('Unsaved heading'); expect(container.querySelector('textarea')?.dataset.monacoPath).toBe(modelPath); expect(api.files.readPreview).not.toHaveBeenCalled()
  })
  it('SVG preview consumes current dirty XML, revokes old bytes, and leaves the original revision/save owner intact', async () => {
    const { file, id, key } = seed('drawing.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"></svg>')
    await render(<FileSurfaceView tabId={id} surface={file} />); expect(container.querySelector('img')).not.toBeNull()
    const draft = '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="60"><text>unsaved</text></svg>'
    await act(async () => useAppStore.getState().updateDocument(id, draft, file.regionId))
    expect(await blobs.at(-1)!.text()).toBe(draft); expect(revokeUrl).toHaveBeenCalledWith('blob:fixture-1'); expect(useAppStore.getState().documents[key]?.revision).toBe('original')
    await click('Source'); expect(container.querySelector('textarea')?.value).toBe(draft); expect(useAppStore.getState().dirtyDocuments[key]).toBe(true); expect(api.files.readPreview).not.toHaveBeenCalled()
  })
  it('SVG owner changes never commit the previous Blob under a new file or current draft', async () => {
    const a = seed('a.svg', '<svg><text>A</text></svg>'), b = surface('b.svg')
    useAppStore.setState(state => ({ documents: { ...state.documents, [documentKey('workspace','b.svg')]: { path:'b.svg',content:'<svg><text>B</text></svg>',revision:'b-original' } } }))
    const seen: Array<{ path: string; src: string | null }> = []
    function Witness({ file }: { file: FileWorkbenchSurface }) {
      useLayoutEffect(() => { seen.push({ path:file.path,src:container.querySelector('img')?.getAttribute('src')??null }) })
      return <FileSurfaceView tabId={a.id} surface={file} />
    }
    await render(<Witness file={a.file} />); expect(container.querySelector('img')).not.toBeNull()
    await render(<Witness file={b} />); expect(seen.find(item => item.path === 'b.svg')).toEqual({ path:'b.svg',src:null })
    expect(await blobs.at(-1)!.text()).toBe('<svg><text>B</text></svg>')
    let latestCommit: string | null = 'unset'
    function DraftWitness({ token }: { token: string }) {
      useLayoutEffect(() => { latestCommit = container.querySelector('img')?.getAttribute('src') ?? null }, [token])
      return <FileSurfaceView tabId={a.id} surface={a.file} />
    }
    await render(<DraftWitness token="original" />); expect(container.querySelector('img')).not.toBeNull()
    await act(async () => { useAppStore.getState().updateDocument(a.id, '<svg><text>Current unsaved A</text></svg>', a.file.regionId); root.render(<DraftWitness token="new draft" />) })
    expect(latestCommit).toBeNull(); expect(await blobs.at(-1)!.text()).toBe('<svg><text>Current unsaved A</text></svg>')
  })
  it.each(['svg','md','note.md'] as const)('%s current source preview is bounded while Source and hidden panes do no preview encoding', async extension => {
    const content = '中'.repeat(6 * 1024 * 1024), owner = seed(`large.${extension}`, content)
    const encode = vi.spyOn(TextEncoder.prototype, 'encodeInto')
    await render(<FileSurfaceView tabId={owner.id} surface={owner.file} visible={false} />)
    expect(encode).not.toHaveBeenCalled(); expect(createUrl).not.toHaveBeenCalled()
    await render(<FileSurfaceView tabId={owner.id} surface={owner.file} />)
    if (extension === 'md') { expect(encode).not.toHaveBeenCalled(); await click('Preview') }
    expect(container.querySelector('.file-preview-state strong')?.textContent).toBe('Source exceeds the preview budget'); expect(createUrl).not.toHaveBeenCalled(); expect(container.querySelector('.file-markdown-preview')).toBeNull()
    expect(encode).toHaveBeenCalledTimes(1); expect(encode.mock.calls[0]![1].byteLength).toBe(16 * 1024 * 1024 + 1)
    await click('Source'); expect(container.querySelector('textarea')?.value).toBe(content); expect(encode).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.note-block-content')).toBeNull()
    expect(useAppStore.getState().documents[owner.key]?.revision).toBe('original')
    if (extension === 'note.md') {
      await render(<FileSurfaceView tabId={owner.id} surface={owner.file} visible={false} />)
      const smaller = serializeNoteDocument(newNoteDocument('Small original Note', 'original-note', 'original-block'))
      await act(async () => useAppStore.setState(state => ({ documents: { ...state.documents, [owner.key]: { ...state.documents[owner.key]!, content: smaller } } })))
      expect(encode).toHaveBeenCalledTimes(1); expect(container.querySelector('.note-block-content')).toBeNull()
      await render(<FileSurfaceView tabId={owner.id} surface={owner.file} />)
      expect(encode).toHaveBeenCalledTimes(1); expect(container.querySelector('.note-block-content')).toBeNull()
      await click('Preview')
      await vi.waitFor(async () => { await act(async () => {}); expect(container.querySelector('.note-block-content')?.textContent).toBe('Small original Note') })
      expect(useAppStore.getState().documents[owner.key]?.revision).toBe('original')
    }
  })

})

it.each(['report.html', 'report.HTM'])('previews the current %s draft in its original FileRegion without saving or creating a Browser', async path => {
  const { file, id, key } = seed(path, '<h1>Saved original</h1>')
  // Chromium and the HTTP owner verify actual page loading; this controlled URL avoids fake network IO.
  const open = vi.spyOn(api.files, 'openHtmlPreview').mockResolvedValue({ id: 'html-current', url: 'about:blank#html-current' })
  const release = vi.spyOn(api.files, 'releaseHtmlPreview').mockResolvedValue(undefined)
  const write = vi.spyOn(api.files, 'write'), browser = vi.spyOn(useAppStore.getState(), 'createBrowser')
  await render(<FileSurfaceView tabId={id} surface={file} />)
  const content = '<h1>Current unsaved draft</h1><script>document.body.dataset.ready="yes"</script>'
  await act(async () => useAppStore.getState().updateDocument(id, content, file.regionId))
  const before = useAppStore.getState(), original = before.documents[key]
  await click('Preview current content')
  expect(open).toHaveBeenCalledExactlyOnceWith('workspace', path, content)
  const frame = container.querySelector('iframe')!
  expect(frame).not.toBeNull(); expect(frame.src).toBe('about:blank#html-current')
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts'); expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer')
  expect(container.querySelector('textarea')).toBeNull()
  expect(write).not.toHaveBeenCalled(); expect(browser).not.toHaveBeenCalled()
  expect(useAppStore.getState().documents[key]).toBe(original)
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
  await click('Show source')
  expect(container.querySelector('iframe')).toBeNull(); expect(container.querySelector('textarea')?.value).toBe(content)
  expect(release).toHaveBeenCalledExactlyOnceWith('html-current')
  await click('Preview current content'); await render(<FileSurfaceView tabId={id} surface={file} visible={false} />)
  expect(container.querySelector('iframe')).toBeNull(); expect(release).toHaveBeenCalledTimes(2)
})

it('[icon-role] current-draft preview themes independently from Reveal and keeps the original FileRegion', async () => {
  const { GRAPHITE_THEME, mountThemeRuntime, previewTheme } = await import('@agentmux/client-ui/theme')
  const { semanticIconHref } = await import('@agentmux/client-ui/icons')
  const releaseTheme = mountThemeRuntime(window)
  try {
    const { file, id, key } = seed('role-preview.html', '<h1>Saved original</h1>')
    const open = vi.spyOn(api.files, 'openHtmlPreview').mockResolvedValue({ id: 'role-preview', url: 'about:blank#role-preview' })
    vi.spyOn(api.files, 'releaseHtmlPreview').mockResolvedValue(undefined)
    const write = vi.spyOn(api.files, 'write'), browser = vi.spyOn(useAppStore.getState(), 'createBrowser')
    await render(<FileSurfaceView tabId={id} surface={file} />)
    const content = '<h1>Original unsaved role preview</h1>'
    await act(async () => useAppStore.getState().updateDocument(id, content, file.regionId))
    const button = container.querySelector<HTMLButtonElement>('[aria-label="Preview current content"]')!
    const href = semanticIconHref('action.preview'), symbol = () => document.getElementById(href.slice(1))!
    expect(button, 'actual FileSurfaceView → EditorPane preview control').not.toBeNull()
    expect(button.querySelector('use')?.getAttribute('href')).toBe(href)
    expect(button.querySelector('[data-icon-animation]')).toBeNull()
    const original = symbol().innerHTML, before = useAppStore.getState(), originalDocument = before.documents[key]
    const custom = structuredClone(GRAPHITE_THEME); custom.id = 'custom.file-preview-role'; custom.name = 'Current draft preview role'
    custom.icons = { 'action.reveal': { kind: 'glyph', glyph: 'gem' } }
    await act(async () => { expect(previewTheme(custom).applied).toBe(true) })
    expect(symbol().innerHTML).toBe(original)
    custom.icons = { 'action.preview': { kind: 'glyph', glyph: 'gem' } }
    await act(async () => { expect(previewTheme(custom).applied).toBe(true) })
    expect(symbol().innerHTML).not.toBe(original)
    custom.icons = { 'action.preview': { kind: 'paths', paths: [{ d: 'M4 4H20V20H4Z' }] } }
    await act(async () => { expect(previewTheme(custom).applied).toBe(true) })
    expect(symbol().querySelector('path')?.getAttribute('d')).toBe('M4 4H20V20H4Z')
    await click('Preview current content')
    expect(open).toHaveBeenCalledExactlyOnceWith('workspace', file.path, content)
    expect(container.querySelector('iframe')).not.toBeNull(); expect(write).not.toHaveBeenCalled(); expect(browser).not.toHaveBeenCalled()
    expect(useAppStore.getState().documents[key]).toBe(originalDocument)
    expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
    await click('Show source'); expect(container.querySelector('textarea')?.value).toBe(content)
    expect(container.querySelector('[aria-label="Preview current content"] use')?.getAttribute('href')).toBe(href)
    await act(async () => { expect(previewTheme(GRAPHITE_THEME).applied).toBe(true) })
    expect(symbol().innerHTML).toBe(original); expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
  } finally { releaseTheme() }
})

it('keeps HTML source available after preview failure and retries the current buffer', async () => {
  const { file, id, key } = seed('report.html', '<h1>Recoverable original</h1>')
  const open = vi.spyOn(api.files, 'openHtmlPreview').mockRejectedValueOnce(new Error("Error invoking remote method 'files:openHtmlPreview': Error: Preview listener unavailable"))
    .mockResolvedValue({ id: 'recovered', url: 'about:blank#recovered' })
  vi.spyOn(api.files, 'releaseHtmlPreview').mockResolvedValue(undefined)
  await render(<FileSurfaceView tabId={id} surface={file} />); await click('Preview current content')
  expect(container.textContent).toContain('Preview listener unavailable')
  expect(container.textContent).not.toContain('files:openHtmlPreview')
  expect(container.textContent).not.toContain('Error invoking remote method')
  expect(container.querySelector('[aria-label="Show source"]')).not.toBeNull()
  await click('Retry preview')
  expect(open).toHaveBeenCalledTimes(2); expect(container.querySelector('iframe')).not.toBeNull()
  await click('Show source'); expect(container.querySelector('textarea')?.value).toBe('<h1>Recoverable original</h1>')
  expect(useAppStore.getState().documents[key]?.revision).toBe('original')
})

it('releases a late HTML response after hiding and never displays a replaced workspace resource', async () => {
  const { file, id } = seed('report.html', '<h1>Original resource</h1>')
  const pending: Array<(value: { id: string; url: string }) => void> = []
  const open = vi.spyOn(api.files, 'openHtmlPreview').mockImplementation(() => new Promise(resolve => pending.push(resolve)))
  const release = vi.spyOn(api.files, 'releaseHtmlPreview').mockResolvedValue(undefined)
  await render(<FileSurfaceView tabId={id} surface={file} />); await click('Preview current content')
  await render(<FileSurfaceView tabId={id} surface={file} visible={false} />)
  await act(async () => pending[0]!({ id: 'late-hidden', url: 'about:blank#late' }))
  expect(container.querySelector('iframe')).toBeNull(); expect(release).toHaveBeenCalledWith('late-hidden')
  await render(<FileSurfaceView tabId={id} surface={file} />)
  const config = useAppStore.getState().config!
  await act(async () => {
    useAppStore.setState({ config: { ...config, workspaces: config.workspaces.map(item => item.id === 'workspace' ? { ...item, path: _hygiene_fixturePath("other-root") } : item) } })
    useAppStore.setState({ config })
  })
  expect(open).toHaveBeenCalledTimes(3)
  await act(async () => pending[1]!({ id: 'stale-resource', url: 'about:blank#stale' }))
  expect(container.querySelector('iframe')).toBeNull(); expect(release).toHaveBeenCalledWith('stale-resource')
  await act(async () => pending[2]!({ id: 'current-resource', url: 'about:blank#current' }))
  expect(container.querySelector('iframe')?.src).toBe('about:blank#current')
})

async function options() {
  const trigger = container.querySelector<HTMLElement>('[aria-label="File options"]')!
  expect(trigger).not.toBeNull()
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key:'ArrowDown',bubbles:true })) })
  expect(document.querySelector('[role="menu"]')).not.toBeNull()
}
async function chooseOption(label: string) {
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"],[role="menuitemcheckbox"]')].find(element => element.textContent?.includes(label))
  expect(item).toBeDefined()
  await act(async () => { item!.focus(); item!.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})) })
  await act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => setTimeout(resolve, 0)) })
}
it('keeps Wrap and Diff reachable by original keyboard menu without changing the File body or layout', async () => {
  const {file,id,key} = seed('compact.ts','const original = 1')
  await render(<FileSurfaceView tabId={id} surface={file} />)
  const before=useAppStore.getState(), original=before.documents[key]
  await options(); await chooseOption('Word wrap')
  expect(useAppStore.getState().editorWordWrap).toBe(!before.editorWordWrap)
  await chooseOption('Diff against HEAD')
  expect(useAppStore.getState().editorRegionModes[file.regionId]).toBe('diff')
  expect(container.textContent).toContain('Could not load diff')
  expect(container.textContent).toContain('Git is unavailable in this build.')
  await chooseOption('Diff against HEAD')
  expect(useAppStore.getState().editorRegionModes[file.regionId]).toBe('edit')
  expect(container.querySelector('textarea')?.value).toBe('const original = 1')
  expect(useAppStore.getState().documents[key]).toBe(original)
  expect(useAppStore.getState().tabs).toBe(before.tabs);expect(useAppStore.getState().layouts).toBe(before.layouts)
})
it('keeps the original exact Save and conflict Reload owners accessible in compact header and keyboard overflow', async () => {
  const {file,id,key}=seed('draft.ts','saved body'),write=vi.spyOn(api.files,'write').mockResolvedValue({status:'written',revision:'saved-current'})
  await render(<FileSurfaceView tabId={id} surface={file} />)
  await act(async()=>useAppStore.getState().updateDocument(id,'explicit unsaved draft',file.regionId))
  await click('Save file')
  expect(write).toHaveBeenCalledExactlyOnceWith('workspace',{path:'draft.ts',content:'explicit unsaved draft',expectedRevision:'original'})
  expect(useAppStore.getState().documents[key]?.content).toBe('explicit unsaved draft')
  expect(useAppStore.getState().documents[key]?.revision).toBe('saved-current')
  await act(async()=>useAppStore.setState({documentIssues:{[key]:{kind:'changed',observed:{path:file.path,content:'accepted external',revision:'external'}}}}))
  expect(container.querySelector('[aria-label="Overwrite file with this draft"]')).not.toBeNull()
  const read=vi.spyOn(api.files,'read').mockResolvedValue({status:'read',document:{path:'draft.ts',content:'accepted external',revision:'external'}})
  await options();await chooseOption('Reload from disk')
  expect(read).not.toHaveBeenCalled()
  expect(container.querySelector('textarea')?.value).toBe('accepted external')
  expect(useAppStore.getState().documents[key]).toEqual({ path: 'draft.ts', content: 'accepted external', revision: 'external' })
  expect(useAppStore.getState().documentIssues[key]).toBeUndefined()
})
it('uses the original HTML saved-preview action from keyboard overflow while preserving the unsaved original File', async () => {
  const {file,id,key}=seed('page.html','<h1>saved</h1>')
  const create=vi.spyOn(useAppStore.getState(),'createBrowser').mockResolvedValue(undefined)
  await render(<WorkbenchPresentationContext.Provider value={{ active: true, retainedRegionId: null,
    reference: { displayWorkspaceId: 'workspace', groupId: 'group', tabId: id, regionId: file.regionId } }}>
    <FileSurfaceView tabId={id} surface={file} />
  </WorkbenchPresentationContext.Provider>)
  await act(async()=>useAppStore.getState().updateDocument(id,'<h1>unsaved source</h1>',file.regionId))
  const before=useAppStore.getState().documents[key]
  await options(); await chooseOption('Preview saved file')
  expect(create).toHaveBeenCalledExactlyOnceWith('group',undefined,_hygiene_fixturePath("repo/page.html"),undefined,'workspace','workspace')
  expect(useAppStore.getState().documents[key]).toBe(before)
  expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
})

it('the original Editor checks an unconfirmed save instead of retrying and keeps later input dirty', async () => {
  const { file, id, key } = seed('preferences.txt', 'original text')
  const write = vi.spyOn(api.files, 'write').mockResolvedValue({ status: 'unknown', code: 'RECEIPT_LOST', message: 'receipt missing' })
  let finish!: (result: import('../src/shared/contracts').WorkspaceFileReadResult) => void
  const read = vi.spyOn(api.files, 'read').mockImplementation(() => new Promise(resolve => { finish = resolve }))
  await render(<FileSurfaceView tabId={id} surface={file} />)
  await act(async () => useAppStore.getState().updateDocument(id, 'corrected original knowledge', file.regionId))
  await click('Save file')
  expect(container.querySelector('[data-file-state="write-unknown"]')).not.toBeNull()
  expect(container.textContent).toContain('Save outcome is not confirmed')
  expect(container.querySelector('[aria-label="Save file"]')).toBeNull()
  const originalModel = container.querySelector('textarea')!.getAttribute('data-monaco-path')
  await click('Check saved file')
  expect(read).toHaveBeenCalledExactlyOnceWith('workspace', 'preferences.txt')
  expect(container.textContent).toContain('Checking…')
  await act(async () => useAppStore.getState().updateDocument(id, 'later unsubmitted correction', file.regionId))
  await act(async () => finish({ status: 'read', document: { path: 'preferences.txt', content: 'corrected original knowledge', revision: 'read-back' } }))
  expect(write).toHaveBeenCalledTimes(1)
  expect(container.querySelector('textarea')?.value).toBe('later unsubmitted correction')
  expect(container.querySelector('textarea')!.getAttribute('data-monaco-path')).toBe(originalModel)
  expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
  expect(useAppStore.getState().documents[key]?.revision).toBe('read-back')
  expect(container.querySelector('[aria-label="Save file"]')).not.toBeNull()
})

it('rejects bytes and releases URLs across a same-ID root/Host replacement, including a batched A → B → A', async () => {
  const { file } = seed('diagram.png')
  const configA = useAppStore.getState().config!
  const configB = { ...configA, workspaces: configA.workspaces.map(workspace => workspace.id === 'workspace' ? { ...workspace, path: _hygiene_fixturePath("different-root"), hostId: 'remote-host' } : workspace) }
  const pending: Array<(value: ReturnType<typeof ready>) => void> = []
  vi.mocked(api.files.readPreview).mockImplementation(() => new Promise(resolve => pending.push(resolve)))
  await render(<FilePreviewPane tabId="test-file-tab" surface={file} />)
  await act(async () => { useAppStore.setState({ config: configB }); useAppStore.setState({ config: configA }) })
  expect(pending).toHaveLength(2)
  await act(async () => pending[0]!(ready('stale-original-root')))
  expect(createUrl).not.toHaveBeenCalled(); expect(container.querySelector('img')).toBeNull()
  await act(async () => pending[1]!(ready('current-root')))
  expect(createUrl).toHaveBeenCalledTimes(1)
  await act(async () => useAppStore.setState({ config: configB }))
  expect(container.querySelector('img')).toBeNull(); expect(revokeUrl).toHaveBeenCalledTimes(1)
  await act(async () => pending[2]!(ready('new-host-root')))
  expect(createUrl).toHaveBeenCalledTimes(2)
})

it.each(['json', 'jsonc', 'csv', 'tsv'] as const)('%s reader uses the current original draft and keeps Source, revision and durable identity', async extension => {
  const original = extension.startsWith('json') ? '{"title":"saved"}' : `title${extension === 'tsv' ? '\t' : ','}value\nsaved,001`
  const { file, id, key } = seed(`data.${extension}`, original)
  await render(<FileSurfaceView tabId={id} surface={file} />)
  expect(container.querySelector('textarea')?.value).toBe(original)
  const before = useAppStore.getState()
  const draft = extension.startsWith('json') ? '{"title":"current unsaved draft","integer":9007199254740993}' : `title${extension === 'tsv' ? '\t' : ','}value\ncurrent unsaved draft${extension === 'tsv' ? '\t' : ','}001`
  await act(async () => useAppStore.getState().updateDocument(id, draft, file.regionId))
  await click('Preview')
  expect(container.querySelector('.file-data-preview')).not.toBeNull()
  expect(container.textContent).toContain('current unsaved draft')
  if (extension.startsWith('json')) expect(container.textContent).toContain('9007199254740993')
  expect(api.files.readPreview).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  await click('Source')
  expect(container.querySelector('textarea')?.value).toBe(draft)
  expect(useAppStore.getState().documents[key]?.revision).toBe('original')
  expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
})

it('reads Markdown images only near the viewport, releases them offscreen, and reserves their decoded height', async () => {
  seed('notes.md')
  const observers: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = []
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) { observers.push(callback) }
    observe() {} disconnect() {}
  })
  const { WorkspaceImage } = await import('../src/renderer/src/components/WorkspaceImage')
  await render(<WorkspaceImage workspaceId="workspace" path="diagram.png" alt="Diagram" openFile={() => {}} />)
  expect(api.files.readPreview).not.toHaveBeenCalled()
  expect(observers).toHaveLength(1)
  await act(async () => observers[0]!([{ isIntersecting: true }]))
  expect(api.files.readPreview).toHaveBeenCalledExactlyOnceWith('workspace', 'diagram.png', undefined)
  const image = container.querySelector('img')!
  expect(image).not.toBeNull()
  vi.spyOn(image, 'getBoundingClientRect').mockReturnValue({ height: 320 } as DOMRect)
  await act(async () => image.dispatchEvent(new Event('load')))
  expect(container.querySelector<HTMLElement>('.file-markdown-image')?.style.minHeight).toBe('320px')
  await act(async () => observers[0]!([{ isIntersecting: false }]))
  expect(container.querySelector('img')).toBeNull(); expect(revokeUrl).toHaveBeenCalledTimes(1)
  expect(container.querySelector<HTMLElement>('.file-markdown-image')?.style.minHeight).toBe('320px')
  await act(async () => observers[0]!([{ isIntersecting: true }]))
  expect(api.files.readPreview).toHaveBeenCalledTimes(2)
})

it('keeps media readiness when a cached native load arrives before passive effects', async () => {
  const { file } = seed('tone.wav')
  vi.spyOn(api.files, 'openMediaStream').mockResolvedValue({ status: 'ready', id: 'lease-tone', url: 'http://127.0.0.1:1/lease-tone/tone.wav', kind: 'audio', mimeType: 'audio/wav', byteLength: 3 })
  let delivered = false
  await render(<Profiler id="cached-media" onRender={() => {
    const player = container.querySelector('audio')
    if (!player || delivered) return
    delivered = true
    Object.defineProperty(player, 'duration', { value: 2 })
    player.dispatchEvent(new Event('loadedmetadata'))
    player.dispatchEvent(new Event('loadeddata'))
  }}><FilePreviewPane tabId="test-file-tab" surface={file} /></Profiler>)
  expect(delivered).toBe(true)
  expect(container.querySelector('[data-decode-state]')?.getAttribute('data-decode-state')).toBe('ready')
  expect(container.textContent).toContain('0:02 · 3 B')
})

describe('remote original file', () => {
  async function attachRemote(path: string) {
    const seeded = seed(path)
    const remote = await remoteWorkspaceFiles(seeded.file.workspaceId)
    const { workspace, files } = remote
    const observations = new FileObservationRegistry()
    const writer = new NoteFileWriter(files)
    const observe = vi.spyOn(api.files, 'observe').mockImplementation((id, path, reportUnsupported) => {
      expect(id).toBe(workspace.id)
      return observations.observe(id + '\0' + path, async () => files.observe(workspace, path, () => {}), reportUnsupported)
    })
    vi.spyOn(api.files, 'unobserve').mockImplementation((id, path) => observations.unobserve(id + '\0' + path))
    const read = vi.spyOn(api.files, 'read').mockImplementation((id, path) => {
      expect(id).toBe(workspace.id)
      return writer.read(workspace, path)
    })
    const write = vi.spyOn(api.files, 'write')
    const openSystem = vi.spyOn(api.files, 'openSystem'), reveal = vi.spyOn(api.files, 'reveal')
    useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace] } })
    return { ...seeded, ...remote, observe, read, write, openSystem, reveal, dispose: async () => {
      await observations.dispose()
      await remote.cleanup()
    } }
  }

  it.each(['same-id', 'same-label', 'local'] as const)('retains the restored SSH file before reading or saving through a %s replacement', async replacement => {
    const f = await attachRemote('restored.txt')
    try {
      const host = { id: f.workspace.hostId, kind: 'ssh' as const, label: 'SSH folder', hostname: 'original-fixture' }
      const original = { ...composerConfig, hosts: [...composerConfig.hosts, host], workspaces: [f.workspace] }
      const other = { ...host, id: replacement === 'same-id' ? host.id : 'other-ssh', hostname: 'replacement-fixture' }
      const changed = { ...original, hosts: [...composerConfig.hosts, other],
        workspaces: [{ ...f.workspace, hostId: replacement === 'local' ? 'local' : other.id }] }
      const target = { host, workspacePath: f.workspace.path }
      const surface = { ...f.file }
      await writeFile(join(f.workspace.path, f.file.path), 'original body')
      useAppStore.setState({ config: changed, sshFileTargets: { [f.key]: target } })
      await render(<FileSurfaceView tabId={f.id} surface={surface} />)
      expect(container.textContent).toContain('The original SSH connection changed')
      expect(f.observe).not.toHaveBeenCalled()
      expect(f.read).not.toHaveBeenCalled()
      await click(' Retry')
      expect(f.read).not.toHaveBeenCalled()
      await act(async () => useAppStore.setState(state => ({
        documents: { ...state.documents, [f.key]: { path: surface.path, content: 'Retained draft', revision: 'original' } },
        dirtyDocuments: { ...state.dirtyDocuments, [f.key]: true }
      })))
      await click('Check original file')
      await act(async () => { await useAppStore.getState().saveDocument(f.id, surface.regionId) })
      expect(f.read).not.toHaveBeenCalled()
      expect(f.write).not.toHaveBeenCalled()
      expect(useAppStore.getState().documents[f.key]?.content).toBe('Retained draft')
      await act(async () => useAppStore.setState({ config: original }))
      await click('Check original file')
      await vi.waitFor(() => expect(f.read).toHaveBeenCalledExactlyOnceWith(f.workspace.id, surface.path, target))
      expect(useAppStore.getState().documents[f.key]?.content).toBe('Retained draft')
    } finally { await f.dispose() }
  })

  it('waits for explicit reading of the current connection when an older clean file has no saved SSH target', async () => {
    const f = await attachRemote('older.txt')
    try {
      const host = { id: f.workspace.hostId, kind: 'ssh' as const, label: 'Original SSH', hostname: 'original-fixture' }
      useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, host], workspaces: [f.workspace] } })
      await writeFile(join(f.workspace.path, f.file.path), 'Original saved text')
      await render(<FileSurfaceView tabId={f.id} surface={f.file} />)
      expect(container.textContent).toContain('no saved record of its original SSH connection')
      expect(f.read).not.toHaveBeenCalled()
      await click(' Read current connection')
      expect(f.read).toHaveBeenCalledExactlyOnceWith(f.workspace.id, f.file.path, { host, workspacePath: f.workspace.path })
      await vi.waitFor(() => expect(useAppStore.getState().sshFileTargets[f.key]?.host).toEqual(host))
      const persisted = useAppStore.persist.getOptions().partialize?.(useAppStore.getState())
      expect(persisted?.sshFileTargets?.[f.key]).toEqual({ host, workspacePath: f.workspace.path })
      expect(persisted?.documents?.[f.key]).toBeUndefined()
      expect(f.write).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('opens editable SSH text after the original observation response, with the original line and manual check', async () => {
    const f = await attachRemote('original.txt')
    try {
      const content = 'Original SSH text\nSecond line 字\n'
      await writeFile(join(f.workspace.path, f.file.path), content)
      const location = { line: 2, column: 3 }
      await act(async () => { await useAppStore.getState().openFile(f.file.path, 'group', location, f.workspace.id) })
      expect(f.observe).toHaveBeenCalledExactlyOnceWith(f.workspace.id, f.file.path, true)
      expect(f.observe.mock.invocationCallOrder[0]).toBeLessThan(f.read.mock.invocationCallOrder[0]!)
      expect(useAppStore.getState().documents[f.key]?.content).toBe(content)
      expect(useAppStore.getState().documentRevealTargets[f.key]).toEqual(location)
      const originalRegion = useAppStore.getState().tabs[f.id]!.regions[f.file.regionId]
      await render(<FileSurfaceView tabId={f.id} surface={f.file} />)
      expect(container.querySelector('textarea')?.value).toBe(content)
      expect(container.textContent).toContain('External file changes are not watched on this Host.')
      const updated = 'Same original path after a change\n'
      await writeFile(join(f.workspace.path, f.file.path), updated)
      await click('Check original file')
      await act(async () => vi.waitFor(() => expect(useAppStore.getState().documents[f.key]?.content).toBe(updated)))
      expect(container.querySelector('textarea')?.value).toBe(updated)
      expect(f.read.mock.calls).toEqual([[f.workspace.id, f.file.path], [f.workspace.id, f.file.path]])
      expect(useAppStore.getState().tabs[f.id]!.regions[f.file.regionId]).toBe(originalRegion)
      expect(f.openSystem).not.toHaveBeenCalled(); expect(f.reveal).not.toHaveBeenCalled(); expect(f.write).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('opens and rechecks distinct trailing-space, carriage return, and newline files without substituting a neighbor', async () => {
    const f = await attachRemote('report.txt ')
    try {
      const samples = [
        ['report.txt', 'Neighbor text', undefined, undefined],
        [' report.txt', 'Leading-space text', '␠', 'space'],
        ['report.txt ', 'Trailing-space text', '␠', 'space'],
        ['report.txt\r', 'Carriage-return text', '␍', 'carriage return'],
        ['report.txt\n', 'Newline text', '␊', 'line feed'],
        ['report.txt\t', 'Tab text', '␉', 'tab'],
        ['report.txt␠', 'Actual symbol', undefined, undefined]
      ] as const
      for (const [name, body] of samples) await writeFile(join(f.workspace.path, name), body)
      for (const [name, body, symbol, spoken] of samples) {
        await act(async () => { await useAppStore.getState().openFile(name, 'group', undefined, f.workspace.id) })
        const surfaceId = fileTabId(f.workspace.id, name)
        const original = useAppStore.getState().tabs[surfaceId]!.regions[initialWorkbenchRegionId(surfaceId)] as FileWorkbenchSurface
        expect(original.path).toBe(name)
        await render(<FileSurfaceView tabId={surfaceId} surface={original} />)
        expect(container.querySelector('textarea')?.value).toBe(body)
        const fileName = container.querySelector('.file-path-label')!
        expect(fileName.getAttribute('title')).toBe(name)
        expect(fileName.querySelector('.file-name-text__mark [aria-hidden]')?.textContent).toBe(symbol)
        expect(fileName.querySelector('.file-name-text__spoken')?.textContent?.trim()).toBe(spoken)
        expect(useAppStore.getState().documents[documentKey(f.workspace.id, name)]?.revision).toBe('sha256:' + createHash('sha256').update(body).digest('hex'))
      }
      expect(f.write).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('retains the original draft when a different SSH connection reuses its Host id and Workspace path', async () => {
    const f = await attachRemote('original.txt')
    try {
      const originalHost = { id: f.workspace.hostId, kind: 'ssh' as const, label: 'Original SSH', hostname: 'original-fixture' }
      useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, originalHost], workspaces: [f.workspace] } })
      await writeFile(join(f.workspace.path, f.file.path), 'Original route saved text')
      await act(async () => { await useAppStore.getState().openFile(f.file.path, 'group', undefined, f.workspace.id) })
      await render(<FileSurfaceView tabId={f.id} surface={f.file} />)
      await act(async () => useAppStore.getState().updateDocument(f.id, 'Original unsaved draft', f.file.regionId))
      const originalRead = f.read.mock.calls.length
      const originalRegion = useAppStore.getState().tabs[f.id]!.regions[f.file.regionId]
      f.read.mockResolvedValue({ status: 'read', document: { path: f.file.path, content: 'Other route text', revision: 'different-route' } })
      await act(async () => useAppStore.setState(state => ({ config: { ...state.config!,
        hosts: [...composerConfig.hosts, { ...originalHost, hostname: 'different-fixture' }] } })))
      await click('Check original file')
      expect(f.read).toHaveBeenCalledTimes(originalRead)
      expect(useAppStore.getState().documents[f.key]?.content).toBe('Original unsaved draft')
      expect(useAppStore.getState().documentIssues[f.key]).toMatchObject({ kind: 'read-error', code: 'WORKSPACE_FILE_HOST_CHANGED' })
      expect(useAppStore.getState().tabs[f.id]!.regions[f.file.regionId]).toBe(originalRegion)
      expect(f.write).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('keeps a binary read target after its Reload loses the original SSH connection', async () => {
    const f = await attachRemote('opaque.unknown')
    try {
      const originalHost = { id: f.workspace.hostId, kind: 'ssh' as const, label: 'Original SSH', hostname: 'original-fixture' }
      useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, originalHost], workspaces: [f.workspace] } })
      await writeFile(join(f.workspace.path, f.file.path), Buffer.from([0, 255, 128]))
      await act(async () => { await useAppStore.getState().openFile(f.file.path, 'group', undefined, f.workspace.id) })
      const originalRegion = useAppStore.getState().tabs[f.id]!.regions[f.file.regionId]
      expect(useAppStore.getState().documentIssues[f.key]?.kind).toBe('binary')
      await render(<FileSurfaceView tabId={f.id} surface={f.file} />)
      let reply!: (result: Awaited<ReturnType<typeof api.files.read>>) => void
      f.read.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
      await click('Reload file preview')
      expect(f.read).toHaveBeenCalledTimes(2)
      await act(async () => {
        useAppStore.setState(state => ({ config: { ...state.config!,
          hosts: [...composerConfig.hosts, { ...originalHost, hostname: 'different-fixture' }] } }))
        reply({ status: 'read', document: { path: f.file.path, content: 'Late result', revision: 'late' } })
      })
      expect(useAppStore.getState().documentIssues[f.key]).toMatchObject({ kind: 'read-error', code: 'WORKSPACE_FILE_HOST_CHANGED',
        sshTarget: { host: originalHost, workspacePath: f.workspace.path } })
      await click(' Retry')
      expect(f.read).toHaveBeenCalledTimes(2)
      expect(useAppStore.getState().documents[f.key]).toBeUndefined()
      expect(useAppStore.getState().tabs[f.id]!.regions[f.file.regionId]).toBe(originalRegion)
      expect(f.write).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('retains the named Source mapping and never reads a same-name Main file', async () => {
    const f = await attachRemote('selected.txt')
    const source = await remoteWorkspaceFiles('source-workspace')
    try {
      await writeFile(join(f.workspace.path, f.file.path), 'Wrong Main alias')
      await writeFile(join(source.workspace.path, f.file.path), 'Original named Source')
      const zone = { zoneId: 'named-zone', kind: 'temporary' as const, workspaceId: source.workspace.id,
        hostId: source.workspace.hostId, directoryPath: source.workspace.path }
      const owner = new FileReadOwner({ catalog: async () => ({ zones: [zone], bindings: [] } as never),
        files: source.files, workspace: id => id === source.workspace.id ? source.workspace : undefined })
      const selection: SourceFilesInput = {
        workspace: f.workspace,
        target: { hostId: 'named-carrier', expectedRuntimeId: 'named-runtime' },
        selection: { kind: 'directory', path: source.workspace.path },
        locator: {
          mount: { hostId: 'named-carrier', reference: { runtimeId: 'named-runtime', spaceId: 'named-space' },
            zoneId: zone.zoneId, workspaceId: source.workspace.id },
          resource: { hostId: source.workspace.hostId, workspaceId: source.workspace.id, workspacePath: source.workspace.path,
            zoneId: zone.zoneId, zonePath: source.workspace.path, path: '.' }
        }
      }
      const call = vi.spyOn(api.sourceFiles, 'call').mockImplementation((async (target, method, query) => {
        expect(target).toEqual(selection.target)
        expect(method).toBe('file.read')
        return { carrierCurrent: true, result: await owner.read(query as FileReadParams) }
      }) as typeof api.sourceFiles.call)
      useAppStore.setState(state => ({ sourceFilesInputs: { ...state.sourceFilesInputs, selections: { [f.workspace.id]: selection } } }))
      await act(async () => { await useAppStore.getState().openFile(f.file.path, 'group', undefined, f.workspace.id) })
      const expectedResource = { hostId: source.workspace.hostId, workspaceId: source.workspace.id, workspacePath: source.workspace.path }
      expect(call).toHaveBeenCalledExactlyOnceWith(selection.target, 'file.read', { zoneId: zone.zoneId, path: f.file.path, expectedResource })
      expect(f.read).not.toHaveBeenCalled(); expect(f.transport).not.toHaveBeenCalled()
      const document = useAppStore.getState().documents[f.key]
      expect(document).toMatchObject({ content: 'Original named Source', readSource: { target: selection.target, resource: expectedResource } })
      expect(document?.manualObservation).toBeUndefined()
      await render(<FileSurfaceView tabId={f.id} surface={f.file} />)
      expect(container.querySelector('textarea')?.value).toBe('Original named Source')
      expect(f.openSystem).not.toHaveBeenCalled(); expect(f.reveal).not.toHaveBeenCalled(); expect(f.write).not.toHaveBeenCalled()
    } finally { await source.cleanup(); await f.dispose() }
  })

  it('never creates writable source for NUL bytes; reload reads the same path and can later attach text', async () => {
    const f = await attachRemote('opaque.unknown')
    try {
      const bytes = Buffer.from([0x41, 0, 0xff, 0x42])
      const path = join(f.workspace.path, f.file.path)
      await writeFile(path, bytes)
      await act(async () => { await useAppStore.getState().openFile(f.file.path, 'group', undefined, f.workspace.id) })
      expect(f.observe).toHaveBeenCalledExactlyOnceWith(f.workspace.id, f.file.path, true)
      expect(f.read).toHaveBeenCalledExactlyOnceWith(f.workspace.id, f.file.path)
      expect(useAppStore.getState().documents[f.key]).toBeUndefined()
      expect(useAppStore.getState().documentIssues[f.key]).toMatchObject({ kind: 'binary', byteLength: bytes.byteLength })
      const originalRegion = useAppStore.getState().tabs[f.id]!.regions[f.file.regionId]
      await render(<FileSurfaceView tabId={f.id} surface={f.file} />)
      expect(container.querySelector('textarea')).toBeNull()
      expect(container.textContent).toContain('System opening is unavailable for this workspace.')
      expect(container.querySelector('[aria-label="Open file in system application"], [aria-label="Reveal in file manager"], [aria-label="Save file"]')).toBeNull()
      await click('Reload file preview')
      await act(async () => vi.waitFor(() => {
        expect(f.read.mock.calls).toEqual([[f.workspace.id, f.file.path], [f.workspace.id, f.file.path]])
        expect(useAppStore.getState().documentIssues[f.key]?.kind).toBe('binary')
      }))
      expect(await readFile(path)).toEqual(bytes)
      await writeFile(path, 'same path is now text')
      await click('Reload file preview')
      await act(async () => vi.waitFor(() => expect(useAppStore.getState().documents[f.key]?.content).toBe('same path is now text')))
      expect(f.read.mock.calls).toEqual(Array.from({ length: 3 }, () => [f.workspace.id, f.file.path]))
      expect(useAppStore.getState().tabs[f.id]!.regions[f.file.regionId]).toBe(originalRegion)
      expect(container.querySelector('textarea')?.value).toBe('same path is now text')
      expect(f.write).not.toHaveBeenCalled(); expect(f.openSystem).not.toHaveBeenCalled(); expect(f.reveal).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })
})

it('shows a visible reply bitmap from its original Session directory and releases the URL on hide', async () => {
  seed('notes.md')
  const { ConversationMessage } = await import('@agentmux/client-ui/components/ConversationMessage')
  const { withSessionFileThumbnails } = await import('../src/renderer/src/components/WorkspaceImage')
  const { hostId, path } = composerConfig.workspaces[0]!
  const open = vi.fn()
  const opener = withSessionFileThumbnails(open, {
    kind: 'session', workspaceRoot: path, workspaceId: 'workspace', pathPrefix: 'topic', homeDir: '',
    placement: { displayWorkspaceId: 'another', resource: { hostId, path }, space: { spaceId: 'original', zoneId: 'zone' } }
  })
  const visibility = new Map<Element, (isIntersecting: boolean) => void>()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private notify: (entries: { target: Element; isIntersecting: boolean }[]) => void) {}
    observe(target: Element) { visibility.set(target, isIntersecting => this.notify([{ target, isIntersecting }])) }
    disconnect() {}
  })
  const reply = (active: boolean) => <ConversationMessage messageId="final" speaker={{ role: 'agent', id: 'session' }}
    conversationSessionId="session" status="complete" messagePhase="final" active={active} workspaceRoot={path} openWorkspaceFile={opener}
    content="[logo](assets/logo.png) [package](dist/app.dmg)" />
  await render(reply(true))
  expect(api.files.readPreview).not.toHaveBeenCalled()
  const show = visibility.get(container.querySelector('.conversation-file-visual')!)!
  await act(async () => show(true))
  expect(api.files.readPreview).toHaveBeenCalledExactlyOnceWith('workspace', 'topic/assets/logo.png', {
    expectedResource: { hostId, workspacePath: path }, purpose: 'thumbnail'
  })
  const image = container.querySelector('.conversation-file-visual img')!
  expect(image.getAttribute('src')).toBe('blob:fixture-1')
  await act(async () => image.dispatchEvent(new Event('load')))
  expect(image.getAttribute('data-loaded')).toBe('true')
  await render(reply(false))
  expect(container.querySelector('.conversation-file-visual img')).toBeNull()
  expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:fixture-1')
  expect(open).not.toHaveBeenCalled()
  expect(withSessionFileThumbnails(vi.fn(), { kind: 'unconfirmed', workspaceRoot: '', homeDir: '' }).renderThumbnail).toBeUndefined()
})
