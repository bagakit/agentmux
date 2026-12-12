import assert from 'node:assert/strict'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from '../../../../../vitest.config'
const root = resolve(import.meta.dirname, '../../../../..')
const edits: Record<string, [string, string, string]> = {
  'button-disconnected': ['components/WorkspaceWorkbench.tsx', 'tabSwitchObservation.begin(switchTarget, mode, identity, trustedRendererEventTimestamp(event.nativeEvent, window), handlerStartMonoMs)', '(-1)'],
  'focus-card-disconnected': ['App.tsx', 'tabSwitchObservation.begin(target, mode, identity, click.eventTimestamp, click.start, \'focus-card-click\')', '(-1)'],
  'replacement-run-signs': ['lib/tab-switch-observation.ts', 'original.runId !== facts.runId', 'false'],
  'cold-visibility-unreported': ['components/TerminalView.tsx',
    'switchReaderRef.current = readSwitch\n    if (switchTarget) tabSwitchObservation.observe(switchTarget)', 'switchReaderRef.current = readSwitch'],
  'focus-republish-selection': ['store.ts',
    'if (!sameWorkbenchProjectionSelection(currentFocus.execution.reference ?? null, target)) {', '{'],
  'focus-project-all-tabs': ['store.ts', 'spatialCatalog(state, topics ?? [], { onlyTabId })', 'spatialCatalog(state, topics ?? [])'],
  'placement-disconnected': ['components/StableWorkbenchView.tsx', "if (!switchTarget || (kind === 'region') !== (projection?.entity.kind === 'region')) return", 'if (switchTarget) return'],
  'terminal-disconnected': ['components/TerminalView.tsx', 'const facts = switchReaderRef.current?.()', 'const facts = null'],
  'stale-display-owner': ['components/TerminalView.tsx',
    '[switchTarget, session.id, session.hostId, session.control.hostId, session.control.kind, switchControlId, session.control.run.runId]',
    '[switchTarget, session.id, session.control.run.runId]'],
  'stale-attachment-signs': ['components/TerminalView.tsx', '!tabSwitchIdentityChanged(owner, facts)', 'true'],
  'terminal-visibility-disconnected': ['lib/tab-switch-observation.ts', 'if (facts.visible) record.terminalVisibleMs ??= elapsed()', '/* mutant: omit first visibility */'],
  'coarse-occurrence': ['lib/tab-switch-observation.ts', 'active.record.target.groupId === target.groupId', 'true'],
  'unbounded-records': ['lib/tab-switch-observation.ts', 'if (records.length === 16) records.shift()', '/* mutant: retain all clicks */'],
  'departed-callback': ['lib/tab-switch-observation.ts', 'if (frame !== null) cancelFrame(frame); frame = null', 'frame = null']
}
export default defineConfig({ ...base, root, plugins: [{ name: 'production-tab-switch-mutations', enforce: 'pre', transform(code, id) {
  const mutant = process.env.AGENTMUX_TAB_SWITCH_MUTANT, edit = edits[mutant ?? '']
  if (edit && relative(root, id.split('?')[0]!) === 'apps/desktop/src/renderer/src/' + edit[0]) {
    const count = code.split(edit[1]).length - 1
    assert.equal(count, 1, 'Must consume exact production anchor')
    process.stderr.write(`MUTATION_APPLIED=${mutant}\n`)
    return { code: code.replace(edit[1], edit[2]), map: null }
  }
} }], test: { ...base.test, include: ['apps/desktop/test/tab-switch-*.test.*', 'apps/desktop/test/focus-agent-navigation.test.tsx', 'apps/desktop/test/terminal-webgl-visibility.test.tsx',
  'apps/desktop/test/focus-surface-residency.test.tsx', 'apps/desktop/test/renderer-performance.test.tsx', 'packages/core/test/renderer-tab-switch-codec.test.ts',
  'packages/core/test/metrics-control-host.test.ts'], passWithNoTests: false, fileParallelism: false, maxWorkers: 1 } })
