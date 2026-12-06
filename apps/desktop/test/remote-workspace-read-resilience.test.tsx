import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FileExplorer } from '../src/renderer/src/components/FileExplorer'
import { ComposerFileReferences } from '../src/renderer/src/components/ComposerFileReferences'
import { WorkspaceFilesFrame } from '../src/renderer/src/components/WorkspaceFilesFrame'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { contentSlotPresentation } from '../src/renderer/src/lib/surface-tool-dock'
import { AgentMuxError } from '../../../packages/core/src/errors'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { installFileTreeGeometry } from './helpers/file-tree-geometry'
import { remoteDirectoryFixture } from './helpers/remote-directory-fixture'

const dom = composerDOM(), bridge = Object.getOwnPropertyDescriptor(window, 'agentmux')
let f: Awaited<ReturnType<typeof remoteDirectoryFixture>>
beforeEach(async () => {
  f = await remoteDirectoryFixture()
  vi.stubEnv('PATH', f.bin + ':' + process.env.PATH); vi.stubEnv('AGENTMUX_TEST_DIRECTORY_SSH_TRACE', f.trace)
  await writeFile(join(f.path, 'original.md'), 'original')
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts,
    { id: f.host.id, kind: 'ssh', hostname: 'fixture.invalid', label: 'Private remote' }], workspaces: [f.workspace] }, activeWorkspaceId: f.workspace.id,
    tabs: {}, layouts: {}, pinnedItems: {}, fileExplorerStates: {}, workspaceFileRevisions: {}, lastActiveFileByWorkspace: {},
    dirtyDocuments: {}, scratchTopicSnapshots: {}, agentComposerDrafts: { original: 'Keep my unsent draft' } })
  Object.defineProperty(window, 'agentmux', { configurable: true, value: { git: { status: async () =>
    ({ kind: 'not-a-git-repository', hostId: f.host.id, workspacePath: f.path }) } } })
  vi.spyOn(api.files, 'readDirectory').mockImplementation(async (id, path) => {
    const workspace = useAppStore.getState().config!.workspaces.find(value => value.id === id)!
    return await f.files.readDirectory(workspace, path)
  })
})
afterEach(async () => {
  if (bridge) Object.defineProperty(window, 'agentmux', bridge); else Reflect.deleteProperty(window, 'agentmux')
  vi.unstubAllEnvs(); await f.dispose()
})
const waitForRead = (assertion: () => void) => vi.waitFor(assertion, { timeout: 10000 })
const refRow = () => document.querySelector('[data-reference-path="original.md"]')
const click = async (selector: string) => {
  const button = document.querySelector<HTMLButtonElement>(selector)
  expect(button, 'The original recovery action must remain mounted').not.toBeNull()
  await act(async () => button!.click())
}
const retry = async (scope: ParentNode = document) => {
  const button = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.trim() === 'Retry')
  expect(button, 'The original target must have a reachable Retry').toBeDefined()
  await act(async () => button!.click())
}

it('Launcher retains same-resource files throughout a pending refresh, timeout and successful Retry', async () => {
  await dom.render(<ComposerFileReferences workspace={f.workspace} onSelect={() => {}} onClose={() => {}} />)
  await waitForRead(() => expect(refRow()).not.toBeNull())
  let fail!: (error: Error) => void
  vi.spyOn(f.host, 'run').mockImplementationOnce(async () => await new Promise((_resolve, reject) => { fail = reject }))
  await click('[aria-label="Refresh project files"]')
  expect(refRow(), 'Known files must stay visible during the same-resource refresh').not.toBeNull()
  expect(document.querySelector('[role="status"]')?.textContent).toContain('Refreshing')
  await act(async () => fail(new AgentMuxError('Command timed out.', 'COMMAND_TIMEOUT')))
  expect(refRow(), 'A failed original directory observation must keep its known files').not.toBeNull()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(f.path)
  await writeFile(join(f.path, 'later.md'), 'later')
  await retry()
  await waitForRead(() => expect(document.querySelector('[data-reference-path="later.md"]')).not.toBeNull())
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(useAppStore.getState().agentComposerDrafts.original).toBe('Keep my unsent draft')
}, 15000)

