import { guideActionsCapsuleOpen, guideActionsGoalStart, guideActionsSystemEndpoint, guideSharedCommandSafety, guideSharedGoalExecutor, guideSharedGoalPlan, guideSharedGoalRelations } from './generated/agentmux-guides.js'
import { goalRoleGuidanceContract } from './goal-role-guidance.js'
import { GLOBAL_GOAL_PATROL_GUIDANCE } from './goal-patrol.js'
import { guideText } from './guide-text.js'
import { AGENTMUX_NOTE_GUIDE } from './agentmux-cli-note-guide.js'
import { AGENTMUX_CLI_COMMANDS, type AgentMuxCliCommand } from './agentmux-cli-commands.js'
import { AGENTMUX_BROWSER_PROGRAM_GUIDE, AGENTMUX_BROWSER_TASK_GUIDE, AGENTMUX_BROWSER_TARGET_GUIDE } from './agentmux-cli-browser-guide.js'
import { AGENTMUX_SETTINGS_RESOURCE_GUIDE, toolkitGuide, AGENTMUX_GOAL_CREATE_GUIDE } from './agentmux-cli-resource-guide.js'
import { AGENT_OPEN_WORKFLOW, NATIVE_RESUME_GUIDE, GIT_GUIDE, DEVICE_GUIDE, GOAL_ACTIVITY_GUIDE } from './agentmux-cli-shared-guides.js'
import { AGENT_EXECUTION_GUIDE } from './agent-execution-guide.js'
import { agentMuxBaseSkill, agentMuxCliModuleCatalog, agentMuxModuleSkillEntry } from './agentmux-cli-module-skills.js'

export { AGENTMUX_SELF_CONTEXT_VERB } from './agent-self-context.js'
const syntax = (entry: AgentMuxCliCommand) => `amux ${entry.method.replaceAll('.', ' ')}${entry.usage ? ' ' + entry.usage : ''}`
const entries = (path: string) => AGENTMUX_CLI_COMMANDS.filter(entry => entry.method === path || entry.method.startsWith(path + '.'))
/** Only immediate descendants: an object index does not unfold unrelated branches. */
const list = (path: string, selected: readonly AgentMuxCliCommand[]) => {
  const depth = path ? path.split('.').length + 1 : 1
  const children = [...new Set(selected.filter(entry => entry.method !== path).map(entry => entry.method.split('.').slice(0, depth).join('.')))]
  return children.map(child => {
    const exact = selected.find(entry => entry.method === child)
    return `  amux ${child.replaceAll('.', ' ')}${exact?.usage ? ' ' + exact.usage : ''}\n    ${exact?.summary ?? 'Subcommands; read --help at this path.'}`
  }).join('\n')
}
const ENDPOINT_GUIDE = /* @__PURE__ */ guideText(guideActionsSystemEndpoint)
const CAPSULE_OPEN_GUIDE = /* @__PURE__ */ guideText(guideActionsCapsuleOpen)

const COMMON = /* @__PURE__ */ guideText(guideSharedCommandSafety)

export const AGENTMUX_CLI_HELP = `amux — object-first Agent and Desktop control

Usage: amux [--endpoint <descriptor> | --source-host <ID>] <object> <action> [arguments]
       amux whoami
       amux --help [object [action]]
       amux --skill
       amux <module> --skill
       amux --version

Modules (read amux MODULE --help for operations, MODULE --skill for guidance):
${agentMuxCliModuleCatalog().map(module => `  amux ${module.root}\n    ${module.summary}`).join('\n')}

${COMMON}`

