// @vitest-environment happy-dom
import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { expect, it, vi } from 'vitest'
import { fileUploadRevision } from '@agentmux/core/files'
import { draftDocument, projectComposerDocument } from '@agentmux/client-ui/composer-document'
import { replaceComposerDraft } from '@agentmux/client-ui/composer-insertion'
import { expandComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { fixturePath } from '../../../test/fixture-values.mjs'
import { api } from '../src/renderer/src/lib/api'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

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
async function gesture(kind: 'paste' | 'drop', names: string[], field = area(), firstByte = 1) {
  const files = names.map((name, index) => new File([Uint8Array.of(firstByte + index)], name, { type: 'image/png' }))
  const items = files.map(file => ({ kind: 'file', type: file.type, getAsFile: vi.fn(() => file) }))
  const event = kind === 'drop' ? new MouseEvent(kind, { bubbles: true, cancelable: true, clientX: 30, clientY: 20 }) : new Event(kind, { bubbles: true, cancelable: true })
  Object.defineProperty(event, kind === 'paste' ? 'clipboardData' : 'dataTransfer', { value: { files, items, types: ['Files'], getData: () => '' } })
  await act(async () => field.dispatchEvent(event))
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
  const committed = () => expandComposerInput(dom.draft(scope)!).text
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
  expect(expandComposerInput(dom.draft()!).text).toBe(`Alpha @${path('a.png')} @${path('b.png')} newomega`)
  expect(editor.state.selection.$head.parent.textContent.slice(-8)).toBe('newomega')
})

async function sharedImages() {
  useAppStore.setState({ sessions: [composerSession(), composerSession('neighbor')],
    agentComposerDrafts: { 'agent-1': 'Alpha omega', neighbor: 'Alpha omega' } })
  const uploads = [1, 2].map(id => ({
    hostId: 'local', agentSessionId: 'agent-1', expectedRun: { runId: 'run-agent-1' },
    operationId: 'operation-' + id, name: `image-${id}.png`, mimeType: 'image/png', byteLength: 1,
    revision: fileUploadRevision(Uint8Array.of(id))
  }))
  const replies = uploads.map(() => Promise.withResolvers<void>())
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue(null)
  vi.spyOn(api.ui, 'savePastedImage').mockImplementation(async ({ bytes }) => path(uploads[bytes[0]! - 1]!.name))
  const retain = vi.spyOn(api.ui, 'retainInputImage').mockImplementation(async ({ bytes }) => {
    const index = bytes[0]! - 1
    await replies[index]!.promise
    return { upload: uploads[index]!, observation: 'confirmed' }
  })
  const show = (second: string) => dom.render(<><AgentSessionComposer sessionId="agent-1" /><AgentSessionComposer sessionId={second} /></>)
  await show('agent-1')
  const fields = [...dom.container.querySelectorAll<ReturnType<typeof area>>('.tiptap')]
  expect(fields).toHaveLength(2)
  const paste = async (index: number, selection: number | { from: number; to: number }) => {
    await act(async () => fields[index]!.editor.commands.setTextSelection(selection))
    await gesture('paste', [uploads[index]!.name], fields[index]!, index + 1)
  }
  const finish = (index: number) => act(async () => replies[index]!.resolve())
  return { fields, paste, finish, retain, uploads, show, replies, draft: () => expandComposerInput(dom.draft()!) }
}

it.each([0, 1])('retains both shared image gestures at the same caret when upload %i finishes first', async first => {
  const { fields, paste, finish, retain, uploads, draft } = await sharedImages()
  await paste(0, 7)
  await paste(1, 7)
  expect(retain).toHaveBeenCalledTimes(2)
  await finish(first)
  await finish(1 - first)
  const result = draft()
  expect(result.inputImages.map(item => item.upload)).toEqual(uploads)
  expect(result.text).toBe(`Alpha @${path(uploads[0]!.name)} @${path(uploads[1]!.name)} omega`)
  expect(result.inputImages.map(item => result.text.slice(item.start, item.end))).toEqual(uploads.map(item => '@' + path(item.name)))
  for (const field of fields) expect(projectComposerDocument(field.editor.state.doc).text).toBe(dom.draft())
  expect(document.querySelector('.composer-feedback')).toBeNull()
})

