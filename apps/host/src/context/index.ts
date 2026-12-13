import { AgentMuxError, type ContinuousProgressLoop, type UserContextChannel } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { privateAgentCheck, type AgentAudience } from './connectors/agent.js'
import { readOriginalMoteConfiguration } from '../mote-resources.js'
import type { UserProfile } from './human/profile.js'
import { createMoteContext, type MoteContextOptions } from './mote/index.js'
import { ContextMux } from './amux/index.js'
import { ContextStore } from './store.js'
import { HookRunner } from '../automation-hook-runner.js'
import { AutomationHooks } from '../automation-hooks.js'

export function createHostContext(options: {
  main: MoteContextOptions['main']
  agentAudience: AgentAudience
  path: string
  configurationPath: string
  automation?: import('@agentmux/automation/runtime').AutomationRuntime
  quotaBytes?: number
  channels?: readonly UserContextChannel[]
}) {
  const mote = createMoteContext({ main: options.main, assertPrivateAgent: privateAgentCheck(options.agentAudience) })
  const store = new ContextStore(options.path, options.quotaBytes)
  const owner = new ContextMux({
    path: options.path,
    ...(options.channels ? { channels: options.channels } : {}),
    async profile() {
      const config = await readOriginalMoteConfiguration(options.configurationPath)
      if (!config || typeof config !== 'object') throw new AgentMuxError('Check the original user profile settings.', 'CONTROL_UNAVAILABLE')
      return (config as { profile?: Partial<UserProfile> }).profile
    },
    resumeHooks: () => runner.wake(),
    authorize: mote.authorize,
    qualify: mote.qualify
  }, store)
  const runner = new HookRunner(store,owner,mote.authorize,privateAgentCheck(options.agentAudience),options.automation)
  const automationHooks = new AutomationHooks(store,mote,adapter => owner.supportsAutomation(adapter),runner,
    adapter => owner.automationChannel(adapter).automationEvents)
  return {
    runner,
    owner,
    automationHooks,
    readSharing: (after: string) => ({
      ...store.sharing({ after }, adapter => owner.supportsAutomation(adapter), 'hooks'),
      latestRecording: (subscription: import('@agentmux/core').ContextSubscription) => store.hooks.latestRecording(subscription),
      latestEvent: (subscription: import('@agentmux/core').ContextSubscription, rule: import('@agentmux/core').AutomationHookRule) =>
        store.hooks.latestEvent(subscription, rule)
    }),
    heartbeat: (target: MotePreferencesTarget, loop: ContinuousProgressLoop) => mote.heartbeat(owner, automationHooks, target, loop),
    close() { runner.close(); mote.close(); owner.close() }
  }
}