export function agentMuxCommandHelp(path: string): string | null {
  const selected = entries(path)
  if (!selected.length) return null
  const exact = selected.find(entry => entry.method === path)
  const conversation = /^space\.mote\.(group|direct)(\.|$)/u.test(path)
  const moduleEntry = agentMuxModuleSkillEntry(conversation ? 'mote' : path.split('.')[0]!)
  const moduleGuide = moduleEntry ? `Module guide (local, read-only): ${moduleEntry}\nParameters and legal values below come from this version's command registration.` : ''
  const isToolkit = path === 'toolkit' || path.startsWith('toolkit.')
  const guide = path === 'system.endpoint' ? ENDPOINT_GUIDE
    : path === 'capsule.open' ? CAPSULE_OPEN_GUIDE
    : path === 'notebook' ? AGENTMUX_NOTE_GUIDE
    : path.startsWith('notebook.') ? 'Read amux notebook --help for original Note content, links and editing conditions.'
    : path === 'device' ? DEVICE_GUIDE
    : path === 'device.link' ? 'Authenticated Agents can read the link on their exact execution Host. The result contains url (complete public offer), pageUrl, relay, mobileAccess and candidates: this Mac’s local-network IPv4 addresses with interface name and OS port label, one marked preferred (the default-route adapter when the OS reports it and it has a local-network address and is not a VPN tunnel, otherwise the first wired or wireless adapter). Without --address the link uses the preferred address; --address IPV4 uses that candidate and fails with INVALID_CONTROL_REQUEST when it is not one, never falling back to another address. A candidate describes the local adapter only, not whether the phone can reach it. A known address remains readable while disconnected. Reading does not enroll or revoke a device.'
    : path.startsWith('device.') ? 'Read amux device --help for trusted local administration and device identity.'
    : path === 'git' ? GIT_GUIDE
    : path.startsWith('git.') ? 'Read amux git --help for original repository identity, working changes and worktree closeout.'
    : path === 'agent.native' ? NATIVE_RESUME_GUIDE
    : path.startsWith('agent.native.') ? 'Before native discovery or recovery, read amux agent native --help for original source and recovery conditions.'
    : path === 'agent.execution' ? AGENT_EXECUTION_GUIDE
    : path === 'agent.open' ? `${AGENT_OPEN_WORKFLOW}\nBefore choosing a destination read amux space --skill. Native resume/fork also requires amux agent native --help.`
    : path === 'space.mv' || path === 'file.open' || path === 'browser.open' ? 'Before choosing or changing a work surface, read amux space --skill. Selection, presentation and input focus are separate receipts.'
    : isToolkit ? toolkitGuide(path)
    : path === 'settings' ? AGENTMUX_SETTINGS_RESOURCE_GUIDE
    : path.startsWith('settings.') ? 'Read amux settings --help for configuration ownership and compare-and-save conditions.'
    : path === 'goal.create' ? AGENTMUX_GOAL_CREATE_GUIDE
    : path === 'goal.plan' ? guideText(guideSharedGoalPlan)
    : path === 'goal.start' ? guideText(guideActionsGoalStart)
    : path === 'goal.update' || path === 'goal.assign' || path === 'goal.handoff' ? guideText(guideSharedGoalRelations)
    : path === 'goal.report' ? guideText(guideSharedGoalExecutor)
    : path === 'goal.delegations' ? goalRoleGuidanceContract()
    : path === 'goal.activity' ? GOAL_ACTIVITY_GUIDE
    : path === 'goal.patrol.all' ? GLOBAL_GOAL_PATROL_GUIDANCE
    : path === 'browser.task' ? AGENTMUX_BROWSER_TASK_GUIDE
    : path.startsWith('browser.task.') ? 'Read amux browser task --help for task parameters, run/cursor and human-checkpoint boundaries.'
    : path === 'browser.targets' ? AGENTMUX_BROWSER_TARGET_GUIDE : ''
  const children = list(path, selected)
  const operations = children ? `\n\nSubcommands:\n${children}` : ''
  const details = exact ? `${exact.details ?? ''}\n\n` : ''
  const body = isToolkit
    ? [exact?.details, guide, exact && 'Module guide: amux toolkit --skill'].filter(Boolean).join('\n\n')
    : `${details}${moduleGuide}\n\n${COMMON}\n\n${guide}`
  if (!exact) return `${path.replaceAll('.', ' ')}${operations}\n\n${body}`
  const flags = Object.entries(exact.flags ?? {}).map(([name, kind]) => name + (kind === 'boolean' ? '' : ' VALUE')).join(' ')
  return `${exact.summary}\n\nUsage: ${syntax(exact)}${flags ? '\n\nRegistered options: ' + flags : ''}${operations}\n\n${body}${path === 'browser.run' ? '\n\n' + AGENTMUX_BROWSER_PROGRAM_GUIDE : ''}`
}

export const AGENTMUX_CLI_SKILL = agentMuxBaseSkill()
