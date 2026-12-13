// @vitest-environment happy-dom
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentSessionHistoryResourceReadResult, AgentTimelineItem } from '@agentmux/core'
import { projectConversationRecords } from '@agentmux/core/conversation'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { readPastedImage } from '../src/main/pasted-image-read'
import { savePastedImage } from '../src/main/pasted-image-write'
import { api } from '../src/renderer/src/lib/api'
import { focusFilmFrames } from '../src/renderer/src/lib/focus-film-resource'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6V8AAAAASUVORK5CYII='
const dataUrl = 'data:image/png;base64,' + png
const bytes = Buffer.from(png, 'base64')
const agentSessionId = 'recipient'
const pasted = (name: string) => join(fixturePath('film-owner'), '.agentmux', 'pasted', name + '.png')
function prompt(content: string, fields: Partial<AgentTimelineItem> = {}) {
  const item: AgentTimelineItem = { id: 'human', agentSessionId, kind: 'user_message', source: 'user',
    authorHuman: true, status: 'complete', createdAt: 1, updatedAt: 1, title: 'Prompt', content, ...fields }
  return projectConversationRecords({ agentSessionId, executionHostId: 'local',
    timeline: { agentSessionId, sourceHostId: 'local', revision: 1, items: [item] } })[0]!
}
const source = { providerId: 'codex', nativeSessionId: 'original' }
function reply() {
  return projectConversationRecords({ agentSessionId, executionHostId: 'worker',
    historyPage: { source, agentSessionId, nextCursor: null, items: [{
      id: 'screenshot', kind: 'assistant-message', turnId: 'turn', completedAt: 2, contentParts: [
        { kind: 'text', text: 'Layout' }, { kind: 'resource', resourceType: 'image', reference: 'immutable-reference' }
      ]
    }] } })[0]!
}
afterEach(() => { vi.restoreAllMocks() })

it('reads a real App-owned screenshot only on demand, never through an escaping symlink', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agent-film-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const { path } = await savePastedImage(home, { bytes, extension: 'png' })
  const outside = join(home, 'elsewhere.png'), link = join(home, '.agentmux', 'pasted', 'escaped.png')
  await writeFile(outside, bytes)
  await symlink(outside, link)
  const read = vi.spyOn(api.ui, 'readPastedImage').mockImplementation(path => readPastedImage(home, path))
  const frames = focusFilmFrames(prompt('Inspect\n@' + path + ' @' + path + ' @' + link), 'local', false)
  expect(read).not.toHaveBeenCalled()
  expect(frames).toHaveLength(2)
  expect(JSON.stringify(frames)).not.toContain(path)
  const image = await frames[0]!.load()
  expect(image?.type).toBe('image/png')
  expect(Buffer.from(await image!.arrayBuffer())).toEqual(bytes)
  expect(read.mock.calls).toEqual([[path]])
  expect(await frames[1]!.load()).toBeNull()
})

it('does not let a URL, another Host, an automatic input or a private record select a local image', () => {
  const path = pasted('layout'), message = prompt('@' + path)
  expect(focusFilmFrames(prompt('https://example.invalid' + path + ' @' + fixturePath('other.png')), 'local', false)).toEqual([])
  expect(focusFilmFrames(message, 'local', true)).toEqual([])
  expect(focusFilmFrames(message, 'remote', false)).toEqual([])
  expect(focusFilmFrames({ ...message, sourceHostId: 'other' }, 'local', false)).toEqual([])
  expect(focusFilmFrames(prompt('@' + path, { declaredTrigger: 'heartbeat' }), 'local', false)).toEqual([])
  expect(focusFilmFrames(prompt('@' + path, { contentEligibility: 'private' }), 'local', false)).toEqual([])
  expect(focusFilmFrames({ ...message, author: { kind: 'unknown' } }, 'local', false)).toEqual([])
  const many = Array.from({ length: 20 }, (_, i) => '@' + pasted(String(i))).join(' ')
  expect(focusFilmFrames(prompt(many), 'local', false)).toHaveLength(6)
})

