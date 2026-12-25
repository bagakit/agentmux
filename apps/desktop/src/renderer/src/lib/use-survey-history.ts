import { useEffect, useMemo, useRef, useState } from 'react'
import { surveyDeriveRecordKey, type SurveyDeriveRecord } from '../../../shared/survey-derive-history'
import { api } from './api'
import type { SurveyDeriveSubmission } from './survey-derive'
import { surveyDeriveRecord } from './survey-derive-record'
import { trackSurveyHistoryWrite } from './survey-history-writes'

export type HistoryWrite = 'saving' | 'window' | 'saved' | 'failed' | 'removing' | 'remove-failed'
type Index = { records: SurveyDeriveRecord[]; failed?: boolean }
const empty: Index = { records: [] }

// Only the Profile index is read on opening Survey. Opening one task is the
// sole consumer of the original input, including when there are 50 records.
export function useSurveyHistory(profileId: string | undefined, visible: boolean) {
  const [indexes, setIndexes] = useState(new Map<string, Index>())
  const [attempt, setAttempt] = useState(0)
  const version = useRef(new Map<string, number>())
  const [writes, setWrites] = useState(new Map<string, HistoryWrite>())
  function publish(id: string, index: Index) {
    version.current.set(id, (version.current.get(id) ?? 0) + 1)
    setIndexes(all => new Map(all).set(id, index))
  }
  const index = profileId && indexes.get(profileId) || empty
  const loaded = index !== empty && !index.failed
  useEffect(() => {
    if (!profileId || !visible || loaded) return
    let current = true
    const start = version.current.get(profileId)
    async function load(id: string) {
      let result: Index
      try { result = { records: await api.ui.surveyDeriveHistory(id) } }
      catch { result = { ...index, failed: true } }
      // A write receipt includes a newer complete index, even if this read arrives last.
      if (current && start === version.current.get(id)) publish(id, result)
    }
    void load(profileId)
    return () => { current = false }
  }, [profileId, visible, attempt, loaded])

  function write(key: string, pending: 'saving' | 'removing', run: () => Promise<HistoryWrite | undefined>) {
    const mark = (status?: HistoryWrite) => setWrites(old => {
      const next = new Map(old)
      if (status) next.set(key, status)
      else next.delete(key)
      return next
    })
    mark(pending)
    trackSurveyHistoryWrite(run().then(mark, () => mark(pending === 'saving' ? 'failed' : 'remove-failed')))
  }
  function save(key: string, submission: SurveyDeriveSubmission, createdAt: number) {
    write(key, 'saving', async () => {
      const record = profileId && await surveyDeriveRecord(profileId, submission, createdAt)
      if (!profileId || !record) return 'window'
      const records = await api.ui.surveyDeriveHistory(profileId, { kind: 'add', record })
      publish(profileId, { records })
      return records.some(item => surveyDeriveRecordKey(item) === key) ? 'saved' : 'window'
    })
  }
  const stored = useMemo(() => new Set(index.records.map(surveyDeriveRecordKey)), [index.records])
  function status(key: string) {
    const value = writes.get(key)
    return value === 'saved' && !stored.has(key) ? 'window' : value
  }
  function remove(key: string, done: () => void) {
    if (!profileId || status(key) === 'window') return done()
    write(key, 'removing', async () => {
      const records = await api.ui.surveyDeriveHistory(profileId, { kind: 'remove', key })
      publish(profileId, { records })
      done()
      return undefined
    })
  }
  return { ...index, status, save, remove, retry: () => setAttempt(n => n + 1) }
}
