const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { readFile } = require('node:fs/promises')
const { readGoalEdgeGeometry } = require('./edge-geometry.cjs')

/** A portable public sample. Original user records enter only via the explicit private snapshot. */
function sample() {
  const createdAt = Date.UTC(new Date(0).getUTCFullYear(), 0, 8)
  const base = { description: 'Preserve the selected workspace and its unsent changes.', projectId: 'workspace', projectName: 'Workspace',
    priority: 'normal', executorId: null, assigneeSessionIds: [], supervisorSessionId: null, participations: [], tags: [],
    activities: [], decisions: [], plannedStartAt: null, targetAt: null, parentGoalId: null, phaseIndex: null, createdAt, updatedAt: createdAt, sessionIds: [], source: 'default-topic' }
  const prompt = '# Workspace navigation\n\n## Reading position\n\nKeep the selected document and restore its reading position.\n\n- Open the original document.\n- Restore the selection.\n\n## Verification\n\nRecord the expected and observed selection after reopening the workspace.'
  const start = { operationId: 'open-document', execution: 'finite', hostId: 'workstation', agentSessionId: 'navigation-editor',
    runId: 'original-navigation-run', stage: 'confirmed', prompt, preparedAt: createdAt, submittedAt: createdAt,
    receipt: { kind: 'core-prompt', itemId: 'document-request-receipt', createdAt } }
  const themeStart = { ...start, operationId: 'verify-theme-delivery', hostId: 'local', agentSessionId: 'original-theme-owner',
    runId: 'original-theme-run', receipt: { ...start.receipt, itemId: 'original-theme-receipt' } }
  const needsVerification = { ...base, id: 'theme-delivery', title: 'Verify the theme delivery', status: 'in_progress',
    supervisorSessionId: themeStart.agentSessionId, dispatches: [themeStart], closureBasis: 'original-theme-basis' }
  const review = { ...base, id: 'review-recovery', title: 'Check the restored workspace', status: 'in_review', alignment: {
    summary: 'Open the same workspace with its unsent changes.', revision: 1, confirmedAt: createdAt, openQuestions: [],
    criteria: [{ id: 'restored', text: 'The original workspace and its drafts reopen.' }]
  }, grounding: { alignmentRevision: 1, submissionId: 'original-recovery-report', acceptedAt: null,
    summary: 'The workspace reopened on the original tab, with the unsent changes intact.', checks: [{
      criterionId: 'restored', outcome: 'met', note: 'Reopened and compared the same work.', evidence: ['artifacts/workspace-check.txt:1']
    }] } }
  const unverifiedReview = { ...review, id: 'review-unverified', title: 'Verify the restored drafts', grounding: {
    ...review.grounding, submissionId: 'unverified-recovery-report', summary: 'The original workspace reopened. The previous drafts could not be checked.',
    checks: [{ criterionId: 'restored', outcome: 'unknown', note: 'The prior draft evidence is unavailable.', evidence: [] }]
  } }
  const needsAdvance = { ...base, id: 'unstarted-workspace', title: 'Advance the workspace recovery plan', status: 'in_progress',
    alignment: review.alignment, closureBasis: 'unstarted-workspace-basis' }
  const advanceReceipt = { operationId: 'original-advance', requestOperationIds: ['second-advance'], expectedScope: 'original-advance-scope',
    executions: [], supervisorAgentSessionId: 'navigation-editor', context: '{}', requestedBy: { kind: 'user', id: 'owner' }, requestedAt: createdAt,
    attempts: [{ operationId: 'advance-input', actionOperationId: 'original-advance', intentId: 'advance-input', preparedAt: createdAt, attemptedAt: createdAt,
      target: { hostId: 'workstation', agentSessionId: 'navigation-editor', runId: 'original-navigation-run', providerId: 'codex', workspacePath: '/workspace' },
      agentMuxNote: 'Advance the original workspace recovery plan.' }] }
  const advancing = { ...needsAdvance, id: 'advancing-workspace', title: 'Continue the restored workspace', supervisorSessionId: advanceReceipt.supervisorAgentSessionId, patrols: [advanceReceipt] }
  const editedAfterCloseAt = Date.now()
  const justClosedAt = editedAfterCloseAt - 86_400_000
  const retained = { ...base, id: 'retained-release', title: 'Close the previous release', status: 'done', updatedAt: editedAfterCloseAt,
    closures: [{ operationId: 'release-closeout', reason: 'No further follow-up is needed.',
      by: { kind: 'user', id: 'owner' }, recordedAt: justClosedAt, expectedUpdatedAt: createdAt }] }
  const archived = { ...retained, id: 'archived-release', title: 'Check the older release record',
    closures: [{ ...retained.closures[0], operationId: 'archived-closeout', originalAt: createdAt }] }
  const loop = { loopId: 'original-navigation-loop', revision: 1, status: 'active', intervalMs: 1_800_000, nextCheckAt: Date.now() + 1_800_000,
    hostId: start.hostId, agentSessionId: start.agentSessionId, providerId: 'codex', workspacePath: '/workspace', prompt: 'Keep the navigation history.',
    goalInstruction: 'Compare the previous reading position before starting new work.', taskSource: { kind: 'goal', goalId: 'navigation', alignmentRevision: 1 },
    creationOperationId: 'navigation-loop-start', initialDelivery: { operationId: 'navigation-loop-start', state: 'confirmed',
      prompt: 'Start the original navigation loop.', condition: { expectedRun: { runId: start.runId }, afterSubmissionId: null }, startedAt: createdAt } }
  const freshCreatedAt = Date.now() - 2 * 86_400_000
  const agingCreatedAt = Date.now() - 12 * 86_400_000
  const plannedGoal = { ...base, id: 'planned-replay', title: 'Stabilize ordered byte replay and history scroll across long active sessions', status: 'in_progress',
    projectId: 'agentmux', projectName: 'agentmux', createdAt: freshCreatedAt, updatedAt: freshCreatedAt,
    supervisorSessionId: start.agentSessionId, assigneeSessionIds: [start.agentSessionId, themeStart.agentSessionId],
    alignment: review.alignment, goalLoop: { loopId: 'replay-loop', state: 'running', revision: 1 },
    plan: { revision: 1, alignmentRevision: 1, history: [], reviews: [], nodes: [
      { id: 't1', title: 'Audit byte cursor', outcome: 'Cursor audited', dependsOn: [], criterionIds: ['restored'], check: 'Unit test', executor: null },
      { id: 't2', title: 'Preserve viewport anchor', outcome: 'Anchor held', dependsOn: ['t1'], criterionIds: ['restored'], check: 'Renderer test', executor: null },
      { id: 't3', title: 'Verify replay gap', outcome: 'Gap surfaced', dependsOn: ['t1'], criterionIds: ['restored'], check: 'Native test', executor: null },
      { id: 't4', title: 'Final integration', outcome: 'All green', dependsOn: ['t2', 't3'], criterionIds: ['restored'], check: 'Full suite', executor: null }
    ] },
    planState: { revision: 1, done: 2, total: 4, next: ['t3'], nodes: [
      { id: 't1', state: 'done', column: 0, attempts: 1, staleCriteria: [], unknown: [], attempt: null },
      { id: 't2', state: 'done', column: 1, attempts: 1, staleCriteria: [], unknown: [], attempt: null },
      { id: 't3', state: 'working', column: 1, attempts: 1, staleCriteria: [], unknown: [], attempt: null },
      { id: 't4', state: 'ready', column: 2, attempts: 0, staleCriteria: [], unknown: [], attempt: null }
    ] } }
  const multiReviewGoal = { ...base, id: 'multi-review-plan', title: 'Coordinate multi-host runtime telemetry and recovery handoff checks', status: 'in_review',
    projectId: 'agentmux-runtime-core', projectName: 'agentmux-runtime-core', createdAt: agingCreatedAt, updatedAt: agingCreatedAt,
    supervisorSessionId: start.agentSessionId,
    assigneeSessionIds: [start.agentSessionId, themeStart.agentSessionId, 'executor-alpha', 'executor-beta'],
    alignment: review.alignment, grounding: { ...review.grounding, submissionId: 'multi-review-recovery-report' },
    plan: { revision: 1, alignmentRevision: 1, history: [], reviews: [], nodes: [
      { id: 'r1', title: 'Collect host traces', outcome: 'Traces collected', dependsOn: [], criterionIds: ['restored'], check: 'Trace check', executor: null },
      { id: 'r2', title: 'Verify state diffs', outcome: 'Diffs clean', dependsOn: ['r1'], criterionIds: ['restored'], check: 'Diff check', executor: null },
      { id: 'r3', title: 'Review handoff report', outcome: 'Report approved', dependsOn: ['r2'], criterionIds: ['restored'], check: 'Human review', executor: null }
    ] },
    planState: { revision: 1, done: 2, total: 3, next: ['r3'], nodes: [
      { id: 'r1', state: 'done', column: 0, attempts: 1, staleCriteria: [], unknown: [], attempt: null },
      { id: 'r2', state: 'done', column: 1, attempts: 1, staleCriteria: [], unknown: [], attempt: null },
      { id: 'r3', state: 'review', column: 2, attempts: 1, staleCriteria: [], unknown: [], attempt: null }
    ] } }
  const agingGoal = { ...base, id: 'aging-sync', title: 'Sync remote host diagnostics without blocking local tabs', status: 'in_progress',
    projectId: 'remote-core', projectName: 'remote-core', createdAt: agingCreatedAt, updatedAt: agingCreatedAt,
    supervisorSessionId: start.agentSessionId, alignment: review.alignment }
  const inventory = [
    { ...base, id: 'document-recovery', title: 'Restore the active document', status: 'done', closureBasis: 'document-closeout' },
    plannedGoal,
    { ...base, id: 'navigation', title: 'Keep the navigation history', status: 'in_progress', dispatches: [start], alignment: review.alignment,
      supervisorSessionId: start.agentSessionId, assigneeSessionIds: [start.agentSessionId], goalLoop: { loopId: loop.loopId, state: 'running', revision: 1 } },
    agingGoal,
    needsVerification,
    needsAdvance, advancing,
    { ...base, id: 'draft', title: 'Preserve unsent changes', status: 'backlog' },
    review, multiReviewGoal, unverifiedReview, retained, archived,
    { ...base, id: 'handed-off-closeout', title: 'Verify the saved work', status: 'in_progress', closureBasis: 'active-closeout',
      closeoutHandoff: { operationId: 'frozen-handoff', basis: 'original-closeout', hostId: 'local', agentSessionId: 'review-mote', delivery: 'confirmed' } },
    { ...base, id: 'workspace-check', title: 'Verify the original workspace', status: 'done', alignment: {
      summary: 'Keep working in the same workspace.', revision: 1, confirmedAt: null, openQuestions: [], criteria: [{ id: 'workspace', text: 'Restore the same workspace.' }] } }
  ]
  if (process.env.AGENTMUX_BOARD_REMINDER_ONLY === '1') {
    for (let index = 1; index <= 20; index++) inventory.push({
      ...base, id: 'earlier-' + index, title: 'Review workspace snapshot ' + index, status: 'cancelled', cancelledAt: createdAt + index * 86_400_000
    })
  }
  const observations = Object.fromEntries(inventory.map(goal => [goal.id, { goalId: goal.id, goalUpdatedAt: goal.updatedAt,
    delegations: [], diskDurability: 'confirmed', dispatches: goal.dispatches ?? [] }]))
  observations[plannedGoal.id].plan = plannedGoal.plan
  observations[plannedGoal.id].planState = plannedGoal.planState
  observations[multiReviewGoal.id].plan = multiReviewGoal.plan
  observations[multiReviewGoal.id].planState = multiReviewGoal.planState
  observations[needsVerification.id].startObservations = [{ operationId: themeStart.operationId, responsibility: 'observation-unknown',
    input: { state: 'unknown', retainedReceipt: themeStart.receipt } }]
  observations[needsVerification.id].responsibility = { scope: '{}', observedAt: createdAt, executions: [],
    supervisor: { agentSessionId: themeStart.agentSessionId, state: 'unknown', reason: 'The original Host binding is unconfirmed.' } }
  observations[advancing.id].patrols = [advanceReceipt]
  observations[advancing.id].patrolObservations = [{ operationId: advanceReceipt.operationId, state: 'delivered', reason: 'Original input accepted.' }]
  return { inventory, observations, loops: [loop], startGoal: 'navigation', unverifiedGoal: 'document-recovery', reviewGoal: review.id, unverifiedReviewGoal: unverifiedReview.id,
    retainedGoal: retained.id, archivedGoal: archived.id, needsVerification: needsVerification.id, needsAdvance: needsAdvance.id, advancing: advancing.id }
}