it('binds cached frames to an exact revision and rejects non-raster or oversized bytes', async () => {
  const content = '@' + pasted('layout')
  const first = focusFilmFrames(prompt(content), 'local', false)[0]!
  expect(focusFilmFrames(prompt(content), 'local', false)[0]?.key).toBe(first.key)
  expect(focusFilmFrames(prompt(content, { updatedAt: 2 }), 'local', false)[0]?.key).not.toBe(first.key)
  const read = vi.spyOn(api.ui, 'readPastedImage')
  for (const dataUrl of ['https://example.invalid', 'data:image/svg+xml;base64,' + png,
    'data:image/png;base64,' + 'a'.repeat(3 * 1024 * 1024)]) {
    read.mockResolvedValueOnce({ dataUrl })
    expect(await first.load()).toBeNull()
  }
})

it('keeps a verified browser selection bound to its hash and never downgrades a rejected read to a path', async () => {
  const path = pasted('selection'), browser = { hostId: 'local', browserId: 'page', navigationId: null }
  const attachment = { hostId: 'local', mimeType: 'image/png' as const, path, width: 1, height: 1, sha256: 'b'.repeat(64) }
  const inputContext: NonNullable<AgentTimelineItem['inputContext']> = { kind: 'browser', version: 1, capturedAt: 1,
    browser, page: { url: 'https://example.invalid' }, selection: { kind: 'region', capturedAt: 1,
      source: { ...browser, association: 'unknown' }, attachment } }
  const pastedRead = vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue({ dataUrl })
  const exact = vi.spyOn(api.browser, 'readSelectionImage').mockResolvedValueOnce({ dataUrl }).mockResolvedValue(null)
  const frames = () => focusFilmFrames(prompt('@' + path, { inputContext, inputContextSource: 'host-capture' }), 'local', false)
  const [first] = frames()
  expect(exact).not.toHaveBeenCalled()
  expect((await first!.load())?.size).toBe(bytes.length)
  expect(exact).toHaveBeenCalledWith(attachment)
  attachment.sha256 = 'c'.repeat(64)
  const next = frames()
  expect(next).toHaveLength(1)
  expect(next[0]!.key).not.toBe(first!.key)
  expect(await next[0]!.load()).toBeNull()
  expect(focusFilmFrames(prompt('@' + path, { inputContext, inputContextSource: 'caller-declared' }), 'local', false)).toEqual([])
  expect(pastedRead).not.toHaveBeenCalled()
})

it('requests only the exact visible native part under the byte budget and rejects a changed receipt', async () => {
  const message = reply()
  const receipt: AgentSessionHistoryResourceReadResult = { agentSessionId, source, recordId: 'screenshot', turnId: 'turn',
    partIndex: 1, reference: 'immutable-reference', result: { status: 'read', dataBase64: png, mimeType: 'image/png',
      byteLength: bytes.length, width: 1, height: 1 } }
  const read = vi.spyOn(api.sessions, 'historyResource').mockResolvedValue(receipt)
  const frames = focusFilmFrames(message, 'worker', false)
  expect(frames).toHaveLength(1)
  expect(read).not.toHaveBeenCalled()
  expect(focusFilmFrames({ ...message, contentParts: [] }, 'worker', false)).toEqual([])
  expect(focusFilmFrames(message, 'worker', true)).toEqual([])
  expect(focusFilmFrames(message, 'other', false)).toEqual([])
  expect((await frames[0]!.load())?.size).toBe(bytes.length)
  expect(read).toHaveBeenCalledWith({ hostId: 'worker', agentSessionId }, {
    source, recordId: 'screenshot', turnId: 'turn', partIndex: 1, expectedReference: 'immutable-reference',
    representation: 'image', maxBytes: 2 * 1024 * 1024 })
  for (const wrong of [{ agentSessionId: 'other' }, { recordId: 'different' }, { reference: 'replaced' },
    { partIndex: 0 }, { source: { ...source, nativeSessionId: 'different' } }, { turnId: 'changed' }]) {
    read.mockResolvedValueOnce({ ...receipt, ...wrong })
    expect(await frames[0]!.load()).toBeNull()
  }
  read.mockRejectedValueOnce(new Error('permission withdrawn'))
  expect(await frames[0]!.load()).toBeNull()
})
