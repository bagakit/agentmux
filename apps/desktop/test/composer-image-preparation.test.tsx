// @vitest-environment happy-dom
import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { expect, it, vi } from 'vitest'
import { expandComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { fixturePath } from '../../../test/fixture-values.mjs'
import { api } from '../src/renderer/src/lib/api'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM } from './helpers/composer-dom-fixture'

vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
const dom = composerDOM()
const area = () => dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!
const tiles = () => Array.from(area().querySelectorAll<HTMLElement>('.composer-image-preparation:not([hidden])'))
const path = (name: string) => fixturePath('.agentmux/pasted/' + name)
async function mount(launcher: boolean, unrelated: number) {
  const scope = launcher ? 'region' : 'agent-1'
  const drafts = Object.fromEntries(Array.from({ length: unrelated }, (_, i) => ['other-' + i, 'preserved draft ' + i]))
  useAppStore.setState({ agentComposerDrafts: { ...drafts, [scope]: 'Alpha omega' } })
  if (launcher) {
    useAppStore.setState({ tabs: { launcher: createWorkbenchTab('launcher', { regionId: scope, kind: 'launcher', workspaceId: 'workspace' }) },
      activeWorkspaceId: 'workspace', prewarmTerminal: vi.fn(async () => {}), detectExecutors: vi.fn(async () => {}) })
    await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId={scope} />)
  } else await dom.render(<AgentSessionComposer sessionId={scope} />)
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue(null)
  return scope
}
async function gesture(kind: 'paste' | 'drop', names: string[]) {
  const files = names.map((name, i) => new File([Uint8Array.of(i + 1)], name, { type: 'image/png' }))
  const items = files.map(file => ({ kind: 'file', type: file.type, getAsFile: vi.fn(() => file) }))
  const event = kind === 'drop' ? new MouseEvent(kind, { bubbles: true, cancelable: true, clientX: 30, clientY: 20 }) : new Event(kind, { bubbles: true, cancelable: true })
  Object.defineProperty(event, kind === 'paste' ? 'clipboardData' : 'dataTransfer', { value: { files, items, types: ['Files'], getData: () => '' } })
  await act(async () => area().dispatchEvent(event))
  expect(event.defaultPrevented).toBe(true)
  if (kind === 'paste') for (const item of items) expect(item.getAsFile).toHaveBeenCalledOnce()
}

it.each([
  { launcher: false, kind: 'paste' as const, unrelated: 0 },
  { launcher: false, kind: 'paste' as const, unrelated: 1400 },
  { launcher: true, kind: 'drop' as const, unrelated: 1400 }
])('keeps ordered individual images, cancels one and commits once in $kind with $unrelated unrelated drafts', async ({ launcher, kind, unrelated }) => {
  const scope = await mount(launcher, unrelated)
  const saves = Array.from({ length: 3 }, () => Promise.withResolvers<string>())
  const save = vi.spyOn(api.ui, 'savePastedImage').mockImplementation(({ bytes }) => saves[bytes[0]! - 1]!.promise)
  const owner = useAppStore.getState().agentComposerDrafts
  await act(async () => area().editor.commands.setTextSelection({ from: 7, to: 9 }))
  vi.spyOn(area().editor.view, 'posAtCoords').mockReturnValue({ pos: 7, inside: 0 })
  await gesture(kind, ['first.png', 'second.png', 'cancel.png'])
  const before = tiles()
  expect(before.map(tile => tile.title)).toEqual(['first.png', 'second.png', 'cancel.png'])
  expect(before.map(tile => tile.dataset.state)).toEqual(['preparing', 'preparing', 'preparing'])
  expect(useAppStore.getState().agentComposerDrafts).toBe(owner)
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  await act(async () => saves[1]!.resolve(path('second.png')))
  expect(tiles()[1]).toBe(before[1])
  expect(tiles().map(tile => tile.dataset.state)).toEqual(['preparing', 'ready', 'preparing'])
  expect(useAppStore.getState().agentComposerDrafts).toBe(owner)
  await dom.click('button[aria-label="Cancel cancel.png"]')
  expect(tiles()).toEqual(before.slice(0, 2))
  expect(dom.draft(scope)).toBe('Alpha omega')
  await act(async () => {
    area().editor.commands.insertContentAt(1, 'New ')
    area().editor.commands.setTextSelection(1)
    saves[0]!.resolve(path('first.png'))
  })
  const committed = () => expandComposerInput(dom.draft(scope)!).text.replace(/ +/gu, ' ')
  await vi.waitFor(() => expect(tiles()).toHaveLength(0))
  expect(committed()).toBe(`New Alpha @${path('first.png')} @${path('second.png')} ${kind === 'drop' ? 'omega' : 'ega'}`)
  expect(area().editor.state.selection.from).toBe(1)
  await act(async () => saves[2]!.resolve(path('cancel.png')))
  expect(committed()).not.toContain('cancel.png')
  expect(save).toHaveBeenCalledTimes(3)
  expect(api.ui.readPastedImage).toHaveBeenCalledTimes(2)
  expect(useAppStore.getState().agentComposerDrafts['other-' + (unrelated - 1)]).toBe(owner['other-' + (unrelated - 1)])
  await act(async () => area().editor.commands.undo())
  expect(dom.draft(scope)).toBe('New Alpha omega')
})

