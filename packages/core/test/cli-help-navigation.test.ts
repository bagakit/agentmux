import { browserProgramGuide } from '../src/agentmux-cli-browser-guide.js'
import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { AGENT_EXECUTION_GUIDE } from '../src/agent-execution-guide.js'
import { AGENTMUX_CLI_COMMANDS, agentMuxCliMatch } from '../src/agentmux-cli-commands.js'
import { CLI_GROUP_SUMMARIES } from '../src/agentmux-cli-group-summaries.js'
import { agentMuxBaseHelp, agentMuxCliHelpCatalog, agentMuxCliHelpDetails, agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { agentMuxCliModuleCatalog } from '../src/agentmux-cli-module-skills.js'
import { guideActionsBrowserTargets, guideActionsBrowserTask, guideActionsNotebook, guideActionsSettings, guideActionsAgentOpen, guideActionsSystemEndpoint, guideSharedGoalExecutor, guideSharedGoalPlan } from '../src/generated/agentmux-guides.js'
import { goalRoleGuidanceContract } from '../src/goal-role-guidance.js'
import { guideText } from '../src/guide-text.js'
import { ObjectCliProbe, objectCliEnvironment } from './helpers/object-cli-rpc.js'

const commands = new Map(AGENTMUX_CLI_COMMANDS.map(command => [command.method, command]))
const children = new Map<string, Set<string>>()
for (const method of commands.keys()) {
  const parts = method.split('.')
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(0, i).join('.')
    if (!children.has(parent)) children.set(parent, new Set())
    children.get(parent)!.add(parts.slice(0, i + 1).join('.'))
  }
}
const groups = [...children.keys()].filter(path => path.includes('.') && !commands.has(path))
const manuals: Record<string, string> = {
  'agent.open': guideActionsAgentOpen.text,
  'agent.execution': AGENT_EXECUTION_GUIDE,
  'browser.run': browserProgramGuide(),
  'browser.targets': guideActionsBrowserTargets.text,
  'browser.task': guideActionsBrowserTask.text,
  'goal.plan': guideText(guideSharedGoalPlan),
  'goal.report': guideText(guideSharedGoalExecutor),
  'system.endpoint': guideText(guideActionsSystemEndpoint),
  'goal.delegations': goalRoleGuidanceContract(),
  notebook: guideActionsNotebook.text,
  settings: guideActionsSettings.text
}
const expanded = new Set([...Object.keys(manuals), ...AGENTMUX_CLI_COMMANDS.filter(c => c.fullDetails).map(c => c.method)])