const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'

async function reviewGoalRecovery({ evaluate, size, click, capture, waitFor, paint, result, debuggerSession }) {
  const press = async selector => {
    await waitFor(`Boolean(${q(selector)})`)
    await click(q(selector))
  }
  const fill = async (selector, text) => {
    await press(selector)
    await evaluate(`${q(selector)}.select()`)
    await debuggerSession.sendCommand('Input.insertText', { text })
    await paint()
    assert.equal(await evaluate(`${q(selector)}.value`), text)
  }
  const frame = async (name, width = 1440, theme = 'dark') => {
    await size(width, width > 800 ? 980 : 900)
    await evaluate(`goalsVisual.appearance(${JSON.stringify(theme)})`)
    await paint()
    assert.equal(await evaluate('document.documentElement.dataset.appearance'), theme)
    assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false)
    await capture(`${width}-${theme}-${name}`, width)
  }
  await size(1440, 980)
  await press('[data-demand-id="goal:visual-0"] .goals-row__copy strong')
  const { projectId, projectName } = await evaluate('goalsVisual.directFacts().goal')
  assert.ok(projectId && projectName)
  const template = sample().inventory.find(goal => goal.id === 'draft')
  const original = { ...template, projectId, projectName, createdAt: Date.now(), updatedAt: Date.now() }
  const archive = Array.from({ length: 82 }, (_, index) => {
    const cancelledAt = original.createdAt - (60 + index) * 86_400_000
    return { ...template, projectId, projectName, id: `release-${index}`, title: `Release notes for workspace ${index + 1}`,
      status: 'cancelled', createdAt: cancelledAt - 86_400_000, updatedAt: cancelledAt, cancelledAt }
  })
  const inventory = [original, { ...original, id: 'other', title: 'Review the next workspace', projectId: null, projectName: null }, ...archive]
  const input = JSON.stringify({ inventory, observations: {}, loops: [] })
  result.source = { kind: 'portable-goal-recovery', sha256: createHash('sha256').update(input).digest('hex'), goals: inventory.length }
  await evaluate('goalsWorkScenes.readBoard(' + input + ')')
  await press('[aria-label="List view"]')
  const back = '[aria-label="Back to goals"]', title = '[aria-label="Goal title"]'
  const edit = 'Keep unsent changes when switching projects'
  await press('[data-demand-id="draft"] .goals-row__copy strong')
  await fill(title, edit)
  await press('[aria-label="Goal actions"]')
  await press('[role="menuitem"].goals-delete-action')
  assert.equal(await evaluate(`${q('[data-confirmation-object="saved-title"]')}.textContent`), original.title)
  assert.equal(await evaluate(`${q('[data-confirmation-object="draft-title"]')}.textContent`), edit)
  assert.match(await evaluate(`${q('.confirmation-dialog__description')}.textContent`), /discards the unsaved title draft/)
  await frame('delete-confirm')
  await frame('delete-confirm', 620, 'light')
  await press('[role="dialog"] [data-confirm-label="Delete goal"]')
  const unknown = '[data-goal-deletion="unknown"]'
  await waitFor(`Boolean(${q(unknown)})`)
  const retained = async phase => {
    const facts = await evaluate(`({selected:goalsVisual.facts().selected,title:${q(title)}?.value,phase:${q('[data-goal-deletion]')}?.dataset.goalDeletion})`)
    assert.deepEqual(facts, { selected: original.id, title: edit, phase })
    result.observations.push(facts)
  }
  await retained('unknown')
  await frame('delete-unconfirmed')
  await frame('delete-unconfirmed', 620, 'light')
  await press('[aria-label="Goal actions"]')
  await waitFor(`Boolean(${q('[role="menuitem"]')})`)
  assert.equal(await evaluate(`Boolean(${q('.goals-delete-action')})`), false)
  assert.equal(await evaluate(`${q('[role="menu"]')}.textContent.includes("Check deletion")`), true)
  await frame('delete-check-menu', 620, 'light')
  for (const type of ['keyDown', 'keyUp']) await debuggerSession.sendCommand('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await waitFor(`!${q('[role="menu"]')}`)
  await press(back)
  await press('[data-demand-id="other"] .goals-row__copy strong')
  assert.equal(await evaluate('goalsVisual.facts().selected'), 'other')
  assert.equal(await evaluate(`Boolean(${q('[data-goal-deletion]')})`), false)
  await press(back)
  await press('[data-demand-id="draft"] .goals-row__copy strong')
  await retained('unknown')
  await press('[aria-label="Space: show terminal and file workbench"]')
  await waitFor(`!${q('[data-desktop-goals-view]')} && goalsVisual.workflowRestartFacts().surface === "workbench"`)
  const away = await evaluate(`({surface:goalsVisual.workflowRestartFacts().surface,selected:goalsVisual.facts().selected,detail:Boolean(${q('[data-goal-detail-id]')})})`)
  assert.deepEqual(away, { surface: 'workbench', selected: original.id, detail: false })
  result.observations.push(away)
  await frame('delete-away', 620, 'light')
  await press('[aria-label="Goals: show goals and progress"]')
  await waitFor(`Boolean(${q(unknown)})`)
  await retained('unknown')
  await frame('delete-returned', 620, 'light')
  await press(unknown + ' button')
  await waitFor(`Boolean(${q('[data-goal-deletion="present"]')})`)
  await retained('present')
  await frame('delete-checked', 620, 'light')
  await press(back)
  await size(1440, 980)
  const history = 'document.querySelectorAll(".goals-history [data-demand-id]").length'
  const page = async (step, expected) => {
    await paint()
    const count = await evaluate(history)
    result.observations.push({ step, count })
    assert.equal(count, expected, step)
  }
  await page('ordinary', 0)
  for (const [filter, value] of [['project', projectId], ['routing', 'unassigned']]) {
    await press('[aria-label="Goal filters"]')
    await press(`[aria-label="Filter ${filter}"]`)
    const choice = `Array.from(document.querySelectorAll('.selection-field__menu [role="option"]')).find(item => item.dataset.value === ${JSON.stringify(value)})`
    await waitFor(`Boolean(${choice})`)
    await click(choice)
    await page(filter, 0)
    await press('.goals-history > button')
    await page(`${filter}-expanded`, 20)
    await frame(`${filter}-history`)
    await press('[data-goal-clear-all]')
    await page(`${filter}-cleared`, 0)
  }
  await press('.goals-history > button')
  await page('manual', 20)
  const scroll = async () => {
    await evaluate(`${q('.goals-collection')}.scrollTop = ${q('.goals-collection')}.scrollHeight`)
    await paint()
  }
  await scroll()
  await page('manual-scrolled', 40)
  const search = '[aria-label="Search goals"]'
  await fill(search, 'Release')
  await page('search', 20)
  await scroll()
  await scroll()
  await page('search-scrolled', 60)
  await fill(search, 'notes')
  await page('new-search', 20)
  await frame('new-search', 620, 'light')
  await press('[aria-label="Clear search"]')
  await page('manual-restored', 40)
  await frame('manual-restored')
}

