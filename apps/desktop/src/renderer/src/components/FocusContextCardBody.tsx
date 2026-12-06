import { memo, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ComponentProps } from 'react'
import { launcherRecapExcerpt, type LauncherRecap } from '@agentmux/client-ui/conversation-recap'
import { useShallow } from 'zustand/react/shallow'
import { agentContextForSession, focusTimelineStamp } from '../lib/focus-context'
import { sessionPresentationById } from '../lib/session-presentation'
import { useAppStore } from '../store'
import { FocusContextRow } from './FocusContextRow'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'

const inactive = () => () => {}

/** Only an actual body reads the retained recap. Identity, grouping and service
 * detail remain the projection owner's facts, including unconfirmed Mote scope. */
export const FocusContextCardBody = memo(function FocusContextCardBody({ summaryActive = true, ...props }: ComponentProps<typeof FocusContextRow> & { summaryActive?: boolean }) {
  const { context } = props
  const previewOnly = props.list || props.compact
  const presentationActive = useWorkbenchPresentationActive(), active = summaryActive && presentationActive && !previewOnly
  const read = context.access?.readConversation
  useEffect(() => {
    if (active && read) {
      const controller = new AbortController()
      read(controller.signal)
      return () => controller.abort()
    }
  }, [active, read])
  const summary = !props.disclosure || props.disclosure.summary > 0
  const deferred = summary && !previewOnly && !context.access && context.recap === undefined
  const observing = active && deferred
  // A recap may update without a new Session inventory. Reuse the exact row
  // for that immutable inventory, releasing it when the card stops observing.
  const readSession = useMemo(() => {
    if (!observing) return null
    type Inventory = ReturnType<typeof useAppStore.getState>['sessions']
    let previous: Inventory | undefined
    let row: Inventory[number] | undefined
    return (sessions: Inventory) => {
      if (sessions !== previous) {
        row = sessionPresentationById(sessions).get(context.id)
        previous = sessions
      }
      return row
    }
  }, [observing, context.id])
  const selectFacts = useShallow((state: ReturnType<typeof useAppStore.getState>) => {
    if (!readSession) return null
    const timeline = state.timelines[context.id]
    return { session: readSession(state.sessions), timeline,
      name: state.agentNames[context.id], ...focusTimelineStamp(timeline) }
  })
  const readFacts = () => selectFacts(useAppStore.getState())
  const facts = useSyncExternalStore(observing ? useAppStore.subscribe : inactive, readFacts, readFacts)
  const current = useMemo(() => {
    const session = facts?.session
    if (!session || session.hostId !== context.hostId || session.control.run.runId !== context.runId) return context.recap
    if (context.control && (session.kind !== 'agent' || session.control.hostId !== context.control.hostId ||
      session.control.agentSessionId !== context.control.agentSessionId)) return context.recap
    return agentContextForSession(session, facts.timeline, facts.name, context.workspace, context.topicId).recap
  }, [context, facts])
  // A deferred local card retains only the displayed Markdown and its provenance.
  // The full reading and timeline remain with their original owner.
  const owner = deferred ? JSON.stringify([context.hostId, context.id, context.control?.hostId, context.control?.agentSessionId, context.runId]) : null
  const held = useRef<{ owner: string; recap: LauncherRecap } | null>(null)
  useLayoutEffect(() => {
    if (observing && current && owner) {
      held.current = { owner, recap: { source: current.source, origin: current.origin, text: current.text, displayText: launcherRecapExcerpt(current) } }
    } else if (observing || held.current?.owner !== owner) held.current = null
  }, [observing, current, owner])
  const recap = !observing && held.current?.owner === owner ? held.current.recap : current
  const complete = useMemo(() => recap === context.recap ? context : { ...context, recap }, [context, recap])
  function resolvePreview() {
    // Source readers carry their own references. The shared reader consumes
    // that exact conversation on demand; a same-SID local cache cannot fill it.
    if (context.access || context.recap !== undefined) return context
    const state = useAppStore.getState()
    const session = sessionPresentationById(state.sessions).get(context.id)
    if (!session || session.hostId !== context.hostId || session.control.run.runId !== context.runId) return context
    const held = agentContextForSession(session, state.timelines[context.id], state.agentNames[context.id], context.workspace, context.topicId)
    return { ...context, recap: held.recap }
  }
  return <FocusContextRow {...props} visible={summaryActive} context={complete} resolvePreview={previewOnly ? resolvePreview : undefined} />
})
