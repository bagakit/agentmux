// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HumanSource, UserContextResultMap } from '@agentmux/core'
import { api } from '../src/renderer/src/lib/api'
import { HumanMessage, messageLabel } from '../src/renderer/src/components/human-context/HumanMessage'
import { ExpandedMessageGallery } from '../src/renderer/src/components/human-context/MessageAttachments'
import { MessageMediaSession, MessageMediaScope, mediaRevision, messageLinks } from '../src/renderer/src/components/human-context/MessageContent'
import { MessageTimeline } from '../src/renderer/src/components/human-context/MessageTimeline'
import type { Message } from '../src/renderer/src/components/human-context/inboxPages'
import { composerDOM } from './helpers/composer-dom-fixture'
import { deferred } from './helpers/deferred'

afterEach(() => { vi.unstubAllGlobals() })
const dom = composerDOM()
const source = { adapterId: 'example', accountId: 'member', channelId: 'room' }
const photo = (sequence: number): Message => ({ id: 'image-' + sequence, at: sequence * 1000, senderId: 'author',
  sequence, truncated: false, kind: 'image', text: 'Photo',
  parts: [{ kind: 'image', name: 'photo.png', resourceId: 'photo' }], resources: ['photo'] })
const input = (sequence: number) => ({ source, sequence, resourceId: 'photo' })
const data = (sequence: number) => ({ ...input(sequence), mimeType: 'image/png', base64: 'AQ==' })
const read = vi.fn<() => Promise<UserContextResultMap['context.resource']>>()
beforeEach(() => {
  read.mockReset()
  vi.spyOn(api.userContext, 'call').mockImplementation(async (method) => {
    if (method !== 'context.resource') throw Error('Unexpected background request')
    return await read() as UserContextResultMap[typeof method]
  })
})
async function render(rows: Message[], revision = 'v1') {
  await dom.render(<MessageMediaScope rows={rows} source={source} revision={revision}>
    {rows.map((event, index) => <div key={index} data-index={index}>
      <HumanMessage source={source} event={event} revision={revision} self={undefined} continuation={false} />
    </div>)}
  </MessageMediaScope>)
}

it('projects readable mentions, literal markup and identical safe addresses for reading, search, copying and resources', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const event: Message = { id: 'm', sequence: 1, senderId: 'member', kind: 'text', at: 1, truncated: false,
    text: '@_user_1', parts: [
      { kind: 'text', text: '@Mary <em>Notes</em> https://example.invalid/agenda。 ' },
      { kind: 'link', text: 'Read', href: 'https://example.invalid/notes' },
      { kind: 'link', text: 'Private', href: 'https://member@example.invalid/' }
    ] }
  await render([event])
  const links = [...dom.container.querySelectorAll('[role=link]')].map(node => node.getAttribute('title'))
  expect(links).toEqual(['https://example.invalid/agenda', 'https://example.invalid/notes'])
  expect(messageLinks(event).map(link => link.href)).toEqual(links)
  expect(messageLinks({ ...event, truncated: true })).toEqual([])
  expect(messageLinks({ ...event, deleted: true })).toEqual([])
  expect(dom.container.querySelector('em,img,iframe')).toBeNull()
  expect(messageLabel(event)).toBe('@Mary <em>Notes</em> https://example.invalid/agenda。 ReadPrivate')
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith(messageLabel(event))
  expect(read).not.toHaveBeenCalled()
})

it('loads an adjacent image only after explicit navigation, deduplicating repeated views and dropping it on revision change', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:first')
  const calls = vi.mocked(api.userContext.call)
  read.mockResolvedValueOnce(data(1)).mockResolvedValueOnce(data(2))
  const rows = [photo(1), photo(1), photo(2)]
  await render(rows)
  expect(calls).not.toHaveBeenCalled()
  await dom.click('.hi-resource [aria-expanded]')
  await dom.click('.md-conversation-image')
  expect(calls.mock.calls).toEqual([['context.resource', input(1)]])
  const image = () => document.querySelector('.md-conversation-image__full')?.getAttribute('src')
  expect(image()).toBe('blob:first')
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Next image"]')!.click())
  expect(calls.mock.calls).toEqual([['context.resource', input(1)], ['context.resource', input(2)]])
  expect(image()).toBe('data:image/png;base64,AQ==')
  await render(rows, 'v2')
  expect(image()).toBeUndefined()
  expect(dom.container.querySelector('img')).toBeNull()
})

it('does not resurrect a withdrawn preview from an older in-flight read of the same version', async () => {
  const object = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:obsolete')
  let finish!: (resource: ReturnType<typeof data>) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockRejectedValueOnce(Object.assign(Error('Attachment withdrawn'), { code: 'CONTROL_PERMISSION_DENIED' }))
  await render([photo(1), photo(1)])
  await dom.click('[data-index="0"] .hi-resource [aria-expanded]')
  await dom.click('[data-index="1"] [aria-label="Save photo.png"]')
  await act(async () => finish(data(1)))
  expect(dom.container.querySelector('img')).toBeNull()
  expect(object).not.toHaveBeenCalled()
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('no longer matches')
})