describe('CLI help navigation', () => {
  it('gives every registered intermediate group a distinct purpose and shows only direct children', () => {
    expect(groups.length).toBeGreaterThan(0)
    expect(Object.keys(CLI_GROUP_SUMMARIES).sort()).toEqual([...groups].sort())
    const purposes = Object.values(CLI_GROUP_SUMMARIES)
    expect(new Set(purposes).size).toBe(groups.length)
    for (const group of groups) {
      const purpose = CLI_GROUP_SUMMARIES[group]!
      expect(purpose.trim(), group).toMatch(/^\S+ \S+ .+/u)
      expect(purpose, group).not.toMatch(/subcommands|--help|description unavailable|\n/iu)
      expect(agentMuxCommandHelp(group)?.split('\n')[0], group).toBe(purpose)
    }
    for (const [parent, paths] of children) {
      const help = agentMuxCommandHelp(parent)!
      const full = agentMuxCommandHelp(parent, 'full')!
      expect(help).toContain('amux --help --full ' + parent.replaceAll('.', ' '))
      const index = help.split('\n\nSubcommands:\n')[1]?.split('\n\n')[0]
      expect(index, parent).toBeTruthy()
      const rows = index!.split(/\n(?=  amux )/u)
      expect(rows, parent).toHaveLength(paths.size)
      for (const [i, path] of [...paths].entries()) {
        const row = rows[i]!
        const [usage, summary] = row.split('\n')
        expect(usage, path).toBe('  amux ' + path.replaceAll('.', ' '))
        const args = commands.get(path)?.usage
        expect(full, path).toContain(usage + (args ? ' ' + args : '') + '\n' + summary)
        expect(summary?.trim(), path).toBe(commands.get(path)?.summary ?? '[group] ' + CLI_GROUP_SUMMARIES[path])
        expect(row.split('\n'), path).toHaveLength(2)
      }
    }
  })

  it('derives one serializable directory for all modules, groups, commands and mixed paths', () => {
    const catalog = agentMuxCliHelpCatalog()
    const expected = new Set([...commands.keys(), ...children.keys()])
    const modules = new Map(agentMuxCliModuleCatalog().map(entry => [entry.root, entry.summary]))
    expect(catalog.length).toBeGreaterThan(commands.size)
    expect(catalog).toHaveLength(expected.size)
    expect(new Set(catalog.map(entry => entry.path))).toEqual(expected)
    expect(JSON.parse(JSON.stringify(catalog))).toEqual(catalog)
    expect(catalog.some(entry => entry.options?.length)).toBe(true)
    expect(catalog.find(entry => entry.path === 'storage.restore.inspect')?.options).toBeUndefined()
    expect(agentMuxCliHelpDetails('constructor')).toBeUndefined()
    expect(agentMuxCliHelpDetails('agent.__proto__')).toBeUndefined()
    expect(agentMuxCliHelpDetails('storage.restore')).toBeUndefined()
    for (const entry of catalog) {
      const { path } = entry
      const command = commands.get(path)
      const visible = command?.usage.split(/[^a-zA-Z0-9-]/u) ?? []
      const options = Object.keys(command?.flags ?? {}).filter(name => !visible.includes(name))
      const owner = /^space\.mote\.(group|direct)(\.|$)/u.test(path) ? 'mote' : path.split('.')[0]
      expect(entry, path).toEqual({
        path, kind: command ? 'command' : 'group', module: owner,
        summary: command?.summary ?? modules.get(path) ?? CLI_GROUP_SUMMARIES[path],
        ...(command?.usage ? { usage: command.usage } : {}),
        ...(options.length ? { options } : {}),
        children: [...children.get(path) ?? []]
      })
      const brief = agentMuxCommandHelp(path)!
      expect(brief, path).toContain(entry.summary)
      expect(brief, path).toContain('amux ' + entry.module + ' --skill')
      const details = agentMuxCliHelpDetails(path)
      if (command?.details) expect(details, path).toContain(command.details)
      for (const option of options) expect(details, path).toContain(option)
      if (details) {
        expect(brief, path).toContain(details)
        expect(details, path).not.toContain('Subcommands:\n')
        expect(details, path).not.toContain('Usage: amux ' + path.replaceAll('.', ' '))
      }
    }
  })

  it('offers the same directory and both pages to a Node client via the shipped package export', async () => {
    const probe = new ObjectCliProbe()
    await probe.start()
    try {
      const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
        import { agentMuxCliHelpCatalog, agentMuxCliHelpDetails, agentMuxCommandHelp } from '@agentmux/core/cli-help'
        const path = 'storage.restore.inspect'
        console.log(JSON.stringify({ catalog: agentMuxCliHelpCatalog(), details: agentMuxCliHelpDetails(path),
          brief: agentMuxCommandHelp(path), full: agentMuxCommandHelp(path, 'full') }))
      `], { cwd: resolve(import.meta.dirname, '..'), maxBuffer: 4 * 1024 * 1024,
        env: objectCliEnvironment(probe.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + probe.socketPath }) })
      const result = JSON.parse(stdout)
      expect(result.catalog).toEqual(agentMuxCliHelpCatalog())
      expect(result.details).toBe(agentMuxCliHelpDetails('storage.restore.inspect'))
      for (const mode of ['brief', 'full'] as const) {
        const args = mode === 'full' ? ['--help', '--full'] : ['--help']
        const cli = await probe.run(['--endpoint', 'unix:' + probe.socketPath, ...args, 'storage', 'restore', 'inspect'])
        expect(cli.code, cli.stderr).toBe(0)
        expect(cli.stdout.trimEnd()).toBe(result[mode])
        expect(result[mode]).toContain('amux storage restore inspect --operation ID')
        expect(result[mode]).not.toContain('--operation-id')
      }
      expect(probe.requests).toEqual([])
    } finally { await probe.stop() }
  }, 30_000)

  it('keeps usage and all registered flags without repeating syntax or global guidance on brief pages', () => {
    expect(agentMuxBaseHelp()).toContain('RPC ids correlate transport')
    for (const { method, usage, flags } of commands.values()) {
      const brief = agentMuxCommandHelp(method)!
      const full = agentMuxCommandHelp(method, 'full')!
      expect(brief, method).not.toContain('RPC ids correlate transport')
      if (usage) expect(brief, method).toContain(usage)
      const registered = brief.split('\n').find(line => line.startsWith('Registered options:')) ?? ''
      for (const flag of Object.keys(flags ?? {})) {
        expect(brief, method).toContain(flag)
        expect(full, method).toContain(flag)
        if (usage.split(/[^a-zA-Z0-9-]/u).includes(flag)) expect(registered.split(' '), method).not.toContain(flag)
      }
    }
    for (const mode of ['brief', 'full'] as const) {
      for (const path of ['storage.restore.inspect', 'storage.restore.apply']) {
        const help = agentMuxCommandHelp(path, mode)!
        expect(help).toContain('--operation ID')
        expect(help).not.toContain('--operation-id')
      }
    }
  })

  it.each(['brief', 'full'] as const)('distinguishes browser run receipts from page results in %s help', mode => {
    const help = agentMuxCommandHelp('browser.run', mode)
    expect(help).toMatch(/ok=true.*exit 0.*result\.outcome\.kind/)
    expect(help).toMatch(/completed.*site/)
    expect(help).toMatch(/script-failed.*stopped.*indeterminate.*result\.runOperation\.id/)
  })

  it('keeps registered syntax and essential details visible and every complete original reference one step away', () => {
    expect(agentMuxBaseHelp()).toContain('amux --help --full')
    expect(expanded.has('agent.conversation.inspect')).toBe(true)
    for (const path of expanded) {
      const command = commands.get(path)
      const brief = agentMuxCommandHelp(path)!
      const full = agentMuxCommandHelp(path, 'full')!
      expect(brief.split('\n\n')[1], path).toBe('Full reference: amux --help --full ' + path.replaceAll('.', ' '))
      for (const reference of [manuals[path], command?.fullDetails]) {
        if (!reference) continue
        expect(full, path).toContain(reference)
        expect(brief, path).not.toContain(reference)
      }
      expect(brief.length, path).toBeLessThan(full.length)
      if (command) {
        expect(brief).toContain(command.usage)
        if (command.details) expect(brief).toContain(command.details)
        for (const key of Object.keys(command.flags ?? {})) expect(brief, path).toContain(key)
      }
    }
    expect(agentMuxCommandHelp('agent')!).not.toContain(commands.get('agent.open')!.usage)
    expect(agentMuxCommandHelp('browser.run')).toContain('browser inspect --operation-id ID')
    expect(agentMuxCommandHelp('browser.targets')).toContain('Association grants no input authority')
    expect(agentMuxCommandHelp('system.endpoint')).toContain('Only --inspect accepts --source-host')
    expect(agentMuxCommandHelp('goal.report')).toContain('sourceMessageId')
    expect(agentMuxCommandHelp('settings')).toContain('does not establish human approval')
    expect(agentMuxCommandHelp('agent.open')).toContain('space inspect --operation-id ID')
  })

  it('reads all expanded references offline through the compiled entry with incomplete caller credentials', async () => {
    const probe = new ObjectCliProbe()
    await probe.start()
    try {
      for (const path of expanded) {
        const parts = path.split('.')
        for (const mode of ['brief', 'full'] as const) {
          const args = mode === 'brief' ? [...parts, '--help'] : ['--help', '--full', ...parts]
          const result = await probe.run(['--endpoint', 'unix:' + probe.socketPath, ...args], '',
            { AGENTMUX_AGENT_SESSION_ID: 'original-without-capability' })
          expect(result.code, result.stderr).toBe(0)
          expect(result.stdout.trimEnd(), path).toBe(agentMuxCommandHelp(path, mode)!.trimEnd())
        }
      }
      expect(probe.requests).toEqual([])
    } finally { await probe.stop() }
  }, 30_000)

  it('reaches pure subgroups below executable ancestors and rejects bare dotted commands and extra data', async () => {
    const nested = groups.filter(path => agentMuxCliMatch(path.split('.')))
    expect(nested.length).toBeGreaterThan(0)
    const probe = new ObjectCliProbe()
    await probe.start()
    try {
      const run = (args: string[]) => probe.run(['--endpoint', 'unix:' + probe.socketPath, ...args])
      for (const path of nested) {
        const parts = path.split('.')
        for (const suffix of [[], ['--help'], ['-h']]) {
          const result = await run([...parts, ...suffix])
          expect(result.code, result.stderr).toBe(0)
          expect(result.stdout.trimEnd()).toBe(agentMuxCommandHelp(path)!.trimEnd())
        }
        const extra = await run([...parts, '--some-input', 'data', '--help'])
        expect(extra.code).toBe(1)
        expect(JSON.parse(extra.stderr).error.code).toBe('INVALID_CLI_ARGUMENT')
      }
      for (const args of [['agent.stop'], ['agent.open'], ['--help', '--full'], ['--help', '--full', 'missing'],
        ['browser', 'run', '--full', '--help']]) {
        const result = await run(args)
        expect(result.code, args.join(' ')).toBe(1)
        expect(JSON.parse(result.stderr).error.code).toBe('INVALID_CLI_ARGUMENT')
      }
      const explicit = await run(['--help', 'agent.open'])
      expect(explicit.stdout.trimEnd()).toBe(agentMuxCommandHelp('agent.open')!.trimEnd())
      expect(probe.requests).toEqual([])
    } finally { await probe.stop() }
  }, 30_000)

  it('leaves --full and --help in positional and option values on the original compiled command route', async () => {
    const probe = new ObjectCliProbe()
    await probe.start()
    try {
      for (const literal of ['--full', '--help']) {
        const result = await probe.run(['--endpoint', 'unix:' + probe.socketPath, 'settings', 'executors', 'refresh',
          literal, '--host', literal])
        expect(result.code, result.stderr).toBe(1)
        expect(JSON.parse(result.stderr)).toMatchObject({ operation: 'settings.executors.refresh', error: { code: 'CLI_ROUTE_PROBE' } })
        expect(probe.requests.at(-1)).toMatchObject({ method: 'settings.executors.refresh', params: { executorId: literal, hostId: literal } })
      }
      expect(probe.requests).toHaveLength(2)
    } finally { await probe.stop() }
  }, 15_000)
})
