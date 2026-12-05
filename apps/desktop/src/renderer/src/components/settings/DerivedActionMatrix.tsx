import type { AgentDeriveDefinition, AgentDeriveRoute, AgentDerivedActionsConfig } from '@agentmux/core/agent-derived-actions'

const KINDS = { 'built-in': 'Official', preset: 'Preset', custom: 'Yours' }
const TARGETS: Record<AgentDeriveRoute['target'], string> = {
  'new-agent': 'New Agent', 'existing-agent': 'Existing Agent', mote: 'Mote Main',
  'native-fork': 'Native fork', 'experience-mote': 'Mote', topic: 'Topic'
}
const TRIGGERS: Record<AgentDeriveRoute['trigger'], string> = {
  'choose-executor': 'Choose an Executor', 'launch-if-ready': 'Start with the default Executor if the destination and settings are confirmed',
  'confirm-launcher': 'Confirm in Launcher', 'send-task': 'Send task', 'confirm-handoff': 'Confirm handoff',
  'review-fork': 'Review with the original Provider', 'review-experience': 'Review the proposal before sharing'
}

function Routes({ heading, routes }: { heading: string; routes: readonly AgentDeriveRoute[] }) {
  const groups = new Map<string, AgentDeriveRoute[]>()
  for (const route of routes) {
    const key = `${route.trigger}/${route.materialTrigger ?? ''}`
    groups.set(key, [...(groups.get(key) ?? []), route])
  }
  return <td role="cell">
    <span className="derive-matrix__heading" aria-hidden="true">{heading}</span>
    {groups.size ? [...groups].map(([key, group]) => {
      const { trigger, materialTrigger } = group[0]!
      return <div key={key} className="derive-matrix__route">
        <strong>{group.map(route => TARGETS[route.target]).join(' or ')}</strong> <span>{TRIGGERS[trigger]}</span>
        {materialTrigger ? <div>{TRIGGERS[materialTrigger]} when only context is available.</div> : null}
      </div>
    }) : <span className="derive-matrix__unsupported">Not supported</span>}
  </td>
}

const SINGLE = 'One source Agent', MULTIPLE = 'Multiple source Agents'

export function DerivedActionMatrix({ catalog, defaults, changed, problems }: {
  catalog: readonly AgentDeriveDefinition[]
  defaults: NonNullable<AgentDerivedActionsConfig['handoffDefaults']>
  changed: ReadonlySet<string>
  problems: ReadonlyMap<string, string>
}) {
  return <div className="derive-matrix" tabIndex={0} role="region" aria-label="Compare actions">
    <table className="settings-data-table" role="table" aria-label="Support matrix">
      <thead role="rowgroup"><tr role="row">
        <th scope="col" role="columnheader">Action</th>
        <th scope="col" role="columnheader">{SINGLE}</th>
        <th scope="col" role="columnheader">{MULTIPLE}</th>
      </tr></thead>
      <tbody role="rowgroup">{catalog.map(item => {
        const key = `${item.kind}:${item.id}`
        const selected = item.kind === 'built-in' ? defaults[item.id] : undefined
        return <tr key={key} role="row" data-derive-definition={key}>
          <th scope="row" role="rowheader">
            <strong>{item.label.trim() || 'Untitled action'}</strong>
            <div className="derive-matrix__status">
              {KINDS[item.kind]}
              {item.hidden ? <span className="derived-actions__badge">Hidden</span> : null}
              {changed.has(key) ? <span className="derived-actions__badge" data-status="unsaved">Unsaved</span> : null}
              {item.kind === 'custom' && problems.has(item.id) ? <span className="derived-actions__badge" data-status="invalid">Check</span> : null}
            </div>
            {item.handoffChoices.length ? <div className="derive-matrix__handoff">Optional handoff
              {item.handoffChoices.map(choice => <div key={choice.id}>{choice.label}{selected?.includes(choice.id) ? ' (default)' : ''}</div>)}
            </div> : null}
          </th>
          <Routes heading={SINGLE} routes={item.single} />
          <Routes heading={MULTIPLE} routes={item.multiple} />
        </tr>
      })}</tbody>
    </table>
  </div>
}
