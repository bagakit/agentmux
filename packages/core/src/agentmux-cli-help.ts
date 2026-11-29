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

/** A read-only directory for local documentation. A command may also have children. */
export interface AgentMuxCliHelpEntry {
  readonly path: string
  readonly kind: 'group' | 'command'
  readonly summary: string
  readonly usage?: string
  /** Actual registered option names that the usage line does not spell out. */
  readonly options?: readonly string[]
  /** Owner of the corresponding --skill, including Mote conversations under space. */
  readonly module: string
  readonly children: readonly string[]
}

// Only deduplicate presentation. Invocation and help selection always use
// the registered parser, independent of the displayed syntax and prose.
function additionalOptions(command: AgentMuxCliCommand | undefined) {
  if (!command?.flags) return []
  const visible = new Set(command.usage.match(/--[a-zA-Z0-9-]+/gu))
  return Object.keys(command.flags).filter(name => !visible.has(name))
}

function buildDirectory() {
  const commands = new Map(AGENTMUX_CLI_COMMANDS.map(command => [command.method, command]))
  const modules = new Map(agentMuxCliModuleCatalog().map(module => [module.root, module.summary]))
  const children = new Map<string, string[]>()
  for (const method of commands.keys()) {
    let path = ''
    for (const part of method.split('.')) {
      const parent = path
      path = parent ? parent + '.' + part : part
      if (!children.has(path)) {
        children.set(path, [])
        children.get(parent)?.push(path)
      }
    }
  }
  const paths = new Map<string, AgentMuxCliHelpEntry>()
  for (const [path, descendants] of children) {
    const command = commands.get(path)
    const options = additionalOptions(command)
    const conversation = /^space\.mote\.(group|direct)(\.|$)/u.test(path)
    paths.set(path, Object.freeze({
      path, kind: command ? 'command' : 'group',
      summary: command?.summary ?? modules.get(path) ?? CLI_GROUP_SUMMARIES[path] ?? 'Description unavailable in this build.',
      ...(command?.usage ? { usage: command.usage } : {}),
      ...(options.length ? { options: Object.freeze(options) } : {}),
      module: conversation ? 'mote' : path.split('.')[0]!,
      children: Object.freeze(descendants)
    }))
  }
  return { commands, paths, catalog: Object.freeze([...paths.values()]) }
}
let index: ReturnType<typeof buildDirectory> | undefined
const directory = () => index ??= buildDirectory()

export function agentMuxCliHelpCatalog(): readonly AgentMuxCliHelpEntry[] {
  return directory().catalog
}

export function agentMuxCliGroupHelp(path: string): string | null {
  return directory().paths.get(path)?.kind === 'group' ? agentMuxCommandHelp(path) : null
}

type HelpMode = 'brief' | 'full'
const syntax = (entry: AgentMuxCliHelpEntry, includeUsage: boolean) =>
  `amux ${entry.path.replaceAll('.', ' ')}${includeUsage && entry.usage ? ' ' + entry.usage : ''}`

function list(entry: AgentMuxCliHelpEntry, mode: HelpMode) {
  const { paths } = directory()
  return entry.children.map(path => {
    const child = paths.get(path)!
    const label = child.kind === 'group' ? '[group] ' : ''
    return `  ${syntax(child, mode === 'full')}\n    ${label}${child.summary}`
  }).join('\n')
}

const CAPSULE_OPEN_GUIDE = /* @__PURE__ */ guideText(guideActionsCapsuleOpen)

const COMMON = /* @__PURE__ */ guideText(guideSharedCommandSafety)

export const AGENTMUX_CLI_HELP = `amux — object-first Agent and Desktop control

Usage: amux [--endpoint <descriptor> | --source-host <ID>] <object> <action> [arguments]
       amux whoami
       amux --help [object [action ...]]
       amux --help --full <object> [action ...]   Include syntax, shared rules and complete local references
       amux --skill
       amux <module> --skill
       amux --version

For offline arguments use amux --help MODULE ACTION. A trailing --help or -h can be a literal ID.
Modules (read amux MODULE --help for operations, MODULE --skill for guidance):
${agentMuxCliModuleCatalog().map(module => `  amux ${module.root}\n    ${module.summary}`).join('\n')}

Where supported, --operation-id identifies the original business action.
${COMMON}`

