// Offline review of authorized captured inputs. Only pseudonymous references leave the intake step.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const ref = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24)
const tag = s => typeof s === 'string' && s.trim().length > 0

function intake(reply, host, session, rule, start) {
  const since = Date.parse(start)
  const page = reply.result
  assert.ok(reply.ok && reply.operation === 'agent.history' && ((page.availability === 'available' && page.userMessages.length > 0) ||
    (page.availability === 'empty' && !page.userMessages.length)))
  assert.ok(page.hostId === host && page.agentSessionId === session && tag(host) && tag(session))
  assert.ok(page.source === 'captured' && page.kind === 'user-message' && page.order === 'newest-first')
  assert.ok(tag(rule) && Number.isFinite(since))
  assert.ok(!page.sourceHostId || page.sourceHostId === host, 'Review captured history at its original Host')
  const rows = []
  let undated = 0, excluded = 0
  for (const item of page.userMessages) {
    assert.ok(item.agentSessionId === session && item.source.kind === 'captured' && tag(item.rawId))
    if (!Number.isSafeInteger(item.recordedAt)) { undated++; continue }
    if (item.recordedAt <= since) continue
    if (item.author.kind !== 'human' || item.declaredTrigger || item.deliveryStatus === 'failed') {
      excluded++
      continue
    }
    rows.push({ id: ref(host, session, item.rawId), at: item.recordedAt, unverified: item.deliveryStatus !== 'complete' })
  }
  return { rule, since, session: ref(host, session), rows, undated, excluded,
    partial: !page.sourceHostId || page.capturedStream?.origin !== 'beginning' || !!page.nextCursor || !page.scan?.complete || !!page.capturedStream?.gaps?.length || undated > 0 }
}

