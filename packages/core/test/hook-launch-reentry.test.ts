import { describe, expect, it } from 'vitest'
import { parse } from 'smol-toml'
import { withUnrestrictedLaunchArgs } from '../src/providers/launch-options.js'
import { AgentProviderRegistry } from '../src/agent-provider.js'
import { claudeManagedPlugin } from '../src/providers/claude.js'
import { codexManagedHookConfigs, codexManagedHooks, withCodexLaunchHooks } from '../src/providers/codex-hook-services.js'
import { createCodexLaunchHooks } from '@agentmux/providers/codex/launch-hooks'
import { HOOK_COMMAND_TIMEOUT_SECONDS, runScopedHookCommand } from '../src/providers/shared.js'

const registry = new AgentProviderRegistry()
const configs = codexManagedHookConfigs()
const flags = configs.flatMap(value => ['-c', value])

function launches(providerId: 'claude' | 'codex', args: string[], prompt = '') {
  const provider = registry.get(providerId)
  const context = { workspacePath: process.cwd(), env: {}, args, prompt,
    nativeHandle: { kind: 'provider' as const, providerId, sessionId: '00000000-0000-4000-8000-000000000001' } }
  return [provider.buildLaunch(context), provider.buildResumeLaunch(context), provider.buildForkLaunch!(context)]
}

