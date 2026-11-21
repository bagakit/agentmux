const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')

const stopForkScenarios = Object.freeze([
  'production-card-source-identities', 'independent-confirmed-stops',
  'actual-cycle-ordered-output', 'reduced-hidden-offscreen-pause',
  'native-browser-related-consumer-scale', 'stop-unknown-read-only-inspection',
  'fork-real-original-controller', 'partial-result-inspection-without-create',
  'persistent-original-operation-references'
])
const stopForkRestartScenarios = Object.freeze([
  'second-real-process-no-reseed', 'restored-unknown-checks-without-replay'
])
exports.assertStopForkScenarios = function (scenarios, mode) {
  assert.ok(mode === 'first' || mode === 'second', 'The Stop/Fork scenario collection belongs to an exact process mode')
  assert.deepEqual([...scenarios].sort(), [...(mode === 'first' ? stopForkScenarios : stopForkRestartScenarios)].sort(),
    'The complete actual Stop/Fork scenario set must execute exactly once')
}

exports.assertMotionScenarios = function (scenarios) {
  assert.deepEqual([...scenarios].sort(), [...stopForkScenarios.filter(name => !['persistent-original-operation-references', 'partial-result-inspection-without-create'].includes(name)), 'native-short-status-reading', 'finite-success-open-reader'].sort(),
    'The bounded local-motion scenario set must execute exactly once')
}

/** Invocation counts compare matched original work, independently of elapsed browser cost. */
exports.assertProjectionWorkPairs = function (samples, relatedBefore, relatedAfter) {
  assert.ok(Number.isInteger(relatedBefore) && relatedBefore >= 0 && Number.isInteger(relatedAfter) && relatedAfter > relatedBefore,
    'Related original operations must exercise the actual projection counter')
  assert.equal(samples.length, 6, 'Three nonempty original 0/384 work pairs are required')
  const group = count => samples.filter(sample => sample.unrelated === count)
  for (const count of [0, 384]) assert.deepEqual(group(count).map(sample => sample.sample).sort(), [0, 1, 2])
  return { metric: 'projection invocations per matched original input and output workload', relatedBefore, relatedAfter,
    pairs: group(0).map(small => {
      const large = group(384).find(candidate => candidate.sample === small.sample)
      for (const sample of [small, large]) {
        assert.ok(Number.isInteger(sample.projectionReads) && sample.projectionReads >= 0)
        assert.ok(Number.isFinite(sample.durationMs) && sample.durationMs > 0)
        assert.equal(sample.response.after - sample.response.before, 1, 'Each pair sends one original native input')
        assert.ok(Number.isInteger(sample.streamLines) && sample.streamLines > 0, 'Original concurrent output must be nonempty')
        assert.ok(Number.isInteger(sample.outputByteDelta) && sample.outputByteDelta > 0, 'Original output bytes must be nonempty')
        assert.ok(sample.outputSource?.kind === 'agent' && sample.outputSource.hostId && sample.outputSource.agentSessionId && sample.outputSource.run?.runId,
          'Each work sample keeps a nonempty original output control')
      }
      assert.equal(large.streamLines, small.streamLines, 'Each pair exposes the same original ordered output workload')
      assert.equal(large.outputByteDelta, small.outputByteDelta, 'Each pair exposes the same original output byte workload')
      assert.deepEqual(large.outputSource, small.outputSource, 'Each pair keeps its exact original output source')
      assert.ok(large.projectionReads <= small.projectionReads,
        'Unrelated retained membership does not add projection invocations for matched original work')
      return { sample: small.sample, inputCount: 1, streamLines: small.streamLines, outputByteDelta: small.outputByteDelta, outputSource: small.outputSource,
        baselineReads: small.projectionReads, baselineDurationMs: small.durationMs,
        unrelatedReads: large.projectionReads, unrelatedDurationMs: large.durationMs }
    }) }
}

// Fixture output is declared CRLF ASCII, not a Runtime status protocol.
function controlledOutputTail(output) {
  return typeof output === 'string' && output.endsWith('\r\n') ? output.split('\r\n').at(-2) : undefined
}
function terminalOutputObservation(terminals, regionId, runId, tail) {
  const matches = terminals.filter(terminal => terminal.regionId === regionId && terminal.viewObservation?.runId === runId)
  const lineIndex = matches.length === 1 && typeof tail === 'string' && tail.length > 0 ? matches[0].buffer.lines.indexOf(tail) : -1
  return { regionId, runId, tail, matchingTerminals: matches.length, lineIndex, consumed: lineIndex >= 0 }
}
exports.controlledOutputTail = controlledOutputTail
exports.terminalOutputObservation = terminalOutputObservation

/** UserTiming and X-event timestamps share the trace clock; crossing work edges are clipped. */
exports.traceWorkMeasures = function (events, startName, endName) {
  assert.ok(startName && endName && startName !== endName)
  const mark = name => {
    const matches = events.filter(event => event.name === name && event.cat?.split(',').includes('blink.user_timing'))
    assert.equal(matches.length, 1, 'Each real work boundary has one nonempty unique trace mark')
    assert.ok(Number.isFinite(matches[0].ts) && Number.isInteger(matches[0].pid) && Number.isInteger(matches[0].tid))
    return matches[0]
  }
  const start = mark(startName), end = mark(endName)
  assert.ok(end.ts > start.ts, 'The real work trace window has positive duration')
  assert.equal(end.pid, start.pid)
  assert.equal(end.tid, start.tid)
  const measure = bounds => Object.fromEntries(Object.entries({ style: ['UpdateLayoutTree', 'RecalculateStyles'], layout: ['Layout'], paint: ['Paint'] }).map(([name, kinds]) => {
    const values = events.filter(event => kinds.includes(event.name) && event.ph === 'X')
      .map(event => {
        assert.ok(Number.isFinite(event.ts) && Number.isFinite(event.dur) && event.dur >= 0)
        return bounds ? Math.max(0, Math.min(event.ts + event.dur, bounds.end) - Math.max(event.ts, bounds.start)) : event.dur
      }).filter(duration => duration > 0)
    return [name, { events: values.length, durationMs: values.reduce((sum, duration) => sum + duration, 0) / 1000 }]
  }))
  return { start: { name: startName, ts: start.ts, pid: start.pid, tid: start.tid }, end: { name: endName, ts: end.ts, pid: end.pid, tid: end.tid },
    durationMs: (end.ts - start.ts) / 1000, measures: measure({ start: start.ts, end: end.ts }), wholeTraceMeasures: measure() }
}

