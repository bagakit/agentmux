import { isDeepStrictEqual } from 'node:util'
import { parse, type TomlValue } from 'smol-toml'

export const CODEX_HOOK_EVENTS = [
  'SessionStart', 'PermissionRequest', 'PreToolUse', 'PostToolUse', 'UserPromptSubmit',
  'SubagentStart', 'SubagentStop', 'Stop', 'Interrupt'
] as const

export const CODEX_HOOK_SOURCE_PATH = '/<session-flags>/config.toml'
const PERMISSION_TIMEOUT_SECONDS = 600
const INTERRUPT_TIMEOUT_SECONDS = 3
type HookGroup = { matcher?: string; hooks: Array<{ type: 'command'; command: string; timeout: number }> }
const VALUE_OPTIONS = new Set(['-c', '--config', '--enable', '--disable', '--remote', '--remote-auth-token-env',
  '-i', '--image', '-m', '--model', '--local-provider', '-p', '--profile', '-s', '--sandbox',
  '-C', '--cd', '--add-dir', '-a', '--ask-for-approval'])
const SWITCHES = new Set(['--strict-config', '--oss', '--approve-for-me', '--dangerously-bypass-approvals-and-sandbox',
  '--dangerously-bypass-hook-trust', '--yolo', '--worktree', '--search', '--no-alt-screen', '--no-daemon', '-h', '--help', '-V', '--version'])

export function codexOptionBoundary(args: readonly string[]): number {
  for (let index = 0; index < args.length; index++) {
    const token = args[index]!
    if (token === '--') return index
    if (VALUE_OPTIONS.has(token)) index++
  }
  return args.length
}

function unknownOption(arg: string): boolean {
  return arg.startsWith('--') ? !arg.includes('=') && !SWITCHES.has(arg)
    : arg.startsWith('-') && !SWITCHES.has(arg) &&
      !['-c', '-i', '-m', '-p', '-s', '-C', '-a'].some(prefix => arg.startsWith(prefix) && arg.length > prefix.length)
}

/** TOML inline values preserve parsed user callbacks, including literal strings and quoted keys. */
function inline(value: TomlValue): string {
  if (typeof value === 'string') return JSON.stringify(value).replaceAll('\u007f', '\\u007f')
  if (typeof value === 'number') return Number.isNaN(value) ? 'nan' : value === Infinity ? 'inf' : value === -Infinity ? '-inf' : String(value)
  if (typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return `[${value.map(inline).join(',')}]`
  return `{${Object.entries(value).map(([key, child]) => `${JSON.stringify(key)}=${inline(child)}`).join(',')}}`
}

/** A prompt or another option's value cannot grant the native trust bypass. Unknown argv stays unknown. */
export function codexHookTrustBypassed(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg === '--') return false
    if (VALUE_OPTIONS.has(arg)) { index += 1; continue }
    if (arg === '--dangerously-bypass-hook-trust') return true
    if (unknownOption(arg)) return false
  }
  return false
}

