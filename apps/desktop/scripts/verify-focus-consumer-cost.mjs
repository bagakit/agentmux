import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { rendererMutationInputs, verifyRendererSourceMutations } from './lib/verify-renderer-source-mutations.mjs'

const root = resolve(import.meta.dirname, '../../..')
const argument = process.argv.indexOf('--evidence')
if (argument >= 0) assert.ok(process.argv[argument + 1], '--evidence requires a directory')
const evidenceRoot = argument < 0 ? join(root, '.tmp/focus-consumer-cost') : resolve(process.argv[argument + 1])
const name = 'focus-consumer-cost', evidence = join(evidenceRoot, name)
const config = 'apps/desktop/test/vitest.focus-consumer-cost.config.mts'
const tests = ['apps/desktop/test/focus-consumer-cost.test.tsx', 'apps/desktop/test/focus-collection-concurrent.test.tsx']
const regressions = ['apps/desktop/test/focus-group-heading-menu.test.tsx', 'apps/desktop/test/focus-collection-layout.test.tsx']
const hook = 'apps/desktop/src/renderer/src/lib/use-focus-collection-lanes.ts'
const collections = 'apps/desktop/src/renderer/src/lib/focus-collection-lanes.ts'
const frames = 'apps/desktop/src/renderer/src/components/FocusProjectLanes.tsx'
const placements = 'apps/desktop/src/renderer/src/lib/use-focus-context-placements.ts'
const heading = 'apps/desktop/src/renderer/src/components/FocusLaneHeadingMenu.tsx'
const sources = ['vitest.config.ts', 'vitest.setup.ts', 'test/fixture-values.mjs',
  config, 'apps/desktop/test/vitest.mote-context.config.mts', 'apps/desktop/test/vitest.focus-collection-concurrent.config.mts',
  'apps/desktop/test/helpers/client-ui-render.tsx', 'apps/desktop/test/helpers/composer-dom-fixture.tsx',
  'apps/desktop/test/helpers/spatial-control-owner-fixture.ts', 'apps/desktop/test/fixtures/mote-workface.ts',
  'apps/desktop/test/fixtures/focus-filter-menu.ts', 'apps/desktop/scripts/lib/fixture-values.mjs',
  'apps/desktop/scripts/verify-focus-consumer-cost.mjs', 'apps/desktop/scripts/lib/verify-renderer-source-mutations.mjs',
  ...regressions, hook, placements, heading,
  'apps/desktop/src/renderer/src/components/GlobalFocusSurface.tsx', 'apps/desktop/src/renderer/src/lib/use-focus-sources.tsx',
  collections, 'apps/desktop/src/renderer/src/lib/focus-project-lanes.ts',
  'apps/desktop/src/renderer/src/lib/focus-scan-interaction.ts', 'apps/desktop/src/renderer/src/lib/use-focus-renames.ts',
  'apps/desktop/src/renderer/src/lib/use-focus-project-order.ts', 'apps/desktop/src/renderer/src/lib/focus-project-order.ts',
  'apps/desktop/src/renderer/src/lib/use-focus-task-filter.ts', 'apps/desktop/src/renderer/src/components/FocusAgentNameEdit.tsx',
  'apps/desktop/src/renderer/src/lib/use-focus-card-order.ts', 'apps/desktop/src/renderer/src/lib/focus-context-identity.ts',
  'apps/desktop/src/renderer/src/lib/focus-context.ts', 'apps/desktop/src/renderer/src/lib/workbench-navigation-catalog.ts',
  'apps/desktop/src/renderer/src/lib/space-agent-control.ts', 'apps/desktop/src/shared/space-addresses.ts',
  'apps/desktop/src/renderer/src/lib/scratch-topic-snapshots.ts', 'apps/desktop/src/renderer/src/store.ts',
  frames,
  'apps/desktop/src/renderer/src/components/FocusScanLaneContent.tsx',
  'apps/desktop/src/renderer/src/components/FocusLaneGroups.tsx',
  'apps/desktop/src/renderer/src/components/FocusContextCards.tsx',
  'apps/desktop/src/renderer/src/components/FocusPlacementCard.tsx',
  'apps/desktop/src/renderer/src/components/FocusContextCardBody.tsx',
  'apps/desktop/src/renderer/src/components/AgentContextContent.tsx',
  'apps/desktop/src/renderer/src/components/FocusContextRow.tsx',
  'apps/desktop/src/renderer/src/components/FocusContextState.tsx',
  'apps/desktop/src/renderer/src/lib/session-recency.ts',
  'apps/desktop/src/renderer/src/styles/focus.css',
  'apps/desktop/src/renderer/src/components/AgentMenuContent.tsx',
  'apps/desktop/src/renderer/src/components/AgentMenuIdentityActions.tsx',
  'apps/desktop/src/renderer/src/components/settings/FocusSettingsPreview.tsx',
  'apps/desktop/src/renderer/src/components/ProjectMenu.tsx',
  'apps/desktop/src/renderer/src/components/TopicCategoryDialog.tsx',
  'apps/desktop/src/renderer/src/components/SpaceIconPicker.tsx',
  'apps/desktop/src/renderer/src/components/SpaceObjectIcon.tsx',
  'apps/desktop/src/renderer/src/components/SpaceDirectoryImage.tsx',
  'apps/desktop/src/renderer/src/components/SpaceObjectContextMenu.tsx',
  'apps/desktop/src/renderer/src/components/WorkspaceRowContextMenu.tsx',
  'apps/desktop/src/renderer/src/components/WorkbenchMenuSubmenu.tsx',
  'apps/desktop/src/renderer/src/components/WindowOverlayHost.tsx',
  'apps/desktop/src/renderer/src/lib/clipboard-copy.ts',
  'apps/desktop/src/renderer/src/lib/space-object-appearance.ts',
  'apps/desktop/src/renderer/src/lib/topic-knowledge-actions.ts',
  'apps/desktop/src/main/scratch-topics.ts', 'apps/desktop/src/main/workspace-files.ts',
  'apps/host/src/topic-knowledge.ts', 'apps/host/src/topic-spatial-owner.ts',
  'packages/core/src/public-rpc-topics.ts', 'packages/core/src/spatial-state.ts']
