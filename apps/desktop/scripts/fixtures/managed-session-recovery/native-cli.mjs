// Test-owned app-server protocol + real fake CLI TTY/hook/transcript consumer.
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const args = process.argv.slice(2), root = process.env.AGENTMUX_FIXTURE_ROOT
if (args.includes('--version')) { console.log('codex-cli 0.163.0'); process.exit(0) }
const sid = process.env.AGENTMUX_AGENT_SESSION_ID
if (!root || !sid) throw Error('Private managed fixture identity missing')
const log = value => appendFileSync(root + '/managed-native.jsonl', JSON.stringify({ ...value, pid: process.pid, sid, actorId: process.env.AGENTMUX_CODEX_ACTOR_ID, at: Date.now() }) + '\n')
const file = root + '/codex/sessions/rollout-' + sid + '.jsonl'
const hex = createHash('sha256').update(sid).digest('hex')
const nativeId = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-')
const original = () => {
  if (!existsSync(file)) throw Error('Original native conversation missing')
  return readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse).find(one => one.type === 'session_meta').payload.id
}
if (args.includes('app-server')) {
  const require = createRequire(root + '/core/package.json'), { WebSocketServer } = require('ws')
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  log({ kind: 'backend-start' })
  // The app-server owns its native record even while the UI is detached.
  let record
  const load = create => {
    if (create) {
      mkdirSync(root + '/codex/sessions', { recursive: true, mode: 0o700 })
      const rows = [{ type: 'session_meta', payload: { id: nativeId, source: 'cli', thread_source: 'user', cwd: process.cwd() } }]
      for (const [role, text] of [['user', process.env.AGENTMUX_FAKE_NATIVE_CONTEXT], ['assistant', 'Recorded decision: preserve the original Session and the unsent draft.']]) {
        if (text) rows.push({ timestamp: new Date().toISOString(), type: 'response_item', payload: {
          type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }]
        } })
      }
      writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n', { flag: 'wx', mode: 0o600 })
    }
    record ??= openSync(file, 'r')
    return original()
  }
  server.on('connection', (ws, request) => {
    if (request.headers.authorization !== 'Bearer ' + process.env.AGENTMUX_CODEX_ACTOR_TOKEN) { ws.close(1008); return }
    ws.on('message', bytes => {
      const packet = JSON.parse(String(bytes)); log({ kind: 'rpc', method: packet.method, params: packet.params })
      if (!Object.hasOwn(packet, 'id')) return
      // The private app-server requires no external account. Return the same
      // explicit protocol fact as the native Core recovery fixture.
      let result = packet.method === 'account/read' ? { account: null, requiresOpenaiAuth: false } : {}
      if (['thread/start', 'thread/read', 'thread/resume'].includes(packet.method)) {
        const creating = packet.method === 'thread/start'
        const id = load(creating)
        if (!creating && packet.params.threadId !== id) {
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: packet.id, error: { code: -32602, message: 'Exact retained thread required' } }))
          return
        }
        result = { thread: { id, sessionId: 'loaded-' + process.pid, canAcceptDirectInput: true, status: { type: 'idle' } }, cwd: process.cwd(),
          approvalPolicy: packet.params.approvalPolicy ?? 'never', sandbox: { type: packet.params.sandbox === 'read-only' ? 'readOnly' : packet.params.sandbox === 'workspace-write' ? 'workspaceWrite' : 'dangerFullAccess' }, model: packet.params.model ?? 'fixture-model' }
      }
      // The fixture submits one correlated native input. Its message body may
      // be wrapped by AMUX. Exercise response loss on the actual native request.
      if (['turn/start', 'turn/steer'].includes(packet.method) && packet.params.threadId === nativeId &&
        typeof packet.params.clientUserMessageId === 'string' && packet.params.clientUserMessageId.length > 0) {
        // The actual actor consumed this original input, then loses its response.
        // No Provider admission ACK is returned and no terminal fallback is permitted.
        log({ kind: 'applied-input-response-lost', method: packet.method, params: packet.params })
        ws.terminate(); return
      }
      if (packet.method === 'turn/start') result = { turn: { id: 'fixture-native-input-turn' } }
      if (packet.method === 'turn/steer') result = { turnId: packet.params.expectedTurnId }
      ws.send(JSON.stringify({ jsonrpc: '2.0', id: packet.id, result }))
    })
  })
  process.on('SIGTERM', () => { log({ kind: 'backend-stop' }); for (const client of server.clients) client.terminate(); server.close(() => process.exit(0)) })
} else {
  const remote = args.indexOf('--remote')
  if (remote < 0) throw Error('Private managed TUI must use original app-server')
  const actual = args.slice(remote + 4)
  if (process.env.AGENTMUX_FAKE_READY_MODE === 'working-until-resume' && !existsSync(root + '/frontend-' + sid + '.json')) {
    process.env.AGENTMUX_FAKE_READY_MODE = 'no-stop'
  }
  log({ kind: 'frontend-start', args: actual })
  writeFileSync(root + '/frontend-' + sid + '.json', JSON.stringify({ pid: process.pid, args: actual }))
  if (process.env.AGENTMUX_FIXTURE_FRONTEND_FAILURE === '1') {
    const failureFile = root + '/frontend-failure-' + sid + '.json'
    setInterval(() => {
      if (!existsSync(failureFile)) return
      const request = JSON.parse(readFileSync(failureFile, 'utf8'))
      if (request.pid !== process.pid) return
      if (![23, 31].includes(request.exitCode)) throw Error('Private fixture failure code required')
      log({ kind: 'frontend-failure', exitCode: request.exitCode, diagnostic: request.diagnostic })
      process.stderr.write(request.diagnostic, () => process.exit(request.exitCode))
    }, 40)
  }
  process.env.AGENTMUX_FIXTURE_NATIVE_ID = nativeId
  process.argv.splice(2, process.argv.length - 2, ...actual)
  await import(pathToFileURL(root + '/fake-codex-cli.mjs').href)
}
