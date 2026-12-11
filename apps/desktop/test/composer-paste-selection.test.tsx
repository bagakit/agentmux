const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { expect, it, vi } from 'vitest'
import { expandComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const path = 'home//.agentmux/pasted/shot.png'
function editor(): Editor {
  const element = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')
  expect(element).not.toBeNull()
  expect(element!.editor).toBeDefined()
  return element!.editor
}
async function mount(launcher = false, draft = 'alpha omega') {
  await act(async () => { useAppStore.setState({ agentComposerDrafts: { 'agent-1': draft, region: draft } }) })
  if (launcher) {
    useAppStore.setState({ tabs: { launcher: createWorkbenchTab('launcher', { regionId: 'region', kind: 'launcher', workspaceId: 'workspace' }) }, activeWorkspaceId: 'workspace' })
    await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId="region" />)
  } else await dom.render(<AgentSessionComposer sessionId="agent-1" />)
}
async function select(from: number, to = from) {
  await act(async () => { editor().commands.setTextSelection({ from, to }) })
}
async function paste(text: string, image = false) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  const file = new File([new Uint8Array([1, 2, 3])], 'paste.png', { type: 'image/png' })
  Object.defineProperty(event, 'clipboardData', { value: {
    items: image ? [{ kind: 'file', type: 'image/png', getAsFile: () => file }] : [],
    getData: () => text
  } })
  await act(async () => { dom.container.querySelector('.tiptap')!.dispatchEvent(event) })
  return event
}

it.each([false, true])('plain text inserts at the caret in Agent/Launcher %s without replacing the draft', async (launcher) => {
  await mount(launcher)
  await select(7)
  const event = await paste('new ')
  expect(event.defaultPrevented).toBe(true)
  expect(dom.draft(launcher ? 'region' : 'agent-1')).toBe('alpha new omega')
  expect(editor().state.selection.from).toBe(11)
  await act(async () => { editor().commands.undo() })
  expect(dom.draft(launcher ? 'region' : 'agent-1')).toBe('alpha omega')
})

it('multiline paste replaces only the real selection and preserves both surrounding edges', async () => {
  await mount()
  await select(3, 9)
  await paste('ONE\nTWO')
  expect(dom.draft()).toBe('alONE\nTWOega')
})

it.each([false, true])('applies the saved long paste preference only to future pastes in Agent/Launcher %s', async launcher => {
  await mount(launcher, '')
  const original = editor()
  const setDefault = async (value: boolean) => {
    await act(async () => { useAppStore.setState(state => ({ config: { ...state.config!, messageToolCollapseLongPastes: value } })) })
    expect(editor()).toBe(original)
  }
  const expanded = () => dom.container.querySelector('.composer-long-paste-toggle')?.getAttribute('aria-expanded')
  await setDefault(false)
  const text = 'one\ntwo\n\nfour\nfive\nsix'
  await paste(text)
  expect(expanded()).toBe('true')
  expect(original.view.dom.querySelector('.composer-long-paste-toggle')?.closest('p')).toBe(original.view.dom.lastElementChild)
  expect(dom.container.querySelectorAll('.composer-long-paste-hidden')).toHaveLength(0)
  const caret = original.state.selection.head
  await setDefault(true)
  expect(expanded()).toBe('true')
  await dom.click('[aria-label="Collapse full text"]')
  expect(expanded()).toBe('false')
  await setDefault(false)
  expect(expanded()).toBe('false')
  await dom.click('[aria-label="View full text"]')
  expect(original.state.selection.head).toBe(caret)
  expect(dom.draft(launcher ? 'region' : 'agent-1')).toBe(text)
  await act(async () => { original.commands.undo() })
  expect(dom.draft(launcher ? 'region' : 'agent-1')).toBe('')
  await setDefault(true)
  await paste(text)
  expect(expanded()).toBe('false')
})

