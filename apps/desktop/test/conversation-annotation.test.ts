// @vitest-environment node
import { formatConversationQuote, parseConversationQuote } from '@agentmux/core/conversation-quote'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '../src/renderer/src/store.js'

vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
const initialState = useAppStore.getState()
afterEach(() => { useAppStore.setState(initialState, true) })

it('appends consecutive annotations to the original draft in order with their exact whitespace', () => {
  const store = useAppStore.getState()
  const annotation = { sourceSessionId: 'session', messageId: 'one', quote: 'First passage', note: '  First note\n' }
  const first = formatConversationQuote(annotation)
  const second = formatConversationQuote({ ...annotation, messageId: 'two', quote: 'Next passage', note: 'Second note  ' })
  store.setAgentComposerDraft('session', 'Existing draft\n')
  store.appendAgentComposerDraft('session', first)
  const appended = useAppStore.getState().agentComposerDrafts.session!
  expect(parseConversationQuote(appended)).toEqual({ ...annotation, note: 'Existing draft\n\n\n' + annotation.note })
  const edited = appended.replace('Existing draft', 'Edited opening')
  store.setAgentComposerDraft('session', edited)
  expect(parseConversationQuote(useAppStore.getState().agentComposerDrafts.session!)).toEqual({ ...annotation, note: 'Edited opening\n\n\n' + annotation.note })
  store.appendAgentComposerDraft('session', second)
  expect(useAppStore.getState().agentComposerDrafts.session).toBe(edited + '\n\n' + second)
})
