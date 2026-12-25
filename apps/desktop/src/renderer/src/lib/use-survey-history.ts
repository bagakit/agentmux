import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { canManageSurveyTasks, sameSurveyDeriveInput, sameSurveyTask, surveyDeriveRecordKey, surveyTaskOrganization,
  type SurveyDeriveHistoryChange, type SurveyDeriveRecord, type SurveyTaskAction } from '../../../shared/survey-derive-history'
import { api } from './api'
import type { SurveyDeriveSubmission } from './survey-derive'
import { surveyDeriveRecord } from './survey-derive-record'
import { trackSurveyHistoryWrite } from './survey-history-writes'

export type HistoryWrite = 'saving' | 'window' | 'saved' | 'failed' | 'removing' | 'remove-failed'
type Index = { records: SurveyDeriveRecord[]; failed?: boolean; request: number }
const empty: Index = { records: [], request: 0 }
const writeKey = (profileId: string | undefined, key: string) => JSON.stringify([profileId, key])

// Only the Profile index is read on opening Survey. Opening one task is the
// sole consumer of the original input, regardless of the number of saved tasks.
export function useSurveyHistory(profileId: string | undefined, visible: boolean) {
  const [indexes, setIndexes] = useState(new Map<string, Index>())
  const [attempt, setAttempt] = useState(0)
  const latest = useRef(indexes), sequence = useRef(0)
  const active = useRef(profileId)
  useLayoutEffect(() => {
    active.current = profileId
    return () => { active.current = undefined }
  }, [profileId])
  const [writes, setWrites] = useState(new Map<string, HistoryWrite>())
  function publish(id: string, next: Index) {
    const previous = latest.current.get(id)
    // Main serializes edits per document. A late reply cannot revive an already removed row.
    if (previous && previous.request > next.request) return previous.records
    const prior = new Map(previous?.records.map(item => [surveyDeriveRecordKey(item), item]))
    const records = next.records.map(item => {
      const saved = prior.get(surveyDeriveRecordKey(item))
      return saved && sameSurveyTask(saved, item) ? saved : item
    })
    latest.current = new Map(latest.current).set(id, { ...next, records })
    setIndexes(latest.current)
    return records
  }
  async function edit(id: string, change: SurveyDeriveHistoryChange) {
    const request = ++sequence.current
    const records = await api.ui.surveyDeriveHistory(id, change)
    return publish(id, { request, records })
  }
  const index = profileId && indexes.get(profileId) || empty
  const loaded = index !== empty && !index.failed
  useEffect(() => {
    if (!profileId || !visible || loaded) return
    let current = true
    const request = ++sequence.current
    async function load(id: string) {
      let result: Index
      try { result = { request, records: await api.ui.surveyDeriveHistory(id) } }
      catch { result = { ...index, request, failed: true } }
      if (current) publish(id, result)
    }
    void load(profileId)
    return () => { current = false }
  }, [profileId, visible, attempt, loaded])

  function write(key: string, pending: 'saving' | 'removing', run: () => Promise<HistoryWrite | undefined>) {
    const address = writeKey(profileId, key)
    const mark = (status?: HistoryWrite) => setWrites(old => {
      const next = new Map(old)
      if (status) next.set(address, status)
      else next.delete(address)
      return next
    })
    mark(pending)
    trackSurveyHistoryWrite(run().then(mark, () => mark(pending === 'saving' ? 'failed' : 'remove-failed')))
  }
  function save(key: string, submission: SurveyDeriveSubmission, createdAt: number, title?: string) {
    write(key, 'saving', async () => {
      const record = profileId && await surveyDeriveRecord(profileId, submission, createdAt)
      if (!profileId || !record) return 'window'
      const records = await edit(profileId, { kind: 'add', record: title ? { ...record, title } : record })
      const saved = records.find(item => surveyDeriveRecordKey(item) === key)
      if (!saved) return 'window'
      return (title?.trim() || undefined) === saved.title ? 'saved' : 'failed'
    })
  }
  const stored = useMemo(() => new Map(index.records.map(item => [surveyDeriveRecordKey(item), item])), [index.records])
  const status = useCallback((key: string) => {
    const value = writes.get(writeKey(profileId, key))
    return value === 'saved' && !stored.has(key) ? 'window' : value
  }, [profileId, stored, writes])
  async function rename(key: string, title: string): Promise<boolean> {
    const expected = stored.get(key)
    if (!profileId || profileId !== active.current || !loaded || !expected || status(key) === 'removing') return false
    if (!latest.current.get(profileId)?.records.some(item => sameSurveyDeriveInput(item, expected))) return false
    let confirmed = false
    const saving = edit(profileId, { kind: 'rename', expected, title }).then(records => {
      confirmed = records.some(item => sameSurveyDeriveInput(item, expected) && item.title === (title.trim() || undefined))
    }, () => { /* Keep the last confirmed index and let the editor retry its own title. */ })
    trackSurveyHistoryWrite(saving)
    await saving
    if (confirmed) {
      const address = writeKey(profileId, key)
      setWrites(old => old.get(address) === 'failed' ? new Map(old).set(address, 'saved') : old)
    }
    return confirmed
  }
  async function manage(expected: readonly SurveyDeriveRecord[], action: SurveyTaskAction): Promise<boolean> {
    if (!profileId || profileId !== active.current || !loaded || !canManageSurveyTasks(expected, action)) return false
    // Only unchanged rows from the active Profile can be selected, never drafts or window-only tasks.
    const current = new Set(latest.current.get(profileId)?.records)
    if (!expected.every(item => current.has(item) && (status(surveyDeriveRecordKey(item)) ?? 'saved') === 'saved')) return false
    const batch = [...expected]
    let confirmed = false
    const managing = edit(profileId, { kind: 'manage', action, expected: batch }).then(records => {
      const actual = new Map(records.map(item => [surveyDeriveRecordKey(item), item]))
      confirmed = batch.every(item => {
        const saved = actual.get(surveyDeriveRecordKey(item))
        return action === 'remove' ? !saved : !!saved && sameSurveyTask(saved, { ...item, organization: surveyTaskOrganization(action) })
      })
    }, () => { /* Retain the selection and the last confirmed index for retry. */ })
    trackSurveyHistoryWrite(managing)
    await managing
    if (confirmed && action === 'remove') setWrites(old => {
      const next = new Map(old)
      for (const item of batch) next.delete(writeKey(profileId, surveyDeriveRecordKey(item)))
      return next
    })
    return confirmed
  }
  function remove(key: string, done: () => void) {
    if (!profileId || status(key) === 'window') return done()
    write(key, 'removing', async () => {
      await edit(profileId, { kind: 'remove', key })
      done()
      return undefined
    })
  }
  return { records: index.records, failed: index.failed, status, save, rename, manage, remove, retry: () => setAttempt(n => n + 1) }
}