export function createCodexLaunchHooks({ HOOK_COMMAND_TIMEOUT_SECONDS, runScopedHookCommand, retainedLaunchCommand }: {
  HOOK_COMMAND_TIMEOUT_SECONDS: number
  runScopedHookCommand(providerId: 'codex'): string
  retainedLaunchCommand?: string
}) {
  /** Native effective values: a permission callback waits for the person; Interrupt is capped at 3s. */
  function groupsWithCommand(command: string): Record<(typeof CODEX_HOOK_EVENTS)[number], HookGroup[]> {
    return Object.fromEntries(CODEX_HOOK_EVENTS.map(event => [event, [{
      ...(event === 'SessionStart' ? { matcher: 'startup|resume|clear|compact' } : {}),
      hooks: [{ type: 'command', command, timeout: event === 'PermissionRequest' ? PERMISSION_TIMEOUT_SECONDS
        : event === 'Interrupt' ? INTERRUPT_TIMEOUT_SECONDS : HOOK_COMMAND_TIMEOUT_SECONDS }]
    }]])) as ReturnType<typeof groupsWithCommand>
  }

  function codexManagedHooks() { return groupsWithCommand(runScopedHookCommand('codex')) }

  /** The same declarations feed launch, the native reader and managed-server qualification. */
  function codexManagedHookConfigs(): string[] { return [...managedConfigs.keys()] }

  const current = codexManagedHooks()
  const retained = retainedLaunchCommand === undefined ? undefined : groupsWithCommand(retainedLaunchCommand)
  const retainedConfigs = new Set(Object.entries(retained ?? {}).map(([event, groups]) => `hooks.${event}=${inline(groups)}`))
  const managedConfigs = new Map(CODEX_HOOK_EVENTS.map(event => [`hooks.${event}=${inline(current[event])}`, event]))
  function isCodexManagedHookConfig(value: string): boolean { return managedConfigs.has(value) || retainedConfigs.has(value) }

  /**
   * Session flags replace an event's entire array. Preserve the last effective user array before
   * adding our callback, rather than letting our appended flag erase it. A malformed/unknown Hook
   * override stays byte-for-byte on the original invocation; inspection reports that exact gap.
   */
  function withCodexLaunchHooks(args: readonly string[]): { args: string[]; issue?: string } {
    // Only standalone, byte-exact generated flags can be removed. Mixed flags remain
    // intact and participate in native last-override precedence, including whole tables.
    const overrides = new Map<string, { groups: TomlValue } | { start: number; end: number }>()
    const replacedFlags = new Set<number>()
    try {
      for (let index = 0; index < args.length; index += 1) {
        const flagIndex = index
        const arg = args[index]!
        if (arg === '--') return { args: [...args], issue: 'The configured Codex argument boundary is opaque; the original arguments were retained.' }
        const config = arg === '-c' || arg === '--config' ? args[++index]
          : arg.startsWith('--config=') ? arg.slice('--config='.length)
          : arg.startsWith('-c') && !arg.startsWith('--') && arg.length > 2 ? arg.slice(2) : undefined
        if (config === undefined) {
          if (arg === '-c' || arg === '--config') return { args: [...args], issue: 'The configured Codex Hook option has no value; the original arguments were retained.' }
          if (VALUE_OPTIONS.has(arg)) { index += 1; continue }
          if (unknownOption(arg)) return { args: [...args], issue: 'A configured Codex option could not be interpreted; the original arguments were retained.' }
          continue
        }
        const managed = managedConfigs.get(config)
        if (managed) {
          replacedFlags.add(flagIndex)
          replacedFlags.add(index)
          overrides.set(managed, { start: flagIndex, end: index })
          continue
        }
        const equals = config.indexOf('=')
        if (equals < 0) continue
        // Parsing the key separately avoids treating Codex's unrelated raw-string values as TOML.
        const key = parse(config.slice(0, equals) + '=0').hooks
        if (key === undefined) continue
        const hooks = parse(config).hooks
        if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks) || hooks instanceof Date) {
          return { args: [...args], issue: 'The configured Codex hooks override is not a table.' }
        }
        if (key === 0) overrides.clear()
        for (const [event, groups] of Object.entries(hooks)) overrides.set(event, { groups })
        if (retainedConfigs.has(config)) {
          replacedFlags.add(flagIndex)
          replacedFlags.add(index)
        }
      }
      const flags: string[] = []
      for (const [config, event] of managedConfigs) {
        const effective = overrides.get(event)
        if (effective && 'start' in effective) {
          replacedFlags.delete(effective.start)
          replacedFlags.delete(effective.end)
          continue
        }
        const existing = effective?.groups
        if (existing !== undefined && !Array.isArray(existing)) {
          return { args: [...args], issue: `The configured Codex hooks.${event} override is not an array.` }
        }
        if (!existing?.length) {
          flags.push('-c', config)
          continue
        }
        // Compare parsed TOML tables, including scope and timeout, independent of key order.
        // Keep an existing current callback in its original position even if an older one precedes it.
        const owned = parse('group=' + inline(current[event][0]!)).group!
        const previous = retained && parse('group=' + inline(retained[event][0]!)).group
        const currentAt = existing.findIndex(group => isDeepStrictEqual(group, owned))
        let present = currentAt >= 0
        const groups: TomlValue[] = []
        for (const [index, group] of existing.entries()) {
          if (index === currentAt) groups.push(group)
          else if (previous && isDeepStrictEqual(group, previous)) {
            if (!present) groups.push(owned)
            present = true
          } else if (!isDeepStrictEqual(group, owned)) groups.push(group)
        }
        if (currentAt >= 0 && groups.length === existing.length) continue
        if (!present) groups.push(owned)
        flags.push('-c', `hooks.${event}=${inline(groups)}`)
      }
      return { args: [...args.filter((_, index) => !replacedFlags.has(index)), ...flags] }
    } catch {
      return { args: [...args], issue: 'The configured Codex Hook session flags could not be interpreted; the original flags were retained.' }
    }
  }

  return { codexManagedHooks, codexManagedHookConfigs, isCodexManagedHookConfig, withCodexLaunchHooks }
}
