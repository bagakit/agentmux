import { guideActionsCapsuleOpen, guideActionsGoalStart, guideActionsSystemEndpoint, guideSharedBrowserTargetChoice, guideSharedCommandSafety, guideSharedGoalExecutor, guideSharedGoalPlan, guideSharedGoalRelations } from './generated/agentmux-guides.js'
import { goalRoleGuidanceContract } from './goal-role-guidance.js'
import { GLOBAL_GOAL_PATROL_GUIDANCE } from './goal-patrol.js'
import { guideText } from './guide-text.js'
import { AGENTMUX_NOTE_GUIDE } from './agentmux-cli-note-guide.js'
import { CLI_GROUP_SUMMARIES } from './agentmux-cli-group-summaries.js'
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
    const usage = exact?.usage && !exact.usage.includes('\n') ? ' ' + exact.usage : ''
    const summary = exact?.summary ?? '[group] ' + (CLI_GROUP_SUMMARIES[child] ?? 'Description unavailable in this build.')
    return `  amux ${child.replaceAll('.', ' ')}${usage}\n    ${summary}`
  }).join('\n')
}
const CAPSULE_OPEN_GUIDE = /* @__PURE__ */ guideText(guideActionsCapsuleOpen)

const COMMON = /* @__PURE__ */ guideText(guideSharedCommandSafety)

export const AGENTMUX_CLI_HELP = `amux — object-first Agent and Desktop control

Usage: amux [--endpoint <descriptor> | --source-host <ID>] <object> <action> [arguments]
       amux whoami
       amux --help [object [action ...]]
       amux --help --full <object> [action ...]   Include the complete local reference
       amux --skill
       amux <module> --skill
       amux --version

Modules (read amux MODULE --help for operations, MODULE --skill for guidance):
${agentMuxCliModuleCatalog().map(module => `  amux ${module.root}\n    ${module.summary}`).join('\n')}

${COMMON}`

// The short view changes disclosure only. Both views use the same registered
// command, and full references are read locally, before any endpoint resolution.
const manuals: Readonly<Record<string, () => string>> = {
  'agent.open': () => AGENT_OPEN_WORKFLOW,
  'agent.execution': () => AGENT_EXECUTION_GUIDE,
  'browser.run': () => AGENTMUX_BROWSER_PROGRAM_GUIDE,
  'browser.targets': () => AGENTMUX_BROWSER_TARGET_GUIDE,
  'browser.task': () => AGENTMUX_BROWSER_TASK_GUIDE,
  'goal.plan': () => guideText(guideSharedGoalPlan),
  'goal.report': () => guideText(guideSharedGoalExecutor),
  'system.endpoint': () => guideText(guideActionsSystemEndpoint),
  'goal.delegations': goalRoleGuidanceContract,
  notebook: () => AGENTMUX_NOTE_GUIDE,
  settings: () => AGENTMUX_SETTINGS_RESOURCE_GUIDE
}

