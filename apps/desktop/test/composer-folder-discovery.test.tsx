// @vitest-environment happy-dom
import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { beforeEach, expect, it, vi } from 'vitest'
import { expandSemanticReferences } from '@agentmux/client-ui/composer-semantic-reference'
import { emptyNotebookState } from '@agentmux/core/notebook-catalog'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { api } from '../src/renderer/src/lib/api'
import { useComposerMaterials, type ComposerMaterialContext } from '../src/renderer/src/lib/use-composer-materials'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const workspace = composerConfig.workspaces[0]!
const context: ComposerMaterialContext = {
  workspace, scope: 'draft', recipientHostId: workspace.hostId, prefix: '&',
  resourceIssue: undefined, resourceDirectory: undefined, projectMount: undefined
}
const entry = (path: string, isDirectory = false) =>
  ({ path, name: path.split('/').at(-1)!, isDirectory, isSymlink: false })
const folderChoice = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"], [data-choice]')]
  .find(button => button.textContent?.includes('Reference this folder'))
const wait = (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check() })
const draft = () => expandSemanticReferences(dom.draft()!)
function delayedRead() {
  let resolve!: (rows: ReturnType<typeof entry>[]) => void
  let reject!: (reason: Error) => void
  const read = new Promise<ReturnType<typeof entry>[]>((done, fail) => {
    resolve = done
    reject = fail
  })
  vi.mocked(api.files.readDirectory).mockReturnValueOnce(read)
  return { resolve, reject }
}
beforeEach(() => {
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  vi.spyOn(api.browser, 'listTargets').mockResolvedValue({ targets: [], coverage: 'complete' })
  vi.spyOn(api.browser, 'onTargetsChanged').mockReturnValue(() => {})
  vi.spyOn(api.capsules, 'call').mockResolvedValue({ capsules: [], issues: [] })
  vi.spyOn(api.notebooks, 'readLibrary').mockResolvedValue({ libraryId: 'notes', state: emptyNotebookState() })
  vi.spyOn(api.notebooks, 'onChange').mockReturnValue(() => {})
  vi.spyOn(api.files, 'list').mockResolvedValue({ status: 'listed', files: [], complete: true, partialReason: null, omitted: 'none' })
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([])
})

