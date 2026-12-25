// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { composerDOM } from './helpers/composer-dom-fixture'
import { api } from '../src/renderer/src/lib/api'
import { surveyDeriveRecordKey, type SurveyDeriveRecord } from '../src/shared/survey-derive-history'
import { useSurveyHistory } from '../src/renderer/src/lib/use-survey-history'
import { checkpointSurveyHistory, surveyHistoryPending } from '../src/renderer/src/lib/survey-history-writes'
import type { SurveyDeriveSubmission } from '../src/renderer/src/lib/survey-derive'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
const dom = composerDOM()
const target = { hostId: 'local', sessionId: 'session', presentationSessionId: 'tab' }
const item: SurveyDeriveRecord = { target, operationId: 'original', runId: 'run', createdAt: 10, agentName: 'Agent', label: 'Compare',
  citations: false, pageCount: 1, promptHash: 'a'.repeat(64), materialStart: 1, materialLength: 10 }
const key = surveyDeriveRecordKey(item)
const material = { index: 1, title: 'Title', url: 'https://example.test/' }
const page = { kind: 'browser' as const, browserId: 'browser', id: 'browser', regionId: 'region', workspaceId: 'work',
  navigationId: 'doc', profileId: 'work', mode: 'normal' as const, title: material.title, url: material.url,
  loading: false, canGoBack: false, canGoForward: false, viewport: 'responsive' as const, error: null, driving: false, appLinkPrompt: null }
const task: SurveyDeriveSubmission = { target, agentName: item.agentName, label: item.label, question: '', citations: false,
  delivery: { reference: target, operationId: item.operationId, runId: 'run' }, prompt: 'Review ' + JSON.stringify([material]),
  sources: [{ page: { regionId: page.regionId, page }, material }] }

let history: ReturnType<typeof useSurveyHistory>
function Reader({ profile, visible }: { profile: string; visible: boolean }) {
  history = useSurveyHistory(profile, visible)
  return <div>{history.records.map(it => it.operationId).join(',')}</div>
}
const open = (profile = 'work', visible = true) => dom.render(<Reader profile={profile} visible={visible} />)

it('only reads the visible Profile index and never fans out over archived inputs', async () => {
  const archive = vi.spyOn(api.ui, 'readWorkbenchInputArchive')
  const index = vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValueOnce(
    Array.from({ length: 50 }, (_, i) => ({ ...item, operationId: 'work-' + i }))).mockResolvedValueOnce([])
  await open('work', false)
  expect(index).not.toHaveBeenCalled()
  await open()
  expect(history.records).toHaveLength(50)
  await open('other')
  expect(history.records).toHaveLength(0)
  await open()
  expect(history.records).toHaveLength(50)
  expect(index.mock.calls).toEqual([['work'], ['other']])
  expect(archive).not.toHaveBeenCalled()
})

it('a late initial read cannot undo a submission, and a checkpoint joins the original write', async () => {
  let read!: (value: SurveyDeriveRecord[]) => void, write!: (value: SurveyDeriveRecord[]) => void
  const index = vi.spyOn(api.ui, 'surveyDeriveHistory').mockReturnValueOnce(new Promise(resolve => { read = resolve }))
    .mockReturnValueOnce(new Promise(resolve => { write = resolve })).mockResolvedValueOnce([])
  await open()
  act(() => history.save(key, task, 10))
  expect(surveyHistoryPending()).toBe(true)
  const complete = vi.fn()
  const checkpoint = checkpointSurveyHistory().then(complete)
  await vi.waitFor(() => expect(index).toHaveBeenCalledTimes(2))
  expect(complete).not.toHaveBeenCalled()
  await act(async () => { write([item]); await checkpoint })
  expect(surveyHistoryPending()).toBe(false)
  await act(async () => read([]))
  expect(history.records).toEqual([item])
  const removed = vi.fn()
  await act(async () => { history.remove(key, removed); await checkpointSurveyHistory() })
  expect(index).toHaveBeenLastCalledWith('work', { kind: 'remove', key })
  expect(removed).toHaveBeenCalledOnce()
  expect(history.records).toEqual([])
})

