// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { access, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import type { MeshNetworkConfiguration, MeshNetworkSettings, MeshNetworkInspection } from '@agentmux/core/mesh-network'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { MeshNetworkSettings as Editor } from '../src/renderer/src/components/settings/MeshNetworkSettings'
import { meshDomainSettingsField } from '../src/renderer/src/components/SettingsNavigation'
import { meshDraftForRuntime, meshDraftKey, meshForm, restoredMeshDrafts } from '../src/renderer/src/lib/mesh-settings-draft'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { createClientUiRoot } from './helpers/client-ui-render'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { providerCatalogReader, historySourcesReader } from './helpers/startup-observation-api-fixture'

const phase = process.env.MESH_EDIT_PHASE, runtimeId = 'original-mesh-edit-runtime'
const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms))
const submittedNetwork = 'submitted-original-mesh'
const lateNetwork = 'later-network  ', latePeers = 'amux-mesh:unfinished-peer-code  \n  '
const lateOffer = '{"offer":{"serverId":"original-publisher","daemonPublicKeyB64":  '
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const configuration: MeshNetworkConfiguration = { role: 'disabled', networkId: 'original-network', members: [], peers: [], advertisedIngress: [], publishers: [], endpointAccess: { allowedClientKeys: [] } }
const settings: MeshNetworkSettings = { owner: { runtimeId, ownerInstanceId: 'original-controlled-Core' }, identity: null, revision: 'original-revision', configuration, operation: null }
const observation: MeshNetworkInspection = { owner: settings.owner, identity: null, source: 'none', activeRevision: null, desiredRevision: null,
  apply: { state: 'disabled' }, gateway: { state: 'disabled' }, network: null, endpoint: { state: 'not-provided' }, observedAt: 1, coverage: { configuredOrigins: 0, observedOrigins: 0, complete: true } }

type Call = { method: string; input: unknown }
if (!phase) it('a scoped Mesh network keeps its selected separate Runtime', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const separateRuntimeId = 'separate-mesh-runtime'
  const domain = 'separate-network'
  const owner = { runtimeId: separateRuntimeId, ownerInstanceId: 'separate-process' }
  const before = useAppStore.getState().meshGatewayRuntimeId
  useAppStore.setState({ meshGatewayRuntimeId: separateRuntimeId })
  const call = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, input, options) => {
    expect(options?.separateRuntimeId).toBe(separateRuntimeId)
    if (method === 'mesh.networks') return { owner, networks: [{ domain, role: 'disabled', mode: 'manual', apply: { state: 'disabled' } }] } as never
    expect(input).toMatchObject({ domain })
    if (method === 'settings.mesh.inspect') return { ...settings, owner, domain, configuration: { ...configuration, networkId: domain } } as never
    if (method === 'mesh.inspect') return { ...observation, owner, domain } as never
    throw Error('Unexpected Mesh request ' + method)
  })
  const container = document.createElement('div'); document.body.append(container)
  const root = createClientUiRoot(container)
  try {
    await act(async () => root.render(<Editor active operatorRequest={{ section: 'network-node', field: meshDomainSettingsField(domain, separateRuntimeId) }} />))
    await vi.waitFor(() => expect(container.querySelector<HTMLInputElement>('[aria-label="Mesh network"]')?.value).toBe(domain))
    const sent = call.mock.calls.length
    await act(async () => useAppStore.setState({ meshGatewayRuntimeId: 'replacement-runtime' }))
    expect(container.textContent).toContain('The separate Mesh identity is unavailable.')
    expect(call.mock.calls).toHaveLength(sent)
  } finally {
    await act(async () => root.unmount())
    container.remove(); call.mockRestore(); useAppStore.setState({ meshGatewayRuntimeId: before }); vi.unstubAllGlobals()
  }
})

