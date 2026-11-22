import { mkdir, readFile, writeFile, access as fileAccess } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, watchFile, writeFileSync } from 'node:fs'
import { AgentMuxFileAgentSessionStore, defaultAgentMuxControlSocketPath } from '../../../../packages/core/src/index.ts'
import { startAgentMuxHost } from '../../src/host.ts'
const path = defaultAgentMuxControlSocketPath(), root = dirname(process.env.AGENTMUX_AGENT_SESSION_STORE)
const directory = join(root, 'initial-mobile')
await mkdir(join(directory, 'assets'), { recursive: true })
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const source = 'export const initialMobileFixture = true;'
const html = '<!doctype html><title>Private original mobile owner</title><script type="module" src="./assets/app.js"></script>'
await writeFile(join(directory, 'index.html'), html); await writeFile(join(directory, 'assets/app.js'), source)
const body = { schema: 'agentmux.mobile-web-release.v1', buildId: process.env.MOBILE_WEB_INITIAL_BUILD ? JSON.parse(process.env.MOBILE_WEB_INITIAL_BUILD) : 'private-initial', files: [
  { path: 'assets/app.js', bytes: Buffer.byteLength(source), digest: digest(source) },
  { path: 'index.html', bytes: Buffer.byteLength(html), digest: digest(html) }] }
await writeFile(join(directory, 'mobile-release.json'), JSON.stringify({ ...body, digest: digest(JSON.stringify(body)) }))
const configurationPath = join(root, 'original-configuration.json')
try { await fileAccess(configurationPath) } catch { await writeFile(configurationPath, JSON.stringify({ workspaces: [{ id: 'original-workspace', hostId: 'local', name: 'Original Workspace', kind: 'folder', path: dirname(root) }], executors: { codex: { providerId: 'codex', label: 'Original Codex' } }, appearance: {} })) }
// This explicit private test option only selects the production outbound file owner.
const outboundTest = process.env.OUTBOUND_RELAY_TEST ? JSON.parse(process.env.OUTBOUND_RELAY_TEST) : null
const outboundPath = outboundTest ? join(root, 'outbound-relay-test.json') : null
if (outboundTest) await writeFile(outboundPath, JSON.stringify({ relay: outboundTest.relay, publisherToken: outboundTest.publisherToken, allowedClientKeys: outboundTest.allowedClientKeys }), { mode: 0o600 })
const host = await startAgentMuxHost({ store: new AgentMuxFileAgentSessionStore(process.env.AGENTMUX_AGENT_SESSION_STORE),
  configurationPath, socketPath: path, desktopSocketPath: path + '.desktop', mobileBuildDirectory: directory, mobilePort: 0,
  ...(outboundPath ? { outboundRelayConfigurationPath: outboundPath } : {}) })
