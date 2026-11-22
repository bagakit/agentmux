import { ACP_INTERACTION_OPTION } from '../acp/launch-options.js'

export const ANTIGRAVITY_TERMINAL_IMMEDIATE = {
  id: 'terminal-immediate', label: 'Terminal · Join turn',
  description: 'While busy, new messages join the current turn after the current step.',
  argv: [], settings: { queuedMessages: 'send-immediately' },
} as const
const { settings: _settings, ...immediateChoice } = ANTIGRAVITY_TERMINAL_IMMEDIATE

// AGY's top-level value-taking flags consume the next token, even when it is "--".
const valueFlags = new Set([
  'add-dir', 'agent', 'conversation', 'effort', 'i', 'input-format', 'json-schema', 'log-file', 'mode',
  'model', 'output-format', 'p', 'print', 'print-timeout', 'project', 'prompt',
  'prompt-interactive', 'r', 'resume', 'settings'
])

export function antigravitySettingsArgument(args: readonly string[]) {
  let effective: { offset: number; length: number; value: string | undefined } | undefined
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!
    if (argument === '--' || argument === '-' || !argument.startsWith('-')) break
    const offset = index
    const equals = argument.indexOf('=')
    const name = argument.slice(argument.startsWith('--') ? 2 : 1, equals === -1 ? undefined : equals)
    const value = equals !== -1 ? argument.slice(equals + 1) : valueFlags.has(name) ? args[++index] : undefined
    if (name === 'settings') effective = { offset, length: index - offset + 1, value }
  }
  return effective
}

// antigravity (agy) top-level boolean `--sandbox` ("Run in a sandbox with terminal restrictions enabled"),
// verified against the installed binary's own `--help`. A boolean switch expressed as two choices: the
// default contributes NO argv (agy's normal, unsandboxed mode) and the sandboxed choice contributes the
// flag. The flag ADDS containment, so enabling it is the 'safe' tier; the unsandboxed default runs terminal
// commands without restriction and honestly carries 'caution'. `--model` is a free string — no enum.
export const ANTIGRAVITY_LAUNCH_OPTIONS = [
  {
    ...ACP_INTERACTION_OPTION,
    description: 'Choose a terminal sending policy or a structured ACP session.',
    choices: [
      { ...ACP_INTERACTION_OPTION.choices[0], description: 'Use AGY’s Queued Messages setting.' },
      immediateChoice,
      ACP_INTERACTION_OPTION.choices[1]
    ]
  },
  {
    id: 'sandbox',
    argumentAliases: [{ flag: '-s', arity: 1 }, { flag: '--yolo', arity: 0 }, { flag: '--approve-for-me', arity: 0 }, { flag: '--dangerously-bypass-approvals-and-sandbox', arity: 0 }],
    label: 'Sandbox',
    description: 'Whether Antigravity runs with terminal restrictions.',
    choices: [
      { id: 'default', label: 'Off', description: 'No sandbox — terminal commands run unrestricted.', tier: 'caution', argv: [] },
      { id: 'sandboxed', label: 'Sandboxed', description: 'Run with terminal restrictions enabled.', tier: 'safe', argv: ['--sandbox'] }
    ]
  }
] as const
