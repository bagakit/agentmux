import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../../..')
const manager = 'apps/host/src/continuous-progress-loop-manager.ts'
const store = 'apps/host/src/continuous-progress-loop-store.ts'
const scheduler = 'packages/core/src/continuous-progress-scheduler.ts'
const ui = 'apps/desktop/src/renderer/src/lib/schedule-controller.ts'
const control = 'apps/desktop/src/renderer/src/components/ContinuousProgressControl.tsx'
const receipt = 'public request and result codecs'
const transfer = 'public progress creation'
const ipc = 'fresh restored-cut progress gesture'
const epoch = '!loop.originalAutomationTarget && loop.inputEpoch !== request.inputEpoch'

export const mutations = [
  ['forget-scheduler-birth', scheduler, 'real Host future|current-cut pause',
    '...optionalInputEpoch(input.inputEpoch),', '', 2],
  ['future-owner-drops-cut', 'apps/host/src/goal-runtime.ts', 'real Host future', '...optionalInputEpoch(loop.inputEpoch),active', 'active'],
  ['old-tick-freshens', manager, 'old automatic progress', 'if(claim.loop.inputEpoch!==observation.session.inputEpoch)', 'if(false)'],
  ['new-tick-forgets-cut', manager, 'current-cut pause', '...optionalInputEpoch(claim.loop.inputEpoch)', ''],
  ['goal-requalifies-original-request', manager, 'Goal preparation copies',
    'condition: { ...originalCondition, ...optionalInputEpoch(input.inputEpoch) }', 'condition: agentPromptCondition(observation.session)'],
  ['progress-wire-drops-cut', 'packages/core/src/agent-progress.ts', 'real Host future',
    "method === 'agent.progress.create' ? ['inputEpoch','target'", "method === 'agent.progress.create' ? ['target'"],
  ['schedule-receipt-rewrites-cut', 'packages/core/src/public-rpc-schedules.ts', receipt, 'schedule.inputEpoch !== request.inputEpoch ||', ''],
  ['progress-receipt-rewrites-cut', scheduler, receipt, epoch, 'false'],
  ['progress-receipt-rewrites-source', scheduler, receipt, '!dequal(loop.taskSource, request.taskSource)', 'false'],
  ['progress-rejects-transferred-cut', scheduler, transfer, epoch, 'loop.inputEpoch !== request.inputEpoch'],
  ['progress-forgets-original-digest', scheduler, transfer, 'loop.creationRequestDigest === continuousProgressRequestDigest(request)', 'true'],
  ['progress-forgets-original-owner', manager, transfer, 'current(record) || creationReceipt(record, operationId)', 'current(record)'],
  ['progress-grants-predecessor-reader', manager, transfer, 'canCreate && loop.creationRequestDigest &&', 'loop.creationRequestDigest &&'],
  ['progress-confuses-edits-with-creation', scheduler, transfer, '(!loop.lastMutation || !loop.creationRequestDigest) && ', ''],
  ['progress-leaks-new-owner', manager, transfer, 'if (matches(original) && matches(durable))', 'if (true)'],
  ['progress-omits-action', manager, 'original progress lookup retains', 'this.store.load(ids, operationId)', 'this.store.load(ids)'],
  ['progress-hides-saved-action', store, 'original progress lookup uses the saved action',
    'loopIds?.length === 0 && !operationId', 'loopIds?.length === 0'],
  ['progress-scans-old-loops', scheduler, 'original progress lookup reads', '[this.creationLoops.get(scope.creationOperationId)]', '[this.order]'],
  ['progress-scans-saved-actions', store, 'original progress lookup reads', 'writer.exec(mutationIndex)', 'void mutationIndex'],
  ['progress-races-creations', manager, 'progress creation serializes',
    'this.serialize(this.scheduleCreationKey(input.operationId!), byTarget)', 'byTarget()'],
  ['progress-races-managed-creation', scheduler, 'progress creation competes',
    'loop.creationOperationId && this.creationLoops.has(loop.creationOperationId)', 'false'],
  ['progress-late-tick-rolls-back', store, 'late tick keeps the settled',
    "isDeepStrictEqual(mutation, { ...next.lastMutation, phase: 'settled' })", 'false'],
  ['progress-settles-another-revision', store, 'late tick keeps the settled pause',
    "isDeepStrictEqual(mutation, { ...next.lastMutation, phase: 'settled' })", 'mutation.operationId === next.lastMutation.operationId'],
  ['progress-rewrites-settlement', manager, 'original progress action .* keeps a saved settlement',
    'const [saved] = await this.store.load([loop.loopId])', 'await this.persist(loop.loopId); const [saved] = await this.store.load([loop.loopId])'],
  ['progress-aborts-on-full-disk', store, 'startup index cannot fit',
    'try { writer.exec(mutationIndex) }', 'writer.exec(mutationIndex); try {}'],
  ['progress-requires-live-identity', manager, transfer + '|final Agent scope', 'if (!canCreate || !input.operationId ||', 'if (true || !input.operationId ||'],
  ['ui-forgets-agent-scope', control, 'same Agent successor',
    'matchesAutomationTarget(loop, input.target, scope)', 'sameContinuousProgressTarget(loop, input.target)'],
  ['ui-rejects-transferred-target', scheduler, 'first progress UI gesture.*transferred',
    'loop.requestDigest === continuousProgressRequestDigest(request)', 'false'],
  ['ui-adopts-unconfirmed-controls', control, 'first progress UI gesture.*other request',
    'if (!recordedProgressRequest(request, result))', 'if (false)'],
  ['ui-blocks-receipt-on-current-read', control, 'first progress UI gesture.*other request',
    'const latest = refreshCurrent()', 'const latest = await refreshCurrent()'],
  ['ui-trusts-another-digest', scheduler, 'first progress UI gesture.*other request',
    'loop.creationRequestDigest === continuousProgressRequestDigest(request)', 'true'],
  ['mote-birth-freshened', 'apps/host/src/mote-presence.ts', 'Mote maintenance copies',
    '...optionalInputEpoch(original.creation?.inputEpoch)', '...optionalInputEpoch((await client.statusAgent(original.agentSessionId)).session.inputEpoch)'],
  ['mote-retry-freshened', 'apps/host/src/mote-presence.ts', 'Mote maintenance copies',
    '...optionalInputEpoch(loop.inputEpoch)', '...optionalInputEpoch(original.creation?.inputEpoch)'],
  ['persist-business-before-freeze', ui, 'new schedule freezes', "    try {\n      if(!original&&(request.action==='create'", "    remember(request)\n    try {\n      if(!original&&(request.action==='create'"],
  ['ui-skips-first-reader', ui, 'first calendar gesture', 'await api.sessions.readInputEpoch(request.params.target.hostId)??undefined', 'undefined'],
  ['ui-renews-retained-request', ui, 'retained pre-epoch', "if(!original&&(request.action==='create'", "if((request.action==='create'"],
  ['preload-drops-original-cut', 'apps/desktop/src/preload/index.ts', ipc,
    "'continuousProgress:create', input)", "'continuousProgress:create', { ...input, inputEpoch: undefined })"],
  ['main-drops-original-cut', 'apps/desktop/src/main/ipc.ts', ipc,
    "callUserRpc('agent.progress.create', input)", "callUserRpc('agent.progress.create', { ...input, inputEpoch: undefined })"]
].map(([id, path, pattern, before, after, count = 1]) => ({ id, path, pattern, before, after, count }))

export function mutate(source, { id, before, after, count }) {
  if (source.split(before).length !== count + 1) throw Error('Mutation anchor changed: ' + id)
  return source.replaceAll(before, after)
}

const digest = source => createHash('sha256').update(source).digest('hex')
const mutation = mutations.find(item => item.id === process.env.ARRANGEMENT_TEST_MUTATION)
export function transformArrangement(source, id) {
  const path = id.split('?')[0], output = process.env.ARRANGEMENT_TEST_SOURCE_LOADS
  if (!output || !/\/(?:packages\/core|apps\/host|apps\/desktop)\/src\/.*\.tsx?$/u.test(path)) return
  const entry = { path, sha256: digest(source) }
  if (mutation?.path === relative(root, path)) {
    const code = mutate(source, mutation)
    appendFileSync(output, JSON.stringify({ ...entry, mutation: mutation.id, mutantSHA256: digest(code) }) + '\n')
    return { code, map: null }
  }
  appendFileSync(output, JSON.stringify(entry) + '\n')
}