it('read, save and remove failures retry just the original index operation', async () => {
  const failure = new Error('lost ACK')
  const index = vi.spyOn(api.ui, 'surveyDeriveHistory').mockRejectedValueOnce(failure).mockResolvedValueOnce([])
    .mockRejectedValueOnce(failure).mockResolvedValueOnce([item]).mockRejectedValueOnce(failure).mockResolvedValueOnce([])
  await open()
  expect(history.failed).toBe(true)
  await act(async () => history.retry())
  expect(history.failed).toBeFalsy()
  const send = async () => { history.save(key, task, 10); await checkpointSurveyHistory() }
  await act(send)
  expect(history.status(key)).toBe('failed')
  await act(send)
  expect(index.mock.calls[2]).toEqual(index.mock.calls[3])
  expect(history.status(key)).toBe('saved')
  const done = vi.fn()
  const remove = async () => { history.remove(key, done); await checkpointSurveyHistory() }
  await act(remove)
  expect(history.records).toEqual([item])
  expect(done).not.toHaveBeenCalled()
  expect(history.status(key)).toBe('remove-failed')
  await act(remove)
  expect(done).toHaveBeenCalledOnce()
  expect(index.mock.calls[4]).toEqual(index.mock.calls[5])
})

it('evicted records remain local and no longer claim restart durability', async () => {
  const newer = { ...item, operationId: 'newer' }
  vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValueOnce([]).mockResolvedValueOnce([item]).mockResolvedValueOnce([newer])
  await open()
  await act(async () => { history.save(key, task, 10); await checkpointSurveyHistory() })
  expect(history.status(key)).toBe('saved')
  await act(async () => {
    history.save(surveyDeriveRecordKey(newer), { ...task, delivery: { operationId: newer.operationId, reference: target } }, 12)
    await checkpointSurveyHistory()
  })
  expect(history.status(key)).toBe('window')
})

it('saves only the user-supplied draft title, preserving it on retry and keeping private tasks local', async () => {
  const index = vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('write failed'))
    .mockResolvedValueOnce([{ ...item, title: 'Personal' }])
  await open()
  const save = async () => { history.save(key, task, 10, 'Personal'); await checkpointSurveyHistory() }
  await act(save)
  expect(history.status(key)).toBe('failed')
  await act(save)
  expect(history.status(key)).toBe('saved')
  expect(index.mock.calls[1]).toEqual(index.mock.calls[2])
  expect(index.mock.calls[1]?.[1]).toMatchObject({ kind: 'add', record: { title: 'Personal', label: 'Compare' } })
  expect(JSON.stringify(index.mock.calls)).not.toContain(material.url)
  for (const change of [{ mode: 'private' as const }, { capsuleId: 'private-capsule' }, { profileId: 'other' }]) {
    await act(async () => {
      const privatePage = { ...page, ...change }
      history.save(key, { ...task, sources: [{ page: { regionId: page.regionId, page: privatePage }, material }] }, 11, 'Only here')
      await checkpointSurveyHistory()
    })
    expect(history.status(key)).toBe('window')
  }
  expect(index).toHaveBeenCalledTimes(3)
})

it('renames through a checkpoint and reuses unrelated history references without opening any source', async () => {
  const another = { ...item, operationId: 'other' }
  const wait = Promise.withResolvers<SurveyDeriveRecord[]>()
  const read = vi.spyOn(api.ui, 'readWorkbenchInputArchive')
  const index = vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValueOnce([another, item]).mockReturnValueOnce(wait.promise)
    .mockResolvedValueOnce(structuredClone([another, item]))
  await open()
  const original = history.records[0]
  let saving!: Promise<boolean>
  act(() => { saving = history.rename(key, '  My review  ') })
  expect(surveyHistoryPending()).toBe(true)
  const checkpoint = checkpointSurveyHistory()
  expect(index).toHaveBeenLastCalledWith('work', { kind: 'rename', expected: item, title: '  My review  ' })
  const named = { ...item, title: 'My review' }
  await act(async () => {
    wait.resolve(structuredClone([another, named]))
    await checkpoint
    expect(await saving).toBe(true)
  })
  expect(history.records[0]).toBe(original)
  expect(history.records[1]).toEqual(named)
  expect(surveyHistoryPending()).toBe(false)
  await act(async () => { expect(await history.rename(key, '   ')).toBe(true) })
  expect(history.records).toEqual([another, item])
  expect(index).toHaveBeenLastCalledWith('work', { kind: 'rename', expected: named, title: '   ' })
  expect(read).not.toHaveBeenCalled()
})

