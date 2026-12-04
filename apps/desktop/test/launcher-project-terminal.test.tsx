// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createSpaceSessionsFixture } from '../../../packages/core/test/helpers/space-session-fixture'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { MeshSpaceConnections } from '../src/main/mesh-space-connections'
import { meshSpaceSourceId } from '../src/shared/mesh-space-source'
import { mintObjectId } from '@agentmux/core/object-id'
import { spaceMountTransport } from './helpers/space-mount-fixture'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import * as launcher from '../src/renderer/src/lib/launcher-state'
import { originalSourceWorkspaceId } from '../src/renderer/src/lib/original-space-navigation'
import { launcherProjectTools, openLauncherTerminal } from '../src/renderer/src/lib/launcher-project-tools'
import { LauncherSecondarySurfaces } from '../src/renderer/src/components/LauncherSecondarySurfaces'
import { ProjectTerminalView } from '../src/renderer/src/components/ProjectTerminalView'
import { warmTerminalPreview } from '../src/renderer/src/lib/warm-terminal-preview'
import type { AgentMuxRun } from '@agentmux/core'

vi.mock('../src/renderer/src/components/TerminalView', () => ({
  TerminalView: ({ session, sessionSource }: { session: { control: { runId: string } }; sessionSource?: unknown }) =>
    <div data-fixed-source={!!sessionSource}>{session.control.runId}</div>
}))

const cleanup: Array<() => unknown | Promise<unknown>> = []
const dom = composerDOM()
afterEach(async () => {
  await dom.render(<></>)
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
})

async function fixture() {
  const { b, reference } = await createSpaceSessionsFixture(cleanup)
  const zone = (await b.spatial.read())!.graph.zones[0]!
  const hostId = 'original-device'
  const target = { hostId, reference, zoneId: zone.zoneId, workspaceId: zone.workspaceId }
  const path = zone.directoryPath!
  const run = { kind: 'terminal', runId: mintObjectId(), workspacePath: path, state: 'running', agentSessionId: null,
    providerId: null, executorId: null, latestOutputBytes: 0, acceptedInputBytes: 0, cols: 80, rows: 24, nativeService: null, pid: 1, observedAt: 1 } as const satisfies AgentMuxRun
  const create = vi.spyOn(b.core, 'createTerminal').mockResolvedValue(run)
  vi.mocked(b.core.runtimeSubject).mockImplementation(async subject => {
    expect(subject).toEqual({ kind: 'terminal-run', runId: run.runId })
    return { kind: 'terminal', subjectId: run.runId, hostId: 'local', workspacePath: path, run }
  })
  const transport = spaceMountTransport(cleanup, [{ id: hostId, carrier: { forwardRpc: b.rpc.call.bind(b.rpc), subscribeRpc: b.rpc.subscribe.bind(b.rpc) } }], composerConfig)
  const intent = { ...target, workspacePath: path, operationId: mintObjectId(), tabId: mintObjectId(), regionId: mintObjectId() }
  return { target, intent, transport, create, run, b }
}

it('opens in an empty project, keeps the original admission across reconnect, and attaches an exact reader', async () => {
  const { intent, target, transport, create, run, b } = await fixture()
  const result = await transport.api.call('projectTerminal', intent)
  expect(create).toHaveBeenCalledWith({ workspacePath: intent.workspacePath, createOperationId: intent.operationId })
  expect(result).toEqual({ operationId: intent.operationId, runId: run.runId })
  await b.disconnect()
  await b.reconnect()
  expect(await transport.api.call('projectTerminal', intent)).toEqual(result)
  expect(create).toHaveBeenCalledOnce()
  const graph = (await b.spatial.read())!.graph
  expect(graph.tabs).toHaveLength(1)
  expect(graph.regions).toMatchObject([{ tabId: intent.tabId, regionId: intent.regionId, runId: run.runId,
    execution: { hostId: 'local', cwd: intent.workspacePath, runtimeId: intent.reference.runtimeId } }])
  const { hostId, ...location } = target
  const member = { hostId, target: { ...location, kind: 'terminal' as const, tabId: intent.tabId, regionId: intent.regionId, runId: run.runId } }
  await expect(transport.api.member({ hostId, target: { ...member.target, runId: 'other-run' } }, vi.fn())).rejects.toThrow()
  const surface = await transport.api.member(member, vi.fn())
  try {
    expect((await surface.call('read', {})).control).toMatchObject({ kind: 'terminal', runId: run.runId })
    await expect(surface.call('skills', {})).rejects.toThrow()
  } finally { await surface.dispose() }
  expect(b.inventory).not.toHaveBeenCalled()
  expect(b.runs).not.toHaveBeenCalled()
  expect(b.all).not.toHaveBeenCalled()
})

