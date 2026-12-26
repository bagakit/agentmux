import { apiInput } from './fixtures/connection-api.js'
import { CLI_SDK_BOUNDARIES } from './helpers/cli-sdk-boundaries.js'
import { imagePng } from '../../../apps/desktop/test/fixtures/mote-identity-image.js'
import { fixtureEpoch as reshapeFixtureEpoch } from './helpers/fixture-values.js'
import { fixturePath } from './helpers/fixture-values.js'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AGENTMUX_CLI_COMMANDS, parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { AGENTMUX_RPC_CONTROL_METHODS, AGENTMUX_RPC_NATIVE_METHODS } from '../src/public-rpc.js'
import { ObjectCliProbe, objectCliSeed, objectCliSeedFixtures } from './helpers/object-cli-rpc.js'
import { parseAgentMuxSpatialGraph } from '../src/spatial-graph.js'
import { CONNECTION_SETUP_RPC_METHODS } from '../src/connection-setup-codec.js'

const fixtures: ObjectCliProbe[] = []
afterEach(async () => { for (const fixture of fixtures.splice(0)) await fixture.stop() })
async function probe(handle?: ConstructorParameters<typeof ObjectCliProbe>[0], endpoint: 'core' | 'desktop' = 'core') {
  const fixture = new ObjectCliProbe(handle); fixtures.push(fixture); await fixture.start(endpoint); return fixture
}