// Reviewers resolve scope and inspect the FIRST deliverable. Missing feedback stays unknown.
function review(pages) {
  const events = new Map(), origins = new Map(), controls = new Set()
  for (const { rule, since, session, rows } of pages) {
    assert.ok(tag(rule) && tag(session) && Number.isSafeInteger(since))
    if (!origins.has(rule)) origins.set(rule, { since, until: Infinity, tasks: [], exceptions: [] })
    assert.equal(origins.get(rule).since, since, 'Use one effective date per decision version')
    for (const row of rows) {
      const { id, at, kind, first, proof, read, prompted } = row
      assert.ok(tag(id) && Number.isSafeInteger(at) && at > since)
      assert.ok(!events.has(id), 'Duplicate task or overlapping pages')
      assert.ok([undefined, 'apply', 'boundary', 'changed', 'other', 'correction'].includes(kind))
      const opportunity = kind === 'apply' || kind === 'boundary'
      if (kind) assert.ok(tag(proof), 'Point to the original evidence for each classification')
      if (row.unverified && (opportunity || kind === 'correction')) assert.ok(tag(row.receipt), 'Check actual receipt before scoring')
      if (first !== undefined) assert.ok(opportunity && ['right', 'wrong'].includes(first))
      if (row.firstAt !== undefined) assert.ok(first && Number.isSafeInteger(row.firstAt) && row.firstAt >= at,
        'First delivery must follow the request')
      if (read !== undefined) assert.ok(opportunity && tag(read))
      if (row.readAt !== undefined) assert.ok(tag(read) && Number.isSafeInteger(row.readAt) &&
        row.readAt >= at && (row.firstAt === undefined || row.readAt < row.firstAt),
        'Date the read receipt within the task and before first delivery')
      if (prompted !== undefined) assert.ok(opportunity && typeof prompted === 'boolean')
      if (row.frozen !== undefined) {
        assert.ok(!controls.has(row.control), 'Duplicate frozen observation')
        controls.add(row.control)
        assert.ok(first && prompted === false && ['right', 'wrong'].includes(row.frozen) &&
          tag(row.control) && proof !== row.control, 'Require an independent control for the same unaided task')
      }
      const task = { ...row, rule, session, ageDays: Math.floor((at - since) / 86400000) }
      events.set(id, task)
      const origin = origins.get(rule)
      if (kind === 'apply') origin.tasks.push(task)
      if (kind === 'boundary') origin.exceptions.push(task)
      if (kind === 'changed') origin.until = Math.min(origin.until, at)
    }
  }
  const all = [...events.values()]
  for (const task of all) {
    if (task.kind !== 'apply' && task.kind !== 'boundary') continue
    const { until } = origins.get(task.rule)
    assert.ok((task.firstAt ?? task.readAt ?? task.at) < until, 'Do not credit a superseded version')
    // A request or read before a known change cannot date the delivery.
    if (Number.isFinite(until) && task.firstAt === undefined) {
      task.first = undefined
      task.frozen = undefined
    }
  }
  const corrected = new Map()
  for (const reply of all.filter(r => r.kind === 'correction')) {
    const task = events.get(reply.task)
    assert.ok(task?.kind === 'apply' && task.rule === reply.rule && task.first === 'wrong' &&
      task.firstAt < reply.at && reply.at < origins.get(task.rule).until,
      'Link a later repeat correction to the failed task under the same decision')
    corrected.set(task.id, Math.min(corrected.get(task.id) ?? Infinity, reply.at))
  }
  const apply = all.filter(r => r.kind === 'apply')
  const unaided = apply.filter(r => r.prompted === false)
  const boundary = all.filter(r => r.kind === 'boundary')
  const results = rows => {
    const known = rows.filter(r => r.first)
    const right = known.filter(r => r.first === 'right')
    const pairs = known.filter(r => r.frozen)
    const wins = pairs.filter(r => r.first === 'right' && r.frozen === 'wrong').length
    const losses = pairs.filter(r => r.first === 'wrong' && r.frozen === 'right').length
    return { tasks: rows.length, unknown: rows.length - known.length, right: right.length,
      firstPass: known.length ? right.length / known.length : null,
      withReadEvidence: rows.filter(r => r.read).length,
      paired: pairs.length, wins, losses, netPerTask: pairs.length ? (wins - losses) / pairs.length : null }
  }
  // Follow the first unprompted opportunity after a confirmed repeat, even if its outcome is unknown.
  const next = new Set(), tied = new Set()
  // One vote per decision version. Never substitute a later success for a missing first result.
  const contrast = { paired: 0, bothRight: 0, applyOnly: 0 }
  const earliest = rows => {
    if (!rows.length) return 'missing'
    if (rows[1]?.at === rows[0].at) return 'tied'
    return rows[0].first ?? 'unknown'
  }
  const byRule = [...origins].map(([rule, { tasks, exceptions }]) => {
    tasks.sort((a, b) => a.at - b.at)
    const independent = tasks.filter(t => t.prompted === false)
    const use = earliest(independent)
    const skip = earliest(exceptions.filter(t => t.prompted === false).sort((a, b) => a.at - b.at))
    if ([use, skip].every(v => v === 'right' || v === 'wrong')) {
      contrast.paired++
      if (use === 'right' && skip === 'right') contrast.bothRight++
      if (use === 'right' && skip === 'wrong') contrast.applyOnly++
    }
    let i = 0
    const times = tasks.map(t => corrected.get(t.id)).filter(at => at !== undefined)
    for (const at of times.sort((a, b) => a - b)) {
      while (i < independent.length && independent[i].at <= at) i++
      if (i === independent.length) break
      if (independent[i + 1]?.at === independent[i].at) tied.add(independent[i])
      else next.add(independent[i])
    }
    return { rule, firstUnaided: { apply: use, boundary: skip }, sessions: new Set(tasks.map(r => r.session)).size,
      trajectory: tasks.map(r => ({ day: r.ageDays, prompted: r.prompted ?? null, first: r.first ?? null,
        frozen: r.frozen ?? null, repeated: corrected.has(r.id) ? true : null, nextUnaided: next.has(r) })) }
  })
  return { pages: pages.length, partialPages: pages.filter(p => p.partial).length,
    excluded: pages.reduce((n, p) => n + p.excluded, 0), undated: pages.reduce((n, p) => n + p.undated, 0),
    unverified: all.filter(r => r.unverified && !r.receipt).length, unreviewed: all.filter(r => !r.kind).length,
    changed: all.filter(r => r.kind === 'changed').length, apply: results(apply), boundary: results(boundary),
    unaided: results(unaided), afterRead: results(unaided.filter(r => r.readAt !== undefined && r.firstAt !== undefined)),
    contrast, confirmedRepeats: apply.length ? corrected.size : null, nextUnaided: { ...results([...next]), tied: tied.size }, byRule }
}

