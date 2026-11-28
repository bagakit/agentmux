import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import { AGENTMUX_DISPLAY_LABEL_RESOURCE, type AgentMuxNameChangeRecord } from '../src/display-label.js'

const roots: string[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
const target = { kind: 'agent-session', id: 'same' }
function change(id: string, subject = target): AgentMuxNameChangeRecord {
  return { id, operationId: id, target: subject, before: null, requested: id, actual: id,
    context: { actor: { kind: 'user', id: null, verified: false }, source: 'desktop', entryPoint: 'rename', transport: null, location: {} },
    status: 'applied', startedAt: 1, settledAt: 2, reason: null }
}
function original(unrelated: number, last = 'last') {
  const records = [change('first'), change('tab', { kind: 'tab', id: target.id }),
    ...Array.from({ length: unrelated }, (_, i) => change(String(i), { ...target, id: 'other-' + i })), change(last)]
  return JSON.stringify({ schemaVersion: 1, revision: 1, graph: { spaces: [], zones: [], tabs: [], regions: [],
    bindings: [], layouts: {}, tabLayouts: {}, resources: {
      [AGENTMUX_DISPLAY_LABEL_RESOURCE]: { schemaVersion: 1, history: 'complete', labels: {}, records }
    } } })
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'spatial-history-'))
  roots.push(root)
  return new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
}

it.each([0, 2500])('shares one original read across exact pages with %i unrelated changes', async unrelated => {
  const store = await fixture(), bytes = original(unrelated)
  await writeFile(store.path, bytes)
  const reads = vi.spyOn(store as unknown as { decode(source: string): unknown }, 'decode')
  const [page, ...others] = await Promise.all([store.queryNameChanges({ target, limit: 1 }),
    ...Array.from({ length: 24 }, (_, i) => store.queryNameChanges({ target: { ...target, id: 'other-' + i } }))])
  expect(others.map(p => p.records.length)).toEqual(Array(24).fill(unrelated ? 1 : 0))
  expect(page).toEqual({ records: [change('first')], nextCursor: 'first' })
  page.records[0]!.target.id = 'corrupted'
  expect(await store.queryNameChanges({ target, afterId: page.nextCursor! })).toEqual({ records: [change('last')], nextCursor: null })
  await expect(store.queryNameChanges({ target, afterId: 'tab' })).rejects.toMatchObject({ code: 'NAME_CURSOR_UNAVAILABLE' })
  expect(await store.listNameChanges(target)).toEqual([change('first'), change('last')])
  expect((await store.queryNameChanges({ limit: 2 })).records.map(r => r.id)).toEqual(['first', 'tab'])
  expect(reads).toHaveBeenCalledTimes(1)
  expect(await readFile(store.path, 'utf8')).toBe(bytes)
  expect(await readdir(join(store.path, '..'))).toEqual(['spatial.json'])
  expect(await new AgentMuxSpatialStateStore(store.path).listNameChanges(target, 1)).toEqual([change('last')])
})
it('rechecks the original even at equal revisions and never substitutes stale or empty history', async () => {
  const store = await fixture()
  await expect(store.queryNameChanges({ target })).rejects.toMatchObject({ code: 'SPATIAL_STATE_ABSENT' })
  await writeFile(store.path, original(0))
  expect(await store.listNameChanges(target, 1)).toEqual([change('last')])
  await writeFile(store.path + '.next', original(0, 'next'))
  await rename(store.path + '.next', store.path)
  expect(await store.listNameChanges(target, 1)).toEqual([change('next')])
  await writeFile(store.path, '{')
  await expect(store.queryNameChanges({ target })).rejects.toMatchObject({ code: 'SPATIAL_STATE_READ_UNCONFIRMED' })
  await writeFile(store.path, original(0))
  expect(await store.listNameChanges(target, 1)).toEqual([change('last')])
  await rename(store.path, store.path + '.previous')
  await expect(store.queryNameChanges({ target })).rejects.toMatchObject({ code: 'SPATIAL_STATE_READ_UNCONFIRMED' })
})
