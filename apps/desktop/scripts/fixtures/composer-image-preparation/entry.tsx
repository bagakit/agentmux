import { conversationRevision, projectConversationTimeline, parseConversationReadPage, type ConversationTimelineReadInput } from '@agentmux/core/conversation'
import type { AgentTimelineSnapshot } from '@agentmux/core'
import { mountThemeRuntime } from '@agentmux/client-ui/theme'
import { fileUploadRevision } from '@agentmux/core/files'
import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import { createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { fixturePath } from '../../../../../test/fixture-values.mjs'

const now = Date.now()
function conversation(input: ConversationTimelineReadInput) {
  const { hostId: owner, agentSessionId: id } = input
  const items: AgentTimelineSnapshot['items'] = [
    { id: id + '-input', agentSessionId: id, kind: 'user_message', source: 'user', status: 'complete', title: 'User message', content: 'We need to choose the illustrations for the project review.', authorHuman: true, createdAt: now - 40000, updatedAt: now - 40000 },
    { id: id + '-reply', agentSessionId: id, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Reply', content: 'Which references should I compare?', createdAt: now - 10000, updatedAt: now - 10000 }
  ]
  const timeline: AgentTimelineSnapshot = { agentSessionId: id, sourceHostId: owner, revision: 2, items,
    stream: { epoch: 'fixture-stream-' + id, revision: 2, sequence: 2, origin: 'beginning', gaps: [],
      positions: items.map((item, at) => ({ id: item.id, firstSequence: at + 1, sequence: at + 1, revision: conversationRevision(item) })) } }
  const projected = projectConversationTimeline({ agentSessionId: input.agentSessionId, executionHostId: owner, timeline })
  const checkpoint = { hostId: owner, agentSessionId: input.agentSessionId, sourceHostId: owner,
    frontier: { hostId: owner, agentSessionId: input.agentSessionId, scope: projected.scope, ...(input.inputProjection ? { inputProjection: input.inputProjection } : {}),
      cuts: [{ kind: 'captured' as const, epoch: timeline.stream!.epoch, sequence: timeline.stream!.sequence }] } }
  const units = [...projected.events].reverse().map(event => ({ kind: 'item' as const, item: { event, records: projected.records.filter(record => event.recordIds.includes(record.id)) } }))
  return parseConversationReadPage({ hostId: owner, agentSessionId: input.agentSessionId, sourceHostId: owner, scope: projected.scope,
    coverage: projected.coverage, ...(input.processDetails ? { processDetails: input.processDetails } : {}), order: { ...projected.order, direction: 'newest-first' }, items: units, nextCursor: null,
    budgetBytes: input.maxBytes ?? 65536, window: { id: 'fixture-window-' + input.agentSessionId, revision: 1, itemCount: units.length,
      complete: true, view: 'fixture-view-' + input.agentSessionId, replay: 'fixture-replay', checkpoint,
      outside: { older: null, newer: null }, navigation: { older: null, newer: null } } }, input)
}
api.conversation.readAgentConversation = async input => conversation(input)
api.conversation.readConversationChanges = async input => { const page = conversation(input); return { ...page, checkpoint: page.window.checkpoint, more: false } }
api.conversation.observeConversation = async input => {
  const page = conversation(input), closed = new AbortController()
  return { hostId: input.hostId, agentSessionId: input.agentSessionId, sourceHostId: input.hostId, scope: page.scope, coverage: page.coverage, closed: closed.signal, dispose() { closed.abort() } }
}
api.conversation.releaseConversationView = async input => ({ hostId: input.hostId, agentSessionId: input.agentSessionId, sourceHostId: input.hostId, viewId: input.view, released: true })
await import('../agent-region-actions/entry')
const state = useAppStore.getState()
mountThemeRuntime(window, state.config?.appearance ?? {})
const session = state.sessions.find(s => s.kind === 'agent')!
const tabId = 'region-actions-tab'
const tab = createWorkbenchTab(tabId, { regionId: 'region-actions-target', kind: 'agent', phase: 'attached',
  workspaceId: state.activeWorkspaceId!, sessionId: session.id })
const draft = 'Compare these references for the project review.'
useAppStore.setState({ tabs: { [tabId]: tab }, agentNames: { [session.id]: 'Project review' },
  viewModes: { [session.id]: 'activity' }, agentComposerDrafts: { [session.id]: draft } })

const submissions: string[] = []
useAppStore.setState({ send: (_owner, text) => { submissions.push(text); return true } })
const saves = new Map<number, () => void>()
const previews = new Map<string, string>()
api.ui.savePastedImage = async ({ bytes }) => {
  const index = bytes[bytes.length - 1]!
  const path = fixturePath('.agentmux/pasted/reference-' + index + '.webp')
  previews.set(path, 'data:image/webp;base64,' + btoa(Array.from(bytes, n => String.fromCharCode(n)).join('')))
  await new Promise<void>(resolve => saves.set(index, resolve))
  return path
}
api.ui.retainInputImage = async ({ session, mimeType, bytes }) => ({
  upload: { hostId: session.hostId, agentSessionId: session.agentSessionId, expectedRun: session.run!, name: 'reference.webp',
    operationId: 'original-' + bytes[bytes.length - 1], mimeType, byteLength: bytes.length, revision: fileUploadRevision(bytes) },
  observation: 'confirmed'
})
api.ui.readPastedImage = async path => previews.has(path) ? { dataUrl: previews.get(path)! } : null
Object.assign(window, { imagePreparationScene: {
  reset() {
    saves.clear()
    const store = useAppStore.getState()
    store.recordAgentComposerHistory(session.id, 'Previous question about the design')
    store.setAgentComposerDraft(session.id, 'Compare these references.')
  },
  paste(images: string[], selection?: number | { from: number; to: number }) {
    const data = new DataTransfer()
    for (const [i, base64] of images.entries()) {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
      data.items.add(new File([bytes, Uint8Array.of(i)], ['Focus.webp', 'Survey.webp', 'Recall.webp'][i]!, { type: 'image/webp' }))
    }
    const editor = document.querySelector<HTMLElement & { editor: import('@tiptap/core').Editor }>('.tiptap')!
    editor.editor.view.focus()
    editor.editor.commands.setTextSelection(selection ?? editor.editor.state.doc.content.size - 1)
    editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
  },
  finish(index: number) { const resolve = saves.get(index); if (!resolve) throw Error('Original save is not waiting'); resolve() },
  facts() { return { draft: useAppStore.getState().agentComposerDrafts[session.id], saves: [...saves.keys()], submissions } }
} })
