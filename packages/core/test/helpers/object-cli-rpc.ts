import { fixturePath as _historyFixturePath } from "./fixture-values.js"
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface CliProbeRequest { jsonrpc: '2.0'; id: string | number; method: string; params: Record<string, unknown> }
export interface CliResult { code: number | null; stdout: string; stderr: string }
export function objectCliEnvironment(root: string, overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENTMUX_') && !key.startsWith('CTXMUX_')))
  return { ...clean, AGENTMUX_RUNTIME_DIRECTORY: root, AGENTMUX_STATE_DIRECTORY: join(root, 'state'),
    AGENTMUX_AGENT_SESSION_STORE: join(root, 'sessions.json'), AGENTMUX_MESSAGE_QUEUE_PATH: join(root, 'messages.ndjson'), ...overrides }
}
export async function runCompiledObjectCli(args: readonly string[], env: NodeJS.ProcessEnv, stdin = '', timeoutMs = 15_000, executable = process.execPath): Promise<CliResult> {
  const cli = env.AGENTMUX_TEST_OBJECT_CLI ?? process.env.AGENTMUX_TEST_OBJECT_CLI ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../bin/amux')
  const compiled = resolve(dirname(cli), '../dist/agentmux.js')
  if (!(await readFile(compiled)).byteLength) throw new Error('Compiled CLI is empty.')
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [cli, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Private CLI exceeded its bounded test deadline.')) }, timeoutMs)
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
    child.stdout.on('data', text => { stdout += text }); child.stderr.on('data', text => { stderr += text })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
    child.stdin.end(stdin)
  })
}
export class ObjectCliProbe {
  root = ''
  socketPath = ''
  inputPath = ''
  readonly requests: CliProbeRequest[] = []
  private server: Server | undefined
  private readonly sockets = new Set<Socket>()
  constructor(readonly handle: (request: CliProbeRequest, socket: Socket) => unknown | Promise<unknown> = request => {
    throw Object.assign(new Error('Captured canonical method ' + request.method), { code: 'CLI_ROUTE_PROBE' })
  }) {}
  async start(endpoint: 'core' | 'desktop' = 'core'): Promise<void> {
    this.root = await mkdtemp(join(tmpdir(), 'oc-'))
    this.socketPath = join(this.root, endpoint === 'desktop' ? 'control.sock.desktop' : 'control.sock')
    this.inputPath = join(this.root, 'input.json')
    await writeFile(this.inputPath, '{"changes":{"name":"raw"},"expected":{"name":"before"}}')
    this.server = createServer(socket => {
      this.sockets.add(socket); socket.once('close', () => this.sockets.delete(socket))
      let pending = ''
      socket.setEncoding('utf8')
      socket.on('data', chunk => {
        pending += chunk
        let newline: number
        while ((newline = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, newline); pending = pending.slice(newline + 1)
          if (!line) continue
          const request = JSON.parse(line) as CliProbeRequest
          this.requests.push(request)
          void Promise.resolve().then(() => this.handle(request, socket)).then(result => {
            if (result !== undefined) socket.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n')
          }, error => socket.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: {
            code: -32000, message: error.message, data: { code: error.code, details: error.details, candidates: error.candidates }
          } }) + '\n'))
        }
      })
    })
    await new Promise<void>((resolve, reject) => { this.server!.once('error', reject); this.server!.listen(this.socketPath, resolve) })
  }
  environment(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return objectCliEnvironment(this.root, overrides)
  }
  async run(args: readonly string[], stdin = '', overrides: NodeJS.ProcessEnv = {}): Promise<CliResult> {
    return runCompiledObjectCli(args, this.environment(overrides), stdin)
  }
  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy()
    if (this.server) await new Promise<void>((resolve, reject) => this.server!.close(error => error ? reject(error) : resolve()))
    if (this.root) await rm(this.root, { recursive: true, force: true })
  }
}