it.each([0, 1])('maps shared image bookmarks through typing at distinct positions when upload %i finishes first', async first => {
  const { fields, paste, finish, uploads, draft } = await sharedImages()
  await paste(0, 12)
  await paste(1, { from: 7, to: 9 })
  await act(async () => fields[0]!.editor.commands.insertContentAt(8, 'X'))
  await finish(first)
  expect(draft().inputImages.map(item => item.upload)).toEqual([uploads[first]])
  await finish(1 - first)
  expect(draft().text).toBe(`Alpha @${path(uploads[1]!.name)} oXmega @${path(uploads[0]!.name)} `)
  expect(draft().inputImages.map(item => item.upload)).toEqual([...uploads].reverse())
  await act(async () => fields[0]!.editor.commands.undo())
  expect(draft().text).toBe(`Alpha @${path(uploads[1]!.name)} oXmega`)
  await act(async () => fields[1]!.editor.commands.undo())
  expect(draft().text).toBe('Alpha oXmega')
})

it.each([0, 1])('keeps both pastes started on a shared history preview when upload %i finishes first', async first => {
  const { fields, paste, finish, uploads, draft } = await sharedImages()
  await act(async () => useAppStore.getState().recordAgentComposerHistory('agent-1', 'Past input'))
  await dom.press('ArrowUp')
  expect(fields.map(field => field.editor.getText())).toEqual(['Past input', 'Past input'])
  await paste(0, 6)
  await paste(1, 6)
  expect(draft().text).toBe('Alpha omega')
  await finish(first)
  await finish(1 - first)
  expect(draft().inputImages.map(item => item.upload)).toEqual(uploads)
  expect(draft().text).toBe(`Past @${path(uploads[0]!.name)} @${path(uploads[1]!.name)} input`)
  for (const field of fields) expect(projectComposerDocument(field.editor.state.doc).text).toBe(dom.draft())
  expect(document.querySelector('.composer-feedback')).toBeNull()
  await act(async () => fields[1 - first]!.editor.commands.undo())
  expect(draft().inputImages.map(item => item.upload)).toEqual([uploads[first]])
  await act(async () => fields[first]!.editor.commands.undo())
  expect(draft().text).toBe('Past input')
})

it.each([
  { preview: false, first: 0 }, { preview: false, first: 1 },
  { preview: true, first: 0 }, { preview: true, first: 1 }
])('resolves a shared paste inside a pending replacement in gesture order, preview=$preview, first=$first', async ({ preview, first }) => {
  const { fields, paste, finish, retain, uploads, draft } = await sharedImages()
  if (preview) {
    await act(async () => useAppStore.getState().recordAgentComposerHistory('agent-1', 'Past input'))
    await dom.press('ArrowUp')
  }
  const start = preview ? 6 : 7
  const before = preview ? 'Past ' : 'Alpha '
  const after = preview ? 'put' : 'ega'
  await paste(0, { from: start, to: start + 2 })
  await paste(1, start + 1)
  expect(retain).toHaveBeenCalledTimes(2)
  await finish(first)
  if (first === 1) expect(draft().text).toBe('Alpha omega')
  await finish(1 - first)
  expect(draft().text).toBe(`${before}@${path(uploads[0]!.name)} @${path(uploads[1]!.name)} ${after}`)
  expect(draft().inputImages.map(item => item.upload)).toEqual(uploads)
  for (const field of fields) expect(projectComposerDocument(field.editor.state.doc).text).toBe(dom.draft())
  await act(async () => fields[1]!.editor.commands.undo())
  expect(draft().text).toBe(`${before}@${path(uploads[0]!.name)} ${after}`)
  await act(async () => fields[0]!.editor.commands.undo())
  expect(draft().text).toBe(preview ? 'Past input' : 'Alpha omega')
})

it('reports a failed overlapping paste and lets a separate retry finish before the peer upload', async () => {
  const { paste, finish, uploads, draft } = await sharedImages()
  await paste(0, { from: 7, to: 9 })
  vi.mocked(api.ui.savePastedImage).mockRejectedValueOnce(new Error('Image save failed'))
  await paste(1, 8)
  expect(document.querySelector('.composer-feedback')?.textContent).toContain('Image save failed')
  expect(dom.container.querySelectorAll('.composer-paste-progress')[1]?.textContent).toBe('')
  await paste(1, 12)
  await finish(1)
  expect(draft().inputImages.map(item => item.upload)).toEqual([uploads[1]])
  await finish(0)
  expect(draft().inputImages.map(item => item.upload)).toEqual(uploads)
})

