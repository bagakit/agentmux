import { useLayoutEffect, useRef } from 'react'
import { groupComposerSuggestions, type ComposerSuggestion } from '@agentmux/client-ui/composer-completion'
import { composerChoiceReadingProps } from '@agentmux/client-ui/composer-choice-reading'
import { ComposerPicker } from './ComposerPicker'
import { SearchChoiceOption } from '@agentmux/client-ui/widgets/search-choice'
import { useComposerMaterials, type ComposerMaterialContext } from '../lib/use-composer-materials'
import { SemanticIcon } from './semantic-icons'

type Picker = {
  context: ComposerMaterialContext
  onPick(item: ComposerSuggestion): void
}

function MaterialChoices({ context, query, onPick }: Picker & { query: string }) {
  const { items, feedback, controls, listKey } = useComposerMaterials(context, query, 'picker')
  const groups = groupComposerSuggestions(items)
  const results = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { if (results.current) results.current.scrollTop = 0 }, [listKey, query])
  return <>{controls}
    <div className="composer-material-results" ref={results}>
      {[...groups].map(([group, choices]) => <div className="composer__suggestion-group" role="group" aria-label={group} key={group}>
        {groups.size > 1 ? <h4>{group}</h4> : null}
        {choices.map(item => {
          const title = item.label ?? item.text
          const detail = item.unavailableReason ?? item.description
          return <SearchChoiceOption key={item.id ?? item.text} disabled={Boolean(item.unavailableReason)}
            {...composerChoiceReadingProps([title, item.contextLabel, detail].filter(Boolean).join('\n'))}
            onClick={() => onPick(item)}>
            {item.icon ?? <SemanticIcon name="object.link" size={14} />}
            <span><span data-choice-reading=""><span>{title}{item.contextLabel && ' · ' + item.contextLabel}</span></span>
              {detail ? <small data-choice-reading=""><span>{detail}</span></small> : null}</span>
          </SearchChoiceOption>
        })}
      </div>)}
      {feedback ? <div className="search-choice__hint">{feedback}</div> : null}
    </div>
  </>
}

export function ComposerMaterialsTool({ context, disabled, presented, onPick }: Picker & { disabled: boolean; presented: boolean }) {
  return <ComposerPicker grid className="composer-material-picker" label="References" searchLabel="Find references" clearLabel="Clear reference search"
    presented={presented}
    icon="object.link" action="Choose a reference" disabled={disabled} prefix={context.prefix}
    purpose="Reference files, folders, browser pages, Capsules, Recall notes or knowledge.">
    {(_, choose, search) => <MaterialChoices context={context} query={search.value.trimStart()}
      onPick={item => item.keepOpen ? search.refine(item.text + '/') : choose(() => onPick(item))} />}
  </ComposerPicker>
}
