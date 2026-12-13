// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentInputMailboxItem, AgentInputMailboxPage } from '@agentmux/core/agent-input-mailbox'
import { useAgentInputMailbox, type InputMailboxRead } from '../src/lib/use-agent-input-mailbox'

const sid = 'recipient', expectedRun = { runId: 'original' }
function item(sequence: number, released = false): AgentInputMailboxItem {
  const key = { kind: 'prompt' as const, agentSessionId: sid, expectedRun, submissionId: 'input-' + sequence }
  const ref = { key, waitGeneration: 1 }
  return { kind: 'controlled', sequence, recordedAt: sequence,
    intent: { key, execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun },
      source: { kind: 'prompt', prompt: 'hello', authorHuman: true } },
    receipt: { key, ref, status: 'waiting', persistence: 'confirmed', admission: null,
      observation: released ? 'rejoin-needed' : 'owned', control: { ref, state: 'enabled', at: 1 } } }
}
function page(cut: number, first: number, released = false): AgentInputMailboxPage {
  return { agentSessionId: sid, queueId: 'queue', cut: { incarnation: 'original', throughSequence: cut },
    budgetBytes: 128 * 1024, coverage: { kind: 'recorded-inputs', unrecorded: 'unconfirmed' },
    nextCursor: first > 25 ? String(first - 25) : null,
    items: Array.from({ length: 25 }, (_, offset) => ({ kind: 'item', item: item(first - offset, released && offset === 0) })) }
}
async function mount(read: InputMailboxRead) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const root = createRoot(document.createElement('div'))
  let current!: ReturnType<typeof useAgentInputMailbox>
  function Reader() {
    current = useAgentInputMailbox({ hostId: 'local', agentSessionId: sid, enabled: true, read })
    return null
  }
  await act(async () => root.render(<Reader />))
  return {
    get state() { return current },
    refresh: async () => act(async () => { await current.refresh() }),
    earlier: async () => act(async () => { await current.loadEarlier() }),
    close: async () => act(async () => root.unmount())
  }
}
afterEach(() => { vi.unstubAllGlobals() })

it.each([0, 200, 2000])('refreshes one changed item without reindexing %i unrelated older records', async extra => {
  let changed = false, requests = 0, visits = 0
  const size = extra + 25
  const view = await mount(async ({ cursor }) => {
    requests++
    return page(size, cursor ? Number(cursor) : size, changed)
  })
  try {
    for (let i = 0; i < extra; i += 25) await view.earlier()
    expect(view.state.error).toBeNull()
    const initial = view.state.items
    expect(initial).toHaveLength(size)
    for (const original of initial.slice(25)) {
      if (original.kind !== 'controlled') throw new Error('Missing original')
      const { key } = original.intent, { sequence } = original
      Object.defineProperty(original.intent, 'key', { enumerable: true, get() { visits++; return key } })
      Object.defineProperty(original, 'sequence', { enumerable: true, get() { visits++; return sequence } })
    }
    changed = true
    requests = 0
    await view.refresh()
    const refreshed = view.state.items
    expect(view.state.error).toBeNull()
    expect(refreshed[0]).toMatchObject({ receipt: { observation: 'rejoin-needed' } })
    expect(initial[0]).toMatchObject({ receipt: { observation: 'owned' } })
    expect(visits).toBe(0)
    expect(refreshed[1]).toBe(initial[1])
    await view.refresh()
    expect(view.state.items).toBe(refreshed)
    expect(view.state.items).toHaveLength(size)
    expect(requests).toBe(2)
    expect(visits).toBe(0)
  } finally { await view.close() }
})

it('fills gaps after refresh, rejects conflicting pages atomically and reuses the original records', async () => {
  let cut = 50, conflict = false
  const view = await mount(async ({ cursor }) => {
    const next = page(cut, cursor ? Number(cursor) : cut, conflict)
    if (!conflict) return next
    // A valid update precedes the conflicting row in the same read.
    const foreign = { ...item(cut - 1), sequence: 1 }
    return { ...next, items: [next.items[0]!, { kind: 'item', item: foreign }] }
  })
  try {
    await view.earlier()
    cut = 100
    await view.refresh()
    await view.earlier()
    expect(view.state.items.map(entry => entry.sequence)).toEqual(Array.from({ length: cut }, (_, i) => cut - i))
    const retained = view.state.items
    conflict = true
    await view.refresh()
    expect(view.state.error).not.toBeNull()
    expect(view.state.items).toBe(retained)
    conflict = false
    await view.refresh()
    expect(view.state.error).toBeNull()
    expect(view.state.items).toBe(retained)
  } finally { await view.close() }
})