const segment = 'target === group ? segment : { ...segment, currentGroup: group }'
const mutations = [
  { label: 'hidden-focus-rebuilds-complete-directory', file: hook,
    before: 'visible && hasTopics ? createFocusCollectionIndex(catalog, content)',
    after: 'hasTopics ? createFocusCollectionIndex(catalog, content)' },
  { label: 'closed-heading-eagerly-scans-categories', file: heading,
    before: '<CollectionHeadingMenuItems lane={lane} collapsed={collapsed} onToggle={onToggle} onChangeIcon={onChangeIcon} onRename={onRename} changeIcon={menu.changeIcon} />',
    after: '{CollectionHeadingMenuItems({ lane, collapsed, onToggle, onChangeIcon, onRename, changeIcon: menu.changeIcon })}' },
  { label: 'related-directory-change-keeps-stale-index', file: hook,
    before: '[visible, hasTopics, catalog, content])', after: '[visible, hasTopics])' },
  { label: 'abandoned-render-overwrites-committed-membership', file: hook,
    before: 'useLayoutEffect(() => { committed.current = result }, [result])', after: 'committed.current = result' },
  { label: 'held-context-borrows-current-lane-identity', file: hook,
    before: 'original && original.id !== group.id && hold(original)', after: 'original && lane.topicId && original.id !== group.id && hold(original)' },
  { label: 'held-topic-merge-copies-accumulated-prefixes', file: hook,
    before: `entry.parts.push(${segment})`, after: `entry.parts = [...entry.parts, ${segment}]` },
  { label: 'hidden-focus-drops-pending-editor', file: hook,
    before: 'visible ? projection?.lanes ?? desired : committed.current', after: 'projection?.lanes ?? desired' },
  { label: 'unchanged-membership-reads-controls', file: hook,
    before: 'original.id !== group.id && hold(original)', after: 'hold(original) && original.id !== group.id' },
  { label: 'held-project-forgets-resolved-members', file: collections,
    before: 'else result.segments = members', after: 'else result.segments = members.slice(0, 1)' },
  { label: 'folder-departure-remounts-topic', file: frames,
    before: '<div key={folder} data-focus-order-key=', after: '<div key={frame.key} data-focus-order-key=' },
  { label: 'current-marker-ignores-original-context', file: frames,
    before: '!currentContextKey || member.contextRefs.some', after: 'true || member.contextRefs.some' },
  { label: 'current-bucket-remounts-active-agent-editor', file: placements,
    before: 'bucket = previous', after: 'bucket = context.bucket' }
]
const expectedFailures = {
  'hidden-focus-rebuilds-complete-directory': ['hidden original Global Focus avoids full aggregation'],
  'closed-heading-eagerly-scans-categories': ['closed real Collection menus avoid per-heading full Category lookup'],
  'related-directory-change-keeps-stale-index': ['actual related Agent state, Topic title, Topic membership'],
  'abandoned-render-overwrites-committed-membership': ['keeps committed membership through an abandoned render'],
  'held-context-borrows-current-lane-identity': ['the last original Topic becoming unknown keeps its active editor'],
  'held-topic-merge-copies-accumulated-prefixes': ['held merging visits Topic entries linearly'],
  'hidden-focus-drops-pending-editor': ['keeps the pending rename through a hidden Focus'],
  'unchanged-membership-reads-controls': ['bucket placement observes the one held card'],
  'held-project-forgets-resolved-members': ['keeps separate project matches'],
  'folder-departure-remounts-topic': ['keeps the selected folder and its Topic in list', 'keeps the selected folder and its Topic in cards'],
  'current-marker-ignores-original-context': ['marks only the current Region'],
  'current-bucket-remounts-active-agent-editor': [
    'a relevant Agent bucket transition preserves its active rename input',
    'bucket placement holds every occurrence in a forward selection',
    'bucket placement holds every occurrence in a backward selection'
  ]
}