export function agentMuxCommandHelp(path: string, mode: 'brief' | 'full' = 'brief'): string | null {
  const selected = entries(path)
  if (!selected.length) return null
  const exact = selected.find(entry => entry.method === path)
  const conversation = /^space\.mote\.(group|direct)(\.|$)/u.test(path)
  const moduleEntry = agentMuxModuleSkillEntry(conversation ? 'mote' : path.split('.')[0]!)
  const moduleGuide = moduleEntry ? `Module guide (local, read-only): ${moduleEntry}` : ''
  const isToolkit = path === 'toolkit' || path.startsWith('toolkit.')
  const guide = path === 'system.endpoint' ? 'Without flags, report the endpoint without connecting. --inspect reads its owner publication. A reply confirms only this response. --stdio relays RPC to the original Unix service. Only --inspect accepts --source-host. Keep the same service, Host and operation IDs after an unknown reply. Never share tokens or private addresses.'
    : path === 'capsule.open' ? CAPSULE_OPEN_GUIDE
    : path === 'notebook' ? 'Read the original Note with notebook inspect --note NOTE_ID --content. Preserve its identity, revision and block anchors. Use file write for the body and notebook apply for catalog changes.'
    : path.startsWith('notebook.') ? 'Read amux --help --full notebook for original Note content, links and editing conditions.'
    : path === 'device' ? DEVICE_GUIDE
    : path === 'device.link' ? 'Authenticated Agents can read the link on their exact execution Host. The result contains url (complete public offer), pageUrl, relay, mobileAccess and candidates: this Mac’s local-network IPv4 addresses with interface name and OS port label, one marked preferred (the default-route adapter when the OS reports it and it has a local-network address and is not a VPN tunnel, otherwise the first wired or wireless adapter). Without --address the link uses the preferred address; --address IPV4 uses that candidate and fails with INVALID_CONTROL_REQUEST when it is not one, never falling back to another address. A candidate describes the local adapter only, not whether the phone can reach it. A known address remains readable while disconnected. Reading does not enroll or revoke a device.'
    : path.startsWith('device.') ? 'Read amux device --help for trusted local administration and device identity.'
    : path === 'git' ? GIT_GUIDE
    : path.startsWith('git.') ? 'Read amux git --help for original repository identity, working changes and worktree closeout.'
    : path === 'agent.native' ? NATIVE_RESUME_GUIDE
    : path.startsWith('agent.native.') ? 'Before native discovery or recovery, read amux agent native --help for original source and recovery conditions.'
    : path === 'agent.execution' ? 'Keep the original execution binding and both Host identities. Inspect the original operation before continuing a request or rejoining its readers.'
    : path === 'agent.open' ? 'Before choosing a destination read amux space --skill. Native resume/fork also requires amux agent native --help. After a lost creation reply, read space inspect --operation-id ID.'
    : path === 'space.mv' || path === 'file.open' || path === 'browser.open' ? 'Before choosing or changing a work surface, read amux space --skill. Selection, presentation and input focus are separate receipts.'
    : isToolkit ? toolkitGuide(path)
    : path === 'settings' ? 'Configuration uses the current Unix user’s authority. Agent identity does not establish human approval. Settings inspect is partial. Check the original revision before saving. CONTROL_UNAVAILABLE means the owner could not be reached. Keep existing settings and healthy Runs.'
    : path.startsWith('settings.') ? 'Read amux settings --help for related commands and amux --help --full settings for ownership and compare-and-save conditions.'
    : path === 'goal.create' ? AGENTMUX_GOAL_CREATE_GUIDE
    : path === 'goal.start' ? guideText(guideActionsGoalStart)
    : path === 'goal.update' || path === 'goal.assign' || path === 'goal.handoff' ? guideText(guideSharedGoalRelations)
    : path === 'goal.report' ? 'Check the original delegation and its frozen criteria before reporting. Retain the original Run and operation IDs through review and verified handoff.'
    : path === 'goal.activity' ? GOAL_ACTIVITY_GUIDE
    : path === 'goal.patrol.all' ? GLOBAL_GOAL_PATROL_GUIDANCE
    : path === 'browser.run' ? 'Select the exact Browser with amux browser targets. Respect human control. After an unknown effect, inspect the page and use amux browser inspect --operation-id ID before another action.\nRead a program from stdin\n  echo \'return await snapshot()\' | amux browser run --browser ID'
    : path === 'browser.task' ? 'Publishing a draft does not run it. Use the exact saved version and keep the original run ID and cursor. Only the person can approve a human checkpoint.'
    : path.startsWith('browser.task.') ? 'Read amux --help --full browser task for task parameters, run/cursor and human-checkpoint boundaries.'
    : path === 'browser.targets' && mode === 'brief' ? guideText(guideSharedBrowserTargetChoice) +
      '\nReady describes the Browser. Verify the actual navigation separately. Partial coverage cannot confirm an absent page. Association grants no input authority. Respect human control.'
    : ''
  const manual = manuals[path]
  const name = path.replaceAll('.', ' ')
  const children = list(path, selected)
  const flags = Object.entries(exact?.flags ?? {}).map(([key, kind]) => key + (kind === 'boolean' ? '' : ' VALUE')).join(' ')
  return [
    exact?.summary ?? CLI_GROUP_SUMMARIES[path] ?? name,
    mode === 'brief' && (exact?.fullDetails || manual) && `Full reference: amux --help --full ${name}`,
    exact && `Usage: ${syntax(exact)}`,
    exact?.details,
    flags && 'Registered options: ' + flags,
    children && 'Subcommands:\n' + children,
    mode === 'full' && exact?.fullDetails,
    guide,
    moduleGuide,
    !isToolkit && COMMON,
    mode === 'full' && manual?.()
  ].filter(Boolean).join('\n\n')
}

export const AGENTMUX_CLI_SKILL = agentMuxBaseSkill()
