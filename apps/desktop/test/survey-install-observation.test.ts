// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxControlServer, connectAgentMuxRpc, parseAgentMuxControlRequest, AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core'
import { parseAgentMuxCliInvocation } from '../../../packages/core/src/agentmux-cli-commands'
import { hydratePersistedTab } from '../src/renderer/src/lib/workbench-persistence'
import { browserRestoreInspectionParams } from '../scripts/package-runtime-upgrade.mjs'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { inspectDesktopClient } from '../src/main/client-observation'
import { DesktopControlIpcBridge } from '../src/main/control-ipc-bridge'
import { parseDesktopClientObservation, parseDesktopClientObservationForInstall } from '../src/shared/client-observation'
import { startWorkfaceFixture, protectedFacts, tabId, regionIdA, regionIdB } from './helpers/workface-control-fixture'

const initial = useAppStore.getState()
const browserRestoreOwner = vi.fn((_browserId: string) => ({ workspaceId: 'resource', profileId: 'profile', mode: 'normal' as const, digest: 'b'.repeat(64) }))
const renderer = { kind: 'bundled' as const, id: 'a'.repeat(64), identity: { shell: 'original-shell', ctxmux: 'original-native' } }
const identity = { schema: 'agentmux.package-identity.v1' as const, sourceCommit: 'original-source', sourceTree: 'original-tree', appVersion: '1', platform: process.platform, arch: process.arch }
let fixture: Awaited<ReturnType<typeof startWorkfaceFixture>>, bridge: DesktopControlIpcBridge, server: AgentMuxControlServer,
  rpc: Awaited<ReturnType<typeof connectAgentMuxRpc>>
beforeEach(async () => {
  useAppStore.setState(initial, true)
  browserRestoreOwner.mockClear()
  fixture = await startWorkfaceFixture()
  bridge = new DesktopControlIpcBridge({ isAvailable: () => true,
    sendRequest: input => { void useAppStore.getState().executeControl(input).then(result => bridge.accept({ requestId: input.requestId, ok: true, result })) },
    sendCancellation: () => { throw new Error('No observation cancellation expected') } })
  const socketPath = join(fixture.directory, 'survey-inspection.sock')
  server = new AgentMuxControlServer({ socketPath,
    execute: input => inspectDesktopClient(input, { pid: process.pid, package: identity, renderer: () => renderer,
      generation: () => 1, browserRestoreOwner, runtimes: () => [], execute: request => bridge.execute(request) }) })
  await server.start()
  rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
})
afterEach(async () => {
  await rpc?.dispose(); await server?.stop(); bridge?.dispose(); await fixture?.stop()
  if (fixture) await rm(fixture.directory, { recursive: true, force: true })
  useAppStore.setState(initial, true); vi.restoreAllMocks()
})
const inspect = async () => parseDesktopClientObservation((await rpc.call('app.inspect', {})).observation)

it('[survey-install-observation] public RPC through Main and Store reads the complete stored Survey without catalog filtering, writes or private bodies', async () => {
  const selection = { zoneId: 'retained-selected-zone', selection: [{ tabId, regionId: regionIdA }], active: { tabId, regionId: regionIdA } }
  const organization = { ungrouped: ['explicit-member-b'], groups: [{ groupId: 'retained-group', name: 'Original collection', collapsed: true, zoneIds: ['missing-original-zone', 'closed-original-slot', 'explicit-member-a'] }] }
  useAppStore.setState({ surveyCollectedZones: { 'explicit-member-b': true, 'explicit-member-a': true, 'missing-original-zone': true }, surveyOrganization: organization, surveyZoneSelection: selection,
    agentComposerDrafts: { original: 'PRIVATE UNSENT BODY' } })
  const state = useAppStore.getState(), before = protectedFacts(), changed = vi.fn(), unsubscribe = useAppStore.subscribe(changed)
  const flush = vi.spyOn(api.ui, 'requestStorageFlush'); flush.mockClear()
  try {
    const observation = await inspect()
    expect(observation.main).not.toHaveProperty('browserRestoreDigests')
    expect(observation.workbench.survey).toEqual({ collectedZoneIds: ['explicit-member-b', 'explicit-member-a', 'missing-original-zone'],
      pageReferences: [], pinnedReferences: [], organization, selection })
    expect(observation.workbench.survey!.organization.groups[0]!.zoneIds).toContain('closed-original-slot')
    expect(observation.workbench.survey!.selection!.zoneId).not.toBe(observation.workbench.activeWorkspaceId)
    expect(JSON.stringify(observation)).not.toContain('PRIVATE UNSENT BODY')
    expect(useAppStore.getState()).toBe(state); expect(protectedFacts()).toEqual(before)
    expect(changed).not.toHaveBeenCalled(); expect(flush).not.toHaveBeenCalled(); fixture.noLifecycle()
    const legacy = structuredClone(observation); delete legacy.workbench.survey
    expect(parseDesktopClientObservation(legacy).workbench.survey).toBeUndefined()
    expect(parseDesktopClientObservationForInstall(legacy).workbench.survey).toBeUndefined()
  } finally { unsubscribe() }
})