/** Argument fixtures are inputs; the command collection comes from actual registration. */
export function objectCliSeedFixtures(input: string): Record<string, string[]> {
  const ids = { agent: 'SID', region: 'R', zone: 'Z', space: 'S', goal: 'G' }
  return {
    'agent.spawn.mounted': ['--region', ids.region, '--runtime', 'receiver', '--executor', 'E', '--operation-id', 'OP'],
    'agent.spawn.mounted.inspect': ['--region', ids.region, '--runtime', 'receiver', '--operation-id', 'OP'],
    'settings.executors.discover': ['--host', 'local'],
    'settings.executors.unregister': ['E', '--host', 'local', '--registration-revision', 'registration-original'],
    'settings.executors.register': ['E', '--host', 'local', '--input', input],
    'settings.executors.hooks-inspect': ['--executor', 'E', '--host', 'local', '--runtime', 'runtime-original', '--config-revision', 'configuration-original', '--workspace', _historyFixturePath('workspace')],
    'settings.executors.hooks-update': ['--executor', 'E', '--host', 'local', '--runtime', 'runtime-original', '--config-revision', 'configuration-original', '--workspace', _historyFixturePath('workspace')],
    'settings.providers.hooks-list': ['--host', 'local', '--provider', 'grok'],
    'settings.providers.hooks-inspect': ['--host', 'local', '--provider', 'grok', '--runtime', 'runtime-original', '--scope', 'a'.repeat(64), '--scope-revision', 'b'.repeat(64)],
    'settings.providers.hooks-update': ['--host', 'local', '--provider', 'grok', '--runtime', 'runtime-original', '--scope', 'a'.repeat(64), '--scope-revision', 'b'.repeat(64)],
    'toolkit.install': ['TOOL', '--path', input],
    'settings.channels.header.inspect': [],
    'settings.channels.header.configure': ['--adapter','example','--input','-'],
    'settings.goals.common-actions.inspect': [],
    'settings.goals.common-actions.configure': ['--input','-'],
    'runtime.owner.identity': [],
    'terminal.mounted.request': ['--region', ids.region, '--runtime', 'receiver', '--program', 'editor', '--operation-id', 'OP'],
    'terminal.mounted.inspect': ['--operation-id', 'OP'],
    'terminal.mounted.review': ['--operation-id', 'OP', '--request-digest', 'a'.repeat(64), '--decision', 'reject'],
    'terminal.input': ['--input', '-'], 'terminal.interrupt': ['--input', '-'], 'terminal.stop': ['--input', '-'],
    'terminal.operation.inspect': ['--host', 'local', '--run', 'RUN', '--operation-id', 'OP'],
    'terminal.ls': ['--host', 'local'],
    'terminal.inspect': ['--host', 'local', '--runtime', 'runtime-original', '--run', 'RUN'],
    'terminal.output': ['--host', 'local', '--runtime', 'runtime-original', '--run', 'RUN'],
    'connection.receiver.recover': ['--input', '-', '--runtime', 'runtime-original'], 'connection.receiver.inspect': ['--operation-id', 'receiver-original', '--runtime', 'runtime-original'],
    'connection.api.identities': ['--session', 'SID'], 'connection.api.request': ['--input', '-'], 'connection.api.inspect': ['--operation-id', 'OP'],
    'connection.reply': ['--source', 'MID', '--operation-id', 'OP', '--text', 'The original answer'],
    'connection.reply.inspect': ['--source', 'MID', '--operation-id', 'OP'],
    'app.mobile.snapshot.read': ['--input', '-'],
    'app.mobile.assets.inspect': ['--input', '-'], 'app.mobile.assets.activate': ['--input', '-'],
    'agent.learning.prepare': ['--input', '-'], 'agent.learning.ls': ['--input', '-'], 'agent.learning.inspect': ['--input', '-'],
    'agent.learning.propose': ['--input', '-'], 'agent.learning.revise': ['--input', '-'], 'agent.learning.continue': ['--input', '-'],
    'system.metrics.host-profile.capture': ['--host', 'local', '--runtime', 'runtime-original', '--owner', 'owner-original', '--pid', '123', '--duration-ms', '1000'],
    'runtime.network.inspect': ['--runtime', 'runtime-original', '--owner', 'owner-original'],
    'space.mote.connection.create': ['--input', '-'], 'space.mote.connection.sync': ['--input', '-'], 'space.mote.connection.advance': ['--input', '-'], 'space.mote.connection.inspect': ['--operation-id', 'mote-original'], 'space.mote.connection.ls': ['--input', '-'],
    'connection.metadata.get': ['--input', '-'], 'connection.metadata.refresh': ['--input', '-'], 'connection.metadata.clear': ['--input', '-'], 'connection.metadata.ls': ['--connection', 'metadata-connection', '--kind', 'actor'],
    'connection.profile.get': ['--connection', 'profile-connection', '--revision', '1'], 'connection.profile.inspect': ['--operation-id', 'profile-original'], 'connection.profile.ls': ['--connection', 'profile-connection'],
    'connection.enrollment.begin': ['--input', '-'], 'connection.enrollment.advance': ['--input', '-'], 'connection.enrollment.inspect': ['--operation-id', 'enroll-original'], 'connection.enrollment.ls': [],
    'connection.setup.begin': ['--input', '-'], 'connection.setup.advance': ['--input', '-'], 'connection.setup.inspect': ['--operation-id', 'setup-original'], 'connection.setup.ls': ['--connection', 'setup-connection'],
    'connection.service.get': [], 'connection.service.configure': ['--input', '-'], 'connection.service.inspect': ['--operation-id', 'service-original'],
    'connection.diagnose': ['--host', 'local', '--session', 'SID'],
    'connection.ls': [], 'connection.inspect': ['--connection', 'connection-a'], 'connection.configure': ['--input', '-'], 'connection.test': ['--connection', 'connection-a'],
    'agent.posture.inspect': ['--host', 'local', '--session', 'SID', '--run', 'RUN'],
    'agent.posture.set': ['--input', '-'],
    'agent.interaction.respond': ['--input', '-'],
    'agent.interaction.inspect': ['--session', 'SID', '--operation-id', 'RESPONSE'],
    whoami: [], 'agent.ls': [], 'agent.inspect': ['--session', ids.agent], 'agent.refresh': ['--session', ids.agent],
    'agent.native.confirm': ['--input', '-'],
    'agent.native.history': ['--input', '-'],
    'agent.native.history.resource': ['--input', '-'],
    'agent.native.ls': ['--host', 'local', '--executor', 'codex'],
    'agent.context': ['--host', 'local', '--session', ids.agent],
    'message.pending.ls': ['--session', ids.agent],
    'message.pending.edit': ['--session', ids.agent, '--pending-id', 'PENDING', '--expected-text', 'before', '--text', '--help'],
    'message.pending.send': ['--session', ids.agent, '--pending-id', 'PENDING'],
    'message.pending.stop': ['--session', ids.agent, '--pending-id', 'PENDING'],
    'message.pending.archive': ['--session', ids.agent, '--pending-id', 'PENDING', '--expected-text', 'before'],
    'message.pending.restore': ['--session', ids.agent, '--pending-id', 'PENDING', '--expected-text', 'before'],
    'device.ls': [], 'device.link': [], 'device.hello': ['--name', 'DEVICE'], 'device.revoke': ['--device', 'DEVICE'],
    'agent.open': ['--executor', 'E', '--zone', ids.zone, '--new-tab', '--operation-id', 'BUSINESS'],
    'agent.rename': ['--session', ids.agent, '--name-revision', '0', '--name', '--help'], 'agent.view': ['--session', ids.agent],
    'agent.reopen': ['--session', ids.agent, '--retired-at', '12', '--operation-id', 'REOPEN'],
    'agent.restart': ['--session', ids.agent, '--run', 'RUN', '--operation-id', 'RESTART'],
    'agent.restart.inspect': ['--session', ids.agent, '--run', 'RUN', '--operation-id', 'RESTART'],
    'agent.stop.inspect': ['--session', ids.agent, '--run', 'RUN', '--operation-id', 'STOP'],
    'agent.reopen.check': ['--session', ids.agent, '--retired-at', '12', '--operation-id', 'REOPEN'],
    'agent.output': ['--session', ids.agent], 'agent.send': ['--to-session', ids.agent, '--text', '--help'],
    'agent.discuss': ['--agent', 'E', '--text', 'task'], 'agent.handoff': ['--to-session', ids.agent, '--task', 'T'],
    'agent.interrupt': ['--session', ids.agent], 'agent.resume': ['--session', ids.agent, '--text', 'continue'], 'agent.stop': ['--session', ids.agent],
    'agent.recovery.activity': ['--host', 'local', '--since-ms', '0'],
    'agent.role.ls': [], 'agent.role.register': ['--role', 'writer'], 'agent.role.resolve': ['--role', 'writer'],
    'space.project-topic.create': ['--space', ids.space, '--from-zone', ids.zone, '--topic', '23456789ABCD', '--title', 'Index', '--revision', '1'],
    'space.state': [], 'space.commit': ['--revision', '0'],
    'space.resolve': ['--tab', 'TAB', '--region', ids.region, '--direction', 'left'],
    'space.ls': [], 'space.inspect': ['--region', ids.region], 'space.rename': ['--tab', 'TAB', '--name-revision', '0', '--clear'],
    'space.mv': ['--from-region', ids.region, '--expect-session', ids.agent, '--zone', ids.zone, '--new-tab'],
    'space.swap': ['--region', ids.region, '--with', 'R2'],
    'space.bind': ['--zone', ids.zone, '--space', ids.space], 'space.unbind': ['--zone', ids.zone, '--space', ids.space],
    'space.focus': ['--region', ids.region], 'space.promote': ['--region', ids.region], 'space.arrange': ['--tab', 'TAB', '--balance'],
    'file.open': ['--path', '--help', '--zone', ids.zone], 'file.view': ['--region', ids.region],
    'file.history': ['--zone', ids.zone, '--path', 'saved.recall.md', '--note', 'NOTE', '--resource', JSON.stringify({ hostId: 'local', workspaceId: 'W', workspacePath: _historyFixturePath("fixture"), zoneId: ids.zone, zonePath: _historyFixturePath("fixture"), path: 'saved.recall.md' })],
    'file.restore': ['--zone', ids.zone, '--path', 'saved.recall.md', '--note', 'NOTE', '--resource', JSON.stringify({ hostId: 'local', workspaceId: 'W', workspacePath: _historyFixturePath("fixture"), zoneId: ids.zone, zonePath: _historyFixturePath("fixture"), path: 'saved.recall.md' }), '--expected-revision', 'sha256:' + 'a'.repeat(64), '--event-id', 'selected-event', '--operation-id', 'restore-original'],
    'file.undo': ['--zone', ids.zone, '--path', 'saved.recall.md', '--note', 'NOTE', '--resource', JSON.stringify({ hostId: 'local', workspaceId: 'W', workspacePath: _historyFixturePath("fixture"), zoneId: ids.zone, zonePath: _historyFixturePath("fixture"), path: 'saved.recall.md' }), '--expected-revision', 'sha256:' + 'a'.repeat(64), '--batch', 'selected-batch', '--batch-last-event', 'selected-tail', '--operation-id', 'undo-original'],
    'file.share': ['--input', input], 'file.share.inspect': ['--input', input],
    'file.format': ['--region', ids.region], 'file.build': ['--region', ids.region],
    'file.build.inspect': ['--region', ids.region, '--build', 'BUILD'], 'file.build.cancel': ['--region', ids.region, '--build', 'BUILD'],
    'terminal.open': ['--in-region', ids.region], 'browser.open': ['--url', 'https://example.org', '--in-region', ids.region],
    'browser.targets': [], 'browser.run': ['--browser', 'B', '--operation-id', 'BOP'], 'browser.history': [],
    'browser.task.assets': ['--browser', 'B'], 'browser.task.inspect': ['--browser', 'B', '--run', 'RUN'], 'browser.task.reliability': ['--browser', 'B', '--asset', 'A', '--version', '1'],
    'browser.task.parallel-continue': ['--browser','B','--operation-id','PARALLEL','--target','TARGET','--input','-'],
    'browser.task.parallel-stop': ['--browser','B','--operation-id','PARALLEL'],
    'browser.task.parallel': ['--browser','B','--asset','A','--version','1','--input','-'],
    'browser.task.parallel-inspect': ['--browser','B','--operation-id','PARALLEL'], 'browser.task.parallel-list': ['--browser','B'],
    'browser.task.run': ['--browser', 'B', '--asset', 'A', '--version', '1'], 'browser.task.stop': ['--browser', 'B', '--run', 'RUN'],
    'browser.task.batch': ['--browser', 'B', '--asset', 'A', '--version', '1'], 'browser.task.batch-stop': ['--browser', 'B', '--batch', 'BATCH'],
    'browser.inspect': ['--operation-id', 'BOP'], 'browser.stop': ['--operation-id', 'BOP'],
    'browser.follow': ['--operation-id', 'BOP'], 'browser.replay': ['--browser', 'B', '--operation-id', 'BOP', '--preview'],
    'goal.ls': [], 'goal.inspect': ['--goal', ids.goal], 'goal.create': ['--title', 'Task', '--project', 'P', '--risk', 'low', '--confirm', 'user'],
    'goal.update': ['--goal', ids.goal, '--description', '--help'], 'goal.delete': ['--goal', ids.goal, '--confirm', 'delete'],
    'goal.assign': ['--goal', ids.goal, '--assignees', '["SID"]'], 'goal.start': ['--goal', ids.goal], 'goal.handoff': ['--goal', ids.goal],
    'goal.discuss': ['--goal', ids.goal, '--mode', 'open'], 'goal.confirm': ['--goal', ids.goal, '--revision', '1'], 'goal.accept': ['--goal', ids.goal, '--revision', '1', '--submission', 'report'],
    'goal.decision': ['--goal', ids.goal, '--operation-id', 'decision-op', '--input', '-'],
    'goal.close': ['--goal', ids.goal, '--basis', 'original-basis', '--reason', 'Work stopped', '--operation-id', 'close-operation'],
    'goal.focus': ['--goal', ids.goal], 'goal.link-session': ['--goal', ids.goal, '--session', ids.agent],
    'goal.link-project': ['--goal', ids.goal, '--project', 'P'], 'goal.decisions': ['--goal', ids.goal], 'goal.activity': [],
    'goal.activity.append': ['--goal', ids.goal, '--kind', 'review', '--message', 'Original evidence', '--operation-id', 'ACTIVITY'],
    'goal.activity.history': ['--goal', ids.goal],
    'git.review': ['--workspace','W','--host','local','--workspace-path','/fixture','--url','https://review.example/team/project/request/9'],
    'git.compare': ['--workspace','W','--host','local','--workspace-path','/fixture','--base','main','--target','feature','--mode','merge-base'],
    'goal.activity.inspect': ['--goal', ids.goal, '--operation-id', 'ACTIVITY'],
    'message.inbox.handled': ['--message-id', 'MID', '--operation-id', 'OP'], 'message.inbox.handled.inspect': ['--operation-id', 'OP'],
    'message.inbox.check': ['--limit', '5'], 'message.inbox.ack': ['--generation', '3', '--reader-run', 'RUN'],
    'message.read': ['--operation-id', 'ORIGINAL', '--host', 'local'],
    'message.ls': ['--direction', 'incoming', '--host', 'local', '--participant', 'SESSION'],
    'message.dispatch.open': ['--source-message', 'M'], 'message.dispatch.inspect': ['--source-message', 'M'],
    'message.dispatch.report': ['--source-message', 'M', '--reply-message', 'REPLY', '--kind', 'worker_done'],
    'app.search': ['--mode', 'metadata', '--query', 'search'], 'app.inspect': [], 'app.snapshot': [], 'app.focus': ['--surface', 'space'], 'mote.playbook.pmo': [],
    'settings.inspect': [], 'settings.set': ['client.label', '--help'], 'settings.executors.refresh': ['E', '--host', '--help'],
    'settings.hosts.ls': [], 'settings.hosts.test': ['--help'], 'settings.workspaces.register': ['--input', input],
    'settings.browser-links.ls': [], 'settings.browser-links.forget': ['--help'],
    'system.doctor': [], 'system.endpoint': [], 'system.storage': ['--host', 'local', '--run', 'RUN'], 'system.crash-log.inspect': [], 'system.crash-log.reveal': [],
    'system.metrics.get': [], 'system.metrics.watch': [], 'system.metrics.app-memory.inspect': [], 'system.metrics.storage.inspect': []
  }
}
export function objectCliSeed(method: string, input: string): string[] {
  const found = objectCliSeedFixtures(input)[method]
  if (found) return found
  if (method.startsWith('capsule.')) return method === 'capsule.ls' || method === 'capsule.config.inspect' ? [] : ['--input', '-']
  if (method.startsWith('settings.executors.') || method.startsWith('settings.prompts.')) {
    const action = method.split('.').at(-1)
    return action === 'ls' ? [] : ['ID', ...(['create', 'update'].includes(action!) ? ['--input', input] : [])]
  }
  if (method.startsWith('toolkit.')) {
    const action = method.slice('toolkit.'.length)
    if (action === 'ls') return []
    if (action === 'action') return ['TOOL', 'ACTION', '--input', input]
    return ['TOOL', ...(['create', 'update'].includes(action) ? ['--input', input] : [])]
  }
  throw new Error(`Missing argv input for actual registered command ${method}`)
}
