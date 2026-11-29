import { fixturePath } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { conversationFiles } from '../src/lib/conversation-files.js'
import { ConversationMessage } from '../src/components/ConversationMessage.js'
import type { ConversationMessageProps } from '../src/components/ConversationMessage.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'
import { StaticConversationView as ConversationView } from '../../../apps/desktop/test/helpers/conversation-static-fixture'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const roots: ReturnType<typeof createRoot>[] = []
const platform: ClientUiPlatform = {
  copyText: async () => true, overlayContainer: () => document.body, bindComposerFocus: () => () => {},
  renderMessageAvatar: ({ name }) => <span>{name.slice(0, 1)}</span>,
  renderProjectIcon: project => <span>{project.name}</span>, renderProjectLabel: project => <span>{project.name}</span>,
  renderIcon: name => <span data-icon={name} />
}
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.replaceChildren() })
const text = '[Report](out/report.pdf) and `src/main.ts:7:3` ![Chart](out/chart.png) [Report again](out/report.pdf)'

it('indexes original explicit references and positions, with no guessed ownership or outside destinations', () => {
  const files = conversationFiles([{ kind: 'text', text }, { kind: 'resource', resourceType: 'file', reference: 'out/data.csv' }], fixturePath("project"))
  expect(files.map(file => [file.reference.path, file.reference.line, file.reference.column, file.kind])).toEqual([
    ['out/report.pdf', undefined, undefined, 'document'], ['src/main.ts', 7, 3, 'file'], ['out/chart.png', undefined, undefined, 'image'], ['out/data.csv', undefined, undefined, 'document']
  ])
  expect(conversationFiles([{ kind: 'text', text: '[photo](a.BMP) [icon](b.ico) [vector](c.svg) [disk](disk.dmg)' }], fixturePath("project"))
    .map(file => file.kind)).toEqual(['image', 'image', 'image', 'file'])
  expect(conversationFiles([{ kind: 'text', text: '[outside](../secret.txt) [remote](https://example.test/x.pdf) [encoded](..%2fsecret.txt) [script](javascript:alert(1))' }], fixturePath("project"))).toEqual([])
})

it('does not decorate quoted examples, fenced code, removed text or tool payloads as reply files', () => {
  const files = conversationFiles([{ kind: 'text', text: '> [example](secret.txt)\n\n```md\n[out](example.pdf)\n```\n\n~~[old](removed.txt)~~\n\n[actual](current.md)' },
    { kind: 'tool-result', name: 'tool', output: '[trace](trace.txt)', failed: false }], fixturePath("project"))
  expect(files.map(file => file.reference.path)).toEqual(['current.md'])
})

async function mount(props: Partial<ConversationMessageProps> = {}) {
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  const open = vi.fn()
  await act(async () => root.render(<ClientUiProvider platform={platform}><ConversationMessage messageId="reply-original" speaker={{ role: 'agent', id: 'same' }}
    conversationSessionId="same" status="complete" content={text} workspaceRoot={fixturePath("project")} openWorkspaceFile={open} {...props} /></ClientUiProvider>))
  return { container, open }
}