if (!phase) it('scoped Mesh invitation reads and joins only the invited domain', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const domain = 'new-signed-network', other = configuration.networkId
  const entry = { endpoint: 'relay.example:8443', useTls: true }
  const invitation = { networkId: domain, entry, authorityPublicKey: 'test-authority-key', entryPeerId: 'test-relay-peer' }
  const fresh = { ...settings, domain, revision: 'new-signed-revision', configuration: { ...configuration, networkId: domain } }
  const calls: Call[] = []
  let joining: { input: unknown; expectedOwner: unknown } | undefined
  const rpc = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, input, options) => {
    calls.push({ method, input })
    if (method === 'mesh.networks') return { owner: settings.owner, originalDomain: other,
      networks: [{ domain: other, role: 'gateway', mode: 'manual', apply: { state: 'active' } }] } as never
    expect(input).toMatchObject({ domain })
    if (method === 'settings.mesh.inspect') return fresh as never
    if (method === 'mesh.inspect') return { ...observation, domain } as never
    if (method === 'mesh.group.inspect') return { owner: settings.owner, domain, identity: null, group: null } as never
    if (method === 'mesh.group.join') {
      joining = { input, expectedOwner: options?.expectedOwner }
      return { owner: settings.owner, domain, configuration: 'unchanged', receipt: { state: 'pending' } } as never
    }
    throw Error('Unexpected Mesh request ' + method)
  })
  const container = document.createElement('div'); document.body.append(container)
  const root = createClientUiRoot(container)
  const button = (label: string) => [...container.querySelectorAll('button')].find(element => element.textContent?.trim() === label)
  try {
    await act(async () => root.render(<Editor active addNetwork />))
    const input = container.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, JSON.stringify(invitation))
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(calls).toHaveLength(0)
    await act(async () => button('Review network')!.click())
    await vi.waitFor(() => expect(button('Join group')).toBeDefined())
    expect(calls.some(({ method }) => method === 'mesh.group.join')).toBe(false)
    await act(async () => button('Join group')!.click())
    expect(joining).toMatchObject({ expectedOwner: settings.owner, input: {
      domain, expectedRevision: fresh.revision, configuration: { ...fresh.configuration, role: 'participant' },
      invitation: { entry, authorityPublicKey: invitation.authorityPublicKey, entryPeerId: invitation.entryPeerId },
    } })
    expect(calls.some(({ method }) => method === 'settings.mesh.configure')).toBe(false)
  } finally {
    await act(async () => root.unmount())
    container.remove(); rpc.mockRestore(); vi.unstubAllGlobals()
  }
})

if (!phase) it('scoped Mesh editors retain the original pending save and isolated draft inputs', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const domainA = configuration.networkId, domainB = 'second-network'
  const configurationB = { ...configuration, networkId: domainB }
  const settingsB = { ...settings, domain: domainB, revision: 'second-revision', configuration: configurationB }
  const original = {
    baseline: settings, form: { ...meshForm(configuration), peers: 'original unsubmitted text' },
    pending: { operationId: 'original-save', expectedRevision: settings.revision, submitted: configuration,
      submittedForm: meshForm(configuration), phase: 'in-flight' as const }
  }
  const second = {
    baseline: settingsB, form: { ...meshForm(configurationB), peers: 'second unsubmitted text' },
    pending: { operationId: 'second-save', expectedRevision: settingsB.revision, submitted: configurationB,
      submittedForm: meshForm(configurationB), phase: 'in-flight' as const }
  }
  const before = useAppStore.getState().meshSettingsDrafts
  const retained = restoredMeshDrafts({ [runtimeId]: original, [meshDraftKey(runtimeId, domainB)]: second })
  useAppStore.setState({ meshSettingsDrafts: retained })
  const reads: Array<{ domain?: string | undefined; operationId?: string | undefined }> = []
  const rpc = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, input) => {
    if (method === 'mesh.networks') return { owner: settings.owner, originalDomain: domainA,
      networks: [domainA, domainB].map(domain => ({ domain, role: 'disabled', mode: 'manual', apply: { state: 'disabled' } })) } as never
    const { domain, operationId } = input as (typeof reads)[number]
    if (method === 'settings.mesh.inspect') {
      reads.push({ domain, operationId })
      return (domain === domainB ? settingsB : { ...settings, domain: domainA }) as never
    }
    if (method === 'mesh.inspect') return { ...observation, domain } as never
    throw Error('Unexpected Mesh request ' + method)
  })
  const container = document.createElement('div'); document.body.append(container)
  const root = createClientUiRoot(container)
  const show = (domain: string) => act(async () => root.render(<Editor active operatorRequest={{ section: 'network-node', field: meshDomainSettingsField(domain) }} />))
  const editedPeers = () => container.querySelector<HTMLTextAreaElement>('[aria-label="Mesh peer codes"]')?.value
  try {
    await show(domainA)
    await vi.waitFor(() => expect(editedPeers()).toBe(original.form.peers))
    await vi.waitFor(() => expect(reads).toContainEqual({ domain: domainA, operationId: original.pending.operationId }))
    await show(domainB)
    await vi.waitFor(() => expect(editedPeers()).toBe(second.form.peers))
    await vi.waitFor(() => expect(reads).toContainEqual({ domain: domainB, operationId: second.pending.operationId }))
    expect(meshDraftForRuntime(useAppStore.getState().meshSettingsDrafts, runtimeId)?.pending).toEqual({ ...original.pending, phase: 'unknown' })
    expect(meshDraftForRuntime(useAppStore.getState().meshSettingsDrafts, runtimeId, domainB)?.pending).toEqual({ ...second.pending, phase: 'unknown' })
    expect(rpc.mock.calls.some(([method]) => method === 'settings.mesh.configure')).toBe(false)
  } finally {
    await act(async () => root.unmount())
    container.remove(); rpc.mockRestore(); useAppStore.setState({ meshSettingsDrafts: before }); vi.unstubAllGlobals()
  }
})

