import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { composeAgentDerivedAction } from '../src/agent-derived-actions.js'
import { AgentMuxError } from '../src/errors.js'
import { spatialAgentFact } from '../src/spatial-agent-open-contract.js'
import type { AgentMuxControlRequest, AgentMuxControlSettingsResourceFields } from '../src/control.js'

const native = { kind: 'provider' as const, providerId: 'claude', sessionId: 'native-original', transcriptPath: '/fixture/original.jsonl' }
const source = { agentSessionId: 'original-session', hostId: 'local', run: { runId: 'original-run' }, providerId: 'claude', executorId: 'claude',
  workspacePath: '/fixture/repo', nativeHandle: native }
const actions: Record<string, AgentMuxControlSettingsResourceFields> = {
  review: { label: 'Review this work', base: 'new-agent', instruction: 'Review the changes and list concrete bugs.', executorId: 'codex' },
  retry: { label: 'Try another approach', base: 'fork', instruction: 'Try a different design.' },
  ask: { label: 'Explain', base: 'new-agent', instruction: 'Explain the work in plain words.' },
  quotes: { label: 'Quote', base: 'new-agent', instruction: 'Cite the answer.', executorId: 'codex', skipDerivePage: true,
    inputConditions: { scope: 'excerpts', citations: true, browser: true } },
  minimum: { label: 'Compare', base: 'new-agent', instruction: 'Compare two inputs.', executorId: 'codex', sourceCount: 'both',
    inputConditions: { scope: 'references', minItems: 2 } },
  combine: { label: 'Combine results', base: 'new-agent', instruction: 'Combine the results.', executorId: 'codex', sourceCount: 'multiple' },
  summarize: { label: 'Summarize results', base: 'new-agent', instruction: 'Summarize the results.', executorId: 'codex', sourceCount: 'both',
    allowedExecutorIds: ['codex'], skipDerivePage: true, inputConditions: { scope: 'mixed', maxItems: 2 } }
}
const destination = ['--space', 'space', '--zone', 'zone', '--new-tab']
const created = { agentSessionId: 'derived-session', run: { runId: 'derived-run' }, providerId: 'codex', executorId: 'codex', workspacePath: source.workspacePath }
const credentials = { agentSessionId: source.agentSessionId, capability: 'original-derive-test-capability' }