it.each([0, 1])('cancels overlapping paste %i after the inner paste is ready', async cancelled => {
  const { paste, finish, uploads, draft } = await sharedImages()
  await paste(0, { from: 7, to: 9 })
  await paste(1, 8)
  await finish(1)
  expect(draft().text).toBe('Alpha omega')
  await dom.click(`button[aria-label="Cancel ${uploads[cancelled]!.name}"]`)
  const progress = dom.container.querySelectorAll('.composer-paste-progress')
  expect(progress[cancelled]?.textContent).toBe('')
  await finish(0)
  expect(draft().inputImages.map(item => item.upload)).toEqual([uploads[1 - cancelled]])
  expect(draft().text).toBe(cancelled === 0 ? `Alpha o @${path(uploads[1]!.name)} mega` : `Alpha @${path(uploads[0]!.name)} ega`)
})

it('keeps a typed edit inside overlapping pastes when the inner paste is ready', async () => {
  const { fields, paste, finish, uploads, draft } = await sharedImages()
  await paste(0, { from: 7, to: 9 })
  await paste(1, 8)
  await finish(1)
  await act(async () => fields[0]!.editor.commands.insertContentAt(8, 'X'))
  await finish(0)
  expect(draft().text).toBe(`Alpha @${path(uploads[0]!.name)} o @${path(uploads[1]!.name)} Xmega`)
  await act(async () => fields[1]!.editor.commands.undo())
  await act(async () => fields[0]!.editor.commands.undo())
  expect(draft().text).toBe('Alpha oXmega')
})

it('separates a parked paste from a shared history preview with identical text', async () => {
  const { fields, paste, finish, uploads, draft } = await sharedImages()
  await paste(0, 7)
  await act(async () => useAppStore.getState().recordAgentComposerHistory('agent-1', 'Alpha omega'))
  await dom.press('ArrowUp')
  await paste(1, 7)
  await finish(0)
  expect(draft().inputImages.map(item => item.upload)).toEqual([uploads[0]])
  for (const field of fields) expect(projectComposerDocument(field.editor.state.doc).text).toBe('Alpha omega')
  await finish(1)
  expect(draft().inputImages.map(item => item.upload)).toEqual([uploads[1]])
  for (const field of fields) expect(projectComposerDocument(field.editor.state.doc).text).toBe(dom.draft())
})

it('retires a paste when navigating away from a shared preview and back', async () => {
  const { fields, paste, finish, uploads, draft } = await sharedImages()
  await act(async () => {
    useAppStore.getState().recordAgentComposerHistory('agent-1', 'Older input')
    useAppStore.getState().recordAgentComposerHistory('agent-1', 'Past input')
  })
  await dom.press('ArrowUp')
  await paste(0, 6)
  await dom.press('ArrowUp')
  expect(fields.map(field => field.editor.getText())).toEqual(['Older input', 'Older input'])
  await dom.press('ArrowDown')
  await paste(1, 6)
  await finish(1)
  await finish(0)
  expect(draft().text).toBe(`Past @${path(uploads[1]!.name)} input`)
  expect(draft().inputImages.map(item => item.upload)).toEqual([uploads[1]])
  await vi.waitFor(() => expect(document.querySelector('.composer-feedback')?.textContent).toContain('original draft was replaced'))
})

it('settles simultaneous shared image uploads in the parked draft without editing the history preview', async () => {
  const { fields, paste, uploads, replies, draft } = await sharedImages()
  await paste(0, 1)
  await paste(1, 1)
  await act(async () => useAppStore.getState().recordAgentComposerHistory('agent-1', 'Past input'))
  await dom.press('ArrowUp')
  expect(fields.map(field => field.editor.getText())).toEqual(['Past input', 'Past input'])
  await act(async () => { replies[1]!.resolve(); replies[0]!.resolve() })
  expect(fields.map(field => field.editor.getText())).toEqual(['Past input', 'Past input'])
  await dom.press('ArrowDown')
  expect(draft().inputImages.map(item => item.upload)).toEqual(uploads)
  for (const field of fields) expect(projectComposerDocument(field.editor.state.doc).text).toBe(dom.draft())
})

