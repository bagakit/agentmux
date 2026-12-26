// codex top-level (interactive) flags. `-s/--sandbox <read-only|workspace-write|danger-full-access>` and
// `-a/--ask-for-approval <on-request|never>` verified via `codex --help`. Two options that compose.
// These switches set both sandbox and approval behavior, so either explicit option replaces them.
const coupledPermissions = [
  { flag: '--yolo', arity: 0 }, { flag: '--approve-for-me', arity: 0 },
  { flag: '--dangerously-bypass-approvals-and-sandbox', arity: 0 }
] as const

export const CODEX_LAUNCH_OPTIONS = [
  {
    id: 'sandbox',
    argumentAliases: [{ flag: '-s', arity: 1 }, ...coupledPermissions],
    label: 'Sandbox',
    description: 'How much of the machine Codex may touch when it runs commands.',
    choices: [
      { id: 'read-only', label: 'Read only', tier: 'safe', argv: ['--sandbox', 'read-only'] },
      {
        id: 'workspace-write',
        label: 'Workspace write',
        description: 'Writes limited to the workspace.',
        tier: 'caution',
        argv: ['--sandbox', 'workspace-write']
      },
      {
        id: 'danger-full-access', unrestricted: true,
        label: 'Full access',
        description: 'No sandbox — full machine access.',
        tier: 'danger',
        argv: ['--sandbox', 'danger-full-access']
      }
    ]
  },
  {
    id: 'approval',
    argumentAliases: [{ flag: '-a', arity: 1 }, ...coupledPermissions],
    label: 'Approval policy',
    description: 'When Codex pauses for human approval before running a command.',
    choices: [
      {
        id: 'on-request',
        label: 'On request',
        description: 'The model decides when to ask.',
        tier: 'caution',
        argv: ['--ask-for-approval', 'on-request']
      },
      {
        id: 'never', unrestricted: true,
        label: 'Never',
        description: 'Never pauses for approval.',
        tier: 'danger',
        argv: ['--ask-for-approval', 'never']
      }
    ]
  }
] as const

export const codexValueOptions = new Set(['-c', '--config', '--enable', '--disable', '--env', '--remote', '--remote-auth-token-env',
  '-i', '--image', '-m', '--model', '--local-provider', '-p', '--profile', '-s', '--sandbox',
  '-C', '--cd', '--add-dir', '-a', '--ask-for-approval'])

function isPolicyFlag(arg: string): boolean {
  return arg === '-s' || arg === '-a' || arg === '--sandbox' || arg === '--ask-for-approval'
}

/** A missing policy enum must not swallow the next native option and orphan its argument. */
export function codexTakesLaunchValue(arg: string, next: string | undefined): boolean {
  return codexValueOptions.has(arg) && !(isPolicyFlag(arg) && next !== undefined && codexValueOptions.has(next))
}

/** Only the as-ops routing command declares a forwarding separator. Other commands can carry literal prompt data. */
export function codexLaunchOptionStart(args: readonly string[]): number {
  if (args[0] !== 'as-ops') return 0
  if (args[1] === '--mode' && /^[^-\s]\S*$/.test(args[2] ?? '') && args[3] === '--') return 4
  return /^--mode=\S+$/.test(args[1] ?? '') && args[2] === '--' ? 3 : 0
}

export const CODEX_LAUNCH = {
  launchOptions: CODEX_LAUNCH_OPTIONS,
  launchOptionStart: codexLaunchOptionStart,
  takesLaunchValue: codexTakesLaunchValue
}

export function codexConfigValue(arg: string, next: string | undefined): string | undefined {
  if (arg === '-c' || arg === '--config') return next
  if (arg.startsWith('--config=')) return arg.slice('--config='.length)
  if (arg.startsWith('-c=')) return arg.slice(3)
  if (arg.startsWith('-c')) return arg.slice(2)
}

/** Only the private reader replaces policy. Native option values and the literal footer are opaque. */
export function codexNativeReadArgs(args: readonly string[]): string[] {
  let index = codexLaunchOptionStart(args)
  const result = args.slice(0, index)
  for (; index < args.length && args[index] !== '--'; index++) {
    const arg = args[index]!
    const next = args[index + 1]
    if (coupledPermissions.some(({ flag }) => flag === arg)) continue
    const split = next !== undefined && codexTakesLaunchValue(arg, next)
    if (isPolicyFlag(arg)) {
      if (split) index++
      continue
    }
    if (arg.startsWith('--sandbox=') || arg.startsWith('--ask-for-approval=') || arg.startsWith('-s') || arg.startsWith('-a')) continue
    const config = codexConfigValue(arg, next)
    if (split) index++
    if (config !== undefined && config.includes('=')) {
      const key = config.slice(0, config.indexOf('=')).trim()
      if (key === 'sandbox_mode' || key === 'approval_policy') continue
    }
    result.push(arg)
    if (split) result.push(next)
  }
  // Codex 0.177.4 accepts the root CLI flags but app-server config/read still reports
  // the configured permissions unless the private configuration layer also pins them.
  return [...result, '-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"',
    '-s', 'read-only', '-a', 'never', 'app-server', '--stdio', ...args.slice(index)]
}
