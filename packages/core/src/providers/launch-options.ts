import { CODEX_LAUNCH, CODEX_LAUNCH_OPTIONS } from '@agentmux/providers/codex/launch-options'
import { CLAUDE_LAUNCH, CLAUDE_LAUNCH_OPTIONS } from '@agentmux/providers/claude/launch-options'
import { GEMINI_LAUNCH_OPTIONS } from '@agentmux/providers/gemini/launch-options'
import { GROK_LAUNCH_OPTIONS } from '@agentmux/providers/grok/launch-options'
import { TRAEX_LAUNCH_OPTIONS } from '@agentmux/providers/traex/launch-options'
import { CURSOR_LAUNCH_OPTIONS } from '@agentmux/providers/cursor/launch-options'
import { HERMES_LAUNCH_OPTIONS } from '@agentmux/providers/hermes/launch-options'
import { ANTIGRAVITY_LAUNCH_OPTIONS } from '@agentmux/providers/antigravity/launch-options'
import { ACP_INTERACTION_OPTION } from '@agentmux/providers/acp/launch-options'
import { PI_LAUNCH_OPTIONS } from '@agentmux/providers/pi/launch-options'
import { withUnrestrictedLaunchOptionArgs, type LaunchOptionDeclaration, type TakesLaunchValue } from '../agent-launch-option.js'

export {
  ANTIGRAVITY_LAUNCH_OPTIONS,
  CODEX_LAUNCH_OPTIONS,
  CLAUDE_LAUNCH_OPTIONS,
  GEMINI_LAUNCH_OPTIONS,
  GROK_LAUNCH_OPTIONS,
  TRAEX_LAUNCH_OPTIONS,
  CURSOR_LAUNCH_OPTIONS,
  HERMES_LAUNCH_OPTIONS
}

const launches: Readonly<Record<string, {
  launchOptions: readonly LaunchOptionDeclaration[]
  launchOptionStart?(args: readonly string[]): number
  takesLaunchValue?: TakesLaunchValue
}>> = Object.freeze({
  codex: CODEX_LAUNCH,
  claude: CLAUDE_LAUNCH,
  gemini: { launchOptions: GEMINI_LAUNCH_OPTIONS },
  grok: { launchOptions: GROK_LAUNCH_OPTIONS },
  pi: { launchOptions: PI_LAUNCH_OPTIONS },
  traex: { launchOptions: TRAEX_LAUNCH_OPTIONS },
  cursor: { launchOptions: CURSOR_LAUNCH_OPTIONS },
  hermes: { launchOptions: HERMES_LAUNCH_OPTIONS },
  antigravity: { launchOptions: ANTIGRAVITY_LAUNCH_OPTIONS },
  kiro: { launchOptions: [ACP_INTERACTION_OPTION] },
  omp: { launchOptions: [ACP_INTERACTION_OPTION] }
})

/** Browser-safe inventory of the original Provider-owned launch declarations. */
export const LAUNCH_OPTIONS_BY_PROVIDER_ID: Readonly<Record<string, readonly LaunchOptionDeclaration[]>> =
  Object.freeze(Object.fromEntries(Object.entries(launches).map(([id, launch]) => [id, launch.launchOptions])))

/** Built-in Provider contributions are lightweight and safe to use from settings/preview consumers. */
export function withUnrestrictedLaunchArgs(providerId: string, args: readonly string[]): string[] | null {
  const launch = Object.hasOwn(launches, providerId) ? launches[providerId] : undefined
  return launch ? withUnrestrictedLaunchOptionArgs(launch.launchOptions, args, launch.takesLaunchValue, launch.launchOptionStart?.(args)) : null
}