it.each([false, true])('pastes rich paragraph boundaries once but preserves plain and explicit blank lines in Agent/Launcher %s', async launcher => {
  await mount(launcher)
  const lines = ['问题', '选项一', '选项二', '选项三', '选项四']
  const doubled = lines.join('\r\n\r\n')
  const html = lines.map(line => '<p>' + line + '</p>').join('')
  for (const [plain, rich, expected] of [
    [doubled, html, lines.join('\n')],
    [doubled, '', lines.join('\n\n')],
    ['甲\n\n乙', '<p>甲</p><p></p><p>乙</p>', '甲\n\n乙'],
    ['A\n\nB', '<p>X</p><p>Y</p>', 'A\n\nB']
  ] as const) {
    await select(7)
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { items: [], types: rich ? ['text/plain','text/html'] : ['text/plain'],
      getData: (kind: string) => kind === 'text/plain' ? plain : kind === 'text/html' ? rich : '' } })
    await act(async () => { editor().view.dom.dispatchEvent(event) })
    expect(dom.draft(launcher ? 'region' : 'agent-1')).toBe('alpha ' + expected + 'omega')
    expect(editor().state.doc.childCount).toBe(expected.split('\n').length)
    await act(async () => { editor().commands.undo() })
  }
})

it.each([false, true])('long paste exposes the shared readable draft marker and restores the original draft after Undo in Agent/Launcher %s', async launcher => {
  await mount(launcher)
  await select(7)
  const long = Array.from({ length: 7 }, (_, index) => `long line ${index}`).join('\n')
  await paste(long)
  const id = launcher ? 'region' : 'agent-1'
  expect(dom.draft(id)).toBe(`alpha ${long}omega`)
  const selection = editor().state.selection.toJSON()
  const pasteCaret = editor().state.selection.from
  const viewButton = dom.container.querySelector<HTMLButtonElement>('[aria-label="View full text"]')
  expect(viewButton).not.toBeNull()
  expect(viewButton?.closest('.composer-long-paste-hidden')).toBeNull()
  expect(dom.container.querySelectorAll('.composer-long-paste-hidden').length).toBeGreaterThan(0)
  await dom.click('[aria-label="View full text"]')
  expect(dom.container.querySelector<HTMLButtonElement>('[aria-label="Collapse full text"]')?.getAttribute('aria-expanded')).toBe('true')
  expect(dom.container.querySelectorAll('.composer-long-paste-hidden')).toHaveLength(0)
  expect(editor().state.selection.toJSON()).toEqual(selection)
  await dom.click('[aria-label="Collapse full text"]')
  expect(dom.container.querySelectorAll('.composer-long-paste-hidden').length).toBeGreaterThan(0)
  expect(editor().state.selection.toJSON()).toEqual(selection)
  await act(async () => { editor().commands.setTextSelection({ from: pasteCaret - 20, to: pasteCaret - 10 }) })
  expect(dom.container.querySelectorAll('.composer-long-paste-hidden')).toHaveLength(0)
  await act(async () => { editor().commands.setTextSelection(pasteCaret) })
  expect(dom.container.querySelector('[aria-label="Collapse full text"]')).not.toBeNull()
  await dom.click('[aria-label="Collapse full text"]')
  expect(dom.container.querySelectorAll('.composer-long-paste-hidden').length).toBeGreaterThan(0)
  await act(async () => { editor().commands.insertContent(' tail') })
  expect(dom.draft(id)).toBe(`alpha ${long} tailomega`)
  expect(dom.container.querySelectorAll('.composer-long-paste-hidden').length).toBeGreaterThan(0)
  await act(async () => { expect(editor().commands.undo()).toBe(true) })
  expect(dom.draft(id)).toBe(`alpha ${long}omega`)
  await act(async () => { expect(editor().commands.redo()).toBe(true) })
  expect(dom.draft(id)).toBe(`alpha ${long} tailomega`)
  await act(async () => { expect(editor().commands.undo()).toBe(true); expect(editor().commands.undo()).toBe(true) })
  expect(dom.draft(id)).toBe('alpha omega')
  expect(dom.container.querySelector('[aria-label="View full text"]')).toBeNull()
})

it('marks the pasted range for a long single paragraph without treating a seeded draft as pasted', async () => {
  const seeded = 'seeded draft '.repeat(40)
  await mount(false, seeded)
  expect(dom.container.querySelector('[aria-label="View full text"]')).toBeNull()
  await mount()
  await select(7)
  await paste('x'.repeat(320))
  expect(dom.container.querySelector('[aria-label="View full text"]')).not.toBeNull()
  expect(dom.container.querySelectorAll('.composer-long-paste-hidden').length).toBeGreaterThan(0)
})

