import { expect, it } from 'vitest'
import { agentCreationIndex, agentRelationKey, type AgentCreationSource } from '../src/agent-derived-actions.js'

const source = (agentSessionId: string, parent?: string, hostId = 'local', runtimeId?: string): AgentCreationSource => ({
  hostId, agentSessionId, state: 'active',
  history: { creation: { createOperationId: 'original-' + agentSessionId, initialPrompt: 'not-requested',
    ...(parent && { createdBy: { agentSessionId: parent, run: { runId: 'run-' + parent },
      owner: runtimeId ? { kind: 'runtime', runtimeId } : { kind: 'local' } } }) } }
})
const key = (agentSessionId: string, hostId = 'local') => agentRelationKey({ hostId, agentSessionId })

it('rebuilds the nearest visible ancestor and both branches from original records without rewriting parents', () => {
  const original = [source('d','b'), source('c','b'), source('b','a'), source('a')]
  original[2]!.state = 'retired'
  const before = JSON.stringify(original)
  const index = agentCreationIndex(original)
  const rows = index.project(new Set([key('a'), key('c'), key('d')]))
  for (const id of ['c','d']) {
    expect(rows.get(key(id))?.hops).toBe(2)
    expect(rows.get(key(id))?.path()).toEqual([key('a'), key('b'), key(id)])
    expect(index.direct.get(key(id))?.relation).toMatchObject({ agentSessionId: 'b', createOperationId: 'original-' + id })
  }
  expect(index.status(key('a'))).toBe('root')
  expect(JSON.stringify(original)).toBe(before)
  const rebuilt = agentCreationIndex(JSON.parse(before)).project(new Set(original.map(item => agentRelationKey(item))))
  expect(rebuilt.size).toBe(3)
  expect(rebuilt.get(key('c'))).toMatchObject({ parent: key('b'), hops: 1 })
  expect(rebuilt.get(key('b'))).toMatchObject({ parent: key('a'), hops: 1 })
})

it('joins only exact owners across Hosts, even for equal Session identifiers', () => {
  const a = source('same', undefined, 'one')
  const b = source('same', 'same', 'two', 'runtime-one')
  const c = source('leaf','same','two')
  expect(agentCreationIndex([a,b,c]).project(new Set([key('same','one'),key('leaf','two')])).size).toBe(0)
  const runtimeFor = (hostId: string) => 'runtime-' + hostId
  const index = agentCreationIndex([a,b,c], { runtimeFor })
  const keys = [a,b,c].map(item => agentRelationKey(item, runtimeFor(item.hostId)))
  expect(index.project(new Set([keys[0]!, keys[2]!])).get(keys[2]!)?.path()).toEqual(keys)
  expect(index.subject(keys[1]!)).toEqual({ hostId: 'two', runtimeId: 'runtime-two', agentSessionId: 'same' })
})

it('cuts cycles, conflicts, and missing or unconfirmed evidence without inferring a root or a shortcut', () => {
  const pending = source('b','a')
  pending.history!.creation!.persistence = 'unconfirmed'
  const changedRun = source('b','a')
  changedRun.history!.creation!.createdBy!.run.runId = 'different'
  const hidden = source('b','a')
  for (const records of [
    [pending], [{ ...hidden, state: 'deleted' as const }], [{ ...hidden, history: undefined }], [],
    [hidden, source('b','other')], [source('b'), hidden], [hidden, changedRun],
    [source('b','b')], [source('b','c')], [source('b','d'),source('d','b')]
  ]) {
    const index = agentCreationIndex([source('a'),source('c','b'), ...records])
    expect(index.status(key('b'))).toBe('unknown')
    expect(index.project(new Set([key('a'),key('c')])).size).toBe(0)
  }
})

it('visits a long hidden chain once across many branches and expands one requested path iteratively', () => {
  let probes = 0
  class Visible extends Set<string> {
    override has(value: string) { probes++; return super.has(value) }
  }
  const count = 12000, branches = 1000
  const chain = Array.from({ length: count }, (_, i) => source(String(i + 1), String(i)))
  const leaves = Array.from({ length: branches }, (_, i) => source('leaf-' + i, String(count)))
  const index = agentCreationIndex([...leaves, ...chain.reverse(), source('0')])
  const visible = new Visible([key('0'), ...leaves.map(row => agentRelationKey(row))])
  const paths = index.project(visible)
  expect(probes).toBeLessThan(count + branches * 4)
  expect(paths.size).toBe(branches)
  expect(paths.get(key('leaf-999'))?.hops).toBe(count + 1)
  expect(paths.get(key('leaf-999'))?.path()).toHaveLength(count + 2)
})