if (phase) it('Mesh settings restart phase uses the original native user document', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const directory = process.env.MESH_EDIT_ROOT!, user = new WorkbenchUserStateStore(join(directory, 'workbench-user-state.json'))
  await writeFile(join(directory, phase + '-process.json'), JSON.stringify({ pid: process.pid }))
  const spatial = new AgentMuxSpatialStateStore(join(directory, 'spatial.json')), calls: Call[] = []
  const config = { ...composerConfig, workspaces: [{ id: 'workspace', kind: 'folder' as const, hostId: 'local', name: 'Original workspace', path: directory }] }
  const session = { ...composerSession('original-mesh-editor-agent'), workspacePath: directory }
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => user.read())
  vi.spyOn(api.ui, 'importWorkbenchState').mockImplementation(value => user.importIfAbsent(value))
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(value => user.write(value))
  vi.spyOn(api.ui, 'requestStorageFlush').mockImplementation(async () => { await user.read() })
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [session], timelines: {}, recoveryCandidates: [] })
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue(session)
  const stop = vi.spyOn(api.sessions, 'stop').mockResolvedValue(undefined)
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.spatial, 'read').mockImplementation(() => spatial.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(value => spatial.commit(value))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => spatial.subscribe(listener))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(values => spatial.retainDisplayLabels(values))
  // This is a controlled Core protocol boundary. Actual Core/Host/Native and
  // ciphertext routing are proved separately; this case owns native user-data custody.
  vi.spyOn(api.mesh, 'call').mockImplementation(async (method, input, options) => {
    calls.push({ method, input: structuredClone(input) })
    if (method === 'settings.mesh.configure') {
      expect(phase).toBe('write'); expect(options?.expectedOwner).toEqual(settings.owner)
      return await new Promise<never>(() => {})
    }
    if (method === 'settings.mesh.inspect') return structuredClone(settings) as never // op:null is unknown, never a not-applied receipt.
    if (method === 'mesh.inspect') return structuredClone(observation) as never
    throw Error('This test never selects another endpoint')
  })
  const dispose = await useAppStore.getState().initialize()
  const container = document.createElement('div'); document.body.append(container)
  const root = createClientUiRoot(container)
  await act(async () => root.render(<Editor active />))
  await vi.waitFor(() => expect(container.querySelector('[aria-label="Mesh network"]'), container.textContent ?? '').not.toBeNull())
  const input = async (label: string, value: string) => act(async () => {
    const element = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!
    const prototype = element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true }))
  })
  if (phase === 'write') {
    await input('Mesh network', submittedNetwork)
    await act(async () => container.querySelector<HTMLButtonElement>('[data-settings-save-bar] button')!.click())
    await vi.waitFor(() => expect(calls.filter(call => call.method === 'settings.mesh.configure')).toHaveLength(1))
    const pending = meshDraftForRuntime(useAppStore.getState().meshSettingsDrafts, runtimeId)!.pending!
    expect(pending).toMatchObject({ phase: 'in-flight', expectedRevision: settings.revision, submitted: { networkId: submittedNetwork }, submittedForm: { networkId: submittedNetwork } })
    expect(pending.operationId).toBeTruthy()
    await input('Mesh network', lateNetwork); await input('Mesh peer codes', latePeers); await input('Original Mesh endpoint offer', lateOffer)
    let acknowledgedRaw = ''
    // Passive observation only: no test checkpoint, exit hook, or forced flush.
    // The actual bounded native writer must acknowledge the exact late edit bytes.
    await vi.waitFor(async () => {
      acknowledgedRaw = (await user.read())!
      const doc = JSON.parse(acknowledgedRaw), saved = meshDraftForRuntime(doc.state.meshSettingsDrafts, runtimeId)
      expect(saved?.form).toMatchObject({ networkId: lateNetwork, peers: latePeers })
      expect(saved?.linkInput).toBe(lateOffer); expect(saved?.pending).toEqual(pending)
      const observation = user.observe()
      expect(observation.contentDigest).toMatch(/^[0-9a-f]{64}$/u)
      expect(observation.lastConfirmedWrite).toMatchObject({ diskDurability: 'confirmed', contentDigest: observation.contentDigest })
    }, { timeout: 5000, interval: 40 })
    expect(stop).not.toHaveBeenCalled()
    await writeFile(join(directory, 'writer-ready.json'), JSON.stringify({ pid: process.pid, runtimeId, operationId: pending.operationId, pending,
      late: { networkId: lateNetwork, peers: latePeers, offer: lateOffer }, calls, documentSHA256: hash(acknowledgedRaw), writer: user.observe(), originalSession: session }))
    await new Promise(() => {}) // Parent SIGKILLs this precise writer, without cleanup or exit flush.
  } else {
    const before = JSON.parse(await readFile(join(directory, 'writer-ready.json'), 'utf8'))
    expect(process.pid).not.toBe(before.pid)
    await vi.waitFor(() => expect(container.querySelector<HTMLInputElement>('[aria-label="Mesh network"]')?.value).toBe(lateNetwork))
    expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Mesh peer codes"]')!.value).toBe(latePeers)
    expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Original Mesh endpoint offer"]')!.value).toBe(lateOffer)
    await vi.waitFor(() => expect(calls.some(call => call.method === 'settings.mesh.inspect' && (call.input as { operationId?: string }).operationId === before.operationId)).toBe(true))
    const restored = meshDraftForRuntime(useAppStore.getState().meshSettingsDrafts, runtimeId)!
    expect(restored.pending).toEqual({ ...before.pending, phase: 'unknown' })
    expect(restored.form).toMatchObject({ networkId: lateNetwork, peers: latePeers }); expect(restored.linkInput).toBe(lateOffer)
    expect(calls.filter(call => call.method === 'settings.mesh.configure')).toHaveLength(0)
    expect(useAppStore.getState().sessions.find(item => item.id === session.id)).toMatchObject({ processState: 'running', control: before.originalSession.control })
    expect(stop).not.toHaveBeenCalled(); expect(container.textContent).toContain('original save is not recorded')
    await writeFile(join(directory, 'reader-result.json'), JSON.stringify({ pid: process.pid, originalOperationId: before.operationId, calls, draft: restored,
      nativeDocumentPath: user.path, originalSession: useAppStore.getState().sessions.find(item => item.id === session.id), noConfigureReplay: true, noStop: true }))
    await act(async () => root.unmount()); dispose(); container.remove()
  }
})
else it('the actual Mesh editor restores exact pending input and later text from its original native document after SIGKILL without replay', async () => {
  const directory = await mkdtemp('/tmp/mesh-edit-'), config = resolve('apps/desktop/test/mesh-settings-persistence.config.mts')
  const children: Array<{ child: ReturnType<typeof spawn>; ended: Promise<{ code: number | null; signal: NodeJS.Signals | null }>; done: boolean }> = []
  const workerPids: number[] = [], evidence = process.env.MESH_EDIT_EVIDENCE
  const run = (next: string) => {
    const child = spawn(process.execPath, [resolve('node_modules/vitest/vitest.mjs'), 'run', '--config', config, '--testNamePattern', 'Mesh settings restart phase'], {
      cwd: process.cwd(), env: { ...process.env, MESH_EDIT_PHASE: next, MESH_EDIT_ROOT: directory }, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''; child.stdout!.on('data', data => { output += data }); child.stderr!.on('data', data => { output += data })
    const value: { child: ReturnType<typeof spawn>; done: boolean; ended: Promise<{ code: number | null; signal: NodeJS.Signals | null }> } = { child, done: false, ended: new Promise((yes, no) => { child.once('error', no); child.once('exit', (code, signal) => { value.done = true; yes({ code, signal }) }) }) }
    children.push(value); return { ...value, output: () => output, hasEnded: () => value.done }
  }
  try {
    const writer = run('write'); let ready: { pid: number; operationId: string; pending: unknown; documentSHA256: string } | undefined
    for (let attempt = 0; attempt < 1200 && !ready; attempt++) {
      try { ready = JSON.parse(await readFile(join(directory, 'writer-ready.json'), 'utf8')) } catch (cause) { if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause }
      if (!ready) { if (writer.hasEnded()) throw Error(writer.output()); await pause(50) }
    }
    expect(ready, writer.output()).toBeDefined(); workerPids.push(ready!.pid)
    // Read back the acknowledged projection through the native owner before killing its producer.
    expect(hash((await new WorkbenchUserStateStore(join(directory, 'workbench-user-state.json')).read())!)).toBe(ready!.documentSHA256)
    process.kill(ready!.pid, 'SIGKILL')
    expect((await writer.ended).code).not.toBe(0)
    const reader = run('read'), result = await reader.ended
    expect(result.code, reader.output()).toBe(0)
    const restored = JSON.parse(await readFile(join(directory, 'reader-result.json'), 'utf8')); workerPids.push(restored.pid)
    expect(restored.originalOperationId).toBe(ready!.operationId)
    expect(restored.draft.pending).toEqual({ ...ready!.pending as object, phase: 'unknown' })
    expect(restored.noConfigureReplay && restored.noStop).toBe(true)
    if (evidence) {
      for (const file of ['writer-ready.json', 'reader-result.json']) await writeFile(join(evidence, file), await readFile(join(directory, file)))
      await writeFile(join(evidence, 'process-logs.txt'), writer.output() + '\n' + reader.output())
      await writeFile(join(evidence, 'behavior.json'), JSON.stringify({ behaviorAssertionsPassed: true, originalOperationId: ready!.operationId, nativeDocumentSHA256: ready!.documentSHA256,
        writerKilledWithoutExitFlush: true, readerIsNewProcess: restored.pid !== ready!.pid, nullOperationRetainsUnknown: true, originalInputAndLateDraftRestored: true,
        scope: 'Actual production Mesh React editor, AppStore hydration/partialize and native WorkbenchUserStateStore durable file. API protocol/session observations controlled; this does not claim actual Core execution or Native Agent health.' }, null, 2))
    }
  } finally {
    for (const value of children) if (!value.done) { value.child.kill('SIGKILL'); await value.ended }
    for (const next of ['write', 'read']) {
      const pid = await readFile(join(directory, next + '-process.json'), 'utf8').then(raw => (JSON.parse(raw) as { pid: number }).pid, cause => {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw cause
      })
      if (pid !== undefined) workerPids.push(pid)
    }
    const exited = (pid: number) => { try { process.kill(pid, 0); return false } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true; throw error } }
    // Failure cleanup is bounded to the exact worker IDs recorded by this
    // private case; killing a Vitest launcher alone can leave its worker alive.
    for (const pid of new Set(workerPids)) if (!exited(pid)) process.kill(pid, 'SIGKILL')
    await vi.waitFor(() => expect(workerPids.every(exited)).toBe(true), { timeout: 5000 })
    await rm(directory, { recursive: true, force: true })
    const rootFact = { path: directory, absent: await access(directory).then(() => false, () => true) }
    const processes = [...new Set([...children.map(value => value.child.pid!), ...workerPids])].map(pid => ({ pid, exited: exited(pid) }))
    const cleanup = { passed: rootFact.absent && processes.every(value => value.exited), root: rootFact, processes }
    if (evidence) await writeFile(join(evidence, 'cleanup.json'), JSON.stringify(cleanup, null, 2))
    expect(cleanup.root.absent && cleanup.processes.every(value => value.exited)).toBe(true)
  }
})
