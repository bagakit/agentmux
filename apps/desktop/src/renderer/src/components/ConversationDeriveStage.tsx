import { useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import type { SelectedFocusAgent } from '../lib/focus-selection'
import type { Answer } from '../lib/focus-replies'
import { recentQueryLimit, type QuerySummary, type FocusQueryRound } from '../lib/focus-query-rounds'
import { excerpt } from '../lib/material-derive'
import { useAppStore } from '../store'
import { FocusReplyPage } from './FocusReplyPage'
import { MaterialDerivePage } from './MaterialDerivePage'

export function ConversationDeriveStage({ agent, answer, close }: {
  agent: SelectedFocusAgent; answer: Answer; close(): void
}) {
  const [id, visit] = useState('')
  function queued(summary: QuerySummary) {
    const round: FocusQueryRound = { id: mintObjectId(), createdAt: summary.createdAt, text: summary.label, materialOnly: true, summary,
      recipients: summary.inputs.map(input => ({ agent: input.agent, receipt: 'Check conversation',
        ...(input.kind === 'excerpt' ? { reply: input.location } : {}) })) }
    useAppStore.setState(state => ({ focusQueryRounds: [round, ...state.focusQueryRounds].slice(0, recentQueryLimit) }))
    visit(round.id)
  }
  return id ? <FocusReplyPage id={id} sources={[]} close={close} /> :
    <MaterialDerivePage initial={[excerpt(agent, answer)]} sources={[]} queued={queued} close={close} />
}