async function harness(duplicateSource = false) {
  const root = await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'amx-derive-'))
  const opened: Array<Extract<AgentMuxControlRequest, { operation: 'agent.open' }>> = []
  const client = { readAgentSession: async (id: string) => id === source.agentSessionId ? structuredClone(source) : null,
    agentSession: (id: string) => { if (id !== source.agentSessionId) throw Object.assign(new Error('unknown'), { code: 'UNKNOWN_AGENT_SESSION' }); return structuredClone(source) },
    readAgentSessions: async () => [structuredClone(source)], sessionHistorySources: async () => [],
    authorizeRetainedAgentCaller: async (capability: string, id: string) => {
      if (capability !== credentials.capability || id !== credentials.agentSessionId) throw new AgentMuxError('Unexpected caller', 'AGENT_CAPABILITY_INVALID')
      return structuredClone(source)
    } }
  const spatialState = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  await spatialState.commit({ expectedRevision: 0, graph: {
    spaces: [{ spaceId: 'space', kind: 'folder', hostId: 'local', directoryPath: source.workspacePath, projectId: 'project', name: 'Original Project' }],
    zones: [
      { zoneId: 'zone', workspaceId: 'workspace', kind: 'home', hostId: 'local', directoryPath: source.workspacePath, branch: null },
      { zoneId: 'wrong-zone', workspaceId: 'wrong-workspace', kind: 'worktree', hostId: 'local', directoryPath: '/fixture/other', branch: 'other' }
    ],
    bindings: [{ spaceId: 'space', zoneId: 'zone' }, { spaceId: 'space', zoneId: 'wrong-zone' }],
    tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {}
  } })
  const clients = [{ hostId: 'local', client: client as never }]
  if (duplicateSource) clients.push({ hostId: 'other-host', client: {
    readAgentSession: async (id: string) => id === source.agentSessionId ? { ...source, hostId: 'other-host', workspacePath: '/fixture/other' } : null
  } as never })
  const server = new AgentMuxControlServer({ socketPath: join(root, 'owner.sock'), coreClients: () => clients, spatialState,
    execute: async request => {
      if (request.operation === 'settings.resource.get' && request.resource === 'derived-actions') {
        const value = request.id !== undefined ? actions[request.id] : undefined
        if (!value) throw Object.assign(new Error(`Derived action “${request.id}” does not exist.`), { code: 'SETTING_RESOURCE_NOT_FOUND' })
        return { operation: request.operation, resource: 'derived-actions', item: { id: request.id!, value } }
      }
      if (request.operation !== 'agent.open') throw new Error(`Unexpected ${request.operation}`)
      opened.push(request)
      const content = request.content
      const session = content.kind === 'fork-agent' ? { ...created, providerId: 'claude', executorId: 'claude', forkedFrom: content.source }
        : { ...created, executorId: content.kind === 'new-agent' ? content.executorId : created.executorId }
      return { operation: 'agent.open', requestId: request.requestId, outcome: 'opened', from: null, to: null, agent: spatialAgentFact(session as never, 'local'), resource: null,
        save: { layoutApplied: true, clientStateWritten: true, storageFlushRequested: true, diskDurability: 'unconfirmed', reason: null }, issues: [] }
    } })
  await server.start()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  const openParams = async (args: string[]) => (await parseAgentMuxCliInvocation(['agent', 'open', ...args, ...destination])).params as never
  const open = async (...args: string[]) => rpc.call('agent.open', await openParams(args))
  const openManaged = async (...args: string[]) => rpc.call('agent.open', await openParams(args), { credentials })
  return { root, endpoint: server.path, rpc, opened, open, openManaged, openWrong: async () => rpc.call('agent.open', (await parseAgentMuxCliInvocation(['agent', 'open', '--derive', 'review', '--from-session', source.agentSessionId,
    '--space', 'space', '--zone', 'wrong-zone', '--new-tab'])).params as never), close: async () => { await rpc.dispose(); await server.stop(); await rm(root, { recursive: true, force: true }) } }
}