it('keeps a healthy preview through collection, shares withdrawals across readers and drops it on changing policy', async () => {
  const issued = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const event = photo(1)
  read.mockResolvedValueOnce(data(1)).mockRejectedValueOnce(Object.assign(Error('Attachment withdrawn'), { code: 'CONTROL_PERMISSION_DENIED' })).mockResolvedValueOnce(data(1))
  const sourceItem: HumanSource = { source, revision: 'one', enabled: true, retention: 'full',
    coverage: 'unknown', issue: null, collectedAt: 1, more: false, range: null }
  async function update(item: HumanSource) {
    const revision = mediaRevision(item)
    await dom.render(<MessageMediaSession>{['stream', 'archive'].map(id =>
      <MessageMediaScope key={id} rows={[event]} source={source} revision={revision}>
        <div data-surface={id}>
          <HumanMessage source={source} event={event} revision={revision} self={undefined} continuation={false} />
        </div>
      </MessageMediaScope>)}</MessageMediaSession>)
  }
  await update(sourceItem)
  await dom.click('[data-surface=stream] .hi-resource [aria-expanded]')
  const image = dom.container.querySelector('img')
  expect(image).not.toBeNull()
  await update({ ...sourceItem, revision: 'two', collectedAt: 2 })
  expect(dom.container.querySelector('img')).toBe(image)
  expect(issued).toHaveBeenCalledTimes(1)
  expect(revoke).not.toHaveBeenCalled()
  await dom.click('[data-surface=archive] [aria-label="Save photo.png"]')
  expect(dom.container.querySelector('img')).toBeNull()
  await dom.click('[data-surface=stream] .hi-resource [aria-expanded]')
  expect(dom.container.querySelector('img')).not.toBeNull()
  await update({ ...sourceItem, revision: 'three', enabled: false })
  expect(dom.container.querySelector('img')).toBeNull()
  expect(revoke).toHaveBeenCalledTimes(2)
})

// Simulate intersections, never user actions. Hidden mounted rows must not
// queue work merely because the conversation or archive has been opened.
function viewport() {
  const observed = new Map<Element, IntersectionObserverCallback>()
  class Observer {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) { observed.set(target, this.callback) }
    unobserve(target: Element) { observed.delete(target) }
    disconnect() { for (const [key, fn] of observed) if (fn === this.callback) observed.delete(key) }
  }
  vi.stubGlobal('IntersectionObserver', Observer)
  return {
    observed,
    async enter(visible = true, targets = [...observed.keys()]) {
      await act(async () => {
        for (const target of targets)
          observed.get(target)?.([{ target, isIntersecting: visible } as IntersectionObserverEntry], {} as IntersectionObserver)
      })
    }
  }
}

async function previewRows(rows: Message[], revision = 'full') {
  await dom.render(<MessageMediaSession>{rows.map((event, index) =>
    <MessageMediaScope key={index} rows={[event]} source={source} revision={revision} autoImages>
      <HumanMessage source={source} event={event} revision={revision} self={undefined} continuation={false} />
    </MessageMediaScope>)}</MessageMediaSession>)
}

it.each([false, true])('navigates the same originals in body order with truncation %s', async truncated => {
  const observer = viewport()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:middle')
  const resources = ['first', 'middle', 'last']
  const parts = resources.map(resourceId => ({ kind: 'image' as const, resourceId, name: resourceId }))
  const event = { id: 'post', senderId: 'author', at: 1, kind: 'post' as const, text: 'Post', resources }
  const row = { ...event, sequence: 4, truncated }
  const request = (resourceId: string) => ({ source, sequence: 4, resourceId })
  const calls = vi.mocked(api.userContext.call)
  await previewRows([truncated ? row : { ...row, parts }])
  if (truncated) {
    expect(observer.observed.size).toBe(0)
    calls.mockResolvedValueOnce({ source, sequence: 4, event, parts })
    await dom.click('.hi-message button.hi-link')
    expect(calls.mock.calls).toEqual([['context.item', { source, sequence: 4 }]])
  }
  expect(observer.observed.size).toBe(3)
  expect(read).not.toHaveBeenCalled()
  const original = (resourceId: string) => ({ ...data(4), resourceId })
  read.mockResolvedValueOnce({ ...original('middle'), purpose: 'preview' })
    .mockResolvedValueOnce(original('middle')).mockResolvedValueOnce(original('last'))
  await observer.enter(true, [[...observer.observed.keys()][1]!])
  await dom.click('[title="Enlarge middle"]')
  const image = () => document.querySelector('.md-conversation-image__full')?.getAttribute('alt')
  expect(image()).toBe('middle')
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Previous image"]')?.disabled).toBe(false)
  const next = document.querySelector<HTMLButtonElement>('[aria-label="Next image"]')
  expect(next?.disabled).toBe(false)
  await act(async () => next!.click())
  expect(image()).toBe('last')
  expect(calls.mock.calls.filter(([method]) => method === 'context.resource')).toEqual([
    ['context.resource', { ...request('middle'), purpose: 'preview' }],
    ['context.resource', request('middle')], ['context.resource', request('last')]
  ])
})