it('Launcher excludes old files and late results when the same Workspace changes original Host or root', async () => {
  await dom.render(<ComposerFileReferences workspace={f.workspace} onSelect={() => {}} onClose={() => {}} />)
  await waitForRead(() => expect(refRow()).not.toBeNull())
  let complete!: (value: Awaited<ReturnType<typeof api.files.readDirectory>>) => void
  vi.mocked(api.files.readDirectory).mockImplementationOnce(async () => await new Promise(resolve => { complete = resolve }))
  await click('[aria-label="Refresh project files"]')
  const replacement = { ...f.workspace, hostId: 'replacement-host', path: _hygiene_fixturePath("replacement/project") }
  vi.mocked(api.files.readDirectory).mockResolvedValueOnce([{ name: 'replacement.md', path: 'replacement.md', isDirectory: false, isSymlink: false }])
  await dom.render(<ComposerFileReferences workspace={replacement} onSelect={() => {}} onClose={() => {}} />)
  expect(refRow(), 'Changed resources must never display the old resource files').toBeNull()
  await act(async () => complete([{ name: 'old-late.md', path: 'old-late.md', isDirectory: false, isSymlink: false }]))
  expect(document.querySelector('[data-reference-path="old-late.md"]')).toBeNull()
  expect(document.querySelector('[data-reference-path="replacement.md"]')).not.toBeNull()
}, 15000)

it('Explorer keeps known rows and its original-target Retry after a real owner read failure', async () => {
  installFileTreeGeometry()
  await dom.render(<FileExplorer workspaceId={f.workspace.id} />)
  await waitForRead(() => expect(document.querySelector('[data-tree-path="original.md"]')).not.toBeNull())
  const run = vi.spyOn(f.host, 'run').mockRejectedValueOnce(new AgentMuxError('Command timed out.', 'COMMAND_TIMEOUT'))
  await click('[title="Refresh explorer"]')
  await waitForRead(() => expect(document.querySelector('.tree-empty--error')).not.toBeNull())
  expect(run).toHaveBeenCalledOnce()
  await expect(run.mock.results[0]!.value).rejects.toMatchObject({ code: 'COMMAND_TIMEOUT' })
  expect(document.querySelector('[data-tree-path="original.md"]'), 'The original readable tree must stay usable').not.toBeNull()
  await writeFile(join(f.path, 'after.md'), 'after')
  await retry()
  expect(api.files.readDirectory).toHaveBeenCalledTimes(3)
  expect(api.files.readDirectory).toHaveBeenLastCalledWith(f.workspace.id, '')
  await waitForRead(() => expect(document.querySelector('[data-tree-path="after.md"]')).not.toBeNull())
  expect(document.querySelector('[data-tree-path="original.md"]')).not.toBeNull()
  expect(document.querySelector('.tree-empty--error')).toBeNull()
  expect(useAppStore.getState().error).toContain('Shared Spaces require their original authenticated Core.')
}, 15000)

it('Explorer rejects an older observation after the same Workspace changes execution resources', async () => {
  installFileTreeGeometry()
  let complete!: (value: Awaited<ReturnType<typeof api.files.readDirectory>>) => void
  vi.mocked(api.files.readDirectory).mockImplementationOnce(async () => await new Promise(resolve => { complete = resolve }))
  await dom.render(<FileExplorer workspaceId={f.workspace.id} />)
  expect(api.files.readDirectory).toHaveBeenCalledExactlyOnceWith(f.workspace.id, '')
  vi.mocked(api.files.readDirectory).mockResolvedValueOnce([{ name: 'new.md', path: 'new.md', isDirectory: false, isSymlink: false }])
  await act(async () => useAppStore.setState({ config: { ...composerConfig,
    workspaces: [{ ...f.workspace, hostId: 'new-execution', path: _hygiene_fixturePath("new-resource") }] } }))
  await waitForRead(() => expect(document.querySelector('[data-tree-path="new.md"]')).not.toBeNull())
  await act(async () => complete([{ name: 'old.md', path: 'old.md', isDirectory: false, isSymlink: false }]))
  expect(document.querySelector('[data-tree-path="old.md"]'), 'Old execution facts must not enter the replacement resource').toBeNull()
  expect(document.querySelector('[data-tree-path="new.md"]')).not.toBeNull()
}, 15000)

