import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve, relative } from 'node:path'
import { tmpdir } from 'node:os'
const root = resolve(import.meta.dirname, '../../..'), require = createRequire(import.meta.url)
const run = promisify(execFile), sha = bytes => createHash('sha256').update(bytes).digest('hex')

/** Source-bound owning proof; actual Electron image review remains independent. */
export async function verifyMoteCalendar(subject = 'all') {
  const hooks = subject === 'hooks'
  const moteThreads = subject === 'mote-threads'
  const results = subject === 'results' || moteThreads
  const subscriptions = subject === 'subscriptions' || results
  const parent = join(root, '.local/state/mote-calendar'); await mkdir(parent, { recursive: true })
  const directory = await mkdtemp(join(parent, 'renderer-proof-'))
  const config = join(root, 'apps/desktop/scripts/fixtures/mote-calendar/vitest.config.mts')
  const component = name => 'apps/desktop/src/renderer/src/components/' + name + '.tsx'
  const paths = [...['MoteCalendar', 'MoteCalendarTimes', 'MoteCalendarEvents', 'MoteCalendarOccurrenceEditor', 'MoteDetailsPanel', 'MoteIdeaControls', 'CalendarScheduleControl', 'ScheduleArrangementRow', 'ScheduleCreateForm', 'ScheduleOperationNotice', 'ContinuousProgressControl', 'SessionMailbox'].map(component),
    ...['calendar-windows', 'mote-calendar-range', 'mote-calendar-hooks', 'mote-calendar-preview', 'mote-calendar-receipts', 'mote-schedule-records', 'schedule-controller', 'schedule-clock', 'schedule-draft', 'launcher-state', 'api'].map(name => 'apps/desktop/src/renderer/src/lib/' + name + '.ts'),
    ...['mote-calendar', 'agent', 'automation'].map(name => 'apps/desktop/src/renderer/src/styles/' + name + '.css'), 'apps/desktop/src/preload/index.ts', 'apps/desktop/src/shared/contracts.ts',
    ...['mote-calendar', 'mote-calendar-related-cost', 'calendar-schedule-control', 'continuous-progress-panel'].map(name => 'apps/desktop/test/' + name + '.test.tsx'),
    'apps/desktop/test/helpers/schedule-rpc-fixture.ts', 'apps/desktop/scripts/fixtures/mote-calendar/vitest.config.mts',
    'apps/desktop/scripts/fixtures/agent-schedules/vitest.ui.config.mts', 'apps/desktop/scripts/fixtures/agent-schedules/isolate-core.mjs',
    'apps/desktop/scripts/verify-mote-calendar.mjs', 'apps/desktop/scripts/verify-agent-schedules-ui.mjs',
    'packages/core/src/schedule-calendar.ts', 'packages/core/src/public-rpc-schedules.ts', 'packages/core/package.json']
  if (hooks) paths.push('packages/core/src/automation-hooks.ts', component('MoteScheduleThreadChoice'),
    component('settings/automation/AutomationHooksPane'), component('settings/automation/HookRuleEditor'),
    'apps/desktop/src/renderer/src/lib/mote-automation.ts', 'apps/desktop/src/renderer/src/lib/mote-schedule-discussion.ts',
    'apps/desktop/src/renderer/src/components/settings/automation/automation-hooks.css', 'apps/desktop/test/settings-automation-hooks.test.tsx')
  if (subscriptions) paths.push(component('ScheduleSubscriptionDialog'), component('ScheduleThumbnail'), 'apps/desktop/src/renderer/src/styles/schedule-thumbnail.css', component('MoteQuickMode'), 'apps/desktop/src/renderer/src/lib/mote-heartbeat-reading.ts', 'apps/desktop/src/renderer/src/styles/mote-calendar-subscriptions.css', 'apps/desktop/src/main/ipc.ts')
  if (moteThreads) paths.push(component('MoteScheduleThreadChoice'), component('MoteWorkface'))
  if (results) paths.push(component('ScheduleResultPanel'), 'apps/desktop/src/renderer/src/styles/schedule-result-panel.css')
  const sourceBindings = await Promise.all(paths.map(async path => ({ path, sha256: sha(await readFile(join(root, path))) })))
  async function test(label, mutation) {
    const privateRoot = await mkdtemp(join(tmpdir(), 'mote-calendar-proof-'))
    const reportPath = join(directory, label + '.json'), log = join(directory, label + '.log'), loaded = join(directory, label + '.loaded.ndjson')
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(AGENTMUX_|CTXMUX_)/.test(key))),
      AGENTMUX_RUNTIME_DIRECTORY: join(privateRoot, 'runtime'), AGENTMUX_STATE_DIRECTORY: join(privateRoot, 'state'),
      AGENTMUX_AGENT_SESSION_STORE: join(privateRoot, 'sessions.json'), AGENTMUX_MESSAGE_QUEUE_PATH: join(privateRoot, 'queue.ndjson'), MOTE_CALENDAR_SOURCE_RECEIPT: loaded,
      ...(mutation ? { AGENT_SCHEDULE_MUTANT_OWNER: join(root, mutation.file), AGENT_SCHEDULE_MUTANT_COPY: mutation.copy } : {}) }
    let code = 0, output = ''
    const filter = mutation?.filter ?? (hooks ? 'Automation hook|keeps original confirmation and Calendar rendering|chosen Thread policy|automation delegation|keeps revocation and pausing|shared group hook|retains the .* draft across uncertain writes' : subscriptions ?
      'subscribes from the real Calendar|filters the real Host schedule catalog by purpose|opens the original care settings from the official schedule catalog|date and hour keep confirmed ended input' + (results ? '|reads a cancelled subscription result' : '') + (moteThreads ? '|chosen Thread policy|Ideas keeps an edited|opens the latest exact scheduled Thread|customizes the subscription inline|keeps separate subscription options|retains an existing unknown subscription|retries the same one-click subscription|filters ordinary arrangements through a single Mote personal calendar|lists all arrangements directly for the exact Agent|keeps a healthy Calendar scope updating|uses one original Mote scope' : '') : null)
    try { const result = await run(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', config, '--reporter=json', '--outputFile', reportPath,
      ...(hooks ? mutation ? [mutation.file.includes('/settings/') ? 'test/settings-automation-hooks.test.tsx' : 'test/mote-calendar.test.tsx'] :
        ['test/mote-calendar.test.tsx', 'test/mote-calendar-related-cost.test.tsx', 'test/settings-automation-hooks.test.tsx'] : ['test/mote-calendar.test.tsx']),
      ...(hooks ? [] : subscriptions ? moteThreads ? ['test/calendar-schedule-control.test.tsx'] : []
        : ['test/mote-calendar-related-cost.test.tsx', 'test/calendar-schedule-control.test.tsx', 'test/continuous-progress-panel.test.tsx']),
      ...(filter ? ['-t', filter] : [])], { cwd: root, env, timeout: 180000, maxBuffer: 8 * 1024 * 1024 }); output = result.stdout + result.stderr }
    catch (error) { code = error.code; output = (error.stdout ?? '') + (error.stderr ?? '') }
    finally { await rm(privateRoot, { recursive: true, force: true }) }
    await writeFile(log, output)
    const reportBytes = await readFile(reportPath), report = JSON.parse(reportBytes)
    assert(report.numTotalTests > 0 && report.numPassedTests + report.numFailedTests > 0, 'A nonempty owning suite is required')
    const failures = report.testResults.flatMap(file => file.assertionResults.filter(test => test.status === 'failed'))
    if (mutation) {
      assert.notEqual(code, 0); assert(report.numFailedTests > 0)
      assert(failures.some(test => test.failureMessages.some(message => /AssertionError|expected /u.test(message))))
      assert(!failures.some(test => test.failureMessages.some(message => /Cannot find module|Failed to resolve import|Transform failed|SyntaxError:|ReferenceError:/u.test(message))))
    } else { assert.equal(code, 0, output.slice(-6000)); assert.equal(report.numFailedTests, 0) }
    const loadedBytes = await readFile(loaded), files = loadedBytes.toString().trim().split('\n').map(line => JSON.parse(line))
    const owner = mutation?.file ?? component('MoteCalendar')
    assert(files.some(item => relative(root, item.path) === owner && item.sha256 === (mutation?.mutantSha256 ?? sourceBindings.find(item => item.path === owner).sha256)), 'Current production owner was loaded')
    return { label, code, total: report.numTotalTests, passed: report.numPassedTests, failed: report.numFailedTests,
      report: relative(root, reportPath), reportSha256: sha(reportBytes), log: relative(root, log), logSha256: sha(output), loaded: relative(root, loaded), loadedSha256: sha(loadedBytes) }
  }
  const runs = [await test('baseline')], mutations = []
  const subscriptionFilter = 'subscribes from the real Calendar'
  const changes = hooks ? [
    { file: component('settings/automation/AutomationHooksPane'), name: 'ignore-delegation-choice',
      from: 'delegated: !delegated', to: 'delegated: false', filter: 'automation delegation' },
    { file: component('settings/automation/HookRuleEditor'), name: 'resume-paused-on-edit',
      from: 'onSave(rule?.enabled ?? true,', to: 'onSave(true,', filter: 'shared group hook' },
    { file: component('MoteCalendarEvents'), name: 'accept-unknown-hook',
      from: "unknown: 'Outcome unknown'", to: "unknown: 'Input accepted'", filter: 'keeps matched, merged' },
    { file: component('MoteScheduleThreadChoice'), name: 'discard-shared-thread',
      from: 'onChange(event.currentTarget.value as MoteScheduleThreadPolicy)', to: "onChange('reuse')", filter: 'chosen Thread policy' },
    { file: component('MoteCalendar'), name: 'drop-hook-summaries', from: 'calendarVisible, now, hookRefresh, bucketStarts)', to: 'false, now, hookRefresh, bucketStarts)' },
    { file: 'apps/desktop/src/renderer/src/lib/mote-calendar-hooks.ts', name: 'poll-hooks-on-clock-tick', from: '[key, visible, refreshId]', to: '[key, visible, refreshId, Math.floor(now / 60000)]' },
    { file: component('MoteCalendar'), name: 'treat-hook-failure-as-empty', from: '!hooks.busy && !hooks.failed && !hooks.buckets.size', to: '!hooks.buckets.size' },
    { file: component('MoteCalendarEvents'), name: 'drop-hook-receipts', from: 'timeline.push({ at: hook.at, hook })', to: 'void hook' },
    { file: 'apps/desktop/src/renderer/src/lib/mote-calendar-hooks.ts', name: 'lose-hook-retry-cursor', from: 'request.current?.(held?.failed?.before)', to: 'request.current?.()' }
  ] : subscriptions ? [
    { file: component('MoteCalendar'), name: 'ignore-subscription-visibility', from: "if (kind === 'subscription' && hiddenSubscriptions.has(record.loopId)) return",
      to: 'if (false) return', filter: subscriptionFilter },
    { file: 'apps/desktop/src/renderer/src/lib/schedule-controller.ts', name: 'disconnect-subscription', from: 'await api.schedule.subscribe(request.params)',
      to: 'await Promise.reject(new Error("Subscription request disconnected"))', filter: subscriptionFilter }
  ] : [
    { file: component('MoteCalendarEvents'), name: 'calendar-ignores-selected-arrangement', from: 'if (focusOccurrence) {',
      to: 'if (false) {', filter: 'focuses the calendar arrangement that was clicked' },
    { file: component('MoteCalendarEvents'), name: 'held-history-blocks-other-schedules', from: 'Math.min(4, reads.length)',
      to: '1', filter: 'shows the fifth confirmed history row' },
    { file: 'apps/desktop/src/renderer/src/lib/mote-calendar-receipts.ts', name: 'drop-earlier-page-count', from: 'match.count += part.count', to: 'match.count = part.count', filter: 'counts earlier recorded inputs across summary pages' },
    { file: component('MoteCalendarEvents'), name: 'omit-original-events', from: 'timeline.push({ at: receipt.occurrenceAt, saved, receipt })', to: '', filter: 'keeps an earlier completed event with its frozen recap' },
    { file: component('MoteCalendarEvents'), name: 'full-input-as-event-title', from: 'const label = heartbeat || record.subscription ? title : eventHeadline(title)', to: 'const label = title', filter: 'keeps an earlier completed event with its frozen recap' },
    { file: component('MoteCalendar'), name: 'countdown-visibility', from: "visibleRecords.filter(record => record.status !== 'stopped')", to: "visibleRecords.filter(record => !!record.calendar && record.status !== 'stopped')", filter: 'actual Mote Renderer list and original control' },
    { file: component('MoteCalendar'), name: 'ended-input-hidden', from: 'projectScheduleOccurrences(visibleRecords,', to: 'projectScheduleOccurrences(records,', filter: 'date and hour keep confirmed ended input' },
    { file: component('MoteCalendar'), name: 'cancelled-input-presented', from: ".filter(item => item.kind === 'last-accepted' || byId.get(item.scheduleId)?.record.status !== 'stopped')", to: '', filter: 'date and hour keep confirmed ended input' },
    { file: component('ScheduleOperationNotice'), name: 'same-operation-retry', from: 'operation.perform(operation.pending)', to: 'operation.perform({ ...operation.pending, params: { ...operation.pending.params, operationId: crypto.randomUUID() } })', filter: 'retains an uncertain creation|recovers a lost ack' },
    { file: component('MoteCalendar'), name: 'week-projection', from: "const occurrences = useMemo(() => active && mode !== 'upcoming'", to: "const occurrences = useMemo(() => active && mode === 'month'", filter: 'Week projects only seven civil days' },
    { file: component('ScheduleCreateForm'), name: 'draft-preservation', from: "...(pristine ? { timing: 'calendar'", to: "...(true ? { timing: 'calendar'", filter: 'date shortcuts keep edited timing' },
    { file: component('ScheduleCreateForm'), name: 'chosen-thread-policy', from: "thread: form.thread ?? 'reuse'", to: "thread: 'reuse'", filter: 'a date shortcut preserves an explicitly chosen Thread policy' },
    { file: component('ScheduleCreateForm'), name: 'confirmed-save-feedback', from: "if (request.action === 'create') setSavedArrangement({ key: draftKey, record })", to: '', filter: 'Week projects only seven civil days' }
  ]
  if (moteThreads) changes.push({ file: component('ScheduleCreateForm'), name: 'ignore-thread-policy',
    from: "thread: form.thread ?? 'reuse'", to: "thread: 'reuse'", filter: 'a date shortcut preserves an explicitly chosen Thread policy' })
  if (moteThreads) changes.push({ file: component('ScheduleSubscriptionDialog'), name: 'disconnect-direct-subscribe',
    from: 'onClick={() => void subscribe()}', to: 'onClick={() => {}}', filter: subscriptionFilter })
  if (moteThreads) changes.push({ file: 'apps/desktop/src/renderer/src/lib/schedule-draft.ts', name: 'discard-prior-subscription-options',
    from: 'const subscriptions = subscriptionDrafts(draft)', to: 'const subscriptions = {}',
    filter: 'keeps separate subscription options' })
  if (moteThreads) changes.push({ file: component('ScheduleSubscriptionDialog'), name: 'hide-detached-operation',
    from: '{hidden.map(([key, draft]) => row(key,', to: '{hidden.slice(0, 0).map(([key, draft]) => row(key,',
    filter: 'retains an existing unknown subscription' })
  if (subscriptions) changes.push({ file: component('ScheduleSubscriptionDialog'), name: 'ignore-schedule-category',
    from: 'definitions.filter(entry => categoryOf(entry) === value &&', to: 'definitions.filter(entry =>',
    filter: 'filters the real Host schedule catalog by purpose' })
  if (subscriptions) changes.push({ file: component('ScheduleSubscriptionDialog'), name: 'disconnect-managed-care',
    from: 'onClick={event => onManageCare(event.currentTarget)}', to: 'onClick={() => {}}',
    filter: 'opens the original care settings from the official schedule catalog' })
  if (moteThreads) changes.push({ file: component('MoteCalendar'), name: 'personal-calendar-ignores-legacy-schedules',
    from: "return record.subscription ? 'subscription' : 'personal'",
    to: "return record.subscription || !record.createdByAgent ? 'subscription' : 'personal'",
    filter: 'filters ordinary arrangements through a single Mote personal calendar' })
  if (moteThreads) changes.push({ file: 'apps/host/src/continuous-progress-loop-manager.ts', name: 'omit-directory-schedules',
    from: 'if (!record.moteWork && !record.managedSource) candidates.push(record)',
    to: 'void record',
    filter: 'uses one original Mote scope' })
  if (moteThreads) changes.push({ file: 'apps/desktop/src/renderer/src/lib/schedule-controller.ts', name: 'discard-confirmed-directory-arrangements',
    from: 'ids.has(record.loopId) || partial && !record.moteWork',
    to: 'ids.has(record.loopId)',
    filter: 'keeps a healthy Calendar scope updating' })
  if (moteThreads) changes.push({ file: component('ScheduleThumbnail'), name: 'ignore-civil-weekday-preview',
    from: "rule.kind === 'daily' || index === rule.weekday", to: 'true',
    filter: 'customizes the subscription inline' })
  if (results) changes.push({ file: component('MoteCalendarEvents'), name: 'replace-original-result-operation',
    from: 'inputOperationId: receipt.operationId', to: 'inputOperationId: "another-original-input"',
    filter: 'reads a cancelled subscription result' })
  for (const change of changes) {
    const original = await readFile(join(root, change.file), 'utf8'); assert.equal(original.split(change.from).length, 2)
    const mutated = original.replace(change.from, change.to), copy = join(directory, change.name + '.tsx'); await writeFile(copy, mutated)
    const mutation = { ...change, copy, sourceSha256: sha(original), mutantSha256: sha(mutated) }
    mutations.push({ ...mutation, copy: relative(root, copy) }); runs.push(await test('red-' + change.name, mutation))
  }
  runs.push(await test('restored'))
  let typecheck = null
  if (!subscriptions) {
    // Bind every consumer of branded Core types to the same worktree, including linked workspace dependencies.
    const manifest = JSON.parse(await readFile(join(root, 'packages/core/package.json'), 'utf8'))
    const paths = Object.fromEntries(Object.entries(manifest.exports).filter(([, entry]) => entry.types)
      .map(([key, entry]) => ['@agentmux/core' + key.slice(1), [join(root, 'packages/core', entry.types)]]))
    const configuration = { extends: join(root, 'apps/desktop/tsconfig.json'), compilerOptions: { paths, incremental: false, lib: ['ES2024', 'DOM', 'DOM.Iterable'], types: ['node'], typeRoots: [resolve(require.resolve('@types/node/package.json'), '../..')] },
      include: [join(root, component('MoteCalendar')), join(root, 'apps/desktop/test/mote-calendar.test.tsx'), ...(hooks ? [join(root, 'apps/desktop/test/settings-automation-hooks.test.tsx')] : []), join(root, 'apps/desktop/src/renderer/src/global.d.ts'), resolve(require.resolve('vite'), '../../../client.d.ts')] }
    const typeConfig = join(directory, 'tsconfig.json'); await writeFile(typeConfig, JSON.stringify(configuration, null, 2))
    const types = await run(process.execPath, [require.resolve('typescript/bin/tsc'), '--noEmit', '-p', typeConfig], { cwd: root, timeout: 120000, maxBuffer: 4 * 1024 * 1024 })
    await writeFile(join(directory, 'types.log'), types.stdout + types.stderr)
    typecheck = { passed: true, configuration }
  }
  for (const item of sourceBindings) assert.equal(sha(await readFile(join(root, item.path))), item.sha256, 'Candidate changed: ' + item.path)
  const receipt = { passed: true, sourceBindings, runs, mutations, types: typecheck,
    boundary: hooks ? 'Mounted SettingsPanel and MoteCalendar with controlled Automation response pages, actual schedule RPC and private store. No real account, heartbeat or dispatch.' : 'Mounted MoteDetailsPanel/MoteCalendar, original Session and logical Mote arrangements plus Ideas, typed API facade -> actual Unix public RPC/Main/private Store. Controlled future-intent owner; no Native Session, Run or model. Electron capture and independent aesthetic review are separate.' }
  const receiptPath = join(directory, 'receipt.json'), bytes = JSON.stringify(receipt, null, 2) + '\n'; await writeFile(receiptPath, bytes)
  await writeFile(join(parent, 'renderer-latest.json'), JSON.stringify({ receipt: relative(root, receiptPath), sha256: sha(bytes) }, null, 2) + '\n')
  console.log(JSON.stringify({ passed: true, tests: runs[0].passed, mutations: mutations.length, receipt: relative(root, receiptPath) }))
  return receipt
}
if (process.argv[1] === import.meta.filename) await verifyMoteCalendar()