describe('agent open --derive', () => {
  it('parses one exact shorthand and refuses mixed or resource-creating forms', async () => {
    const invocation = await parseAgentMuxCliInvocation(['agent', 'open', '--derive', 'review', '--from-session', 'original-session', '--operation-id', 'derive-once', ...destination])
    expect(invocation.params).toEqual({ operationId: 'derive-once', content: { kind: 'derived-action', actionId: 'review', source: { agentSessionId: 'original-session' } },
      destination: { spaceId: 'space', zoneId: 'zone', newTab: true }, focus: false })
    for (const extra of [['--prompt', 'x'], ['--session', 's'], ['--fork-from', 's'], ['--new-zone']]) {
      await expect(parseAgentMuxCliInvocation(['agent', 'open', '--derive', 'review', '--from-session', 'original-session', ...extra, ...destination])).rejects.toThrow()
    }
    await expect(parseAgentMuxCliInvocation(['agent', 'open', '--derive', 'review', ...destination])).rejects.toThrow()
    await expect(parseAgentMuxCliInvocation(['agent', 'open', '--executor', 'codex', '--from-session', 'original-session', ...destination])).rejects.toThrow('--from-session requires --derive')
    expect(agentMuxCommandHelp('agent.open')).toContain('--derive ACTION --from-session')
    expect(agentMuxCommandHelp('agent.open', 'full')).toContain('Multiple-only actions require an explicit selection of several source Agents. This command accepts one source.')
    expect(agentMuxCommandHelp('settings.derived-actions.create')).toContain('sourceCount?: single|multiple|both')
    expect(agentMuxCommandHelp('settings.derived-actions.create')).toContain('inputConditions')
    expect(agentMuxCommandHelp('agent.open', 'full')).toContain('one conversation reference')
  })

  it('rejects a multiple-only action at the single-source public entry before dispatch, while both remains available', async () => {
    const h = await harness()
    try {
      for (const name of ['combine', 'quotes', 'minimum']) {
        await expect(h.open('--derive', name, '--from-session', source.agentSessionId)).rejects.toMatchObject({ code: 'INVALID_DERIVED_ACTION' })
      }
      await expect(h.openManaged('--derive', 'quotes', '--from-session', source.agentSessionId, '--executor', 'codex'))
        .rejects.toMatchObject({ code: 'INVALID_DERIVED_ACTION' })
      expect(h.opened).toHaveLength(0)
      await h.open('--derive', 'summarize', '--from-session', source.agentSessionId, '--operation-id', 'derive-summarize')
      expect(h.opened).toHaveLength(1)
      expect(h.opened[0]).toMatchObject({ requestId: 'derive-summarize', content: { kind: 'new-agent', executorId: 'codex' } })
    } finally { await h.close() }
  })

  it('uses the authenticated source Host for a managed caller when two Hosts retain the same Session ID', async () => {
    const h = await harness(true)
    try {
      await expect(h.open('--derive', 'review', '--from-session', source.agentSessionId)).rejects.toMatchObject({ code: 'AMBIGUOUS_AGENT_SESSION' })
      await expect(h.openManaged('--derive', 'review', '--from-session', 'another-session')).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
      expect(h.opened).toHaveLength(0)
      await expect(h.openManaged('--derive', 'review', '--from-session', source.agentSessionId)).resolves.toMatchObject({ outcome: 'opened' })
      expect(h.opened).toHaveLength(1)
      expect(h.opened[0]?.caller?.agentSessionId).toBe(source.agentSessionId)
    } finally { await h.close() }
  })

  it('discovers scope and enforces it through the compiled CLI at the original endpoint', async () => {
    const h = await harness()
    try {
      await expect(h.rpc.call('settings.derived-actions.inspect', { id: 'combine' })).resolves.toMatchObject({ item: { id: 'combine', value: { sourceCount: 'multiple' } } })
      const core = resolve(import.meta.dirname, '..'), cli = join(h.root, 'amux.mjs')
      await symlink(join(core, 'node_modules'), join(h.root, 'node_modules'))
      await build({ entryPoints: [join(core, 'src/agentmux.ts')], outfile: cli, bundle: true, packages: 'external', format: 'esm', platform: 'node' })
      const { AGENTMUX_AGENT_SESSION_ID: _session, AGENTMUX_AGENT_CAPABILITY: _capability, ...env } = process.env
      const run = (...args: string[]) => promisify(execFile)(process.execPath, [cli, '--endpoint', 'unix:' + h.endpoint, ...args], { env })
      const guide = await run('--help', '--full', 'agent', 'open')
      expect(guide.stdout).toContain('settings derived-actions inspect ACTION')
      const help = await run('settings', 'derived-actions', 'update', '--help')
      expect(help.stdout).toContain('Use [] to clear handoffDefaults.')
      expect(help.stdout).toContain('Set sourceCount to single, multiple or both.')
      expect(help.stdout).toContain('inputConditions')
      await expect(h.rpc.call('settings.derived-actions.inspect', { id: 'quotes' })).resolves.toMatchObject({
        item: { value: { inputConditions: { scope: 'excerpts', browser: true } } }
      })
      const quotes = await run('settings', 'derived-actions', 'inspect', 'quotes')
      expect(JSON.parse(quotes.stdout)).toMatchObject({ ok: true, result: { item: { value: { inputConditions: { scope: 'excerpts', citations: true, browser: true } } } } })
      const blocked = await run('agent', 'open', '--derive', 'quotes', '--from-session', source.agentSessionId, ...destination).catch(error => error)
      expect(blocked.code).toBe(1)
      expect(JSON.parse(blocked.stderr)).toMatchObject({ ok: false, error: { code: 'INVALID_DERIVED_ACTION' } })
      const inspect = await run('settings', 'derived-actions', 'inspect', 'combine')
      expect(JSON.parse(inspect.stdout)).toMatchObject({ ok: true, result: { item: { id: 'combine', value: { sourceCount: 'multiple' } } } })
      const refusal = await run('agent', 'open', '--derive', 'combine', '--from-session', source.agentSessionId, ...destination).catch(error => error)
      expect(refusal.code).toBe(1)
      expect(JSON.parse(refusal.stderr)).toMatchObject({ ok: false, error: { code: 'INVALID_DERIVED_ACTION' } })
      expect(h.opened).toHaveLength(0)
      const scoped = await run('settings', 'derived-actions', 'inspect', 'summarize')
      expect(JSON.parse(scoped.stdout)).toMatchObject({ ok: true, result: { item: { value: { allowedExecutorIds: ['codex'], executorId: 'codex', skipDerivePage: true } } } })
      const outside = await run('agent', 'open', '--derive', 'summarize', '--from-session', source.agentSessionId, '--executor', 'claude', ...destination).catch(error => error)
      expect(outside.code).toBe(1)
      expect(JSON.parse(outside.stderr)).toMatchObject({ ok: false, error: { code: 'INVALID_DERIVED_ACTION' } })
      expect(h.opened).toHaveLength(0)
      const accepted = await run('agent', 'open', '--derive', 'summarize', '--from-session', source.agentSessionId, '--operation-id', 'derive-cli-once', ...destination)
      expect(JSON.parse(accepted.stdout)).toMatchObject({ ok: true, operationId: 'derive-cli-once', result: { agent: { agentSessionId: created.agentSessionId } } })
      expect(h.opened.map(request => request.requestId)).toEqual(['derive-cli-once'])
    } finally { await h.close() }
  }, 25000)

  it('expands a saved new-agent action with the same Core prompt the App sends, and a fork action into a native fork', async () => {
    const h = await harness()
    try {
      await h.open('--derive', 'review', '--from-session', 'original-session', '--operation-id', 'derive-review')
      expect(h.opened[0]).toMatchObject({ requestId: 'derive-review', content: { kind: 'new-agent', executorId: 'codex' }, destination: { spaceId: 'space', zoneId: 'zone', newTab: true } })
      expect(h.opened[0]!.content).toEqual({ kind: 'new-agent', executorId: 'codex',
        derivedFrom: { agentSessionId: source.agentSessionId, expectedRun: source.run },
        prompt: composeAgentDerivedAction({ instruction: actions.review!.instruction as string },
          { hostId: 'local', agentSessionId: source.agentSessionId, executorId: source.executorId }) })
      await expect(h.openWrong()).rejects.toMatchObject({ code: 'SPACE_RESOURCE_CHANGED' })
      expect(h.opened).toHaveLength(1)
      // An explicit --executor wins over the action's default Agent.
      await h.open('--derive', 'review', '--from-session', 'original-session', '--executor', 'claude')
      expect(h.opened.at(-1)!.content).toMatchObject({ kind: 'new-agent', executorId: 'claude' })
      await h.open('--derive', 'ask', '--from-session', 'original-session', '--executor', 'claude')
      expect(h.opened[2]!.content).toMatchObject({ kind: 'new-agent', executorId: 'claude' })
      await h.open('--derive', 'retry', '--from-session', 'original-session')
      expect(h.opened[3]!.content).toEqual({ kind: 'fork-agent', source: { agentSessionId: 'original-session', expectedRun: source.run, expectedNativeHandle: native }, prompt: 'Try a different design.' })
    } finally { await h.close() }
  })

  it('names what is missing and starts nothing', async () => {
    const h = await harness()
    try {
      await expect(h.open('--derive', 'ask', '--from-session', 'original-session')).rejects.toThrow(/--executor/)
      await expect(h.open('--derive', 'retry', '--from-session', 'original-session', '--executor', 'codex')).rejects.toThrow(/remove --executor/)
      await expect(h.open('--derive', 'take-over', '--from-session', 'original-session', '--executor', 'codex')).rejects.toThrow(/official action/)
      await expect(h.open('--derive', 'missing', '--from-session', 'original-session', '--executor', 'codex')).rejects.toThrow()
      await expect(h.open('--derive', 'review', '--from-session', 'not-a-session')).rejects.toThrow()
      expect(h.opened).toHaveLength(0)
    } finally { await h.close() }
  })
})
