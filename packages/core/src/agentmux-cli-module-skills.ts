import { guideIndex, guideSharedModuleCommandContract } from './generated/agentmux-guides.js'
import { AGENTMUX_CLI_COMMANDS, type AgentMuxCliCommand } from './agentmux-cli-commands.js'
import { moduleSkillCommand } from './agentmux-cli-guide-commands.js'
import { goalRoleGuidance } from './goal-role-guidance.js'
import { AGENTMUX_PROTOCOL_CATALOG } from './amux-protocol.js'
import { guideText } from './guide-text.js'
import { GUIDE_DOCUMENTS, MODULE_GUIDES } from './generated/agentmux-guides-index.js'

const definitions: Readonly<Record<string, typeof MODULE_GUIDES[keyof typeof MODULE_GUIDES]>> = MODULE_GUIDES
const commands = new Map(AGENTMUX_CLI_COMMANDS.map(command => ['command:' + command.method, command]))

// Listing modules only needs metadata. Resolve facts when the selected document requests them.
function guideFact(key: string): string | undefined {
  if (key === 'goal-manager-context') return goalRoleGuidance({ role: 'manager' })
  if (key === 'protocol-catalog') return AGENTMUX_PROTOCOL_CATALOG.map(entry =>
    `- ${entry.title} (${entry.id}, ${entry.form})\n  ${entry.description}`).join('\n')
  const command = commands.get(key)
  return command && `amux ${command.method.replaceAll('.', ' ')}${command.usage ? ' ' + command.usage : ''}`
}

export interface AgentMuxCliModule {
  root: string
  summary: string
  roles: string
  when: string
  readCommand: string
}

const registeredRoots = new Set(AGENTMUX_CLI_COMMANDS.map(command => command.method.split('.')[0]!))

export function agentMuxModuleSkillEntry(root: string): string | null {
  return registeredRoots.has(root) && Object.hasOwn(definitions, root) ? moduleSkillCommand(root) : null
}

/** Includes unsupported document slots honestly, so a missing owner is never silently hidden. */
export function agentMuxCliModuleCatalog(): readonly AgentMuxCliModule[] {
  return [...registeredRoots].map(root => {
    const definition = Object.hasOwn(definitions, root) ? definitions[root] : undefined
    return { root, summary: definition?.summary ?? 'Module guidance unavailable in this version',
      roles: definition?.roles ?? 'Use current command help', when: definition?.when ?? 'Inspect supported commands before acting',
      readCommand: moduleSkillCommand(root) }
  })
}

/** Local versioned document rendering only: no service, filesystem or Runtime access. */
export function agentMuxModuleSkill(root: string): string | null {
  if (!agentMuxModuleSkillEntry(root)) return null
  const definition = definitions[root]!
  return `---\nname: amux-${root}\ndescription: ${definition.summary}.\n---\n\n# ${root} module\n\nRoles: ${definition.roles}.\nRead when: ${definition.when}.\n\n${guideText(definition.guide, guideFact)}\n\n${guideText(guideSharedModuleCommandContract, { 'module-root': root })}`
}

export function agentMuxPlaybook(id: NonNullable<AgentMuxCliCommand['playbook']>) {
  const document = guideText({ id, text: GUIDE_DOCUMENTS[id] }, guideFact)
  return { readOnly: true, format: 'markdown', document } as const
}

export function agentMuxBaseSkill(): string {
  const directory = agentMuxCliModuleCatalog().map(module =>
    `| ${module.root} | ${module.when} | \`${module.readCommand}\` |`).join('\n')
  return guideText(guideIndex, { 'module-directory': directory }) + '\n'
}
