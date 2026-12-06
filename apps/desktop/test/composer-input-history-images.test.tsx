// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { expect, it, vi } from 'vitest'
import type { AgentInputImageReference, AgentSessionUserMessage } from '@agentmux/core'
import { fileUploadRevision } from '@agentmux/core/files'
import { expandComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { AgentComposer } from '@agentmux/client-ui/components/AgentComposer'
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
