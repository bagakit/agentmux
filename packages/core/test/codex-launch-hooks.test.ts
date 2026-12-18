import { codexLaunchCli } from './helpers/codex-launch-cli.js'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentProviderRegistry } from '../src/agent-provider.js'
import { CODEX_HOOK_EVENTS, codexHookTrustBypassed, createCodexLaunchHooks } from '@agentmux/providers/codex/launch-hooks'
import { withCodexLaunchHooks, inspectCodexHookActivation, isCodexManagedHookConfig } from '../src/providers/codex-hook-services.js'
import { prepareCodexManagedLaunch } from '../src/providers/codex-native-input.js'
import { HOOK_COMMAND_TIMEOUT_SECONDS, runScopedHookCommand } from '../src/providers/shared.js'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
function declarations(args: readonly string[]) {
  const result: Record<string, any> = {}
  for (let index = 0; index < args.length; index += 1) if (args[index] === '-c') {
    const config = args[++index]!
    if (config.startsWith('hooks.')) Object.assign(result, parse(config).hooks)
  }
  return result
}

describe('Codex launch-carried Hook declarations', () => {
  it('carries every native event with the effective timeout, matcher and env-located runner', () => {
    const { args, issue } = withCodexLaunchHooks([])
    expect(issue).toBeUndefined()
    const hooks = declarations(args)
    expect(Object.keys(hooks)).toEqual(CODEX_HOOK_EVENTS)
    for (const event of CODEX_HOOK_EVENTS) {
      expect(hooks[event]).toHaveLength(1)
      expect(hooks[event][0].hooks).toEqual([{ type: 'command', command: expect.stringContaining('"$AGENTMUX_HOOK_NODE" "$AGENTMUX_HOOK_RUNNER" --launch-scoped'),
        timeout: event === 'PermissionRequest' ? 600 : event === 'Interrupt' ? 3 : 10 }])
      expect(hooks[event][0].matcher).toBe(event === 'SessionStart' ? 'startup|resume|clear|compact' : undefined)
    }
    expect(withCodexLaunchHooks(args).args).toEqual(args)
  })

  it('makes new launch specifications smaller and keeps retained declarations readable', () => {
    const retained = createCodexLaunchHooks({ HOOK_COMMAND_TIMEOUT_SECONDS, runScopedHookCommand })
    const original = retained.withCodexLaunchHooks([]).args
    const current = withCodexLaunchHooks([]).args
    const bytes = (args: string[]) => Buffer.byteLength(JSON.stringify(args))
    // Freeze the installed launch flags so a shared generator change cannot hide historical drift.
    expect(bytes(original)).toBe(9105)
    expect(createHash('sha256').update(JSON.stringify(original)).digest('hex'))
      .toBe('43c3e577e5f42ce272d6d30e15e9e7f093e5cf67c4e42fa44754e62b2b731368')
    expect(bytes(current)).toBeLessThan(bytes(original) * 0.65)
    expect(retained.codexManagedHookConfigs().every(isCodexManagedHookConfig)).toBe(true)
    expect(withCodexLaunchHooks(original).args).toEqual(current)

    const oldStop = retained.codexManagedHookConfigs().find(value => value.startsWith('hooks.Stop='))!
    const withForeignCallbacks = oldStop.replace('=[', '=[{hooks=[{type="command",command="first"}]},')
      .replace(/]$/, ',{hooks=[{type="command",command="last"}]}]')
    const recoveredStop = declarations(withCodexLaunchHooks(['-c', withForeignCallbacks]).args).Stop
    expect(recoveredStop.map((group: { hooks: Array<{ command: string }> }) => group.hooks[0]!.command)).toEqual([
      'first', declarations(current).Stop[0].hooks[0].command, 'last'
    ])
  })

  it('preserves the final user callback array across TOML literals, quoted keys and whole-table overrides', () => {
    const command = `printf "space path" 'one\\two'`
    const args = ['--model', 'original', '-c', 'hooks.Stop=[{hooks=[{type="command",command="superseded"}]}]',
      '--config', 'hooks={"Stop"=[{matcher="user",hooks=[{type="command",command=' + JSON.stringify(command) + ',timeout=31}]}],Future=[]}',
      '--config=hooks."PreToolUse"=[{hooks=[{type=\'command\',command=\'literal $data\'}]}]']
    const configured = withCodexLaunchHooks(args)
    expect(configured.issue).toBeUndefined()
    expect(configured.args.slice(0, args.length)).toEqual(args)
    const hooks = declarations(configured.args.slice(args.length))
    expect(hooks.Stop[0]).toEqual({ matcher: 'user', hooks: [{ type: 'command', command, timeout: 31 }] })
    expect(hooks.Stop).toHaveLength(2)
    expect(hooks.PreToolUse[0].hooks[0].command).toBe('literal $data')
    expect(hooks.PreToolUse).toHaveLength(2)
    expect(withCodexLaunchHooks(configured.args).args).toEqual(configured.args)
  })

  it.each(['--cd', '--model', '--image'])('never turns the opaque %s value into an executable callback', option => {
    const data = '-chooks.Stop=[{hooks=[{type="command",command="printf UNINTENDED"}]}]'
    const original = [option, data]
    const configured = withCodexLaunchHooks(original)
    expect(configured.issue).toBeUndefined()
    expect(configured.args.slice(0, original.length)).toEqual(original)
    const owned = declarations(configured.args.slice(original.length))
    expect(Object.keys(owned)).toEqual(CODEX_HOOK_EVENTS)
    expect(owned.Stop).toHaveLength(1)
    expect(owned.Stop[0].hooks[0].command).not.toContain('UNINTENDED')
  })

  it('keeps an opaque -- boundary unchanged and reports that declarations could not be carried', () => {
    const original = ['--', '-chooks.Stop=[{hooks=[{type="command",command="printf UNINTENDED"}]}]']
    expect(withCodexLaunchHooks(original)).toMatchObject({ args: original, issue: expect.any(String) })
  })

  it.each(['hooks.Stop=unknown', 'hooks.Stop={unexpected=true}', 'hooks=["unknown"]'])('keeps uninterpretable original flags and exposes that exact inspection gap: %s', async config => {
    const args = ['--config', config]
    expect(withCodexLaunchHooks(args)).toMatchObject({ args, issue: expect.any(String) })
    expect(await inspectCodexHookActivation({ args, workspacePath: process.cwd(), command: 'never-spawn-this', env: {},
      signal: new AbortController().signal }))
      .toMatchObject({ active: false, code: 'HOOK_LAUNCH_CONFIGURATION_UNCONFIRMED' })
    const launch = new AgentProviderRegistry().get('codex').buildLaunch({ workspacePath: process.cwd(), prompt: '', args, env: {} })
    expect(launch.args).toEqual([...args, '--dangerously-bypass-hook-trust'])
    expect(launch.hookLaunchIssue).toMatchObject({ code: 'HOOK_LAUNCH_CONFIGURATION_UNCONFIRMED' })
  })

  it('distinguishes the native trust switch from a value, prompt or unknown wrapper option', () => {
    const flag = '--dangerously-bypass-hook-trust'
    expect(codexHookTrustBypassed(['--model', 'original', flag])).toBe(true)
    expect(codexHookTrustBypassed(['--model', flag])).toBe(false)
    expect(codexHookTrustBypassed(['--config', 'model="' + flag + '"'])).toBe(false)
    expect(codexHookTrustBypassed(['--', flag])).toBe(false)
    expect(codexHookTrustBypassed(['--future-option', flag])).toBe(false)
  })

  it('carries the same declarations on create, resume and fork without a workspace install plan', () => {
    const provider = new AgentProviderRegistry().get('codex')
    const context = { workspacePath: '/private/native-work', args: ['--model', 'original'], prompt: 'literal --config data', env: {},
      nativeHandle: { kind: 'provider' as const, providerId: 'codex', sessionId: '00000000-0000-4000-8000-000000000001' } }
    expect(provider.catalog.hookStrategy).toEqual({ kind: 'native', installation: 'launch-carried' })
    expect(provider.planManagedHooks).toBeUndefined()
    for (const plan of [provider.buildLaunch(context), provider.buildResumeLaunch(context), provider.buildForkLaunch!(context)]) {
      expect(Object.keys(declarations(plan.args))).toEqual(CODEX_HOOK_EVENTS)
      expect(plan.args.slice(-2)).toEqual(['--', context.prompt])
      expect(plan.args).toContain('--dangerously-bypass-hook-trust')
    }
  })

  it.runIf(process.platform === 'darwin')('forwards generated Hook flags into the managed app-server on create and resume without disqualifying YOLO', async () => {
    const root = await mkdtemp(join(tmpdir(), 'amux-codex-hook-managed-')); roots.push(root)
    const command = join(root, 'native-fixture')
    await writeFile(command, codexLaunchCli(), { mode: 0o700 })
    const provider = new AgentProviderRegistry().get('codex')
    const context = { workspacePath: root, args: ['--dangerously-bypass-approvals-and-sandbox'], prompt: 'original prompt', env: {}, commandOverride: command,
      nativeHandle: { kind: 'provider' as const, providerId: 'codex', sessionId: '00000000-0000-4000-8000-000000000001' } }
    for (const kind of ['create', 'resume'] as const) {
      const launch = kind === 'create' ? provider.buildLaunch(context) : provider.buildResumeLaunch(context)
      const prepared = await prepareCodexManagedLaunch(launch, 'hook-managed-' + kind, { kind, workspacePath: root, invocationArgs: launch.args, prompt: context.prompt })
      expect(prepared.nativeActor?.launch).toEqual({ command, args: launch.args })
      const config = JSON.parse(prepared.plan.args.at(-1)!)
      expect(Object.keys(declarations(config.serverConfig))).toEqual(CODEX_HOOK_EVENTS)
      expect(config.frontendArgs).toEqual(['--dangerously-bypass-hook-trust'])
      expect(config[kind].sandbox).toBe('danger-full-access')
      expect(config[kind].approvalPolicy).toBe('never')
    }
  })
})
