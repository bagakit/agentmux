// @vitest-environment happy-dom
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { projectPersistedWorkbench } from '../src/renderer/src/lib/workbench-persistence'
import { afterEach, expect, it } from 'vitest'
import { createWorkbenchViewLayout, createWorkspaceLayout } from '@agentmux/layout'
import { spaceSessionMemberKey } from '@agentmux/core/space-sessions'
import { readSpaceSnapshot } from '../../../packages/core/src/space-authority-stream'
import { resolveSpaceMemberIdentity } from '../../../packages/core/src/space-member-owner'
import { sourceFolderFixture } from '../../../packages/core/test/helpers/space-folder-directory-fixture'
import { spaceMountKey } from '../src/shared/space-mount'
import { ordinaryAgentSpaceMember, restorePersistedUiState, useAppStore } from '../src/renderer/src/store'
import { mainRegionReference, resolveDesktopSpaceSelection, workbenchSelectionCatalog, workbenchObjectLayout } from '../src/renderer/src/lib/desktop-focus-navigation'
import { originalSourceEntryForSelection, originalSourceMember, originalSpaceWorkspace } from '../src/renderer/src/lib/original-space-navigation'
import { ordinaryMemberObservation } from '../src/renderer/src/lib/ordinary-space-member'
import type { MountedSessionFact } from '../src/renderer/src/lib/space-mount-sessions'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

const agentSessionId = 'same-session', tabId = 'original-tab', regionId = 'original-region'
async function source() {
  const f = await sourceFolderFixture(cleanup)
  const directory = await f.rpc.call('space.folder.inspect', { runtimeId: f.source.runtimeId, path: f.directory })
  const saved = await f.rpc.call('space.folder.register', { runtimeId: f.source.runtimeId, directory: directory.resource! })
  const { reference, workspaceId, zoneId } = saved
  const target = { hostId: 'source-carrier', reference, workspaceId, zoneId }
  const key = spaceMountKey(reference)
  const before = (await f.spatial.read())!, graph = structuredClone(before.graph)
  graph.tabs.push({ tabId, workspaceId, zoneId, name: null, regionIds: [regionId] })
  graph.regions.push({ tabId, regionId, kind: 'agent', agentSessionId, runId: 'original-run', execution: { hostId: 'local', cwd: f.directory } })
  graph.layouts[workspaceId] = createWorkspaceLayout('group', [tabId])
  graph.tabLayouts[tabId] = createWorkbenchViewLayout(regionId)
  graph.resources['tab:' + tabId] = {}
  graph.resources['region:' + regionId] = {}
  await f.spatial.commit({ graph, expectedRevision: before.revision })
  const snapshot = await readSpaceSnapshot(f.rpc, reference)
  const savedState = useAppStore.getState()
  cleanup.push(() => useAppStore.setState(savedState, true))
  useAppStore.setState({ config: composerConfig, sessions: [composerSession(agentSessionId)], mountedSpaceObservations: {},
    mountedSpaceInputs: { [key]: { target, drafts: { original: 'unsent' } } }, workbenchSpaceSelection: null, tabs: {}, layouts: {} })
  const resource = { id: workspaceId, kind: 'folder' as const, path: f.directory, hostId: 'local', name: 'Source' }
  savedState.openOriginalSpaceLocation({ target, resource })
  savedState.observeSpaceMount(target, { snapshot, reading: false })
  const current = useAppStore.getState(), choice = current.workbenchSpaceSelection!
  const address = mainRegionReference(choice)!
  const surface = current.tabs[address.tabId]!.regions[address.regionId]!
  if (surface.kind !== 'agent') throw Error('Expected the original Agent projection')
  const member = { tabId: address.tabId, regionId: address.regionId, sessionId: surface.sessionId }
  return { ...f, key, snapshot, target, choice, address, member, current }
}

it('keeps the Source parent across Focus, local Tab and Group activation and restores tools from an incomplete choice', async () => {
  const { current, choice, address, target } = await source()
  const parent = { sourceRuntimeId: target.reference.runtimeId, spaceId: target.reference.spaceId, zoneId: target.zoneId }
  expect(choice).toMatchObject(parent)
  const catalog = workbenchSelectionCatalog(current)
  const request = { ...address, spaceId: target.reference.spaceId, zoneId: target.zoneId }
  expect(resolveDesktopSpaceSelection(current, catalog, request)).toEqual(choice)
  expect(() => resolveDesktopSpaceSelection(current, catalog, { ...request, zoneId: 'different-zone' })).toThrow()
  useAppStore.setState({ mainSurface: 'agents', workbenchSpaceSelection: null })
  expect(current.selectMainRegion(address)).toBe(true)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(choice)
  current.activateTab(choice.workspaceId, address.groupId, address.tabId, 'local')
  current.focusTabGroup(choice.workspaceId, address.groupId)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(choice)
  expect(workbenchObjectLayout(useAppStore.getState(), choice.workspaceId)).toMatchObject({ confirmed: true, layout: current.layouts[choice.workspaceId] })

  const { sourceRuntimeId: _, ...rest } = choice
  const damaged = { ...rest, spaceId: null, zoneId: null }
  const ui = restorePersistedUiState(composerConfig, { ...current, workbenchSpaceSelection: damaged }, null)
  expect(ui.activeWorkspaceId).toBe(choice.workspaceId)
  expect(ui.workbenchSpaceSelection).toEqual(choice)
  const state = { ...ui, config: composerConfig }
  expect(originalSourceEntryForSelection(state)?.target).toEqual(target)
  expect(originalSpaceWorkspace(state, ui.activeWorkspaceId)).toMatchObject({ id: choice.workspaceId, hostId: target.hostId })
  expect(state.mountedSpaceInputs).toBe(current.mountedSpaceInputs)
})