it('cancels the whole pending selection immediately and ignores a late save without uploading or replacing text', async () => {
  await mount(false, 0)
  const saving = Promise.withResolvers<string>()
  vi.spyOn(api.ui, 'savePastedImage').mockReturnValue(saving.promise)
  const retain = vi.spyOn(api.ui, 'retainInputImage')
  const draft = useAppStore.getState().agentComposerDrafts
  await act(async () => area().editor.commands.setTextSelection({ from: 2, to: 7 }))
  await gesture('paste', ['cancel.png'])
  await dom.click('button[aria-label="Cancel cancel.png"]')
  expect(tiles()).toHaveLength(0)
  expect(dom.container.querySelector('.composer-paste-progress')?.textContent).toBe('')
  expect(area().editor.state.selection).toMatchObject({ from: 2, to: 7 })
  await act(async () => saving.resolve(path('cancel.png')))
  expect(useAppStore.getState().agentComposerDrafts).toBe(draft)
  expect(retain).not.toHaveBeenCalled()
  expect(api.ui.readPastedImage).not.toHaveBeenCalled()
})

it('releases each original preview once, including a ready sibling removed before the single batch edit', async () => {
  await mount(true, 0)
  const urls = area().ownerDocument.defaultView!.URL
  const create = vi.spyOn(urls, 'createObjectURL').mockImplementation(blob => 'blob:preview/' + (blob as File).name)
  const revoke = vi.spyOn(urls, 'revokeObjectURL').mockImplementation(() => {})
  const saves = [Promise.withResolvers<string>(), Promise.withResolvers<string>()]
  vi.spyOn(api.ui, 'savePastedImage').mockImplementation(({ bytes }) => saves[bytes[0]! - 1]!.promise)
  await gesture('paste', ['keep.png', 'remove.png'])
  expect(create).toHaveBeenCalledTimes(2)
  await act(async () => saves[1]!.resolve(path('remove.png')))
  expect(tiles()[1]?.dataset.state).toBe('ready')
  await dom.click('button[aria-label="Cancel remove.png"]')
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:preview/remove.png')
  await act(async () => saves[0]!.resolve(path('keep.png')))
  expect(tiles()).toHaveLength(0)
  expect(expandComposerInput(dom.draft('region')!).text).toContain(path('keep.png'))
  expect(dom.draft('region')).not.toContain(path('remove.png'))
  expect(revoke.mock.calls.map(([url]) => url)).toEqual(['blob:preview/remove.png', 'blob:preview/keep.png'])
})

it.each([false, true])('keeps the image before a newline typed while saving, launcher=$0', async launcher => {
  const scope = await mount(launcher, 1400)
  const saving = Promise.withResolvers<string>()
  vi.spyOn(api.ui, 'savePastedImage').mockReturnValue(saving.promise)
  const { editor } = area()
  await act(async () => editor.commands.setTextSelection(7))
  await gesture('paste', ['first.png'])
  await dom.press('Enter', { shiftKey: true })
  await act(async () => editor.commands.insertContent('next'))
  expect(dom.draft(scope)).toBe('Alpha \nnextomega')
  expect(tiles()[0]!.closest('p')).toBe(area().querySelector('p'))
  await act(async () => saving.resolve(path('first.png')))
  expect(expandComposerInput(dom.draft(scope)!).text).toBe(`Alpha @${path('first.png')} \nnextomega`)
  expect(editor.state.selection.$head.parentOffset).toBe(4)
  await act(async () => editor.commands.undo())
  expect(dom.draft(scope)).toBe('Alpha \nnextomega')
})

it('keeps successive pending pastes in gesture order before later typing', async () => {
  await mount(false, 0)
  const saves = [Promise.withResolvers<string>(), Promise.withResolvers<string>()]
  vi.spyOn(api.ui, 'savePastedImage').mockReturnValueOnce(saves[0]!.promise).mockReturnValueOnce(saves[1]!.promise)
  const { editor } = area()
  await act(async () => editor.commands.setTextSelection(7))
  await gesture('paste', ['a.png'])
  await gesture('paste', ['b.png'])
  await act(async () => editor.commands.insertContent('new'))
  await act(async () => saves[0]!.resolve(path('a.png')))
  expect(tiles().map(tile => tile.title)).toEqual(['b.png'])
  expect(area().querySelector('.composer-image-preparation, .composer-image')).not.toBe(tiles()[0])
  await act(async () => saves[1]!.resolve(path('b.png')))
  expect(expandComposerInput(dom.draft()!).text.replace(/ +/gu, ' ')).toBe(`Alpha @${path('a.png')} @${path('b.png')} newomega`)
  expect(editor.state.selection.$head.parent.textContent.slice(-8)).toBe('newomega')
})
