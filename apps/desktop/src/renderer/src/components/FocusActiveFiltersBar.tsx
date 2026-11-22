import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { EMPTY_FOCUS_FILTERS, FOCUS_FILTER_STATES, FOCUS_INTERACTION_RANGES, type FocusFilters as Selection } from '../lib/focus-filters'
import type { FocusSourceType } from '../lib/focus-lane-origin'

const CloseIcon = semanticIconComponent('action.close')
const TYPE_NAMES: Record<FocusSourceType, string> = {
  project: 'Project',
  topic: 'Topic',
  mote: 'Mote',
  survey: 'Survey',
  unknown: 'Source unknown'
}

/** Compact conditional chip strip shown beneath the Focus toolbar on wide viewports. */
export function FocusActiveFiltersBar({ value, projectNames, onChange, onClearFilters }: {
  value: Selection
  projectNames: ReadonlyMap<string, string>
  onChange(next: Selection): void
  onClearFilters(): void
}) {
  const activeRange = value.interactionMinutes !== undefined
    ? FOCUS_INTERACTION_RANGES.find(range => range.minutes === value.interactionMinutes)
    : undefined
  const hasFilters = value.projects.length > 0 || value.states.length > 0 || value.types.length > 0 || activeRange !== undefined
  if (!hasFilters) return null

  return <div className="focus-active-filters" role="region" aria-label="Active Focus filters">
    <div className="focus-active-filters__chips">
      {value.projects.map(project => {
        const label = projectNames.get(project.id) ?? project.name
        return <span className="focus-active-filter-chip" key={`project:${project.id}`} data-focus-active-chip={`project:${project.id}`}>
          <span className="focus-active-filter-chip__label">Project</span>
          <strong title={label}>{label}</strong>
          <button type="button" className="focus-active-filter-chip__remove" aria-label={`Remove Project filter ${label}`}
            onClick={() => onChange({ ...value, projects: value.projects.filter(item => item.id !== project.id) })}>
            <CloseIcon size={11} aria-hidden="true" />
          </button>
        </span>
      })}
      {value.states.map(state => {
        const label = FOCUS_FILTER_STATES.find(item => item.id === state)?.name ?? state
        return <span className="focus-active-filter-chip" key={`state:${state}`} data-focus-active-chip={`state:${state}`}>
          <span className="focus-active-filter-chip__label">State</span>
          <strong>{label}</strong>
          <button type="button" className="focus-active-filter-chip__remove" aria-label={`Remove State filter ${label}`}
            onClick={() => onChange({ ...value, states: value.states.filter(item => item !== state) })}>
            <CloseIcon size={11} aria-hidden="true" />
          </button>
        </span>
      })}
      {value.types.map(type => {
        const label = TYPE_NAMES[type]
        return <span className="focus-active-filter-chip" key={`type:${type}`} data-focus-active-chip={`type:${type}`}>
          <span className="focus-active-filter-chip__label">Type</span>
          <strong>{label}</strong>
          <button type="button" className="focus-active-filter-chip__remove" aria-label={`Remove Type filter ${label}`}
            onClick={() => onChange({ ...value, types: value.types.filter(item => item !== type) })}>
            <CloseIcon size={11} aria-hidden="true" />
          </button>
        </span>
      })}
      {activeRange ? <span className="focus-active-filter-chip" key="interaction" data-focus-active-chip="interaction">
        <span className="focus-active-filter-chip__label">Interacted</span>
        <strong title={activeRange.label}>{activeRange.short}</strong>
        <button type="button" className="focus-active-filter-chip__remove" aria-label="Remove Interaction filter"
          onClick={() => onChange({ ...value, interactionMinutes: undefined })}>
          <CloseIcon size={11} aria-hidden="true" />
        </button>
      </span> : null}
    </div>
    <button type="button" className="focus-active-filters__clear" onClick={() => { onChange(EMPTY_FOCUS_FILTERS); onClearFilters() }}>Clear filters</button>
  </div>
}