it('isolates the selected Source from a second Explorer reading the same SSH directory', async () => {
  installFileTreeGeometry()
  const { workspace } = f
  const target = { hostId: workspace.hostId, reference: { runtimeId: 'original-runtime', spaceId: 'original-space' } }
  const mount = { ...target, zoneId: 'original-zone', workspaceId: workspace.id }
  const resource = { workspaceId: workspace.id, hostId: workspace.hostId, workspacePath: workspace.path,
    zoneId: mount.zoneId, zonePath: workspace.path, path: '.' }
  const selection = { workspace, target, locator: { mount, resource }, selection: { kind: 'mount' as const, mount } }
  const independent = { ...workspace, id: 'ordinary-folder' }
  const config = useAppStore.getState().config!
  useAppStore.setState({ config: { ...config, workspaces: [workspace, independent] }, sourceFilesInputs: {
    selections: { [workspace.id]: selection }, pending: {}, creations: {}, folderRequests: {}
  } })
  const list = vi.spyOn(api.sourceFiles, 'call').mockRejectedValue(new Error('Source listing unavailable'))
  const check = vi.spyOn(api.sourceFiles, 'resolve').mockRejectedValue(new Error('Source identity unavailable'))
  const ordinary = vi.mocked(api.files.readDirectory).mockRejectedValueOnce(new Error('Ordinary listing unavailable'))
  await dom.render(<>
    <section aria-label="Mounted"><FileExplorer workspaceId={workspace.id} /></section>
    <section aria-label="Ordinary"><FileExplorer workspaceId={independent.id} /></section>
  </>)
  const mounted = dom.container.querySelector('[aria-label="Mounted"]')!
  const sibling = dom.container.querySelector('[aria-label="Ordinary"]')!
  expect(mounted.querySelector('.tree-empty--error')?.textContent).toContain('Source listing unavailable')
  expect(sibling.querySelector('.tree-empty--error')?.textContent).toContain('Ordinary listing unavailable')
  expect(list).toHaveBeenCalledExactlyOnceWith(target, 'file.list', expect.objectContaining({ zoneId: mount.zoneId, mode: 'directory' }))
  expect(ordinary).toHaveBeenCalledExactlyOnceWith(independent.id, '')
  await retry(mounted)
  expect(check).toHaveBeenCalledExactlyOnceWith(target, selection.selection)
  expect(useAppStore.getState().error).toContain('Source identity unavailable')
  expect(useAppStore.getState().sourceFilesInputs.selections[workspace.id]).toBe(selection)
  expect(list).toHaveBeenCalledOnce()
  expect(ordinary).toHaveBeenCalledOnce()
  await retry(sibling)
  expect(ordinary.mock.calls).toEqual([[independent.id, ''], [independent.id, '']])
  await waitForRead(() => expect(sibling.querySelector('[data-tree-path="original.md"]')).not.toBeNull())
  expect(sibling.querySelector('.tree-empty--error')).toBeNull()
  expect(mounted.querySelector('.tree-empty--error')).not.toBeNull()
  expect(mounted.querySelector('[data-tree-path="original.md"]')).toBeNull()
  expect(list).toHaveBeenCalledOnce()
  expect(check).toHaveBeenCalledOnce()
})