it('keeps an expanded history gallery local and observes withdrawals from the same media session', async () => {
  const observer = viewport()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:first')
  const first = { kind: 'image' as const, resourceId: 'first', name: 'first.png' }
  const event = { ...photo(1), resources: ['first', 'photo'], parts: [first, first, ...photo(1).parts!] }
  const message = <HumanMessage source={source} event={event} revision="full" self={undefined} continuation={false} />
  await dom.render(<MessageMediaSession>
    <MessageMediaScope source={source} rows={[photo(2)]} revision="full">
      <ExpandedMessageGallery source={source} sequence={1} parts={event.parts}>{message}</ExpandedMessageGallery>
    </MessageMediaScope>
    <MessageMediaScope source={source} rows={[event]} revision="full"><div data-stream>{message}</div></MessageMediaScope>
  </MessageMediaSession>)
  expect(observer.observed.size).toBe(0)
  expect(read).not.toHaveBeenCalled()
  read.mockResolvedValueOnce({ ...data(1), resourceId: 'first' }).mockResolvedValueOnce(data(1))
    .mockRejectedValueOnce(Object.assign(Error('Withdrawn'), { code: 'CONTROL_PERMISSION_DENIED' }))
  await dom.click('.hi-resource [aria-expanded]')
  await dom.click('[title="Enlarge first.png"]')
  expect(read).toHaveBeenCalledOnce()
  const next = document.querySelector<HTMLButtonElement>('[aria-label="Next image"]')
  expect(next?.disabled).toBe(false)
  await act(async () => next!.click())
  expect(vi.mocked(api.userContext.call).mock.calls.at(-1)).toEqual(['context.resource', input(1)])
  expect(document.querySelector('.md-conversation-image__full')?.getAttribute('alt')).toBe('photo.png')
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Next image"]')?.disabled).toBe(true)
  await dom.click('[data-stream] [aria-label="Save photo.png"]')
  expect(document.querySelector('.md-conversation-image__full')).toBeNull()
  expect(document.querySelector('.md-conversation-image__state')?.textContent).toContain('unavailable')
  expect(dom.container.querySelector('img')?.alt).toBe('first.png')
})

it('reports visible preview and save progress independently and keeps each failure until its own retry', async () => {
  const observer = viewport()
  const thumbnail = deferred<UserContextResultMap['context.resource']>()
  const saving = deferred<UserContextResultMap['context.resource']>()
  read.mockReturnValueOnce(thumbnail.promise).mockReturnValueOnce(saving.promise)
  const messages = (role: string) => [...dom.container.querySelectorAll(`.hi-resource [role=${role}]`)].map(node => node.textContent)
  const save = '[aria-label="Save photo.png"]'
  await previewRows([photo(1)])
  expect(messages('status')).toEqual([])
  await observer.enter()
  expect.soft(messages('status')).toEqual([expect.stringMatching(/preview/i)])
  await dom.click(save)
  expect.soft(messages('status')).toEqual([expect.stringMatching(/preview/i), expect.stringMatching(/sav/i)])
  expect.soft(dom.container.querySelector<HTMLButtonElement>('.hi-resource [aria-expanded]')?.disabled).toBe(false)
  await dom.click(save)
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => saving.reject(Error('Offline')))
  expect.soft(messages('status')).toEqual([expect.stringMatching(/preview/i)])
  await act(async () => thumbnail.reject(Error('Unsupported format')))
  expect(messages('status')).toEqual([])
  expect(messages('alert')).toEqual([expect.stringMatching(/preview.*Unsupported format/i), expect.stringMatching(/sav.*Offline/i)])
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo')
  read.mockResolvedValueOnce(data(1)).mockResolvedValueOnce(data(1))
  await dom.click(save)
  expect(download).toHaveBeenCalledOnce()
  expect(messages('alert')).toEqual([expect.stringContaining('Unsupported format')])
  await dom.click('.hi-resource [aria-expanded]')
  expect(dom.container.querySelector('img')?.src).toBe('blob:photo')
  expect(messages('alert')).toEqual([])
})

it('keeps the original usable during a save and ignores a superseded thumbnail failure', async () => {
  const observer = viewport()
  const thumbnail = deferred<UserContextResultMap['context.resource']>()
  const saving = deferred<UserContextResultMap['context.resource']>()
  const original = deferred<UserContextResultMap['context.resource']>()
  read.mockReturnValueOnce(thumbnail.promise).mockReturnValueOnce(saving.promise).mockReturnValueOnce(original.promise)
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:original')
  await previewRows([photo(1)])
  await observer.enter()
  await dom.click('[aria-label="Save photo.png"]')
  await dom.click('.hi-resource [aria-expanded]')
  expect(vi.mocked(api.userContext.call).mock.calls).toEqual([
    ['context.resource', { ...input(1), purpose: 'preview' }], ['context.resource', input(1)], ['context.resource', input(1)]
  ])
  expect(dom.container.querySelectorAll('.hi-resource button:disabled')).toHaveLength(2)
  expect(dom.container.querySelector('.hi-resource [role=status]')?.textContent).toMatch(/original/i)
  await act(async () => original.resolve(data(1)))
  await act(async () => thumbnail.reject(Error('Late failure')))
  expect(dom.container.querySelector('.hi-resource [role=status]')?.textContent).toMatch(/sav/i)
  expect(dom.container.querySelector('[role=alert]')).toBeNull()
  expect(dom.container.querySelector('img')?.src).toBe('blob:original')
  await act(async () => saving.reject(Error('Offline')))
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Offline')
  expect(dom.container.querySelector('img')?.src).toBe('blob:original')
  expect(dom.container.querySelector('.hi-resource [role=status]')).toBeNull()
})

