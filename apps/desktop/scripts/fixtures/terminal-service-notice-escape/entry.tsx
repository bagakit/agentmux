import '../result-ready-input-continuity/entry'
import { flushSync } from 'react-dom'
import { mountThemeRuntime } from '@agentmux/client-ui/theme'
import { createClientUiRoot } from '../../../test/helpers/client-ui-render'
import { FocusContextRow } from '../../../src/renderer/src/components/FocusContextRow'
import { createFocusProjectionSelector } from '../../../src/renderer/src/lib/focus-context'
import { stopSessionInBackground } from '../../../src/renderer/src/lib/session-stop-background'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import type { RuntimeEvent } from '../../../src/shared/contracts'

// Reuse the healthy two-Region Renderer fixture. Only existing API facts/failures are controlled;
// neither TerminalView nor its notification children are replaced with a fixture component.
const original = (window as any).resultReady
mountThemeRuntime(window, { appAppearance: 'dark' })
const attach = api.sessions.attach, resize = api.sessions.resize, write = api.sessions.write
const recover = api.sessions.recover
const onEvent = api.sessions.onEvent
const listeners = new Set<Parameters<typeof api.sessions.onEvent>[0]>()
api.sessions.onEvent = (listener, ...args) => {
  listeners.add(listener); const dispose = onEvent(listener, ...args)
  return () => { listeners.delete(listener); dispose() }
}
const ownAttachments = new Set<string>()
let mode = 'healthy', delayed: (() => void) | null = null, redrawCalls = 0, liveCursor: number | null = null
let historyAttachment: { attachmentId: string, afterByte: number } | null = null
let historyReads: Array<{ attachmentId: string, afterByte: number }> = []
let resumeOperation: string | undefined
let stopCalls = 0
const current = () => useAppStore.getState().sessions.find(s => s.id === original.sessionId)!
api.sessions.attach = async (...args) => {
  const attached = await attach(...args)
  // Confirm the checkpoint policy independently of the replay byte stream.
  const result = attached.terminal.type === 'basic-vt' ? { ...attached, terminal: {
    ...attached.terminal, checkpoint: { ...attached.terminal.checkpoint,
      historyPolicy: { status: 'observed' as const, scrollbackRows: 1000 } }
  } } : attached
  if (args[0].kind !== 'agent' || args[0].agentSessionId !== original.sessionId) return result
  ownAttachments.add(result.attachmentId)
  if (mode === 'reveal') await new Promise<void>(resolve => { delayed = resolve })
  if (mode === 'continuation') return { ...result, terminal: { type: 'unknown', reason: 'origin_unknown' } }
  if (mode === 'geometry' || mode === 'all') return { ...result, currentSize: null,
    terminal: { type: 'unknown', reason: 'origin_unknown' } }
  if (mode === 'gap') return { ...result, terminal: { type: 'unknown', reason: 'source_gap' },
    gap: { requestedFromByte: 0, firstAvailableByte: 0 } }
  if (mode === 'history') historyAttachment = { attachmentId: result.attachmentId, afterByte: result.session.latestOutputBytes }
  return result
}
api.sessions.resize = async (...args) => {
  if (ownAttachments.has(args[0]) && (mode === 'viewport' || mode === 'all'))
    throw new Error('Private viewport synchronization failure Diagnostic: cursor=123')
  return resize(...args)
}
api.sessions.refreshAttachment = async () => { throw new Error('Private observation failure Diagnostic: cursor=' + Date.now()) }
useAppStore.setState({ refreshSession: async () => current() })
api.sessions.replay = async (attachmentId, afterByte) => {
  historyReads.push({ attachmentId, afterByte })
  throw new Error('Private retained history read failure')
}
api.sessions.redraw = async () => { redrawCalls++; return undefined }
function event(data: string, startByte: number) {
  const session = current(), dataBytes = new TextEncoder().encode(data), endByte = startByte + dataBytes.length
  const value: RuntimeEvent = { type: 'core', hostId: session.hostId, event: { type: 'terminal-output',
    agentSessionId: session.id, run: session.control.run, data, dataBytes,
    evidence: { source: 'terminal-output', observedAt: Date.now(), run: session.control.run, outputByteRange: { startByte, endByte } } } }
  for (const listener of listeners) listener(value)
  return endByte
}
api.sessions.write = async (...args) => {
  await write(...args)
  if (liveCursor !== null && args[0].kind === 'agent' && args[0].agentSessionId === original.sessionId)
    liveCursor = event(typeof args[1] === 'string' ? args[1] : String.fromCharCode(...args[1]), liveCursor)
}
function observed(value: boolean) {
  flushSync(() => useAppStore.setState(state => ({ sessions: state.sessions.map(s => s.id === original.sessionId
    ? { ...s, ...(value ? { terminalCapability: { state: 'unknown', mode: 'degraded', reason: 'handshake-timeout', run: s.control.run, observedAt: Date.now() } } : { terminalCapability: undefined }) }
    : s) })))
}
Object.assign(window, { terminalNotice: {
  seed(value: string, readonly = false) { mode = value; delayed = null; liveCursor = null; historyAttachment = null; historyReads = []; original.seed(readonly ? 'readonly' : 'healthy');
    if (['session', 'all', 'attachment'].includes(value)) observed(true)
  }, observed, facts: () => {
    const nativeOverlays = document.querySelectorAll('.service-disclosure__details:popover-open').length
    return { ...original.facts(), redrawCalls, nativeOverlays, nativeOpen: nativeOverlays > 0 }
  }, terminal: () => original.terminal(),
  observation() {
    const session = current(), state = useAppStore.getState()
    return { terminalCapability: session.terminalCapability, notifications: state.notificationEvents.map(event => event.message),
      view: state.viewModes[session.id], operation: resumeOperation, overlays: document.querySelectorAll('.service-disclosure').length,
      historyAttachment, historyReads }
  },
  async failResume() {
    const session = current()
    api.sessions.recover = async (_control, _workspace, operationId) => {
      resumeOperation = operationId
      throw new Error('The recovery service did not return the original receipt.')
    }
    try { await useAppStore.getState().recoverSession(session.id) }
    finally { api.sessions.recover = recover }
  },
  confirmResume() {
    const session = current()
    if (session.kind !== 'agent' || !resumeOperation) throw new Error('Missing original fixture operation.')
    useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
      type: 'agent-lifecycle-observed', agentSessionId: session.id,
      lifecycle: { kind: 'resume', lifecycleOperationId: 'native-recovery', operationId: resumeOperation,
        phase: 'prepared-run', expectedRun: session.control.run },
      evidence: { source: 'agentmux', run: session.control.run, observedAt: Date.now() }
    } })
  },
  async stopUnconfirmed() {
    const session = current()
    if (session.kind !== 'agent') throw new Error('The fixture needs its original Agent.')
    const stop = api.sessions.stop
    api.sessions.stop = async () => {
      stopCalls++
      throw Object.assign(new Error('The original Stop reply did not arrive.'), { code: 'SESSION_STOP_TIMEOUT' })
    }
    try { await stopSessionInBackground({ control: session.control, operationId: 'fixture-original-stop' }) }
    finally { api.sessions.stop = stop }
    useAppStore.setState(state => ({ agentFocus: { ...state.agentFocus, execution: { sessionId: session.id, history: [] } } }))
    const context = createFocusProjectionSelector()(useAppStore.getState()).contexts.find(item => item.id === session.id)
    if (!context) throw new Error('The original Focus card is missing.')
    const host = document.createElement('aside')
    host.id = 'original-focus-card'
    Object.assign(host.style, { position: 'fixed', top: '56px', right: '16px', width: '300px', zIndex: '45', background: 'var(--surface-1)' })
    document.body.append(host)
    const root = createClientUiRoot(host)
    flushSync(() => root.render(<FocusContextRow context={context} selected={false} onSelect={() => {}} />))
  },
  stopFacts: () => ({ calls: stopCalls, operations: useAppStore.getState().agentOperations }),
  releaseReveal() { delayed?.(); delayed = null }, visible: (value: boolean) => original.visible(value),
  historyFailure() { liveCursor = event('\r\nagent > recovered live prompt', 100_000) },
  newCause() { flushSync(() => useAppStore.setState(state => ({ sessions: state.sessions.map(s => s.id === original.sessionId
    ? { ...s, terminalCapability: undefined, terminalOutputChannel: { state: 'failed', reason: 'reattach-failed', observedAt: Date.now() } } : s) }))) },
  newRun() { flushSync(() => useAppStore.setState(state => ({ sessions: state.sessions.map(s => s.id === original.sessionId
    ? { ...s, control: { ...s.control, run: { ...s.control.run, runId: s.control.run.runId + '-new', generation: s.control.run.generation + 1 } } } : s) }))) }
} })
