import { useId, useState } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import chart from '@agentmux/client-ui/brand/illustrations/concepts/human-source-map.avif'
import './source-guide.css'

const routes = [
  { title: 'For you', steps: [
    ['action.save', 'Save', 'Choose Add source, verify your account and select a chat. Choose Full message to keep text. Saving alone gives no Mote access.'],
    ['action.download', 'Collect', 'Collect now reads one page. New chats default to automatic checks when available. Start with all available history or the last 7 days. Use Backfill dates for a different period.'],
    ['object.history', 'Read history', 'History opens what this Host has saved. If you kept details only, choose Full message in Edit source and collect those dates again for text.']
  ] },
  { title: 'For a Mote', steps: [
    ['toolkit.key', 'Grant access', 'Choose Share with Mote… to review who can read what. For an on-demand connector, share saved history by date. Automatic personal checks do not grant live access. To receive live events, grant a compatible source separately.'],
    ['object.notifications', 'Receive', 'Turn on receiving in Access & Permissions. For live events, choose a source with live access. A dated archive is for reading saved messages.'],
    ['object.automation', 'Create Hook', 'In Automation → Hooks, choose a receiving source, event, prompt and destination. Background checks alone do not run a Mote.']
  ] }
] as const

export function SourceGuide() {
  const [selected, select] = useState<string>()
  const id = useId()
  return <div className="source-guide" role="group" aria-label="Source guide">
    <img alt="" src={chart} draggable={false} />
    <div className="source-guide__map">
      {routes.map(({ title, steps }) => <div key={title} className="source-guide__route" role="group" aria-label={title}>
        <strong>{title}</strong>
        {steps.map(([icon, label, detail]) =>
          <button key={label} type="button" aria-label={'About ' + label} aria-controls={id} aria-pressed={selected === detail}
            onClick={() => select(selected === detail ? undefined : detail)}>
            <span><SemanticIcon name={icon} size={15} aria-hidden="true" /></span>
            {label}
          </button>)}
      </div>)}
      <div className="source-guide__note" id={id} role="status">
        {selected ?? 'Start with all available history or the last 7 days. Use Backfill dates for a custom range.'}
      </div>
    </div>
  </div>
}
