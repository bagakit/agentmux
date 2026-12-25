import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSource, HumanSource, UserContextResultMap } from '@agentmux/core'
import { supportsPersonalChecks } from '@agentmux/core/context-capabilities'
import { api } from '../../../lib/api'
import { sourceKey } from '../../../lib/context-source'
import { forSelected, readSavedSource } from './selected-sources'

export type ListedSource = UserContextResultMap['context.sources']['sources'][number]
export type TimingTarget = {
  source: ContextSource
  displayName?: string | undefined
  current?: ListedSource | undefined
  busy?: boolean | undefined
}
export type TimingOutcome = {
  target: TimingTarget
  state: 'changed' | 'unchanged' | 'skipped' | 'failed'
  detail?: string | undefined
  /** Freshly read settings when no write was needed or allowed. */
  observed?: ListedSource | undefined
}

export async function applySourceTiming(
  entries: readonly TimingTarget[], automatic: boolean,
  committed: (before: ListedSource, after: HumanSource) => void,
  report: (result: TimingOutcome) => void
): Promise<void> {
  await forSelected([...entries], async target => {
    if (target.busy) return report({ target, state: 'skipped', detail: 'Finish editing or saving this source first.' })
    const key = sourceKey(target.source)
    let before = target.current
    let after: HumanSource
    try {
      // Off-page selections and explicit retries have no snapshot. A lost write
      // receipt may already be reflected in this read, so compare before saving.
      before ??= await readSavedSource(target.source, () => true)
      if (sourceKey(before.source) !== key || !before.revision)
        return report({ target, state: 'failed', detail: 'Could not confirm the saved source and revision.' })
      const checked = { target, observed: target.current ? undefined : before }
      if (!before.enabled) return report({ ...checked, state: 'skipped', detail: 'Personal collection is paused.' })
      if (!!before.continuous === automatic) return report({ ...checked, state: 'unchanged' })
      if (automatic && !supportsPersonalChecks(before.capabilities)) return report({
        ...checked, state: 'skipped', detail: before.capabilities
          ? 'This source only supports on-demand collection.' : 'This Host has not confirmed automatic checks.'
      })
      after = await api.userContext.call('context.source', {
        source: target.source, enabled: before.enabled, retention: before.retention,
        continuous: automatic, expectedRevision: before.revision
      })
    } catch (cause) {
      return report({ target, state: 'failed', detail: (before ? 'Save not confirmed. ' : 'Could not read source. ') + presentError(cause) })
    }
    if (!after?.source || sourceKey(after.source) !== key || !after.revision || !after.enabled ||
      after.retention !== before.retention || !!after.continuous !== automatic)
      return report({ target, state: 'failed', detail: 'The save receipt did not confirm the requested source settings.' })
    committed(before, after)
    report({ target, state: 'changed' })
  })
}