/** Native driver for mounted production consumers. It never calls a business controller itself. */
exports.runAgentOperations = async function ({ win, result, evaluate, wait, click, key, size, frame, painted, originalTerminalReady, spatial, evidence, mode, nativeMutant, motionOnly = false, workloadPreflight = false }) {
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  const facts = () => evaluate('takeoverProbe.facts()')
  const operationFacts = () => evaluate('takeoverProbe.operations.facts()')
  const cards = 'document.querySelector("#agent-operation-cards")'
  const sourceCard = index => `${cards}.querySelector('button[data-session-id="'+takeoverProbe.operations.facts().originals[${index}]+'"]')`
  const menuItem = text => `([...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find(node=>node.textContent.trim()===${JSON.stringify(text)}))`
  const feedback = kind => `${cards}.querySelector('.agent-operation-feedback[data-kind="${kind}"]')`
  const detailTrigger = '[data-operation-action=details]'
  const trigger = kind => `${feedback(kind)}.querySelector('${detailTrigger}')`
  const panel = target => `document.getElementById((${target}).getAttribute('aria-controls'))`
  const check = target => `([...(${panel(target)}).querySelectorAll('button')].find(button=>button.textContent.includes('核对原操作')))`
  const reference = (values, kind) => Object.values(values.operations).find(item => item.kind === kind)
  const own = result.agentOperations = { qualification: workloadPreflight ? 'agent-operation-workload-preflight-v1' : motionOnly ? 'agent-operation-local-motion-v1' : 'stop-fork-feedback-v1', scenarios: [], costSamples: [], motion: [],
    nativeBoundary: 'Controlled exact Native launch/stop/ordered-byte/input facts; production card/controller/spatial/persistence consumers. No vendor CLI or real user Session is operated.' }

  async function openCard(index, action) {
    const point = await evaluate(`(()=>{const node=${sourceCard(index)};if(!node)throw Error('Exact original production card is missing');node.scrollIntoView({block:'nearest'});const r=node.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
    for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'right', clickCount: 1 })
    await wait(`Boolean(${menuItem(action)})`, `Actual original card menu offers ${action}`)
    await click(menuItem(action))
  }
  async function beginStop(index) {
    if (index === 1) {
      const location = await evaluate(`takeoverProbe.focus(${index})`)
      const button = `document.querySelector('.pane-group[data-pane-group-id=\"${location.groupId}\"] button[title=\"Stop Run\"]')`
      await wait(`(()=>{const node=${button};return Boolean(node&&node.getBoundingClientRect().width>0)})()`, 'Exact original PaneGroup exposes its real Stop Run button')
      await click(button)
    } else await openCard(index, 'Stop Agent')
    const confirm = `document.querySelector('[role="dialog"] [data-confirm-label="Stop Agent"]')`
    await wait(`Boolean(${confirm})`); await click(confirm)
    await wait('!document.querySelector("[role=dialog]")', 'Confirmed Stop immediately releases its modal')
    const state = await operationFacts(), sourceId = state.originals[index]
    const operation = Object.values(state.operations).find(item => item.kind === 'stop' && item.subject.agentSessionId === sourceId)
    assert.ok(operation, 'Actual Stop controller retained its exact original operation')
    await wait(`takeoverProbe.operations.facts().pending.some(item=>item.operationId===${JSON.stringify(operation.operationId)})`)
    await evaluate('takeoverProbe.focus(0)')
    return operation
  }
  async function beginFork() {
    await evaluate('takeoverProbe.focus(0);takeoverProbe.operations.creation("hold")')
    result.stage = 'agent-operation-fork-pointer'
    await openCard(0, 'Fork current conversation…')
    const destination = 'document.querySelector("[data-current-fork-review] [data-destination=right]")'
    await wait(`Boolean(${destination})`)
    // Expanding the real review resizes and collision-shifts its Radix menu.
    // Let its positioning paint before dispatching coordinates to the button.
    await painted()
    own.forkNativePointer = await evaluate(`(()=>{
      const button=${destination}, rect=button.getBoundingClientRect(), host=button.closest('[popover]');
      const events=[], controller=new AbortController();
      const describe=node=>node?.nodeType===1?{tag:node.tagName,role:node.getAttribute('role'),destination:node.closest('[data-destination]')?.getAttribute('data-destination'),className:typeof node.className==='string'?node.className:null}:null;
      for(const type of ['pointerdown','pointerup','click','focusin','focusout','beforetoggle','toggle'])document.addEventListener(type,event=>events.push({type,at:performance.now(),target:describe(event.target),trusted:event.isTrusted,oldState:event.oldState,newState:event.newState,hostShown:host?.matches(':popover-open'),active:describe(document.activeElement)}),{capture:true,signal:controller.signal});
      window.__forkPointerObservation={events,controller};
      return {rect:rect.toJSON(),hit:describe(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)),hostShown:host?.matches(':popover-open')};
    })()`)
    await click(destination)
    await painted()
    own.forkNativePointer.after = await evaluate(`(()=>{const probe=window.__forkPointerObservation;probe.controller.abort();return {events:probe.events,submitted:Object.values(takeoverProbe.operations.facts().operations).some(item=>item.kind==='fork')}})()`)
    assert.equal(own.forkNativePointer.after.submitted, true, 'Trusted native Fork activation reaches its original operation controller')
    const pointerEvents = own.forkNativePointer.after.events
    const down = pointerEvents.findIndex(event => event.type === 'pointerdown' && event.trusted && event.target?.destination === 'right')
    const activation = pointerEvents.findIndex(event => event.type === 'click' && event.trusted && event.target?.destination === 'right')
    assert.ok(down >= 0 && activation > down, 'Original Fork destination receives the real trusted pointer activation')
    assert.ok(!pointerEvents.slice(down, activation).some(event => event.type === 'beforetoggle' && event.newState === 'closed'), 'Opening its tooltip preserves the shown host through the native pointer sequence')
    await wait('!document.querySelector("[data-current-fork-review]") && !document.querySelector(".focus-context-menu[role=menu]")', 'Submitted fork releases the original menu')
    await wait(`takeoverProbe.operations.facts().pending.some(item=>item.kind==='creation')`)
    const state = await operationFacts(), operation = reference(state, 'fork')
    assert.ok(operation && operation.phase === 'pending', 'Real Fork controller retained its original request')
    assert.equal(operation.subject.agentSessionId, state.originals[0])
    return operation
  }
  async function motionSample(label) {
    const sample = await evaluate(`(()=>{const cards=${cards};return {sampledAt:performance.now(),
      rows:[...cards.querySelectorAll('.agent-operation-feedback')].map(node=>({kind:node.dataset.kind,phase:node.dataset.phase,active:node.dataset.motionActive,
        label:node.querySelector('[data-operation-action=details]')?.textContent,rect:node.getBoundingClientRect().toJSON(),
        animations:node.getAnimations({subtree:true}).map(animation=>({name:animation.animationName,currentTime:animation.currentTime,playState:animation.playState,duration:animation.effect.getTiming().duration,
          timing:animation.effect.getComputedTiming().progress,target:animation.effect.target?.className})),
        carriers:[...node.querySelectorAll('.agent-operation-feedback__label > [role="status"]')].map(target=>{const style=getComputedStyle(target,'::after'),item=target.closest('.agent-operation-feedback__item');return {
          operationId:item.dataset.operationId,phase:item.dataset.phase,text:target.textContent,color:getComputedStyle(target).color,
          rect:target.getBoundingClientRect().toJSON(),content:style.content,position:style.backgroundPosition,display:style.display,backgroundClip:style.backgroundClip,
          animationName:style.animationName,durationMs:parseFloat(style.animationDuration)*(style.animationDuration.endsWith('ms')?1:1000),playState:style.animationPlayState,
          animations:target.getAnimations({subtree:true}).filter(animation=>animation.animationName==='agent-operation-shine').map(animation=>({name:animation.animationName,playState:animation.playState,duration:animation.effect.getTiming().duration,currentTime:animation.currentTime}))}})}))}})()`)
    own.motion.push({ label, ...sample }); return sample
  }
  async function pausedWork(label) {
    const before = await motionSample(label + '-before')
    await delay(120)
    const after = await motionSample(label + '-after')
    const running = sample => sample.rows.flatMap(row => row.animations).filter(animation => animation.name === 'agent-operation-shine' && animation.playState === 'running')
    const moving = before.rows.some((row, index) => row.carriers.some((carrier, slot) => carrier.display !== 'none' && carrier.position !== after.rows[index]?.carriers[slot]?.position))
    const observation = { label, beforeRunning: running(before).length, afterRunning: running(after).length, moving, before, after }
    own.isolationObservations ??= []; own.isolationObservations.push(observation)
    result.stage = 'agent-operation-visibility-work'
    assert.equal(observation.beforeRunning + observation.afterRunning, 0, 'Actual ' + label + ' operation statuses do zero running animation work')
    assert.equal(moving, false, 'Actual ' + label + ' operation status light positions stay fixed')
    return observation
  }
  async function inputAndScroll(label) {
    const before = await operationFacts()
    const start = await evaluate('performance.now()')
    const textarea = 'document.querySelector(".workbench-region:not([hidden]) .xterm-helper-textarea") || document.querySelector(".xterm-helper-textarea")'
    await evaluate(`(${textarea})?.focus()`)
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'char', text: 'p', key: 'p', code: 'KeyP', windowsVirtualKeyCode: 80 })
    await wait(`takeoverProbe.operations.facts().inputs.length>${before.inputs.length}`, 'Actual xterm keyboard reaches the controlled original Native input port')
    const after = await operationFacts(), inputMs = await evaluate(`performance.now()-${start}`)
    assert.deepEqual(after.inputs.at(-1).control, before.sourceControls[0], 'Input kept the original exact healthy source control')
    const termBefore = await evaluate('takeoverProbe.terminalFacts().terminals.find(term=>term.regionId===' + JSON.stringify(initial.origins[0].regionId) + '&&term.viewObservation?.runId===' + JSON.stringify(before.sourceControls[0].run.runId) + '&&term.viewObservation.liveReady)')
    assert.ok(termBefore, 'Actual live xterm is present during operation feedback')
    const rect = termBefore.element
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: rect.x + Math.min(rect.width / 2, 100), y: rect.y + Math.min(rect.height / 2, 100), deltaY: -240, deltaX: 0 })
    await delay(80)
    const termAfter = await evaluate('takeoverProbe.terminalFacts().terminals.find(term=>term.regionId===' + JSON.stringify(termBefore.regionId) + ')')
    assert.ok(termAfter.buffer.viewportY < termBefore.buffer.viewportY, 'Native mouse wheel scrolls the original live xterm history while cards animate')
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: rect.x + Math.min(rect.width / 2, 100), y: rect.y + Math.min(rect.height / 2, 100), deltaY: 10000, deltaX: 0 })
    return { label, inputMs, regionId: termBefore.regionId, runId: termBefore.viewObservation.runId, before: before.inputs.length, after: after.inputs.length,
      viewportBefore: termBefore.buffer.viewportY, viewportAfter: termAfter.buffer.viewportY }
  }
  async function consumedTail(regionId, runId) {
    const tail = await evaluate(`(${controlledOutputTail.toString()})(takeoverProbe.operations.state().output[takeoverProbe.operations.facts().originals[0]])`)
    assert.ok(typeof tail === 'string' && tail.length > 0, 'The original fixture emitted a nonempty complete tail line')
    const observation = `(${terminalOutputObservation.toString()})(takeoverProbe.terminalFacts().terminals,${JSON.stringify(regionId)},${JSON.stringify(runId)},${JSON.stringify(tail)})`
    await wait(`${observation}.consumed`, 'The exact original Region/Run xterm actually consumed the last emitted fixture line')
    return evaluate(observation)
  }
  async function browserCost(unrelated, sample) {
    await evaluate('takeoverProbe.operations.stream(false)')
    const source = (await operationFacts()).sourceControls[0], regionId = initial.origins[0].regionId
    const previousConsumption = await consumedTail(regionId, source.run.runId)
    await evaluate(`takeoverProbe.operations.unrelated(${unrelated})`); await painted()
    const events = []
    let completed
    const end = new Promise(resolve => { completed = resolve })
    const listener = (_event, method, params) => {
      if (method === 'Tracing.dataCollected') events.push(...params.value)
      if (method === 'Tracing.tracingComplete') completed()
    }
    win.webContents.debugger.on('message', listener)
    await win.webContents.debugger.sendCommand('Tracing.start', { categories: 'devtools.timeline,blink.user_timing', transferMode: 'ReportEvents' })
    const startName = `operation-work-start-${unrelated}-${sample}`, endName = `operation-work-end-${unrelated}-${sample}`
    const begin = await evaluate(`(()=>{const at=performance.mark(${JSON.stringify(startName)}).startTime,before=takeoverProbe.operations.facts();takeoverProbe.operations.stream(true,5);return {at,before}})()`)
    const response = await inputAndScroll(`scale-${unrelated}-${sample}`)
    const before = begin.before
    assert.equal(response.regionId, regionId)
    assert.equal(response.runId, source.run.runId)
    await wait(`takeoverProbe.operations.facts().counters.streamLines===${before.counters.streamLines + 5}&&!takeoverProbe.operations.facts().streaming`,
      'The original producer completes exactly five real output events within this trace')
    const consumption = await consumedTail(regionId, source.run.runId)
    assert.notEqual(consumption.tail, previousConsumption.tail, 'This cohort consumes its unique new final sequence, not the previous batch')
    await painted()
    const finish = await evaluate(`(()=>{const after=takeoverProbe.operations.facts(),at=performance.mark(${JSON.stringify(endName)}).startTime;return {at,after}})()`)
    const exportStartedAt = Date.now()
    await win.webContents.debugger.sendCommand('Tracing.end'); await end
    const traceExportMs = Date.now() - exportStartedAt
    win.webContents.debugger.removeListener('message', listener)
    const work = exports.traceWorkMeasures(events, startName, endName), after = finish.after
    const traceFile = `cost-trace-${sample}-${unrelated}.json`
    const traceBytes = JSON.stringify({ traceEvents: events })
    await fs.writeFile(path.join(evidence, traceFile), traceBytes)
    const observed = { unrelated, sample, durationMs: work.durationMs, rendererDurationMs: finish.at - begin.at,
      measures: work.measures, wholeTraceMeasures: work.wholeTraceMeasures, workWindow: { start: work.start, end: work.end }, traceExportMs, traceFile,
      traceSha256: createHash('sha256').update(traceBytes).digest('hex'), response, previousConsumption, consumption,
      projectionReads: after.counters.projection - before.counters.projection,
      cardMutations: after.counters.cardMutations - before.counters.cardMutations,
      streamLines: after.counters.streamLines - before.counters.streamLines,
      outputByteDelta: after.outputBytes[before.originals[0]] - before.outputBytes[before.originals[0]],
      outputSource: before.sourceControls[0], traceEvents: events.length }
    assert.equal(observed.streamLines, 5, 'The real output producer and sampled counter share one finite work boundary')
    assert.ok(events.length > 0 && observed.streamLines > 0, 'Native browser cost sample and concurrent ordered output are nonempty')
    own.costSamples.push(observed)
    return observed
  }

  async function measuredCost() {
    assert.ok((await operationFacts()).counters.projection > initialOperationFacts.counters.projection,
      'Related original Stops exercise the real projection before unrelated work samples')
    for (let sample = 0; sample < 3; sample++) for (const unrelated of [0, 384]) await browserCost(unrelated, sample)
    await evaluate('takeoverProbe.operations.unrelated(0)')
    const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
    const group = count => own.costSamples.filter(sample => sample.unrelated === count)
    const growth = (384 + 3) / 3
    // A scale contradiction, not an invented absolute latency budget: unrelated membership
    // must not turn fixed visible operation work into one pass per retained Session.
    assert.ok(group(384).every(sample => sample.cardMutations === 0), 'Unrelated retained membership causes no steady-state visible card DOM mutations')
    own.projectionComparison = exports.assertProjectionWorkPairs(own.costSamples,
      initialOperationFacts.counters.projection, (await operationFacts()).counters.projection)

    for (const field of ['style', 'layout', 'paint']) {
      const small = group(0).map(sample => sample.measures[field].durationMs / sample.durationMs)
      const large = group(384).map(sample => sample.measures[field].durationMs / sample.durationMs)
      const noise = Math.max(...small) - Math.min(...small)
      assert.ok(median(large) <= (median(small) + noise + Number.EPSILON) * Math.sqrt(growth), `Native ${field} cost stays sublinear to unrelated retained membership; raw repeated samples are retained`)
    }
    const smallInputs = group(0).map(sample => sample.response.inputMs), largeInputs = group(384).map(sample => sample.response.inputMs)
    assert.ok(median(largeInputs) <= (median(smallInputs) + Math.max(...smallInputs) - Math.min(...smallInputs) + Number.EPSILON) * Math.sqrt(growth), 'Native input latency remains sublinear to unrelated retained membership')
    own.scenarios.push('native-browser-related-consumer-scale')
    await evaluate('takeoverProbe.operations.stream(true)')
  }

  await originalTerminalReady()
  await size(1180, 850)
  const initial = await facts()
  const initialOperationFacts = await operationFacts()
  assert.ok(initial.origins.length >= 2 && await evaluate(`${cards}.querySelectorAll('button[data-session-id]').length>=2`), 'At least two actual projection-driven source cards are mounted')
  if (mode === 'first') {
    own.scenarios.push('production-card-source-identities')
    await evaluate('takeoverProbe.operations.stream(true)')
    await delay(400)
    await frame('ops-01-original-healthy-workface')
    const slow = await beginStop(1), fast = await beginStop(2)
    own.scenarios.push('independent-confirmed-stops')
    assert.deepEqual((await facts()).drafts, initial.drafts, 'Multiple confirmed Stops preserve every original unsent draft')
    await frame('ops-02-stop-in-flight-dark')
    if (workloadPreflight) {
      await measuredCost()
      await evaluate('takeoverProbe.operations.stream(false)')
      own.passed = true
      return
    }
    if (motionOnly) {
      const status = trigger('stop')
      await click(status)
      assert.equal(await evaluate(`Boolean(${panel(status)})`), true, 'Native status click opens the original operation reader')
      assert.ok(await evaluate(`${panel(status)}.textContent.includes(${JSON.stringify(slow.operationId)}) && ${panel(status)}.textContent.includes(${JSON.stringify(slow.control.run.runId)})`), 'Original operation and Run remain readable')
      await key('Escape', 'Escape', 27)
      await wait(`!${panel(status)}`, 'Escape closes the original reader')
      await wait(`document.activeElement === ${status}`, 'Escape returns focus to the exact original trigger')
      await key('Enter', 'Enter', 13)
      await wait(`Boolean(${panel(status)})`, 'Native Enter reopens the same original reader')
      await frame('ops-status-keyboard-details')
      await key('Escape', 'Escape', 27)
      await wait(`!${panel(status)}`)
      const { root } = await win.webContents.debugger.sendCommand('DOM.getDocument')
      const { nodeId } = await win.webContents.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#agent-operation-cards .agent-operation-feedback [data-operation-action=details]' })
      const { node } = await win.webContents.debugger.sendCommand('DOM.describeNode', { nodeId })
      const ax = await win.webContents.debugger.sendCommand('Accessibility.getFullAXTree')
      const axRoot = ax.nodes.find(entry => entry.backendDOMNodeId === node.backendNodeId)
      assert.ok(axRoot, 'The exact original status trigger has an actual accessibility subtree')
      const byId = new Map(ax.nodes.map(entry => [entry.nodeId, entry])), descendants = []
      const visit = entry => { descendants.push(entry); for (const id of entry.childIds ?? []) { const child = byId.get(id); assert.ok(child); visit(child) } }
      visit(axRoot)
      own.statusAccessibility = descendants
      const text = await evaluate(`${status}.textContent`)
      assert.ok(text?.length > 0)
      assert.equal(descendants.filter(node => node.role?.value === 'status').length, 1, 'Original live status remains present')
      assert.equal(descendants.filter(node => node.role?.value === 'StaticText' && node.name?.value === text).length, 1, 'Generated light adds no duplicate accessible status text')
      own.scenarios.push('native-short-status-reading')
    }
    const cycle = [await motionSample('stop-start')]
    const pendingCarrier = (sample, operation) => {
      const matches = sample.rows.flatMap(row => row.carriers).filter(carrier => carrier.operationId === operation.operationId)
      assert.equal(matches.length, 1, 'Each exact original operation has one nonempty local carrier')
      const carrier = matches[0]
      assert.equal(carrier.phase, 'pending')
      assert.equal(carrier.text, '停止中')
      assert.ok(carrier.rect.width > 0 && carrier.rect.height > 0 && carrier.display !== 'none')
      assert.ok(carrier.content.includes(carrier.text), 'The actual generated light contains the original short text')
      assert.equal(carrier.backgroundClip, 'text')
      assert.equal(carrier.animationName, 'agent-operation-shine')
      assert.equal(carrier.playState, 'running')
      assert.equal(carrier.animations.length, 1, 'Each carrier owns one actual native shine animation')
      assert.equal(carrier.animations[0].playState, 'running')
      assert.equal(carrier.animations[0].duration, carrier.durationMs)
      assert.ok(Number.isFinite(carrier.durationMs) && carrier.durationMs > 0, 'Each original carrier has a real measured animation cycle')
      assert.ok(!['transparent', 'rgba(0, 0, 0, 0)'].includes(carrier.color), 'Original status text stays readable beneath the generated light')
      return carrier
    }
    const originals = [slow, fast]
    const duration = Math.max(...originals.map(operation => pendingCarrier(cycle[0], operation).durationMs))
    assert.ok(cycle[0].rows.some(row => row.animations.some(animation => animation.name === 'agent-operation-shine' && animation.playState === 'running')), 'Native Chromium reports the actual local animation')
    for (let quarter = 1; quarter <= 4; quarter++) {
      await delay(duration / 4); cycle.push(await motionSample(`stop-quarter-${quarter}`))
      if (quarter === 1 || quarter === 3) await frame(`ops-03-stop-motion-${quarter}`, false)
    }
    own.cycles = originals.map(operation => {
      const samples = cycle.map(sample => ({ sampledAt: sample.sampledAt, ...pendingCarrier(sample, operation) }))
      assert.equal(samples.length, 5)
      assert.ok(samples.at(-1).sampledAt - samples[0].sampledAt >= samples[0].durationMs, 'The same exact carrier is observed through its complete real cycle')
      assert.ok(new Set(samples.map(sample => sample.position)).size >= 3, 'Each same original carrier actually changes local light position through its cycle')
      return { operationId: operation.operationId, control: operation.control, samples }
    })
    assert.ok((await operationFacts()).counters.cardMutations > 0, 'Mounted card observer saw actual nonempty state changes before zero-increment cost checks')
    assert.ok((await operationFacts()).counters.projection > initialOperationFacts.counters.projection, 'Related original Stop state changes exercised the real projection before steady-state cost checks')
    own.scenarios.push('actual-cycle-ordered-output')

    for (const theme of ['dark', 'light']) for (const width of [1180, 620]) {
      await evaluate(`takeoverProbe.appearance(${JSON.stringify(theme)})`); await size(width, 850)
      await frame(`ops-04-stop-${theme}-${width}`)
    }
    await evaluate('takeoverProbe.appearance("dark")'); await size(1180, 850)
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await delay(100)
    const reduced = await motionSample('reduced-motion')
    assert.equal(await evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches'), true)
    assert.ok(reduced.rows.every(row => !row.animations.some(animation => animation.playState === 'running')), 'Reduced motion has no running operation animation')
    await frame('ops-05-reduced-motion')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] })
    await evaluate('takeoverProbe.operations.showCards(false)'); await delay(150)
    await pausedWork('hidden')
    await evaluate('takeoverProbe.operations.showCards(true);takeoverProbe.operations.offscreen(true)'); await delay(150)
    await pausedWork('offscreen')
    await evaluate('takeoverProbe.operations.offscreen(false)'); await delay(100)
    own.scenarios.push('reduced-hidden-offscreen-pause')
    if (nativeMutant === 'hidden-motion-runs') { own.mutationSurvived = true; own.passed = true; return }
    result.stage = 'agent-operation-native-cost'

    await measuredCost()

    await evaluate(`takeoverProbe.operations.resolve(${JSON.stringify(fast.operationId)},'success')`)
    await wait(`!${sourceCard(2)}`, 'Confirmed exact Stop retires only its own card')
    assert.equal((await operationFacts()).pending.some(item => item.operationId === slow.operationId), true, 'A slow original Stop is independent of its neighbor completion')
    await frame('ops-06-stop-independent-completion')
    await evaluate(`takeoverProbe.operations.resolve(${JSON.stringify(slow.operationId)},'lost')`)
    await wait(`${feedback('stop')}?.dataset.phase==='unconfirmed'`)
    const beforeCheck = await operationFacts()
    await click(trigger('stop'))
    await click(check(trigger('stop')))
    await wait(`takeoverProbe.operations.facts().calls.filter(call=>call.kind==='stop-inspect').length>0`)
    assert.equal((await operationFacts()).calls.filter(call => call.kind === 'stop').length, beforeCheck.calls.filter(call => call.kind === 'stop').length, 'Read-only unknown Stop inspection does not resend')
    await frame('ops-07-stop-unconfirmed-static')
    await key('Escape', 'Escape', 27)
    await wait(`!${panel(trigger('stop'))}`, 'An unresolved Stop can be closed without settling it')
    assert.equal(reference(await operationFacts(), 'stop').operationId, slow.operationId)
    own.scenarios.push('stop-unknown-read-only-inspection')

    const fork = await beginFork()
    await frame('ops-09-fork-in-flight')
    if (motionOnly) {
      const bound = await evaluate(`(()=>{const label=${trigger('fork')},item=label.closest('.agent-operation-feedback__item');
        const observed=window.operationSettleObservation={operationId:item.dataset.operationId,open:item.dataset.detailOpen==='true',events:[]};
        for(const type of ['animationstart','animationend'])label.addEventListener(type,event=>{
          if(event.animationName!=='agent-operation-settle')return;
          observed.events.push({type,trusted:event.isTrusted,operationId:item.dataset.operationId,phase:item.dataset.phase,elapsedTime:event.elapsedTime,
            animations:label.getAnimations().filter(animation=>animation.animationName==='agent-operation-settle').map(animation=>({name:animation.animationName,playState:animation.playState,duration:animation.effect.getTiming().duration,currentTime:animation.currentTime}))});
        },true);return {operationId:observed.operationId,open:observed.open}})()`)
      assert.deepEqual(bound, { operationId: fork.operationId, open: false }, 'Finite completion starts on the exact closed original reader')
      await evaluate(`takeoverProbe.operations.resolve(${JSON.stringify(fork.operationId)},'success')`)
      await wait(`window.operationSettleObservation.events.some(event=>event.type==='animationend')`, 'Native finite completion emits its real animationend')
      await wait(`!Object.values(takeoverProbe.operations.facts().operations).some(item=>item.operationId===${JSON.stringify(fork.operationId)})`, 'Native animationend dismisses the confirmed original decoration without a reader close')
      own.finiteSettle = await evaluate('window.operationSettleObservation')
      const starts = own.finiteSettle.events.filter(event => event.type === 'animationstart')
      const ends = own.finiteSettle.events.filter(event => event.type === 'animationend')
      assert.equal(starts.length, 1)
      assert.equal(ends.length, 1)
      assert.ok([...starts, ...ends].every(event => event.trusted && event.operationId === fork.operationId && event.phase === 'succeeded'))
      assert.equal(starts[0].animations.length, 1, 'The exact original closed label owns a nonempty native settle animation')
      const settleMs = starts[0].animations[0].duration
      assert.ok(Number.isFinite(settleMs) && settleMs > 0 && ends[0].elapsedTime > 0)
      assert.ok(Math.abs(ends[0].elapsedTime * 1000 - settleMs) < 1, 'The original finite cycle reaches native completion')
      // A second real controller request separately proves open-reader protection;
      // it does not substitute a synthetic animation event for the closed case.
      const readingFork = await beginFork()
      await click(trigger('fork'))
      await evaluate(`takeoverProbe.operations.resolve(${JSON.stringify(readingFork.operationId)},'success')`)
      await wait(`Object.values(takeoverProbe.operations.facts().operations).some(item=>item.operationId===${JSON.stringify(readingFork.operationId)}&&item.phase==='succeeded')`)
      await delay(settleMs + 50)
      const completed = reference(await operationFacts(), 'fork')
      assert.equal(completed.operationId, readingFork.operationId)
      assert.equal(completed.phase, 'succeeded', 'Exact successful Fork remains available to the original open reader after the finite settle window')
      assert.ok(completed.report?.agent?.agentSessionId)
      assert.equal(await evaluate(`Boolean(${panel(trigger('fork'))})`), true, 'Success does not close the original reader')
      await frame('ops-10-confirmed-open-result')
      const closeReader = `${panel(trigger('fork'))}.querySelector('[aria-label="关闭操作详情"]')`
      await evaluate(`(()=>{const button=${closeReader};button.addEventListener('click',event=>{const panel=button.closest('[role=dialog]');window.operationReaderClosure={trusted:event.isTrusted,operationId:panel.querySelector('.agent-operation-feedback__detail code').textContent,phase:panel.dataset.phase}},{once:true})})()`)
      await click(closeReader)
      await wait(`!Object.values(takeoverProbe.operations.facts().operations).some(item=>item.operationId===${JSON.stringify(readingFork.operationId)})`, 'Closing the last reader dismisses only the confirmed original decoration')
      const closure = await evaluate('window.operationReaderClosure')
      assert.deepEqual(closure, { trusted: true, operationId: readingFork.operationId, phase: 'succeeded' }, 'The exact original successful reader receives its native close click')
      own.readerSettle = { operationId: readingFork.operationId, retainedAfterMs: settleMs + 50, report: completed.report, closedByNativeClick: true, closure }
      own.scenarios.push('fork-real-original-controller', 'finite-success-open-reader')
    } else {
    await evaluate(`takeoverProbe.operations.resolve(${JSON.stringify(fork.operationId)},'partial')`)
    await wait(`Object.values(takeoverProbe.operations.facts().operations).some(item=>item.kind==='fork'&&item.phase==='partial')`)
    const forkAfter = await operationFacts(), realFork = reference(forkAfter, 'fork')
    assert.ok(realFork.report?.agent?.agentSessionId, 'Partial Fork retains its actual new Native Agent')
    const beforeForkCheck = forkAfter.calls.filter(call => call.kind === 'creation').length
    await click(trigger('fork'))
    await click(check(trigger('fork')))
    await delay(200)
    assert.equal((await operationFacts()).calls.filter(call => call.kind === 'creation').length, beforeForkCheck, 'Partial creation inspection never creates again')
    assert.ok(await evaluate(`${panel(trigger('fork'))}.querySelector('.agent-operation-feedback__detail > p').textContent.includes('已找到新 Agent。')`),
      'The exact returned created Agent is visible independently of the unconfirmed first prompt')
    await frame('ops-10-partial-real-result')
    const technical = `${panel(trigger('fork'))}.querySelector('details.ui-notice-details')`
    const beforeDetails = await operationFacts()
    await click(`${technical}.querySelector('summary')`)
    await wait(`${technical}.open`, 'The original Fork technical details are open')
    assert.equal(await evaluate(`${technical}.querySelector('code').textContent`), realFork.operationId)
    await wait(`(()=>{const t=getComputedStyle(${technical}.querySelector('.ui-notice-details__chevron')).transform;return t==='matrix(0, 1, -1, 0, 0, 0)'})()`, 'The expanded indicator reaches its distinct resting direction')
    await frame('ops-10b-partial-original-details')
    await click(`${technical}.querySelector('summary')`)
    await wait(`!${technical}.open`, 'The original Fork technical details are closed')
    assert.deepEqual((await operationFacts()).calls, beforeDetails.calls, 'Disclosure alone makes no original operation call')
    own.scenarios.push('fork-real-original-controller', 'partial-result-inspection-without-create')
    }
    const final = await facts()
    assert.deepEqual(final.drafts, initial.drafts, 'Operation completion and unknown preserve original drafts')
    assert.deepEqual(final.nativeSessions.find(session => session.id === initial.origins[0].sessionId)?.control, initial.sessions.find(session => session.id === initial.origins[0].sessionId)?.control, 'Healthy neighbor keeps its exact Run')
    own.inputAndScroll = await inputAndScroll('after-all-operations')
    await evaluate('takeoverProbe.operations.stream(false)')
    if (motionOnly) {
      own.preservation = { drafts: final.drafts, originalHealthyControl: final.nativeSessions.find(session => session.id === initial.origins[0].sessionId)?.control,
        originalHealthyTab: Object.values(final.tabs).find(tab => Object.values(tab.regions).some(region => region.sessionId === initial.origins[0].sessionId)) }
      assert.ok(own.preservation.originalHealthyTab, 'The original healthy workface remains mounted after local feedback')
      exports.assertMotionScenarios(own.scenarios)
      own.passed = true
      return
    }
    await wait('takeoverProbe.saved()', 'Actual production writers saved operation references, original drafts and Core workface')
    const sealed = await evaluate('takeoverProbe.seal()')
    const core = await spatial.read()
    assert.ok(Object.keys(sealed.persistedOperations).length > 0, 'Restart baseline contains actual unresolved original references')
    assert.deepEqual(Object.keys(sealed.requests), [fork.operationId], 'The exact original Fork is the only creation request in this qualification')
    const completedOperationKeys = Object.entries(sealed.operations).filter(([, operation]) => operation.phase === 'succeeded').map(([key]) => key)
    assert.ok(completedOperationKeys.length > 0, 'A completed Stop without a mounted card exercises finite, nonpersistent completion')
    assert.ok(completedOperationKeys.every(key => !Object.hasOwn(sealed.persistedOperations, key)), 'Actual production persistence omits confirmed completion decorations')
    await fs.writeFile(path.join(evidence, 'agent-operations-restart-baseline.json'), JSON.stringify({ ...sealed, operations: sealed.persistedOperations, completedOperationKeys, spatial: core }, null, 2))
    own.scenarios.push('persistent-original-operation-references')
  } else {
    const baseline = JSON.parse(await fs.readFile(path.join(evidence, 'agent-operations-restart-baseline.json'), 'utf8'))
    const restored = await facts(), before = await operationFacts()
    assert.deepEqual(before.inputs, [], 'Second-process startup replays no original Native input')
    assert.equal(restored.bootRestored, true)
    const byIdentity = sessions => [...sessions].sort((left, right) => JSON.stringify(left.control).localeCompare(JSON.stringify(right.control)))
    assert.deepEqual(byIdentity(restored.sessions), byIdentity(baseline.nativeSessions), 'Second Renderer restores exact surviving Host, Session and Run identities')
    assert.deepEqual(byIdentity(restored.nativeSessions), byIdentity(baseline.nativeSessions), 'Controlled Native retains the same surviving Host, Session and Run identities')
    assert.deepEqual(restored.tabs, baseline.tabs, 'Actual second Renderer restores the original workface with no topology reseed')
    assert.deepEqual(restored.layouts, baseline.layouts)
    assert.deepEqual(restored.drafts, baseline.drafts)
    assert.deepEqual(restored.requests, baseline.requests, 'Exact original creation requests survive process restart')
    assert.deepEqual(Object.keys(restored.operations).sort(), Object.keys(baseline.operations).sort(), 'Exact unresolved client references survive process restart')
    for (const [key, original] of Object.entries(baseline.operations)) {
      const actual = restored.operations[key]
      for (const field of ['kind', 'operationId', 'subject', 'control', 'report']) assert.deepEqual(actual[field], original[field], 'Restart retains original operation identity and any real partial result: ' + field)
    }
    assert.ok(baseline.completedOperationKeys.every(key => !Object.hasOwn(restored.operations, key)), 'Confirmed completion never reappears as a restart warning')
    assert.ok(Object.values(restored.operations).every(operation => operation.phase === 'unconfirmed'), 'Restored references are unknown observations, never fabricated active work')
    assert.equal(restored.launches.length, 0, 'Startup never recreates a previous operation')
    await frame('ops-11-restart-original-references')
    const restoredIds = await evaluate(`[...${cards}.querySelectorAll('.agent-operation-feedback__item')].map(node=>node.dataset.operationId)`)
    let checks = 0
    for (const id of restoredIds) {
      const target = `${cards}.querySelector('[data-operation-id=' + CSS.escape(${JSON.stringify(id)}) + '] ${detailTrigger}')`
      if (!await evaluate(`Boolean(${target})`)) continue
      await click(target)
      if (await evaluate(`Boolean(${check(target)})`)) { await click(check(target)); checks++ }
      await key('Escape', 'Escape', 27)
      await delay(80)
    }
    assert.ok(checks > 0)
    assert.equal((await facts()).launches.length, 0)
    const afterChecks = await operationFacts(), afterFacts = await facts()
    assert.deepEqual(byIdentity(afterFacts.sessions), byIdentity(baseline.nativeSessions), 'Read-only reconciliation preserves exact surviving Renderer identities')
    assert.deepEqual(byIdentity(afterFacts.nativeSessions), byIdentity(baseline.nativeSessions), 'Read-only reconciliation preserves exact surviving Native identities')
    assert.equal(afterChecks.calls.filter(call => call.kind === 'stop' || call.kind === 'creation').length, 0, 'Restart checks do not replay Stop or Start')
    assert.deepEqual(afterChecks.inputs, [], 'Restart inspection replays no original Native input')
    await frame('ops-12-restart-read-only-reconciliation')
    own.scenarios.push('second-real-process-no-reseed', 'restored-unknown-checks-without-replay')
    own.restart = { noWorkfaceReseed: true, operationReferencesPreserved: true, noReplay: true, checks, before, after: afterChecks, identitiesBefore: { sessions: restored.sessions, nativeSessions: restored.nativeSessions }, identitiesAfter: { sessions: afterFacts.sessions, nativeSessions: afterFacts.nativeSessions } }
    result.restart = own.restart
  }
  exports.assertStopForkScenarios(own.scenarios, mode)
  own.passed = true
}
