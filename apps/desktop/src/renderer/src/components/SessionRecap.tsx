import { useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionHistoryPage } from '@agentmux/core'
import { projectConversationRecords } from '@agentmux/core/conversation'
import type { SessionHistoryReference } from '../../../shared/contracts'
import { api } from '../lib/api'
import { launcherNativeRecap, launcherTimelineRecap, type LauncherRecap } from '@agentmux/client-ui/conversation-recap'
import { useAppStore } from '../store'
import { formatRelativeAge } from '../lib/relative-age'
import { uniqueSessionPresentation } from '../lib/session-presentation'
import { timelineSummaryItems } from '../lib/captured-timeline-presentation'

type RecapExcerpt = Pick<LauncherRecap, 'text' | 'source' | 'origin'>
type NativeRecap = {
  recap: RecapExcerpt | null
  sourceSizeBytes: number | undefined
  records: number
  earlier: boolean
  recordedAt: number | undefined
}
type RecapRead = { key: string; state: 'loading' | 'ready' | 'unavailable'; summary: NativeRecap | null }
type CapturedRecapRead = { key: string; state: 'ready' | 'incomplete' | 'unavailable'; recap: RecapExcerpt | null }

function recapExcerpt(recap: LauncherRecap | null): RecapExcerpt | null {
  return recap && { text: recap.text, source: recap.source, origin: recap.origin }
}

function summarizeNativeRecap(page: AgentSessionHistoryPage): NativeRecap {
  let recordedAt: number | undefined
  for (const item of page.items) for (const at of [item.startedAt, item.completedAt]) {
    if (at !== undefined && Number.isSafeInteger(at) && at >= 0 && at <= 8.64e15 && (recordedAt === undefined || at > recordedAt)) recordedAt = at
  }
  return { recap: recapExcerpt(launcherNativeRecap(page)), sourceSizeBytes: page.sourceSizeBytes, records: page.items.length,
    earlier: page.nextCursor !== null, recordedAt }
}

function transcriptSize(bytes: number): string {
  const unit = bytes < 1024 ? 0 : Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)))
  return `${(bytes / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: unit ? 1 : 0 })} ${['B', 'KiB', 'MiB', 'GiB'][unit]}`
}