it('actual shared reply opens the exact original line and leaves original body copyable without reading files', async () => {
  const { container, open } = await mount()
  const items = [...container.querySelectorAll<HTMLButtonElement>('.conversation-file')]
  expect(items.map(item => item.getAttribute('aria-label'))).toEqual(['Open out/report.pdf', 'Open src/main.ts:7:3', 'Open out/chart.png'])
  expect(open).not.toHaveBeenCalled()
  expect(container.querySelector('.log-turn__text')?.textContent).toContain('Report')
  await act(async () => items[1]!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith('src/main.ts', { line: 7, column: 3 }, expect.objectContaining({ type: 'click', metaKey: false, ctrlKey: false }))
})

it.each([
  { speaker: { role: 'human' as const, id: 'person' } }, { status: 'streaming' as const },
  { status: 'failed' as const }, { status: 'unverified' as const }, { compact: true },
  { messagePhase: 'progress' as const }, { speaker: { role: 'agent' as const, id: 'peer' } }
])('preserves ordinary incoming/unfinished/compact/progress messages without a file-result claim: %j', async props => {
  const { container, open } = await mount(props)
  expect(container.querySelector('.log-turn__text')).not.toBeNull()
  expect(container.querySelector('.conversation-files')).toBeNull()
  expect(open).not.toHaveBeenCalled()
})

it('retains all explicit files in a compact disclosure instead of dropping a seventh result', async () => {
  const content = Array.from({ length: 8 }, (_, i) => `[file ${i}](out/${i}.md)`).join(' ')
  const { container } = await mount({ content })
  expect(container.querySelectorAll('.conversation-file')).toHaveLength(8)
  expect(container.querySelector('.conversation-files__more summary')?.textContent).toBe('2 more files')
  expect(container.querySelector('.conversation-files__more')?.hasAttribute('open')).toBe(false)
})

it('actual native reader indexes final Provider replies while unknown/progress/user records remain original', async () => {
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  const open = vi.fn()
  await act(async () => root.render(<ClientUiProvider platform={platform}><ConversationView sessionId="same"
    workspaceRoot={fixturePath("project")} openWorkspaceFile={open} page={{ agentSessionId: 'same', source: { providerId: 'codex', nativeSessionId: 'original-native' }, nextCursor: null, items: [
      { id: 'final', kind: 'assistant-message', messagePhase: 'final', contentParts: [{ kind: 'text', text: '[report](out/final.pdf)' }] },
      { id: 'unknown', kind: 'assistant-message', contentParts: [{ kind: 'text', text: '[unknown](out/unknown.pdf)' }] },
      { id: 'progress', kind: 'assistant-message', messagePhase: 'progress', completedAt: 1, contentParts: [{ kind: 'text', text: '[progress](out/progress.pdf)' }] },
      { id: 'completed', kind: 'assistant-message', completedAt: 2, contentParts: [{ kind: 'text', text: '[completed](out/completed.pdf)' }] },
      { id: 'user', kind: 'user-message', messagePhase: 'final', contentParts: [{ kind: 'text', text: '[input](out/input.pdf)' }] }
    ] }} /></ClientUiProvider>))
  expect([...container.querySelectorAll('.conversation-file')].map(item => item.getAttribute('aria-label'))).toEqual(['Open out/final.pdf', 'Open out/completed.pdf'])
  expect(container.querySelectorAll('.log-turn__text')).toHaveLength(5)
  expect(open).not.toHaveBeenCalled()
})

it('distinguishes files with the same name and copies only the exact path without opening it', async () => {
  const clipboard = vi.spyOn(platform, 'copyText').mockResolvedValue(true)
  try {
    const { container, open } = await mount({ content: '[a](one/notes.CSV) [b](two/notes.CSV) `src/main.ts:7:3` [archive](one/build.tar.gz)' })
    const files = [...container.querySelectorAll('.conversation-files__item')]
    expect(files.map(row => row.querySelector('.conversation-file__path')?.textContent)).toEqual(['one/', 'two/', 'src/', 'one/'])
    expect(files.map(row => row.querySelector('.conversation-file-visual svg')?.getAttribute('data-semantic-icon')))
      .toEqual(['file.spreadsheet', 'file.spreadsheet', 'file.code', 'file.archive'])
    const copy = files[1]!.querySelector<HTMLButtonElement>('button[aria-label="Copy path two/notes.CSV"]')!
    await act(async () => copy.click())
    expect(clipboard).toHaveBeenCalledExactlyOnceWith('two/notes.CSV', expect.any(Function))
    expect(copy.getAttribute('data-copy-state')).toBe('copied')
    expect(files[0]!.querySelector('.content-copy')?.getAttribute('data-copy-state')).toBe('idle')
    await act(async () => files[2]!.querySelector<HTMLButtonElement>('.conversation-file__copy')!.click())
    expect(clipboard).toHaveBeenLastCalledWith('src/main.ts', expect.any(Function))
    expect(open).not.toHaveBeenCalled()
    await act(async () => { files[2]!.querySelector('.conversation-file')!.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })) })
    expect(open).toHaveBeenCalledExactlyOnceWith('src/main.ts', { line: 7, column: 3 }, expect.objectContaining({ metaKey: true }))
  } finally { clipboard.mockRestore() }
})

