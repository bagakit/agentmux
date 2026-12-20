import type { AgentMuxPreloadApi } from '../../../shared/contracts'
import type { SourceSetupDraft } from '../../../shared/source-setup-draft'
import { createWorkbenchDraftSessions } from './workbench-draft-session.js'

type Port = Pick<AgentMuxPreloadApi['ui'], 'readSourceSetupDraft' | 'writeSourceSetupDraft'>
const sessions = createWorkbenchDraftSessions<SourceSetupDraft, Port>(
  port => port.readSourceSetupDraft(),
  (port, _, expected, value) => port.writeSourceSetupDraft(expected, value)
)
export const sourceSetupDraftSession = (port: Port) => sessions.open('sources', port)
export const checkpointSourceSetupDrafts = sessions.checkpointAll
export const sourceSetupDraftsPending = sessions.pending
