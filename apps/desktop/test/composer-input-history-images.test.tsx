// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { expect, it, vi } from 'vitest'
import type { AgentInputImageReference, AgentSessionUserMessage } from '@agentmux/core'
import { fileUploadRevision } from '@agentmux/core/files'
import { projectComposerDocument } from '@agentmux/client-ui/composer-document'
import { expandComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { AgentComposer } from '@agentmux/client-ui/components/AgentComposer'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useComposerInputHistory } from '../src/renderer/src/lib/use-composer-input-history'
import type { ComposerInsertionHandle } from '@agentmux/client-ui/composer-insertion'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const session = composerSession()
const body = 'Long captured prompt with an image'
const image: AgentInputImageReference = {
  start: 0,
  end: 4,
  bodyRevision: fileUploadRevision(new TextEncoder().encode(body)),
  upload: {
    hostId: 'local',
    agentSessionId: session.id,
    expectedRun: { runId: 'original-run' },
    operationId: 'history-image',
    name: 'history.png',
    mimeType: 'image/png',
    byteLength: 3,
    revision: fileUploadRevision(new Uint8Array([1, 2, 3]))
  }
}
const message: AgentSessionUserMessage = {
  id: 'captured-history-image',
  rawId: 'captured-history-image',
  agentSessionId: session.id,
  source: { kind: 'captured', submissionId: 'captured-history-image' },
  author: { kind: 'human' },
  publicContent: 'confirmed',
  content: body,
  contentParts: [{ kind: 'text', text: body }],
  inputImages: [image]
}
let fill!: (value?: AgentSessionUserMessage) => Promise<unknown>
let copyOriginal!: (value?: AgentSessionUserMessage) => Promise<unknown>

function Surface() {
  const insertion = useRef<ComposerInsertionHandle>(null)
  const draft = useAppStore(state => state.agentComposerDrafts[session.id] ?? '')
  const history = useComposerInputHistory({ sessionId: session.id, control: session.control, visible: true, readOnly: false, insertion })
  fill = (value = message) => history.fill(value)
  copyOriginal = (value = message) => history.copy(value)
  return <>
    <AgentComposer value={draft} onChange={value => useAppStore.getState().setAgentComposerDraft(session.id, value)}
      disabled={false} placeholder="Message" insertionRef={insertion} />
    <button type="button">Fill</button>
    <button type="button">Copy</button>
  </>
}

it('fills and copies a captured long input with its original upload identity intact', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue()
  await dom.render(<Surface />)
  await act(async () => { await fill() })
  const filled = expandComposerInput(dom.draft()!)
  expect(filled.text).toBe(`Keep my draft ${body}`)
  expect(filled.inputImages).toHaveLength(1)
  expect(filled.inputImages[0]?.upload.operationId).toBe(image.upload.operationId)
  expect(filled.inputImages[0]?.upload.expectedRun.runId).toBe('original-run')
  await act(async () => { await copyOriginal() })
  expect(copy).toHaveBeenCalledExactlyOnceWith(body)
  await act(async () => expect((dom.container.querySelector('[role="textbox"]') as HTMLElement & { editor: import('@tiptap/core').Editor }).editor.commands.undo()).toBe(true))
  expect(dom.draft()).toBe('Keep my draft')
})

it('rejects a saved input from another Session without changing the draft or copying', async () => {
  await dom.render(<Surface />)
  const foreign = { ...message, agentSessionId: 'other-session' }
  await expect(fill(foreign)).rejects.toThrow('不属于原 Agent')
  await expect(copyOriginal(foreign)).rejects.toThrow('不属于原 Agent')
  expect(dom.draft()).toBe('Keep my draft')
})

it('previews a captured image with its original upload and text range, then restores the untouched draft', async () => {
  const text = `Before ${body} after`
  const original = { ...image, start: 7, end: 11, bodyRevision: fileUploadRevision(new TextEncoder().encode(text)) }
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  vi.spyOn(api.sessions, 'readHistory').mockImplementation(async (reference, input) => ({
    ...reference, source: input.source, kind: 'user-message', revision: 'a'.repeat(64),
    availability: input.source === 'captured' ? 'available' : 'empty', order: 'newest-first', items: [],
    userMessages: input.source === 'captured' ? [{ ...message, content: text, contentParts: [{ kind: 'text', text }], inputImages: [original] }] : [],
    budgetBytes: 128 * 1024, scan: { examined: input.source === 'captured' ? 1 : 0, complete: true }, nextCursor: null
  }))
  useAppStore.setState({ timelines: {}, agentComposerHistory: {}, agentComposerHistoryNavigation: {} })
  await dom.render(<AgentSessionComposer sessionId={session.id} />)
  const editor = (dom.editor() as HTMLElement & { editor: import('@tiptap/core').Editor }).editor
  await act(async () => { dom.editor().focus(); editor.commands.setTextSelection(3) })
  await dom.press('ArrowUp')
  await vi.waitFor(() => {
    expect(expandComposerInput(projectComposerDocument(editor.state.doc).text)).toEqual({ text, inputImages: [original] })
  })
  expect(dom.draft()).toBe('Keep my draft')
  await dom.press('ArrowDown')
  expect(dom.editorText()).toBe('Keep my draft')
  expect(editor.state.selection.from).toBe(3)
  expect(dom.draft()).toBe('Keep my draft')
  expect(submit).not.toHaveBeenCalled()
})
