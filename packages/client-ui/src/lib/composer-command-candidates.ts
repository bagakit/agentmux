import { groupComposerSuggestions, matchingComposerSuggestions, type ComposerSuggestion } from './composer-completion.js'
import { promptLibrary, promptReference } from '@agentmux/core/prompt-library'
import { encodeSemanticReference } from './composer-semantic-reference.js'

/** The presentation fields of the original Settings Prompt; clients never own a second library. */
export type ComposerPrompt = { id: string; keyword: string; label: string; body: string; providerId?: string }
export const SHORTCUT_GROUP_LABEL = 'Shortcuts'
export const AGENT_COMMAND_GROUP_LABEL = 'Agent commands'

export function matchingComposerCommandGroups(commands: readonly ComposerSuggestion[], query: string) {
  return groupComposerSuggestions(matchingComposerSuggestions(commands, { kind: 'command', query }))
}

export function composerShortcutsForProvider<T extends ComposerPrompt>(prompts: readonly T[], providerId: string | undefined): T[] {
  return prompts.filter(prompt => prompt.providerId === undefined || prompt.providerId === providerId)
}

/** Desktop and Mobile insert the same semantic body, including when a native command has the same word. */
export function composerCommandCandidates<T extends ComposerPrompt>(prompts: readonly T[], providerId: string | undefined,
  commands: readonly { text: string; description: string }[]) {
  const { resolved } = promptLibrary(prompts)
  const shortcuts = composerShortcutsForProvider(prompts, providerId).flatMap(prompt => resolved.get(prompt.id) ?? [])
  return commandChoices(shortcuts, commands, false)
}

/** Exclude the edited prompt and all its dependents. They would introduce a cycle. */
export function nestedPromptCandidates<T extends ComposerPrompt>(prompts: readonly T[], parent: T,
  commands: readonly { text: string; description: string }[], links = promptLibrary(prompts)) {
  const blocked = new Set([parent.id])
  for (const id of blocked) for (const other of links.parents.get(id) ?? []) blocked.add(other)
  return commandChoices(composerShortcutsForProvider(prompts, parent.providerId).filter(item =>
    !blocked.has(item.id) && links.resolved.has(item.id) && item.keyword.trim() && item.body.trim()), commands, true)
}

function commandChoices<T extends ComposerPrompt>(shortcuts: T[], commands: readonly { text: string; description: string }[], link: boolean) {
  const suggestion = (shortcut: T, keyword: boolean): ComposerSuggestion => ({
    id: `shortcut:${shortcut.id}`, text: keyword ? shortcut.keyword : `/${shortcut.keyword}`, label: keyword ? shortcut.keyword : shortcut.label || shortcut.keyword, group: SHORTCUT_GROUP_LABEL,
    description: `${shortcut.keyword} · Insert prompt`, searchText: `${shortcut.keyword} ${shortcut.label}`,
    // Encode only the selected body. A shared child can occur many times in many parents.
    get insertText() {
      return link ? promptReference(shortcut.id) : encodeSemanticReference({ kind: 'subcommand', token: `/${shortcut.keyword}`, label: shortcut.label, reference: shortcut.body })
    }
  })
  return { shortcuts,
    commands: [...shortcuts.map(item => suggestion(item, false)), ...commands.map(command => ({ ...command, id: `command:${command.text}`,
      label: command.text, group: AGENT_COMMAND_GROUP_LABEL, insertText: command.text }))],
    promptKeywords: shortcuts.map(item => suggestion(item, true)) }
}
