// @vitest-environment happy-dom
import { act } from 'react'
import { it, expect, vi } from 'vitest'
import type { AgentMuxSearchHistoryHit, AgentMuxSearchPage } from '@agentmux/core/search'
import { useInputHistory } from '../src/renderer/src/input-history/use-input-history'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const source = { kind: 'native', providerId: 'codex', nativeSessionId: 'original', recordId: 'message' } as const
const route = { hostId: 'local', agentSessionId: 'agent' }
function page(revision: string): AgentMuxSearchPage {
  const page: AgentMuxSearchHistoryHit['page'] = { ...route, sourceHostId: 'local', source: 'native', kind: 'user-message',
    nativeSource: { providerId: source.providerId, nativeSessionId: source.nativeSessionId },
    revision, availability: 'available', order: 'newest-first', nextCursor: null, items: [], scan: { examined: 1, complete: true },
    budgetBytes: 1024 * 1024, userMessages: [{ id: 'message', rawId: source.recordId, agentSessionId: route.agentSessionId, source,
      sourceRecord: { record: { ...route, source }, revision }, author: { kind: 'unknown' }, publicContent: 'unknown',
      content: 'Preview', contentParts: [{ kind: 'text', text: 'Preview' }] }] }
  return { mode: 'history', query: '', scope: {}, nextCursor: null, budgetBytes: page.budgetBytes,
    coverage: { complete: true, examined: 1, totalSources: 1, completedSources: 1, remainingSources: 0, unavailableCount: 0, unavailable: [] },
    hits: [{ kind: 'history', reference: { ...route, sourceHostId: 'local', source: 'native' }, page }] }
}

it('retains explicitly read text for one original revision and ignores late completions from the previous one', async () => {
  const original = '1'.repeat(64), revised = '2'.repeat(64)
  const query = vi.spyOn(api.search, 'query').mockResolvedValueOnce(page(original)).mockResolvedValueOnce(page(original)).mockResolvedValueOnce(page(revised))
  let history!: ReturnType<typeof useInputHistory>
  function Reader() { history = useInputHistory(true); return null }
  await dom.render(<Reader />)
  const before = history.records[0]!
  expect(before.text).toBe('Preview')
  await act(async () => history.rememberText(before, 'Original ending'))
  await act(async () => history.refresh())
  expect(history.records[0]).toMatchObject({ text: 'Original ending', fullTextLoaded: true })
  await act(async () => history.refresh())
  await act(async () => history.rememberText(before, 'Stale completion'))
  expect(history.records[0]?.text).toBe('Preview')
  expect(history.records[0]?.fullTextLoaded).toBeUndefined()
  expect(query).toHaveBeenCalledTimes(3)
})
