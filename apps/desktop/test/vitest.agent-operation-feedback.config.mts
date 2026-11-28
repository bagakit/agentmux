import source from './vitest.mote-context.config.mts'
import { defineConfig } from 'vitest/config'
import assert from 'node:assert/strict'
import { relative } from 'node:path'
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'

const waitToRelease = {
  file: 'components/AgentOperationConfirmation.tsx',
  before: '    setDismissed(true)\n    const complete = release()\n    void submit(submission).then(applied => complete?.(applied === true), error => {',
  after: "    const complete = undefined as ReturnType<Props['release']>\n    void submit(submission).then(applied => { setDismissed(true); release()?.(applied === true) }, error => {"
}
const mutations: Record<string, { file: string; before: string; after: string }> = {
  'fork-ignore-creation-receipt': { file: 'lib/agent-operation-feedback.ts',
    before: "updateAgentOperation(operation, { phase: 'partial', confirmedForkChildId: childId,",
    after: "updateAgentOperation(operation, { phase: 'unconfirmed'," },
  'fork-accept-unrelated-source': { file: 'lib/agent-operation-feedback.ts',
    before: 'original?.forkedFrom?.agentSessionId === sourceId &&',
    after: 'original &&' },
  'fork-ignore-retired-history': { file: 'lib/agent-operation-feedback.ts',
    before: "child.kind === 'retired-agent' ? child.history :",
    after: '' },
  'unscoped-operation-read': { file: 'lib/use-observed-app-store.ts', before: "agentOperation: ['agentOperations']", after: "agentOperation: ['agentOperations', 'sessions']" },
  'stop-details-trap-escape': { file: 'components/AgentOperationFeedback.tsx', before: '<Dialog.Content ref={attach}',
    after: '<Dialog.Content onEscapeKeyDown={event => event.preventDefault()} ref={attach}' },
  'modal-waits-for-restart': waitToRelease,
  'modal-waits-for-source-close': waitToRelease,
  'repeat-source-close-on-inspect': { file: 'lib/source-workbench-close-background.ts',
    before: "const result = mode === 'inspect'", after: 'const result = false' },
  'apply-source-close-before-save': { file: 'lib/source-workbench-close-background.ts',
    before: 'try { await checkpointAgentOperations() }',
    after: 'try { void checkpointAgentOperations() }' },
  'source-inspection-joins-write': { file: 'lib/source-workbench-close-background.ts',
    before: 'const flight = reading ? reads.get(key) : writes.get(key)?.request',
    after: 'const flight = writes.get(key)?.request ?? reads.get(key)' },
  'source-inspection-waits-to-settle-batch': { file: 'lib/source-workbench-close-background.ts',
    before: 'write.finish(applied)', after: 'if (!reading) write.finish(applied)' },
  'source-read-error-erases-result': { file: 'lib/source-workbench-close-background.ts',
    before: 'if (!reading || mayPublishIncompleteRead()) {', after: 'if (!reading || started === current()) {' },
  'workbench-close-batch-ignores-receipt': { file: 'hooks/useWorkbenchTabsClose.tsx',
    before: 'if (!await applied) return', after: 'await applied' },
  'workbench-close-accepts-unsaved-receipt': { file: 'store.ts',
    before: "if (result.outcome !== 'applied' || result.diskDurability !== 'confirmed') {", after: "if (result.outcome !== 'applied') {" },
  'workbench-close-lost-reply-drops-original-id': { file: 'store.ts',
    before: '${inspect} ${presentError(error)}', after: '${presentError(error)}' },
  'repeat-restart-on-inspect': { file: 'lib/agent-operation-feedback.ts',
    before: "original.operationId, mode === 'inspect')", after: "original.operationId, false)" },
  'wrong-stop-receipt': { file: 'lib/agent-operation-feedback.ts', before: 'receipt.expectedRun.runId !== control.run.runId', after: 'false' },
  'repeat-stop-on-inspect': { file: 'lib/agent-operation-feedback.ts', before: 'await api.sessions.inspectStop(operation.control, operation.operationId)', after: '(await api.sessions.stop(operation.control, operation.operationId), await api.sessions.inspectStop(operation.control, operation.operationId))' },
  'modal-waits-for-stop': waitToRelease,
  'missing-card-feedback': { file: 'components/FocusContextRow.tsx', before: "{context.kind === 'agent' && context.control ? <AgentOperationFeedback subject={{ hostId: context.control.hostId, agentSessionId: context.control.agentSessionId }} /> : null}", after: '{null}' },
  'hidden-motion-runs': { file: 'components/AgentOperationFeedback.tsx', before: "visible && decoration.phase === 'pending'", after: "decoration.phase === 'pending'" },
  'takeover-picker-waits': { file: 'lib/session-takeover.ts', before: 'onSubmitted?.(operation)', after: 'void operation' },
  'takeover-partial-spins': { file: 'lib/session-takeover.ts', before: 'settleAgentCreation(operation, report)', after: "updateAgentOperation(operation, { phase: 'pending' })" },
  'fork-menu-stays': { file: 'components/AgentCurrentForkControls.tsx', before: '    submitted()\n    let dispatched = false', after: '    let dispatched = false' },
  'fork-shared-observation-missing': { file: 'components/AgentCurrentForkControls.tsx', before: 'operationKey ? current.agentOperations[operationKey] : undefined', after: 'undefined' }
}
export const agentOperationMutation = { name: 'original-agent-operation-proof', enforce: 'pre' as const, transform(original: string, id: string) {
    const mutant = process.env.AGENTMUX_AGENT_OPERATION_MUTANT, spec = mutant ? mutations[mutant] : undefined
    if (!spec || !id.split('?')[0]!.endsWith('/renderer/src/' + spec.file)) return
    assert.equal(original.split(spec.before).length - 1, 1, 'Actual source mutation has one loaded target')
    const code = original.replace(spec.before, spec.after)
    if (process.env.AGENTMUX_AGENT_OPERATION_LOADED) appendFileSync(process.env.AGENTMUX_AGENT_OPERATION_LOADED,
      JSON.stringify({ mutant, file: relative(source.root!, id.split('?')[0]!), source: createHash('sha256').update(original).digest('hex'), loaded: createHash('sha256').update(code).digest('hex') }) + '\n')
    process.stderr.write(`MUTATION_APPLIED=${mutant}\n`)
    return { code, map: null }
  } }
export default defineConfig({ ...source, cacheDir: '.tmp/agent-operation-feedback-vitest',
  plugins: [agentOperationMutation],
  test: { ...source.test, setupFiles: [], globalSetup: [], maxWorkers: 1, fileParallelism: false,
    passWithNoTests: false, testTimeout: 25000,
    include: ['apps/desktop/test/agent-operation-feedback.test.tsx', 'apps/desktop/test/session-stop-dialog-operation.test.tsx',
      'apps/desktop/test/focus-stop-agent.test.tsx', 'apps/desktop/test/session-restart.test.tsx', 'apps/desktop/test/workspace-agent-close-operation.test.tsx',
      'apps/desktop/test/session-stop-operation-ipc.test.ts', 'apps/desktop/test/session-takeover.test.tsx',
      'apps/desktop/test/current-agent-fork-ui.test.tsx', 'apps/desktop/test/current-fork-direction-contract.test.ts', 'packages/core/test/stop-receipt.test.ts'] } })