it.each(['completion', 'picker'])('%s keeps the Session draft intact until the original folder is confirmed, including on retry', async surface => {
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  expect(api.files.readDirectory).not.toHaveBeenCalled()
  const shortcut = surface === 'completion'
  const before = shortcut ? 'look &missing/' : 'Keep my draft'
  if (!shortcut) {
    await dom.click('.composer-tool--mode')
    await dom.click('[aria-label="Choose a reference"]')
    await wait(() => expect(api.files.readDirectory).toHaveBeenCalledWith(workspace.id, ''))
  }
  const first = delayedRead()
  if (shortcut) {
    const editor = (dom.editor() as HTMLElement & { editor: Editor }).editor
    await act(async () => {
      editor.view.dom.focus()
      editor.commands.setContent(before)
      editor.commands.setTextSelection(before.length + 1)
    })
  } else {
    const input = document.querySelector<HTMLInputElement>('[aria-label="Find references"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'missing/')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  await wait(() => expect(api.files.readDirectory).toHaveBeenLastCalledWith(workspace.id, 'missing'))
  expect(document.body.textContent).toContain('Reading this directory')
  if (shortcut) await dom.press('Tab')
  expect(draft()).toBe(before)
  expect(folderChoice()).toBeUndefined()
  await act(async () => first.reject(new Error('No such directory')))
  await wait(() => expect(document.body.textContent).toContain('No such directory'))
  expect(folderChoice()).toBeUndefined()
  expect(draft()).toBe(before)
  const retry = [...document.querySelectorAll('button')].find(button =>
    button.textContent === 'Retry' && button.parentElement?.textContent?.includes('No such directory'))!
  const second = delayedRead()
  await act(async () => retry.click())
  expect(document.body.textContent).toContain('Reading this directory')
  expect(folderChoice()).toBeUndefined()
  await act(async () => second.resolve([]))
  await wait(() => expect(folderChoice()).toBeDefined())
  if (shortcut) await dom.press('Tab')
  else await act(async () => folderChoice()!.click())
  await wait(() => expect(draft().trim()).toBe(shortcut ? 'look @missing' : 'Keep my draft @missing'))
  expect(api.files.list).not.toHaveBeenCalled()
  expect(api.browser.listTargets).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
})

let result: ReturnType<typeof useComposerMaterials>
function Reader({ source = context, query }: { source?: ComposerMaterialContext; query: string | null }) {
  result = useComposerMaterials(source, query)
  return <>{result.feedback}</>
}
const references = () => result.items.filter(item => item.group === 'Files / Folders')
  .map(item => expandSemanticReferences(item.insertText!))

it('does not borrow confirmation from another project, a retired scope, or a local workspace with an unconfirmed mount', async () => {
  const stale = delayedRead()
  await dom.render(<Reader query="shared/" />)
  const next = { ...context, scope: 'new' }
  const current = delayedRead()
  await dom.render(<Reader source={next} query="shared/" />)
  await act(async () => stale.resolve([entry('shared/old.md')]))
  expect(references()).toEqual([])
  await act(async () => current.resolve([entry('shared/current.md')]))
  expect(references()).toEqual(['@shared/current.md', '@shared'])
  const moved = { ...next, workspace: { ...workspace, id: 'another' } }
  vi.mocked(api.files.readDirectory).mockRejectedValueOnce(new Error('New project offline'))
  await dom.render(<Reader source={moved} query="shared/" />)
  expect(dom.container.textContent).toContain('New project offline')
  expect(references()).toEqual([])
  await dom.render(<Reader source={next} query="shared/" />)
  expect(references()).toEqual(['@shared'])
  await dom.render(<Reader source={{ ...next, projectMount: null }} query="shared/" />)
  expect(references()).toEqual([])
  expect(dom.container.textContent).toContain('unconfirmed')
  expect(api.files.readDirectory).toHaveBeenCalledTimes(4)
})

it('keeps retry available even if the failed read has no message', async () => {
  vi.mocked(api.files.readDirectory).mockRejectedValueOnce(new Error())
  await dom.render(<Reader query="empty/" />)
  expect(references()).toEqual([])
  await dom.click('button')
  expect(api.files.readDirectory).toHaveBeenCalledTimes(2)
  expect(references()).toEqual(['@empty'])
})

it('keeps an explicit partial listing distinct from an unknown directory on the original mount', async () => {
  const mount = { hostId: workspace.hostId, workspaceId: workspace.id, reference: { runtimeId: 'original', spaceId: 'space' }, zoneId: 'zone' }
  const resource = { zoneId: mount.zoneId, workspaceId: mount.workspaceId, workspacePath: workspace.path, zonePath: workspace.path,
    hostId: 'local', path: '.' }
  vi.spyOn(api.sourceFiles, 'resolve').mockResolvedValue({ status: 'located', locator: { mount, resource } })
  const call = vi.spyOn(api.sourceFiles, 'call').mockResolvedValueOnce({ carrierCurrent: true, result: {
    resource: { ...resource, path: 'shared' }, result: { status: 'directory-listed', complete: false, partialReason: 'limit',
      entries: [entry('shared/known.md')] }
  } }).mockResolvedValueOnce({ carrierCurrent: true, result: {
    resource: { ...resource, path: 'other' }, result: { status: 'directory-listed', complete: true, partialReason: null, entries: [] }
  } })
  await dom.render(<Reader source={{ ...context, projectMount: mount }} query="shared/" />)
  expect(references()).toEqual(['@shared/known.md', '@shared'])
  expect(dom.container.textContent).toMatch(/partial.*limit/i)
  await dom.click('button')
  expect(call).toHaveBeenCalledTimes(2)
  expect(dom.container.textContent).toContain('unconfirmed')
  expect(references()).toEqual([])
  expect(api.files.readDirectory).not.toHaveBeenCalled()
})

it('keeps same-name children relative to the Topic, reuses a single discovery per directory and releases closed sources', async () => {
  const stop = vi.fn()
  vi.mocked(api.browser.onTargetsChanged).mockReturnValue(stop)
  const source = { ...context, resourceDirectory: 'topic' }
  vi.mocked(api.files.readDirectory).mockResolvedValueOnce([entry('topic/topic', true)])
    .mockResolvedValueOnce([entry('topic/topic/inside.md')])
  vi.mocked(api.files.list).mockImplementation(async (_workspace, directory) => ({
    status: 'listed', complete: true, partialReason: null, omitted: 'none',
    files: directory === 'topic' ? ['notes.md', 'folder/notes.md'] : ['other/notes.md']
  }))
  await dom.render(<Reader source={source} query={null} />)
  expect(api.browser.onTargetsChanged).not.toHaveBeenCalled()
  expect(api.files.readDirectory).not.toHaveBeenCalled()
  for (const query of ['n', 'no', 'note', 'notes']) await dom.render(<Reader source={source} query={query} />)
  expect(references()).toEqual(['@notes.md', '@folder/notes.md'])
  expect(api.files.readDirectory).toHaveBeenCalledOnce()
  expect(api.files.list).toHaveBeenCalledExactlyOnceWith(workspace.id, 'topic')
  await dom.render(<Reader source={source} query="topic" />)
  expect(references()).toEqual(['&topic/'])
  await dom.render(<Reader source={source} query="topic/" />)
  expect(api.files.readDirectory).toHaveBeenLastCalledWith(workspace.id, 'topic/topic')
  expect(references()).toEqual(['@topic/inside.md', '@topic'])
  await dom.render(<Reader source={source} query={null} />)
  expect(stop).toHaveBeenCalledOnce()
  expect(references()).toEqual([])
  expect(result.feedback).toBeNull()
})
