import { EventEmitter } from 'node:events'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { WebContents, WebFrameMain } from 'electron'
import { expect, it, vi } from 'vitest'
import { CaptureSequenceOwner } from '../src/main/capture-sequence'
import { assertAppDocumentSender, isAppDocumentSender } from '../src/main/ipc-sender-trust'
import { WorkbenchDocumentSources } from '../src/main/workbench-document-sources'

const documentPath = resolve('app', 'index.html')
const documentUrl = pathToFileURL(documentPath).href

it('requires the exact live root frame and a source named by the original loader', () => {
  const source = { mode: 'prod' as const, filePath: documentPath }
  const frame = { url: documentUrl + '?renderer-update=original#anchor', detached: false, isDestroyed: () => false }
  const contents = { mainFrame: frame, isDestroyed: () => false }, event = { sender: contents, senderFrame: frame }
  expect(isAppDocumentSender(event, contents, { current: source, loading: null })).toBe(true)
  expect(isAppDocumentSender(event, contents, { current: null, loading: source })).toBe(true)
  expect(isAppDocumentSender(event, contents, { current: null, loading: null })).toBe(false)
  expect(isAppDocumentSender({ ...event, sender: { ...contents } }, contents, { current: source, loading: null })).toBe(false)
  expect(isAppDocumentSender({ ...event, senderFrame: { ...frame } }, contents, { current: source, loading: null })).toBe(false)
  expect(isAppDocumentSender({ ...event, senderFrame: null }, contents, { current: source, loading: null })).toBe(false)
  frame.detached = true
  expect(() => assertAppDocumentSender(event, contents, { current: source, loading: null })).toThrow('Untrusted application')
  frame.detached = false; frame.isDestroyed = () => true
  expect(isAppDocumentSender(event, contents, { current: source, loading: null })).toBe(false)
  frame.isDestroyed = () => false; contents.isDestroyed = () => true
  expect(isAppDocumentSender(event, contents, { current: source, loading: null })).toBe(false)
})

it('requires a fresh native root commit and matching IPC route after a crash reuses the detached wrapper', () => {
  const documents = new WorkbenchDocumentSources()
  const frame = { url: documentUrl, detached: false, isDestroyed: () => false,
    processId: 4, routingId: 1, frameToken: 'first', parent: null, get top() { return frame } }
  const contents = Object.assign(new EventEmitter(), { mainFrame: frame, isCrashed: () => false,
    isDestroyed: () => false, isLoadingMainFrame: () => false })
  const fromFrameToken = vi.fn((): WebFrameMain | null => frame as unknown as WebFrameMain)
  documents.observe(contents as unknown as WebContents, { fromFrameToken })
  const finish = documents.begin({ mode: 'prod', filePath: documentPath })
  const commit = () => contents.emit('did-navigate', {}, frame.url)
  const sender = { sender: contents, senderFrame: frame, processId: 4, frameId: 1 }
  const accepted = (event = sender) => isAppDocumentSender(event, contents, documents.read())
  commit()
  finish()
  expect(accepted()).toBe(true)
  expect(fromFrameToken).not.toHaveBeenCalled()
  frame.detached = true
  commit()
  expect(accepted()).toBe(false)
  contents.emit('render-process-gone')
  commit()
  expect(accepted()).toBe(false)
  frame.frameToken = 'second'
  frame.routingId = 8
  const newSender = { ...sender, frameId: 8 }
  expect(accepted(newSender)).toBe(false)
  commit()
  expect(accepted(newSender)).toBe(true)
  expect(fromFrameToken).toHaveBeenCalledWith(4, 'second')
  expect(accepted()).toBe(false)
  expect(accepted({ ...newSender, processId: 3 })).toBe(false)
  expect(accepted({ ...newSender, senderFrame: { ...frame } })).toBe(false)
  fromFrameToken.mockReturnValueOnce(null)
  expect(accepted(newSender)).toBe(false)
  frame.isDestroyed = () => true
  expect(accepted(newSender)).toBe(false)
  frame.isDestroyed = () => false
  contents.emit('did-start-navigation', {}, frame.url, true, true)
  expect(accepted(newSender)).toBe(true)
  const earlierSources = documents.read()
  contents.emit('did-start-navigation', {}, frame.url, false, true)
  expect(accepted(newSender)).toBe(false)
  expect(isAppDocumentSender(newSender, contents, earlierSources)).toBe(false)
  contents.emit('did-stop-loading')
  expect(accepted(newSender)).toBe(true)
  contents.emit('did-start-navigation', {}, frame.url, false, true)
  frame.frameToken = 'third'
  frame.routingId = 13
  contents.emit('did-stop-loading')
  expect(accepted(newSender)).toBe(false)
  commit()
  expect(accepted(newSender)).toBe(false)
  expect(accepted({ ...newSender, frameId: 13 })).toBe(true)
  contents.emit('render-process-gone')
  expect(accepted({ ...newSender, frameId: 13 })).toBe(false)
  Object.defineProperty(frame, 'frameToken', { get: () => { throw new Error('Disposed') } })
  expect(commit).not.toThrow()
  expect(accepted({ ...newSender, frameId: 13 })).toBe(false)
})

const globalHandlers = vi.hoisted(() => new Set<string>())
vi.mock('electron', () => ({ ipcMain: { handle(channel: string) {
  if (globalHandlers.has(channel)) throw new Error('Duplicate handler: ' + channel)
  globalHandlers.add(channel)
} } }))

it('recreates the workbench while capture sequences keep their own IPC channels', () => {
  const unused = (): never => { throw new Error('Reopening the workbench must not select or record a new capture') }
  const ports = { directory: '', home: '', appearance: unused, native: unused, select: unused }
  const original = new CaptureSequenceOwner(ports)
  expect(new CaptureSequenceOwner(ports)).not.toBe(original)
  expect(globalHandlers.size).toBe(0)
})