it('returns false for uncertain edits, refreshes conflicting names, and never renames an unconfirmed or foreign task', async () => {
  const named = { ...item, title: 'Reviewed' }, changed = { ...item, title: 'From another window' }
  const index = vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValueOnce([item])
    .mockRejectedValueOnce(new Error('ACK lost')).mockResolvedValueOnce([named]).mockResolvedValueOnce([changed])
    .mockResolvedValueOnce([]).mockResolvedValueOnce([item])
  await open()
  await act(async () => { expect(await history.rename('unknown', 'Wrong')).toBe(false) })
  expect(index).toHaveBeenCalledOnce()
  await act(async () => { expect(await history.rename(key, 'Reviewed')).toBe(false) })
  expect(history.records).toEqual([item])
  await act(async () => { expect(await history.rename(key, 'Reviewed')).toBe(true) })
  expect(index.mock.calls[1]).toEqual(index.mock.calls[2])
  await act(async () => { expect(await history.rename(key, 'Different')).toBe(false) })
  expect(history.records).toEqual([changed])
  const stale = history.rename
  await open('another-profile', false)
  await act(async () => { expect(await stale(key, 'Wrong environment')).toBe(false) })
  await open()
  await act(async () => { expect(await history.rename(key, 'Deleted externally')).toBe(false) })
  expect(history.records).toEqual([])
  const before = index.mock.calls.length
  await act(async () => { expect(await stale(key, 'Already removed')).toBe(false) })
  expect(index).toHaveBeenCalledTimes(before)
  await open('another-profile')
  const count = index.mock.calls.length
  await act(async () => { expect(await stale(key, 'Wrong environment')).toBe(false) })
  expect(index).toHaveBeenCalledTimes(count)
  expect(history.records).toEqual([item])
})

it('does not restore a deleted task when an earlier rename reply arrives after removal', async () => {
  const wait = Promise.withResolvers<SurveyDeriveRecord[]>()
  vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValueOnce([item]).mockReturnValueOnce(wait.promise).mockResolvedValueOnce([])
  await open()
  let saving!: Promise<boolean>
  act(() => { saving = history.rename(key, 'Too late') })
  const done = vi.fn()
  await act(async () => { history.remove(key, done) })
  expect(done).toHaveBeenCalledOnce()
  expect(history.records).toEqual([])
  await act(async () => {
    wait.resolve([{ ...item, title: 'Too late' }])
    expect(await saving).toBe(false)
    await checkpointSurveyHistory()
  })
  expect(history.records).toEqual([])
})

it.each(['My title', ''])('clears an earlier conflicting add warning only after a confirmed user rename to "%s"', async title => {
  const first = { ...item, title: 'Already saved' }
  const index = vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValueOnce([]).mockResolvedValueOnce([first])
    .mockRejectedValueOnce(new Error('disk unavailable')).mockResolvedValueOnce([title ? { ...item, title } : item])
  await open()
  await act(async () => { history.save(key, task, 10, title); await checkpointSurveyHistory() })
  expect(history.status(key)).toBe('failed')
  expect(history.records).toEqual([first])
  const status = history.status
  await open('work', false)
  expect(history.status).toBe(status)
  await open()
  await act(async () => { expect(await history.rename(key, title)).toBe(false) })
  expect(history.status(key)).toBe('failed')
  await act(async () => { expect(await history.rename(key, title)).toBe(true) })
  expect(index.mock.calls[2]).toEqual(index.mock.calls[3])
  expect(history.status(key)).toBe('saved')
  expect(history.records[0]?.title).toBe(title || undefined)
})

it('checkpoints an entire batch in a single request and refreshes only the changed task references', async () => {
  const bystander = { ...item, operationId: 'other' }
  const batch = Array.from({ length: 50 }, (_, i) => ({ ...item, operationId: String(i) }))
  const updated = batch.map(row => ({ ...row, organization: 'pinned' as const }))
  const wait = Promise.withResolvers<SurveyDeriveRecord[]>()
  const archive = vi.spyOn(api.ui, 'readWorkbenchInputArchive')
  const index = vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValueOnce([bystander, ...batch]).mockReturnValueOnce(wait.promise)
  await open()
  const original = history.records[0]
  let writing!: Promise<boolean>
  act(() => { writing = history.manage(history.records.slice(1), 'pin') })
  expect(surveyHistoryPending()).toBe(true)
  const checkpoint = checkpointSurveyHistory()
  await open('work', false)
  expect(index.mock.calls).toEqual([['work'], ['work', { kind: 'manage', action: 'pin', expected: batch }]])
  await act(async () => {
    wait.resolve(structuredClone([bystander, ...updated]))
    await checkpoint
    expect(await writing).toBe(true)
  })
  expect(history.records[0]).toBe(original)
  expect(history.records.slice(1)).toEqual(updated)
  expect(surveyHistoryPending()).toBe(false)
  expect(archive).not.toHaveBeenCalled()
})