it('borrows one selected Mesh connection for creation and returns the reader when the view closes', async () => {
  const { intent, b, create, run } = await fixture()
  const hostId = meshSpaceSourceId({ runtimeId: intent.reference.runtimeId, domain: 'private-test', peerId: 'a'.repeat(64),
    serverId: 'private-project', daemonPublicKeyB64: Buffer.alloc(32).toString('base64') })
  const open = vi.fn(async () => {
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: b.server.path } })
    vi.spyOn(rpc, 'dispose')
    return rpc
  })
  const meshSpace = new MeshSpaceConnections(open)
  cleanup.push(() => meshSpace.dispose())
  const desktop = spaceMountTransport(cleanup, [], composerConfig)
  Object.assign(desktop.runtime, { meshSpace })
  const receipt = await desktop.api.call('projectTerminal', { ...intent, hostId })
  expect(receipt.runId).toBe(run.runId)
  expect(create).toHaveBeenCalledOnce()
  expect(open).toHaveBeenCalledOnce()
  const first = await open.mock.results[0]!.value
  await vi.waitFor(() => expect(first.dispose).toHaveBeenCalledOnce())
  const { reference, workspaceId, zoneId, tabId, regionId } = intent
  const surface = await desktop.api.member({ hostId, target: { kind: 'terminal', reference, workspaceId, zoneId,
    tabId, regionId, runId: run.runId } }, vi.fn())
  try {
    expect((await surface.call('read', {})).control).toMatchObject({ kind: 'terminal', runId: run.runId })
    expect(open).toHaveBeenCalledTimes(2)
  } finally { await surface.dispose() }
  const second = await open.mock.results[1]!.value
  await vi.waitFor(() => expect(second.dispose).toHaveBeenCalledOnce())
})

it('does not create a shell when the project directory changed under the same workspace ID', async () => {
  const { intent, transport, create } = await fixture()
  await expect(transport.api.call('projectTerminal', { ...intent, workspacePath: intent.workspacePath + '-other' })).rejects.toThrow()
  expect(create).not.toHaveBeenCalled()
})

it('preserves an unacknowledged Terminal through a directory mismatch and resumes only the same placement', async () => {
  const { intent, target, transport, create, b } = await fixture()
  vi.spyOn(launcher, 'checkpointLauncherState').mockResolvedValue()
  const rpc = vi.spyOn(api.spaceMounts, 'call').mockImplementation(transport.api.call)
  rpc.mockImplementationOnce(async (method, input) => {
    await transport.api.call(method, input)
    throw Error('Lost placement acknowledgement')
  })
  useAppStore.setState({ config: composerConfig, mountedSpaceInputs: {}, mountedSpaceObservations: {},
    tabs: {}, layouts: {}, workbenchSpaceSelection: null })
  launcher.useLauncherState.setState({ drafts: { pending: { browser: 'kept', note: 'unsaved' } } })
  const open = (path: string) => openLauncherTerminal('pending', target, path)
  await expect(open(intent.workspacePath)).rejects.toThrow('Lost placement')
  const saved = launcher.useLauncherState.getState().drafts.pending!.projectTerminal
  expect(saved?.operationId).toBeTruthy()
  await expect(open(intent.workspacePath + '-other')).rejects.toThrow('original project')
  expect(rpc).toHaveBeenCalledOnce()
  await open(intent.workspacePath)
  expect(rpc.mock.calls[1]).toEqual(['projectTerminal', saved])
  expect(create).toHaveBeenCalledOnce()
  expect((await b.spatial.read())!.graph.tabs).toHaveLength(1)
  expect(launcher.useLauncherState.getState().drafts.pending).toEqual({ browser: 'kept', note: 'unsaved', projectTerminal: undefined })
})

