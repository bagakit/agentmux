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
function receipt(id: string, runtimeId: string) {
  const tab = projection(id, runtimeId)
  return { tabId: tab.id, workspaceId: tab.workspaceId,
    regions: [{ regionId: tab.regions[0]!.regionId, sourceRegionId: id }],
    source: { tabId: id, spaceId: 'space', zoneId: 'zone', workspaceId: 'original', runtimeId } }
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
    'agent ls --limit 500': { sessions: [active], unavailableSessions: [], retired: [], errors: [], nextCursor: 'page' },
    'agent ls --limit 500 --cursor=page': { sessions: [], unavailableSessions: [], retired: [retired], errors: [], nextCursor: null },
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
  it('preserves a resumed Session without presenting its creation Run as current', async () => {
    const resumed = { ...active, session: { ...active.session, retiredRuns: [{ runId: 'original' }] } }
    const { query } = fixture({
      'space state': { state: { graph: { regions: [{ ...location('current'), runId: 'original' }] } } },
      'agent ls --limit 500': { sessions: [resumed], unavailableSessions: [], retired: [], errors: [], nextCursor: null }
    })
    const report = await reportBindings(query, { details: true })
    expect(report).toHaveProperty('regions.1', expect.objectContaining({ outcome: 'localSession', state: 'running',
      runCheck: 'priorRun', action: 'keepOriginalSession', cleanup: 'keep' }))
  })

  it.each([['new', 'matched', 'keepOriginalSession'], ['old', 'otherRun', 'verifyOriginalRun'],
    [null, 'sessionOnly', 'inspectOriginalCreation']])('keeps the Session separate from the saved Run %s', async (runId, runCheck, action) => {
    const { query } = fixture({ 'space state': { state: { graph: { regions: [{ ...location('current'), runId }] } } } })
    const report = await reportBindings(query, { details: true })
    expect(report).toHaveProperty('regions.1', expect.objectContaining({ outcome: 'localSession', state: 'running', runCheck, action, cleanup: 'keep' }))
    expect(report).not.toHaveProperty('regions.1.runId')
  })

  it('separates a catalog miss, absent execution and unconfigured original projections without probing other routes', async () => {
    const ids = ['a', 'b', 'c']
    const tabs = ids.map(id => projection(id, 'another-core'))
    const sourceTabProjections = ids.map(id => receipt(id, 'another-core'))
    const direct = ['first', 'second'].map(id => ({ id, workspaceId: 'desktop', regions: [agent(id, id)] }))
    const { query, calls } = fixture({
      'app inspect': { observation: { workbench: { tabs: [...direct, ...tabs], sourceTabProjections } } },
      'space state': { state: { graph: { regions: [location('first'), { ...location('second'), execution: null }] } } },
      'agent ls --limit 500': { sessions: [], unavailableSessions: [], retired: [], nextCursor: 'page',
        errors: [{ hostId: 'local', agentSessionId: 'unrelated' }, { hostId: remote.id, agentSessionId: null }] }
    })
    const report = await reportBindings(query, { details: true })
    expect(report.counts).toEqual({ retiredProjection: 0, localSession: 0, remoteSession: 0, mountedSession: 0, connectionFailure: 0, unknown: 5 })
    expect(report.unknownReasons).toEqual({ localCatalogMiss: 1, missingExecution: 1, projectionWithoutConfiguredHost: 3, projectionWithoutCurrentReceipt: 0, other: 0 })
    expect(report).toHaveProperty('regions.0.unknownReason', 'localCatalogMiss')
    expect(report).toHaveProperty('regions.1.unknownReason', 'missingExecution')
    expect(report).toHaveProperty('regions.4.unknownReason', 'projectionWithoutConfiguredHost')
    expect(calls).toHaveLength(6)
    expect(calls.filter(key => key.startsWith('settings hosts inspect'))).toEqual(['settings hosts inspect --host=local'])
  })

  it.each([
    { errors: [{ hostId: 'local', agentSessionId: null }] },
    { errors: [{ hostId: 'local', agentSessionId: 'current' }] },
    { errors: undefined },
    { nextCursor: undefined },
    { nextCursor: 'page' },
    { unavailableSessions: [{ routeHostId: 'local', session: active.session }] },
    { sessions: [active, active] },
    { retired: [{ ...retired, agentSessionId: 'current' }] }
  ])('does not report a catalog miss with partial, conflicting or unavailable evidence %j', async patch => {
    const { query } = fixture({
      'agent ls --limit 500': { sessions: [], unavailableSessions: [], retired: [], errors: [], nextCursor: 'page' },
      'agent ls --limit 500 --cursor=page': { sessions: [], unavailableSessions: [], retired: [], errors: [], nextCursor: null, ...patch }
    })
    const report = await reportBindings(query, { details: true })
    expect(report.unknownReasons.localCatalogMiss).toBe(0)
    expect(report).toHaveProperty('regions.1', expect.objectContaining({ outcome: 'unknown', unknownReason: 'other' }))
  })

  it.each([
    { hostId: 'local', agentSessionId: null },
    { hostId: 'local', agentSessionId: 'old' }
  ])('keeps explicit local Run facts while the catalog cannot rule out a conflicting active Session %j', async issue => {
    const { query } = fixture({ 'agent ls --limit 500': {
      sessions: [active], unavailableSessions: [], retired: [], errors: [issue], nextCursor: 'page' } })
    const report = await reportBindings(query)
    expect(report.counts).toMatchObject({ retiredProjection: 0, localSession: 1, remoteSession: 0, mountedSession: 0, connectionFailure: 2, unknown: 2 })
    expect(report.unknownReasons.other).toBe(2)
  })

  it.each([false, true])('separates three foreign addresses without current receipts, even with another observed Tab (%s)', async mixed => {
    const tabs = ['a', 'b', 'c'].map(id => projection(id, 'another-core'))
    const sourceTabProjections = mixed ? [receipt('a', 'different-core')] : []
    if (mixed) tabs.push(projection('a', 'different-core'))
    const { query, calls } = fixture({ 'app inspect': { observation: { workbench: { tabs, sourceTabProjections } } } })
    const report = await reportBindings(query, { details: true })
    expect(report.counts).toEqual({ retiredProjection: 0, localSession: 0, remoteSession: 0, mountedSession: 0, connectionFailure: 0, unknown: tabs.length })
    expect(report.unknownReasons).toEqual({ localCatalogMiss: 0, missingExecution: 0, other: 0,
      projectionWithoutCurrentReceipt: 3, projectionWithoutConfiguredHost: mixed ? 1 : 0 })
    expect(report).toHaveProperty('regions', tabs.map((tab, index) => ({ tabId: tab.id, regionId: tab.regions[0]!.regionId,
      projected: true, status: 'checking', outcome: 'unknown', action: 'checkOriginalSpace', cleanup: 'keep', unknownReason: index < 3 ? 'projectionWithoutCurrentReceipt' : 'projectionWithoutConfiguredHost' })))
    expect(calls.sort()).toEqual(['app inspect', 'settings hosts inspect --host=local', 'settings hosts ls', 'space state'])
  })

  const original = receipt('other', remote.runtimeId)
  it.each([
    { hosts: null, receipts: [original] },
    { hosts: null, receipts: [] },
    { hosts: {}, receipts: [] },
    { hosts: { hosts: [] }, receipts: undefined },
    { hosts: { hosts: [] }, receipts: [original, original] },
    { hosts: { hosts: [] }, receipts: [{ ...original, regions: [] }] },
    { hosts: { hosts: [] }, receipts: [{ ...original, workspaceId: 'conflict' }] },
    { hosts: { hosts: [remote, { ...remote, id: 'alias' }] }, receipts: [original] },
    { hosts: { hosts: [remote, { ...remote, id: 'alias' }] }, receipts: [] },
    { hosts: { hosts: [remote, { ...remote, runtimeId: 'different-core' }] }, receipts: [] }
  ])('keeps missing directories and ambiguous evidence separate from a missing current receipt %j', async ({ hosts, receipts }) => {
    const workbench = { tabs: [projection('other', remote.runtimeId)], sourceTabProjections: receipts }
    const { query, calls } = fixture({ 'settings hosts ls': hosts, 'app inspect': { observation: { workbench } } })
    const report = await reportBindings(query, { details: true })
    expect(report.unknownReasons).toMatchObject({ projectionWithoutConfiguredHost: 0, projectionWithoutCurrentReceipt: 0, other: 1 })
    expect(report).toHaveProperty('regions.0.unknownReason', 'other')
    expect(calls).toHaveLength(4)
  })

  it('does not substitute a local or unverified Runtime for a foreign address without a receipt', async () => {
    for (const [tab, owner] of [[projection('missing'), local], [projection('missing', 'elsewhere'), null]] as const) {
      const { query } = fixture({
        'app inspect': { observation: { workbench: { tabs: [tab], sourceTabProjections: [] } } },
        'settings hosts inspect --host=local': owner && { routeHostId: 'local', owner: { state: 'available', value: { runtimeId: owner } } }
      })
      expect((await reportBindings(query)).unknownReasons).toMatchObject({ projectionWithoutCurrentReceipt: 0, other: 1 })
    }
  })

  it('preserves direct Host evidence when the current receipt is absent', async () => {
    const workbench = { tabs: [projection('other', remote.runtimeId)], sourceTabProjections: [] }
    for (const connected of [true, false]) {
      const { query } = fixture({ 'app inspect': { observation: { workbench } },
        'settings hosts inspect --host=remote': connected
          ? { ...disconnected, owner: { state: 'available' }, remoteTransport: { state: 'connected' } } : disconnected })
      const report = await reportBindings(query, { details: true })
      expect(report.unknownReasons.projectionWithoutCurrentReceipt).toBe(0)
      expect(report).toHaveProperty('regions.0', expect.objectContaining(connected
        ? { outcome: 'unknown', unknownReason: 'other' } : { outcome: 'connectionFailure', hostId: remote.id }))
    }
  })

  it('counts occurrences separately from projections, deduplicates routes and follows exact catalog cursors', async () => {
    const { query, calls } = fixture()
    const result = await reportBindings(query)
    expect(result).toMatchObject({ total: 5, projections: 4, unavailable: [],
      counts: { retiredProjection: 1, localSession: 1, remoteSession: 0, mountedSession: 0, connectionFailure: 2, unknown: 1 },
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
    expect(report.counts).toEqual({ retiredProjection: 0, localSession: 0, remoteSession: 0, mountedSession: 0, connectionFailure: 2, unknown: 3 })
    expect(report.unavailable).toEqual(['agent-catalog'])
    expect(report.unknownReasons).toMatchObject({ localCatalogMiss: 0, other: 3 })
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
    const sourceTabProjections = [receipt('old', local), receipt('other', remote.runtimeId)]
    const { query } = fixture({ 'app inspect': { observation: { workbench: { tabs, sourceTabProjections } } } })
    expect((await reportBindings(query)).counts).toEqual({ retiredProjection: 0, localSession: 1, remoteSession: 0, mountedSession: 0, connectionFailure: 2, unknown: 2 })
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

  const observedRemote = (id: string) => {
    const tab = receipt(id, remote.runtimeId)
    return { ...tab, source: { ...tab.source, ownerInstanceId: 'owner' } }
  }
  it('separates a cold check from a current reader, never authorizing deletion or disclosing history', async () => {
    const ids = ['unconfirmed', 'no-run', 'verified', 'conflict']
    const tabs = ids.map(id => projection(id, remote.runtimeId))
    const sourceTabProjections = ids.slice(1).map(id => {
      const original = observedRemote(id)
      return { ...original, source: { ...original.source, revision: 1 } }
    })
    const checks = tabs.map((tab, i) => ({ tabId: tab.id, regionId: tab.regions[0]!.regionId,
      check: i === 1 ? 'creationUnknown' : 'matchedAtRestore' }))
    const desktop = { mountedChecks: [...checks, checks[3]] }
    const { query } = fixture({ 'app inspect': { observation: { workbench: { tabs, sourceTabProjections, desktop } } },
      'settings hosts ls': { hosts: [] } })
    const report = await reportBindings(query, { details: true })
    expect(report.counts).toMatchObject({ mountedSession: 0, unknown: 4 })
    expect(report.actions).toEqual({ checkOriginalSpace: 2, inspectOriginalCreation: 1, openOriginalSpaceForLiveCheck: 1 })
    expect(report).not.toHaveProperty('regions.0.restoreCheck')
    expect(report).toHaveProperty('regions.1.restoreCheck', 'creationUnknown')
    expect(report).toHaveProperty('regions.2', expect.objectContaining({ restoreCheck: 'matchedAtRestore', cleanup: 'keep' }))
    expect(report).not.toHaveProperty('regions.3.restoreCheck')
  })

  it('shows a failed Mesh opening without granting a position receipt or cleanup', async () => {
    const tab = projection('unavailable', remote.runtimeId)
    const desktop = { mountedChecks: [{ tabId: tab.id, regionId: tab.regions[0]!.regionId, check: 'sourceTimeout' }] }
    const { query } = fixture({ 'app inspect': { observation: { workbench: { tabs: [tab], sourceTabProjections: [], desktop } } },
      'settings hosts ls': { hosts: [] } })
    const report = await reportBindings(query, { details: true })
    expect(report).toHaveProperty('regions.0', expect.objectContaining({ restoreCheck: 'sourceTimeout', action: 'checkOriginalSpace', cleanup: 'keep' }))
    expect(report).not.toHaveProperty('regions.0.sourceReceipt')
  })

  it.each([
    ['priorRun', 'session', 'keepOriginalSession'],
    ['accessDenied', 'recovery', 'checkOriginalSpace'],
    ['lastMatched', 'device', 'reconnectOriginalHost']
  ])('recommends the action for %s without losing the independent Host failure', async (check, status, action) => {
    const tab = projection('one', remote.runtimeId), receipt = observedRemote('one')
    const workbench = { tabs: [tab], layouts: { display: { groups: [{ tabOrder: [tab.id] }] } },
      sourceTabProjections: [{ ...receipt, source: { ...receipt.source, revision: 4 } }],
      desktop: { mountedChecks: [{ tabId: tab.id, regionId: tab.regions[0]!.regionId, check }] } }
    const { query } = fixture({ 'app inspect': { observation: { workbench } } })
    const result = await reportBindings(query, { details: true })
    expect(result).toMatchObject({ counts: { connectionFailure: 1 }, actions: { [action]: 1 },
      regions: [{ inLayout: true, outcome: 'connectionFailure', sourceReceipt: 'position', restoreCheck: check, status, action, cleanup: 'keep' }] })
  })

  it('keeps independent Desktop receipts visible during a configured Host outage', async () => {
    const tabs = ['opening', 'seen', 'matched'].map(id => projection(id, remote.runtimeId))
    const sourceTabProjections = ['seen', 'matched'].map(id => {
      const original = observedRemote(id)
      return { ...original, source: { ...original.source, revision: 0 } }
    })
    const desktop = { mountedRunMatches: [tabs[0]!, tabs[2]!].map(tab => ({ tabId: tab.id, regionId: tab.regions[0]!.regionId })) }
    const { query, calls } = fixture({ 'app inspect': { observation: { workbench: { tabs, sourceTabProjections, desktop } } } })
    const report = await reportBindings(query, { details: true })
    expect(report.counts).toMatchObject({ connectionFailure: 3, mountedSession: 0 })
    expect(report).not.toHaveProperty('regions.0.sourceReceipt')
    expect(report).toHaveProperty('regions.1.sourceReceipt', 'position')
    expect(report).toHaveProperty('regions.2.sourceReceipt', 'mountedRun')
    expect(report).toHaveProperty('regions.2.status', 'session')
    expect(report).toHaveProperty('regions.2.action', 'keepOriginalSession')
    expect(report.review.counts).toMatchObject({ device: 2, session: 1 })
    expect(calls.sort()).toEqual(['app inspect', 'settings hosts inspect --host=local', 'settings hosts inspect --host=remote', 'settings hosts ls', 'space state'])
  })

  it('uses only current mounted receipts on unconfigured routes, without opening a reader or publishing Run details', async () => {
    const ids = Array.from({ length: 256 }, (_, i) => 'member-' + i)
    const tabs = ids.map(id => projection(id, remote.runtimeId))
    const receipts = ids.map(id => {
      const original = observedRemote(id)
      return { ...original, source: { ...original.source, revision: 42 } }
    })
    const matches = tabs.map(tab => ({ tabId: tab.id, regionId: tab.regions[0]!.regionId }))
    const first = receipts[0]!, pos = matches[0]!
    for (const [patch, positions, receipt] of [
      [[first], [pos], 'mountedRun'], [[first, first], [pos], undefined], [[], [pos], undefined],
      [[first], [], 'position'], [[first], [pos, pos], 'position'],
      [[first], [{ ...pos, tabId: 'different' }], 'position'], [[first], [{ ...pos, regionId: 'different' }], 'position'],
      [[{ ...first, source: { ...first.source, ownerInstanceId: '' } }], [pos], undefined],
      [[{ ...first, source: { ...first.source, revision: -1 } }], [pos], undefined],
      [[{ ...first, regions: [{ ...first.regions[0], sourceRegionId: 'wrong' }] }], [pos], undefined]
    ] as const) {
      const sourceTabProjections = [...patch, ...receipts.slice(1)]
      const desktop = { mountedRunMatches: [...positions, ...matches.slice(1)] }
      const { query, calls } = fixture({ 'app inspect': { observation: { workbench: { tabs, sourceTabProjections, desktop } } }, 'settings hosts ls': { hosts: [] } })
      const result = await reportBindings(query, { details: true })
      const matched = receipt === 'mountedRun'
      expect(result.counts).toMatchObject({ mountedSession: matched ? 256 : 255, unknown: matched ? 0 : 1 })
      expect(result).toHaveProperty('regions.1.sourceReceipt', 'mountedRun')
      if (receipt) expect(result).toHaveProperty('regions.0.sourceReceipt', receipt)
      else expect(result).not.toHaveProperty('regions.0.sourceReceipt')
      expect(result).not.toHaveProperty('regions.1.state')
      expect(result).not.toHaveProperty('regions.1.hostId')
      expect(calls.sort()).toEqual(['app inspect', 'settings hosts inspect --host=local', 'settings hosts ls', 'space state'])
    }
    const { query } = fixture({ 'app inspect': { observation: { workbench: { tabs, sourceTabProjections: receipts } } } })
    expect((await reportBindings(query)).counts).toMatchObject({ connectionFailure: 256, mountedSession: 0 })
  })

  const connected = { configuration: remote, routeHostId: remote.id, remoteTransport: { state: 'connected' },
    owner: { state: 'available', value: { runtimeId: remote.runtimeId, ownerInstanceId: 'owner' } } }
  const remoteRun = (id: string, state = 'exited') => ({ routeHostId: remote.id,
    session: { hostId: 'local', agentSessionId: id, run: { runId: id + '-run' } },
    run: { agentSessionId: id, runId: id + '-run', state } })
  const page = { sessions: [], unavailableSessions: [], errors: [], retired: [], nextCursor: null }

  it('matches remote projections to the original owner and routed catalog in one pass, independently of same-ID local Sessions', async () => {
    const ids = Array.from({ length: 256 }, (_, i) => i === 0 ? 'current' : 'view-' + i)
    const tabs = [projection('current'), ...ids.map(id => projection(id, remote.runtimeId))]
    const sourceTabProjections = ids.map(observedRemote)
    const { query, calls } = fixture({
      'app inspect': { observation: { workbench: { tabs, sourceTabProjections } } },
      'settings hosts inspect --host=remote': connected,
      'agent ls --limit 500': { ...page, sessions: [active], nextCursor: 'page' },
      'agent ls --limit 500 --cursor=page': { ...page, errors: [{ hostId: remote.id, agentSessionId: 'unrelated' }, { hostId: 'unrelated' }],
        sessions: ids.map((id, i) => remoteRun(id, i === 1 ? 'running' : i === 2 ? 'interrupted' : 'exited')) }
    })
    const result = await reportBindings(query, { details: true })
    expect(result.counts).toMatchObject({ remoteSession: 256, localSession: 1, unknown: 0, connectionFailure: 0 })
    expect(result.remoteStates).toEqual({ running: 1, exited: 254, interrupted: 1 })
    expect(result).toHaveProperty('regions.0', expect.objectContaining({ outcome: 'localSession', state: 'running' }))
    expect(result).toHaveProperty('regions.1', expect.objectContaining({ outcome: 'remoteSession', state: 'exited', hostId: remote.id }))
    expect(calls.filter(c => c.startsWith('agent '))).toEqual(['agent ls --limit 500', 'agent ls --limit 500 --cursor=page'])
    expect(calls.filter(c => c.includes('--host=remote'))).toHaveLength(1)
    expect(calls).toHaveLength(7)
  })

  const originalRemote = remoteRun('other')
  it.each([
    { sessions: [active] },
    { sessions: [{ ...originalRemote, routeHostId: 'unrelated' }] },
    { sessions: [{ ...originalRemote, session: { ...originalRemote.session, hostId: 'unrelated' } }] },
    { sessions: [{ ...originalRemote, run: { ...originalRemote.run, agentSessionId: 'wrong' } }] },
    { sessions: [{ ...originalRemote, run: { ...originalRemote.run, runId: 'previous' } }] },
    { sessions: [remoteRun('other', 'unknown')] },
    { sessions: [originalRemote, originalRemote] },
    { unavailableSessions: [{ routeHostId: remote.id, session: originalRemote.session }] },
    { sessions: [], unavailableSessions: [originalRemote] },
    { retired: [{ ...retired, routeHostId: remote.id, agentSessionId: 'other' }] },
    { errors: [{ hostId: remote.id, agentSessionId: null }] },
    { errors: [{ hostId: remote.id, agentSessionId: 'other' }] },
    { errors: undefined },
    { nextCursor: '' }
  ])('requires a unique confirmed visible remote Run and complete routed page %j', async patch => {
    const workbench = { tabs: [projection('other', remote.runtimeId)], sourceTabProjections: [observedRemote('other')] }
    const { query } = fixture({ 'app inspect': { observation: { workbench } },
      'settings hosts inspect --host=remote': connected,
      'agent ls --limit 500': { ...page, sessions: [originalRemote], ...patch }
    })
    const result = await reportBindings(query)
    expect(result.counts).toMatchObject({ remoteSession: 0, unknown: 1 })
    expect(result.unknownReasons.localCatalogMiss).toBe(0)
  })

  it.each([
    { configuration: { ...remote, runtimeId: 'other-core' } }, { routeHostId: 'elsewhere' },
    { owner: { state: 'available', value: { ...connected.owner.value, runtimeId: 'other-core' } } },
    { owner: { state: 'available', value: { ...connected.owner.value, ownerInstanceId: 'replacement' } } },
    { owner: { state: 'unavailable' } }, { remoteTransport: { state: 'disconnected' } }
  ])('does not attach an original projection to another owner or an unconfirmed route %j', async patch => {
    const workbench = { tabs: [projection('other', remote.runtimeId)], sourceTabProjections: [observedRemote('other')] }
    const { query } = fixture({ 'app inspect': { observation: { workbench } },
      'settings hosts inspect --host=remote': { ...connected, ...patch },
      'agent ls --limit 500': { ...page, sessions: [originalRemote] }
    })
    const result = await reportBindings(query)
    expect(result.counts.unknown).toBe(1)
  })

  it('does not substitute a connected Host and matching SID for a current projection receipt', async () => {
    for (const projections of [[], [receipt('other', remote.runtimeId)], [observedRemote('other'), observedRemote('other')]]) {
      const workbench = { tabs: [projection('other', remote.runtimeId)], sourceTabProjections: projections }
      const { query, calls } = fixture({ 'app inspect': { observation: { workbench } },
        'settings hosts inspect --host=remote': connected,
        'agent ls --limit 500': { ...page, sessions: [originalRemote] }
      })
      expect((await reportBindings(query)).counts.unknown).toBe(1)
      expect(calls.filter(c => c.startsWith('agent '))).toHaveLength(0)
    }
  })

  it('makes no follow-up queries on a confirmed workspace and never reports missing input as zero', async () => {
    const { query, calls } = fixture({ 'app inspect': { observation: { workbench: { tabs: [] } } } })
    expect((await reportBindings(query)).total).toBe(0)
    expect(calls).toEqual(['app inspect'])
    await expect(reportBindings(fixture({ 'app inspect': null }).query)).rejects.toThrow()
  })
})
