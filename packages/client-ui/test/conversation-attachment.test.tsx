import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'
import { ConversationAttachment, ConversationLink, ConversationQuote } from '../src/components/ConversationMessageCard.js'

const platform: ClientUiPlatform = { copyText: async () => true, overlayContainer: () => document.body,
  bindComposerFocus: () => () => {}, renderMessageAvatar: () => null, renderProjectIcon: () => null,
  renderProjectLabel: () => null, renderIcon: () => null }
let host: HTMLElement, root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
async function render(content: ReactNode) {
  await act(async () => root.render(<ClientUiProvider platform={platform}>{content}</ClientUiProvider>))
}
async function click(selector: string) {
  const button = document.querySelector<HTMLButtonElement>(selector)!
  await act(async () => { button.focus(); button.click() })
}

it('keeps navigation and opaque media separate from untrusted labels', async () => {
  const open = vi.fn(async () => {}), quote = vi.fn()
  await render(<>
    <ConversationLink href="file:///tmp/image.png" label="Offline" open={open} />
    <ConversationLink href="https://guest@example.invalid" label="Guest" open={open} />
    <ConversationLink href="https://example.invalid/notes" label="Notes" open={open}><mark>Notes</mark></ConversationLink>
    <ConversationQuote selected={false} title="Open thread" onOpen={quote}>Earlier message</ConversationQuote>
  </>)
  expect(host.querySelectorAll('[role=link]')).toHaveLength(1)
  expect(host.querySelector('[role=link] mark')?.textContent).toBe('Notes')
  expect(host.querySelector('[role=link]')?.getAttribute('aria-description')).toBe('example.invalid')
  expect(open).not.toHaveBeenCalled()
  await click('[role=link]')
  expect(open).toHaveBeenCalledWith('https://example.invalid/notes')
  await click('[title="Open thread"]')
  expect(quote).toHaveBeenCalledWith(host.querySelector('[title="Open thread"]'))
})

it('opens an authorized photo without another read, snapshots order, and retires a withdrawn sibling', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:initial')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const dataUrl = 'data:image/png;base64,AA=='
  const readImage = vi.fn(async () => ({ dataUrl }))
  const events = new EventTarget()
  const preview = new Blob(['image'], { type: 'image/png' })
  const card = (ids: string[], file?: Blob) => <ConversationAttachment kind="image" name="First" id="a"
    preview={file} busy={false} onPreview={vi.fn()} onSave={vi.fn()} onError={vi.fn()}
    images={{ readImage, references: ids.map(path => ({ path, text: path, label: 'Photo ' + path })),
      onWithdraw: (key, hide) => {
        events.addEventListener(key, hide)
        return () => events.removeEventListener(key, hide)
      } }} />
  await render(card(['a', 'b']))
  expect(host.querySelector('img')).toBeNull()
  await render(card(['a', 'b'], preview))
  await click('[title="Enlarge First"]')
  const image = () => document.querySelector('.md-conversation-image__full')?.getAttribute('src')
  expect(image()).toBe('blob:initial')
  expect(readImage).not.toHaveBeenCalled()
  await render(card(['z', 'a', 'b'], preview))
  await click('[aria-label="Next image"]')
  expect(readImage.mock.calls).toEqual([['b']])
  expect(image()).toBe(dataUrl)
  await act(async () => { events.dispatchEvent(new Event('b')) })
  expect(image()).toBeUndefined()
  expect(document.querySelector('.md-conversation-image__state')?.textContent).toContain('unavailable')
  await click('[aria-label="Previous image"]')
  expect(image()).toBe('blob:initial')
  await render(card(['a', 'b']))
  expect(image()).toBeUndefined()
  expect(revoke).toHaveBeenCalledWith('blob:initial')
})

it('shows the same failed media read once and keeps independent failures and retry actions', async () => {
  const onSave = vi.fn(), onPreview = vi.fn()
  const card = (saveError?: string) => <ConversationAttachment id="a" name="clip.mov" kind="video"
    onSave={onSave} onPreview={onPreview} onError={vi.fn()} busy={false}
    error="Source unavailable." saveError={saveError} />
  const alerts = () => [...host.querySelectorAll('[role=alert]')].map(row => row.textContent)
  await render(card('Source unavailable.'))
  expect(alerts()).toEqual(['Could not preview or save. Source unavailable.'])
  const buttons = host.querySelectorAll('button')
  await act(async () => { buttons.forEach(button => button.click()) })
  expect(onSave).toHaveBeenCalledOnce()
  expect(onPreview).toHaveBeenCalledOnce()
  await render(card('Target unavailable.'))
  expect(alerts()).toEqual(['Preview unavailable. Source unavailable.', 'Could not save. Target unavailable.'])
  await render(card())
  expect(alerts()).toEqual(['Preview unavailable. Source unavailable.'])
})
