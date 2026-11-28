import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import packageManifest from '../package.json' with { type: 'json' }
import { AGENTMUX_CLI_COMMANDS, agentMuxCliMatch, parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { AGENTMUX_CLI_SKILL, agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { agentMuxModuleSkill } from '../src/agentmux-cli-module-skills.js'
import { browserPageCapabilityNames } from '../src/browser-page-capability.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { AGENTMUX_AGENT_MESSAGING_GUIDANCE } from '../src/agent-messaging-guidance.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { AgentMuxError } from '../src/errors.js'

let root: string
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), 'oh-')) })
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }) })
const run = (args: readonly string[]) => runCompiledObjectCli(args, objectCliEnvironment(root))
const roots = [...new Set(AGENTMUX_CLI_COMMANDS.map(command => command.method.split('.')[0]!))]

describe('compiled object-first CLI help and discovery', () => {
  it('matches the most specific registered path and renders nested leaf help', async () => {
    const nested = AGENTMUX_CLI_COMMANDS.filter(command => AGENTMUX_CLI_COMMANDS.some(parent => command.method.startsWith(parent.method + '.')))
    expect(nested.length).toBeGreaterThan(0)
    for (const command of AGENTMUX_CLI_COMMANDS) {
      const match = agentMuxCliMatch([...command.method.split('.'), '--help'])
      expect(match?.command).toBe(command)
      expect(match?.tail).toEqual(['--help'])
    }
    for (const command of nested) {
      const help = await run([...command.method.split('.'), '--help'])
      expect(help.code, help.stderr).toBe(0)
      expect(help.stdout).toContain('Usage: amux ' + command.method.replaceAll('.', ' '))
      expect(help.stdout).toContain(command.summary)
    }
  }, 120_000)

  it('preserves exact nested params, literal data and endpoint/flag validation', async () => {
    const endpoint = 'unix:' + join(root, 'literal.sock')
    const tail = ['--session', '--help', '--retired-at', '12', '--operation-id', '--help']
    const invocation = await parseAgentMuxCliInvocation(['--endpoint', endpoint, 'agent', 'reopen', 'check', ...tail])
    expect(invocation).toMatchObject({ command: { method: 'agent.reopen.check' }, endpoint,
      params: { agentSessionId: '--help', expectedRetiredAt: _tailFixtureEpoch(0, 0, 12), operationId: '--help' } })
    const invalid = [
      ['--endpoint', endpoint, '--endpoint', endpoint, 'agent', 'reopen', 'check', ...tail],
      ['agent', 'reopen', 'check', ...tail, '--session', 'duplicate'],
      ['agent', 'reopen', 'check', ...tail, '--unknown'],
      ['agent', 'reopen', 'check', ...tail, '--args-json', '[]'],
      ['agent', 'open', '--executor', 'E', '--session', 'S', '--zone', 'Z']
    ]
    for (const args of invalid) await expect(parseAgentMuxCliInvocation(args)).rejects.toMatchObject({ code: 'INVALID_CLI_ARGUMENT' })
    await expect(parseAgentMuxCliInvocation(['unknown', 'command'])).rejects.toMatchObject({
      code: 'INVALID_CLI_ARGUMENT', message: 'Unknown command. Run amux --help.'
    })
  })

  it('routes compiled nested confirmation params through the original dispatcher and retains an unavailable owner detail', async () => {
    const detail = 'The controlled history owner is unavailable; no Session or Run is created.'
    let ownerReads = 0
    const owner = new AgentMuxControlServer({ socketPath: join(root, 'nested.sock'), coreClients: () => {
      ownerReads++
      throw new AgentMuxError('Private history observation is unavailable.', 'CONTROL_UNAVAILABLE', detail)
    } })
    const calls = vi.spyOn(AgentMuxRpcService.prototype, 'call')
    try {
      await owner.start()
      const reply = await run(['--endpoint', `unix:${owner.path}`, 'agent', 'reopen', 'check',
        '--session', '--help', '--retired-at', '12', '--operation-id', 'nested-read-only'])
      expect(reply.code).toBe(1)
      expect(reply.stdout).toBe('')
      expect(JSON.parse(reply.stderr)).toMatchObject({ ok: false, operation: 'agent.reopen.check', operationId: 'nested-read-only',
        error: { code: 'CONTROL_UNAVAILABLE', message: 'Private history observation is unavailable.', detail } })
      expect(calls).toHaveBeenCalledExactlyOnceWith('agent.reopen.check',
        { agentSessionId: '--help', expectedRetiredAt: _tailFixtureEpoch(0, 0, 12), operationId: 'nested-read-only' },
        expect.objectContaining({ transport: 'unix', principal: expect.objectContaining({ kind: 'user' }) }))
      expect(ownerReads).toBe(1)
    } finally { calls.mockRestore(); await owner.stop() }
  })

  it('discovers registered roots without unfolding unrelated branches', async () => {
    const result = await run(['--help'])
    expect(result.code, result.stderr).toBe(0)
    expect(roots.length).toBeGreaterThan(0)
    for (const module of roots) expect(result.stdout).toContain('amux ' + module)
    expect(result.stdout).not.toContain('amux agent native history resource')
    expect(agentMuxCommandHelp('agent')).toContain('amux agent native')
    expect(agentMuxCommandHelp('agent')).not.toContain('amux agent native history resource')
    expect(agentMuxCommandHelp('agent.native')).toContain('amux agent native history')
  })

  it.each(roots)('discovers every exact leaf through the compiled %s module', async module => {
    const commands = AGENTMUX_CLI_COMMANDS.filter(command => command.method.split('.')[0] === module)
    expect(commands.length).toBeGreaterThan(0)
    if (commands.some(command => command.method.includes('.'))) {
      const help = await run([module, '--help'])
      expect(help.code, help.stderr).toBe(0)
      expect(help.stdout).toContain('amux ' + module + ' ')
    }
    for (const command of commands) {
      const spelling = command.method.replaceAll('.', ' ')
      const leaf = await run(['--help', ...command.method.split('.')])
      expect(leaf.code, command.method + ': ' + leaf.stderr).toBe(0)
      expect(leaf.stdout).toContain('Usage: amux ' + spelling)
      expect(leaf.stdout).toContain(command.summary)
    }
  }, 120_000)

  it('prints the actual module directory without retired aliases and reads Agent details on demand', async () => {
    const result = await run(['--skill'])
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe(AGENTMUX_CLI_SKILL.trim())
    expect(result.stdout).toMatch(/^---\nname: amux\n/u)
    expect(result.stdout).not.toMatch(/\bagentmux[ \t]+/u)
    expect(AGENTMUX_CLI_COMMANDS.length).toBeGreaterThan(0)
    expect(roots.length).toBeGreaterThan(0)
    for (const root of roots) expect(result.stdout).toContain(`amux ${root} --skill`)
    for (const old of ['amux pmo ', 'amux list ', 'amux demand ', 'amux open ', 'amux send ', 'amux roles ', 'amux toolkit add ', 'amux settings get ']) {
      expect(result.stdout).not.toContain(old)
    }
    expect(result.stdout).toContain('amux focus --skill')
    expect(agentMuxCommandHelp('focus')).toContain('amux focus read')
    expect(result.stdout).not.toContain('--request-id')
    const agent = await run(['agent', '--skill'])
    expect(agent.code, agent.stderr).toBe(0)
    expect(agent.stdout).toContain('agent open --help')
    expect(agentMuxCommandHelp('agent.open', 'full')).toContain('--project PROJECT')
    expect(agentMuxCommandHelp('agent.open', 'full')).toContain('--source-workspace WORKSPACE')
    expect(result.stdout).not.toContain(AGENTMUX_AGENT_MESSAGING_GUIDANCE)
    expect(agentMuxCommandHelp('agent.send')).not.toContain(AGENTMUX_AGENT_MESSAGING_GUIDANCE)
    expect(agentMuxModuleSkill('message')).toContain(AGENTMUX_AGENT_MESSAGING_GUIDANCE)
  })

  it('keeps wire and business identities, partial writes, caret and manual boundaries explicit', async () => {
    const brief = await run(['--help', 'agent', 'send'])
    expect(brief.stdout).toContain('amux --help --full agent send')
    expect(brief.stdout).not.toContain('RPC ids correlate transport')
    const result = await run(['--help', '--full', 'agent', 'send'])
    expect(result.stdout).toContain('RPC ids correlate transport')
    expect(result.stdout).toContain('original business action')
    expect(result.stdout).toContain('unknown results')
    expect(result.stdout).toContain('never automatically replay a write')
    expect(result.stdout).toContain('Reader cancellation only detaches that reader')
    expect(result.stdout).toContain('Observation failure does not end a healthy Agent')
    expect(agentMuxCommandHelp('file.open')).toContain('Selection, presentation and input focus')
    expect(agentMuxCommandHelp('agent.open', 'full')).toContain('No existing Tab anchor')
    expect(agentMuxCommandHelp('agent.open', 'full')).toContain('Project is an execution resource')
    expect(agentMuxCommandHelp('space.mv')).toContain('Session, Run, Host and cwd')
  })

  it('discloses Browser program APIs and result/transfer recovery only at the program entry', async () => {
    const browser = agentMuxCommandHelp('browser.run', 'full')!
    const module = await run(['browser', '--skill'])
    expect(module.code, module.stderr).toBe(0)
    expect(module.stdout.trim()).toBe(agentMuxModuleSkill('browser')!.trim())
    expect(browser.length).toBeGreaterThan(0)
    for (const effect of ['observe', 'act', 'wait', 'navigate'] as const) {
      const names = browserPageCapabilityNames(effect)
      expect(names.length).toBeGreaterThan(0)
      for (const name of names) expect(browser).toContain('`' + name + '`')
    }
    expect(browser).toContain('withinRef')
    expect(browser).toContain('missingFrames')
    expect(browser.toLowerCase()).toContain('superseded')
    expect(browser).toContain('readResult')
    expect(browser).toContain('readDownload')
    expect(browser).toContain('uploadFiles')
    expect(browser).toContain('browser inspect --operation-id')
    expect(module.stdout).toContain('browser run --help')
    expect(module.stdout).toContain('A saved schema cannot retain an ephemeral withinRef')
    expect(module.stdout).toContain('amux --help --full browser run')
    const snapshotOption = "`withinRef` (an issued ref's actual document)"
    expect(browser).toContain(snapshotOption)
    expect(module.stdout).not.toContain(snapshotOption)
    expect(agentMuxCommandHelp('browser.run')).not.toContain(snapshotOption)
    expect(agentMuxCommandHelp('browser.inspect')).not.toContain('withinRef')
  })

  it('guides web pages into an exact reusable Browser or a readable Region in the Agent Tab', async () => {
    const result = await run(['space', '--skill'])
    expect(result.code, result.stderr).toBe(0)
    const guide = result.stdout.replace(/\s+/gu, ' ')
    expect(guide).toContain("prefer AgentMux's embedded Browser and public CLI")
    expect(guide).toContain('Reuse the exact Browser already confirmed for this task')
    expect(guide).toContain('discover available targets with browser targets')
    expect(guide).toContain('typed Browser identity with space inspect')
    expect(guide).toContain("inspect your own actual Zone/Tab/Region and the whole Tab's visible layout")
    expect(guide).toContain('prefer a directional Region in that same Tab')
    expect(guide).toContain('Choose the direction from actual geometry and content')
    expect(guide).toContain("this task's same-Tab neighbor Regions")
    expect(guide).toContain("Inspect that exact Tab's typed Browser bindings")
    expect(guide).toContain('Do not treat a vague request as an instruction to create a page')
    expect(guide).toContain('clarify only ambiguity material to the requested operation')
    expect(guide).toContain('a new Tab may be outside the current reading view and be harder to find')
    expect(guide).toContain('An explicit new-Tab request, an independent task, a crowded layout')
    expect(guide).toContain('an unsuitable capability or a user-specified Browser/tool')
    expect(guide).toContain('does not authorize replacing existing content, changing focus, taking human control or bypassing refusal')
    expect(guide).toContain('confirm the returned Browser, Tab, Region and navigation receipt')
    for (const args of [['browser', '--skill'], ['browser', 'targets', '--help']]) {
      const result = await run(args)
      expect(result.code, result.stderr).toBe(0)
      const guidance = result.stdout.replace(/\s+/gu, ' ')
      expect(guidance).toContain("this task's same-Tab neighbor Regions")
      expect(guidance).toContain('typed Browser binding')
      expect(guidance).toContain("user's exact target/tool choice")
    }
  })

  it('discovers a private endpoint while no server is listening and reports the package version', async () => {
    const endpoint = await run(['system', 'endpoint'])
    expect(endpoint.code, endpoint.stderr).toBe(0)
    expect(JSON.parse(endpoint.stdout)).toEqual({ ok: true, operation: 'system.endpoint', result: {
      protocol: 'jsonrpc-2.0', framing: 'json-lines', connection: 'not-attempted', endpoint: { transport: 'unix', path: join(root, 'control.sock') }
    } })
    const version = await run(['--version'])
    expect(version.code).toBe(0)
    expect(version.stdout.trim()).toBe('amux ' + packageManifest.version)
  })

  it('rejects extra global help arguments and nonexistent command paths honestly', async () => {
    const unknown = await run(['--help', 'unknown', 'command'])
    expect(unknown.code).toBe(1)
    expect(JSON.parse(unknown.stderr)).toMatchObject({
      error: { code: 'INVALID_CLI_ARGUMENT', message: 'Unknown command. Run amux --help.' }
    })
    expect(agentMuxCommandHelp('pmo')).toBeNull()
    expect(agentMuxCommandHelp('demand')).toBeNull()
  })
})
