import { agentDeriveDefinition, agentDeriveRoutes } from '@agentmux/core/agent-derived-actions'
import { getAmuxProtocolTemplate, renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { conversationRevision } from '@agentmux/core/conversation'
import type { Answer } from '../lib/focus-replies'
import type { FocusQueryRound, QuerySummary } from '../lib/focus-query-rounds'
import { selectedAgentSession } from '../lib/session-presentation'
import { useAppStore } from '../store'
import { AgentTaskAction } from './AgentTaskAction'

export type ReplySelection = { index: number; answer: Answer }

/** A material adapter for multi-source Derive. No whole-Session read command is attached. */
export function ReplySummaryAction({ round, selection, close, queued }: {
  round: FocusQueryRound; selection: ReplySelection[]; close(): void; queued(summary: QuerySummary): void
}) {
  const instruction = getAmuxProtocolTemplate('focus-task', 'reply-summary')
  const replies = selection.map(({ index, answer }, i) => ({
    number: i + 1, author: round.recipients[index]!.agent.name, text: answer.text
  }))
  const sources = selection.map(({ index, answer }) => ({ index, location: answer.location }))
  const material = JSON.stringify({ question: round.text, replies })
  const scopeKey = JSON.stringify(['reply-summary', round.id, conversationRevision(sources)])
  // Returning an answer to this page requires a target with an immediate, addressable input receipt.
  const routes = agentDeriveRoutes(agentDeriveDefinition('task'), sources.length)
    .filter(route => route.target === 'existing-agent' && route.trigger === 'send-task')
  return <AgentTaskAction key={scopeKey} scopeKey={scopeKey} sourceCount={sources.length}
    review={{ actionId: 'reply-summary', sourceName: 'Selected replies', trigger: null, edit: false,
      open() {}, close, present: page => page }}
    existingAgentSources={selection.map(({ index }) => {
      const agent = round.recipients[index]!.agent
      return { agentSessionId: agent.sid!, hostId: agent.hostId }
    })}
    actions={[{
      id: 'reply-summary', label: 'Summarize with citations', routes,
      previewPrompt: () => instruction, createTask: async () => instruction,
      material: {
        compose: prompt => renderAmuxProtocol('focus-task', 'reply-material', { instruction: prompt, material }),
        preview: <details className="reply-material">
          <summary>Review question and {sources.length} replies shared with this Agent</summary>
          <p>{round.text}</p>
          {replies.map(reply => <p key={reply.number}><strong>[{reply.number}] {reply.author}</strong>{'\n'}{reply.text}</p>)}
        </details>
      },
      onQueued(target, delivery) {
        const state = useAppStore.getState()
        const session = selectedAgentSession(state.sessions, target)
        const entry = state.agentSteerQueues[target.presentationSessionId]?.find(row => row.operationId === delivery.operationId)
        const runId = entry?.directInputBinding?.expectedRun.runId
        queued({ sources, recipient: {
          agent: { hostId: target.hostId, contextId: target.presentationSessionId, sid: target.sessionId,
            name: state.agentNames[target.presentationSessionId] ?? session?.label ?? target.sessionId },
          receipt: runId ? 'Queued' : 'Check conversation',
          ...(runId ? { input: { operationId: delivery.operationId, runId } } : {})
        } })
      }
    }]} />
}