/** One visible recovery stage's excerpt. Its observation never owns recovery or input. */
export function SessionRecap({ session, presentationId, visible, context = false }: {
  session: SessionHistoryReference; presentationId?: string | undefined; visible: boolean; context?: boolean
}) {
  const { hostId, agentSessionId } = session
  const identified = Boolean(hostId && agentSessionId)
  const key = JSON.stringify([hostId, agentSessionId])
  const timeline = useAppStore(state => {
    if (!visible || !identified) return undefined
    const key = presentationId ?? agentSessionId
    if (context || presentationId !== undefined) {
      const projected = uniqueSessionPresentation(state.sessions, key)
      if (projected?.kind !== 'agent' || projected.control.hostId !== hostId || projected.control.agentSessionId !== agentSessionId) return undefined
    }
    return state.timelines[key]
  })
  const captured = useMemo(() => timeline?.agentSessionId === agentSessionId
    ? recapExcerpt(launcherTimelineRecap(projectConversationRecords({ agentSessionId, timeline: {
      ...timeline, items: timelineSummaryItems(timeline) ?? []
    } }))) : null, [timeline, agentSessionId])
  const request = useRef<{ key: string; promise: Promise<NativeRecap> } | null>(null)
  const [read, setRead] = useState<RecapRead | null>(null)
  const capturedOnly = Boolean(captured && !context)

  useEffect(() => {
    if (!visible || !identified || capturedOnly) return
    // Re-showing this same stage reuses its observation, including failure. It never retries
    // the transport automatically or asks for another page of the native conversation.
    if (request.current?.key !== key) {
      request.current = { key, promise: (async () => {
        const page = await api.sessions.historyPage({ hostId, agentSessionId }, { limit: 6 })
        if (page.agentSessionId !== agentSessionId) throw new Error('Recap belongs to another Session.')
        return summarizeNativeRecap(page)
      })() }
    }
    const observation = request.current.promise
    let current = true
    setRead({ key, state: 'loading', summary: null })
    void observation.then(summary => {
      if (current) setRead({ key, state: 'ready', summary })
    }).catch(() => {
      if (current) setRead({ key, state: 'unavailable', summary: null })
    })
    return () => { current = false }
  }, [visible, identified, hostId, agentSessionId, key, capturedOnly])

  const currentRead = read?.key === key ? read : null
  const summary = currentRead?.summary
  const nativeRecap = summary?.recap
  const [capturedRead, setCapturedRead] = useState<CapturedRecapRead | null>(null)
  const capturedResult = capturedRead?.key === key ? capturedRead : null
  const needsCaptured = visible && identified && !captured && !nativeRecap && currentRead !== null && currentRead.state !== 'loading'
  useEffect(() => {
    if (!needsCaptured || capturedResult) return
    const owner = new AbortController()
    void api.sessions.readHistory({ hostId, agentSessionId }, { source: 'captured', limit: 6 }, { signal: owner.signal }).then(result => {
      if (owner.signal.aborted) return
      if (result.hostId !== hostId || result.agentSessionId !== agentSessionId || result.source !== 'captured') {
        setCapturedRead({ key, state: 'unavailable', recap: null })
        return
      }
      const items = result.items.flatMap(entry => entry.kind === 'item' && 'agentSessionId' in entry.item && entry.item.agentSessionId === agentSessionId ? [entry.item] : [])
      const complete = items.length === result.items.length
      const recap = complete ? launcherTimelineRecap(projectConversationRecords({ agentSessionId,
        timeline: { agentSessionId, revision: result.capturedStream?.revision ?? 0, items: items.reverse() } })) : null
      setCapturedRead({ key, state: !recap && (!complete || result.nextCursor !== null || result.capturedStream?.gaps.length) ? 'incomplete' : 'ready', recap: recapExcerpt(recap) })
    }).catch(() => {
      if (!owner.signal.aborted) setCapturedRead({ key, state: 'unavailable', recap: null })
    })
    return () => owner.abort()
  }, [needsCaptured, capturedResult, hostId, agentSessionId, key])
  if (!visible) return null
  const recap = captured ?? nativeRecap ?? capturedResult?.recap
  const state = recap ? 'ready' : !identified ? 'unknown' : !capturedResult ? 'loading'
    : currentRead?.state === 'unavailable' || capturedResult.state === 'unavailable' ? 'unavailable' : capturedResult.state
  const bytes = summary?.sourceSizeBytes
  const size = bytes !== undefined && Number.isSafeInteger(bytes) && bytes >= 0 ? transcriptSize(bytes) : null
  const count = !summary ? null : summary.records === 0 && summary.earlier ? 'Earlier records available'
    : `${summary.records}${summary.earlier ? '+' : ''} saved record${summary.records === 1 && !summary.earlier ? '' : 's'}`
  const recordedAt = summary?.recordedAt
  const history = [size, count].filter(Boolean).join(' · ') || (currentRead?.state === 'loading' ? 'Reading saved history…' : 'Unconfirmed')
  return <section className="session-recap" aria-label="Session recap" data-recap-state={state}>
    {recap || context ?
      <details className="session-recap__source">
        <summary aria-label={recap ? `${recap.source === 'Last assistant message' ? 'Last reply' : 'Last request'} source: ${recap.source} · ${recap.origin === 'timeline' ? 'Captured conversation' : 'Native conversation'}` : 'Saved history source'}>{recap ? recap.source === 'Last assistant message' ? 'Last reply' : 'Last request' : 'Saved history'}</summary>
        {recap ? <p>Source: {recap.source} · {recap.origin === 'timeline' ? 'Captured conversation' : 'Native conversation'}</p> : null}
        {context ? <dl className="session-recap__details">
          <dt>Session</dt><dd>{agentSessionId || 'Unconfirmed'}</dd>
          <dt>Host</dt><dd>{hostId || 'Unconfirmed'}</dd>
          {summary ? <><dt>History</dt><dd>{summary.earlier ? 'The newest saved records were read; earlier history remains.' : 'All available saved records were read.'} Records include messages and activities.</dd>
            {size ? <><dt>Transcript</dt><dd>{bytes!.toLocaleString()} bytes in the native transcript snapshot, including provider metadata.</dd></> : null}
          </> : null}
          {recordedAt !== undefined ? <><dt>Record time</dt><dd>{new Date(recordedAt).toLocaleString()} · Most recent dated record in the saved excerpt.</dd></> : null}
        </dl> : null}
      </details> : null}
    {recap ? <p className="session-recap__excerpt">{recap.text}</p>
    : <p className="session-recap__notice">{state === 'unknown' ? 'Recap source is unconfirmed.'
      : state === 'unavailable' ? 'Recap could not be read.'
      : state === 'incomplete' ? 'No recap in the saved records read.'
      : state === 'ready' ? 'No saved recap available.' : 'Reading saved conversation…'}</p>}
    {context ? <dl className="session-recap__metadata" aria-label="Saved session context">
      <div><dt>History</dt><dd>{history}</dd></div>
      <div><dt>Last recorded activity</dt><dd>{recordedAt !== undefined
        ? <time dateTime={new Date(recordedAt).toISOString()} title={new Date(recordedAt).toLocaleString()}>{formatRelativeAge(Date.now() - recordedAt, ' ago')}</time>
        : 'Unconfirmed'}</dd></div>
    </dl> : null}
    {context && (captured || capturedResult?.recap) && currentRead?.state === 'unavailable' ? <p className="session-recap__notice">Saved history could not be read. Captured conversation remains available.</p> : null}
  </section>
}
