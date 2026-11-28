import { createCodexLaunchHooks } from '@agentmux/providers/codex/launch-hooks'
import { createCodexHookActivation } from '@agentmux/providers/codex/hook-activation'
import { AgentMuxError } from '../errors.js'
import { HOOK_COMMAND_TIMEOUT_SECONDS, runScopedHookCommand } from './shared.js'
import { withAppServerNativeRead } from './app-server.js'

// Codex's passive response is independent of the event. The worker owns event
// dispatch and the original capability, so no event parser travels in argv.
const codexLaunchCommand = `/bin/sh -c '
if [ "\${AGENTMUX_ENV-}" = 1 ] && [ "\${AGENTMUX_PROVIDER_ID-}" = codex ]; then
  if [ -x "\${AGENTMUX_HOOK_NODE-}" ] && [ -f "\${AGENTMUX_HOOK_RUNNER-}" ]; then
    ELECTRON_RUN_AS_NODE=1 AGENTMUX_HOOK_PROVIDER=codex exec "$AGENTMUX_HOOK_NODE" "$AGENTMUX_HOOK_RUNNER" --launch-scoped "$@"
  fi
  printf "%s\\n" "[AgentMux Hook] Original runtime unavailable. Hook delivery is unconfirmed." >&2
fi
printf "{}\\n"
' amux-hook`

const launch = createCodexLaunchHooks({ HOOK_COMMAND_TIMEOUT_SECONDS, runScopedHookCommand: () => codexLaunchCommand,
  retainedLaunchCommand: runScopedHookCommand('codex') })
export const { codexManagedHooks, codexManagedHookConfigs, isCodexManagedHookConfig, withCodexLaunchHooks }: ReturnType<typeof createCodexLaunchHooks> = launch
export const inspectCodexHookActivation = createCodexHookActivation({ AgentMuxError, withAppServerNativeRead, ...launch })
