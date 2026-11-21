import { fixtureEpoch as _reshape_fixtureEpoch } from "../../../../../test/fixture-values.mjs"
import { fixturePath as _hygiene_fixturePath } from "../../lib/fixture-values.mjs"
import { flushSync } from 'react-dom'
import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import { messageDeliveryDiagnostics } from '../../../src/renderer/src/lib/message-delivery-diagnostics'
import { startDeliveryAttempt } from '@agentmux/client-ui/delivery-diagnostics'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'

const config = api.config.get, snapshot = api.sessions.snapshot
api.config.get = async () => {
  const original = await config()
  return { ...original, workspaces: original.workspaces.map(workspace => ({ ...workspace,
    path: workspace.path.startsWith('/') ? workspace.path : (_hygiene_fixturePath("preview/") + (workspace.path) + "") })) }
}
api.sessions.snapshot = async () => {
  const original = await snapshot()
  return { ...original, sessions: original.sessions.map(session => ({ ...session,
    workspacePath: session.workspacePath.startsWith('/') ? session.workspacePath : (_hygiene_fixturePath("preview/") + (session.workspacePath) + "") })) }
}
const attach = api.sessions.attach
api.sessions.attach = async (...args) => {
  const snapshot = await attach(...args)
  return { ...snapshot, terminal: snapshot.terminal.type !== 'basic-vt' ? snapshot.terminal : {
    ...snapshot.terminal, restoreBytes: new TextEncoder().encode('\x1b[0m'), checkpoint: {
      ...snapshot.terminal.checkpoint, restoreSize: snapshot.terminal.checkpoint.size,
      restoreScrollbackRows: 0, resizeAfterRestoreBytes: 0
    }
  } }
}
await import('../agent-region-actions/entry')
mountThemeRuntime(window, useAppStore.getState().config?.appearance ?? {})
const base = (window as any).regionActions
const copies: string[] = []
let copyFails = false
const journalActions: { action: string; args: unknown[] }[] = []
let finishJournalStop: (() => void) | undefined
api.ui.writeClipboardText = async text => { if (copyFails) throw new Error('Private clipboard refused'); copies.push(text) }
api.continuousProgress.list = async () => []
// The fixture supplies existing Store/API facts; it never owns admission or sends to a user Run.
const probe = {
  seedPendingNavigation(appearance: 'dark' | 'light') {
    base.mode('terminal')
    updateThemeSelection({ ...useAppStore.getState().config?.appearance, appAppearance: appearance })
    const [session, neighbor] = useAppStore.getState().sessions
    const entries = ['核对当前工作区的恢复状态。', '保留原草稿，再查看这条消息的完整内容。', '确认相邻工作区仍在运行。'].map((text, index) => ({
      operationId: `private-pending-navigation-${index}`, runId: session!.control.run.runId, text,
      status: 'queued' as const, promptCondition: null, awaitingExplicitSend: true as const, enqueuedAt: Date.now() + index
    }))
    flushSync(() => useAppStore.setState({
      agentComposerDrafts: { [session!.id]: '保留当前输入草稿', [neighbor!.id]: '邻侧草稿保持可用' },
      agentSteerQueues: { [session!.id]: entries }
    }))
    return entries
  },
  seedQueuedEditor(appearance: 'dark' | 'light', long: boolean) {
    base.mode('terminal')
    updateThemeSelection({ ...useAppStore.getState().config?.appearance, appAppearance: appearance })
    const session = useAppStore.getState().sessions[0]!
    const text = long
      ? ['先核对当前工作区的待办和未提交改动。', '逐项记录仍需复查的文件和原因。', '保留原会话的草稿和运行记录。', '最后整理一份简短结果。'].join('\n\n')
      : '确认还有哪些项目可以清理。'
    const entry = { operationId: 'private-queued-editor', runId: session.control.run.runId, text,
      status: 'queued' as const, promptCondition: null, awaitingExplicitSend: true as const, enqueuedAt: Date.now() }
    copies.length = 0
    flushSync(() => useAppStore.setState({
      agentComposerDrafts: { [session.id]: '保留当前输入草稿' },
      agentSteerQueues: { [session.id]: [entry] }
    }))
    return { sessionId: session.id, entry }
  },
  changeQueuedEditorOriginal(sessionId: string, operationId: string, expectedText: string) {
    useAppStore.getState().editQueuedAgentSteer(sessionId, operationId, expectedText, '这条待发消息已由另一个入口更新。')
  },
  async seed(kind: 'preparation' | 'unknown' | 'legacy' | 'compaction' | 'first-wait' | 'exhausted' | 'observer' | 'density', appearance: 'dark' | 'light') {
    const generation = base.mode('terminal')
    updateThemeSelection({ ...useAppStore.getState().config?.appearance, appAppearance: appearance })
    const session = useAppStore.getState().sessions[0]!
    const operationId = `private-message-${kind}`
    const condition = { expectedRun: session.control.run, afterSubmissionId: null }
    const reason = kind === 'compaction' || kind === 'first-wait' || kind === 'exhausted' ? 'context-compaction' : undefined
    const raw = 'This call ended during read-only preparation before attempting input. [AGENT_PROMPT_PREPARATION_FAILED] {"code":"AGENT_INPUT_PREPARATION_UNCONFIRMED","detail":"{\\"preclaimObservation\\":{\\"phase\\":\\"current-pane\\",\\"predicateEvaluations\\":294}}"}'
    const error = Object.assign(new Error(kind === 'legacy' ? raw.replace('AGENT_PROMPT_PREPARATION_FAILED', 'LEGACY_FAILURE') : raw), {
      code: kind === 'legacy' ? 'LEGACY_FAILURE' : 'AGENT_PROMPT_PREPARATION_FAILED',
      detail: JSON.stringify(reason ? { preparationWait: { reason, retrySafe: true, agentSessionId: session.id,
        runId: session.control.run.runId, operationId, inputByte: 0, nativeSourceId: 'private-native-source' } } : { preclaimObservation: { phase: 'current-pane', predicateEvaluations: 294 } }),
      ...(kind !== 'legacy' ? { controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } } : {})
    })
    const key = { kind: 'prompt' as const, agentSessionId: session.id, expectedRun: { ...session.control.run }, submissionId: operationId }
    const ref = { key, waitGeneration: 1 }
    const inputReceipt: AgentInputSubmissionReceipt | undefined = kind === 'density' ? {
      key, ref, persistence: 'confirmed', status: 'waiting', admission: null, observation: 'rejoin-needed',
      control: { ref, state: 'enabled', at: _reshape_fixtureEpoch(0, 0, 1), waiting: { phase: 'native-environment', reason: 'original-environment-unconfirmed', wake: 'explicit-rejoin', mechanism: 'unconfirmed',
        observation: { phase: 'native-peer', failure: { name: 'AgentMuxError', message: 'Original native connection is unconfirmed', code: 'AGENT_NATIVE_INPUT_UNCONFIRMED',
          detail: '{"phase":"native-peer","reason":"original-connection-absent","errno":null}',
          stack: 'Received native observation stack\n' + '  at original received frame\n'.repeat(80) + 'END_OF_RECEIVED_ERROR',
          cause: { name: 'NativeSocketError', message: 'Exact socket observation', code: 'NATIVE_SOCKET_PEER_UNCONFIRMED',
            detail: '{"phase":"original-connection-absent","errno":null}' } } } } }
    } : kind === 'observer' ? {
      key, ref, persistence: 'confirmed', status: 'waiting', admission: null, observation: 'rejoin-needed',
      control: { ref, state: 'enabled', at: Date.now(), waiting: { phase: 'observer', reason: 'observer-stopped', wake: 'explicit-rejoin',
        failure: { name: 'AbortError', message: 'This operation was aborted' }, observation: { phase: 'native-peer' } } }
    } : undefined
    const seed = startDeliveryAttempt({ agentSessionId: session.id, operationId, hostId: session.hostId, condition, execution: 'immediate' })
    const diagnostic = kind === 'first-wait' ? undefined : await messageDeliveryDiagnostics.failed(seed, error, 'core-submit', 'private-original-host')
    copies.length = 0; copyFails = false
    flushSync(() => useAppStore.setState(state => ({
      agentNames: { [session.id]: '实现与优化', [state.sessions[1]!.id]: '设计评审' },
      agentComposerDrafts: { [session.id]: '保留这条草稿，继续检查回复逻辑', [state.sessions[1]!.id]: '邻侧草稿保持可用' },
      agentSteerQueues: { [session.id]: [{ operationId, runId: session.control.run.runId,
        text: '检查主对话的 Session 恢复逻辑，应用启动时自动恢复原对话。', status: 'deferred',
        promptCondition: kind === 'unknown' || kind === 'legacy' ? condition : null,
        ...(diagnostic ? { error: error.message, errorCode: error.code, logId: diagnostic.record.logId } : {}), enqueuedAt: Date.now(),
        ...(inputReceipt ? { inputReceipt } : {}),
        ...(reason ? { preparationInputNotApplied: true, preparationWait: { reason, state: kind === 'exhausted' ? 'exhausted' : 'waiting',
          attempt: kind === 'exhausted' ? 3 : 2, maxAttempts: 3, nextAttemptAt: kind === 'exhausted' ? null : Date.now() + 4_000 } } : {}) }] }
    })))
    return { generation, operationId, logId: seed.logId, report: diagnostic, inputReceipt }
  },
  seedJournalWait(appearance: 'dark' | 'light') {
    base.mode('terminal')
    updateThemeSelection({ ...useAppStore.getState().config?.appearance, appAppearance: appearance })
    const session = useAppStore.getState().sessions[0]!
    const text = '检查原会话的恢复逻辑，并保留这条原始输入。'
    const key = { kind: 'prompt' as const, agentSessionId: session.id, expectedRun: session.control.run, submissionId: 'private-journal-wait' }
    const ref = { key, waitGeneration: 2 }
    const at = _reshape_fixtureEpoch(0, 0, 1)
    let receipt: AgentInputSubmissionReceipt = {
      key, ref, persistence: 'confirmed', status: 'waiting', observation: 'rejoin-needed', admission: null,
      control: { ref, at, state: 'enabled', waiting: { phase: 'observer', reason: 'observer-stopped', wake: 'explicit-rejoin',
        failure: { name: 'AbortError', message: 'The original observation ended' } } }
    }
    journalActions.length = 0
    api.sessions.inputMailbox = async (control, options) => ({
      agentSessionId: control.agentSessionId, queueId: 'private-original-journal',
      cut: { incarnation: 'private-journal-incarnation', throughSequence: 1 },
      budgetBytes: options?.maxBytes ?? 65536, nextCursor: null, coverage: { kind: 'recorded-inputs', unrecorded: 'unconfirmed' },
      items: control.agentSessionId === key.agentSessionId ? [{ kind: 'item', item: {
        kind: 'controlled', sequence: 1, recordedAt: at, receipt,
        intent: { key, execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun: key.expectedRun },
          source: { kind: 'prompt', prompt: text, authorHuman: true } }
      } }] : []
    })
    api.sessions.stopInputWaiting = (...args) => {
      journalActions.push({ action: 'stop', args })
      return new Promise(resolve => { finishJournalStop = () => {
        receipt = { ...receipt, status: 'stopped', observation: 'closed', control: { ref: args[1], at, state: 'stopped-before-dispatch' } }
        resolve({ ref: args[1], cancelOperationId: args[2], outcome: 'stopped-before-dispatch', at })
      } })
    }
    api.sessions.inspectInput = async (...args) => { journalActions.push({ action: 'check', args }); return receipt }
    api.sessions.rejoinInputWaiting = async (...args) => { journalActions.push({ action: 'rejoin', args }); return receipt }
    api.sessions.submitPrompt = async (...args) => { journalActions.push({ action: 'submit', args }); throw new Error('Unexpected submit in the journal reader') }
    flushSync(() => useAppStore.setState({
      agentSteerQueues: {},
      agentComposerDrafts: { [session.id]: '当前草稿保持可用' }
    }))
    return { text, ref, control: session.control }
  },
  finishJournalStop() {
    if (!finishJournalStop) throw new Error('The private original stop has not been called')
    finishJournalStop()
    finishJournalStop = undefined
  },
  journalActions() { return journalActions },
  copyFails(value: boolean) { copyFails = value },
  facts() { const state = useAppStore.getState(); return { copies: [...copies], drafts: state.agentComposerDrafts,
    sessions: state.sessions.map(session => ({ id: session.id, control: session.control })),
    queues: state.agentSteerQueues, base: base.facts() } }
}
Object.assign(window, { deliveryDiagnostics: probe })