it('reads the saved operation before minting a request and never overwrites an unread Shell', async () => {
  const { target, intent, transport, create, run } = await fixture()
  const rpc = vi.spyOn(api.spaceMounts, 'call').mockImplementation(transport.api.call)
  vi.spyOn(launcher, 'checkpointLauncherState').mockResolvedValue()
  await transport.api.call('projectTerminal', intent)
  useAppStore.setState({ config: composerConfig, mountedSpaceInputs: {}, mountedSpaceObservations: {},
    tabs: {}, layouts: {}, workbenchSpaceSelection: null })
  launcher.useLauncherState.setState({ drafts: {} })
  vi.spyOn(launcher, 'initializeLauncherState')
    .mockRejectedValueOnce(Error('Unread Launcher'))
    .mockImplementationOnce(async () => {
      launcher.useLauncherState.setState({ drafts: { saved: { browser: '', note: '', projectTerminal: intent } } })
    })
  const open = () => openLauncherTerminal('saved', target, intent.workspacePath)
  await expect(open()).rejects.toThrow('Unread Launcher')
  expect(launcher.useLauncherState.getState().drafts.saved).toBeUndefined()
  expect(rpc).not.toHaveBeenCalled()
  await open()
  expect(rpc.mock.calls[0]).toEqual(['projectTerminal', intent])
  expect(create).toHaveBeenCalledOnce()
  expect(Object.values(useAppStore.getState().tabs).some(tab =>
    Object.values(tab.regions).some(region => region.kind === 'terminal' && region.source?.runId === run.runId))).toBe(true)
})

it('the projected Launcher opens the original shell without warming a local session or consuming the draft', async () => {
  const { intent, target, transport, create, run, b } = await fixture()
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(transport.api.call)
  vi.spyOn(api.spaceMounts, 'member').mockImplementation(transport.api.member)
  vi.spyOn(launcher, 'checkpointLauncherState').mockResolvedValue()
  const local = vi.fn()
  useAppStore.setState({ config: composerConfig, mountedSpaceInputs: {}, mountedSpaceObservations: {},
    tabs: {}, layouts: {}, workbenchSpaceSelection: null, promoteWarmTerminal: local, prewarmTerminal: local })
  const workspace = { id: originalSourceWorkspaceId(target), hostId: target.hostId, path: intent.workspacePath, name: 'Original project', kind: 'folder' as const }
  const tools = launcherProjectTools(workspace, composerConfig, true, { target, project: workspace, agentTarget: { hostId: 'different', runtimeId: 'different' } })
  launcher.useLauncherState.setState({ drafts: { launch: { browser: '', note: '', prompt: 'unsent' } } })
  const action = vi.fn(async (_kind, perform) => { await perform() })
  await dom.render(<LauncherSecondarySurfaces workspace={workspace} projectTools={tools} onRun={action}
    launcherRef={undefined} tabGroupId="group" launcherId="launch" visible busy={null}
    sections={{ terminal: 'expanded', agents: 'expanded', browser: 'collapsed', note: 'collapsed' }} onSectionChange={vi.fn()}
    warmPreview={warmTerminalPreview({ warmTerminal: null, warmKey: null, launcherId: 'launch' })} terminalThemeId={undefined} terminalFontSize={13} />)
  expect(create).not.toHaveBeenCalled()
  await act(async () => {
    dom.container.querySelector<HTMLButtonElement>('[aria-label="Open Terminal"]')!.click()
    await action.mock.results[0]!.value
  })
  expect(local).not.toHaveBeenCalled()
  expect(create).toHaveBeenCalledOnce()
  expect(launcher.useLauncherState.getState().drafts.launch?.prompt).toEqual('unsent')
  const projection = Object.values(useAppStore.getState().tabs).flatMap(tab => Object.values(tab.regions)).find(surface => surface.kind === 'terminal')
  expect(projection?.source?.runId).toBe(run.runId)
  await dom.render(<ProjectTerminalView source={projection!.source!} visible interactiveResize={false} />)
  await act(async () => { await vi.waitFor(() => expect(b.core.runtimeSubject).toHaveBeenCalled()) })
  expect(dom.container.querySelector('[data-fixed-source=true]')?.textContent).toBe(run.runId)
})
