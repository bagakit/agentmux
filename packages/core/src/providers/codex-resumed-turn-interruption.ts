import { createHash } from 'node:crypto'
import type { AgentProvider } from '../agent-provider.js'
import { originalCodexListener } from './codex-managed-frontend.js'
import { readCodexPromptExecutionEvidence } from './codex-prompt-execution-evidence.js'
import { CODEX_NATIVE_INPUT_PROTOCOL } from '@agentmux/providers/codex/input-protocol'
import { connectCodexNativeActor } from '@agentmux/providers/codex/native-rpc'
import { codexFailure } from '@agentmux/providers/codex/errors'

/** The resumed actor can close a saved in-progress turn without appending turn_aborted.
 * A separate history helper cannot establish whether this actor is still active.
 */
export const readCodexResumedTurnInterruption: NonNullable<AgentProvider['readResumedTurnInterruption']> = async context => {
  const { processId, nativeActor, nativeHandle, previousTurn, signal } = context
  if (nativeActor.protocolId !== CODEX_NATIVE_INPUT_PROTOCOL || nativeHandle.kind !== 'provider' ||
    nativeHandle.providerId !== 'codex' || !previousTurn.nativeTurnId || !previousTurn.sourceId || !previousTurn.id) return null
  const readOriginalSource = () => readCodexPromptExecutionEvidence({ args: [], workspacePath: context.workspacePath, nativeHandle, signal })
  const matchesOriginalSource = (evidence: Awaited<ReturnType<typeof readOriginalSource>>) =>
    evidence?.sourceId === previousTurn.sourceId && evidence.nativeTurnId === previousTurn.nativeTurnId
  let connection: Awaited<ReturnType<typeof connectCodexNativeActor>> | undefined
  try {
    signal.throwIfAborted()
    if (!matchesOriginalSource(await readOriginalSource())) return null
    const listener = await originalCodexListener({ processId, nativeActor, signal })
    connection = await connectCodexNativeActor(listener.endpoint, nativeActor.token, signal, 'agentmux_resumed_turn_read')
    const value = await connection.request('thread/read', { threadId: nativeHandle.sessionId, includeTurns: false })
    const thread = value?.thread
    if (thread?.id !== nativeHandle.sessionId || typeof thread.sessionId !== 'string' || !thread.sessionId ||
      thread.canAcceptDirectInput !== true || thread.status?.type !== 'idle') return null
    // Read only the latest turn's outcome, independent of retained message/tool volume.
    const page = await connection.request('thread/turns/list', { threadId: nativeHandle.sessionId,
      limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' })
    if (!Array.isArray(page?.data) || page.data.length !== 1) return null
    const turn = page.data[0]
    if (turn?.id !== previousTurn.nativeTurnId) return null
    const endReason = turn.status === 'interrupted' ? 'interrupted' : turn.status === 'completed' ? 'completed'
      : turn.status === 'failed' ? 'failed' : undefined
    if (!endReason) return null
    await listener.assertCurrent()
    if (!matchesOriginalSource(await readOriginalSource())) return null
    signal.throwIfAborted()
    return { sourceId: previousTurn.sourceId, nativeTurnId: previousTurn.nativeTurnId,
      id: createHash('sha256').update(JSON.stringify(['resumed-turn', nativeActor.actorId, nativeActor.lifecycleOperationId,
        nativeHandle.sessionId, previousTurn.sourceId, previousTurn.id, previousTurn.nativeTurnId, turn.status])).digest('base64url'),
      state: 'ended', endReason,
      ...(previousTurn.observedAt === undefined ? {} : { observedAt: previousTurn.observedAt }),
      ...(endReason === 'failed' ? { failure: codexFailure(turn.error, previousTurn.nativeTurnId) } : {}) }
  } catch {
    // Read failure removes no existing Agent capability and never authorizes continuation.
    return null
  } finally { connection?.dispose() }
}
