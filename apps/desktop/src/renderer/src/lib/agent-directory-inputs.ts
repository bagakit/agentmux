import type { AppState } from '../store'
import { savedFocusAgentPinKeys } from './focus-agent-pins'
import { focusTimelineReadingFacts } from './focus-context'
import { focusAgentDirectorySources } from './focus-agent-directory-sources'
import { boundedFocusAgentRecap, focusSourceKey } from './focus-source-model'

export type { DirectorySource } from './focus-agent-directory-sources'
export type DirectoryReadings = AppState['focusSourceDirectoryReadings']

function timelineReading(timeline: AppState['timelines'][string]) {
  const { firstPrompt, recap } = focusTimelineReadingFacts(timeline)
  return { firstPrompt, recap: boundedFocusAgentRecap(recap?.displayText ?? recap?.text) }
}

/** Only the already loaded projections contribute. No focus surface, member or history reader is opened. */
export function createAgentDirectoryInputs() {
  let sourceDeps: readonly unknown[] = [], sources: ReturnType<typeof focusAgentDirectorySources>
  let pinInput: AppState['pinnedItems'] | undefined, pinned: ReadonlySet<string>
  return (state: AppState) => {
    const inputs = [state.mountedSpaceInputs, state.mountedSpaceObservations, state.mountedSpaceSessions, state.agentFocus.execution.history,
      state.config?.hosts, state.config?.workspaces, state.hostTransports]
    if (!sourceDeps.length || !inputs.every((input, index) => input === sourceDeps[index])) {
      sources = focusAgentDirectorySources(state)
      sourceDeps = inputs
    }
    if (state.pinnedItems !== pinInput) {
      pinned = savedFocusAgentPinKeys(state.pinnedItems)
      pinInput = state.pinnedItems
    }
    return { sources, readings: state.focusSourceDirectoryReadings, pinned, timelineReading, runtimeKey: focusSourceKey }
  }
}
