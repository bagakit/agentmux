import { describe, expect, it, vi } from 'vitest'
import { bindingDiagnostics, unconfirmedBindings } from '../scripts/package-binding-diagnostics.mjs'
import { unconfirmedRunRegions } from '../scripts/package-runtime-upgrade.mjs'
import { reportInstallTransaction } from '../scripts/package-macos.mjs'
import {
  originalSourceRegionProjectionId, originalSourceSessionId, originalSourceTabProjectionId, originalSourceWorkspaceId
} from '../src/renderer/src/lib/original-space-navigation'

const target = { reference: { runtimeId: 'original', spaceId: 'space "A"' }, zoneId: 'zone', workspaceId: '源目录' }
const raw = { tabId: 'tab:A', regionId: 'pane-1', agentSessionId: 'agent:1' }
const projection = { ...target.reference, zoneId: target.zoneId, workspaceId: target.workspaceId, ...raw }
const workspaceId = originalSourceWorkspaceId(target)
const tabId = originalSourceTabProjectionId(target, raw.tabId)
const regionId = originalSourceRegionProjectionId(target, raw.regionId)
const sessionId = originalSourceSessionId(target, raw.tabId, raw.regionId, raw.agentSessionId)
const agent = { kind: 'agent', regionId, workspaceId, sessionId, phase: 'attached', processState: null, control: null }
const projected = { id: tabId, workspaceId, regions: [agent] }
const local = { ...agent, regionId: 'ordinary', sessionId: 'saved-session', workspaceId: 'execution' }
const ordinary = { id: 'other-tab', workspaceId: 'display', regions: [local] }
const receipt = { tabId, workspaceId, source: { ...target.reference, zoneId: target.zoneId, workspaceId: target.workspaceId,
  tabId: raw.tabId, ownerInstanceId: 'owner', revision: 1 }, regions: [{ regionId, sourceRegionId: raw.regionId }] }