// Hold the passed plan and report constant. Only an open question or handoff changes the next step.
async function reviewSteps({ evaluate, size, click, capture, waitFor, paint, result }) {
  const sampleGoals = sample().inventory
  const review = sampleGoals.find(goal => goal.id === 'review-recovery')
  const createdAt = Date.now() - 3_600_000
  const base = { ...review, createdAt, updatedAt: Date.now(), alignment: { ...review.alignment, confirmedAt: createdAt } }
  const { plan, planState } = sampleGoals.find(goal => goal.id === 'multi-review-plan')
  const decision = { id: 'storage', basis: 'restore', question: 'Which copy should we keep?', context: 'The local and shared copies both reopened.',
    askedAt: base.updatedAt, askedBy: { hostId: 'local', agentSessionId: 'review-mote', runtimeId: 'workspace' }, recommendedId: 'shared',
    options: [{ id: 'shared', label: 'Shared copy', consequence: 'Keep the shared workspace as the team default.' },
      { id: 'local', label: 'Local copy', consequence: 'Use the restored copy on this Mac.' }] }
  const handoff = sampleGoals.find(goal => goal.id === 'handed-off-closeout').closeoutHandoff
  const cases = [
    ['verify-scope', 'Check restored documents', 'Check coverage', 'Scope to check', {}],
    ['awaiting-decision', 'Choose the restored workspace', 'Decision needed', 'Decision needed', { decisionRequests: [decision] }],
    ['mote-verifying', 'Verify the saved session', 'Mote verifying', 'Mote verifying', { closeoutHandoff: handoff }],
    ['handoff-unconfirmed', 'Check unsent drafts', 'Handoff unconfirmed', 'Handoff unconfirmed',
      { closeoutHandoff: { ...handoff, operationId: 'pending-handoff', delivery: 'unconfirmed' } }]
  ]
  const inventory = cases.map(([id, title, , , patch]) => ({
    ...base, id, title, ...patch, closureBasis: 'workspace-' + id,
    plan: { ...plan, nodes: plan.nodes.slice(0, 2) },
    planState: { ...planState, nodes: planState.nodes.slice(0, 2), total: 2, done: 2, next: [] },
    grounding: { ...base.grounding, submissionId: id }, resultScope: { submissionId: id, ticketOnly: ['restored'] }
  }))
  const observations = Object.fromEntries(inventory.map(goal => [goal.id, { goalId: goal.id, goalUpdatedAt: goal.updatedAt,
    diskDurability: 'confirmed', delegations: [], plan: goal.plan, planState: goal.planState, grounding: goal.grounding, resultScope: goal.resultScope }]))
  const input = JSON.stringify({ inventory, observations, loops: [] })
  result.source = { kind: 'portable-review-steps', sha256: createHash('sha256').update(input).digest('hex'), goals: inventory.length }
  await evaluate('goalsWorkScenes.readBoard(' + input + ')')
  await waitFor('Boolean(' + q('[aria-label="List view"]') + ')')
  await click(q('[aria-label="List view"]'))
  for (const [width, height, theme] of [[1520, 1040, 'dark'], [620, 880, 'light']]) {
    await size(width, height)
    await evaluate('goalsVisual.appearance(' + JSON.stringify(theme) + ')')
    const take = async (name, selector) => {
      const element = q(selector)
      await evaluate(element + '.scrollIntoView({block:"center",inline:"nearest"})')
      await paint()
      assert.ok(await evaluate(element + '.checkVisibility() && document.documentElement.scrollWidth <= innerWidth'), name)
      await capture(width + '-' + theme + '-' + name, width)
    }
    assert.equal(await evaluate(q('.goals-list [data-demand-id="mote-verifying"] .goals-row__next') + '.textContent'), 'Mote to check coverage')
    await take('review-steps', '.goals-list')
    for (const [id, , finish, caption] of cases) {
      const report = '[data-goal-grounding-submission="' + id + '"]'
      await click(q('.goals-list [data-demand-id="' + id + '"] .goals-row__copy > strong'))
      await waitFor('Boolean(' + q(report) + ')')
      const status = await evaluate(q(report + ' .goal-review__status') + '.textContent')
      assert.equal(status, caption)
      if (id === 'verify-scope') assert.equal(await evaluate(q(report + ' [data-goal-grounding].primary-button') + '?.textContent.trim()'), 'Verify scope')
      if (id === 'awaiting-decision') await take(id + '-question', '.goal-decision')
      await take(id + '-report', report + ' .goal-review__cover')
      const boundary = '[data-goal-plan-boundary="finish"]'
      const label = await evaluate(q(boundary + ' small') + '.textContent')
      assert.equal(label, finish)
      assert.equal(await evaluate('document.querySelectorAll(\'[data-goal-plan-node][data-goal-plan-state="done"]\').length'), 2)
      await take(id + '-plan', boundary)
      result.observations.push({ width, id, status, label })
      await click(q('[aria-label="Back to goals"]'))
      await waitFor('Boolean(' + q('.goals-list') + ')')
    }
  }
}
const goalRow = id => '.goals-board [data-demand-id=' + JSON.stringify(id) + ']'
const pressEnter = async session => {
  for (const type of ['rawKeyDown', 'char', 'keyUp']) await session.sendCommand('Input.dispatchKeyEvent', {
    type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    ...(type === 'char' ? { text: String.fromCharCode(13) } : {}) })
}

