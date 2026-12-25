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