it('uses only the original Source for a pre-admission member, including when another local Session has the same SID', async () => {
  const { current, member, spatial, target, key, snapshot } = await source()
  const result = ordinaryAgentSpaceMember(member)
  expect(result.kind).toBe('foreign')
  if (result.kind !== 'foreign') return
  expect(result.member).toEqual({ hostId: target.hostId, target: { reference: target.reference, regionId,
    agentSessionId, runtimeId: target.reference.runtimeId, expectedRun: { runId: 'original-run' } } })
  expect(await resolveSpaceMemberIdentity(spatial, result.member.target)).toMatchObject({ kind: 'execution', tabId,
    execution: { hostId: 'local', runtimeId: target.reference.runtimeId } })
  const changed = structuredClone(current.tabs)
  changed[member.tabId]!.source!.reference.runtimeId = 'another-runtime'
  expect(originalSourceMember({ ...current, tabs: changed }, member)?.kind).toBe('unconfirmed')
  for (const execution of [null, { hostId: 'foreign', cwd: 'unchanged', runtimeId: 'another-runtime' },
    { hostId: 'local', cwd: 'unchanged', runtimeId: 'another-runtime' }]) {
    const other = structuredClone(snapshot)
    other.scope.regions[0]!.execution = execution
    expect(originalSourceMember({ ...current, mountedSpaceObservations: { [key]: { snapshot: other, reading: false } } }, member)?.kind).toBe('unconfirmed')
  }
  expect(originalSourceMember({ ...current, mountedSpaceObservations: {} }, member)?.kind).toBe('unconfirmed')
  expect(useAppStore.getState().mountedSpaceInputs).toEqual({ [key]: expect.objectContaining({ drafts: { original: 'unsent' } }) })
})

it('reads only the original Source-local metadata key even with unrelated members and a same-SID peer', async () => {
  const { member, snapshot } = await source()
  const occurrence = ordinaryAgentSpaceMember(member)
  if (occurrence.kind !== 'foreign') throw Error('Expected the original Source member')
  const current: MountedSessionFact = { member: occurrence.metadataMember, state: { status: 'pending' } }
  const peer: MountedSessionFact = { member: { ...current.member, runtimeId: 'another-runtime' }, state: { status: 'pending' } }
  const others = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => {
    const value = { ...current, member: { ...current.member, agentSessionId: 'other-' + i } }
    return [spaceSessionMemberKey(value.member), value]
  }))
  let reads = 0
  const members = new Proxy({ ...others, [spaceSessionMemberKey(current.member)]: current, [spaceSessionMemberKey(peer.member)]: peer }, {
    get(object, key, receiver) { reads++; return Reflect.get(object, key, receiver) }
  })
  const observation = { members, lastConfirmed: { [spaceSessionMemberKey(peer.member)]: peer }, reading: false }
  const result = ordinaryMemberObservation(occurrence, snapshot, observation)
  expect(result.current).toBe(current)
  expect(result.last).toBeUndefined()
  expect(reads).toBe(1)
})

it('reads only the selected mount with many unrelated private inputs and rejects a conflicting Runtime pin', async () => {
  const { current, target, choice } = await source()
  let reads = 0
  const unrelated = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => ['opaque-' + i, { draft: 'private' }]))
  const mountedSpaceInputs = new Proxy({ ...unrelated, ...current.mountedSpaceInputs as object }, {
    get(object, key, receiver) { reads++; return Reflect.get(object, key, receiver) }
  })
  const state = { ...current, mountedSpaceInputs }
  expect(originalSourceEntryForSelection(state)?.target).toEqual(target)
  expect(originalSourceEntryForSelection({ ...state, workbenchSpaceSelection: { ...choice, sourceRuntimeId: 'another-runtime' } })).toBeUndefined()
  expect(reads).toBeLessThan(10)
})

it('reopens the original durable projection, drafts and Source member after a process restart with an empty Session list', async () => {
  const { current, choice, root, spatial, target } = await source()
  const { sourceRuntimeId: _, ...rest } = choice
  const state = join(root, 'projection.json'), launcher = join(root, 'reopen.cjs')
  await writeFile(state, JSON.stringify({ config: current.config, mountedSpaceInputs: current.mountedSpaceInputs,
    workbenchSpaceSelection: { ...rest, spaceId: null, zoneId: null }, restoredWorkbench: projectPersistedWorkbench(current),
    spatialPath: spatial.path, runtimeId: target.reference.runtimeId }))
  const require = createRequire(import.meta.url)
  const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
  await build({ entryPoints: [join(import.meta.dirname, 'fixtures/original-source-reopen.ts')], bundle: true, platform: 'node',
    outfile: launcher, format: 'cjs', logLevel: 'error', define: { __AGENTMUX_WEB_PREVIEW__: 'true',
      'import.meta.url': JSON.stringify(pathToFileURL(join(import.meta.dirname, '../../../packages/core/src/spatial-state.ts')).href) } })
  const result = spawnSync(process.execPath, [launcher, state], {
    cwd: root, env: { ...process.env, AGENTMUX_STATE_DIRECTORY: root }, encoding: 'utf8', timeout: 15_000
  })
  expect(result.status, result.stderr).toBe(0)
  const restored = JSON.parse(result.stdout)
  expect(restored.pid).not.toBe(process.pid)
  expect(restored).toMatchObject({ choice, workspace: choice.workspaceId, layout: current.layouts[choice.workspaceId],
    identity: { kind: 'execution', tabId, execution: { hostId: 'local', runtimeId: target.reference.runtimeId } },
    drafts: { original: 'unsent' } })
}, 30_000)
