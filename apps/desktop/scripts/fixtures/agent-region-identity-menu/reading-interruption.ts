import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import type { ConversationObservation } from '@agentmux/core/conversation'

type Frame = Awaited<ReturnType<typeof api.conversation.readAgentConversation>>
type Changes = Awaited<ReturnType<typeof api.conversation.readConversationChanges>>
type Sample = { frame: Frame; changes: Changes; expected: { sessionId: string; draft: string } }

/** The Workbench, SessionPane, original reader, observation subscription and xterm stay mounted. */
export function installReadingTransport(sample: Sample, empty: boolean) {
  const session = useAppStore.getState().sessions[0]!
  if (session.kind !== 'agent' || sample.expected.sessionId !== session.control.agentSessionId)
    throw Error('Original Workbench Session and Core sample must match')
  const listeners = new Set<(notice: ConversationObservation) => void>()
  const calls: { method: string; subject: string; phase: string }[] = []
  let phase: 'healthy' | 'failed' | 'retrying' | 'recovered' = empty ? 'failed' : 'healthy'
  let gate: Promise<void> | undefined
  let release: (() => void) | undefined
  const record = (method: string, input: { hostId: string; agentSessionId: string }) => {
    if (input.hostId !== session.hostId || input.agentSessionId !== session.id) throw Error('Reader requested another Session')
    calls.push({ method, subject: input.hostId + '/' + input.agentSessionId, phase })
  }
  const read = async (method: string, input: { hostId: string; agentSessionId: string }) => {
    record(method, input)
    if (phase === 'failed') throw Error('Private original conversation read interrupted')
    if (phase === 'retrying') await gate
  }
  api.conversation.readAgentConversation = async input => { await read('opening', input); return sample.frame }
  api.conversation.readConversationChanges = async input => {
    await read('changes', input)
    return sample.changes
  }
  api.conversation.observeConversation = async (input, listener) => {
    record('observe', input)
    const controller = new AbortController()
    listeners.add(listener)
    return { ...input, coverage: sample.frame.coverage, scope: sample.frame.scope, sourceHostId: sample.frame.sourceHostId, closed: controller.signal,
      dispose() { listeners.delete(listener); controller.abort() } }
  }
  api.conversation.releaseConversationView = async input => ({ ...input, sourceHostId: sample.frame.sourceHostId,
    viewId: sample.frame.window.id, released: input.view === sample.frame.window.view })
  useAppStore.setState(state => ({ agentNames: { ...state.agentNames, [session.id]: '对话阅读修复与验收' } }))
  useAppStore.getState().setAgentComposerDraft(session.id, sample.expected.draft)
  const probe = {
    fail() {
      if (!listeners.size) throw Error('No actual observation consumer')
      phase = 'failed'
      for (const listener of listeners) listener({ ...sample.frame.scope, hostId: session.hostId, agentSessionId: session.id,
        sourceHostId: sample.frame.sourceHostId, source: sample.frame.scope.sources.find(s => s.kind === 'native')!, kind: 'invalidated' })
    },
    arm() { phase = 'retrying'; gate = new Promise<void>(resolve => { release = resolve }) },
    finish() { if (!release) throw Error('Original retry has not started'); phase = 'recovered'; release() },
    facts() { return { phase, calls, observing: listeners.size, draft: useAppStore.getState().agentComposerDrafts[session.id],
      run: useAppStore.getState().sessions.find(current => current.id === session.id)?.control.run.runId,
      mode: useAppStore.getState().viewModes[session.id] } }
  }
  Object.assign(window, { readingInterruption: probe })
}