it('reports only the failed save for a file without a preview', async () => {
  read.mockRejectedValueOnce(Object.assign(Error('Source access denied'), { code: 'CONTROL_PERMISSION_DENIED' }))
  await render([{ ...photo(1), kind: 'file', parts: [{ kind: 'file', resourceId: 'photo', name: 'report.pdf' }] }])
  await dom.click('[aria-label="Save report.pdf"]')
  expect([...dom.container.querySelectorAll('[role=alert]')].map(node => node.textContent))
    .toEqual([expect.stringMatching(/sav.*Source access denied/i)])
})

it('automatically shares the exact visible thumbnail across views and reads the original only when enlarged', async () => {
  const observer = viewport()
  const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:small')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  read.mockResolvedValueOnce({ ...data(1), purpose: 'preview' }).mockResolvedValueOnce(data(1))
  await previewRows([photo(1), photo(1), photo(2)])
  expect(read).not.toHaveBeenCalled()
  const visible = [...observer.observed.keys()].slice(0, 2)
  await observer.enter(true, visible)
  expect(vi.mocked(api.userContext.call).mock.calls).toEqual([['context.resource', { ...input(1), purpose: 'preview' }]])
  expect(dom.container.querySelectorAll('[data-thumbnail] img')).toHaveLength(2)
  expect(url.mock.calls[0]?.[0]).toBe(url.mock.calls[1]?.[0])
  await observer.enter(true, visible)
  expect(read).toHaveBeenCalledTimes(1)
  await dom.click('.md-conversation-image')
  expect(vi.mocked(api.userContext.call).mock.calls.at(-1)).toEqual(['context.resource', input(1)])
  expect(document.querySelector('.md-conversation-image__full')?.getAttribute('src')).toBe('data:image/png;base64,AQ==')
  await previewRows([])
  expect(revoke).toHaveBeenCalledTimes(2)
  expect(observer.observed.size).toBe(0)
})

it('bounds a 100-image burst and retires waiting rows when they leave the viewport', async () => {
  const observer = viewport()
  const finish: (() => void)[] = []
  read.mockImplementation(() => new Promise((_, reject) => finish.push(() => reject(Error('offline')))))
  await previewRows(Array.from({ length: 100 }, (_, index) => photo(index + 1)))
  expect(observer.observed.size).toBe(100)
  await observer.enter()
  expect.soft(read).toHaveBeenCalledTimes(3)
  expect.soft(dom.container.querySelectorAll('.hi-resource [role=status]')).toHaveLength(3)
  await observer.enter(false)
  await act(async () => { for (const done of finish.splice(0)) done() })
  expect(read).toHaveBeenCalledTimes(3)
  expect(dom.container.querySelectorAll('.hi-resource [role=status]')).toHaveLength(0)
  await observer.enter(true, [...observer.observed.keys()].slice(-1))
  expect(read).toHaveBeenCalledTimes(4)
  expect(vi.mocked(api.userContext.call).mock.calls.at(-1)).toEqual(['context.resource', { ...input(100), purpose: 'preview' }])
  await act(async () => { for (const done of finish.splice(0)) done() })
})

it('shares progress only with visible duplicates and resumes one queued preview on a metered connection', async () => {
  vi.stubGlobal('navigator', { ...navigator, connection: { saveData: true } })
  const observer = viewport()
  const first = deferred<UserContextResultMap['context.resource']>()
  const second = deferred<UserContextResultMap['context.resource']>()
  read.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:small')
  await previewRows([photo(1), photo(1), photo(2), ...Array.from({ length: 100 }, () => photo(1))])
  const targets = [...observer.observed.keys()]
  await observer.enter(true, targets.slice(0, 1))
  const progress = () => dom.container.querySelectorAll('.hi-resource [role=status]')
  expect(progress()).toHaveLength(1)
  await observer.enter(true, targets.slice(1, 3))
  expect(read).toHaveBeenCalledOnce()
  expect(progress()).toHaveLength(2)
  await act(async () => first.resolve({ ...data(1), purpose: 'preview' }))
  expect(dom.container.querySelectorAll('[data-thumbnail] img')).toHaveLength(2)
  expect(progress()).toHaveLength(1)
  expect(targets[2]!.contains(progress()[0]!)).toBe(true)
  expect(vi.mocked(api.userContext.call).mock.calls).toEqual([1, 2].map(sequence =>
    ['context.resource', { ...input(sequence), purpose: 'preview' }]))
  await act(async () => second.reject(Error('Offline')))
  expect(progress()).toHaveLength(0)
  expect(dom.container.querySelectorAll('.hi-resource [role=alert]')).toHaveLength(1)
})

