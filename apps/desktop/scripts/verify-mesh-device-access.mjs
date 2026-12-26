import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mobileWebFixture } from '../../host/test/helpers/mobile-web-fixture.ts'
import { headlessFixture, until } from '../../../packages/core/test/helpers/headless-runtime-fixture.ts'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client.ts'
import { loadOrCreateRelayKeyPair } from '../../../packages/core/src/rpc-relay-keypair.ts'
import { exportPublicKey } from '../../../packages/relay/src/crypto.ts'
import { AgentMuxSpatialStateStore } from '../../../packages/core/src/spatial-state.ts'
import { createWorkspaceLayout, createWorkbenchViewLayout } from '../../../packages/core/src/spatial-layout.ts'
import { loadMobileSnapshot } from '../../../packages/core/src/mobile-assets.ts'

const replayText = output => Buffer.concat(output.replay.map(event => event.dataBytes)).toString('utf8')
const root = resolve(import.meta.dirname, '../../..')
const mobile = join(root, 'apps/mobile')
const mobileRequire = createRequire(join(mobile, 'package.json'))
const desktopRequire = createRequire(join(root, 'apps/desktop/package.json'))
const vite = mobileRequire.resolve('vite/package.json')
const build = createRequire(vite)('esbuild').build
const work = await mkdtemp(join(tmpdir(), 'mesh-device-'))
const cleanups = []
const scope = process.env.AGENTMUX_REMOTE_VIEW_SCOPE
assert(!scope || ['window-reuse', 'opening-budget', 'opening-unavailable', 'first-state-stall', 'live-continuity', 'authority', 'signed-route', 'paired-device-observation', 'hosted-opening', 'saved-device-carriers', 'explicit-device-retry'].includes(scope), 'Unknown Remote View proof scope')
const needsNativeRoundTrip = !scope || scope === 'authority'
const mutant = process.env.AGENTMUX_REMOTE_VIEW_MUTANT
const ignoreExplicitFirstState = mutant === 'ignore-explicit-first-state'
assert(!ignoreExplicitFirstState || scope === 'window-reuse', 'Explicit first-state mutation needs the window reuse proof')
let mutated = false
let failed
try {
  await symlink(join(root, 'packages/core/node_modules'), join(work, 'node_modules'), 'dir')
  if (scope === 'live-continuity' || scope === 'signed-route' || ignoreExplicitFirstState) {
    const { build: buildMobile } = await import(pathToFileURL(join(dirname(vite), 'dist/node/index.js')).href)
    const viewer = join(mobile, 'src/terminal/MobileTerminalViewer.tsx')
    const deviceLocation = join(mobile, 'src/connection/desktop-device-location.ts')
    let observed = false
    await buildMobile({ root: mobile, build: { outDir: join(work, 'mobile') }, plugins: [{
      name: 'remote-view-renderer-proof', enforce: 'pre',
      transform(source, id) {
        if (ignoreExplicitFirstState) {
          if (id !== deviceLocation) return
          const anchor = "observation.state === 'ready' && observation.hasSnapshot &&"
          assert.equal(source.split(anchor).length, 2, 'The mutation needs one actual explicit reader admission check')
          mutated = true
          return source.replace(anchor, 'true &&')
        }
        if (id !== viewer) return
        const anchor = 'canvas.open(container.current)'
        assert.equal(source.split(anchor).length, 2, 'The actual terminal buffer needs one observation seam')
        observed = true
        // The renderer may draw through Canvas/WebGL. Read the original xterm buffer
        // without moving the live viewport or changing its output or reader.
        return source.replace(anchor, `${anchor}
          Object.defineProperty(canvas.element, 'readContinuityBuffer', { value: () => {
            const buffer = canvas.buffer.active
            const output = []
            for (let line = Math.max(0, buffer.length - canvas.rows * 2); line < buffer.length; line++) {
              output.push(buffer.getLine(line)?.translateToString(true) ?? '')
            }
            return output.join('\\n')
          } })`)
      }
    }] })
    if (!ignoreExplicitFirstState) assert.equal(observed, true, 'The real Renderer must load the original terminal buffer observation')
  } else {
    const builder = spawn(process.execPath, [join(dirname(vite), 'bin/vite.js'), 'build', '--outDir', join(work, 'mobile')], { cwd: mobile, stdio: 'inherit' })
    assert.equal((await once(builder, 'exit'))[0], 0, 'Actual device client build')
  }
  const snapshot = await loadMobileSnapshot(join(work, 'mobile'))
  assert(!snapshot.files.has('device.html'), 'The private local document stays outside Web service')
  const mutations = {
    'primary-only': ['links: links.map(link => link.url)', 'links: [links[0]!.url]'],
    'no-window-reuse': ['const reused = findDeviceWorkface(observed, opening, signal)', 'const reused = Promise.resolve(null)'],
    'serial-reuse': ['const original = await Promise.race([reused, wait(EXISTING_WORKFACE_HEAD_START_MS, null, { signal }).catch(() => null)])', 'const original = await reused'],
    'drop-late-device-window': [".then(original => {\n            if (!original || original.record.window.isDestroyed() || signal.aborted)",
      ".then(original => {\n            if (true || !original || original.record.window.isDestroyed() || signal.aborted)"],
    'drop-device-link-attribution': ['{ ...failure, candidate, deviceLink })', '{ ...failure, candidate })'],
    'truncate-saved-device-links': ['links: links.map(link => link.url)', 'links: links.slice(0, 4).map(link => link.url)'],
    'repeat-signed-route-discovery': ['(openRelay ??= runtime.openRemoteRelayViews(signal))', 'runtime.openRemoteRelayViews(signal)'],
    'sort-opening-intent': ['JSON.stringify([device, opening.expectedRuntimeId, opening.links])', 'JSON.stringify([device, opening.expectedRuntimeId, [...opening.links].sort()])'],
    'drop-opening-stages': ['resolve({ runtimeId, link, ...(failures?.length ? { failures } : {}) })', 'resolve({ runtimeId, link })'],
    'require-input-observation-before-signed-view': ['const key = createHash(',
      'await readAccess({ runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }, signal); const key = createHash('],
    'merge-signed-input-scopes': ['return { promptInput, terminalInput }', 'return { promptInput, terminalInput: promptInput || terminalInput }'],
    'drop-unavailable-stages': ['failures: error.failures', 'failures: []'],
    'drop-deadline-stages': ['new RemoteViewOpeningUnavailable(openingTimeout, failures)', 'new RemoteViewOpeningUnavailable(openingTimeout, [])'],
    'omit-pairing-confirmation': ['notify?.(url)', 'void url'],
    'skip-paired-device-read': ['signal.throwIfAborted()', 'return null'],
  }
  assert(!mutant || ignoreExplicitFirstState || Object.hasOwn(mutations, mutant), 'Unknown Remote View mutant')
  await build({ entryPoints: [join(root, 'apps/desktop/src/main/mesh-device-window.ts'), join(root, 'apps/desktop/src/main/mesh-device-node.ts'), join(root, 'apps/desktop/src/main/remote-host-view.ts'), join(root, 'packages/core/src/public-rpc-client.ts')], bundle: true, platform: 'node', format: 'esm',
    external: ['electron'], banner: { js: "import { createRequire as fixtureRequire } from 'node:module'; const require = fixtureRequire(import.meta.url);" }, entryNames: '[name]', outExtension: { '.js': '.mjs' }, outdir: join(work, 'main'),
    plugins: mutant && !ignoreExplicitFirstState ? [{ name: 'remote-view-main-mutation', setup(builder) {
      const filter = mutant === 'require-input-observation-before-signed-view' || mutant === 'merge-signed-input-scopes'
        ? /\/remote-host-view\.ts$/ : mutant === 'skip-paired-device-read' ? /\/mesh-device-node\.ts$/ : /\/mesh-device-window\.ts$/
      builder.onLoad({ filter }, async ({ path }) => {
        const source = await readFile(path, 'utf8')
        const [anchor, replacement] = mutations[mutant]
        assert.equal(source.split(anchor).length, 2, 'The mutation must change one actual Main opening path')
        mutated = true
        return { contents: source.replace(anchor, replacement), loader: 'ts', resolveDir: dirname(path) }
      })
    } }] : [] })
  await copyFile(join(root, 'packages/terminal-semantics/dist/xterm-headless.cjs'), join(work, 'main/xterm-headless.cjs'))
  assert(!mutant || mutated, 'The actual opening path must load the mutation')

  await build({ entryPoints: [join(root, 'apps/desktop/src/preload/remote-view.ts')], bundle: true, platform: 'node', format: 'cjs',
    external: ['electron'], outfile: join(work, 'preload/remote-view.cjs') })
  const device = await mobileWebFixture({ nativeRecord: true,
    firstStateStallTest: scope === 'first-state-stall' || scope === 'window-reuse',
    liveContinuityTest: scope === 'live-continuity' || scope === 'saved-device-carriers' || scope === 'explicit-device-retry' })
  cleanups.push(device.close)
  const gateway = await headlessFixture({ cli: true })
  cleanups.push(gateway.cleanup)
  const source = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: device.native.socketPath } })
  const ingress = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: gateway.socketPath } })
  cleanups.push(() => source.dispose(), () => ingress.dispose())
  const workspace = device.native.root
  const spatial = new AgentMuxSpatialStateStore(join(device.native.env.AGENTMUX_STATE_DIRECTORY, 'spatial-state.json'))
  const spaceId = JSON.stringify(['local', workspace])
  const graph = {
    spaces: [{ spaceId, kind: 'folder', name: 'Original project', hostId: 'local', directoryPath: workspace, projectId: spaceId }],
    zones: [{ zoneId: 'device-zone', workspaceId: 'device-workspace', kind: 'directory', hostId: 'local', directoryPath: workspace, branch: null }],
    tabs: [{ tabId: 'device-tab', zoneId: 'device-zone', workspaceId: 'device-workspace', name: 'Original work', regionIds: ['device-region'] }],
    regions: [{ tabId: 'device-tab', regionId: 'device-region', kind: 'agent', agentSessionId: device.session.agentSessionId,
      runId: device.session.run.runId, execution: { hostId: 'local', cwd: workspace } }],
    bindings: [{ spaceId, zoneId: 'device-zone' }],
    layouts: { 'device-workspace': createWorkspaceLayout('device-group', ['device-tab']) },
    tabLayouts: { 'device-tab': createWorkbenchViewLayout('device-region') }, resources: {},
  }
  await spatial.commit({ expectedRevision: 0, graph })
  await spatial.mutateDisplayLabel({ target: { kind: 'agent-session', id: device.session.agentSessionId }, operationId: 'device-label',
    expectedNameRevision: 0, value: 'Original device agent', source: 'manual' },
    { actor: { kind: 'user', id: 'fixture-owner', verified: true }, source: 'explicit-edit', entryPoint: 'fixture', transport: 'unix', location: {} })
  const [hostSettings, gatewaySettings] = await Promise.all([source, ingress].map(client => until(
    () => client.call('settings.mesh.inspect', {}), value => !!value.identity, 'Core identity')))
  const members = [hostSettings, gatewaySettings].map(({ identity }) => ({ peerId: identity.peerId, publicKey: identity.publicKey }))
  async function configure(client, settings, changes, operationId) {
    return (await client.call('settings.mesh.configure', { expectedRevision: settings.revision, operationId,
      configuration: { ...settings.configuration, ...changes } })).settings
  }
  const network = { networkId: 'mesh-device-test', members }
  const listening = await configure(ingress, gatewaySettings, { ...network, role: 'gateway', peers: [{ peerId: hostSettings.identity.peerId, endpoints: [] }],
    listen: { host: '127.0.0.1', port: 0 } }, 'listen')
  const gatewayState = await until(() => ingress.call('mesh.inspect', {}), value => value.gateway.state === 'listening', 'Private gateway listener')
  const address = { endpoint: '127.0.0.1:' + gatewayState.gateway.listener.port, useTls: false }
  const advertised = await configure(ingress, listening, { advertisedIngress: [address] }, 'advertise')
  const joined = await configure(source, hostSettings, { ...network, role: 'participant', peers: [{ peerId: gatewaySettings.identity.peerId, endpoints: [address] }],
    endpointAccess: { allowedClientKeys: [] } }, 'join')
  const original = (await until(() => source.call('mesh.inspect', {}), value => value.endpoint.state === 'available', 'Target endpoint')).endpoint.offer
  await until(() => ingress.call('mesh.inspect', {}), value => value.network?.routes.some(route => route.serverId === original.serverId), 'Gateway route')
  const { url, offer, observation } = await ingress.call('mesh.link', { offer: original })
  assert(observation.route.hops > 0, 'The gateway must forward to the original device')
  const policy = await source.call('settings.node.inspect', {})
  await source.call('settings.node.configure', { operationId: 'publish-location', expectedRevision: policy.policyRevision, policy: { ...policy.policy,
    ...(scope === 'signed-route' ? { shareResources: true } : {}),
    ...(scope === 'paired-device-observation' ? { alias: 'paired-device' } : {}),
    mapLocation: { label: 'Private office', coordinates: '0, 0', estimatePublicEgress: false } } })
  let signedRoute
  if (scope === 'signed-route') {
    const { identity, actor } = await ingress.call('route.choices', {})
    const target = await source.call('route.identity', {})
    const edge = { edgeId: 'original-relay-workface', label: 'Original signed workface', target, offer }
    const standby = { ...edge, edgeId: 'second-relay-workface', label: 'Second saved workface' }
    const route = { source: identity, hops: [{ edgeId: edge.edgeId, kind: 'relay', target }] }
    const secondRoute = { source: identity, hops: [{ edgeId: standby.edgeId, kind: 'relay', target }] }
    const revision = (await ingress.call('route.inspect', {})).revision
    await ingress.call('route.configure', { expectedRevision: revision, operationId: 'save-original-workface-route',
      configuration: { routes: [{ id: 'original-workface', route }, { id: 'second-workface', route: secondRoute }], grants: [], relayEdges: [edge, standby] } })
    const brokerKey = await loadOrCreateRelayKeyPair(join(gateway.env.HOME, '.agentmux/relay-client-keypair.json'))
    signedRoute = { edgeId: edge.edgeId, secondEdgeId: standby.edgeId, actor, identity, target, socketPath: gateway.socketPath, brokerKey: exportPublicKey(brokerKey.publicKey) }
  }
  const recording = join(device.native.env.HOME, '.codex/sessions', 'rollout-' + device.session.agentSessionId + '.jsonl')
  await until(() => readFile(recording, 'utf8'), bytes => bytes.includes('task_complete'), 'Original Provider finished its initial turn')
  const submittedRecords = () => until(async () => (await readFile(recording, 'utf8')).trim().split('\n').map(JSON.parse).filter(row =>
      row.type === 'response_item' && row.payload.role === 'user' && row.payload.content.some(item => item.text?.includes('Mesh private round trip'))),
    rows => rows.length > 0, 'Native Provider record for the authored task')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const probe = spawn(desktopRequire(join(dirname(desktopRequire.resolve('electron/package.json')), 'index.js')), [join(root, 'apps/desktop/test/fixtures/mesh-device-workspace.cjs'), work, url, device.native.socketPath, JSON.stringify(device.info.offer), device.native.env.AGENTMUX_STATE_DIRECTORY],
    { env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
  cleanups.push(() => { if (probe.exitCode === null && probe.signalCode === null) probe.kill() })
  async function pauseGateway() {
    const paused = await configure(ingress, advertised, { role: 'disabled', listen: undefined, advertisedIngress: [] }, 'pause-original-ingress')
    await until(() => ingress.call('mesh.inspect', {}), value => value.activeRevision === paused.revision && value.gateway.state !== 'listening',
      'Original Gateway listener withdrawn')
    return paused
  }
  async function restoreGateway(paused) {
    const restored = await configure(ingress, paused, { ...advertised.configuration,
      listen: { host: '127.0.0.1', port: gatewayState.gateway.listener.port } }, 'restore-original-ingress')
    await until(() => ingress.call('mesh.inspect', {}), value => value.activeRevision === restored.revision &&
      value.network?.routes.some(route => route.serverId === original.serverId), 'Original Gateway route restored')
  }
  const exited = once(probe, 'exit')
  const approved = once(probe, 'message').then(async ([message]) => {
    assert.match(message.publicKey, /^[a-zA-Z0-9+/]{43}=$/)
    const approved = await configure(source, joined, { endpointAccess: {
      allowedClientKeys: [message.publicKey, ...(signedRoute ? [signedRoute.brokerKey] : [])],
    } }, 'approve-original-reader')
    await until(() => source.call('mesh.inspect', {}), value => value.activeRevision === approved.revision && value.apply.state === 'active',
      'Original device approval active')
    console.log('Original endpoint approved the device key')
    const { owner } = await source.call('runtime.owner.identity', {})
    const approvedWorkface = { approved: true, runtimeId: owner.runtimeId, agentSessionId: device.session.agentSessionId }
    if (signedRoute) {
      const before = await device.client.readRunReplay(device.session.run, 0, 'raw')
      const marker = replayText(before).match(/codex-[\w:-]+/u)?.[0]
      assert.ok(marker, 'the original Native PTY has a marker before the signed route opens')
      probe.send({ ...approvedWorkface, signedRoute, run: device.session.run, marker })
      return
    }
    if (scope === 'live-continuity') {
      const ready = once(probe, 'message')
      probe.send(approvedWorkface)
      assert.deepEqual((await ready)[0], { terminalReady: true })
      const directory = device.native.env.AGENTMUX_STATE_DIRECTORY
      const feed = join(directory, 'remote-view-output-phase')
      const pause = once(probe, 'message')
      await writeFile(feed, 'before')
      probe.send({ outputRunning: true })
      assert.deepEqual((await pause)[0], { pauseGateway: true })
      const recovered = once(probe, 'message')
      await pauseGateway()
      const before = await device.client.readRunReplay(device.session.run, 0, 'raw')
      assert.equal(before.gap, null)
      const marker = Buffer.from('remote-view-output-before-1')
      const firstMarker = Buffer.concat(before.replay.map(event => Buffer.from(event.dataBytes))).indexOf(marker)
      assert.ok(firstMarker >= 0, 'original Native output must contain the first visible marker')
      // Stop the original ingress before the Native producer emits its distinct new bytes.
      await writeFile(feed, 'after')
      probe.send({ gatewayPaused: true })
      const { continuity } = (await recovered)[0]
      assert.ok(Number.isInteger(continuity.windowId))
      assert.equal(continuity.sameTerminal && continuity.draftRetained && continuity.freshOutput, true)
      await writeFile(feed, '')
      const observations = (await readFile(join(directory, 'remote-view-attachment-cursors.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
      const [originalRead, ...restoredReads] = observations.filter(read => read.target.agentSessionId === device.session.agentSessionId)
      assert.ok(originalRead && restoredReads.length > 0, 'the real terminal must reopen its reader')
      assert.equal(originalRead.afterByte, 0)
      const restored = restoredReads.at(-1)
      assert.equal(restored.consumerId, originalRead.consumerId)
      assert.equal(restored.afterByte > 0 && restored.afterByte >= firstMarker + marker.length, true,
        'the original Hosted terminal must resume from the bytes already rendered')
      assert.ok(restored.afterByte <= before.run.latestOutputBytes)
      assert.equal(restored.target.runId, device.session.run.runId)
      assert.equal(restored.view, 'terminal')
      assert.deepEqual(restored.fence, { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId })
      const current = await source.call('agent.inspect', { target: { kind: 'agent-session', agentSessionId: device.session.agentSessionId } })
      assert.equal(current.status.run.runId, device.session.run.runId)
      assert.equal(current.status.run.state, 'running')
      const after = await device.client.readRunReplay(device.session.run, before.run.latestOutputBytes, 'raw')
      assert.ok(after.run.latestOutputBytes > before.run.latestOutputBytes)
      console.log('Remote View retained its original window, draft, terminal and cursor after a live carrier cut', JSON.stringify({
        ...continuity, runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId,
        agentSessionId: device.session.agentSessionId, runId: device.session.run.runId,
        consumerId: restored.consumerId, resumedAfterByte: restored.afterByte, latestOutputBytes: after.run.latestOutputBytes,
      }))
      probe.send({ validated: true })
      return
    }
    if (!needsNativeRoundTrip) {
      const command = scope === 'saved-device-carriers' || scope === 'explicit-device-retry' ? once(probe, 'message') : undefined
      probe.send(approvedWorkface)
      if (command) {
        assert.deepEqual((await command)[0], { pauseSavedCarrier: true })
        const paused = await pauseGateway()
        const resume = scope === 'explicit-device-retry' ? once(probe, 'message') : undefined
        probe.send({ savedCarrierPaused: true })
        if (resume) {
          assert.deepEqual((await resume)[0], { resumeSavedCarrier: true })
          await restoreGateway(paused)
          probe.send({ savedCarrierRestored: true })
        }
      }
      return
    }
    const submission = once(probe, 'message')
    probe.send(approvedWorkface)
    assert.equal((await submission)[0].submitted, true)
    // Match the exact authored packet (including its message ID) to the test
    // Provider's PTY receipt. The PTY translates line endings to CRLF.
    const [record] = await submittedRecords()
    const packet = record.payload.content.find(item => item.text?.includes('Mesh private round trip')).text
    const accepted = 'codex-submit:' + packet + ':accepted'
    const replay = await until(async () => replayText(await device.client.readRunReplay(device.session.run, 0, 'raw')).replaceAll('\r\n', '\n'),
      bytes => bytes.includes(accepted), 'Original PTY accepted the request')
    assert.equal(replay.split(accepted).length - 1, 1)
    const pause = once(probe, 'message')
    probe.send({ submitted: true })
    assert.deepEqual((await pause)[0], { pauseGateway: true })
    const paused = await pauseGateway()
    const resume = once(probe, 'message')
    probe.send({ gatewayPaused: true })
    assert.deepEqual((await resume)[0], { resumeGateway: true })
    await restoreGateway(paused)
    probe.send({ gatewayRestored: true })
  })
  await Promise.race([approved, exited.then(() => { throw Error('Device window exited before finishing its fixture checkpoints') })])
    .catch(async error => {
      if (scope === 'live-continuity') {
        try {
          const directory = device.native.env.AGENTMUX_STATE_DIRECTORY
          const cursors = await readFile(join(directory, 'remote-view-attachment-cursors.jsonl'), 'utf8').catch(() => '')
          const output = await device.client.readRunReplay(device.session.run, 0, 'raw')
          console.error('Original terminal observations at failure', JSON.stringify({
            cursorRequests: cursors.trim().split('\n').filter(Boolean).map(JSON.parse),
            nativeOutput: output.run.latestOutputBytes,
            gap: output.gap,
            nativeOutputAfterCut: replayText(output).includes('remote-view-output-after-'),
          }))
        } catch (cause) { console.error('Original terminal diagnostic unavailable:', cause.message) }
      }
      throw error
    })
  const [exitCode] = await exited
  if (scope === 'first-state-stall' || scope === 'window-reuse') {
    const { owner } = await source.call('runtime.owner.identity', {})
    const serialized = await readFile(join(device.native.env.AGENTMUX_STATE_DIRECTORY, 'workface-stall-events.jsonl'), 'utf8').catch(() => '')
    const events = serialized.trim().split('\n').filter(Boolean).map(JSON.parse)
    console.log('Remote View workface observations', JSON.stringify(events.map(({ phase, hold, consumerId }) => ({ phase, hold, consumerId }))))
    assert.equal(exitCode, 0, 'Device window did not finish the original workface handover')
    assert.deepEqual(events.map(({ phase, hold }) => [phase, hold]), scope === 'window-reuse'
      ? [['explicit', true], ['explicit', false]] : [['cold', true], ['cold', false], ['warm', true], ['warm', false]])
    assert.equal(new Set(events.map(event => event.consumerId)).size, 1)
    for (const { header, fence } of events) {
      assert.equal(header.owner.runtimeId, owner.runtimeId)
      assert.equal(header.owner.ownerInstanceId, owner.ownerInstanceId)
      assert.equal(typeof header.transferId, 'string')
      assert.deepEqual(fence, { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId })
    }
    if (scope === 'window-reuse') assert.equal(events[0].header.transferId, events[1].header.transferId)
    const inspection = await source.call('agent.inspect', { target: { kind: 'agent-session', agentSessionId: device.session.agentSessionId } })
    assert.equal(inspection.status.run.runId, device.session.run.runId)
    assert.equal(inspection.status.run.state, 'running')
    console.log(scope === 'window-reuse'
      ? 'Remote View explicit first-state admission retained the original consumer and Native Run'
      : 'Remote View cold and warm first-state handover retained the original consumer and Native Run')
  }
  assert.equal(exitCode, 0, 'Device window did not finish the original task and recovery')
  if (signedRoute) {
    const current = await source.call('agent.inspect', { target: { kind: 'agent-session', agentSessionId: device.session.agentSessionId } })
    assert.equal(current.status.run.runId, device.session.run.runId)
    assert.equal(current.status.run.state, 'running')
    console.log('Signed route revocation retained the original Native Run')
  }
  if (needsNativeRoundTrip) {
    console.log('Electron verified conversation, terminal and draft continuity')
    const submitted = await submittedRecords()
    assert.equal(submitted.length, 1, 'Exactly one input reached the original Provider process')
    const inspection = await source.call('agent.inspect', { target: { kind: 'agent-session', agentSessionId: device.session.agentSessionId } })
    assert.equal(inspection.status.run.runId, device.session.run.runId)
    assert.equal(inspection.status.run.state, 'running')
    console.log(JSON.stringify({ paired: true, hops: observation.route.hops, originalRunId: inspection.status.run.runId,
      nativeInputs: submitted.length, draftRestored: true, terminalRead: true, sourceLocationRead: true, configuredHostRemoteView: !scope }))
  }
} catch (error) {
  failed = error
} finally {
  for (const close of cleanups.reverse()) {
    try { await close() } catch (error) { console.error('Private fixture cleanup:', error.message); failed ??= error }
  }
  await rm(work, { recursive: true, force: true })
}
if (failed) throw failed
