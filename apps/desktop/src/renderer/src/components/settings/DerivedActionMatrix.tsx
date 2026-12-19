import { AGENT_MATERIAL_PRESETS, evaluateAgentDeriveCounts,
  type AgentDerivedAction, type AgentMaterialPreset, type AgentDeriveDefinition, type AgentDeriveRoute, type AgentDerivedActionsConfig } from '@agentmux/core/agent-derived-actions'
import { inputSummary } from './DerivedActionInputs'

const KINDS = { 'built-in': 'Official', preset: 'Preset', material: 'Material preset', custom: 'Yours' }
const TARGETS: Record<AgentDeriveRoute['target'], string> = {
  'new-agent': 'New Agent', 'existing-agent': 'Existing Agent', mote: 'Mote Main',
  'native-fork': 'Native fork', 'experience-mote': 'Mote', topic: 'Topic'
}
const TRIGGERS: Record<AgentDeriveRoute['trigger'], string> = {
  'choose-executor': 'Choose an Executor', 'launch-if-ready': 'Start with the default Executor if the destination and settings are confirmed',
  'confirm-launcher': 'Confirm in Launcher', 'send-task': 'Send task', 'confirm-handoff': 'Confirm handoff',
  'review-fork': 'Review with the original Provider', 'review-experience': 'Review the proposal before sharing'
}

function Routes({ heading, routes, action, sourceCount }: {
  heading: string; routes: readonly AgentDeriveRoute[]; action: AgentDerivedAction | AgentMaterialPreset | undefined; sourceCount: 1 | 2
}) {
  const conditions = action?.inputConditions
  const excerpts = action && conditions && conditions.scope !== 'references'
    ? evaluateAgentDeriveCounts(action, { sourceCount, itemCount: Math.max(sourceCount, conditions.minItems ?? 1), kind: 'excerpt' }).routes
    : []
  // A missing label does not alter the routes, but an impossible range admits no selection.
  if (action && conditions && routes.length) {
    const count = sourceCount === 1 ? 1 : Math.max(2, conditions.minItems ?? 1)
    if (!evaluateAgentDeriveCounts(action, { sourceCount: count, itemCount: count, kind: 'reference' }).eligible) routes = []
  }
  const groups = new Map<string, AgentDeriveRoute[]>()
  for (const route of routes) {
    const key = `${route.trigger}/${route.materialTrigger ?? ''}`
    groups.set(key, [...(groups.get(key) ?? []), route])
  }
  return <td role="cell">
    <span className="derive-matrix__heading" aria-hidden="true">{heading}</span>
    {groups.size && conditions?.scope === 'mixed' ? <div className="derive-matrix__input">Agent references</div> : null}
    {[...groups].map(([key, group]) => {
      const { trigger, materialTrigger } = group[0]!
      return <div key={key} className="derive-matrix__route">
        <strong>{group.map(route => TARGETS[route.target]).join(' or ')}</strong> <span>{TRIGGERS[trigger]}</span>
        {materialTrigger ? <div>{TRIGGERS[materialTrigger]} when only context is available.</div> : null}
      </div>
    })}
    {excerpts.length > 0 && conditions?.scope === 'mixed' ? <div className="derive-matrix__input">With excerpts</div> : null}
    {excerpts.map(route => <div className="derive-matrix__route" key={route.target}>
      <strong>{TARGETS[route.target]}</strong> <span>{TRIGGERS[route.trigger]}</span>
    </div>)}
    {!groups.size && !excerpts.length ? <span className="derive-matrix__unsupported">Not supported</span> : null}
  </td>
}

const SINGLE = 'One source Agent', MULTIPLE = 'Multiple source Agents'

export function DerivedActionMatrix({ catalog, defaults, changed, problems }: {
  catalog: readonly AgentDeriveDefinition[]
  defaults: NonNullable<AgentDerivedActionsConfig['handoffDefaults']>
  changed: ReadonlySet<string>
  problems: ReadonlyMap<string, string>
}) {
  const rows = [
    ...catalog.filter(item => item.kind !== 'custom'),
    ...AGENT_MATERIAL_PRESETS.map(action => ({ ...action, kind: 'material' as const, hidden: false, handoffChoices: [], single: [], multiple: [] })),
    ...catalog.filter(item => item.kind === 'custom')
  ]
  return <div className="derive-matrix" tabIndex={0} role="region" aria-label="Compare actions">
    <table className="settings-data-table" role="table" aria-label="Support matrix">
      <thead role="rowgroup"><tr role="row">
        <th scope="col" role="columnheader">Action</th>
        <th scope="col" role="columnheader">{SINGLE}</th>
        <th scope="col" role="columnheader">{MULTIPLE}</th>
      </tr></thead>
      <tbody role="rowgroup">{rows.map(item => {
        const action = item.kind === 'custom' ? item.action : item.kind === 'material' ? item : undefined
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
            {action?.inputConditions ? <div className="derive-matrix__input">{inputSummary(action.inputConditions)}</div> : null}
            {item.handoffChoices.length ? <div className="derive-matrix__handoff">Optional handoff
              {item.handoffChoices.map(choice => <div key={choice.id}>{choice.label}{selected?.includes(choice.id) ? ' (default)' : ''}</div>)}
            </div> : null}
            {item.kind === 'custom' && problems.has(item.id) ? <div className="derive-matrix__input">{problems.get(item.id)}</div> : null}
          </th>
          <Routes heading={SINGLE} routes={item.single} action={action} sourceCount={1} />
          <Routes heading={MULTIPLE} routes={item.multiple} action={action} sourceCount={2} />
        </tr>
      })}</tbody>
    </table>
  </div>
}