it('keeps already visible images on transient failures, but retires them when a resource is denied', async () => {
  const observer = viewport()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:small')
  read.mockResolvedValueOnce({ ...data(1), purpose: 'preview' })
    .mockRejectedValueOnce(Object.assign(Error('Offline'), { code: 'CONTROL_UNAVAILABLE' }))
    .mockRejectedValueOnce(Object.assign(Error('Denied'), { code: 'CONTROL_PERMISSION_DENIED' }))
  await previewRows([photo(1), photo(1)])
  await observer.enter()
  expect(dom.container.querySelectorAll('img')).toHaveLength(2)
  await dom.click('[aria-label="Save photo.png"]')
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Offline')
  expect(dom.container.querySelectorAll('img')).toHaveLength(2)
  await dom.click('[aria-label="Save photo.png"]')
  expect(dom.container.querySelectorAll('img')).toHaveLength(0)
  expect(read).toHaveBeenCalledTimes(3)
})

it('keeps an explicit original available after a missing preview and does not preload other attachments', async () => {
  const observer = viewport()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:original')
  read.mockRejectedValueOnce(Error('Preview unavailable')).mockResolvedValueOnce(data(1))
  await previewRows([photo(1), { ...photo(2), parts: [
    { kind: 'link', text: 'external image', href: 'https://example.invalid/private.jpg' },
    { kind: 'file', resourceId: 'doc', name: 'brief.pdf' },
    { kind: 'audio', resourceId: 'sound' },
    { kind: 'video', resourceId: 'movie' }
  ] }])
  await observer.enter()
  expect(observer.observed.size).toBe(1)
  expect(read).toHaveBeenCalledTimes(1)
  await dom.click('.hi-resource [aria-expanded]')
  expect(dom.container.querySelector('img')?.src).toBe('blob:original')
  expect(vi.mocked(api.userContext.call).mock.calls.at(-1)).toEqual(['context.resource', input(1)])
})

it('starts from the enabled full timeline, skips older Hosts and paused sources, and waits for the foreground', async () => {
  const observer = viewport()
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo')
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ source, events: [photo(1)], next: null })
  read.mockResolvedValueOnce({ ...data(1), purpose: 'preview' })
  const item: HumanSource = { source, revision: 'one', enabled: true, retention: 'full',
    coverage: 'unknown', issue: null, collectedAt: null, more: false, range: null }
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(observer.observed.size).toBe(0)
  await dom.render(<MessageTimeline item={{ ...item, canPreviewImages: true }} collected={false} />)
  expect(observer.observed.size).toBe(1)
  await observer.enter()
  expect(read).not.toHaveBeenCalled()
  visible.mockReturnValue('visible')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(dom.container.querySelector('[data-thumbnail] img')).not.toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
  await dom.render(<MessageTimeline item={{ ...item, canPreviewImages: true, enabled: false }} collected={false} />)
  expect(observer.observed.size).toBe(0)
  expect(dom.container.querySelector('[data-thumbnail] img')).toBeNull()
})

it('does not confuse a superseded version with a new photo that reuses the same resource ID', async () => {
  const observer = viewport()
  const issued = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:latest')
  let finish!: (value: UserContextResultMap['context.resource']) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({ ...data(2), purpose: 'preview' })
  await previewRows([photo(1)])
  await observer.enter()
  await previewRows([photo(2)])
  await observer.enter()
  await act(async () => finish({ ...data(1), purpose: 'preview' }))
  expect(read).toHaveBeenCalledTimes(2)
  expect(issued).toHaveBeenCalledTimes(1)
  expect(dom.container.querySelector('img')?.src).toBe('blob:latest')
})

it('shows the reason for an automatic denial and allows retrying the original explicitly', async () => {
  const observer = viewport()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:allowed')
  read.mockRejectedValueOnce(Object.assign(Error('Source access denied'), { code: 'CONTROL_PERMISSION_DENIED' }))
    .mockResolvedValueOnce(data(1))
  await previewRows([photo(1)])
  await observer.enter()
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Source access denied')
  await observer.enter()
  expect(read).toHaveBeenCalledTimes(1)
  await dom.click('.hi-resource [aria-expanded]')
  expect(dom.container.querySelector('img')?.src).toBe('blob:allowed')
  expect(dom.container.querySelector('[role=alert]')).toBeNull()
})

async function switchTimeline(channelId: string, revision: string, count = 1) {
  const room = { ...source, channelId }
  const item: HumanSource = { source: room, revision, enabled: true, retention: 'full', canPreviewImages: true,
    coverage: 'unknown', issue: null, collectedAt: null, more: false, range: null }
  vi.mocked(api.userContext.call).mockResolvedValueOnce({
    source: room, events: Array.from({ length: count }, (_, index) => photo(count - index)), next: null
  })
  await dom.render(<MessageTimeline key={channelId} item={item} collected={false} />)
}

it('keeps one window budget across three remounted conversations and drops the closed queue', async () => {
  const observer = viewport()
  const finish: (() => void)[] = []
  read.mockImplementation(() => new Promise((_, reject) => finish.push(() => reject(Error('offline')))))
  for (const channel of ['A', 'B', 'C']) {
    await switchTimeline(channel, 'same-revision', 4)
    await observer.enter()
    expect(observer.observed.size).toBe(4)
    expect(read).toHaveBeenCalledTimes(3)
  }
  await act(async () => { for (const done of finish.splice(0)) done() })
  const calls = vi.mocked(api.userContext.call).mock.calls
  expect(calls.filter(([method]) => method === 'context.resource')).toMatchObject(
    ['A', 'A', 'A', 'C', 'C', 'C'].map(channelId => ['context.resource', { source: { channelId } }]))
  await dom.render(<></>)
  expect(observer.observed.size).toBe(0)
  await act(async () => { for (const done of finish.splice(0)) done() })
  expect(read).toHaveBeenCalledTimes(6)
})

