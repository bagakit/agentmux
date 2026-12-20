import { describe, expect, it } from 'vitest'
import { originalSourceRegionProjectionId, originalSourceSessionId, originalSourceTabProjectionId, originalSourceWorkspaceId } from '../src/shared/original-source-address'
import { reportBindings } from '../scripts/report-package-bindings.mjs'

const local = 'this-core'
const remote = { id: 'remote', runtimeId: 'remote-core' }
const agent = (regionId: string, sessionId: string, workspaceId = 'desktop') =>
  ({ kind: 'agent', phase: 'attached', regionId, sessionId, workspaceId, control: null })
function projection(id: string, runtimeId = local) {
  const target = { reference: { runtimeId, spaceId: 'space' }, zoneId: 'zone', workspaceId: 'original' }
  const workspaceId = originalSourceWorkspaceId(target)
  return { id: originalSourceTabProjectionId(target, id), workspaceId,
    regions: [agent(originalSourceRegionProjectionId(target, id), originalSourceSessionId(target, id, id, id), workspaceId)] }
}
const location = (id: string, hostId = 'local') => ({ kind: 'agent', regionId: id, tabId: id, agentSessionId: id, execution: { hostId } })
const retired = { routeHostId: 'local', hostId: 'local', agentSessionId: 'old', state: 'retired' }
const active = { routeHostId: 'local', session: { agentSessionId: 'current', hostId: 'local', run: { runId: 'new' } },
  run: { agentSessionId: 'current', runId: 'new', state: 'running' } }
const disconnected = { routeHostId: remote.id, configuration: remote, owner: { state: 'unavailable' },
  diagnostics: { state: 'unavailable', code: 'CONTROL_TIMEOUT' }, remoteTransport: { state: 'disconnected' } }

function fixture(overrides: Record<string, unknown> = {}) {
  const tabs = [projection('old'), projection('current'), projection('missing'), projection('other', remote.runtimeId),
    { id: 'direct', workspaceId: 'desktop', regions: [agent('direct', 'direct')] }]
  const replies: Record<string, unknown> = {
    'app inspect': { observation: { workbench: { tabs } } },
    'space state': { state: { graph: { regions: [location('current'), location('direct', remote.id)] } } },
    'settings hosts ls': { hosts: [remote] },
    'settings hosts inspect --host=local': { routeHostId: 'local', owner: { state: 'available', value: { runtimeId: local } } },
    'settings hosts inspect --host=remote': disconnected,
    'agent ls --limit 500': { sessions: [active], unavailableSessions: [], retired: [], nextCursor: 'page' },
    'agent ls --limit 500 --cursor=page': { sessions: [], unavailableSessions: [], retired: [retired], nextCursor: null },
    ...overrides
  }
  const calls: string[] = []
  async function query(...args: string[]) {
    const key = args.join(' ')
    calls.push(key)
    if (!replies[key]) throw new Error('No authority')
    return replies[key]
  }
  return { query, calls, tabs }
}

