import type { ContextReaction } from '@agentmux/core'
import { Fragment, useId, useState } from 'react'
import { SemanticIcon } from '../theme/icons.js'

const preview = 5

/** A saved reaction is read-only. Names are a sample, never an address book or a list of action targets. */
export function ConversationReactionSummary({ groups }: { groups: readonly ContextReaction[] }) {
  const [selected, select] = useState<string>()
  const id = useId()
  if (!groups.length) return null
  return <div className="conversation-reaction-summary" role="group" aria-label="Reactions">
    {groups.map(({ key, label, emoji, count, names, self }, index) => {
      const known = names ?? (self ? ['You'] : [])
      const canExpand = known.length > preview
      const open = canExpand && key === selected
      const visible = open ? known : known.slice(0, preview)
      const rest = count - visible.length
      const total = label + ' · ' + count + (count === 1 ? ' person' : ' people') + (self ? ', including you' : '')
      const description = total + (visible.length ? ' · ' + visible.join(', ') : '')
      const target = id + '-' + index
      return <div className="conversation-reaction" key={key} data-self={self}>
        <span id={target} role="img" aria-label={description} title={description}>
          <bdi className="conversation-reaction__icon">{emoji || label}</bdi>
          {self && <SemanticIcon name="action.confirm" size={12} aria-hidden="true" />}
          {visible.length ? <span>{visible.map((name, i) =>
            <Fragment key={i}>{i > 0 && ', '}<bdi>{name}</bdi></Fragment>)}</span> : <span>{count}</span>}
          {visible.length > 0 && rest > 0 && (!canExpand || open) &&
            <span title={rest + ' more without saved names'}>+{rest}</span>}
        </span>
        {canExpand && <button type="button" aria-controls={target} aria-expanded={open}
          aria-label={(open ? 'Show fewer names' : 'Show all saved names') + ' · ' + total}
          onClick={() => select(open ? undefined : key)}
          onKeyDown={e => { if (open && e.key === 'Escape') { e.stopPropagation(); select(undefined) } }}>
          {open ? 'Less' : '+' + rest}
        </button>}
      </div>
    })}
  </div>
}