describe('Hook carriers on repeated launch preparation', () => {
  it('keeps required values opaque when composing launch choices before Hook injection', () => {
    const claude = registry.get('claude')
    const args = ['--system-prompt', '--permission-mode=manual', '--append-system-prompt', '--',
      '--permission-mode', 'bypassPermissions', '--model', 'opus', '--', '--model', 'literal']
    const expected = [...args.slice(0, 4), '--model', 'sonnet', '--permission-mode', 'plan', ...args.slice(-3)]
    const combined = claude.resolveLaunchArgv({ model: 'sonnet', 'permission-mode': 'plan' }, args)
    expect(combined).toEqual(expected)
    for (const { args: launch } of launches('claude', combined, 'original')) {
      expect(launch.slice(launch.indexOf('--system-prompt'))).toEqual([
        ...expected.slice(0, -3), '--plugin-dir', claudeManagedPlugin().directory, ...expected.slice(-3), 'original'
      ])
    }
    expect(claude.resolveLaunchArgv({ model: 'sonnet' }, ['--model', '--dangerously-skip-permissions']))
      .toEqual(['--model', 'sonnet'])
    expect(claude.resolveLaunchArgv({ model: 'sonnet' }, ['--model', '--', '--model', 'old', '--', 'literal']))
      .toEqual(['--model', 'sonnet', '--', 'literal'])
    expect(withUnrestrictedLaunchArgs('claude', ['--permission-mode', '--settings=literal']))
      .toEqual(['--permission-mode', 'bypassPermissions'])
    const named = ['--name', '--model=note', '--permission-mode', 'plan']
    expect(claude.resolveLaunchArgv({ model: 'sonnet' }, named)).toEqual([...named, '--model', 'sonnet'])
    expect(withUnrestrictedLaunchArgs('claude', args)).toEqual([
      ...args.slice(0, 4), '--model', 'opus', '--permission-mode', 'bypassPermissions', ...args.slice(-3)
    ])
    expect(registry.get('codex').resolveLaunchArgv({ sandbox: 'read-only' }, ['-s', '--dangerously-bypass-hook-trust']))
      .toEqual(['--sandbox', 'read-only'])
    const literal = ['--model', '-sread-only', '-c', '--ask-for-approval=never']
    expect(registry.get('codex').resolveLaunchArgv({ sandbox: 'read-only', approval: 'on-request' },
      [...literal, '-sworkspace-write', '-a', 'never'])).toEqual([...literal, '--sandbox', 'read-only', '--ask-for-approval', 'on-request'])
  })

  it('fills just the missing Codex event and bounds repeated complete flags on every action', () => {
    expect(configs.length).toBeGreaterThan(1)
    for (const args of [flags.slice(0, -2), Array.from({ length: 32 }, () => flags).flat()]) {
      const plans = launches('codex', args, 'keep prompt')
      const baseline = launches('codex', [], 'keep prompt')
      expect(plans.map(plan => plan.args)).toEqual(baseline.map(plan => plan.args))
    }
  })

  it('retains the last effective override, preserves foreign callbacks and normalizes exact current and retained groups once', () => {
    const stop = configs.find(value => value.startsWith('hooks.Stop='))!
    const old = createCodexLaunchHooks({ HOOK_COMMAND_TIMEOUT_SECONDS, runScopedHookCommand }).codexManagedHookConfigs()
      .find(value => value.startsWith('hooks.Stop='))!
    const group = (flag: string) => flag.slice(flag.indexOf('[') + 1, -1)
    const foreign = '{hooks=[{type="command",command="first"}]}'
    const edited = group(stop).replace('"timeout"=10', '"timeout"=21')
    const reordered = group(stop).replace('{"type"="command",', '{"timeout"=10,"type"="command",').replace(',"timeout"=10}', '}')
    const override = 'hooks={Stop=[' + [group(old), foreign, group(stop), edited, reordered, foreign].join(',') + '],Future=[]}'
    const input = ['--config=' + stop, '--model', '-c' + stop, '--config', override]
    const once = withCodexLaunchHooks(input)
    expect(once.issue).toBeUndefined()
    expect(once.args.slice(0, 4)).toEqual(input.slice(1))
    const effective = once.args.filter(value => value.startsWith('hooks.Stop='))
    expect(effective).toHaveLength(1)
    const user = { hooks: [{ type: 'command', command: 'first' }] }
    const current = codexManagedHooks().Stop[0]!
    expect(parse(effective[0]!)).toEqual({ hooks: { Stop: [user, current,
      { hooks: [{ ...current.hooks[0], timeout: 21 }] }, user] } })
    expect(withCodexLaunchHooks(once.args)).toEqual(once)
  })

  it('keeps the effective Codex flag in place across attached and split forms and never edits opaque input', () => {
    const current = ['--config=' + configs[0], '--config', configs[1]!, ...flags.slice(4)]
    expect(withCodexLaunchHooks(['-c' + configs[0], ...current]).args).toEqual(current)
    const opaque = [...flags, ...flags, '--future-option']
    expect(withCodexLaunchHooks(opaque)).toMatchObject({ args: opaque, issue: expect.any(String) })
  })

  it('loads only one copy of the exact Claude plugin and preserves other paths, values and the prompt boundary', () => {
    const { directory } = claudeManagedPlugin()
    const plugin = '--plugin-dir=' + directory
    const base = ['--system-prompt', plugin, '--plugin-dir', directory + '-other', plugin, '--plugin-dir', '/foreign']
    const tail = ['--', '--plugin-dir', directory]
    const repeated = [...base, ...Array.from({ length: 32 }, () => ['--plugin-dir', directory]).flat(), ...tail]
    const plans = launches('claude', repeated, 'original')
    const expected = [...base, ...tail, 'original']
    for (const plan of plans) expect(plan.args.slice(plan.args.indexOf('--system-prompt'))).toEqual(expected)
  })

  it('keeps Claude required values opaque and recognizes a plugin after an omitted resume value', () => {
    const { directory } = claudeManagedPlugin()
    const plugin = '--plugin-dir=' + directory
    const split = ['--plugin-dir', directory]
    const prefixes = launches('claude', []).map(plan => plan.args.slice(0, -split.length))
    const check = (args: string[], expected: string[]) => {
      for (const input of [args, expected]) {
        expect(launches('claude', input).map(plan => plan.args)).toEqual(prefixes.map(prefix => [...prefix, ...expected]))
      }
    }
    for (const name of ['--name', '-n', '--debug-file', '--fallback-model', '--json-schema']) {
      check([name, plugin], [name, plugin, ...split])
    }
    for (const args of [['--resume', ...split], ['-r', plugin], ['--resume', 'session', plugin], ['--add-dir', '/foreign', plugin]]) {
      check(args, args)
    }
  })

  it('does not count a Claude plugin-shaped prompt, a value or a literal footer as a configured plugin', () => {
    const { directory } = claudeManagedPlugin()
    const data = '--plugin-dir=' + directory
    const args = ['--system-prompt', data, '--append-system-prompt', '--', '--model', 'original']
    const plan = launches('claude', args, data)[0]!
    expect(plan.args).toEqual([...args, '--plugin-dir', directory, '--', data])
    expect(launches('claude', ['--', data])[0]!.args).toEqual(['--plugin-dir', directory, '--', data])
  })
})
