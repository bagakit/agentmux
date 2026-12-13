import type { ComposerSuggestion } from '@agentmux/client-ui/composer-completion'
import { composerChoiceReadingProps } from '@agentmux/client-ui/composer-choice-reading'
import { matchingComposerCommandGroups } from '@agentmux/client-ui/composer-command-candidates'
import { SearchChoiceOption } from '@agentmux/client-ui/widgets/search-choice'
import { ComposerPicker } from './ComposerPicker'
import { SemanticIcon } from './semantic-icons'

export function ComposerCommandPicker({ commands, active, disabled, prefix, onPick }: {
  commands: readonly ComposerSuggestion[]; active: boolean; disabled: boolean; prefix: string | null
  onPick(command: ComposerSuggestion): void
}) {
  return commands.length ? <ComposerPicker label="Commands" searchLabel="Find commands" clearLabel="Clear commands search" previewOnHover
      presented={active}
      icon="object.subcommand" action="Choose a command" purpose="Insert a command or saved prompt."
      disabled={disabled} prefix={prefix}>
      {(query, choose) => {
        const groups = matchingComposerCommandGroups(commands, query)
        return <>
        {[...groups].map(([group, choices]) => <div className="composer__suggestion-group" role="group" aria-label={group || 'Commands'} key={group}>
          {groups.size > 1 ? <h4>{group || 'Commands'}</h4> : null}
          {choices.map(command => <SearchChoiceOption key={command.id ?? command.text} disabled={disabled} {...composerChoiceReadingProps(`${command.label ?? command.text}\n${command.description}`)} onClick={() => choose(() => { onPick(command) })}>
            <SemanticIcon name="object.subcommand" size={13} /><span><span data-choice-reading=""><span>{command.label ?? command.text}</span></span><small data-choice-reading=""><span>{command.description}</span></small></span>
          </SearchChoiceOption>)}
        </div>)}
        {!groups.size ? <div className="search-choice__hint" role="status">No matching commands.</div> : null}
        </>
      }}
    </ComposerPicker> : null
}