describe('compiled object CLI through a private RPC transport probe', () => {
  it('maps every registered public method or exact documented SDK boundary', () => {
    const commands = AGENTMUX_CLI_COMMANDS.filter(entry => !entry.local)
    const methods = commands.filter(entry => !entry.composes).map(entry => entry.rpcMethod ?? entry.method)
    expect(commands.filter(entry => entry.composes).map(entry => [entry.method, entry.composes]))
      .toEqual([['knowledge.memory', ['file.read', 'file.write', 'file.create']], ['knowledge.dream', ['file.read']],
        ['knowledge.correct', ['file.read', 'file.write', 'file.create']],
        ['knowledge.site.read', ['settings.inspect', 'topic.knowledge.read']],
        ['knowledge.site.write', ['settings.inspect', 'topic.knowledge.read', 'topic.create', 'topic.knowledge.write']]])
    for (const entry of commands) for (const used of entry.composes ?? []) expect(methods).toContain(used)
    // Learning approval belongs to the actual App. Mobile producer writes belong
    // to the authenticated original phone document, never an Agent CLI impersonation.
    const appOnly = new Set(['agent.learning.confirm', 'agent.learning.confirmation', 'app.mobile.assets.loaded', 'app.mobile.report'])
    for (const method of appOnly) { expect(Object.hasOwn(AGENTMUX_RPC_NATIVE_METHODS, method)).toBe(true); expect(methods).not.toContain(method) }
    const sdkOnly = new Set<string>(Object.keys(CLI_SDK_BOUNDARIES))
    const registered = [...Object.keys(AGENTMUX_RPC_CONTROL_METHODS), ...Object.keys(AGENTMUX_RPC_NATIVE_METHODS)]
    expect(sdkOnly.size).toBeGreaterThan(0)
    for (const method of sdkOnly) { expect(registered).toContain(method); expect(methods).not.toContain(method) }
    // system.endpoint is a local CLI protocol server. Deliberate SDK omissions
    // have exact reasons; readable runtime owner/network methods remain public.
    const publicMethods = registered.filter(method => method !== 'system.endpoint' && !sdkOnly.has(method))
    expect(methods.length).toBeGreaterThan(0)
    const names = AGENTMUX_CLI_COMMANDS.filter(entry => !entry.local).map(entry => entry.method)
    expect(new Set(names).size).toBe(names.length)
    expect(AGENTMUX_CLI_COMMANDS.filter(entry => entry.rpcMethod).map(entry => [entry.method, entry.rpcMethod])).toEqual([
      ['mesh.code', 'settings.mesh.inspect'], ['file.ls', 'file.list'], ['browser.viewport', 'browser.run'],
      ['browser.capture', 'browser.run'], ['goal.plan.append', 'goal.plan.revise'], ['toolkit.install', 'toolkit.create']
    ])
    expect([...new Set(methods)].sort()).toEqual(publicMethods.sort())
  })

  it('routes explicit argument fixtures through the compiled CLI and records their exact coverage', async () => {
    const fixture = await probe()
    const registeredNames = new Set(AGENTMUX_CLI_COMMANDS.map(entry => entry.method))
    for (const method of Object.keys(objectCliSeedFixtures(fixture.inputPath))) expect(registeredNames.has(method), method).toBe(true)
    // Receiver commands first prove original hosting-owner locality. The probe
    // deliberately stops there; their end-to-end tests own receiver execution.
    const firstRpc = (entry: typeof AGENTMUX_CLI_COMMANDS[number]) => entry.method.startsWith('connection.receiver.')
      ? 'connection.owner.inspect' : entry.composes?.[0] ?? entry.rpcMethod ?? entry.method
    const ordinary = AGENTMUX_CLI_COMMANDS.filter(entry => !entry.local).flatMap(entry => {
      try { return [{ ...entry, argv: objectCliSeed(entry.method, fixture.inputPath) }] }
      catch (error) {
        if (error instanceof Error && error.message === `Missing argv input for actual registered command ${entry.method}`) return []
        throw error
      }
    })
    expect(ordinary.length).toBeGreaterThan(150)
    for (const method of ['agent.send', 'agent.rename', 'agent.native.confirm', 'space.commit', 'terminal.output', 'terminal.input', 'browser.task.run', 'settings.channels.header.configure', 'settings.goals.common-actions.configure'])
      expect(ordinary.some(entry => entry.method === method), method).toBe(true)
    const graph = parseAgentMuxSpatialGraph({ spaces: [], zones: [], tabs: [], regions: [], bindings: [], layouts: {}, tabLayouts: {}, resources: {} })
    const nativeSource = { nativeHandle: { kind: 'provider', providerId: 'private', sessionId: 'saved-native',
      transcriptPath: join(fixture.root, 'saved-native.jsonl') }, workspacePath: fixture.root, revision: 'a'.repeat(64) }
    const terminalIntent = { target: { hostId: 'local', runtimeId: 'native-original', run: { runId: 'RUN' } }, operationId: 'original-control', ownerInstanceId: 'native-incarnation' }
    const stdinByMethod: Record<string, string> = {
      'settings.channels.header.configure': JSON.stringify({ expected: null, visible: true }),
      'settings.goals.common-actions.configure': JSON.stringify({ expected: null, directory: { items: [], collapsed: false } }),
      'capsule.asset.read': JSON.stringify({ capsuleId: '123456789ABC', expectedRevision: 1, expectedInstanceId: '23456789ABCD', path: 'index.html', offset: 0, length: 100 }),
      'capsule.runtime.inspect': '{}',
      'capsule.runtime.start': JSON.stringify({ operationId: 'capsule-runtime-start', expectedRevision: 0 }),
      'capsule.runtime.stop': JSON.stringify({ operationId: 'capsule-runtime-stop', expectedRevision: 1, expectedRun: { runId: 'RUN' } }),
      'agent.interaction.respond': JSON.stringify({ agentSessionId: 'SID', expectedRun: { runId: 'RUN' }, operationId: 'response-original', expectedRequest: {}, response: {} }),
      'agent.posture.set': JSON.stringify({ target: { hostId: 'local', runtimeId: 'native-original', agentSessionId: 'SID', expectedRun: { runId: 'RUN' }, providerId: 'private' }, operationId: 'posture-original', controlId: 'mode', modeId: 'plan', expectedControlDigest: 'sha256:'+'a'.repeat(64) }),
      'space.mote.connection.advance': JSON.stringify({ operationId: 'mote-original' }),
      'browser.task.parallel': JSON.stringify({ operationId: 'parallel-original', targets: [{ id: 'TARGET', browserId: 'B2', profileId: 'PROFILE', parameters: {} }] }),
      'browser.task.parallel-continue': JSON.stringify({ continuationId: 'continuation-original', expectedRevision: 'a'.repeat(64), parameters: {} }),
      'goal.decision': JSON.stringify({ kind: 'withdraw', decisionId: 'original-question' }),
      'connection.api.request': JSON.stringify(apiInput),
      'connection.enrollment.advance': JSON.stringify({ operationId: 'enroll-original', ownRevision: 1, decision: { actionId: 'decision-original', kind: 'continue-authentication' } }),
      'connection.receiver.recover': JSON.stringify({ operationId: 'receiver-original', connectionId: 'connection-original', expectedRevision: 1, receiverRef: null }),
      'terminal.input': JSON.stringify({ ...terminalIntent, expectedByte: 0, dataBase64: 'YQ==' }),
      'terminal.interrupt': JSON.stringify(terminalIntent), 'terminal.stop': JSON.stringify(terminalIntent),
      'app.mobile.snapshot.read': JSON.stringify({ hostId: 'local', readId: 'a'.repeat(32) }),
      'app.mobile.assets.inspect': JSON.stringify({ hostId: 'local' }),
      'app.mobile.assets.activate': JSON.stringify({ hostId: 'local', operationId: 'original-mobile-publication',
        candidatePath: 'apps/mobile/dist', candidateDigest: 'sha256:' + 'a'.repeat(64), expectedActiveRevision: 0 }),
      'agent.learning.prepare': JSON.stringify({ operationId: 'original-learning', source: { hostId: 'local', agentSessionId: 'SID' }, executorId: 'E' }),
      'agent.learning.ls': JSON.stringify({ hostId: 'local' }),
      'agent.learning.inspect': JSON.stringify({ hostId: 'local', operationId: 'original-learning' }),
      'agent.learning.propose': JSON.stringify({ hostId: 'local', operationId: 'original-learning', expectedRevision: 1, content: 'Original bounded candidate.' }),
      'agent.learning.revise': JSON.stringify({ hostId: 'local', operationId: 'original-learning', expectedRevision: 1, content: 'Original edited candidate.' }),
      'agent.learning.continue': JSON.stringify({ hostId: 'local', operationId: 'original-learning', step: 'extraction' }),
      'capsule.inspect': JSON.stringify({ capsuleId: '123456789ABC' }),
      'capsule.resolve': JSON.stringify({ capsuleId: '123456789ABC' }),
      'capsule.create': JSON.stringify({ operationId: 'capsule-create', sourcePath: fixture.root }),
      'capsule.update': JSON.stringify({ capsuleId: '123456789ABC', operationId: 'capsule-update', expectedRevision: 1, changes: { title: 'Original page update' } }),
      'capsule.remove': JSON.stringify({ capsuleId: '123456789ABC', operationId: 'capsule-remove', expectedRevision: 1 }),
      'capsule.operation.inspect': JSON.stringify({ operationId: 'capsule-original' }),
      'capsule.config.update': JSON.stringify({ operationId: 'capsule-defaults', expectedRevision: 1, changes: { defaultMode: 'isolated' } }),
      'capsule.open': JSON.stringify({ capsuleId: '123456789ABC', operationId: 'capsule-open' }),
      'capsule.interaction.request': JSON.stringify({ capsuleId: '123456789ABC', operationId: 'capsule-question', question: 'Review this page?' }),
      'capsule.interaction.ls': JSON.stringify({ capsuleId: '123456789ABC' }),
      'capsule.interaction.inspect': JSON.stringify({ capsuleId: '123456789ABC', interactionId: '23456789ABCD' }),
      'capsule.interaction.draft': JSON.stringify({ capsuleId: '123456789ABC', interactionId: '23456789ABCD', operationId: 'capsule-draft', expectedRevision: 1, draft: 'Original answer draft' }),
      'capsule.interaction.reply': JSON.stringify({ capsuleId: '123456789ABC', interactionId: '23456789ABCD', operationId: 'capsule-reply', expectedRevision: 1, answer: 'Original answer' }),
      'space.mote.connection.create': JSON.stringify({ operationId: 'mote-original', source: {target: {spaceId: 'S', zoneId: 'Z', expectedResource: {hostId: 'local', workspaceId: 'W', workspacePath: fixture.root}}, preparedFrom: null}, desired: {name: 'Prepared bot', description: '', avatar: {pngDataUrl: 'data:image/png;base64,'+imagePng().toString('base64')}}, adapterId: 'sample', domain: 'chat.example' }),
      'space.mote.connection.sync': JSON.stringify({ operationId: 'mote-original', source: {target: {spaceId: 'S', zoneId: 'Z', expectedResource: {hostId: 'local', workspaceId: 'W', workspacePath: fixture.root}}, preparedFrom: null}, connection: {connectionId: 'original', application: {domain: 'chat.example', appId: 'app'}}, expectedConnectionRevision: 1, desired: {name: 'Prepared bot', description: ''} }),
      'space.mote.connection.ls': JSON.stringify({ target: {spaceId: 'S', zoneId: 'Z', expectedResource: {hostId: 'local', workspaceId: 'W', workspacePath: fixture.root}} }),
      'space.mote.chat.diagnose': JSON.stringify({ target: {spaceId: 'S', zoneId: 'Z', expectedResource: {hostId: 'local', workspaceId: 'W', workspacePath: fixture.root}} }),
      'connection.metadata.get': JSON.stringify({ connectionId: 'metadata-connection', subject: { kind: 'conversation', externalConversationId: 'original-group' } }),
      'connection.metadata.refresh': JSON.stringify({ connectionId: 'metadata-connection', expectedConnectionRevision: 1, subject: { kind: 'conversation', externalConversationId: 'original-group' } }),
      'connection.metadata.clear': JSON.stringify({ connectionId: 'metadata-connection', expectedConnectionRevision: 1, subject: { kind: 'conversation', externalConversationId: 'original-group' }, expectedCacheRevision: 'cache-revision' }),
      'connection.enrollment.begin': JSON.stringify({ operationId: 'enroll-original', connectionId: 'connection-new', adapterId: 'sample', domain: 'chat.example', label: 'Team', preset: { name: 'Original bot', avatar: { pngDataUrl: 'data:image/png;base64,' + imagePng().toString('base64') } } }),
      'connection.setup.begin': JSON.stringify({ operationId: 'setup-original', connectionId: 'setup-connection', expectedConnectionRevision: 1, goal: { kind: 'agent-conversation', interaction: 'cards' } }),
      'connection.setup.advance': JSON.stringify({ operationId: 'setup-original', expectedRevision: 4, decision: { actionId: 'setup-original-action', value: 'continue' } }),
      'connection.service.configure': JSON.stringify({ operationId: 'service-original', expectedRevision: 0, service: { enabled: false } }),
      'connection.configure': JSON.stringify({ operationId: 'connection-save', expectedRevision: null, connection: { connectionId: 'connection-a', adapterId: 'sample', application: { domain: 'chat.example', appId: 'app-a' }, label: 'Team', enabled: true, credentialRef: 'credential-a' } }),
      'agent.native.history': JSON.stringify({ hostId: 'local', executorId: 'private', source: nativeSource }),
      'agent.native.history.resource': JSON.stringify({ hostId: 'local', executorId: 'private', nativeSource,
        source: { providerId: 'private', nativeSessionId: 'saved-native' }, recordId: 'original-record',
        partIndex: 0, expectedReference: 'native:image' }),
      'agent.native.confirm': JSON.stringify({ agentSessionId: 'SID', expectedRun: { runId: 'RUN' },
        expectedNativeHandle: { kind: 'provider', providerId: 'private', sessionId: 'before' },
        candidateNativeHandle: { kind: 'provider', providerId: 'private', sessionId: 'current' }, expectedObservationAt: reshapeFixtureEpoch(0, 0, 1), operationId: 'NATIVE' }),
      'space.commit': JSON.stringify(graph),
      'browser.task.batch': JSON.stringify({ parameters: { fresh: 'input' }, items: [{ id: 'ITEM', parameters: { fresh: 'item' } }] }),
      'browser.task.run': JSON.stringify({ fresh: 'input' })
    }
    const routeFailures: Array<{ method: string; code: number | null; stderr: string }> = []
    for (const entry of ordinary) {
      const selector = entry.method.startsWith('terminal.mounted.') ? ['--endpoint', 'unix:' + fixture.socketPath] : []
      const result = await fixture.run([...selector, ...entry.method.split('.'), ...entry.argv], stdinByMethod[entry.method] ?? 'return await snapshot()')
      const reply = result.stderr ? JSON.parse(result.stderr) : null
      if (result.code !== 1 || reply?.ok !== false || reply?.operation !== entry.method || reply?.error?.code !== 'CLI_ROUTE_PROBE')
        routeFailures.push({ method: entry.method, code: result.code, stderr: result.stderr })
    }
    expect(routeFailures).toEqual([])
    expect(fixture.requests.map(request => request.method)).toEqual(ordinary.map(firstRpc))
    if (process.env.AGENTMUX_CLI_ROUTING_EVIDENCE) await writeFile(process.env.AGENTMUX_CLI_ROUTING_EVIDENCE, JSON.stringify({
      schema: 'agentmux.cli-routing-coverage.v1',
      proved: ordinary.map(entry => ({ command: entry.method, canonicalRpcMethod: entry.rpcMethod ?? entry.method, observedRpcMethod: firstRpc(entry), coverage: entry.method.startsWith('connection.receiver.') ? 'hosting-owner-preflight' : 'direct-error-routing' })),
      notCoveredByThisTransportTest: AGENTMUX_CLI_COMMANDS.filter(entry => !entry.local && !ordinary.some(sample => sample.method === entry.method)).map(entry => entry.method),
      qualification: 'Private transport/error routing only; not business success, authorization or end-to-end owner proof.'
    }, null, 2) + '\n')
    for (const request of fixture.requests) {
      expect(request).toMatchObject({ jsonrpc: '2.0', id: expect.anything(), method: expect.any(String), params: expect.any(Object) })
      expect(Object.keys(request).sort()).toEqual(['id', 'jsonrpc', 'method', 'params'])
      expect(request.params).not.toHaveProperty('schemaVersion')
      expect(request.params).not.toHaveProperty('requestId')
      if (request.params.operationId !== undefined) expect(request.id).not.toBe(request.params.operationId)
    }
    for (const method of ['agent.reopen', 'agent.reopen.check']) {
      expect(fixture.requests.find(request => request.method === method)?.params).toEqual({ agentSessionId: 'SID', expectedRetiredAt: reshapeFixtureEpoch(0, 0, 12), operationId: 'REOPEN' })
    }
    expect(fixture.requests.find(request => request.method === 'space.commit')?.params).toEqual({ expectedRevision: 0, graph })
    expect(fixture.requests.find(request => request.method === 'space.resolve')?.params).toEqual({ tabId: 'TAB', regionId: 'R', direction: 'left' })
    expect(fixture.requests.find(request => request.method === 'browser.run')?.params).toMatchObject({ operationId: 'BOP', code: 'return await snapshot()' })
    expect(fixture.requests.find(request => request.method === 'browser.task.run')?.params).toEqual({ browserId: 'B', assetId: 'A', version: 1, parameters: { fresh: 'input' } })
  }, 120_000)

  it('routes mounted Terminal requests and original user reviews to the source Desktop with the original caller and operation', async () => {
    const fixture = await probe(undefined, 'desktop')
    const managed = { AGENTMUX_AGENT_SESSION_ID: 'requester', AGENTMUX_AGENT_CAPABILITY: 'probe',
      AGENTMUX_RPC_ENDPOINT: 'unix:' + join(fixture.root, 'control.sock') }
    const invoke = (action: string, env: NodeJS.ProcessEnv, selector: string[] = []) =>
      fixture.run([...selector, 'terminal', 'mounted', action, ...objectCliSeed('terminal.mounted.' + action, fixture.inputPath)], '', env)
    for (const [action, env] of [['request', managed], ['inspect', managed], ['inspect', {}], ['review', {}]] as const) {
      const result = await invoke(action, env)
      expect(JSON.parse(result.stderr)).toMatchObject({ operationId: 'OP', error: { code: 'CLI_ROUTE_PROBE' } })
    }
    const caller = { agentSessionId: 'requester', capability: 'probe' }
    expect(fixture.requests.map(({ method, params }) => ({ method, params }))).toEqual([
      { method: 'terminal.mounted.request', params: { caller, operationId: 'OP', regionId: 'R', expectedRuntimeId: 'receiver', program: 'editor' } },
      { method: 'terminal.mounted.inspect', params: { caller, operationId: 'OP' } },
      { method: 'terminal.mounted.inspect', params: { operationId: 'OP' } },
      { method: 'terminal.mounted.review', params: { operationId: 'OP', requestDigest: 'a'.repeat(64), decision: 'reject' } }
    ])
    for (const result of [await invoke('request', managed, ['--source-host', 'other']),
      await invoke('inspect', {}, ['--endpoint', 'ssh://other']), await invoke('review', { AGENTMUX_RPC_ENDPOINT: 'ssh://other' })]) {
      expect(JSON.parse(result.stderr)).toMatchObject({ operationId: 'OP', error: { code: 'INVALID_CLI_ARGUMENT' } })
    }
    expect(fixture.requests).toHaveLength(4)
  })

  it('requires exact mounted Terminal inputs without command text, caller overrides or a generated operation', async () => {
    const parse = (action: string, ...args: string[]) => parseAgentMuxCliInvocation(['terminal', 'mounted', action, ...args])
    const target = ['--region', 'R', '--runtime', 'receiver', '--program']
    const operation = ['--operation-id', 'OP']
    for (const program of ['tool arg', '/tool', 'tool|other', 'tool;other', '$(tool)', 't'.repeat(129)])
      await expect(parse('request', ...target, program, ...operation)).rejects.toThrow()
    await expect(parse('request', ...target, 'tool')).rejects.toThrow()
    await expect(parse('request', ...target, 'tool', ...operation, '--command', 'other')).rejects.toThrow()
    await expect(parse('inspect')).rejects.toThrow()
    await expect(parse('inspect', ...operation, '--caller', 'other')).rejects.toThrow()
    const review = ['--request-digest', 'a'.repeat(64), '--decision', 'approve']
    await expect(parse('review', ...review)).rejects.toThrow()
    await expect(parse('review', ...operation, '--decision', 'approve')).rejects.toThrow()
    await expect(parse('review', ...operation, '--request-digest', 'short', '--decision', 'approve')).rejects.toThrow()
    await expect(parse('review', ...operation, '--request-digest', 'a'.repeat(64), '--decision', 'yes')).rejects.toThrow()
    expect((await parse('review', ...operation, ...review)).params).toEqual({ operationId: 'OP', requestDigest: 'a'.repeat(64), decision: 'approve' })
  })

  it('routes saved-application management registrations through the compiled CLI with exact original inputs', async () => {
    const fixture = await probe()
    const entries = AGENTMUX_CLI_COMMANDS.filter(entry => entry.method.startsWith('connection.setup.'))
    const methods = entries.map(entry => entry.method)
    const ownerMethods = Object.keys(CONNECTION_SETUP_RPC_METHODS)
    expect(ownerMethods.length).toBeGreaterThan(0)
    expect(methods.length).toBeGreaterThan(0)
    expect(new Set(methods).size).toBe(methods.length)
    expect([...methods].sort()).toEqual([...ownerMethods].sort())
    expect(entries.every(entry => !entry.local && !entry.stream)).toBe(true)
    const input = { operationId: 'setup-original', connectionId: 'setup-connection', expectedConnectionRevision: 1,
      goal: { kind: 'agent-conversation', interaction: 'cards' } }
    const paramsByMethod: Record<string, object> = {
      'connection.setup.begin': input,
      'connection.setup.advance': { operationId: input.operationId, expectedRevision: 4, decision: { actionId: 'setup-original-action', value: 'continue' } },
      'connection.setup.inspect': { operationId: input.operationId },
      'connection.setup.ls': { connectionId: input.connectionId }
    }
    for (const entry of entries) {
      expect(paramsByMethod).toHaveProperty(entry.method)
      const result = await fixture.run([...entry.method.split('.'), ...objectCliSeed(entry.method, fixture.inputPath)], JSON.stringify(paramsByMethod[entry.method]))
      expect(result.code, entry.method + ': ' + result.stderr).toBe(1)
      expect(JSON.parse(result.stderr)).toMatchObject({ ok: false, operation: entry.method, error: { code: 'CLI_ROUTE_PROBE' } })
    }
    expect(fixture.requests.map(request => request.method)).toEqual(methods)
    for (const request of fixture.requests) {
      expect(Object.keys(request).sort()).toEqual(['id', 'jsonrpc', 'method', 'params'])
      expect(request).toMatchObject({ jsonrpc: '2.0', id: expect.anything() })
      expect(request.params).toEqual(paramsByMethod[request.method])
      if (request.params.operationId !== undefined) expect(request.id).not.toBe(request.params.operationId)
    }
  })

  it('keeps literal option-looking text, opaque IDs, input JSON and exact business identities', async () => {
    const fixture = await probe()
    const cases = [
      ['agent', 'send', '--to-session', 'constructor', '--text', '--help', '--operation-id', 'M1'],
      ['settings', 'hosts', 'test', '--help'],
      ['settings', 'set', 'client.label', '--help'],
      ['settings', 'browser-links', 'forget', ''],
      ['space', 'inspect', '--operation-id', 'O1'],
      ['agent', 'open', '--project', 'P', '--source-workspace', 'W', '--space', 'S', '--new-zone', '--directory', ' ' + fixturePath("literal directory") + ' ', '--new-tab', '--executor', 'E', '--prompt', '--help', '--operation-id', 'OPEN'],
      ['settings', 'prompts', 'update', '--help', '--input', fixture.inputPath]
    ]
    for (const args of cases) {
      const reply = await fixture.run(args)
      expect(reply.code, reply.stderr).toBe(1)
      expect(JSON.parse(reply.stderr).error.code).toBe('CLI_ROUTE_PROBE')
    }
    expect(fixture.requests.map(request => request.params)).toEqual([
      { operationId: 'M1', sourceChannel: 'cli', target: { kind: 'agent-session', agentSessionId: 'constructor' }, text: '--help' },
      { id: '--help' }, { key: 'client.label', value: '--help' }, { input: { scheme: '' } }, { target: { operationId: 'O1' } },
      { operationId: 'OPEN', content: { kind: 'new-agent', executorId: 'E', prompt: '--help' }, destination: {
        spaceId: 'S', newTab: true, newZone: { kind: 'directory', projectId: 'P', sourceWorkspaceId: 'W', path: ' ' + fixturePath("literal directory") + ' ' }
      }, focus: false }, { id: '--help', input: { changes: { name: 'raw' }, expected: { name: 'before' } } }
    ])
    const taskArgs = ['browser', 'task', 'run', '--browser', '--help', '--asset', 'constructor', '--version', '2', '--step', '--run', '--help']
    const task = await fixture.run(taskArgs, '{"fresh":"literal $VALUE"}')
    expect(task.code).toBe(1)
    expect(JSON.parse(task.stderr).error.code).toBe('CLI_ROUTE_PROBE')
    expect(fixture.requests.at(-1)).toMatchObject({ method: 'browser.task.run', params: {
      browserId: '--help', assetId: 'constructor', version: 2, mode: 'step', runId: '--help', parameters: { fresh: 'literal $VALUE' }
    } })
    const requestCount = fixture.requests.length
    for (const stdin of ['{invalid', '{"fresh":"' + 'x'.repeat(65_536) + '"}']) {
      const rejected = await fixture.run(taskArgs, stdin)
      expect(rejected.code).toBe(1)
      expect(JSON.parse(rejected.stderr).error.code).toBe('INVALID_CLI_ARGUMENT')
    }
    expect(fixture.requests).toHaveLength(requestCount)
  })

  it('rejects removed aliases, duplicate/extra/mutually exclusive flags before contacting a service', async () => {
    const fixture = await probe()
    const invalid = [
      ['pmo', 'snapshot'], ['list', 'sessions'], ['demand', 'list'], ['inspect', '--session', 'SID'],
      ['open', 'file'], ['send', '--to-session', 'SID', '--text', 'x'], ['focus', '--surface', 'space'],
      ['roles', 'list'], ['settings', 'get'], ['settings', 'prompts', 'add', 'X'], ['toolkit', 'add', 'X'],
      ['agent', 'view', '--session', 'SID', '--request-id', 'OLD'],
      ['browser', 'operation', '--operation', 'OLD'],
      ['agent', 'open', '--executor', 'E', '--session', 'SID', '--zone', 'Z'],
      ['agent', 'open', '--executor', 'E', '--new-zone', '--directory', 'D', '--space', 'S'],
      ['agent', 'open', '--executor', 'E', '--zone', 'Z', '--project', 'P'],
      ['agent', 'rename', '--session', 'SID', '--clear', '--name', 'X'],
      ['agent', 'send', '--to-session', 'SID', '--text', 'x', '--text', 'y'],
      ['app', 'snapshot', '--bogus', 'x'], ['whoami', 'extra']
    ]
    expect(invalid.length).toBeGreaterThan(0)
    for (const args of invalid) {
      const result = await fixture.run(args)
      expect(result.code, args.join(' ')).toBe(1)
      expect(result.stdout).toBe('')
      expect(JSON.parse(result.stderr).error.code).toBe('INVALID_CLI_ARGUMENT')
    }
    expect(fixture.requests).toEqual([])
  }, 30_000)

  it('preserves authoritative typed error codes, unknown facts and candidate data', async () => {
    const candidates = [{ agentSessionId: 'A', regionIds: ['R1'] }, { agentSessionId: 'B', regionIds: ['R2'] }]
    const fixture = await probe(request => {
      if (request.method === 'agent.send') throw Object.assign(new Error('Target is ambiguous.'), { code: 'MESSAGE_TARGET_NOT_UNIQUE', candidates, details: { availability: 'unknown' } })
      return { agentSessionId: 'SID', changed: true, outcome: 'partial', override: 'Applied', nameRevision: 1, record: { id: 'original-name', operationId: 'original-name', target: { kind: 'agent-session', id: 'SID' }, before: null, requested: 'Applied', status: 'applied', actual: 'Applied', startedAt: 1, settledAt: 2, reason: null, context: { actor: { kind: 'user', id: 'original-user', verified: true }, source: 'cli', entryPoint: 'agent.rename', transport: 'unix', location: {} } }, save: {
        layoutApplied: true, clientStateWritten: false, storageFlushRequested: false, diskDurability: 'unconfirmed', reason: 'Private save failed.'
      } }
    })
    const error = await fixture.run(['agent', 'send', '--to-tab', 'TAB', '--text', 'x'])
    expect(error.code).toBe(1)
    expect(JSON.parse(error.stderr)).toMatchObject({ operation: 'agent.send', error: {
      code: 'MESSAGE_TARGET_NOT_UNIQUE', message: 'Target is ambiguous.', candidates, details: { availability: 'unknown' }
    } })
    const partial = await fixture.run(['agent', 'rename', '--session', 'SID', '--name-revision', '0', '--name', 'Applied'])
    expect(partial.code).toBe(1)
    expect(partial.stdout, partial.stderr).not.toBe('')
    expect(JSON.parse(partial.stdout)).toMatchObject({ ok: true, operation: 'agent.rename', result: {
      outcome: 'partial', override: 'Applied', save: { storageFlushRequested: false, diskDurability: 'unconfirmed' }
    } })
  })

  it('keeps an uncertain device mutation as one request and reads current facts without certifying the lost reply', async () => {
    const fixture = await probe(request => {
      if (request.method === 'device.revoke') throw Object.assign(new Error('Device mutation outcome is unconfirmed.'), { code: 'CONTROL_TIMEOUT' })
      return { hostId: 'original-host', devices: [{ deviceId: 'DEVICE', name: 'Original device', createdAt: reshapeFixtureEpoch(0, 0, 1) }], mobileAccess: { state: 'unavailable', message: 'Controlled fixture has no Host getter.' } }
    })
    const mutation = await fixture.run(['device', 'revoke', '--device', 'DEVICE'])
    expect(mutation.code).toBe(1)
    expect(JSON.parse(mutation.stderr)).toMatchObject({ operation: 'device.revoke', error: { code: 'CONTROL_TIMEOUT' } })
    expect(fixture.requests.map(request => [request.method, request.params])).toEqual([
      ['device.revoke', { deviceId: 'DEVICE' }]
    ])
    const current = await fixture.run(['device', 'ls'])
    expect(current.code, current.stderr).toBe(0)
    expect(JSON.parse(current.stdout)).toEqual({ ok: true, operation: 'device.ls', result: {
      hostId: 'original-host', devices: [{ deviceId: 'DEVICE', name: 'Original device', createdAt: reshapeFixtureEpoch(0, 0, 1) }], mobileAccess: { state: 'unavailable', message: 'Controlled fixture has no Host getter.' }
    } })
    expect(fixture.requests.map(request => request.method)).toEqual(['device.revoke', 'device.ls'])
  })

  it('renders the PMO manual without a service request or user material change', async () => {
    const fixture = await probe(() => { throw new Error('A manual must not invoke business.') })
    const soul = join(fixture.root, 'SOUL.md'), wiki = join(fixture.root, 'Wiki.md')
    await writeFile(soul, 'user soul\n'); await writeFile(wiki, 'user wiki\n')
    const result = await fixture.run(['mote', 'playbook', 'pmo'])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ operation: 'mote.playbook.pmo', result: { readOnly: true, format: 'markdown' } })
    const document = JSON.parse(result.stdout).result.document
    expect(document).toContain('PMO is a coordination role and working method')
    expect(document).toContain('amux app snapshot')
    expect(document).toContain('amux agent open')
    expect(document).not.toMatch(/\bagentmux[ \t]+/u)
    expect(document).toContain('space inspect --operation-id')
    expect(fixture.requests).toEqual([])
    expect(await readFile(soul, 'utf8')).toBe('user soul\n')
    expect(await readFile(wiki, 'utf8')).toBe('user wiki\n')
  })

  it('prints the original response then full notifications, preserving bytes/cursors and reader-only cancellation', async () => {
    // Byte/cursor, progress and snapshot framing representatives. The explicit
    // argv fixtures above cover only their own registered stream subset.
    const streamMethods = new Set(['agent.output', 'terminal.output', 'browser.follow', 'system.metrics.watch', 'toolkit.watch'])
    const streamEntries = AGENTMUX_CLI_COMMANDS.filter(entry => streamMethods.has(entry.method))
    expect(streamEntries.map(entry => entry.method).sort()).toEqual([...streamMethods].sort())
    const raw = Uint8Array.from([0xe4, 0xb8, 0xad, 0x00, 0xff])
    const pending = { state: 'pending', observedAt: null, lastSuccessAt: null, reason: null, data: null }
    const observation = { schema: 'agentmux.metrics.v1', observedAt: reshapeFixtureEpoch(0, 0, 1),
      scope: { kind: 'unix-host', hostId: 'local', hostname: 'private-host', mainPid: 1 }, window: null,
      units: { cpu: 'percent', cpuBasis: 'one-logical-core', rss: 'KiB', storage: 'bytes', cpuAggregate: '10s-reading-peak', rssAggregate: 'latest' },
      diagnostics: pending, process: pending, runTotals: null, app: pending, runtime: pending, main: pending, renderer: pending }
    const tool = { schema: 'agentmux.toolkit.v1', kind: 'script', toolId: 'TOOL',
      definition: { id: 'TOOL', revision: 'r', name: 'Fixture', icon: 'terminal', enabled: true,
        statusBar: 'icon', workspacePath: fixturePath("fixture"), script: "console.log('fixture')", args: [], actions: [] },
      state: 'idle', reason: null, admission: null, latestConfirmed: null, consumerCount: 0, sequence: 1 }
    for (const entry of streamEntries) for (const followed of entry.method === 'agent.output' || entry.method === 'terminal.output' ? [false, true] : [false]) {
      const initial = entry.method === 'terminal.output' ? { target: { hostId: 'local', runtimeId: 'runtime-original', run: { runId: 'RUN' } }, runtime: { runtimeId: 'runtime-original', instanceId: 'instance-original', buildIdentity: 'build-original', protocolVersion: 1 }, run: { runId: 'RUN', kind: 'terminal', providerId: null, executorId: null, agentSessionId: null, workspacePath: fixturePath('fixture'), pid: null, cols: null, rows: null, observedAt: 1, acceptedInputBytes: null, nativeService: null, state: 'running', latestOutputBytes: 10 }, firstAvailableByte: 5, gap: { requestedAfterByte: 0, firstAvailableByte: 5 } } : entry.method === 'agent.output'
        ? { session: { kind: 'agent', agentSessionId: 'SID', providerId: 'codex', executorId: 'codex', hostId: 'local', workspacePath: fixturePath("fixture"),
          run: { runId: 'RUN' }, retiredRuns: [], createdAt: reshapeFixtureEpoch(0, 0, 1), updatedAt: reshapeFixtureEpoch(0, 0, 1) }, run: { runId: 'RUN', state: 'running', latestOutputBytes: 10 },
          terminal: { type: 'not-requested' }, resizeRevision: 0, gap: { requestedAfterByte: 0, firstAvailableByte: 5 } }
        : entry.method === 'browser.follow' ? { runOperation: null, gap: { droppedThrough: 3 } }
        : entry.method === 'toolkit.watch' ? { toolId: 'TOOL' } : { observation }
      const data = entry.method === 'agent.output' || entry.method === 'terminal.output'
        ? { runId: 'RUN', replay: !followed, startByte: 5, endByte: 10, dataBase64: Buffer.from(raw).toString('base64') }
        : entry.method === 'browser.follow' ? { sequence: 4, event: { kind: 'fixture' } }
        : entry.method === 'toolkit.watch' ? tool : observation
      const fixture = await probe((request, socket) => {
        if (request.method === 'system.subscription.cancel') return undefined
        setTimeout(() => {
          for (const [index, event] of [
            { type: entry.method === 'agent.output' || entry.method === 'terminal.output' ? 'output' : entry.method === 'browser.follow' ? 'progress' : 'snapshot', data },
            { type: 'end', data: entry.method === 'terminal.output' ? { runId: 'RUN', state: 'running', reason: followed ? 'owner-ended' : 'replay-complete' } : { reason: 'reader-ended' } }
          ].entries()) socket.write(JSON.stringify({ jsonrpc: '2.0', method: 'system.subscription.event', params: {
            subscriptionId: 'SUB', method: entry.method, sequence: index + 1, event
          } }) + '\n')
        }, 20)
        return { subscriptionId: 'SUB', method: entry.method, initial }
      })
      const args = [...entry.method.split('.'), ...objectCliSeed(entry.method, fixture.inputPath), ...(followed ? ['--follow'] : [])]
      const result = await fixture.run(args)
      expect(result.code, entry.method + ': ' + result.stderr).toBe(0)
      const frames = result.stdout.trim().split('\n').map(line => JSON.parse(line))
      expect(frames).toHaveLength(3)
      expect(frames[0]).toEqual({ jsonrpc: '2.0', id: fixture.requests[0]!.id,
        result: { subscriptionId: 'SUB', method: entry.method, initial } })
      expect(frames.slice(1).map(frame => frame.params.sequence)).toEqual([1, 2])
      expect(frames[1].params.event.data).toEqual(data)
      if (entry.method === 'agent.output' || entry.method === 'terminal.output') {
        expect([...Buffer.from(frames[1].params.event.data.dataBase64, 'base64')]).toEqual([...raw])
        expect(fixture.requests[0]!.params.follow).toBe(followed)
      }
      expect(fixture.requests.map(request => request.method)).toEqual([entry.method, 'system.subscription.cancel'])
      expect(fixture.requests[1]!.params).toEqual({ subscriptionId: 'SUB' })
    }
  }, 30_000)
})