it('uses the documented six-line and 320-position disclosure boundaries', async () => {
  await mount()
  await select(7)
  await paste('a\nb\nc\nd\ne')
  expect(dom.container.querySelector('[aria-label="View full text"]')).toBeNull()

  await mount()
  await select(7)
  await paste('a\nb\nc\nd\ne\nf')
  expect(dom.container.querySelector('[aria-label="View full text"]')).not.toBeNull()

  await mount()
  await select(7)
  await paste('x'.repeat(319))
  expect(dom.container.querySelector('[aria-label="View full text"]')).toBeNull()

  await mount()
  await select(7)
  await paste('x'.repeat(320))
  expect(dom.container.querySelector('[aria-label="View full text"]')).not.toBeNull()
})

it('does not add long-text disclosure to a single uploaded image reference', async () => {
  let saved!: (path: string) => void
  vi.spyOn(api.ui, 'savePastedImage').mockImplementation(() => new Promise(resolve => { saved = resolve }))
  await mount()
  await select(7)
  await paste('', true)
  await vi.waitFor(() => expect(saved).toBeTypeOf('function'))
  await act(async () => saved(`home/.agentmux/${'x'.repeat(320)}.png`))
  expect(dom.container.querySelector('[aria-label="View full text"]')).toBeNull()
})

it('HTML without an image continues through the original editor paste transaction', async () => {
  await mount()
  await select(7)
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { items: [], getData: (kind: string) => kind === 'text/html' ? '<p>new </p>' : '' } })
  await act(async () => { dom.container.querySelector('.tiptap')!.dispatchEvent(event) })
  expect(dom.draft()).toBe('alpha newomega')
  expect(dom.container.querySelector('.composer-paste-progress')?.textContent).toBe('')
  await act(async () => editor().commands.undo())
  expect(dom.draft()).toBe('alpha omega')
})

it('a paste during IME composition leaves the active edit and original image handler alone', async () => {
  const save = vi.spyOn(api.ui, 'savePastedImage')
  await mount()
  const input = dom.container.querySelector('.tiptap')!
  await act(async () => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '正在输入' })) })
  expect(editor().view.composing).toBe(true)
  await paste('', true)
  await act(async () => new Promise(resolve => queueMicrotask(resolve)))
  expect(dom.draft()).toBe('alpha omega')
  expect(save).not.toHaveBeenCalled()
  expect(dom.container.querySelector('.composer-paste-progress')?.textContent).toBe('')
  await act(async () => { input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' })) })
})

it.each([false, true])('IME candidate confirmation never submits the current Session or Launcher draft', async launcher => {
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  await mount(launcher)
  const input = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!
  const before = dom.draft(launcher ? 'region' : 'agent-1')
  await act(async () => {
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'zh' }))
    input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'zhong' }))
    input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true
    }))
  })
  expect(submit).not.toHaveBeenCalled()
  expect(launch).not.toHaveBeenCalled()
  expect(dom.draft(launcher ? 'region' : 'agent-1')).toBe(before)
  await act(async () => { input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' })) })
})

it('an empty clipboard does not delete the selection', async () => {
  await mount()
  await select(3, 9)
  await paste('')
  expect(dom.draft()).toBe('alpha omega')
})

it('a pasted image reference is an inline preview at the selected position', async () => {
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue(null)
  await mount()
  await select(7)
  await paste(`@${path} `)
  expect(dom.draft()).toBe(`alpha @${path} omega`)
  expect(dom.container.querySelector('.composer-image')).not.toBeNull()
})

