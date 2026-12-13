// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { HumanSource, UserContextResultMap } from '@agentmux/core'
import { api } from '../src/renderer/src/lib/api'
import { HumanMessage, messageLabel } from '../src/renderer/src/components/human-context/HumanMessage'
import { MessageMediaSession, MessageMediaScope, mediaRevision, messageLinks } from '../src/renderer/src/components/human-context/MessageContent'
import type { Message } from '../src/renderer/src/components/human-context/inboxPages'
import { composerDOM } from './helpers/composer-dom-fixture'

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
    .mockRejectedValueOnce(Error('Attachment withdrawn'))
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
  read.mockResolvedValueOnce(data(1)).mockRejectedValueOnce(Error('Attachment withdrawn')).mockResolvedValueOnce(data(1))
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
