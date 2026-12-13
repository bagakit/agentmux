// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { QueuedMessageBody } from '../src/renderer/src/components/QueuedMessageBody'
import { api } from '../src/renderer/src/lib/api'

const dom = composerDOM()
const image = (n: number) => ['', 'fixture', '.agentmux', 'pasted', 'capture-' + n + '.png'].join('/')
const original = { id: 'original', localPastedImages: true as const, text: '第一行\n**原文** @' + image(1) }
const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a2QAAAAASUVORK5CYII='

it('keeps verbatim selectable text and opens only the active original in the shared image viewer', async () => {
  const read = vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue({ dataUrl })
  await dom.render(<QueuedMessageBody entry={original} active={false} />)
  expect(read).not.toHaveBeenCalled()
  await dom.render(<QueuedMessageBody entry={original} />)
  expect(dom.container.querySelector('.queued-message-body__text')!.textContent).toBe(original.text)
  expect(read).toHaveBeenCalledExactlyOnceWith(image(1))
  await dom.click('button.md-conversation-image')
  expect(document.querySelector('[role="dialog"] img')?.getAttribute('src')).toBe(dataUrl)
  await dom.render(<QueuedMessageBody entry={original} active={false} />)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
})

it('does not borrow a local reader for a different Host, arbitrary files or an unbound attachment', async () => {
  const read = vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue({ dataUrl })
  const remote = { hostId: 'remote', key: { kind: 'prompt' as const, agentSessionId: 'agent', expectedRun: { runId: 'old' }, submissionId: original.id } }
  await dom.render(<QueuedMessageBody entry={{ ...original, inputOrigin: remote }} />)
  expect(dom.container.textContent).toContain(original.text)
  await dom.render(<QueuedMessageBody entry={{ id: original.id, text: original.text }} />)
  await dom.render(<QueuedMessageBody entry={{ ...original, text: '@/work/other.png https://host' + image(2) }} />)
  const text = '[Selected image]'
  const upload = { ...remote.key, hostId: 'remote', operationId: 'upload', byteLength: 12, mimeType: 'image/png', name: image(3), revision: 'upload-revision' }
  await dom.render(<QueuedMessageBody entry={{ id: original.id, text, inputImages: [{ start: 0, end: text.length, bodyRevision: 'original', upload }] }} />)
  expect(dom.container.textContent).toContain(text)
  expect(dom.container.textContent).toContain('1 张图片')
  await dom.render(<QueuedMessageBody entry={{ ...original, inputImages: [{ start: 0, end: text.length, bodyRevision: 'original', upload }] }} />)
  expect(read).not.toHaveBeenCalled()
})

it('preserves a failed image reference and never lets a late response replace a different original', async () => {
  let resolve!: (image: { dataUrl: string }) => void
  const read = vi.spyOn(api.ui, 'readPastedImage').mockImplementationOnce(() => new Promise(done => { resolve = done })).mockResolvedValue(null)
  await dom.render(<QueuedMessageBody entry={original} />)
  const next = { ...original, id: 'second', text: '@' + image(2) }
  await dom.render(<QueuedMessageBody entry={next} />)
  await act(async () => resolve({ dataUrl }))
  expect(dom.container.textContent).toContain(next.text)
  expect(dom.container.querySelector('img')).toBeNull()
  expect(dom.container.querySelector('[role="status"]')).not.toBeNull()
  read.mockResolvedValue({ dataUrl })
  await dom.click('[aria-label="重新读取图片"]')
  expect(read.mock.calls.map(call => call[0])).toEqual([image(1), image(2), image(2)])
  expect(dom.container.querySelector('img')?.getAttribute('src')).toBe(dataUrl)
})

it('keeps a long body intact while deduplicating local reads and paging thumbnail work', async () => {
  const read = vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue({ dataUrl })
  const text = '/'.repeat(160_000) + '\n' + [1, 1, 2, 3, 4, 5, 6].map(n => '@' + image(n)).join('\n')
  const entry = { ...original, text }
  await dom.render(<QueuedMessageBody entry={entry} />)
  await dom.render(<QueuedMessageBody entry={{ ...entry }} />)
  expect(dom.container.querySelector('.queued-message-body__text')!.textContent).toBe(text)
  expect(read.mock.calls.map(call => call[0])).toEqual([1, 2, 3, 4].map(image))
  const next = [...dom.container.querySelectorAll('button')].find(button => button.textContent === '下一组图片')!
  await act(async () => next.click())
  expect(read.mock.calls.map(call => call[0])).toEqual([1, 2, 3, 4, 5, 6].map(image))
  expect(dom.container.querySelectorAll('img')).toHaveLength(2)
})

it.each(['local', 'remote'])('confines a failed original to its captured %s Host in the real Composer', async hostId => {
  const read = vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue({ dataUrl })
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  const directInputControl = { ...composerSession().control, hostId }
  const entry = { operationId: original.id, text: original.text, status: 'failed' as const, directInputControl,
    error: 'Original recovery unavailable', inputIntakeStarted: true as const, awaitingExplicitSend: true as const }
  useAppStore.setState({ agentSteerQueues: { 'agent-1': [entry] } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" visible />)
  const preview = document.querySelector<HTMLButtonElement>('.composer-pending__preview')!
  expect(read).not.toHaveBeenCalled()
  await act(async () => preview.click())
  const body = document.querySelector('.composer-pending__details .queued-message-body__text')
  expect(body?.textContent).toBe(entry.text)
  if (hostId === 'local') expect(read).toHaveBeenCalledExactlyOnceWith(image(1))
  else expect(read).not.toHaveBeenCalled()
  await act(async () => preview.click())
  expect(document.querySelector('.composer-pending__details .queued-message-body')).toBeNull()
})