it.each([false, true])('async image bytes replace the mapped selection while preserving edits and the newer caret in Agent/Launcher %s', async launcher => {
  let saved!: (path: string) => void
  vi.spyOn(api.ui, 'savePastedImage').mockImplementation(() => new Promise((resolve) => { saved = resolve }))
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue(null)
  await mount(launcher)
  await select(7, 9)
  await paste('', true)
  await vi.waitFor(() => expect(saved).toBeTypeOf('function'))
  const id = launcher ? 'region' : 'agent-1'
  expect(dom.container.querySelector('.composer-paste-progress')?.textContent).toBe('Preparing image attachment…')
  expect(dom.draft(id)).toBe('alpha omega')
  await act(async () => {
    editor().commands.insertContentAt(1, 'new ')
    editor().commands.setTextSelection(editor().state.doc.content.size - 1)
    editor().commands.insertContent(' tail')
  })
  await act(async () => saved(path))
  expect(dom.draft(id)).toBe(`new alpha @${path} ega tail`)
  expect(dom.container.querySelector('.composer-paste-progress')?.textContent).toBe('')
  expect(editor().state.selection.from).toBe(editor().state.doc.content.size - 1)
})

it.each([false, true])('file picker preserves its captured insertion and newer edits in Agent/Launcher %s', async (launcher) => {
  let chosen!: (paths: string[]) => void
  vi.spyOn(api.ui, 'chooseFiles').mockImplementation(() => new Promise((resolve) => { chosen = resolve }))
  await mount(launcher)
  await select(7)
  if (!launcher) await dom.click('.composer-tool--mode')
  await dom.click(launcher ? '[aria-label="Reference files for the Agent"]' : '[aria-label="Reference files for the Agent to read"]')
  await act(async () => { editor().commands.insertContentAt(1, 'new ') })
  await act(async () => chosen([_hygiene_fixturePath("repo/a.ts"), _hygiene_fixturePath("repo/b.ts")]))
  expect(expandComposerInput(dom.draft(launcher ? 'region' : 'agent-1')!).text).toBe('new alpha @a.ts @b.ts omega')
})

it.each([false, true])('file drag inserts at the drop caret and remains undoable in Agent/Launcher %s', async launcher => {
  vi.spyOn(api.ui, 'pathForFile').mockImplementation(file => _hygiene_fixturePath(`repo/${file.name}`))
  await mount(launcher)
  const area = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!
  await select(1, 6)
  vi.spyOn(area.editor.view, 'posAtCoords').mockReturnValue({ pos: 7, inside: 0 })
  const files = [
    new File(['a'], 'a.ts', { type: 'text/plain' }),
    new File(['b'], 'b.ts', { type: 'text/plain' })
  ]
  const event = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 30, clientY: 20 })
  Object.defineProperty(event, 'dataTransfer', { value: { files, types: ['Files'], getData: () => '' } })
  await act(async () => { area.dispatchEvent(event) })
  expect(event.defaultPrevented).toBe(true)
  const owner = launcher ? 'region' : 'agent-1'
  const expected = ['alpha', ...files.map(file => `@${file.name}`), 'omega'].join(' ')
  await vi.waitFor(() => expect(expandComposerInput(dom.draft(owner)!).text).toBe(expected))
  expect(area.editor.state.selection.from).toBeGreaterThan(7)
  await act(async () => { expect(area.editor.commands.undo()).toBe(true) })
  expect(dom.draft(owner)).toBe('alpha omega')
})

it('capture inserts into the selection rather than appending after the whole draft', async () => {
  vi.spyOn(api.ui, 'captureScreenshot').mockResolvedValue(path)
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue(null)
  await mount()
  await select(7, 12)
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Capture a screen region"]')
  expect(dom.draft()).toBe(`alpha @${path} `)
})

it.each([false, true])('screenshot success preserves existing attachments and edits made while selecting in Agent/Launcher %s', async (launcher) => {
  let captured!: (path: string) => void
  vi.spyOn(api.ui, 'captureScreenshot').mockImplementationOnce(() => new Promise((done) => { captured = done }))
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue(null)
  await mount(launcher)
  await act(async () => editor().commands.insertContentAt(editor().state.doc.content.size - 1, (" @" + _hygiene_fixturePath("repo/existing.png") + " ")))
  await select(7, 9)
  if (!launcher) await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Capture a screen region"]')
  expect(dom.container.querySelector('.tiptap')?.getAttribute('contenteditable')).toBe('true')
  await act(async () => { editor().commands.insertContentAt(1, 'new '); editor().commands.setTextSelection(1) })
  await act(async () => captured(path))
  expect(dom.draft(launcher ? 'region' : 'agent-1')).toBe(("new alpha @" + (path) + (" ega @" + _hygiene_fixturePath("repo/existing.png") + " ")))
  expect(editor().state.selection.from).toBe(1)
})