describe('binding diagnostics', () => {
  it('round trips the renderer address without upgrading a display identity to Run evidence', () => {
    const row = { tabId, regionId, workspaceId, kind: 'agent', sessionId, projection }
    const elsewhere = { ...target, reference: { ...target.reference, runtimeId: 'another-core' } }
    const sameName = { tabId: originalSourceTabProjectionId(elsewhere, raw.tabId), workspaceId: originalSourceWorkspaceId(elsewhere),
      source: { ...receipt.source, runtimeId: elsewhere.reference.runtimeId },
      regions: [{ regionId: originalSourceRegionProjectionId(elsewhere, raw.regionId), sourceRegionId: raw.regionId }] }
    for (const sourceTabProjections of [undefined, [], [sameName], [receipt]]) {
      const workbench = { tabs: [projected, ordinary], sourceTabProjections }
      expect(unconfirmedBindings(workbench)).toEqual([row, { tabId: ordinary.id, regionId: local.regionId,
        workspaceId: local.workspaceId, kind: 'agent', sessionId: local.sessionId }])
      expect(unconfirmedRunRegions(workbench)).toEqual([regionId, local.regionId])
    }
  })

  it.each([
    ['wrong workspace', { workspaceId: 'execution' }],
    ['wrong tab', { id: originalSourceTabProjectionId(target, 'another') }],
    ['wrong region', { regions: [{ ...agent, regionId: originalSourceRegionProjectionId(target, 'another') }] }],
    ['wrong zone', { id: originalSourceTabProjectionId({ ...target, zoneId: 'elsewhere' }, raw.tabId) }],
    ['wrong runtime', { regions: [{ ...agent, sessionId: sessionId.replace('original"', 'elsewhere"') }] }],
    ['wrong space', { regions: [{ ...agent, sessionId: sessionId.replace('space ', 'other ') }] }],
    ['conflicting control', { regions: [{ ...agent, control: { kind: 'agent', agentSessionId: 'other' } }] }],
    ['legacy workspace', { workspaceId: 'old', regions: [{ ...agent, workspaceId: 'old' }] }],
    ['noncanonical workspace', { workspaceId: workspaceId + ' ', regions: [{ ...agent, workspaceId: workspaceId + ' ' }] }],
    ['invalid agent ID', { regions: [{ ...agent, sessionId: originalSourceSessionId(target, raw.tabId, raw.regionId, 'x\0y') }] }],
    ['malformed JSON', { regions: [{ ...agent, sessionId: sessionId.slice(0, -1) }] }],
    ['noncanonical address', { regions: [{ ...agent, sessionId: sessionId.replace('[', '[ ') }] }],
    ['missing agent', { regions: [{ ...agent, sessionId: originalSourceSessionId(target, raw.tabId, raw.regionId, '') }] }],
    ['wrong shape', { regions: [{ ...agent, sessionId: sessionId.replace(']', ',0]') }] }],
    ['legacy SID', { regions: [{ ...agent, sessionId: 'legacy' }] }],
    ['not attached', { regions: [{ ...agent, phase: 'launching', processState: 'running' }] }],
    ['terminal', { regions: [{ ...agent, kind: 'terminal', processState: 'running' }] }]
  ] as const)('preserves the unresolved occurrence with %s', (_reason, patch) => {
    const tab = { ...projected, ...patch }
    const workbench = { tabs: [tab] }
    expect(unconfirmedRunRegions(workbench)).toEqual([tab.regions[0]!.regionId])
    const rows = unconfirmedBindings(workbench)
    expect(rows).toHaveLength(1)
    expect(rows[0]).not.toHaveProperty('projection')
  })

  it('retains every occurrence even if duplicate addresses or conflicting receipts prevent classification', () => {
    for (const tabs of [[projected, projected], [{ ...projected, regions: [agent, agent] }]]) {
      expect(unconfirmedRunRegions({ tabs })).toEqual([regionId, regionId])
      const report = bindingDiagnostics({ tabs })
      expect(report?.originalSpaceProjections).toEqual([])
      expect(report?.otherRegions).toHaveLength(2)
    }
    for (const sourceTabProjections of [[receipt, receipt], [{ ...receipt, regions: [] }], [{ ...receipt, source: { ...receipt.source, workspaceId: 'other' } }],
      [{ ...receipt, regions: [...receipt.regions, ...receipt.regions] }], [{ ...receipt, regions: [{ regionId, sourceRegionId: 'other' }] }]]) {
      const workbench = { tabs: [projected], sourceTabProjections }
      expect(unconfirmedBindings(workbench)[0]).not.toHaveProperty('projection')
      expect(unconfirmedRunRegions(workbench)).toEqual([regionId])
    }
  })

  it('preserves the Run safety predicate and ordering including ordinary terminals and unmatched Agent controls', () => {
    const workbench = { tabs: [ordinary, projected, { id: 'third', workspaceId: 'local', regions: [
      { ...local, regionId: 'launching', phase: 'launching', processState: 'running' },
      { ...local, regionId: 'raw', kind: 'terminal', processState: 'running' },
      { ...local, regionId: 'mismatch', control: { kind: 'agent', agentSessionId: 'unrelated' } },
      { ...local, regionId: 'wrong-kind', control: { kind: 'terminal' } },
      { ...local, regionId: 'confirmed', control: { kind: 'agent', agentSessionId: local.sessionId } },
      { ...local, regionId: 'done', kind: 'terminal', processState: 'exited' },
      { ...local, regionId: 'file', kind: 'file', processState: 'running' }
    ] }] }
    const expected = ['ordinary', regionId, 'launching', 'raw', 'mismatch', 'wrong-kind']
    expect(unconfirmedRunRegions(workbench)).toEqual(expected)
    expect(unconfirmedBindings(workbench).map((row: { regionId: string }) => row.regionId)).toEqual(expected)
    expect(bindingDiagnostics({ tabs: [] })).toBeUndefined()
  })

  it('publishes separate groups and a concise follow-up in the real installation receipt, preserving both outcomes', () => {
    const workbench = { tabs: [projected, ordinary] }
    const ui = { status: 'unknown', unconfirmedBindings: bindingDiagnostics(workbench) }
    const native = { status: 'committed' }
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    try {
      reportInstallTransaction({ intent: 'ui-only', ui, native })
      const [message, summary] = output.mock.calls.map(([line]) => String(line))
      const result = JSON.parse(message!.slice('install_transaction='.length))
      expect(result.ui.status).toBe('unknown')
      expect(result.native).toEqual(native)
      expect(result.ui.unconfirmedBindings.originalSpaceProjections).toEqual([expect.objectContaining({ projection })])
      expect(result.ui.unconfirmedBindings.otherRegions).toEqual([expect.objectContaining({ regionId: local.regionId })])
      expect(summary).toContain('Original Space projections 1, other Regions 1')
      expect(summary).toContain('pnpm package:mac:bindings')
      expect(summary).not.toContain(sessionId)
      expect(summary).not.toContain(regionId)
    } finally { output.mockRestore() }
  })
})

it('separates placed recovery, route failure and a current source from detached history without changing handoff', () => {
  const position = { tabId, regionId }
  const sample = (check?: string, mounted = false, attached = true) => ({
    tabs: [projected, ordinary], layouts: { a: { groups: [{ tabOrder: attached ? [tabId] : [] }] } },
    sourceTabProjections: check === 'sourceTimeout' ? [] : [receipt],
    desktop: { mountedChecks: check ? [{ ...position, check }] : [], mountedRunMatches: mounted ? [position] : [] }
  })
  const read = (...args: Parameters<typeof sample>) => bindingDiagnostics(sample(...args))!.review
  expect(read('sourceTimeout')).toMatchObject({ affected: 1, detached: 1, counts: { device: 1 } })
  expect(read('otherRun')).toMatchObject({ affected: 1, counts: { recovery: 1 } })
  expect(read('creationRetired', false, false)).toMatchObject({ detached: 2, affected: 0, counts: { history: 1 } })
  expect(read('lastMatched')).toMatchObject({ pending: 1, affected: 0, counts: { session: 0 } })
  expect(read('matchedAtRestore')).toMatchObject({ pending: 1, counts: { session: 0 } })
  expect(read(undefined, true)).toMatchObject({ pending: 0, affected: 0, counts: { session: 1 } })
  expect(read('otherRun', true)).toMatchObject({ counts: { session: 0 } })
  expect(unconfirmedRunRegions(sample(undefined, true))).toEqual([regionId, local.regionId])
})