it('waits for composition in the other shared image editor before committing either upload', async () => {
  const { fields, paste, finish, uploads, draft } = await sharedImages()
  await paste(0, 7)
  await paste(1, 7)
  const peer = fields[1]!
  await act(async () => { peer.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
  await finish(0)
  await finish(1)
  expect(draft().text).toBe('Alpha omega')
  await act(async () => {
    peer.editor.commands.insertContent('拼音')
    peer.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '拼音' }))
  })
  expect(draft().text).toBe(`Alpha @${path(uploads[0]!.name)} @${path(uploads[1]!.name)} 拼音omega`)
  expect(draft().inputImages.map(item => item.upload)).toEqual(uploads)
})

it.each(['external', 'identical'])('retires both shared image bookmarks on an %s replacement even when the same text returns', async mode => {
  const { fields, paste, finish, draft } = await sharedImages()
  await paste(0, 7)
  await paste(1, 7)
  if (mode === 'identical') {
    await act(async () => replaceComposerDraft(fields[0]!.editor, draftDocument('Alpha omega')))
  } else {
    await act(async () => useAppStore.getState().setAgentComposerDraft('agent-1', 'Replacement'))
    await act(async () => useAppStore.getState().setAgentComposerDraft('agent-1', 'Alpha omega'))
  }
  await finish(1)
  await finish(0)
  expect(draft()).toEqual({ text: 'Alpha omega', inputImages: [] })
  await vi.waitFor(() => expect(document.querySelector('.composer-feedback')?.textContent).toContain('original draft was replaced'))
})

it('isolates shared image bookmarks when a view changes to an identical draft and back', async () => {
  const { show, paste, finish, uploads, draft } = await sharedImages()
  await paste(0, 7)
  await paste(1, 7)
  await show('neighbor')
  const peer = dom.container.querySelectorAll<ReturnType<typeof area>>('.tiptap')[1]!
  await act(async () => peer.editor.commands.insertContentAt(1, 'Other '))
  await show('agent-1')
  await finish(1)
  await finish(0)
  expect(draft().inputImages.map(item => item.upload)).toEqual([uploads[0]])
  expect(draft().text).toBe(`Alpha @${path(uploads[0]!.name)} omega`)
  expect(dom.draft('neighbor')).toBe('Other Alpha omega')
})

async function pendingPaste(launcher: boolean, selection: number | { from: number; to: number }) {
  const scope = await mount(launcher, 1400)
  const saving = Promise.withResolvers<string>()
  vi.spyOn(api.ui, 'savePastedImage').mockReturnValue(saving.promise)
  const { editor } = area()
  await act(async () => editor.commands.setTextSelection(selection))
  await gesture('paste', ['first.png'])
  await vi.waitFor(() => expect(api.ui.savePastedImage).toHaveBeenCalledOnce())
  return { scope, editor, saving, text: () => expandComposerInput(dom.draft(scope) ?? '').text,
    finish: () => act(async () => saving.resolve(path('first.png'))) }
}

it.each([false, true])('keeps typing beyond a reused space so the image path survives reopening, launcher=$0', async launcher => {
  const { editor, finish, text } = await pendingPaste(launcher, 6)
  await finish()
  expect(text()).toBe(`Alpha @${path('first.png')} omega`)
  await act(async () => editor.commands.insertContent('x'))
  expect(text()).toBe(`Alpha @${path('first.png')} xomega`)
  await act(async () => editor.commands.undo())
  expect(text()).toBe(`Alpha @${path('first.png')} omega`)
  await act(async () => editor.commands.undo())
  expect(text()).toBe('Alpha omega')
})

it.each([false, true])('protects typing within a pending selection and keeps one undo per receipt, launcher=$0', async launcher => {
  const { editor, finish, text } = await pendingPaste(launcher, { from: 7, to: 9 })
  await dom.press('Enter', { shiftKey: true })
  await act(async () => editor.commands.insertContent('NEXT'))
  expect(text()).toBe('Alpha \nNEXTega')
  await finish()
  expect(text()).toBe(`Alpha @${path('first.png')} \nNEXTega`)
  expect(editor.state.selection.$head.parentOffset).toBe(4)
  await act(async () => editor.commands.undo())
  expect(text()).toBe('Alpha \nNEXTega')
})

