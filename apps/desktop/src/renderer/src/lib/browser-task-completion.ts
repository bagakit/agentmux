import type { BrowserTaskRunCompletion } from '@agentmux/core/control'
import type { BrowserTaskAssetRun } from '../../../shared/browser-task-assets'

export const outcomeStatus = { passed: 'Passed', 'not-met': 'Not satisfied', unavailable: 'Unconfirmed' } as const

export function recordedTaskCompletion(run: BrowserTaskAssetRun | null | undefined, completion?: BrowserTaskRunCompletion | null) {
  return run && completion && completion.runId === run.id && completion.browserId === run.browserId &&
    completion.assetId === run.assetId && completion.version === run.version ? completion : null
}