const heldOperationId = process.env.MESH_HELD_OPERATION_ID ?? outboundTest?.holdOperationId
const heldFile = process.env.MESH_HELD_OPERATION_ID ? 'mesh-held-response.json' : 'outbound-held-response.json'
const dispatchFile = process.env.MESH_HELD_OPERATION_ID ? 'mesh-input-dispatch.jsonl' : 'outbound-input-dispatch.jsonl'
if (heldOperationId) {
  // Fault seam: Core still authorizes and executes every request. Withhold only the
  // selected original response *after* its real owner returned, then cut its network.
  const open = host.server.openAuthenticatedFrames.bind(host.server)
  host.server.openAuthenticatedFrames = options => {
    const requests = new Map()
    const frames = open({ ...options, send: async frame => {
      const request = requests.get(frame.id)
      if (request?.operationId === heldOperationId && Object.hasOwn(frame, 'result')) {
        writeFileSync(join(root, heldFile), JSON.stringify({ operationId: request.operationId, method: request.method, result: frame.result }), { mode: 0o600 })
        await new Promise(resolve => {
          if (options.authorization.signal?.aborted) resolve()
          else options.authorization.signal?.addEventListener('abort', resolve, { once: true })
        })
        return
      }
      return await options.send(frame)
    } })
    return { ...frames, receive: async frame => {
      if (frame.method === 'agent.input.submit') {
        const request = { method: frame.method, operationId: frame.params.operationId }
        requests.set(frame.id, request)
        appendFileSync(join(root, dispatchFile), JSON.stringify(request) + '\n', { mode: 0o600 })
      }
      return await frames.receive(frame)
    } }
  }
}
if (process.env.REMOTE_VIEW_FIRST_STATE_TEST === '1') {
  const command = join(root, 'workface-stall-command')
  const readPhase = () => existsSync(command) ? readFileSync(command, 'utf8') : undefined
  const open = host.server.openAuthenticatedFrames.bind(host.server)
  let heldPhase, closeObserved, releaseExplicit
  watchFile(command, { persistent: false, interval: 50 }, () => {
    const phase = readPhase()
    if (phase === 'release-explicit') {
      const resume = releaseExplicit
      releaseExplicit = undefined
      resume?.()
    }
    if (phase !== 'warm') return
    const close = closeObserved
    closeObserved = undefined
    close?.()
  })
  host.server.openAuthenticatedFrames = options => {
    let phase, hold, request, header
    const delayedEvents = []
    const frames = open({ ...options, send: async frame => {
      if (request && frame.id === request.id) header = frame.result?.initial
      const first = frame.params?.method === 'runtime.events' && frame.params.sequence === 1
      if (phase && first && (phase !== 'explicit' || hold)) {
        const log = hold => appendFileSync(join(root, 'workface-stall-events.jsonl'), JSON.stringify({ phase, hold, header,
          consumerId: request.params.consumerId, fence: request.params.fence }) + '\n', { mode: 0o600 })
        log(hold)
        if (hold && phase === 'explicit') releaseExplicit = () => {
          void (async () => {
            for (const event of delayedEvents) await options.send(event)
            delayedEvents.length = 0
            hold = false
            log(false)
          })().catch(options.close)
        }
        if (!hold) closeObserved = options.close
      }
      if (hold && frame.params?.method === 'runtime.events') {
        if (phase === 'explicit') delayedEvents.push(frame)
        return
      }
      await options.send(frame)
    } })
    return { ...frames, receive: async frame => {
      if (frame.method === 'runtime.events') {
        request = frame
        const current = readPhase()
        phase = current === 'release-explicit' ? undefined : current
        hold = Boolean(phase && phase !== heldPhase)
        if (hold) heldPhase = phase
      }
      return await frames.receive(frame)
    } }
  }
}
if (process.env.REMOTE_VIEW_CONTINUITY_TEST === '1') {
  const open = host.server.openAuthenticatedFrames.bind(host.server)
  host.server.openAuthenticatedFrames = options => {
    const frames = open(options)
    return { ...frames, receive: async frame => {
      if (frame.method === 'runtime.events') {
        const { consumerId, fence } = frame.params
        appendFileSync(join(root, 'remote-view-session-readers.jsonl'), JSON.stringify({ consumerId, fence }) + '\n', { mode: 0o600 })
      }
      if (frame.method === 'runtime.attachment-watch') {
        const { consumerId, fence, target, afterByte, view } = frame.params
        appendFileSync(join(root, 'remote-view-attachment-cursors.jsonl'),
          JSON.stringify({ consumerId, fence, target, afterByte, view }) + '\n', { mode: 0o600 })
      }
      return await frames.receive(frame)
    } }
  }
}
const { owner } = await host.hosted.call('runtime.owner.identity', {})
// These are this test's freshly generated public offer facts; no user device is consulted.
const publicKey = JSON.parse(await readFile(join(root, 'agentmux-relay-keypair.json'), 'utf8')).publicKeyB64
const access = host.mobileAccessState(), port = host.mobilePort(), origin = port ? new URL('http://127.0.0.1:' + port + '/') : null
const offer = { v: 2, serverId: (await host.deviceAuthority()).hostId, daemonPublicKeyB64: publicKey,
  relay: { endpoint: '127.0.0.1:' + (origin?.port ?? '0'), useTls: false } }
await writeFile(join(root, 'mobile-test-owner.json'), JSON.stringify({ owner, access, origin: origin ? 'http://127.0.0.1:' + origin.port + '/' : null, offer }), { mode: 0o600 })
process.stdout.write(JSON.stringify({ owner, socketPath: path }) + '\n')
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { void host.dispose().then(() => process.exit(0), error => { console.error(error); process.exit(1) }) })