it('keeps an intervening edit inside the original replacement range', async () => {
  const { editor, finish, text } = await pendingPaste(false, { from: 7, to: 10 })
  await act(async () => { editor.commands.setTextSelection(8); editor.commands.insertContent('NEW') })
  await finish()
  expect(text()).toBe(`Alpha @${path('first.png')} oNEWmega`)
})

it.each(['cancel', 'save'])('keeps an adjacent preview and its cancellation after backspace, then %s', async action => {
  const { editor, finish, text } = await pendingPaste(false, 7)
  const tile = tiles()[0]!
  await act(async () => editor.commands.deleteRange({ from: 6, to: 7 }))
  expect(tiles()[0]).toBe(tile)
  await dom.press('Enter', { shiftKey: true })
  await act(async () => editor.commands.insertContent('NEXT'))
  if (action === 'cancel') await dom.click('[aria-label="Cancel first.png"]')
  await finish()
  expect(text()).toBe(action === 'cancel' ? 'Alpha\nNEXTomega' : `Alpha @${path('first.png')} \nNEXTomega`)
  expect(tiles()).toHaveLength(0)
})

it.each(['saved', 'failed', 'restored', 'adopted', 'same text'])('keeps a pending paste on the original draft across history: %s', async action => {
  const { editor, finish, text, saving, scope } = await pendingPaste(false, 1)
  const preview = action === 'same text' ? 'Alpha omega' : 'history body'
  await act(async () => useAppStore.getState().recordAgentComposerHistory(scope, preview))
  await dom.press('ArrowUp')
  expect(dom.editorText()).toBe(preview)
  expect(text()).toBe('Alpha omega')
  expect(tiles()).toHaveLength(0)
  if (action === 'adopted') {
    await act(async () => editor.commands.insertContent(' edited'))
    await finish()
    expect(text()).toBe('history body edited')
    expect(useAppStore.getState().agentComposerHistoryNavigation[scope]).toBeUndefined()
    return
  }
  if (action === 'restored') {
    await dom.press('ArrowDown')
    expect(tiles().map(tile => tile.title)).toEqual(['first.png'])
    await finish()
  } else {
    if (action === 'failed') await act(async () => saving.reject(new Error('save failed')))
    else await finish()
    expect(dom.editorText()).toBe(preview)
    const snapshot = useAppStore.persist.getOptions().partialize!(useAppStore.getState())
    const persisted = (snapshot as { agentComposerDrafts: Record<string, string> }).agentComposerDrafts
    expect(expandComposerInput(persisted[scope]!).text).toBe(action === 'failed' ? 'Alpha omega' : `@${path('first.png')} Alpha omega`)
    expect(persisted['other-1399']).toBe('preserved draft 1399')
    expect(tiles()).toHaveLength(0)
    await dom.press('ArrowDown')
  }
  const original = 'Alpha omega'
  expect(text()).toBe(action === 'failed' ? original : `@${path('first.png')} ${original}`)
  expect(tiles()).toHaveLength(0)
  await act(async () => editor.commands.undo())
  expect(text()).toBe(original)
  expect(useAppStore.getState().agentComposerDrafts['other-1399']).toBe('preserved draft 1399')
})

it.each(['commit', 'cancel'])('waits for a composition that began during saving before image %s', async action => {
  const { editor, finish, text } = await pendingPaste(false, 7)
  const input = area()
  await act(async () => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
  expect(editor.view.composing).toBe(true)
  await finish()
  expect(text()).toBe('Alpha omega')
  expect(tiles()).toHaveLength(1)
  if (action === 'cancel') await dom.click('[aria-label="Cancel first.png"]')
  await act(async () => {
    editor.commands.insertContent('拼音')
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '拼音' }))
  })
  expect(tiles()).toHaveLength(0)
  expect(text()).toBe(action === 'commit' ? `Alpha @${path('first.png')} 拼音omega` : 'Alpha 拼音omega')
})
