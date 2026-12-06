// @vitest-environment happy-dom
import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const input = () => dom.editor() as HTMLElement & { editor: Editor }

it('real Agent Composer keeps Chinese composition, external append, undo and redo on one draft', async () => {
  useAppStore.getState().setAgentComposerDraft('agent-1', '前后')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await act(async () => {
    input().editor.commands.setTextSelection(2)
    input().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    input().editor.view.dispatch(input().editor.state.tr.insertText('拼', 2))
  })
  await act(async () => { useAppStore.getState().setAgentComposerDraft('agent-1', '前拼后追加') })
  await act(async () => { input().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '拼' })) })
  await act(async () => new Promise(resolve => queueMicrotask(resolve)))
  expect(dom.editorText()).toBe('前拼后追加')
  await act(async () => { expect(input().editor.commands.undo()).toBe(true) })
  expect(dom.editorText()).toBe('前后追加')
  await act(async () => { expect(input().editor.commands.redo()).toBe(true) })
  expect(dom.editorText()).toBe('前拼后追加')
})