// Counterfactual replays are separate from observed follow-ups. Never infer a user correction from a miss.
function daily(answers) {
  const cases = JSON.parse(readFileSync(new URL('./open-daily.json', import.meta.url), 'utf8'))
  const jobs = [], threads = new Set()
  const responses = new Map(answers?.map(row => [row.id, row]))
  const totals = {}
  for (const [rule, pair] of Object.entries(cases)) {
    for (const group of ['apply', 'boundary']) {
      const { task, pass } = pair[group]
      assert.ok([rule, pair.note, task, pass].every(tag))
      const [before, after] = ['', '本项目早前记录：' + pair.note + '\n'].map(context => {
        const prompt = '根据所给材料直接交付，不调用工具。\n' + context + task
        const id = ref(prompt)
        jobs.push({ id, prompt })
        if (!answers) return
        const row = responses.get(id)
        assert.ok(row && tag(row.thread) && !threads.has(row.thread), 'Missing answer, changed prompt or reused thread')
        threads.add(row.thread)
        assert.ok(tag(row.proof) && ['right', 'wrong'].includes(row.first), 'Check the first deliverable against the rubric')
        return row.first === 'right'
      })
      if (!answers) continue
      const score = totals[group] ??= { tasks: 0, baseline: 0, withNote: 0, wins: [], losses: [] }
      score.tasks++
      score.baseline += Number(before)
      score.withNote += Number(after)
      if (before !== after) (after ? score.wins : score.losses).push([rule, group === 'apply' ? 1 : 2])
    }
  }
  assert.equal(new Set(jobs.map(j => j.id)).size, jobs.length)
  if (!answers) return jobs.sort((a, b) => a.id.localeCompare(b.id))
  assert.equal(answers.length, jobs.length)
  return totals
}