it('shares only the in-flight thumbnail of the same source revision across remounts', async () => {
  const observer = viewport()
  const finish: ((value: UserContextResultMap['context.resource']) => void)[] = []
  const issued = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:new')
  read.mockImplementation(() => new Promise(resolve => finish.push(resolve)))
  const image = { ...data(1), purpose: 'preview' as const }
  for (const revision of ['one', 'one', 'two']) {
    await dom.render(<></>)
    await switchTimeline(source.channelId, revision)
    await observer.enter()
    expect(read).toHaveBeenCalledTimes(revision === 'one' ? 1 : 2)
  }
  await act(async () => { finish[0]!(image) })
  expect(issued).not.toHaveBeenCalled()
  await act(async () => { finish[1]!(image) })
  expect(issued).toHaveBeenCalledTimes(1)
  await dom.render(<></>)
  await switchTimeline(source.channelId, 'two')
  await observer.enter()
  expect(read).toHaveBeenCalledTimes(3)
  await act(async () => { finish[2]!(image) })
})

it('resumes intersecting but CSS-hidden stream cards after leaving a narrow thread', async () => {
  const observer = viewport()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo')
  read.mockResolvedValueOnce({ ...data(2), purpose: 'preview' }).mockResolvedValueOnce({ ...data(1), purpose: 'preview' })
  function panel(hidden: boolean) {
    return dom.render(<MessageMediaSession>
      <MessageMediaScope source={source} revision="v1" autoImages rows={[photo(1), photo(2)]}>
        <div className="hi-timeline" data-thread={hidden}>
          <div className="hi-stream" style={{ visibility: hidden ? 'hidden' : 'visible' }}>
            <HumanMessage source={source} event={photo(1)} revision="v1" self={undefined} continuation={false} />
          </div>
          {hidden && <aside className="hi-thread">
            <HumanMessage source={source} event={photo(2)} revision="v1" self={undefined} continuation={false} />
          </aside>}
        </div>
      </MessageMediaScope>
    </MessageMediaSession>)
  }
  await panel(true)
  await observer.enter()
  expect(vi.mocked(api.userContext.call).mock.calls).toEqual([['context.resource', { ...input(2), purpose: 'preview' }]])
  expect(dom.container.querySelector('.hi-thread img')).not.toBeNull()
  await panel(false)
  await act(async () => vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2)))
  expect(dom.container.querySelector('.hi-stream img')).not.toBeNull()
})

it('sends explicit saves through the native stream with byte counts, cancellation and a fresh retry', async () => {
  const anchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const saver = vi.fn<NonNullable<typeof api.userContext.saveResource>>()
    .mockImplementationOnce(async (_target, _name, progress, signal) => {
      progress(2 * 1024 * 1024)
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      return { status: 'cancelled' }
    }).mockResolvedValueOnce({ status: 'saved', bytes: 12 * 1024 * 1024 })
  api.userContext.saveResource = saver
  try {
    await render([{ ...photo(1), kind: 'video', parts: [{ kind: 'video', name: 'recording.mov', resourceId: 'recording' }] }])
    const save = '[aria-label="Save recording.mov"]'
    const status = () => dom.container.querySelector('.hi-resource [role=status]')?.textContent
    await dom.click(save)
    expect(saver.mock.calls[0]?.slice(0, 2)).toEqual([{ ...input(1), resourceId: 'recording' }, 'recording.mov'])
    expect(status()).toContain('2.0 MiB')
    await dom.click('[aria-label="Cancel saving recording.mov"]')
    expect(status()).toBeUndefined()
    expect(dom.container.querySelector('[role=alert]')).toBeNull()
    await dom.click(save)
    expect(status()).toContain('Saved · 12.0 MiB')
    expect(read).not.toHaveBeenCalled()
    expect(anchor).not.toHaveBeenCalled()
  } finally { delete api.userContext.saveResource }
})

it('keeps thumbnails through a failed native write and retires them on the Host’s explicit denial', async () => {
  const observer = viewport()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:visible')
  const saver = vi.fn<NonNullable<typeof api.userContext.saveResource>>()
    .mockRejectedValueOnce(Error('Not enough space'))
    .mockRejectedValueOnce(Object.assign(Error('Access revoked'), { code: 'CONTROL_PERMISSION_DENIED' }))
  api.userContext.saveResource = saver
  try {
    read.mockResolvedValueOnce({ ...data(1), purpose: 'preview' })
    await previewRows([photo(1), photo(1)])
    await observer.enter()
    await dom.click('[aria-label="Save photo.png"]')
    expect(dom.container.querySelectorAll('img')).toHaveLength(2)
    expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Not enough space')
    await dom.click('[aria-label="Save photo.png"]')
    expect(dom.container.querySelectorAll('img')).toHaveLength(0)
    expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Access revoked')
    expect(read).toHaveBeenCalledOnce()
  } finally { delete api.userContext.saveResource }
})