async function failedFrame() {
  installFileTreeGeometry()
  vi.mocked(api.files.readDirectory).mockRejectedValueOnce(new AgentMuxError('Directory read timed out.', 'COMMAND_TIMEOUT'))
  dom.container.style.width = '220px'
  await dom.render(<WorkspaceFilesFrame workspace={f.workspace} visible presentation={{ ...contentSlotPresentation(false), fileTreeDefaultSize: 45 }}
    title={f.workspace.name} explorer={{ rootLabel: f.workspace.name, rootPath: '' }}>{null}</WorkspaceFilesFrame>)
  await waitForRead(() => expect(document.querySelector('.file-operation-service__source')).not.toBeNull())
  const notice = document.querySelector('.file-operation-service')!
  expect(document.querySelector('.tree-empty--error')).toBeNull()
  expect(notice.textContent).toContain(f.workspace.path)
  expect(notice.textContent).toContain('Shared Spaces require their original authenticated Core.')
  expect(notice.querySelector<HTMLButtonElement>('button')?.textContent).toContain('Retry Files')
  const details = notice.querySelector('details')!
  details.open = true
  expect(details.textContent).toContain('Choose current folder')
  const resolveFilesSource = vi.spyOn(useAppStore.getState(), 'resolveFilesSource')
  resolveFilesSource.mockClear()
  let fail!: (error: Error) => void
  const resources = vi.spyOn(api.spaceMounts, 'call').mockImplementationOnce(() => new Promise<never>((_, reject) => { fail = reject }))
  vi.mocked(api.files.readDirectory).mockRejectedValueOnce(new Error('Directory still unavailable'))
  await act(async () => notice.querySelector<HTMLButtonElement>('button')!.click())
  await waitForRead(() => expect(resolveFilesSource).toHaveBeenCalledWith(f.workspace.id))
  expect(resources).toHaveBeenCalledExactlyOnceWith('resources', { hostId: f.host.id })
  expect(api.files.readDirectory).toHaveBeenCalledTimes(2)
  expect(api.files.readDirectory).toHaveBeenLastCalledWith(f.workspace.id, '')
  return { notice, resources, fail }
}

it('an original Source request arriving during discovery prevents an ordinary retry', async () => {
  const { notice, resources, fail } = await failedFrame()
  const { workspace } = f
  const target = { hostId: workspace.hostId, reference: { runtimeId: 'original-runtime', spaceId: 'original-space' } }
  const expectedResource = { workspaceId: workspace.id, hostId: workspace.hostId, workspacePath: workspace.path,
    zoneId: 'original-zone', zonePath: workspace.path, path: 'pending.md' }
  const creation = { workspace, target, request: { zoneId: expectedResource.zoneId, path: expectedResource.path,
    expectedResource, expectedRevision: null, content: 'Keep my original request' } }
  await act(async () => useAppStore.setState(state => ({
    sourceFilesInputs: { ...state.sourceFilesInputs, creations: { pending: creation } }
  })))
  const retry = notice.querySelector<HTMLButtonElement>('button')!
  expect(retry.disabled).toBe(true)
  await act(async () => retry.click())
  expect(api.files.readDirectory).toHaveBeenCalledTimes(2)
  expect(resources).toHaveBeenCalledOnce()
  await act(async () => fail(new Error('Original Source still unavailable')))
  expect(notice.textContent).toContain('Create file · pending.md')
  expect(useAppStore.getState().sourceFilesInputs.creations.pending).toBe(creation)
  expect(api.files.readDirectory).toHaveBeenCalledTimes(2)
  expect(document.querySelector('[data-tree-path="original.md"]')).toBeNull()
}, 15000)

it('WorkspaceFilesFrame presents one compact directory failure with retry and location recovery', async () => {
  const { notice, resources, fail } = await failedFrame()
  const repeat = notice.querySelector<HTMLButtonElement>('button')!
  expect(repeat.textContent).toBe('Retry Files')
  expect(repeat.disabled).toBe(false)
  await act(async () => repeat.click())
  expect(resources).toHaveBeenCalledOnce()
  expect(api.files.readDirectory).toHaveBeenCalledTimes(3)
  expect(api.files.readDirectory).toHaveBeenLastCalledWith(f.workspace.id, '')
  await waitForRead(() => expect(document.querySelector('[data-tree-path="original.md"]')).not.toBeNull())
  expect(notice.textContent).not.toContain('Retry Files')
  expect(document.querySelector<HTMLButtonElement>('[title="Refresh explorer"]')?.disabled).toBe(false)
  await act(async () => fail(new Error('Original Source still unavailable')))
  expect(document.querySelectorAll('.file-operation-service').length).toBe(1)
  expect(notice.textContent).not.toContain('Retry Files')
  expect(notice.textContent).toContain('Original Source still unavailable')
  expect(document.querySelector('[data-tree-path="original.md"]')).not.toBeNull()
  expect(document.querySelector('.tree-empty--error')).toBeNull()
}, 15000)