// Require each requested file once and account for every case, including in mutant runs.
function verifyRun(output, files, mutant) {
  const lines = stripVTControlCharacters(output).split(/\r?\n/).map(line => line.trim())
  const results = lines.flatMap(line => {
    const match = /^[✓❯] (\S+) \(([1-9]\d*) tests?(?: \| ([1-9]\d*) failed)?\)/.exec(line)
    return match ? [{ file: match[1], total: Number(match[2]), failed: Number(match[3] ?? 0) }] : []
  })
  assert.deepEqual(results.map(row => row.file).sort(), [...files].sort())
  const total = results.reduce((sum, row) => sum + row.total, 0)
  const failed = results.reduce((sum, row) => sum + row.failed, 0)
  const summary = (title, count, failures) => {
    const parts = [failures && `${failures} failed`, count > failures && `${count - failures} passed`].filter(Boolean)
    assert.deepEqual(lines.filter(line => line.startsWith(title + ' ')).map(line => line.replace(/\s+/g, ' ')),
      [`${title} ${parts.join(' | ')} (${count})`])
  }
  summary('Test Files', files.length, results.filter(row => row.failed).length)
  summary('Tests', total, failed)
  assert.equal(failed > 0, Boolean(mutant))
  if (mutant) {
    // Vitest reports consecutive cases together when they failed at the same assertion.
    const failures = [...lines.join('\n').matchAll(/((?:^FAIL [^\n]+\n)+)^AssertionError:/gm)]
      .flatMap(([, group]) => group.trim().split('\n').map(line => line.replace(/^FAIL\s+/, '')))
    assert.equal(failures.length, failed, `${mutant} must fail through assertions only`)
    const file = ['abandoned-render-overwrites-committed-membership', 'folder-departure-remounts-topic'].includes(mutant) ? tests[1] : tests[0]
    for (const target of expectedFailures[mutant]) {
      assert.ok(failures.some(test => test.startsWith(file + ' > ' + target)), `${mutant} must fail ${target}`)
    }
  }
  return files.map(file => results.find(row => row.file === file).total)
}
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const inputs = rendererMutationInputs({ tests, sources, owningConfig: config })
const sourceBefore = Object.fromEntries(await Promise.all(inputs.map(async file => {
  const bytes = await readFile(join(root, file)); assert.ok(bytes.length > 0, `Nonempty owning input: ${file}`)
  return [file, digest(bytes)]
})))
const reused = Boolean(process.env.AGENTMUX_MUTATION_RECEIPTS)
if (!reused) {
  await mkdir(evidence, { recursive: true })
  // These adjacent regressions run once against the candidate, not for every mutant.
  const result = await new Promise((yes, no) => {
    const child = spawn('pnpm', ['exec', 'vitest', 'run', ...regressions, '--config', config, '--maxWorkers=1'], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', bytes => { output += bytes }); child.stderr.on('data', bytes => { output += bytes })
    child.on('error', no); child.on('close', (code, signal) => yes({ code, signal, output }))
  })
  await writeFile(join(evidence, 'regression-green.log'), result.output)
  assert.equal(result.code, 0, result.output); assert.equal(result.signal, null)
}
const mutationPath = await verifyRendererSourceMutations({ name, evidenceRoot, owningConfig: config, tests, sources, mutations })
const directory = dirname(mutationPath)
const receiptBytes = await readFile(mutationPath), receipt = JSON.parse(receiptBytes)
assert.deepEqual(receipt.sourceBefore, sourceBefore)
const regressionBytes = await readFile(join(directory, 'regression-green.log')), regressionLog = regressionBytes.toString()
const adjacentRegressionTests = verifyRun(regressionLog, regressions).reduce((sum, count) => sum + count, 0)
const baselineBytes = await readFile(join(directory, 'baseline-green.log')), baseline = baselineBytes.toString()
const baselineCounts = verifyRun(baseline, tests)
const [consumerTests, concurrentTests] = baselineCounts
const observations = baseline.split('\n').filter(line => line.startsWith('FOCUS_COST ')).map(line => JSON.parse(line.slice('FOCUS_COST '.length)))
const fields = ['renders', 'derive', 'index', 'project', 'zones', 'spaces', 'bindings', 'categories', 'bindingEntries', 'cachedIndexEntries', 'indexLookups', 'menuCategories', 'categoryFindCalls', 'categoryComparisons']
const fullReads = row => ['zones', 'spaces', 'bindings', 'categories', 'bindingEntries', 'cachedIndexEntries'].reduce((sum, key) => sum + row.counts[key], 0)
for (const row of observations) for (const field of fields) assert.ok(Number.isSafeInteger(row.counts[field]) && row.counts[field] >= 0, `Actual nonnegative count: ${field}`)
const phases = { 'initial-index': 3, hidden: 9, 'closed-menus': 3, 'visible-unrelated': 12, 'warm-visible-render': 3,
  'initial-hidden': 3, reveal: 3, 'no-topic': 3, 'related-membership': 1, 'opened-menu': 1 }
assert.equal(observations.length, Object.values(phases).reduce((sum, count) => sum + count, 0))
for (const [phase, count] of Object.entries(phases)) {
  const rows = observations.filter(row => row.phase === phase); assert.equal(rows.length, count, `Nonempty complete phase: ${phase}`)
  assert.deepEqual([...new Set(rows.map(row => row.noise))].sort((a, b) => a - b), count >= 3 ? [0, 100, 1000] : [100])
  for (const row of rows) {
    if (['hidden', 'visible-unrelated', 'warm-visible-render', 'initial-hidden', 'no-topic'].includes(phase)) { assert.equal(fullReads(row), 0); assert.equal(row.counts.index, 0) }
    if (['initial-index', 'reveal', 'related-membership'].includes(phase)) { assert.ok(fullReads(row) > 0); assert.ok(row.counts.index > 0); assert.ok(row.counts.renders > 0) }
    if (phase === 'warm-visible-render') { assert.ok(row.counts.renders > 0); assert.ok(row.counts.project > 0); assert.ok(row.counts.indexLookups > 0) }
    if (['initial-hidden', 'no-topic'].includes(phase)) assert.ok(row.counts.renders > 0)
    if (phase === 'closed-menus') assert.equal(row.counts.categoryComparisons, 0)
    if (phase === 'opened-menu') { assert.ok(row.counts.categoryComparisons > 0); assert.ok(row.counts.categoryFindCalls > 0) }
  }
}
for (const noise of [0, 100, 1000]) {
  assert.deepEqual(observations.filter(row => row.phase === 'hidden' && row.noise === noise).map(row => row.update).sort(), [0, 1, 2])
  for (const id of ['outside-terminal', 'outside-board']) assert.deepEqual(observations.filter(row => row.phase === 'visible-unrelated' && row.noise === noise && row.id === id).map(row => row.update).sort(), [0, 1])
}
const heldObservations = baseline.split('\n').filter(line => line.startsWith('FOCUS_HELD_COST ')).map(line => JSON.parse(line.slice('FOCUS_HELD_COST '.length)))
assert.deepEqual(heldObservations.map(row => row.width).sort((a, b) => a - b), [8, 32, 128])
for (const row of heldObservations) { assert.ok(Number.isSafeInteger(row.topicEntries) && row.topicEntries > 0); assert.ok(row.topicEntries <= row.width * 24) }
const sourceAfter = Object.fromEntries(await Promise.all(inputs.map(async file => [file, digest(await readFile(join(root, file)))])))
assert.deepEqual(sourceAfter, sourceBefore, 'The observed candidate must remain the same throughout validation')
const mutationArtifacts = []
for (const item of receipt.cases) for (const file of [item.log, item.restore.log, `${item.label}-red-loaded.json`, `${item.label}-restore-green-loaded.json`]) {
  const bytes = await readFile(join(directory, file)); assert.ok(bytes.length > 0)
  if (file === item.log || file === item.restore.log) {
    assert.deepEqual(verifyRun(bytes.toString(), tests, file === item.log ? item.label : undefined), baselineCounts)
  }
  mutationArtifacts.push({ file, sha256: digest(bytes) })
}
const summary = { schema: 'agentmux.focus-consumer-cost.v1', passed: true,
  mutationReceipt: { file: 'receipt.json', sha256: digest(receiptBytes) },
  logs: [{ file: 'baseline-green.log', sha256: digest(baselineBytes) }, { file: 'regression-green.log', sha256: digest(regressionBytes) }],
  sourceBefore, sourceAfter, mutationArtifacts, consumerTests, concurrentTests, adjacentRegressionTests, actualSourceMutants: mutations.length,
  observations, heldObservations, aggregationDirectoryReads: { fields: ['zones', 'spaces', 'bindings', 'categories', 'bindingEntries', 'cachedIndexEntries'],
    lookups: 'indexLookups counts direct original Map.get/has calls separately; iteration of the cached Maps is included in full traversal counts.' },
  heldTopicIteration: 'Original Array iterator entry steps for exact participating Context IDs, observed only during the related held update; original computation and DOM remain in place.',
  categoryComparisonObservations: { fields: ['menuCategories', 'categoryFindCalls', 'categoryComparisons'],
    scope: 'Actual original Category array access across the consumer, including upstream spatial catalog construction. Closed-menu local folding isolates heading work; other phases are not exclusively menu cost.' },
  boundaries: ['Actual GlobalFocusSurface and shared heading/menu owners; adjacent RecentFocusTimeline and SessionPane painting are excluded.',
    'Operation counts and actual DOM/control preservation, not elapsed-time or whole-application performance claims.',
    'Upstream spatial catalog Category comparisons are reported separately and are not erased by a zero Focus aggregation traversal count.',
    'No Provider process, user Runtime control, installation, new visual review or restart recovery is performed by this verifier.'],
  sharedTreeMutations: 0, runtimeControl: [], cleanup: receipt.cleanup }
if (reused) assert.deepEqual(JSON.parse(await readFile(join(directory, 'consumer-cost-receipt.json'), 'utf8')), summary)
else await writeFile(join(directory, 'consumer-cost-receipt.json'), `${JSON.stringify(summary, null, 2)}\n`)
console.log(JSON.stringify({ passed: true, exactEvidenceReused: reused, actualSourceMutants: mutations.length,
  consumerTests, concurrentTests, adjacentRegressionTests, observations: observations.length,
  receipt: join(directory, 'consumer-cost-receipt.json') }))