describe('binding diagnostics follow-up', () => {
  it('counts occurrences separately from projections, deduplicates routes and follows exact catalog cursors', async () => {
    const { query, calls } = fixture()
    const result = await reportBindings(query)
    expect(result).toMatchObject({ total: 5, projections: 4, unavailable: [],
      counts: { retiredProjection: 1, localSession: 1, connectionFailure: 2, unknown: 1 },
      localStates: { running: 1, exited: 0, interrupted: 0 },
      hosts: [{ hostId: 'remote', code: 'CONTROL_TIMEOUT', regions: 2 }] })
    expect(result).not.toHaveProperty('regions')
    expect(calls).toHaveLength(7)
    expect(calls.filter(key => key.includes('--host=remote'))).toHaveLength(1)
    expect(JSON.stringify(result)).not.toContain('original-source-')
  })

  it.each([
    { configuration: { ...remote, runtimeId: 'other' } }, { routeHostId: 'other' },
    { owner: { state: 'available' } }, { remoteTransport: { state: 'connected' } },
    { diagnostics: { state: 'unavailable', code: 'CONTROL_PERMISSION_DENIED' } }
  ])('keeps mismatched or incomplete transport evidence unknown', async patch => {
    const { query } = fixture({ 'settings hosts inspect --host=remote': { ...disconnected, ...patch } })
    expect((await reportBindings(query)).counts).toMatchObject({ connectionFailure: 0, unknown: 3 })
  })

  it('keeps the rest readable after a failed catalog page and reports confirmed transport errors separately', async () => {
    const { query } = fixture({ 'agent ls --limit 500 --cursor=page': null,
      'settings hosts inspect --host=remote': { ...disconnected, diagnostics: { state: 'unavailable', code: 'CONTROL_CONNECTION_FAILED' } } })
    const report = await reportBindings(query, { details: true })
    expect(report.counts).toEqual({ retiredProjection: 0, localSession: 0, connectionFailure: 2, unknown: 3 })
    expect(report.unavailable).toEqual(['agent-catalog'])
    expect(report).toHaveProperty('regions.4', expect.objectContaining({ regionId: 'direct', hostId: 'remote', projected: false, outcome: 'connectionFailure' }))
  })

  it('rejects a moved Session, ambiguous positions, foreign routes and an inconsistent Run', async () => {
    const { query } = fixture({
      'space state': { state: { graph: { regions: [location('current'), { ...location('old'), regionId: 'moved' },
        location('direct', remote.id), location('direct')] } } },
      'settings hosts ls': { hosts: [remote, { ...remote, id: 'alias' }] },
      'agent ls --limit 500': { sessions: [{ ...active, run: { ...active.run, runId: 'previous' } }],
        unavailableSessions: [], retired: [retired, { ...retired, agentSessionId: 'missing', routeHostId: remote.id }], nextCursor: null }
    })
    expect((await reportBindings(query)).counts.unknown).toBe(5)
  })

  it('does not infer retirement or transport health from an observed original position', async () => {
    const { tabs } = fixture()
    const sourceTabProjections = [tabs[0]!, tabs[3]!].map((tab, index) => {
      const tabId = index ? 'other' : 'old'
      return { tabId: tab.id, workspaceId: tab.workspaceId, regions: [{ regionId: tab.regions[0]!.regionId, sourceRegionId: tabId }],
        source: { tabId, spaceId: 'space', zoneId: 'zone', workspaceId: 'original', runtimeId: index ? remote.runtimeId : local } }
    })
    const { query } = fixture({ 'app inspect': { observation: { workbench: { tabs, sourceTabProjections } } } })
    expect((await reportBindings(query)).counts).toEqual({ retiredProjection: 0, localSession: 1, connectionFailure: 2, unknown: 2 })
  })

  it('bounds transport inspections by target Host even for many occurrences and unrelated Hosts', async () => {
    const ids = Array.from({ length: 256 }, (_, n) => 'item-' + n)
    const { query, calls } = fixture({
      'app inspect': { observation: { workbench: { tabs: ids.map(id => projection(id, remote.runtimeId)) } } },
      'settings hosts ls': { hosts: [remote, ...ids.map(id => ({ id, runtimeId: id }))] }
    })
    expect((await reportBindings(query)).counts.connectionFailure).toBe(ids.length)
    expect(calls.filter(call => call.startsWith('settings hosts inspect')).sort()).toEqual([
      'settings hosts inspect --host=local', 'settings hosts inspect --host=remote'
    ])
    expect(calls).toHaveLength(5)
  })

  it('makes no follow-up queries on a confirmed workspace and never reports missing input as zero', async () => {
    const { query, calls } = fixture({ 'app inspect': { observation: { workbench: { tabs: [] } } } })
    expect((await reportBindings(query)).total).toBe(0)
    expect(calls).toEqual(['app inspect'])
    await expect(reportBindings(fixture({ 'app inspect': null }).query)).rejects.toThrow()
  })
})
