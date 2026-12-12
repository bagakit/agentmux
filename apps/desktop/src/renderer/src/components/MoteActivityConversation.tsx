import { useWorkbenchBrowserPresentation } from '../lib/workbench-presentation'
import { useContext, useEffect, useMemo, type ReactNode } from 'react'
import { MoteConversationThreads } from '@agentmux/client-ui/components/MoteConversationThreads'
import type { ConversationReadingGeometry } from '@agentmux/client-ui/conversation-body-work'
import type { DescribeSpeaker } from '@agentmux/client-ui/conversation-speaker'
import type { ConversationRecordInsertion } from '@agentmux/client-ui/components/ConversationRecordSequence'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { useMotePrivateReplies } from './MotePrivateReplies'
import { MoteWorkfaceContext } from '../lib/mote-workface'
import { useMoteDialogueView } from '../lib/mote-dialogue-view'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { moteConnectionTarget } from '../lib/mote-connection-default'
import { sameMotePreferencesTarget } from '@agentmux/core/mote-preferences'

/** Discussion keeps the original Main. The Threads directory owns work discovery. */
export function MoteActivityConversation({ sessionId, executionHostId, visible, enabled, sourceRevision, geometry, describeSpeaker, records, historical, children }: {
  sessionId: string; executionHostId: string | undefined; visible: boolean; enabled: boolean
  sourceRevision: string; geometry?: ConversationReadingGeometry; describeSpeaker?: DescribeSpeaker; records: readonly ConversationRecord[]
  historical: boolean
  children(entries: readonly ConversationRecordInsertion[]): ReactNode
}) {
  const scope = useContext(MoteWorkfaceContext), view = useMoteDialogueView()
  const presentation = useWorkbenchBrowserPresentation()
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const memberIntent = scope?.memberIntent || presentation.moteInputIntent === 'member'
  const target = useMemo(() => scope ? moteConnectionTarget(scope, bindings) : null, [scope, bindings])
  const context = enabled && scope && !memberIntent && view && executionHostId && target && view.target && sameMotePreferencesTarget(target, view.target) &&
    (!view.page || sameMotePreferencesTarget(target, view.page.main.target))
    ? { scope, view, actor: { hostId: executionHostId, agentSessionId: sessionId } } : null
  useEffect(() => { if (visible && context) context.view.refresh() }, [visible, context?.view.key, context?.view.refresh, sourceRevision, memberIntent, executionHostId, sessionId])
  const replies = useMotePrivateReplies(context && target && executionHostId && !historical
    ? { target, executionHostId, agentSessionId: sessionId } : null, visible, sourceRevision, records, describeSpeaker)
  return <MoteConversationThreads enabled={context !== null} page={context?.view.page ?? null} issue={context?.view.issue ?? null} actor={context?.actor ?? null}
    name={context?.scope.topic.title ?? ''} visible={visible && context !== null} conversationClient={context ? api.conversation : null}
    {...(context?.scope.openPreviousMain ? { onOpenPrevious: context.scope.openPreviousMain } : {})} renderCurrent={entries => children([...entries, ...replies])}
    {...(geometry ? { readingGeometry: geometry } : {})} {...(describeSpeaker ? { describeSpeaker } : {})} />
}