it('takes attachment names from the original label only and never fetches to classify or copy', async () => {
  const read = vi.fn()
  const clipboard = vi.spyOn(platform, 'copyText').mockResolvedValue(true)
  try {
    const { container, open } = await mount({ speaker: { role: 'human', id: 'owner' },
      nativeResourceRecord: { source: { providerId: 'codex', nativeSessionId: 'same' }, recordId: 'm' },
      readHistoryResource: read, content: [
        { kind: 'resource', resourceType: 'file', reference: 'opaque/other.zip', label: 'Slides.PPTX' },
        { kind: 'resource', resourceType: 'file', reference: 'opaque/other.csv' }
      ] })
    const files = [...container.querySelectorAll('.conversation-resource-file')]
    expect(files.map(row => row.querySelector('.conversation-file-visual svg')?.getAttribute('data-semantic-icon')))
      .toEqual(['file.presentation', 'file.generic'])
    expect(files[0]!.querySelector('.conversation-resource-file__name')?.textContent).toBe('Slides.PPTX')
    expect(files[1]!.textContent).toContain('Original name unavailable')
    expect(container.textContent).not.toContain('opaque/')
    await act(async () => { files[0]!.querySelector('summary')!.click() })
    await act(async () => files[0]!.querySelector<HTMLButtonElement>('[aria-label="Copy file reference"]')!.click())
    expect(clipboard).toHaveBeenCalledExactlyOnceWith('opaque/other.zip', expect.any(Function))
    expect(open).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
  } finally { clipboard.mockRestore() }
})

function trackVisibleFiles() {
  const observers = new Map<Element, (visible: boolean) => void>()
  vi.stubGlobal('IntersectionObserver', class {
    private target?: Element
    constructor(private notify: (entries: { target: Element; isIntersecting: boolean }[]) => void) {}
    observe(target: Element) {
      this.target = target
      observers.set(target, isIntersecting => this.notify([{ target, isIntersecting }]))
    }
    disconnect() { if (this.target) observers.delete(this.target) }
  })
  return observers
}

it('only mounts a visible Markdown bitmap and keeps the original click when decoding fails', async () => {
  const observers = trackVisibleFiles()
  try {
    const renderThumbnail = vi.fn((_path: string, image: (src: string) => React.ReactNode) => image('blob:fixture'))
    const open = Object.assign(vi.fn(), { renderThumbnail })
    const { container } = await mount({ openWorkspaceFile: open, content: [
      { kind: 'text', text: '[logo](out/logo.PNG) [installer](app.DMG) [vector](out/drawing.svg) [remote](https://example.test/photo.png)' },
      { kind: 'resource', resourceType: 'file', reference: 'opaque/image.png', label: 'image.png' },
      { kind: 'text', text: Array.from({ length: 100 }, (_, i) => '[note](out/notes-' + i + '.md)').join(' ') }
    ] })
    const rows = [...container.querySelectorAll('.conversation-files__item')]
    expect(rows).toHaveLength(104)
    expect(rows[1]!.querySelector('svg')?.getAttribute('data-semantic-icon')).toBe('object.disk')
    expect([...observers.keys()].filter(n => n.matches('.conversation-file-visual'))).toHaveLength(1)
    const show = observers.get(rows[0]!.querySelector('.conversation-file-visual')!)!
    expect(renderThumbnail).not.toHaveBeenCalled()
    await act(async () => show(true))
    expect(renderThumbnail).toHaveBeenCalledExactlyOnceWith('out/logo.PNG', expect.any(Function))
    const image = rows[0]!.querySelector('img')!
    await act(async () => image.dispatchEvent(new Event('error')))
    expect(image.getAttribute('data-loaded')).toBe('false')
    expect(rows[0]!.querySelector('svg')?.getAttribute('data-semantic-icon')).toBe('file.image')
    await act(async () => rows[0]!.querySelector<HTMLButtonElement>('.conversation-file')!.click())
    expect(open).toHaveBeenCalledExactlyOnceWith('out/logo.PNG', undefined, expect.anything())
    await act(async () => show(false))
    expect(rows[0]!.querySelector('img')).toBeNull()
  } finally { vi.unstubAllGlobals() }
})

