import { useEffect, useMemo, useState } from 'react'
import { moteWorkEvents, useMoteDialogue } from '@agentmux/client-ui/use-mote-dialogue'
import type { MoteHandsonPage } from '@agentmux/core/mote-dialogue'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { api } from './api'
import { handsonEvent } from './mote-handson'

type ThreadRow = { title: string; description: string } & (
  | { eventId: string }
  | { eventId?: undefined; action: { navigate: () => void } | { unavailableReason: string } }
)
type Handson = MoteHandsonPage & { revision: string; loading: boolean; failed: boolean }

/** Read only the selected Mote's thread indexes. No Session or message body is needed for addressing. */
export function useComposerMoteThreads(target?: MotePreferencesTarget, revision?: string) {
  const work = useMoteDialogue(api.moteDialogue.read, target, !!target, revision, { kind: 'work' })
  const [handson, setHandson] = useState<Handson | null>(null)
  useEffect(() => {
    setHandson(revision ? { revision, threads: [], next: null, loading: true, failed: false } : null)
  }, [revision])
  useEffect(() => {
    if (!target || !handson?.loading || handson.revision !== revision) return
    let active = true
    const { next, threads } = handson
    void api.moteDialogue.handson.list({ target, limit: 12, ...(next === null ? {} : { before: next }) }).then(page => {
      if (!active) return
      if (page.threads.some(thread => !sameMotePreferencesTarget(target, thread.target))) throw new Error('Mote target changed')
      const merged = new Map(threads.map(thread => [thread.operationId, thread]))
      for (const thread of page.threads) merged.set(thread.operationId, thread)
      setHandson({ revision, threads: [...merged.values()], next: page.next, loading: false, failed: false })
    }).catch(() => { if (active) setHandson({ ...handson, loading: false, failed: true }) })
    return () => { active = false }
  }, [target, revision, handson])
  return useMemo(() => {
    const rows: ThreadRow[] = []
    if (!target) return rows
    const page = handson?.revision === revision ? handson : null
    const more = (title: string, navigate: () => void) => rows.push({ title, description: '', action: { navigate } })
    for (const thread of page?.threads ?? []) {
      rows.push({ title: thread.title, eventId: handsonEvent(thread.operationId), description: 'Handson' })
    }
    if (page && !page.loading && (page.failed || page.next !== null)) {
      more(page.failed ? '重新读取 Handson 讨论串' : '更多 Handson 讨论串', () => setHandson({ ...page, loading: true, failed: false }))
    }
    for (const event of moteWorkEvents(work.page?.links ?? []).reverse()) {
      rows.push({ title: event.id, eventId: event.id, description: '工作讨论' })
    }
    if (!work.loading) {
      if (work.unavailable || work.page?.sourceStatus === 'unconfirmed') more('重新读取工作讨论', work.refresh)
      else if (work.page?.next) more(work.issue ? '重新读取更多工作讨论' : '更多工作讨论', work.older)
    }
    const loading = !page || page.loading || work.loading
    if (loading || !rows.length) rows.push({ title: '讨论串', description: '', action: { unavailableReason: loading ? '正在读取…' : '暂无讨论串' } })
    return rows
  }, [target, revision, handson, work.page, work.loading, work.unavailable, work.issue, work.older, work.refresh])
}