it('retires a failed preview prompt when native Save succeeds and preserves retry after a failed Save', async () => {
  const message = 'Use Save to download the full attachment.'
  read.mockRejectedValue(Error(message))
  const transfer = deferred<{ status: 'saved'; bytes: number }>()
  const saver = vi.fn<NonNullable<typeof api.userContext.saveResource>>()
    .mockRejectedValueOnce(Error(message))
    .mockReturnValueOnce(transfer.promise)
  api.userContext.saveResource = saver
  try {
    await render([{ ...photo(1), kind: 'video', parts: [{ kind: 'video', name: 'clip.mov', resourceId: 'recording' }] }])
    const alerts = () => [...dom.container.querySelectorAll('[role=alert]')].map(row => row.textContent)
    await dom.click('.hi-resource [aria-expanded]')
    expect(alerts()).toEqual([expect.stringContaining(message)])
    await dom.click('[aria-label="Save clip.mov"]')
    expect(alerts()).toEqual(['Could not preview or save. ' + message])
    await dom.click('[aria-label="Save clip.mov"]')
    expect(dom.container.querySelector('[aria-label="Cancel saving clip.mov"]')).not.toBeNull()
    expect(alerts()).toEqual([])
    await act(async () => transfer.resolve({ status: 'saved', bytes: 12 * 1024 * 1024 }))
    expect(alerts()).toEqual([])
    await dom.click('.hi-resource [aria-expanded]')
    expect(alerts()).toEqual([expect.stringContaining(message)])
  } finally { delete api.userContext.saveResource }
})

it('suggests the verified original format for an unnamed attachment without fetching it again', async () => {
  const saver = vi.fn<NonNullable<typeof api.userContext.saveResource>>().mockResolvedValue({status:'cancelled'})
  api.userContext.saveResource = saver
  try {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:original')
    read.mockResolvedValueOnce(data(1))
    await render([{...photo(1),parts:[{kind:'image',resourceId:'photo'}]}])
    await dom.click('[aria-label="Save image"]')
    expect(saver.mock.calls[0]?.[1]).toBe('image')
    await dom.click('.hi-resource [aria-expanded]')
    await dom.click('[aria-label="Save image"]')
    expect(saver.mock.calls[1]?.[1]).toBe('image.png')
    expect(read).toHaveBeenCalledOnce()
  } finally { delete api.userContext.saveResource }
})

it('opens the selected occurrence of a repeated image and navigates back to the intervening image', async () => {
  vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:photo')
  const a=photo(1).parts![0]!
  const b={kind:'image' as const,resourceId:'b',name:'middle.png'}
  await render([{...photo(1),parts:[a,b,a],resources:['photo','b']}])
  read.mockResolvedValueOnce(data(1)).mockResolvedValueOnce({...data(1),resourceId:'b'})
  const buttons=dom.container.querySelectorAll<HTMLButtonElement>('.hi-resource [aria-expanded]')
  await act(async()=>buttons[2]!.click())
  await dom.click('[title="Enlarge photo.png"]')
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Next image"]')?.disabled).toBe(true)
  await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="Previous image"]')!.click())
  expect(document.querySelector('.md-conversation-image__full')?.getAttribute('alt')).toBe('middle.png')
  expect(vi.mocked(api.userContext.call).mock.calls.at(-1)).toEqual(['context.resource',{...input(1),resourceId:'b'}])
})

it('continues from the expanded version to the following loaded message only in its own gallery', async () => {
  vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:photo')
  const event=photo(1)
  await dom.render(<MessageMediaScope source={source} rows={[{...event,truncated:true},photo(2)]} revision="full">
    <ExpandedMessageGallery source={source} sequence={1} parts={event.parts}>
      <HumanMessage source={source} event={event} revision="full" self={undefined} continuation={false}/>
    </ExpandedMessageGallery>
  </MessageMediaScope>)
  read.mockResolvedValueOnce(data(1)).mockResolvedValueOnce(data(2))
  await dom.click('.hi-resource [aria-expanded]')
  await dom.click('[title="Enlarge photo.png"]')
  expect(read).toHaveBeenCalledOnce()
  await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="Next image"]')!.click())
  expect(vi.mocked(api.userContext.call).mock.calls.at(-1)).toEqual(['context.resource',input(2)])
})

const documentMessage = (name: string): Message => ({ ...photo(42), kind: 'file', parts: [{ kind: 'file', resourceId: 'photo', name }] })
const documentBytes = (text: string) => ({ ...input(42), mimeType: 'application/octet-stream', base64: Buffer.from(text).toString('base64') })
const documentReader = () => document.querySelector<HTMLElement>('[role="dialog"]')
async function readerAction(name: string) {
  const button = documentReader()!.querySelector<HTMLButtonElement>('[aria-label="' + name + '"]')!
  await act(async () => button.click())
}

