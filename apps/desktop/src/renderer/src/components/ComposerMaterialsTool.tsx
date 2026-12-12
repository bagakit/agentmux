import { useLayoutEffect, useRef } from 'react'
import { groupComposerSuggestions, type ComposerSuggestion } from '@agentmux/client-ui/composer-completion'
import { composerChoiceReadingProps } from '@agentmux/client-ui/composer-choice-reading'
import { SearchChoiceDialog, SearchChoiceOption } from '@agentmux/client-ui/widgets/search-choice'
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

function composerGap(button: HTMLButtonElement, placement: string) {
  const anchor = button.getBoundingClientRect()
  if (placement.startsWith('top')) {
    const composer = button.closest('.composer') ?? button.closest('.launcher-tools')?.previousElementSibling
    return composer ? anchor.top - composer.getBoundingClientRect().top + 4 : 4
  }
  // When Floating UI flips below the toolbar, keep the Launch and Mote actions clear.
  const actions = button.closest('.launch-surface')?.querySelector('.launch-surface__footer')
  return actions ? actions.getBoundingClientRect().bottom - anchor.bottom + 4 : 4
}

export function ComposerMaterialsTool({ context, disabled, presented, onPick }: Picker & { disabled: boolean; presented: boolean }) {
  const title = context.prefix ? 'Choose a reference (' + context.prefix + ')' : 'Choose a reference'
  return <SearchChoiceDialog grid className="composer-material-picker" label="References" searchLabel="Find references" clearLabel="Clear reference search"
    presented={presented} anchorGap={composerGap} boundary={button => button.closest('[data-workbench-region-id]')}
    trigger={<button type="button" disabled={disabled} className="composer-tool" title={title} aria-label="Choose a reference">
      <SemanticIcon name="object.link" size={14} /><span className="composer-tool__label">References</span>
    </button>}>
    {(_, choose, search) => <MaterialChoices context={context} query={search.value.trimStart()}
      onPick={item => item.keepOpen ? search.refine(item.text + '/') : choose(() => onPick(item))} />}
  </SearchChoiceDialog>
}