const image = '@' + _hygiene_fixturePath('home/.agentmux/pasted/shot.png')
it.each([
  { seed: '前文后文', from: 3, to: 3, left: '前文', right: '后文' },
  { seed: 'a😀b\ncde', from: 4, to: 8, left: 'a😀', right: 'de' },
  { seed: `${image} tail`, from: 2, to: 2, left: image, right: ' tail' },
  { seed: `left ${image}`, from: 6, to: 6, left: 'left ', right: image },
])('opens an editable line at the exact selection in "$seed"', async ({ seed, from, to, left, right }) => {
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue(null)
  useAppStore.setState({ agentComposerDrafts: { 'agent-1': seed } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  if (seed.includes(image)) expect(dom.container.querySelectorAll('.composer-image')).toHaveLength(1)
  await select(from, to)
  await dom.press('Enter', { shiftKey: true })
  expect(dom.draft()).toBe(left + '\n' + right)
  expect(editor().state.selection.$head.parentOffset).toBe(0)
  await dom.press('Enter', { shiftKey: true })
  await act(async () => editor().commands.insertContent('新'))
  expect(dom.draft()).toBe(left + '\n\n新' + right)
  await act(async () => editor().commands.undo())
  expect(dom.draft()).toBe(seed)
})

it.each([false, true])('cross-paragraph replacement keeps an image boundary, caret and undo/redo in Agent/Launcher %s', async launcher => {
  const image = '@' + _hygiene_fixturePath('home/.agentmux/pasted/shot.png')
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue(null)
  const seed = `${image}\none two\nthree tail`
  await mount(launcher, seed)
  const area = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!
  const start = { value: -1 }, end = { value: -1 }
  area.editor.state.doc.descendants((node, position) => {
    if (!node.isText) return
    if (node.text === 'one two') start.value = position
    if (node.text === 'three tail') end.value = position + 'three'.length
  })
  expect(start.value).toBeGreaterThan(0)
  expect(end.value).toBeGreaterThan(start.value)
  await act(async () => {
    area.editor.commands.setTextSelection({ from: start.value, to: end.value })
    area.editor.commands.focus()
  })
  const pasted = await paste('替换\n新')
  expect(pasted.defaultPrevented).toBe(true)
  const owner = launcher ? 'region' : 'agent-1'
  expect(dom.draft(owner)).toBe(`${image}\n替换\n新 tail`)
  expect(document.activeElement).toBe(area)
  expect(area.editor.state.selection.empty).toBe(true)
  expect(area.editor.state.selection.$head.index(0)).toBe(2)
  expect(area.editor.state.selection.$head.parentOffset).toBe(1)
  expect(area.editor.state.doc.childCount).toBe(3)
  expect(area.editor.state.doc.child(1).textContent).toBe('替换')
  expect(area.editor.state.doc.child(2).textContent).toBe('新 tail')
  expect(area.editor.state.selection.$from.parent.textContent.slice(area.editor.state.selection.$from.parentOffset)).toBe(' tail')
  await act(async () => { expect(area.editor.commands.undo()).toBe(true) })
  expect(dom.draft(owner)).toBe(seed)
  await act(async () => { expect(area.editor.commands.redo()).toBe(true) })
  expect(dom.draft(owner)).toBe(`${image}\n替换\n新 tail`)
  expect(area.editor.state.selection.empty).toBe(true)
  expect(area.editor.state.selection.$head.index(0)).toBe(2)
  expect(area.editor.state.selection.$head.parentOffset).toBe(1)
  expect(area.editor.state.doc.childCount).toBe(3)
  expect(area.editor.state.doc.child(1).textContent).toBe('替换')
  expect(area.editor.state.doc.child(2).textContent).toBe('新 tail')
  expect(area.editor.state.selection.$from.parent.textContent.slice(area.editor.state.selection.$from.parentOffset)).toBe(' tail')
})