it.each(['html', 'svg', 'ts', 'md', 'csv', 'txt'])('reads a %s attachment only on request as inert UTF-8 text, with no executable content or link', async extension => {
  const name = 'sample.' + extension
  const sourceText = '<script>void 0</script><img src="untrusted">\n[原件](https://example.invalid)'
  const url = vi.spyOn(URL, 'createObjectURL')
  read.mockResolvedValueOnce(documentBytes(sourceText))
  await render([documentMessage(name)])
  expect(read).not.toHaveBeenCalled()
  await dom.click('[aria-label="Preview ' + name + '"]')
  expect(vi.mocked(api.userContext.call).mock.calls).toEqual([['context.resource', input(42)]])
  expect(documentReader()?.querySelector('pre')?.textContent).toBe(sourceText)
  expect(documentReader()?.querySelector('script,iframe,img,embed,object,a,form')).toBeNull()
  expect(url).not.toHaveBeenCalled()
  await readerAction('Close preview')
  expect(documentReader()).toBeNull()
})

it('bounds preview text at a UTF-8 boundary and saves the entire original independently, including cancellation and denial', async () => {
  const prefix = 'x'.repeat(512 * 1024 - 1)
  read.mockResolvedValueOnce(documentBytes(prefix + '尾巴'))
  const saver = vi.fn<NonNullable<typeof api.userContext.saveResource>>()
    .mockImplementationOnce(async (_input, _name, progress, signal) => {
      progress(11 * 1024 * 1024)
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      return { status: 'cancelled' }
    }).mockRejectedValueOnce(Object.assign(Error('Withdrawn'), { code: 'CONTROL_PERMISSION_DENIED' }))
  api.userContext.saveResource = saver
  try {
    await render([documentMessage('notes.log')])
    await dom.click('[aria-label="Preview notes.log"]')
    expect(documentReader()?.querySelector('pre')?.textContent).toBe(prefix)
    expect(documentReader()?.textContent).toContain('First 512 KiB')
    await readerAction('Save notes.log')
    expect(documentReader()?.textContent).toContain('11.0 MiB')
    await readerAction('Cancel saving notes.log')
    expect(saver.mock.calls[0]![3].aborted).toBe(true)
    expect(documentReader()?.querySelector('pre')?.textContent).toBe(prefix)
    await readerAction('Save notes.log')
    expect(documentReader()).toBeNull()
    expect(dom.container.querySelector('.hi-resource [role=alert]')?.textContent).toContain('Withdrawn')
    expect(saver.mock.calls.map(call => call.slice(0, 2))).toEqual([[input(42), 'notes.log'], [input(42), 'notes.log']])
    expect(read).toHaveBeenCalledOnce()
  } finally { delete api.userContext.saveResource }
})

it('retires an open document when its original version disappears, and never revives it from a late read', async () => {
  const row = documentMessage('notes.txt')
  const later = deferred<ReturnType<typeof documentBytes>>()
  read.mockResolvedValueOnce(documentBytes('Private text')).mockReturnValueOnce(later.promise)
  await render([row])
  await dom.click('[aria-label="Preview notes.txt"]')
  expect(documentReader()?.textContent).toContain('Private text')
  await render([row], 'v2')
  expect(documentReader()).toBeNull()
  await dom.click('[aria-label="Preview notes.txt"]')
  await render([row], 'v3')
  await act(async () => later.resolve(documentBytes('Old text')))
  expect(documentReader()).toBeNull()
  expect(document.body.textContent).not.toContain('Old text')
})

it('offers only Save for unsupported attachments and rejects binary text, disguised PDFs and unverified media', async () => {
  read.mockResolvedValueOnce(documentBytes('Binary\u0000content')).mockResolvedValueOnce(documentBytes('<html>'))
    .mockResolvedValueOnce(documentBytes('<svg>'))
  const url = vi.spyOn(URL, 'createObjectURL')
  await render([documentMessage('archive.zip')])
  expect(dom.container.querySelectorAll('.hi-resource button')).toHaveLength(1)
  expect(read).not.toHaveBeenCalled()
  for (const [index, name] of ['broken.txt', 'disguised.pdf', 'wrong.png'].entries()) {
    await render([documentMessage(name)], 'v' + index)
    await dom.click('.hi-resource [aria-expanded]')
    expect(documentReader()).toBeNull()
    expect(dom.container.querySelector('.hi-resource [role=alert]')?.textContent).toContain('Preview unavailable')
    expect(dom.container.querySelector<HTMLButtonElement>('[aria-label="Save ' + name + '"]')?.disabled).toBe(false)
  }
  expect(url).not.toHaveBeenCalled()
  expect(read).toHaveBeenCalledTimes(3)
})

it.each([['cover.PNG', 'image/png', 'img'], ['song.mp3', 'audio/mpeg', 'audio'], ['clip.mp4', 'video/mp4', 'video']])(
  'uses the explicit original for verified media attached as %s and releases its preview', async (name, mimeType, selector) => {
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:file')
    const release = vi.spyOn(URL, 'revokeObjectURL')
    read.mockResolvedValueOnce({ ...data(42), mimeType })
    await previewRows([documentMessage(name)])
    expect(read).not.toHaveBeenCalled()
    await dom.click('.hi-resource [aria-expanded]')
    expect(vi.mocked(api.userContext.call).mock.calls).toEqual([['context.resource', input(42)]])
    expect(dom.container.querySelector('.hi-resource ' + selector)?.getAttribute('src')).toBe('blob:file')
    expect(url).toHaveBeenCalledOnce()
    await dom.click('.hi-resource [aria-expanded]')
    expect(release).toHaveBeenCalledWith('blob:file')
  })