it('requests cold Browser evidence only for the observed normal page through CLI, RPC and Main', async () => {
  const query = join(fixture.directory, 'browser-mode.json')
  await writeFile(query, JSON.stringify({ browserRestore: true }))
  const cli = await parseAgentMuxCliInvocation(['app', 'inspect', '--input', query])
  expect(cli.command.method).toBe('app.inspect')
  const params = browserRestoreInspectionParams({ parseAgentMuxControlRequest, AGENTMUX_CONTROL_SCHEMA_VERSION })
  expect(params).toEqual({ browserRestore: true })
  expect(cli.params).toEqual(params)
  const observe = async () => parseDesktopClientObservationForInstall((await rpc.call('app.inspect', params)).observation)
  expect((await observe()).main).not.toHaveProperty('browserRestoreDigests')
  const original = useAppStore.getState().tabs[tabId]!
  const saved = { kind: 'browser' as const, regionId: regionIdA, workspaceId: 'resource', browserId: 'original',
    profileId: 'profile', url: 'https://example.invalid/current', title: 'Current' }
  const tab = hydratePersistedTab({ ...original, regions: { ...original.regions,
    [regionIdA]: saved, [regionIdB]: { ...saved, regionId: regionIdB, browserId: 'private', mode: 'private' } } })
  useAppStore.setState({ tabs: { ...useAppStore.getState().tabs, [tabId]: tab } })
  const before = protectedFacts()
  expect((await inspect()).main).not.toHaveProperty('browserRestoreDigests')
  expect(browserRestoreOwner).not.toHaveBeenCalled()
  const observation = await observe()
  expect(observation.main.browserRestoreDigests).toEqual({ original: 'b'.repeat(64) })
  expect(browserRestoreOwner.mock.calls).toEqual([['original']])
  browserRestoreOwner.mockReturnValueOnce({ workspaceId: 'resource', profileId: 'other', mode: 'normal', digest: 'c'.repeat(64) })
  expect((await observe()).main.browserRestoreDigests).toEqual({ original: null })
  expect(protectedFacts()).toEqual(before)
  fixture.noLifecycle()
})

it('refuses mixed or invalid cold Browser observations and keeps legacy readers strict', async () => {
  expect(browserRestoreInspectionParams({})).toEqual({})
  expect(browserRestoreInspectionParams({ parseAgentMuxControlRequest() {
    throw Object.assign(new Error('Unsupported field'), { code: 'INVALID_CONTROL_REQUEST' })
  } })).toEqual({})
  const query = join(fixture.directory, 'invalid-mode.json')
  for (const params of [{ browserRestore: false }, { browserRestore: 'true' },
    { browserRestore: true, conversation: { hostId: 'local', agentSessionId: 'original' } }]) {
    await expect(rpc.call('app.inspect', params as never)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
    await writeFile(query, JSON.stringify(params))
    await expect(parseAgentMuxCliInvocation(['app', 'inspect', '--input', query])).rejects.toMatchObject({ code: 'INVALID_CLI_ARGUMENT' })
  }
  const malformed = await inspect()
  malformed.main.browserRestoreDigests = { original: 'https://private.invalid/address' }
  expect(() => parseDesktopClientObservationForInstall(malformed)).toThrow()
  expect(browserRestoreOwner).not.toHaveBeenCalled()
})

it('[survey-install-observation] a real empty Store observation is distinct from an older absent field', async () => {
  useAppStore.setState({ surveyCollectedZones: {}, surveyOrganization: { ungrouped: [], groups: [] }, surveyZoneSelection: null })
  const observation = await inspect()
  expect(observation.workbench.survey).toEqual({ collectedZoneIds: [], pageReferences: [], pinnedReferences: [],
    organization: { ungrouped: [], groups: [] }, selection: null })
  const legacy = structuredClone(observation); delete legacy.workbench.survey
  expect(parseDesktopClientObservationForInstall(legacy).workbench).not.toHaveProperty('survey')
  fixture.noLifecycle()
})

it('[survey-install-observation] current shared codecs retain exact valid preferences and refuse malformed or duplicate facts', async () => {
  const observation = await inspect()
  for (const survey of [null, { ...observation.workbench.survey, collectedZoneIds: ['same', 'same'] },
    { ...observation.workbench.survey, organization: { ungrouped: [], groups: [{ groupId: 'g', name: 'Name', collapsed: 'yes', zoneIds: [] }] } },
    { ...observation.workbench.survey, selection: { zoneId: 'z', selection: [], active: { tabId: 't', regionId: 3 } } },
    { ...observation.workbench.survey, extra: 'not a stored fact' }]) {
    const malformed = { ...observation, workbench: { ...observation.workbench, survey } }
    expect(() => parseDesktopClientObservation(malformed)).toThrow()
    expect(() => parseDesktopClientObservationForInstall(malformed)).toThrow()
  }
  fixture.noLifecycle()
})
