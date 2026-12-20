import type { KnowledgeDraft } from '../../../shared/topic-knowledge-draft'
import type { AgentMuxPreloadApi } from '../../../shared/contracts'
import { createWorkbenchDraftSessions } from './workbench-draft-session.js'

type Port = Pick<AgentMuxPreloadApi['ui'], 'readKnowledgeDraft' | 'writeKnowledgeDraft'>
export const { open: knowledgeDraftSession, Session: KnowledgeDraftSession, checkpointAll: checkpointKnowledgeDrafts, pending: knowledgeDraftsPending } =
  createWorkbenchDraftSessions<KnowledgeDraft, Port>(
    (port, key) => port.readKnowledgeDraft(key),
    (port, key, expected, value) => port.writeKnowledgeDraft(key, expected, value)
  )