it('excludes drafts, foreign selections, stale references and window-only rows from batch management', async () => {
  const index = vi.spyOn(api.ui, 'surveyDeriveHistory').mockImplementation(async () => structuredClone([item]))
  await open()
  const row = history.records[0]!
  expect(await history.manage([], 'pin')).toBe(false)
  expect(await history.manage([row, row], 'archive')).toBe(false)
  expect(await history.manage([row], 'restore')).toBe(false)
  const stale = history.manage
  await open('other')
  expect(await stale([row], 'remove')).toBe(false)
  expect(await history.manage([{ ...row, operationId: 'draft' }], 'remove')).toBe(false)
  expect(await history.manage([row], 'pin')).toBe(false)
  await open()
  const privatePage = { ...page, mode: 'private' as const }
  await act(async () => {
    history.save(key, { ...task, sources: [{ page: { regionId: page.regionId, page: privatePage }, material }] }, 11)
    await checkpointSurveyHistory()
  })
  expect(history.status(key)).toBe('window')
  expect(await history.manage([row], 'archive')).toBe(false)
  expect(index.mock.calls).toEqual([['work'], ['other']])
})

it('retries the same batch after an uncertain write and rejects partial success or a changed input', async () => {
  const other = { ...item, operationId: 'another' }
  const batch = [item, other], pinned = batch.map(row => ({ ...row, organization: 'pinned' as const }))
  const changed = { ...item, organization: 'archived' as const, runId: 'replacement' }
  const conflict = [changed, { ...other, organization: 'archived' as const }]
  const index = vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValueOnce(batch)
    .mockRejectedValueOnce(new Error('lost ACK')).mockResolvedValueOnce(pinned).mockResolvedValueOnce(conflict)
  await open()
  const original = history.records
  await act(async () => { expect(await history.manage(original, 'pin')).toBe(false) })
  expect(history.records).toBe(original)
  await act(async () => { expect(await history.manage(original, 'pin')).toBe(true) })
  expect(index.mock.calls[1]).toEqual(index.mock.calls[2])
  const saved = history.records
  await act(async () => { expect(await history.manage(saved, 'archive')).toBe(false) })
  expect(history.records).toEqual(conflict)
  expect(await history.manage(saved, 'remove')).toBe(false)
  expect(index).toHaveBeenCalledTimes(4)
  expect(surveyHistoryPending()).toBe(false)
})

it('never revives tasks on a late batch reply and clears only confirmed removals in their original Profile', async () => {
  const wait = Promise.withResolvers<SurveyDeriveRecord[]>()
  const foreign = { ...item, title: 'Other Profile' }
  const index = vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValueOnce([]).mockResolvedValueOnce([item])
    .mockReturnValueOnce(wait.promise).mockResolvedValueOnce([]).mockResolvedValueOnce([foreign])
  await open()
  await act(async () => { history.save(key, task, 10); await checkpointSurveyHistory() })
  expect(history.status(key)).toBe('saved')
  const original = history.records
  let pinning!: Promise<boolean>
  act(() => { pinning = history.manage(original, 'pin') })
  await act(async () => { expect(await history.manage(original, 'remove')).toBe(true) })
  expect(history.records).toEqual([])
  expect(history.status(key)).toBeUndefined()
  await open('other')
  await act(async () => {
    wait.resolve([{ ...item, organization: 'pinned' }])
    expect(await pinning).toBe(false)
    await checkpointSurveyHistory()
  })
  expect(history.records).toEqual([foreign])
  await open()
  expect(history.records).toEqual([])
  expect(await history.manage(original, 'pin')).toBe(false)
  expect(index).toHaveBeenCalledTimes(5)
})