it('keeps collapsed image lists searchable without observing every hidden file', async () => {
  const observers = trackVisibleFiles()
  try {
    const renderThumbnail = vi.fn((_path: string, image: (src: string) => React.ReactNode) => image('blob:visible'))
    const open = Object.assign(vi.fn(), { renderThumbnail })
    const { container } = await mount({ openWorkspaceFile: open,
      content: Array.from({ length: 106 }, (_, i) => '[image](out/image-' + i + '.png)').join(' ') })
    const details = container.querySelector<HTMLDetailsElement>('.conversation-files__more')!
    const observing = () => [...observers.keys()].filter(n => n.matches('.conversation-file-visual')).length
    const toggle = (expanded: boolean) => act(async () => {
      details.open = expanded
      details.dispatchEvent(new Event('toggle'))
    })
    expect(details.textContent).toContain('image-105.png')
    expect(observing()).toBe(6)
    expect(renderThumbnail).not.toHaveBeenCalled()
    await toggle(true)
    expect(observing()).toBe(106)
    const first = details.querySelector('.conversation-file-visual')!
    await act(async () => observers.get(first)!(true))
    expect(renderThumbnail).toHaveBeenCalledExactlyOnceWith('out/image-6.png', expect.any(Function))
    expect(first.querySelector('img')).not.toBeNull()
    await toggle(false)
    expect(observing()).toBe(6)
    expect(details.querySelector('img')).toBeNull()
    expect(open).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
})

it('shows local file URI images inline in an actual reply, preserving file and enclosing link actions', async () => {
  const observers = trackVisibleFiles()
  try {
    const base = 'file://' + fixturePath('project')
    const renderThumbnail = vi.fn((_path: string, image: (src: string) => React.ReactNode) => image('blob:workspace'))
    const open = Object.assign(vi.fn(), { renderThumbnail })
    const { container } = await mount({ openWorkspaceFile: open, content: [
      '![Map](<' + base + '/.proof/Map%20view.png>)',
      '[![List](out/list.jpg)](<' + base + '/settings.png>)',
      '[Settings](<' + base + '/settings.png>)',
      '![outside](file:///elsewhere/a.png) ![network](file://other/project/b.png) ![html](<out/unknown.svg>)'
    ].join('\n\n') })
    const refs = [...container.querySelectorAll<HTMLElement>('.md-workspace-image')]
    expect(refs).toHaveLength(2)
    expect(renderThumbnail).not.toHaveBeenCalled()
    await act(async () => { for (const ref of refs) observers.get(ref)!(true) })
    expect([...container.querySelectorAll<HTMLImageElement>('.md-workspace-image img')].map(img => [img.alt, img.getAttribute('src')]))
      .toEqual([['Map', 'blob:workspace'], ['List', 'blob:workspace']])
    expect(renderThumbnail.mock.calls.map(([path]) => path)).toEqual(['.proof/Map view.png', 'out/list.jpg'])
    expect(container.querySelector('a button,button button')).toBeNull()
    await act(async () => refs[0]!.querySelector('img')!.click())
    expect(open).toHaveBeenLastCalledWith('.proof/Map view.png', undefined, expect.anything())
    await act(async () => refs[1]!.querySelector('img')!.click())
    expect(open).toHaveBeenLastCalledWith('settings.png', undefined, expect.anything())
    await act(async () => { for (const ref of refs) observers.get(ref)!(false) })
    expect(container.querySelector('.md-workspace-image img')).toBeNull()
  } finally { vi.unstubAllGlobals() }
})

it('resolves local file URIs once within the original workspace, without authority or separator tricks', () => {
  const root = fixturePath('project')
  const refs = ['file://localhost' + root + '/out/列表.png', 'file://' + root + '/out/%252F.png',
    'file://' + root + '/%2e%2e/secret.png', 'file://' + root + '/out%2fsecret.png',
    'file://' + root + '/out%5Csecret.png', 'file://' + root + '/out.png?q',
    'file://other' + root + '/out.png', 'file://' + root + '-other/foo.png', 'file:////host/foo.png']
  const files = conversationFiles([{ kind: 'text', text: refs.map(url => '![Preview](<' + url + '>)').join('\n\n') }], root)
  expect(files.map(f => f.reference.path)).toEqual(['out/列表.png', 'out/%2F.png'])
})
