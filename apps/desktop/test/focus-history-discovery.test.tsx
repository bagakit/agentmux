// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { fixture } from './fixtures/focus-history-public'
import { api } from '../src/renderer/src/lib/api'

it('pages the original Store through preload and Main and keeps lookup independent of inventory and Runtime', async () => {
  const h = await fixture(undefined, 66, { native: false })
  const full = vi.spyOn(h.store, 'loadRetiredAgentSessions')
  const exact = vi.spyOn(h.store, 'readHistorySource')
  const first = await api.sessions.historySources({ observation: true, page: true })
  expect(first.sources).toHaveLength(64)
  const cursor = { hostId: h.reference.hostId, agentSessionId: first.sources.at(-1)!.agentSessionId }
  expect(first.next).toEqual([cursor])
  const second = await api.sessions.historySources({ observation: true, page: true,
    hostId: cursor.hostId, afterAgentSessionId: cursor.agentSessionId })
  expect(second.sources).toHaveLength(2)
  expect(second.next).toBeUndefined()
  const ids = [...first.sources, ...second.sources].map(source => source.agentSessionId)
  expect(ids).toEqual(Array.from({ length: 66 }, (_, i) => 'archived-' + i).sort())
  await expect(api.sessions.historySources({ observation: true, page: true, afterAgentSessionId: cursor.agentSessionId } as never))
    .rejects.toThrow('exact observation mode')
  expect(exact).not.toHaveBeenCalled()
  expect((await api.sessions.historySource(h.reference)).source).toEqual(first.sources[0])
  expect(exact).toHaveBeenCalledOnce()
  expect(full).not.toHaveBeenCalled()
  expect(h.calls.page).not.toHaveBeenCalled()
  expect(h.calls.timeline).not.toHaveBeenCalled()
  h.noRuntime()
}, 30_000)