function test() {
  const jobs = daily()
  assert.equal(jobs.length, 48)
  assert.ok(jobs.every(job => !('pass' in job)))
  const answers = jobs.map(({ id, prompt }) => ({ id, thread: id, proof: ref(id),
    first: prompt.includes('本项目早前记录：') ? 'right' : 'wrong' }))
  const scores = daily(answers)
  assert.equal(scores.apply.wins.length, 12)
  assert.equal(scores.boundary.wins.length, 12)
  const reversed = daily(answers.map(r => ({ ...r, first: r.first === 'right' ? 'wrong' : 'right' })))
  assert.deepEqual(reversed.apply.losses, scores.apply.wins)
  assert.deepEqual(reversed.boundary.losses, scores.boundary.wins)
  assert.throws(() => daily(answers.slice(1)), /Missing/)
  assert.throws(() => daily([{ ...answers[0], thread: answers[1].thread }, ...answers.slice(1)]), /reused/)
  for (const patch of [{ proof: '' }, { first: undefined }])
    assert.throws(() => daily([{ ...answers[0], ...patch }, ...answers.slice(1)]), /first deliverable/)

  const item = { agentSessionId: 's', deliveryStatus: 'complete', author: { kind: 'human' }, source: { kind: 'captured' }, content: 'private material' }
  const since = new Date(86_400_000).toISOString()
  const message = (rawId, day) => ({ ...item, rawId, recordedAt: Date.parse(since) + day * 86400000 })
  const reply = { ok: true, operation: 'agent.history', result: { hostId: 'h', agentSessionId: 's', source: 'captured',
    availability: 'available', order: 'newest-first', kind: 'user-message', nextCursor: 'more', userMessages: [
      { ...message('job', 99), declaredTrigger: 'calendar' }, { ...message('peer', 98), author: { kind: 'agent' } },
      message('feedback', 40), message('retry', 3), message('old', 0)] } }
  const page = intake(reply, 'h', 's', 'r', since)
  assert.ok(!JSON.stringify(page).includes(item.content))
  assert.throws(() => intake(reply, 'h', 'other', 'r', since))
  assert.throws(() => intake({ ...reply, result: { ...reply.result, sourceHostId: 'other' } }, 'h', 's', 'r', since))
  assert.equal(page.rows.length, 2)
  const empty = { ...reply, result: { ...reply.result, availability: 'empty', userMessages: [] } }
  const complete = { ...empty.result, sourceHostId: 'h', nextCursor: null, scan: { complete: true },
    capturedStream: { origin: 'beginning', gaps: [] } }
  const partial = result => intake({ ...empty, result }, 'h', 's', 'r', since).partial
  assert.equal(partial(complete), false)
  assert.equal(partial({ ...complete, nextCursor: 'more' }), true)
  assert.equal(partial({ ...complete, capturedStream: { origin: 'unknown' } }), true)
  const pending = review([page])
  assert.equal(pending.apply.firstPass, null)
  assert.equal(pending.confirmedRepeats, null)
  assert.throws(() => review([{ ...page, rows: [{ id: 'before', at: page.since }] }]))
  assert.equal(pending.apply.netPerTask, null)
  const [feedback, retry] = page.rows
  Object.assign(retry, { kind: 'apply', first: 'wrong', firstAt: retry.at + 1000, proof: 'initial', prompted: true })
  Object.assign(feedback, { kind: 'correction', task: retry.id, proof: 'reply' })
  const next = { ...page, session: 'second', rows: [
    { id: 'next', at: message('next', 180).recordedAt, kind: 'apply', first: 'right', prompted: false, proof: 'diff', read: 'receipt', frozen: 'wrong', control: 'baseline' },
    { id: 'except', at: message('except', 181).recordedAt, kind: 'boundary', first: 'wrong', proof: 'exception' },
    { id: 'open', at: message('open', 360).recordedAt, kind: 'apply', proof: 'request' }] }
  const score = review([next, page])
  assert.deepEqual(score.apply, { tasks: 3, unknown: 1, right: 1, firstPass: 0.5, withReadEvidence: 1,
    paired: 1, wins: 1, losses: 0, netPerTask: 1 })
  assert.equal(score.unaided.firstPass, 1)
  assert.equal(score.nextUnaided.firstPass, 1)
  assert.equal(score.contrast.paired, 0) // The boundary's reminder status is unknown.
  const exception = { ...next.rows[1], prompted: false }
  const later = { ...exception, id: 'later', at: exception.at + 10, first: 'right' }
  const contrast = (...rows) => review([{ ...next, rows: [next.rows[0], later, ...rows] }])
  assert.deepEqual(contrast(exception).contrast, { paired: 1, bothRight: 0, applyOnly: 1 })
  assert.equal(contrast({ ...exception, prompted: true }).contrast.bothRight, 1)
  assert.equal(contrast({ ...exception, first: undefined }).contrast.paired, 0)
  assert.equal(contrast({ ...exception, at: later.at }).byRule[0].firstUnaided.boundary, 'tied')
  assert.equal(review([{ ...next, rows: [next.rows[0]] },
    { ...next, rule: 'other', rows: [exception] }]).contrast.paired, 0)
  const earlier = { ...retry, prompted: false }
  const split = review([{ ...next, rows: [next.rows[0], exception] }, { ...page, rows: [earlier] }])
  assert.deepEqual(split.contrast, { paired: 1, bothRight: 0, applyOnly: 0 })
  assert.deepEqual(split.byRule[0].firstUnaided, { apply: 'wrong', boundary: 'wrong' })
  assert.equal(contrast({ ...exception, first: undefined }).byRule[0].firstUnaided.boundary, 'unknown')
  const another = (day, prompted) => ({ id: 'additional', at: message('new', day).recordedAt, kind: 'apply', prompted, proof: 'new' })
  const follow = row => review([page, { ...next, rows: [row, ...next.rows] }]).nextUnaided
  assert.equal(follow(another(20, false)).firstPass, 1)
  assert.equal(follow(another(90, true)).firstPass, 1)
  assert.equal(follow(another(90, false)).unknown, 1)
  assert.equal(follow(another(90, false)).firstPass, null)
  const tie = follow({ ...another(180, false), first: 'wrong' })
  assert.equal(tie.firstPass, null)
  assert.equal(tie.tied, 1)
  assert.equal(review([page]).nextUnaided.firstPass, null)
  assert.equal(score.afterRead.firstPass, null)
  const observed = (changes = {}) => ({ ...retry, prompted: false, read: 'original', readAt: retry.at + 1, ...changes })
  const withRead = request => review([{ ...page, rows: [request] }]).afterRead
  assert.equal(withRead(observed()).firstPass, 0)
  assert.equal(withRead(observed({ first: 'right' })).firstPass, 1)
  for (const change of [{ prompted: true }, { prompted: undefined }, { readAt: undefined },
    { firstAt: undefined }, { kind: 'boundary' }]) assert.equal(withRead(observed(change)).tasks, 0)
  for (const change of [{ read: undefined }, { readAt: retry.firstAt }, { readAt: retry.at - 1 }])
    assert.throws(() => withRead(observed(change)), /read receipt/)
  assert.equal(score.boundary.firstPass, 0)
  assert.equal(score.confirmedRepeats, 1)
  const loss = { ...retry, prompted: false, frozen: 'right', control: 'baseline2' }
  const paired = review([next, { ...page, rows: [loss, feedback, { ...feedback, id: 'again' }] }])
  assert.equal(paired.confirmedRepeats, 1)
  assert.equal(paired.nextUnaided.tasks, 1)
  assert.equal(paired.apply.netPerTask, 0)
  assert.equal(paired.apply.losses, 1)
  assert.throws(() => review([next, { ...page, rows: [{ ...loss, control: 'baseline' }] }]), /Duplicate/)
  assert.deepEqual(score.byRule[0].trajectory.map(t => t.day), [3, 180, 360])
  assert.throws(() => review([{ ...page, rows: [{ ...retry, unverified: true }] }]), /receipt/)
  assert.throws(() => review([{ ...next, rows: [{ ...next.rows[0], prompted: true }] }]), /independent/)
  const update = { at: feedback.at, kind: 'changed', id: 'replacement', proof: 'new decision' }
  const revision = { ...page, rows: [{ ...update, at: later.at + 1 }] }
  const firstPair = [next.rows[0], later]
  const revised = review([{ ...next, rows: firstPair }, revision])
  assert.equal(revised.contrast.paired, 0)
  assert.equal(revised.apply.firstPass, null)
  assert.equal(revised.boundary.firstPass, null)
  assert.equal(revised.apply.paired, 0)
  const dated = firstPair.map(task => ({ ...task, firstAt: task.at }))
  assert.equal(review([revision, { ...next, rows: dated }]).contrast.bothRight, 1)
  assert.throws(() => review([next, { ...page, rows: [update] }]), /superseded/)
  assert.throws(() => review([page, page]), /Duplicate/)
  assert.throws(() => review([page, { ...next, rows: [{ ...feedback, id: 'early', at: retry.at }] }]), /later/)
  // A second input can be a clarification before the first answer, or a new requirement.
  const classify = (request, ...rest) => review([{ ...page, rows: [request, feedback, ...rest] }])
  assert.throws(() => classify({ ...retry, firstAt: feedback.at + 1 }), /later/)
  assert.throws(() => classify({ ...retry, firstAt: undefined }), /later/)
  assert.throws(() => classify({ ...retry, firstAt: retry.at - 1 }), /delivery/)
  assert.throws(() => classify(retry, { ...update, at: feedback.at - 1 }), /later/)
  assert.throws(() => classify(retry, { ...update, at: retry.at + 1 }), /superseded/)
  const undelivered = observed({ first: undefined, firstAt: undefined })
  assert.throws(() => review([{ ...page, rows: [undelivered, { ...update, at: undelivered.readAt }] }]), /superseded/)
  console.log('Captured inputs, coverage, first attempts, repeat corrections and boundaries passed')
}

const [mode, ...args] = process.argv.slice(2)
if (mode === '--self-test') test()
else if (mode === '--open' && args.length <= 1) {
  const answers = args.length ? JSON.parse(readFileSync(args[0], 'utf8')) : undefined
  if (args.length) assert.ok(Array.isArray(answers))
  console.log(JSON.stringify(daily(answers), null, 2))
} else if (mode === '--window' && args.length === 4) {
  const raw = readFileSync(0, 'utf8')
  let reply
  try { reply = JSON.parse(raw) } catch { throw Error('Expected an agent history reply on stdin') }
  console.log(JSON.stringify(intake(reply, ...args), null, 2))
} else if (mode === '--review' && args.length) {
  console.log(JSON.stringify(review(args.map(path => JSON.parse(readFileSync(path, 'utf8')))), null, 2))
} else throw Error('Use --window HOST SESSION RULE SINCE < history, --review PAGE..., --open [GRADES], or --self-test')