// The short view changes disclosure only. Both views use the same registered
// command, and full references are read locally, before any endpoint resolution.
export const CLI_MANUALS: Readonly<Record<string, () => string>> = {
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

function guideFor(path: string, mode: HelpMode) {
  if (mode === 'full' && CLI_MANUALS[path]) return ''
  const isToolkit = path === 'toolkit' || path.startsWith('toolkit.')
  return path === 'system.endpoint' ? 'Without flags, report the endpoint without connecting. --inspect reads its owner publication. A reply confirms only this response. --stdio relays RPC to the original Unix service. Only --inspect accepts --source-host. Keep the same service, Host and operation IDs after an unknown reply. Never share tokens or private addresses.'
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
    : path === 'browser.run' ? 'Select the exact Browser with amux browser targets. Respect human control. If runRequiresHandoff is true, wait for the person to hand back control in the Browser toolbar. After an unknown effect, inspect the page and use amux browser inspect --operation-id ID before another action.\nRead a program from stdin\n  echo \'return await snapshot()\' | amux browser run --browser ID'
    : path === 'browser.task' ? 'Publishing a draft does not run it. Use the exact saved version and keep the original run ID and cursor. Only the person can approve a human checkpoint.'
    : path.startsWith('browser.task.') ? 'Read amux --help --full browser task for task parameters, run/cursor and human-checkpoint boundaries.'
    : path === 'browser.targets' ? guideText(guideSharedBrowserTargetChoice) +
      '\nReady describes the Browser. Verify the actual navigation separately. Partial coverage cannot confirm an absent page. Association grants no input authority. Respect human control. For embedded browser.run, check runRequiresHandoff separately from control.owner.'
    : ''
}

function details(path: string, mode: HelpMode): string | undefined {
  const { commands, paths } = directory()
  const command = commands.get(path)
  const names = mode === 'full' ? Object.keys(command?.flags ?? {}) : paths.get(path)?.options
  const options = names?.map(name => name + (command?.flags?.[name] === 'boolean' ? '' : ' VALUE')).join(' ')
  return [
    command?.details, options && 'Registered options: ' + options,
    mode === 'full' && command?.fullDetails, guideFor(path, mode)
  ].filter(Boolean).join('\n\n') || undefined
}

/** Additional reading for the selected entry only. No command parsing or service access. */
export function agentMuxCliHelpDetails(path: string): string | undefined {
  return directory().paths.has(path) ? details(path, 'brief') : undefined
}

export function agentMuxCommandHelp(path: string, mode: HelpMode = 'brief'): string | null {
  const entry = directory().paths.get(path)
  if (!entry) return null
  const moduleEntry = agentMuxModuleSkillEntry(entry.module)
  const isToolkit = entry.module === 'toolkit'
  const children = list(entry, mode)
  const full = mode === 'full'
  const expandable = !isToolkit || children || directory().commands.get(path)?.fullDetails || CLI_MANUALS[path]
  return [
    entry.summary,
    !full && expandable && `Full reference: amux --help --full ${path.replaceAll('.', ' ')}`,
    entry.kind === 'command' && `Usage: ${syntax(entry, true)}`,
    details(path, mode),
    entry.children.some(child => directory().commands.get(child)?.positionalData === 1) &&
      `For offline help use amux --help ${path.replaceAll('.', ' ')} ACTION. A trailing --help or -h can be a literal ID.`,
    children && 'Subcommands:\n' + children,
    moduleEntry && `Module guide (local, read-only): ${moduleEntry}`,
    full && !isToolkit && COMMON,
    full && CLI_MANUALS[path]?.()
  ].filter(Boolean).join('\n\n')
}

export const AGENTMUX_CLI_SKILL = agentMuxBaseSkill()