// Inspect the actual board. The changing surface must not own input or move the text.
async function reviewReminder({ id, evaluate, size, click, pointer, capture, waitFor, paint, result, debuggerSession }) {
  const row = q(goalRow(id))
  const card = row + '.parentElement'
  const button = card + '.querySelector(".goal-next-action button")'
  const compact = q('[aria-label="Compact goals"]')
  const motion = value => debuggerSession.sendCommand('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value }]
  })
  const layer = 'getComputedStyle(' + card + ', "::before")'
  const drift = card + '.getAnimations({subtree:true}).find(a => a.animationName === ' + layer + '.animationName)'
  const bounds = () => evaluate('[' + row + ', ' + button + '].map(el => el.getBoundingClientRect().toJSON())')
  const take = async (label, width) => {
    await paint()
    assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false)
    await capture(width + '-' + label, width)
  }
  result.reminders = []
  for (const [width, height, theme] of [[1600, 980, 'dark'], [620, 880, 'light']]) {
    await size(width, height)
    await evaluate('goalsVisual.appearance(' + JSON.stringify(theme) + ')')
    await motion('no-preference')
    await click(q('[data-goal-flow-all]'))
    await waitFor(row + '?.dataset.goalRowStage === "you"')
    await evaluate(row + '.scrollIntoView({block:"nearest", inline:"center"})')
    await pointer(q('[data-goal-flow-all]'))
    const state = value => waitFor(drift + '?.playState === ' + JSON.stringify(value))
    await state('running')
    assert.equal(await evaluate('getComputedStyle(' + card + ').boxShadow.includes("inset")'), false, 'A reminder has no side stripe')
    assert.equal(await evaluate(layer + '.pointerEvents'), 'none')
    assert.ok(await evaluate(layer + '.backgroundImage.includes("gradient")'))
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('.goals-board .goals-row-with-action'))
      .some(el => el.firstElementChild.dataset.goalRowStage !== 'you' && getComputedStyle(el, '::before').animationName !== 'none')`), false)
    await pointer(row)
    await state('paused')
    const held = await evaluate(drift + '.currentTime')
    await take(theme + '-hover', width)
    assert.equal(await evaluate(drift + '.currentTime'), held)
    await pointer(q('[data-goal-flow-all]'))
    await waitFor(drift + '.currentTime > ' + held)
    for (const type of ['keyDown', 'keyUp']) await debuggerSession.sendCommand('Input.dispatchKeyEvent', {
      type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
    await evaluate(row + '.focus({preventScroll:true})')
    assert.equal(await evaluate(row + '.matches(":focus-visible")'), true)
    await state('paused')
    await take(theme + '-focus', width)
    await evaluate(row + '.blur()')
    await state('running')
    const fixed = await bounds()
    const samples = []
    for (const phase of [0, .5, 1]) {
      await evaluate(`(() => {const a = ${drift}; a.pause(); a.currentTime = a.effect.getTiming().duration * ${phase}})()`)
      await paint()
      samples.push(await evaluate('new DOMMatrix(' + layer + '.transform).m41'))
      assert.deepEqual(await bounds(), fixed)
      await take(theme + '-drift-' + phase * 100, width)
    }
    assert.ok(samples[0] < samples[1] && samples[1] < samples[2])
    result.reminders.push({ width, theme, samples })
    await motion('reduce')
    await waitFor(layer + '.animationName === "none"')
    assert.ok(await evaluate(layer + '.backgroundImage.includes("gradient")'))
    await take(theme + '-reduced', width)
    await click(compact)
    await waitFor(compact + '.getAttribute("aria-pressed") === "true"')
    await evaluate(row + '.scrollIntoView({block:"nearest", inline:"center"})')
    await take(theme + '-compact', width)
    await click(button)
    await waitFor(q('.goals-detail') + '?.dataset.goalDetailId === ' + JSON.stringify(id))
    await click(q('[aria-label="Back to goals"]'))
    await waitFor('Boolean(' + row + ')')
    const finished = q('[data-goal-flow-stage="finished"]')
    const historySize = 'document.querySelectorAll(".goals-history [data-demand-id]").length'
    assert.ok(await evaluate(finished + '.textContent.includes("Finished")'))
    await click(finished)
    await waitFor(historySize + ' === 20')
    assert.equal(await evaluate('Boolean(' + q('[data-goal-spotlight]') + ')'), false)
    await take(theme + '-compact-finished', width)
    await click(q('.goals-history > button'))
    await waitFor(historySize + ' === 21')
    await click(q('[data-goal-flow-all]'))
    await waitFor(historySize + ' === 0 && Boolean(' + row + ')')
    await take(theme + '-compact-all', width)
    await click(compact)
  }
}

module.exports = async ({ evaluate, size, click, pointer, capture, waitFor, paint, result, debuggerSession }) => {
  if (process.env.AGENTMUX_GOAL_RECOVERY_ONLY === '1') return reviewGoalRecovery({ evaluate, size, click, capture, waitFor, paint, result, debuggerSession })
  if (process.env.AGENTMUX_GOAL_REVIEW_STEPS_ONLY === '1') return reviewSteps({ evaluate, size, click, capture, waitFor, paint, result })
  const snapshot = process.env.AGENTMUX_BOARD_READING_SNAPSHOT
  const source = snapshot ? await readFile(snapshot) : Buffer.from(JSON.stringify(sample()))
  const input = JSON.parse(source), { inventory, unverifiedGoal, startGoal, readyGoal, reviewGoal, unverifiedReviewGoal, retainedGoal, archivedGoal, needsVerification, needsAdvance, advancing } = input
  if (snapshot && input.verificationGoal) {
    result.source = { kind: 'explicit-private-snapshot', sha256: createHash('sha256').update(source).digest('hex'), goals: inventory.length }
    return require('./verification.cjs')({ input, evaluate, size, click, capture, waitFor, paint, result, debuggerSession })
  }
  if (snapshot && input.dependencyGoal) {
    const goal = inventory.find(item => item.id === input.dependencyGoal)
    assert.equal(input.observations[goal.id].goalUpdatedAt, goal.updatedAt)
    result.source = { kind: 'explicit-private-snapshot', sha256: createHash('sha256').update(source).digest('hex'),
      goals: inventory.length, tickets: goal.plan.nodes.length, dependencies: goal.plan.nodes.reduce((n, node) => n + node.dependsOn.length, 0) }
    await evaluate('goalsWorkScenes.readBoard(' + JSON.stringify(input) + ')')
    for (const [width, height, theme] of [[1850, 1080, 'dark'], [580, 880, 'light']]) {
      await size(width, height)
      await evaluate('goalsVisual.appearance(' + JSON.stringify(theme) + ')')
      await waitFor('Boolean(' + q('[aria-label="Board view"]') + ')')
      await click(q('[aria-label="Board view"]'))
      await waitFor('Boolean(' + q(goalRow(goal.id)) + ')')
      await paint()
      const preview = q(goalRow(goal.id) + ' [data-goal-workflow-preview]')
      const miniature = await evaluate(`(() => {
        const graph = ${preview}
        return { tickets: graph.querySelectorAll('[data-ticket-state]').length, width: graph.getBoundingClientRect().width }
      })()`)
      assert.equal(miniature.tickets, goal.plan.nodes.length)
      assert.ok(miniature.width > 100, 'The large branching plan must remain readable in the card')
      await capture(width + '-' + theme + '-board', width)
      await click(q(goalRow(goal.id) + ' .goals-row__copy > strong'))
      const level = q('.goal-plan-levels__steps button:nth-child(2)')
      await waitFor('Boolean(' + level + ')')
      const take = async name => {
        await paint()
        assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false)
        await capture(width + '-' + theme + '-' + name, width)
      }
      const first = await evaluate(`(() => {
        const title = document.querySelector('.goals-title').getBoundingClientRect()
        const verify = document.querySelector('[data-goal-evidence-next] .primary-button').getBoundingClientRect()
        return { width: innerWidth, title: title.top, verify: verify.bottom, height: innerHeight, tickets: document.querySelectorAll('[data-goal-plan-node]').length }
      })()`)
      assert.ok(first.title > 0 && first.verify < first.height && first.tickets === goal.plan.nodes.length)
      await take('review')
      await click(q('[data-goal-show-unverified]'))
      await waitFor('document.activeElement.dataset.goalOutcome === "unknown"')
      const selected = await evaluate('document.activeElement.dataset.goalCriterionId')
      assert.equal(selected, goal.alignment.criteria.find(c => goal.grounding.checks.some(check => check.criterionId === c.id && check.outcome === 'unknown')).id)
      result.observations.push({ ...first, unverifiedFocused: true })
      await take('unverified')
      await click(q('[data-goal-return-to-request]'))
      await waitFor('document.activeElement.hasAttribute("data-goal-grounding")')
      await click(q('.goal-review__early summary'))
      await take('early')
      await click(q('.goal-review__early summary'))
      await click(q('[data-goal-outline-trigger]'))
      await waitFor('Boolean(' + q('[data-goal-destination="plan"]') + ')')
      await click(q('[data-goal-destination="plan"]'))
      await waitFor('document.activeElement.dataset.goalReadingSection === "plan"')
      const expected = goal.plan.nodes.flatMap(node => node.dependsOn.map(parent => parent + '>' + node.id)).sort()
      const drawn = () => evaluate(`[...document.querySelectorAll('path[data-goal-plan-edge]')].map(edge => {
        if (edge.getTotalLength() <= 0 || !edge.getClientRects().length || !edge.checkVisibility()) throw new Error('Missing rendered dependency')
        return edge.dataset.goalPlanEdge
      }).sort()`)
      const go = async selector => {
        await evaluate(q(selector) + '.scrollIntoView({block:"center", inline:"nearest"})')
        await paint()
        await click(q(selector))
      }
      const views = '[aria-label="Plan view"] button'
      const motion = value => debuggerSession.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value }]
      })
      await motion('no-preference')
      // Freeze only the transitions produced by the actual click, at their own
      // midpoint. Capturing pixels may take longer than the entire transition.
      const midway = async (trigger, selector, name) => {
        const transitions = `document.getAnimations().filter(a => a.transitionProperty && a.effect.target.matches(${JSON.stringify(selector)}))`
        await evaluate(`${trigger}.addEventListener('click', () => requestAnimationFrame(() => {
          for (const animation of ${transitions}) {
            animation.pause()
            animation.currentTime = animation.effect.getTiming().duration / 2
          }
        }), {once:true})`)
        await click(trigger)
        const paused = await evaluate(`${transitions}.filter(a => a.playState === 'paused' &&
          Math.abs(a.currentTime / a.effect.getTiming().duration - .5) < .01).length`)
        assert.ok(paused > 0, 'Missing transition midpoint for ' + name)
        if (name === 'tracing') {
          const layers = await evaluate(`${transitions}.filter(a =>
            a.effect.target.matches('.goal-plan__edge') && a.transitionProperty === 'opacity').length`)
          assert.equal(layers, 0, 'Avoid individual opacity layers for paths spanning the whole plan')
        }
        await take(name)
        await evaluate(`${transitions}.forEach(a => a.finish())`)
        await paint()
      }
      await waitFor(q(views + ':first-of-type') + '?.getAttribute("aria-pressed") === "true"')
      assert.deepEqual(await drawn(), expected)
      assert.equal(await evaluate('Boolean(' + q('.goal-execution-time') + ')'), false)
      const geometry = async () => {
        const { visible, edges } = await readGoalEdgeGeometry(evaluate)
        assert.ok(visible)
        assert.equal(edges.length, expected.length)
        // Dense links can share a port. Every line still reaches the two original
        // nodes and clears all the intervening ones, including in the zoomed view.
        for (const edge of edges) {
          assert.ok(edge.error < 1, 'Ticket attachment error ' + edge.error + 'px at ' + edge.from + ' → ' + edge.to)
          assert.deepEqual(edge.obstructions, [])
        }
        return Math.max(...edges.map(edge => edge.error))
      }
      const maxError = await geometry()
      await take('graph')
      await click(q('.goal-plan__heading .goal-review-link'))
      await waitFor('document.activeElement.dataset.goalReadingSection === "results"')
      await click(q('[data-goal-outline-trigger]'))
      await waitFor('Boolean(' + q('[data-goal-destination="plan"]') + ')')
      await click(q('[data-goal-destination="plan"]'))
      await waitFor('document.activeElement.dataset.goalReadingSection === "plan"')
      const sizeOfTask = () => evaluate(q('[data-goal-plan-node]') + '.getBoundingClientRect().width')
      const originalWidth = await sizeOfTask()
      await click(q('.goal-plan__zoom'))
      await waitFor(q('[data-goal-plan-node]') + '.getBoundingClientRect().width > ' + originalWidth)
      const enlargedError = await geometry()
      await take('enlarged')
      await click(q('.goal-plan__zoom'))
      await waitFor('Math.abs(' + q('[data-goal-plan-node]') + '.getBoundingClientRect().width - ' + originalWidth + ') < 1')
      Object.assign(result.observations.at(-1), { maxError, enlargedError })
      await midway(level, '.goal-plan__edge, .goal-plan-node', 'tracing')
      await waitFor('document.activeElement.closest("[data-goal-plan-column]")?.dataset.goalPlanColumn === "1"')
      const target = goal.planState.nodes.find(node => node.column === 1)
      await waitFor(q('.goal-plan__canvas') + '?.dataset.goalTrace === ' + JSON.stringify(target.id))
      await take('trace')
      await pressEnter(debuggerSession)
      await waitFor('Boolean(' + q('.goal-plan-neighbors') + ')')
      const original = goal.plan.nodes.find(node => node.id === target.id)
      const before = original.dependsOn.map(id => goal.plan.nodes.find(node => node.id === id).title)
      const after = goal.plan.nodes.filter(node => node.dependsOn.includes(target.id)).map(node => node.title)
      assert.deepEqual(await evaluate(`[...document.querySelectorAll('.goal-plan-neighbors button > span:nth-child(2)')].map(row => row.textContent)`), [...before, ...after])
      await waitFor('document.querySelector("[data-goal-outline-trigger]").textContent === "Execution plan"')
      const activeTicket = 'document.querySelector("[data-goal-plan-node] [aria-expanded=true]")?.closest("[data-goal-plan-node]")?.dataset.goalPlanNode'
      assert.equal(await evaluate(activeTicket), target.id)
      await take('ticket')
      await evaluate(q(views) + '.scrollIntoView({block:"center"})')
      await paint()
      await midway(q(views + ':last-of-type'), views, 'switching')
      await waitFor(q(views + ':last-of-type') + '?.getAttribute("aria-pressed") === "true"')
      assert.deepEqual(await drawn(), [])
      assert.equal(await evaluate(activeTicket), target.id)
      if (width < 640) {
        await waitFor('Boolean(document.querySelector(".goal-plan-node:has([aria-expanded=true]) + .goal-plan-node__reader-slot .goal-plan-neighbors"))')
        assert.equal(await evaluate('[...document.querySelectorAll(".goal-plan-handoff__agent strong")].every(name => name.scrollWidth <= name.clientWidth)'), true)
      }
      await evaluate(q('.goal-plan-neighbors') + '.scrollIntoView({block:"center"})')
      await take('list')
      const rows = '[...document.querySelectorAll(".goal-plan__canvas[data-indexed] .goal-plan-node__head")]'
      const current = q('.goal-plan__canvas[data-indexed] [aria-current="true"] .goal-plan-node__head')
      const index = await evaluate(`${rows}.indexOf(${current})`)
      assert.ok(index >= 2, 'The selected Ticket needs two preceding rows for the pointer and keyboard comparison')
      const hover = `${rows}[${index - 2}]`, focus = `${rows}[${index - 1}]`
      await evaluate(`${current}.scrollIntoView({block:"center"}); ${hover}.focus({preventScroll:true})`)
      await paint()
      await pointer(hover)
      for (const type of ['keyDown', 'keyUp']) await debuggerSession.sendCommand('Input.dispatchKeyEvent', {
        type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
      await waitFor(`${focus}.matches(":focus-visible") && ${hover}.matches(":hover")`)
      await paint()
      const list = await evaluate(`(() => {
        const selected = ${current}, hovered = ${hover}, focused = ${focus}
        const row = button => getComputedStyle(button.closest('[data-goal-plan-node]'))
        const weight = button => Number(getComputedStyle(button.querySelector('.goal-plan-node__title')).fontWeight)
        return { ticket: selected.closest('[data-goal-plan-node]').dataset.goalPlanNode,
          backgrounds: [selected, hovered, focused].map(button => row(button).backgroundColor),
          shadows: [row(selected).boxShadow, getComputedStyle(selected).boxShadow],
          weights: [weight(selected), weight(hovered)], outline: getComputedStyle(focused).outlineStyle,
          traces: document.querySelectorAll('.goal-plan__canvas[data-goal-trace], [data-goal-plan-node][data-goal-path]').length }
      })()`)
      assert.equal(list.ticket, target.id)
      assert.equal(list.traces, 0)
      assert.deepEqual(list.shadows, ['none', 'none'])
      assert.equal(new Set(list.backgrounds).size, 3)
      assert.ok(list.weights[0] > list.weights[1])
      assert.notEqual(list.outline, 'none')
      result.observations.at(-1).list = list
      await take('list-selection')
      await go(views + ':first-of-type')
      await waitFor('Boolean(' + q('.goal-plan__reader-dock .goal-plan-neighbors') + ')')
      assert.equal(await evaluate(activeTicket), target.id)
      assert.deepEqual(await drawn(), expected)
      await go('.goal-plan__reading-header button')
      await waitFor('document.activeElement.closest("[data-goal-plan-node]")?.dataset.goalPlanNode === ' + JSON.stringify(target.id))
      Object.assign(result.observations.at(-1), { drawn: expected.length, viewRoundTrip: true })
      await motion('reduce')
      await waitFor('matchMedia("(prefers-reduced-motion: reduce)").matches')
      await go(views + ':last-of-type')
      const remaining = 'document.getAnimations().filter(a => a.transitionProperty && a.effect.target.matches(".goal-plan__edge, .goal-plan-node, [aria-label=\\"Plan view\\"] button")).length'
      assert.equal(await evaluate(remaining), 0)
      await take('reduced-list')
      await go(views + ':first-of-type')
      await evaluate(q('[data-goal-reading-section="plan"]') + '.scrollIntoView({block:"start"})')
      await paint()
      await click(level)
      await waitFor(q('.goal-plan__canvas') + '?.dataset.goalTrace === ' + JSON.stringify(target.id))
      assert.equal(await evaluate(remaining), 0)
      await take('reduced-graph')
      await motion('no-preference')
      await go('.goal-plan-history')
      await waitFor('Boolean(' + q('.goal-execution-time') + ')')
      await evaluate(q('.goal-execution-time') + '.scrollIntoView({block:"center"})')
      await take('timeline')
      await go('.goal-plan__heading .goal-review-link')
      await waitFor('document.activeElement.dataset.goalReadingSection === "results"')
      const example = q('[data-goal-outcome="gap"] .goals-result-check__heading button')
      const title = await evaluate(example + '.textContent')
      await click(example)
      await waitFor('Boolean(document.querySelector(".goal-plan__reading-header"))')
      const linked = await evaluate(activeTicket)
      const linkedTicket = goal.plan.nodes.find(ticket => ticket.id === linked)
      assert.ok(linkedTicket && title.includes(linkedTicket.title))
      Object.assign(result.observations.at(-1), { miniature, reportToTicket: true })
      await click(q('[aria-label="Back to goals"]'))
    }
    return
  }
  const original = inventory.find(goal => goal.id === startGoal)?.dispatches.find(start => start.execution === 'finite' && typeof start.prompt === 'string')
  const done = inventory.find(goal => goal.id === unverifiedGoal)
  assert.ok(original && done?.status === 'done' && !done.grounding && !done.alignment)
  assert.ok(inventory.length > 2 && new Set(inventory.map(goal => goal.id)).size === inventory.length)
  assert.ok(inventory.every(goal => input.observations[goal.id]?.goalId === goal.id), 'Every displayed Goal has its own read receipt')
  result.source = { kind: snapshot ? 'explicit-private-snapshot' : 'portable-sample', sha256: createHash('sha256').update(source).digest('hex'),
    goals: inventory.length, originalRequestCharacters: original.prompt.length }

  await evaluate('goalsWorkScenes.readBoard(' + JSON.stringify(input) + ')')
  await waitFor('Boolean(' + q('[aria-label="Board view"]') + ')')
  await click(q('[aria-label="Board view"]'))
  if (!snapshot && process.env.AGENTMUX_BOARD_REMINDER_ONLY === '1')
    return reviewReminder({ id: reviewGoal, evaluate, size, click, pointer, capture, waitFor, paint, result, debuggerSession })
  const attention = '[data-goal-flow-stage="attention"]', all = '[data-goal-flow-all]', cards = '.goals-board [data-demand-id]'
  const ids = () => evaluate('[...document.querySelectorAll(' + JSON.stringify(cards) + ')].map(row => row.dataset.demandId).sort()')
  const detail = '.goals-detail', work = '[data-goal-work-kind="start"]', reader = work + ' .goal-request-reader'
  const take = async (name, width) => {
    assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false, 'Frame fits the actual workface')
    await capture(name, width)
  }
  const assertFlatHandoff = async button => {
    assert.ok(await evaluate(`(() => { const button = ${button}, style = getComputedStyle(button);
      return button.classList.contains('small-button') && style.backgroundImage === 'none' && style.boxShadow === 'none' && button.getBoundingClientRect().height >= 28 })()`),
      'The handoff uses the compact shared button without a gradient or elevation')
  }
  const checkHandoffFeedback = async (button, width, theme) => {
    await evaluate(`${button}.scrollIntoView({block:'nearest', inline:'nearest'})`)
    await paint()
    const bounds = `${button}.getBoundingClientRect().toJSON()`
    const rest = await evaluate(bounds)
    const x = rest.x + rest.width / 2, y = rest.y + rest.height / 2
    const mouse = (type, x, y, button = 'none') => debuggerSession.sendCommand('Input.dispatchMouseEvent', {
      type, x, y, button, clickCount: button === 'left' ? 1 : 0
    })
    const plate = `getComputedStyle(${button}, '::before')`
    const fill = await evaluate(`${plate}.backgroundColor`)
    await mouse('mouseMoved', x, y)
    await evaluate(`Promise.all(${button}.getAnimations({subtree:true}).map(animation => animation.finished))`)
    const hoverFill = await evaluate(`${plate}.backgroundColor`)
    assert.notEqual(hoverFill, fill, 'Hover reveals a different surface')
    assert.notEqual(await evaluate(`${plate}.borderTopColor`), 'rgba(0, 0, 0, 0)', 'Hover draws the hairline')
    await take(width + '-' + theme + '-closeout-handoff-hover', width)

    const scaleTransition = `${button}.getAnimations({subtree:true}).find(animation => animation.transitionProperty === 'scale')`
    const assertPressTransition = async () => assert.ok(await evaluate(`Boolean(${scaleTransition})`), 'Press animates the handoff plate')
    await mouse('mousePressed', x, y, 'left')
    if (width === 1600) {
      await assertPressTransition()
      await evaluate(`(async () => { const animation = ${scaleTransition}; animation.pause(); await animation.ready;
        animation.currentTime = animation.effect.getTiming().duration / 2 })()`)
      await paint()
      const scale = Number(await evaluate(`${plate}.scale`))
      assert.ok(scale > .97 && scale < 1, 'The press has an interpolated frame')
      await take(width + '-' + theme + '-closeout-handoff-press-motion', width)
      await evaluate(`(async () => { const animation = ${scaleTransition}; animation.play(); await animation.finished })()`)
      assert.equal(Number(await evaluate(`${plate}.scale`)), .97, 'The pressed plate settles at its smaller size')
    } else {
      assert.equal(await evaluate(`${button}.getAnimations({subtree:true}).length`), 0, 'Reduced motion keeps the pressed action static')
      assert.equal(Number(await evaluate(`${plate}.scale`)), 1)
      assert.notEqual(await evaluate(`${plate}.backgroundColor`), hoverFill, 'The pressed surface is still visually distinct')
    }
    assert.deepEqual(await evaluate(bounds), rest, 'Feedback leaves the native button bounds unchanged')
    await take(width + '-' + theme + '-closeout-handoff-pressed', width)
    // Release outside the action so the fixture observes feedback without submitting a handoff.
    await mouse('mouseReleased', 4, 4, 'left')
    if (width === 1600) await assertPressTransition()
    await waitFor(`Number(${plate}.scale) === 1 && ${plate}.backgroundColor === ${JSON.stringify(fill)}`)

    if (width === 1600) {
      const mutation = 'document.querySelector("[data-test-no-handoff-transition]")'
      await evaluate(`(() => { const style = document.createElement('style'); style.dataset.testNoHandoffTransition = '';
        style.textContent = '.goal-closeout-handoff > .small-button::before { transition: none !important }';
        document.head.append(style) })()`)
      try {
        await mouse('mouseMoved', x, y)
        await mouse('mousePressed', x, y, 'left')
        await assert.rejects(assertPressTransition(), /Press animates the handoff plate/)
      } finally {
        await mouse('mouseReleased', 4, 4, 'left')
        await evaluate(`${mutation}.remove()`)
      }
    }
  }
  const open = async id => {
    await click(q(goalRow(id) + ' .goals-row__copy > strong'))
    await waitFor(q(detail) + '?.dataset.goalDetailId === ' + JSON.stringify(id))
  }
  const back = async () => {
    await click(q('[aria-label="Back to goals"]'))
    await waitFor('Boolean(' + q('.goals-board') + ')')
  }

  for (const [width, height, theme] of [[1600, 980, 'dark'], [620, 840, 'light']]) {
    await size(width, height)
    await debuggerSession.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: width === 620 ? 'reduce' : 'no-preference' }] })
    await evaluate('goalsVisual.appearance(' + JSON.stringify(theme) + ')')
    await waitFor('Boolean(' + q(attention) + ')')
    const visible = await ids()
    assert.ok(visible.includes(unverifiedGoal) && visible.includes(startGoal))
    assert.equal(new Set(visible).size, visible.length)
    await take(width + '-' + theme + '-board', width)
    const compact = q('[aria-label="Compact goals"]')
    const regularCollection = q('[data-goals-density="regular"]')
    const compactCollection = q('[data-goals-density="compact"]')
    const boardCard = q(goalRow(startGoal))
    const heightOf = locator => evaluate(`${locator}.getBoundingClientRect().height`)
    const regularCard = await heightOf(boardCard)
    const regularFlowHeight = await heightOf(q('.goals-flow'))
    await click(compact)
    await waitFor(`${compactCollection} && ${compact}.getAttribute('aria-pressed') === 'true'`)
    assert.deepEqual(await ids(), visible, 'Changing density keeps the same Goal cards')
    const compactCard = await heightOf(boardCard)
    const compactFlowHeight = await heightOf(q('.goals-flow'))
    assert.ok(compactCard < regularCard, 'Compact saves actual height on a Goal board card')
    assert.ok(compactFlowHeight < regularFlowHeight, 'Compact shrinks the board workflow bar')
    const compactBoardHeights = await evaluate(`[...document.querySelectorAll('.goals-board-column > .goals-row, .goals-board-column > .goals-row-with-action')].map(el => el.getBoundingClientRect().height)`)
    assert.ok(compactBoardHeights.length > 3 && Math.max(...compactBoardHeights) - Math.min(...compactBoardHeights) < 1,
      'Compact board cards share one uniform fixed height across cards with and without actions')
    assert.equal(await evaluate(`Boolean(${boardCard}.querySelector('[data-goal-workflow-preview]'))`), false)
    assert.equal(await evaluate(`Boolean(${boardCard}.querySelector('[data-goal-board-role]'))`), false)
    assert.equal(await evaluate(`document.activeElement === ${compact}`), true)
    if (!snapshot) {
      assert.equal(await evaluate(`Boolean(${q(goalRow('planned-replay') + ' [data-goal-plan-ring="2/4"]')})`), true,
        'Compact board displays the real multi-node plan progress ring')
      assert.equal(await evaluate(`Boolean(${q(goalRow('multi-review-plan') + ' .avatar-group__more')})`), true,
        'Compact board preserves the +1 avatar overflow for teams larger than 3')
      const compactAvatarOffsets = await evaluate(`[...document.querySelectorAll('.goals-board-column .goal-agent-group')].map(el => {
        const card = el.closest('[data-demand-id]').getBoundingClientRect(), box = el.getBoundingClientRect()
        return { rightOffset: Math.round(card.right - box.right), topOffset: Math.round(box.top - card.top) }
      })`)
      assert.ok(compactAvatarOffsets.length >= 3 && Math.max(...compactAvatarOffsets.map(o => o.rightOffset)) - Math.min(...compactAvatarOffsets.map(o => o.rightOffset)) <= 1,
        'Compact board avatars lock to one consistent right edge across cards with and without actions')
    }
    await take(width + '-' + theme + '-compact-board', width)
    if (!snapshot) {
      const compactCard = q(goalRow(unverifiedGoal))
      const compactBtn = q('[data-goal-next-entry="' + unverifiedGoal + '"]')
      assert.equal(await evaluate(`${compactBtn}?.getAttribute('aria-label')`), 'Review handoff')
      await evaluate(`${compactCard}.scrollIntoView({block:'nearest', inline:'nearest'})`)
      await evaluate(`${compactCard}.focus()`)
      for (const type of ['rawKeyDown', 'keyUp']) await debuggerSession.sendCommand('Input.dispatchKeyEvent', {
        type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9
      })
      await paint()
      assert.equal(await evaluate(`document.activeElement === ${compactBtn}`), true, 'Tab moves from the compact card to review before a new handoff')
      await take(width + '-' + theme + '-compact-board-focus', width)
      await evaluate(`${compact}.focus()`)
    }

    await click(q('[aria-label="List view"]'))
    const listRow = q('.goals-list [data-demand-id=' + JSON.stringify(startGoal) + ']')
    await waitFor(`${listRow} && ${compactCollection}`)
    const compactRow = await heightOf(listRow)
    const compactListHeights = await evaluate(`[...document.querySelectorAll('.goals-list .goals-group > .goals-row, .goals-list .goals-group > .goals-row-with-action')].map(el => el.getBoundingClientRect().height)`)
    assert.ok(compactListHeights.length > 3 && Math.max(...compactListHeights) - Math.min(...compactListHeights) < 1,
      'Compact list rows share one uniform fixed height across rows with and without actions')
    if (width === 1600) {
      const nextColumns = await evaluate(`[...document.querySelectorAll('.goals-list .goals-row__next')].map(row => row.getBoundingClientRect().left)`)
      const footerColumns = await evaluate(`[...document.querySelectorAll('.goals-list .goals-row__footer')].map(row => row.getBoundingClientRect().left)`)
      const dateColumns = await evaluate(`[...document.querySelectorAll('.goals-list .goal-freshness-stamp')].map(el => el.getBoundingClientRect().left)`)
      const projectColumns = await evaluate(`[...document.querySelectorAll('.goals-list .goals-row__project')].map(el => el.getBoundingClientRect().left)`)
      assert.ok(nextColumns.length > 1 && Math.max(...nextColumns) - Math.min(...nextColumns) < 1,
        'The next-step column aligns across wide compact rows with and without actions')
      assert.ok(footerColumns.length > 1 && Math.max(...footerColumns) - Math.min(...footerColumns) < 1,
        'The symbolic telemetry column aligns across wide compact rows with and without actions')
      assert.ok(dateColumns.length > 1 && Math.max(...dateColumns) - Math.min(...dateColumns) < 1,
        'The compact date sub-column aligns vertically across all groups')
      assert.ok(projectColumns.length > 1 && Math.max(...projectColumns) - Math.min(...projectColumns) < 1,
        'The compact project sub-column aligns vertically across all groups')
      assert.ok(compactRow <= 38, 'Wide compact list rows keep a single-line fixed height')
    } else {
      assert.ok(compactRow <= 56, 'Narrow compact list rows keep a compact two-line fixed height')
    }
    await take(width + '-' + theme + '-compact-list', width)
    if (!snapshot && width === 620) {
      await evaluate(`${listRow}.scrollIntoView({block:'center', inline:'nearest'})`)
      await paint()
      await take(width + '-' + theme + '-compact-list-dense', width)
    }
    await click(compact)
    await waitFor(regularCollection)
    const regularRow = await heightOf(listRow)
    assert.ok(regularRow > compactRow, 'Compact saves actual height on a Goal list row')
    if (width === 1600) {
      const regularNextColumns = await evaluate(`[...document.querySelectorAll('.goals-list .goals-row__next')].map(row => row.getBoundingClientRect().left)`)
      assert.ok(regularNextColumns.length > 1 && Math.max(...regularNextColumns) - Math.min(...regularNextColumns) < 1,
        'Regular wide list rows align conclusion columns across rows with and without actions')
    }
    result.observations.push({ scene: 'compact-density', width, regularCard, compactCard, regularFlowHeight, compactFlowHeight, regularRow, compactRow, compactBoardHeights: { min: Math.min(...compactBoardHeights), max: Math.max(...compactBoardHeights) }, compactListHeights: { min: Math.min(...compactListHeights), max: Math.max(...compactListHeights) } })
    await take(width + '-' + theme + '-regular-list', width)
    await click(q('[aria-label="Board view"]'))
    await waitFor('Boolean(' + boardCard + ')')
    if (!snapshot) {
      assert.equal(await evaluate(`Boolean(${boardCard}.querySelector('[data-goal-workflow-preview]'))`), false,
        'A Goal without a plan never draws a made-up workflow')
      assert.equal(await evaluate(`${q(goalRow('planned-replay') + ' [data-goal-workflow-preview]')}?.querySelectorAll('[data-ticket-state]').length`), 4,
        'Regular board renders the real 4-node branching DAG thumbnail')
      assert.equal(await evaluate(`Boolean(${q(goalRow('planned-replay') + ' .goal-card-workflow__pulse')})`), true,
        'Regular board renders the working pulse ring on the active Ticket node')
      assert.equal(await evaluate(`${q(goalRow('multi-review-plan') + ' [data-goal-workflow-preview]')}?.querySelectorAll('[data-ticket-state]').length`), 3,
        'Regular board renders the 3-node review DAG thumbnail')
    }
    if (retainedGoal && archivedGoal) {
      const pending = q(goalRow(unverifiedGoal)), retained = q(goalRow(retainedGoal)), history = q(`.goals-history [data-demand-id="${archivedGoal}"]`)
      assert.equal(await evaluate(`${pending}.closest('.goals-board-column').getAttribute('aria-label')`), 'Needs closeout goals')
      assert.equal(await evaluate(`${retained}.closest('.goals-board-column').getAttribute('aria-label')`), 'Finished goals')
      assert.ok(!visible.includes(archivedGoal), 'Expired closeout leaves the current board')
      const goal = inventory.find(goal => goal.id === retainedGoal)
      const dates = row => evaluate(`[...${row}.querySelectorAll('.goal-freshness-stamp time')].map(time => time.dateTime)`)
      const retainedDates = [new Date(goal.createdAt).toISOString(), new Date(goal.closures[0].recordedAt).toISOString()]
      assert.deepEqual(await dates(retained), retainedDates)
      await evaluate(`${retained}.scrollIntoView({block:'nearest', inline:'end'})`)
      await paint()
      await take(width + '-' + theme + '-closeout-lanes', width)
      if (!snapshot) {
        const action = `${pending}.parentElement.querySelector('[data-goal-closeout-handoff] button')`
        assert.equal(await evaluate(`${action}?.textContent`), 'Hand off to Mote')
        await assertFlatHandoff(action)
        if (width === 1600) {
          assert.equal(await evaluate(`${action}.classList.replace('small-button', 'primary-button')`), true)
          try { await assert.rejects(assertFlatHandoff(action), /compact shared button/) }
          finally { await evaluate(`${action}.classList.replace('primary-button', 'small-button')`) }
        }
        await checkHandoffFeedback(action, width, theme)
        if (width === 620) {
          await evaluate(`${pending}.focus()`)
          for (const type of ['rawKeyDown', 'keyUp']) await debuggerSession.sendCommand('Input.dispatchKeyEvent', {
            type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9
          })
          await paint()
          assert.equal(await evaluate(`document.activeElement === ${action}`), true, 'Tab moves from the card to its handoff')
          assert.ok(await evaluate(`(() => { const button = ${action}, style = getComputedStyle(button);
            return style.outlineStyle === 'solid' &&
              button.getBoundingClientRect().top - ${pending}.getBoundingClientRect().bottom >= parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset) })()`),
            'The compact action keeps its visible keyboard focus clear of the card body')
          await take(width + '-' + theme + '-closeout-handoff-focus', width)
        }
        const handedOffGoal = 'handed-off-closeout'
        const handedOff = q(goalRow(handedOffGoal))
        const receipt = `${handedOff}.parentElement.querySelector('[data-goal-closeout-handoff]')`
        assert.equal(await evaluate(`${receipt}?.dataset.goalCloseoutHandoff`), 'confirmed')
        assert.equal(await evaluate(`${handedOff}.closest('.goals-board-column').getAttribute('aria-label')`), 'Needs closeout goals')
        assert.equal(await evaluate(`${handedOff}.dataset.demandStatus`), 'in_progress')
        assert.match(await evaluate(`${handedOff}.querySelector('.goals-row__next').textContent`), /Awaiting Mote verification/)
        assert.equal(await evaluate(`${handedOff}.dataset.goalFreshness`), 'stale')
        assert.equal(await evaluate(`getComputedStyle(${handedOff}).backgroundColor`), await evaluate(`getComputedStyle(${pending}).backgroundColor`),
          'A handed-off old Goal keeps the original neutral closeout surface')
        await evaluate(`${receipt}.scrollIntoView({block:'end', inline:'start'})`)
        await paint()
        assert.ok(await evaluate(`(() => { const action = ${receipt}.getBoundingClientRect(), view = ${q('.goals-collection')};
          const bounds = view.getBoundingClientRect(); return action.top >= bounds.top && action.bottom <= bounds.top + view.clientHeight })()`),
          'The entire original handoff receipt is readable after scrolling')
        await take(width + '-' + theme + '-closeout-handoff-delivered', width)
        await open(handedOffGoal)
        const banner = q(detail + ' .goal-freshness-banner')
        assert.ok(await evaluate(`(() => { const style = getComputedStyle(${banner});
          return ${banner}.dataset.goalFreshness === 'stale' && style.getPropertyValue('--goal-age-ink') === style.getPropertyValue('--text-2') })()`),
          'The original age stays readable in detail without a closeout warning tint')
        assert.ok(await evaluate(`[...${q(detail)}.querySelectorAll('button.small-button')].some(button => button.textContent.trim() === 'Choose execution Agent')`),
          'Starting separate execution remains a secondary action while Mote verifies the Goal')
        await take(width + '-' + theme + '-closeout-handoff-delivered-detail', width)
        await back()
        await evaluate(`${pending}.scrollIntoView({block:'nearest', inline:'start'})`)
        await paint()
        await open(unverifiedGoal)
        await waitFor(`${q(detail + ' [data-goal-closeout-handoff]')}?.dataset.goalCloseoutHandoff === 'available'`)
        await assertFlatHandoff(q(detail + ' [data-goal-closeout-handoff] button'))
        await take(width + '-' + theme + '-closeout-handoff-detail', width)
        await back()
      }
      await click(q('[data-goal-flow-stage="finished"]'))
      await waitFor(`${history}?.dataset.goalFreshness === 'history'`)
      assert.ok(await evaluate(`${history}.closest('.goals-history').getBoundingClientRect().top - ${retained}.getBoundingClientRect().bottom < 64`),
        'History follows the last current card without an empty viewport')
      await evaluate(`${history}.scrollIntoView({block:'nearest', inline:'start'})`)
      await paint()
      await take(width + '-' + theme + '-finished-and-history', width)
      await open(retainedGoal)
      const closedDates = q(detail + ' .goal-freshness-banner')
      assert.deepEqual(await evaluate(`[...${closedDates}.querySelectorAll('summary time')].map(time => time.dateTime)`), retainedDates)
      if (!snapshot) assert.equal(await evaluate(`Boolean(${q(detail + ' [data-goal-reading-section="execution"]')})`), false,
        'The closed Goal has no empty execution records section')
      await take(width + '-' + theme + '-finished-detail', width)
      await evaluate(`${closedDates}.querySelector('summary').focus()`)
      await pressEnter(debuggerSession)
      await waitFor(`${closedDates}?.open`)
      await take(width + '-' + theme + '-finished-dates-expanded', width)
      if (!snapshot) {
        const outline = q('[data-goal-outline-trigger]')
        await click(outline)
        await waitFor(`Boolean(${q('[data-goal-destination="plan"]')})`)
        assert.equal(await evaluate(`Boolean(${q('[data-goal-destination="execution"]')})`), false,
          'The outline only offers execution when there is original work or recovery to read')
        await click(outline)
      }
      await back()
      await click(q(all))
    }
    if (needsVerification) {
      const row = q(goalRow(needsVerification))
      await evaluate(`${row}.parentElement.scrollIntoView({block:'nearest', inline:'start'})`)
      await paint()
      assert.match(await evaluate(`${row}.textContent`), /Original execution unconfirmed · Needs verification/)
      assert.equal(await evaluate(`${row}.parentElement.querySelector('[data-goal-closeout-handoff] button')?.textContent`), 'Hand off to Mote')
      assert.ok(await evaluate(`${row}.parentElement.getBoundingClientRect().bottom <= ${q('.goals-collection')}.getBoundingClientRect().bottom`),
        'The entire verification card and its action can scroll into view')
      await take(width + '-' + theme + '-verification-card', width)
      await open(needsVerification)
      assert.equal(await evaluate(q(detail + ' [data-goal-closeout-handoff] button') + '?.textContent'), 'Hand off to Mote')
      assert.equal(await evaluate(q(detail + ' .goals-detail__current-work') + '?.textContent'), 'View original execution')
      await take(width + '-' + theme + '-verification-detail', width)
      const choose = q(detail + ' .goal-handoff-options .goals-detail__current-work')
      assert.equal(await evaluate(choose + '?.textContent'), 'Choose Supervisor to inspect')
      await click(choose)
      const picker = q('.goal-agent-picker')
      await waitFor(`${picker}?.querySelector('button[type="submit"]')?.textContent === 'Assign and inspect'`)
      await take(width + '-' + theme + '-verification-picker', width)
      await click(q('.goal-agent-picker [aria-label="Close Agent picker"]'))
      await waitFor(`!${picker}`)
      await back()
    }
    if (needsAdvance && advancing) {
      await open(needsAdvance)
      const choose = q(detail + ' .goal-handoff-options .goals-detail__current-work')
      assert.equal(await evaluate(choose + '?.textContent'), 'Choose Supervisor to advance')
      await take(width + '-' + theme + '-advance-detail', width)
      await click(choose)
      const picker = q('.goal-agent-picker')
      await waitFor(`${picker}?.querySelector('button[type="submit"]')?.textContent === 'Assign and advance'`)
      await take(width + '-' + theme + '-advance-picker', width)
      await click(q('.goal-agent-picker [aria-label="Close Agent picker"]'))
      await waitFor(`!${picker}`)
      await back()
      await open(advancing)
      await waitFor(`${q(detail + ' [data-goal-detail-stage]')}?.textContent.includes('Goal advance request delivered')`)
      assert.ok(await evaluate(`${q(detail)}.textContent.includes('Advancement requested')`))
      assert.ok(await evaluate(`${q(detail)}.textContent.includes('Original request and input')`))
      await take(width + '-' + theme + '-advance-receipt', width)
      await back()
    }
    if (reviewGoal) {
      await click(q('[data-goal-flow-stage="you"]'))
      const row = q(goalRow(reviewGoal)), report = q('[data-goal-grounding-submission="original-recovery-report"]')
      await waitFor(`${row}?.textContent.includes('Your turn · Review results')`)
      const unverifiedRow = unverifiedReviewGoal && q(goalRow(unverifiedReviewGoal))
      await take(width + '-' + theme + '-review-card', width)
      const reviewButton = `${row}.parentElement.querySelector('.goal-next-action button')`
      assert.equal(await evaluate(`${reviewButton}?.textContent`), 'Review results')
      await click(reviewButton)
      await waitFor(q(detail) + '?.dataset.goalDetailId === ' + JSON.stringify(reviewGoal))
      await waitFor(`document.activeElement === ${report} && ${report}?.querySelector('[data-goal-finish]') !== null`)
      await take(width + '-' + theme + '-review-result', width)
      await back()
      await waitFor(`document.activeElement === ${reviewButton}`)
      if (unverifiedRow) {
        await click(q('[data-goal-flow-stage="attention"]'))
        await waitFor(`${unverifiedRow}?.dataset.goalRowStage === 'attention' && ${unverifiedRow}.textContent.includes('1 result needs verification')`)
        const unverifiedReport = q('[data-goal-grounding-submission="unverified-recovery-report"]')
        await open(unverifiedReviewGoal)
        await waitFor(`document.activeElement === ${unverifiedReport} && ${unverifiedReport}.querySelector('[data-goal-grounding].primary-button')`)
        assert.equal(await evaluate(`${unverifiedReport}.querySelector('[data-goal-finish]') === null`), true)
        await take(width + '-' + theme + '-review-unverified-result', width)
        const finishAnyway = `[...${unverifiedReport}.querySelectorAll('button')].find(button => button.textContent === 'Finish with unverified results')`
        await click(q('.goal-review__early summary'))
        await click(finishAnyway)
        const confirm = q('[data-confirm-label="Finish and keep unverified results"]')
        await waitFor(`${confirm}?.disabled === true`)
        const dialog = `${confirm}?.closest('.confirmation-dialog')`
        assert.equal(await evaluate(`${dialog}?.querySelector('details')?.open`), false)
        await take(width + '-' + theme + '-review-unverified-close', width)
        await click(`${dialog}.querySelector('.confirmation-dialog__cancel')`)
        await waitFor(`!${confirm}`)
        await back()
        await waitFor(`document.activeElement === ${unverifiedRow}`)
      }
      await click(q(all))
    }
    if (readyGoal) {
      const summary = await evaluate(q(goalRow(readyGoal) + ' .goals-row__next') + '.textContent')
      assert.match(summary, /Tickets? ready · No attempts recorded/)
      await open(readyGoal)
      assert.equal(await evaluate(q('[data-goal-detail-stage]') + '.textContent'), summary)
      await take(width + '-' + theme + '-ready-plan', width)
      const viewPlan = '[...document.querySelectorAll(".goals-detail__actions button")].find(button => button.textContent.trim() === "View plan")'
      await click(viewPlan)
      await waitFor('document.activeElement?.dataset.goalReadingSection === "plan"')
      await back()
    }
    const roleBounds = await evaluate(`[...document.querySelectorAll('.goals-board [data-goal-board-role]')].map(role => {
      const bounds = role.getBoundingClientRect(), card = role.closest('[data-demand-id]').getBoundingClientRect()
      return { left: bounds.left - card.left, right: card.right - bounds.right }
    })`)
    assert.ok(roleBounds.length > 0 && roleBounds.every(item => item.left >= -1 && item.right >= -1),
      'Each visible role fits its own card, including historical team references')
    if (width === 1600) {
      await evaluate(`document.addEventListener('animationstart', function record(event) {
        if (!event.target.closest('[data-goal-flow-stage="attention"]')) return
        const animation = event.target.getAnimations().find(item => item.animationName === event.animationName)
        if (!animation) return
        document.removeEventListener('animationstart', record)
        animation.pause()
        animation.currentTime = Number(animation.effect.getTiming().duration) / 2
        window.boardSelectionAnimation = animation
      })`)
    }
    await evaluate(q(attention) + '.focus()')
    await pressEnter(debuggerSession)
    await waitFor(q(attention) + '.getAttribute("aria-pressed") === "true"')
    if (width === 1600) {
      await waitFor('Boolean(window.boardSelectionAnimation)')
      await take('1600-dark-selection-motion', width)
      await evaluate('window.boardSelectionAnimation.play()')
      await evaluate('window.boardSelectionAnimation.finished.then(() => true)')
    } else {
      assert.equal(await evaluate(q(attention) + '.getAnimations({ subtree: true }).length'), 0, 'Reduced motion keeps the selected control static')
    }
    const filtered = await ids()
    assert.ok(filtered.includes(unverifiedGoal) && filtered.length < visible.length && filtered.every(id => visible.includes(id)), 'Attention selects the original unverified Goal and narrows the board')
    await take(width + '-' + theme + '-attention', width)

    const cardConclusion = await evaluate(q(goalRow(unverifiedGoal) + ' .goals-row__next') + '.textContent')
    await open(unverifiedGoal)
    const stage = await evaluate(q('[data-goal-detail-stage]') + '.textContent')
    assert.equal(stage, cardConclusion, 'Board and detail read the same conclusion')
    assert.match(stage, /marked done.*no verification report/i)
    const actions = await evaluate('[...document.querySelectorAll(".goals-detail__actions button")].map(button => button.textContent.trim())')
    assert.ok(!actions.includes('Read results'), 'A missing result never offers a report to read')
    assert.equal(await evaluate(q('[data-goal-grill]') + '.textContent.trim()'), 'Draft criteria from brief')
    await take(width + '-' + theme + '-unverified', width)
    if (width === 1600) {
      const properties = '.goals-detail__properties'
      await click(q(properties + ' > summary'))
      await waitFor(q(properties) + '.open')
      await evaluate('Promise.all(' + q(properties) + '.getAnimations({subtree: true}).map(a => a.finished))')
      const lastField = properties + ' .goals-properties > summary'
      await evaluate(q(lastField) + '.scrollIntoView({block: "nearest"})')
      await paint()
      const rail = await evaluate(`(() => {
        const side = ${q('.goals-detail__side')}, last = ${q(lastField)}, edge = last.getBoundingClientRect()
        return { clientHeight: side.clientHeight, scrollHeight: side.scrollHeight, bottom: side.getBoundingClientRect().bottom,
          lastBottom: edge.bottom, reachable: last.contains(document.elementFromPoint(edge.left + edge.width / 2, edge.top + edge.height / 2)) }
      })()`)
      assert.ok(rail.reachable && rail.lastBottom <= rail.bottom + 1, 'The final property control is fully exposed after the disclosure settles')
      result.observations.push({ scene: 'properties-expanded', rail })
      await take('1600-dark-properties', width)
      await click(q(properties + ' > summary'))
    }
    await back()
    assert.deepEqual(await ids(), filtered, 'Returning restores the exact filtered board')
    await click(q(all))
    await waitFor(q(attention) + '.getAttribute("aria-pressed") === "false"')
    assert.deepEqual(await ids(), visible)
    if (!snapshot) {
      const mark = q(goalRow(startGoal) + ' [data-goal-loop-state="running"]')
      assert.match(await evaluate(mark + '?.textContent'), /Loop · Active/)
      await evaluate(mark + '.scrollIntoView({block:"nearest",inline:"nearest"})')
      await paint()
      await take(width + '-' + theme + '-loop-board', width)
    }
    await open(startGoal)
    if (inventory.find(goal => goal.id === startGoal)?.plan == null) {
      assert.equal(await evaluate(q('.goal-plan__assignment-toggle') + ' === null'), true)
      const discussion = '[aria-label^="Open discussion for "]'
      assert.equal(await evaluate('document.querySelectorAll(' + JSON.stringify(discussion) + ').length'), 1)
      assert.ok(await evaluate(`Boolean(${q('.goals-detail__overview-heading .goals-detail__discussion svg')})`))
      assert.ok(await evaluate(`${q('.goals-detail__overview-heading h2')}.getBoundingClientRect().width <= 1`))
      await take(width + '-' + theme + '-goal-detail', width)
    }
    if (!snapshot) {
      const toggle = q('[data-goal-supervisor-toggle]')
      const loopSwitch = q('.goals-continuation [aria-label="Loop"]')
      if (width === 620) await click(toggle)
      await waitFor(loopSwitch + '?.checked === true')
      await evaluate(loopSwitch + '.scrollIntoView({block:"center"})')
      await paint()
      await take(width + '-' + theme + '-loop-switch', width)
      const settings = q('.goals-continuation__configure > summary')
      await click(settings)
      await waitFor(q('.goals-continuation__configure') + '?.open')
      const instruction = q('.goal-loop-fields textarea')
      await waitFor(instruction + '?.value.includes("Compare the previous reading position")')
      await evaluate(instruction + '.scrollIntoView({block:"nearest"})')
      await paint()
      await take(width + '-' + theme + '-loop-settings', width)
      await click(settings)
      if (width === 620) await click(toggle)
    }
    const originalInspection = '.goals-detail__current-work'
    if (await evaluate(q(originalInspection) + '?.textContent === "View original inspection"')) {
      await click(q(originalInspection))
      const inspection = '.goals-detail__side [data-goal-work-kind="patrol"]'
      await waitFor('document.activeElement === ' + q(inspection))
      assert.equal(await evaluate('document.querySelectorAll("[data-goal-work-kind=patrol]").length'), 1)
      assert.equal(await evaluate(q('.goal-work-area .goal-patrol') + ' === null'), true)
      await take(width + '-' + theme + '-supervisor-inspection', width)
      if (width === 620) {
        await click(q('[data-goal-supervisor-toggle]'))
        await waitFor(q(detail) + '.dataset.goalView === "work"')
      }
      const planning = '.goal-supervisor-rail__planning'
      assert.ok(await evaluate(q(planning + ' [data-goal-plan-request]') + ' && !' + q('.goal-plan [data-goal-plan-request]')))
      const openPlanning = '[aria-label="Goal plan"] .goal-plan__tools button:last-child'
      await evaluate(q(openPlanning) + '.scrollIntoView({block: "center"})')
      await paint()
      await click(q(openPlanning))
      await waitFor('document.activeElement === ' + q(planning))
      await take(width + '-' + theme + '-supervisor-planning', width)
      if (width === 620) {
        const progress = '.goals-continuation [aria-label="Loop"]'
        await evaluate(q(progress) + '.scrollIntoView({block: "center"})')
        await paint()
        await take(width + '-' + theme + '-supervisor-progress', width)
        await click(q('[data-goal-supervisor-toggle]'))
        await waitFor(q(detail) + '.dataset.goalView === "work"')
      }
    }
    const records = '[data-goal-other-work]'
    if (await evaluate('Boolean(' + q(records) + ') && !' + q(records) + '.parentElement.open')) {
      await evaluate(`${q(records)}.scrollIntoView({ block: 'center', behavior: 'instant' })`)
      await waitFor(`(() => {
        const bounds = ${q(records)}.getBoundingClientRect()
        return bounds.top > ${q('.goals-detail__toolbar')}.getBoundingClientRect().bottom &&
          bounds.bottom < ${q(detail)}.getBoundingClientRect().bottom - 16
      })()`)
      await paint()
      assert.ok(await evaluate(`Boolean(${q(records + ' strong')})`))
      const refresh = '.goal-work-area__records .goal-work-area__refresh button'
      assert.equal(await evaluate(`(() => {
        const button = ${q(refresh)}
        if (!button) return false
        const bounds = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2))
      })()`), false, 'A collapsed history does not expose refresh')
      await take(width + '-' + theme + '-execution-history', width)
      await click(q(records))
    }
    await click(q(reader + ' > summary'))
    await waitFor('Boolean(' + q(reader + ' .goal-request-reader__document') + ')')
    // Position the real original work item exactly as a reader scrolling down to it would.
    await evaluate(q(work) + '.scrollIntoView({ block: "start" })')
    await paint()
    const headings = await evaluate(q(reader + ' .goal-request-reader__document') + '.querySelectorAll("h1,h2,h3").length')
    assert.ok(headings > 0, 'The saved Markdown request has rendered document headings')
    await take(width + '-' + theme + '-original-request', width)
    await click(q(reader + ' [data-option="source"]'))
    assert.equal(await evaluate(q(reader + ' pre') + '.textContent'), original.prompt, 'Source preserves every character of the original request')
    await click(q(reader + ' [data-option="execution"]'))
    assert.ok(await evaluate(q(reader + ' .goal-request-reader__details') + '.textContent.includes(' + JSON.stringify(original.operationId) + ')'))
    await evaluate(q(work) + '.scrollIntoView({ block: "start" })')
    await take(width + '-' + theme + '-execution-details', width)
    await back()
    result.observations.push({ width, theme, visibleCount: visible.length, attentionCount: filtered.length, stage, headings })
  }
}
