import assert from 'node:assert/strict'
import { integrityCode, integrityNativeCallId, integrityNativeCallPayload, integrityNativeId, integrityNativePayload, integrityNativeTime, integrityTailTime } from './scene.mjs'
import { fixtureEpoch } from '../../../../../test/fixture-values.mjs'
import { focusReadingRuler, rulerFractionAt, rulerSelection, rulerTrack, visibleRulerOriginal } from './integrity-ruler.mjs'

export const integrityPayload = 'integrity captured original payload'
const refreshedPayload = 'integrity captured updated original payload'
export const integrityCapturedId = 'integrity-captured-tool'
const beforeCapturedId = 'integrity-captured-before', afterCapturedId = 'integrity-captured-after'
const integrityRecordedAt = fixtureEpoch(1, 102)
const versionOperation = 'integrity-original-inspection', versionEvidenceId = `device-operation:${versionOperation}`
export async function updateIntegrityCaptured(store, core, agentSessionId) {
  const commit = await store.applyTimelineMutation({ type: 'update', agentSessionId, itemId: integrityCapturedId,
    updatedAt: integrityRecordedAt + 2, toolOutput: refreshedPayload })
  assert.equal(commit.changed, true, 'The original FileStore commits a new revision of the captured tool')
  // FileStore writes do not publish a Client invalidation on their own. Record
  // the completed inspection through the original same-source SDK producer.
  const device = { hostId: 'local', deviceId: 'reading-integrity-device', name: 'Private Desktop reading proof' }
  await core.recordDeviceOperation(agentSessionId, versionOperation, 'agent.conversation.inspect', device, 'confirmed')
  const evidence = await store.readCapturedHistory(agentSessionId, { recordId: versionEvidenceId, limit: 1 })
  assert.equal(evidence.records.length, 1)
  const [record] = evidence.records
  assert.equal(record.item.id, versionEvidenceId)
  assert.deepEqual(record.item.sourceDevice, device)
  assert.ok(record.sequence > commit.position.sequence, 'The same-source evidence follows the exact captured update')
  return { updated: commit.position, evidence: { recordId: record.item.id, sequence: record.sequence, revision: record.revision } }
}
export function integrityCaptured(agentSessionId) {
  const message = (id, content, at) => ({ id, agentSessionId, kind: 'user_message', status: 'complete', source: 'user',
    title: content, content, createdAt: at, updatedAt: at })
  const tool = { id: integrityCapturedId, agentSessionId, kind: 'tool_call', status: 'complete', source: 'agentmux',
    title: 'Original captured reading target', toolName: 'controlled_read', toolInput: '{"original":true}',
    toolOutput: integrityPayload, createdAt: integrityRecordedAt, updatedAt: integrityRecordedAt }
  return [message(beforeCapturedId, '请核对下一条原始过程记录。', integrityRecordedAt - 1), tool,
    message(afterCapturedId, '请保留刚才的过程和来源。', integrityRecordedAt + 1)]
}

export function integrityReadReceipt(page) {
  const groups = page.items.flatMap(entry => entry.kind === 'group' ? [entry.group] : [])
  const targets = new Set([integrityCapturedId, integrityNativeCallId, integrityNativeId, versionEvidenceId])
  const records = page.items.flatMap(entry => entry.kind === 'item' ? entry.item.records
    .filter(record => targets.has(record.reference?.source.recordId))
    .map(({ reference, revision, original }) => ({ reference, revision, kind: original.kind,
      invocations: entry.item.event.relations.filter(relation => relation.kind === 'invocation-member').map(relation => relation.invocation) })) : [])
  return { groups, records }
}

/** The existing private App and original Core records; all actions use native
 * input. DOM access observes the real result and prepares focus, not handlers. */
export async function exerciseIntegrity({ read, click, shot, until, native, append, appendRow, phase, updateCaptured }) {
  const result = { nativeInputs: [], query: null, navigation: [], captured: null, follow: null }
  const payload = integrityPayload
  const locate = selector => `document.querySelector(${JSON.stringify(selector)})`
  const ready = (expression, label) => until(() => read(expression), label ?? expression)
  // The production reader pins this existing content-end sentinel. Physical
  // scrollHeight also includes the feed's padding and non-reading affordances.
  const tailGeometry = `(()=>{
    const f=document.querySelector('.activity-feed'),tails=f?.querySelectorAll('[data-conversation-reading-tail]');
    if(!f||tails.length!==1||!tails[0].isConnected||!f.checkVisibility()||f.clientHeight<=0)throw Error('The unique original reading tail needs a visible viewport');
    const viewport=f.getBoundingClientRect(),end=tails[0].getBoundingClientRect().top;
    const readingHeight=Math.max(f.clientHeight,f.scrollTop+end-viewport.top);
    return {tailDistance:readingHeight-f.clientHeight-f.scrollTop,physicalTailDistance:f.scrollHeight-f.clientHeight-f.scrollTop,
      readingTailTop:end,viewportBottom:viewport.top+f.clientHeight,scrollTop:f.scrollTop,scrollHeight:f.scrollHeight,clientHeight:f.clientHeight,consumer:readingProof.consumer()};})()`
  const key = async (key, code, virtualKey, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) await native('Input.dispatchKeyEvent',
      { type, key, code, windowsVirtualKeyCode: virtualKey, modifiers,
        ...(type === 'keyDown' && key === 'a' && modifiers === 4 ? { commands: ['selectAll'] } : {}) })
  }
  const query = async text => {
    await key('a', 'KeyA', 65, 4)
    await native('Input.insertText', { text })
    await ready(`document.querySelector('.reading-find__tools input')?.value === ${JSON.stringify(text)}`, 'Native text enters the original Find input')
    return ready(`(()=>{const text=document.querySelector('.reading-find__count')?.textContent;const count=text?.match(new RegExp('^([0-9]+) / ([0-9]+)$'));return count&&Number(count[2])>0?{index:Number(count[1]),total:Number(count[2])}:null})()`, 'Original loaded-body Find has a real nonzero result')
  }
  const currentMatch = () => read(`(()=>{
    const entry=[...CSS.highlights].find(([name])=>name.endsWith('-current'));
    const range=entry&&[...entry[1]][0];if(!range)return null;
    const node=range.startContainer.parentElement,body=node.closest('[data-native-record-id]'),feed=document.querySelector('.activity-feed');
    const box=range.getBoundingClientRect(),viewport=feed.getBoundingClientRect();
    return {recordId:body?.dataset.nativeRecordId,text:range.toString(),connected:range.startContainer.isConnected,
      visible:box.height>0&&box.bottom>viewport.top&&box.top<viewport.bottom};})()`)
  await read(`(()=>{const feed=document.querySelector('.activity-feed');window.integrityInputs=[];window.integrityObserve=e=>integrityInputs.push({type:e.type,trusted:e.isTrusted,key:e.key??null,meta:e.metaKey??false,target:e.target?.tagName,ruler:e.target?.matches('.activity-ruler__track')??false,...(e.type==='wheel'?{deltaY:e.deltaY,inFeed:feed.contains(e.target),inPath:e.composedPath().includes(feed)}:{})});for(const type of ['keydown','keyup','input','wheel'])document.addEventListener(type,integrityObserve,true)})()`)
  try {
    await ready('(()=>{const c=readingProof.consumer();return c&&!c.loading&&!c.inFlight&&!c.held&&!c.watch.binding&&c.watch.bound})()', 'Original current frame and its own observer settle')
    const beforeCut = await read('readingProof.nativeCut()'), row = appendRow('integrity', `follow-${phase}`)
    await append([row])
    await ready(`readingProof.appendDisposition(${JSON.stringify(beforeCut)},${JSON.stringify(row.payload.id)},false)`, 'A bottom-following native append reaches this original accepted frame')
    const appendedSelector = `.conversation-native-thread__record[data-native-record-id=${JSON.stringify(row.payload.id)}]`
    const appendedBody = row.payload.content[0].text
    await ready(`(()=>{const b=document.querySelector(${JSON.stringify(appendedSelector + ' .log-turn__body')});return b?.isConnected&&b.checkVisibility()&&b.textContent===${JSON.stringify(appendedBody)}})()`, 'The original appended short answer is actually presented')
    result.follow = { recordId: row.payload.id, ...await read(tailGeometry) }
    result.follow.appendedVisible = await read(`(()=>{const f=document.querySelector('.activity-feed'),n=f.querySelector(${JSON.stringify(appendedSelector)}),b=n?.querySelector('.log-turn__body');if(!b||!b.checkVisibility()||b.textContent!==${JSON.stringify(appendedBody)})return false;const r=n.getBoundingClientRect(),v=f.getBoundingClientRect();return r.height>0&&r.top>=v.top&&r.bottom<=v.top+f.clientHeight})()`)
    assert.equal(result.follow.appendedVisible, true, 'The complete original appended answer is visible at the reading tail')
    assert.ok(result.follow.tailDistance <= 2, 'A live original append preserves bottom following')
    await read(`document.querySelector('.reading-find__content').focus({preventScroll:true});window.integrityOpener=document.activeElement`)
    await key('f', 'KeyF', 70, 4)
    await ready(`document.activeElement===document.querySelector('.reading-find__tools input')`, 'Native Meta+F opens and focuses this loaded conversation')
    // Finish the existing observer's work before attributing demand to Query.
    // Capture the baseline in the same stable-frame callback, without resetting counters.
    const before = await read(`new Promise((resolve,reject)=>{let prior=-1,stable=0,frames=0;function tick(){
      const count=readingProof.metrics.heavyMounts.length,c=readingProof.consumer(),pending=readingProof.inFlightCalls();
      const idle=pending.length===0&&c?.dirty===false&&!c.loading&&!c.inFlight&&!c.held&&!c.watch.binding&&c.watch.bound&&c.watch.closed===false;
      stable=count===prior&&idle?stable+1:0;prior=count;
      if(stable===12){const rows=[...document.querySelectorAll('.conversation-native-thread__record[data-native-record-id^="integrity-answer-"]')];
        return resolve({records:rows.map(n=>n.dataset.nativeRecordId),deferred:rows.filter(n=>n.querySelector('[data-conversation-body-presented="false"]')).map(n=>n.dataset.nativeRecordId),
          mounted:rows.filter(n=>n.querySelector('[data-conversation-body-presented="true"]')).map(n=>n.dataset.nativeRecordId),
          reads:readingProof.reads.length,readStarts:readingProof.events.filter(e=>e.type==='read-start').length,pending,consumer:c});}
      if(++frames>180)return reject(Error('Original observer and visible scheduled bodies did not settle'));requestAnimationFrame(tick)}requestAnimationFrame(tick)})`)
    assert.ok(before.records.length > 1 && before.deferred.length > 1, 'The original loaded frame includes multiple unmounted fenced answers')
    const count = await query(integrityCode)
    assert.equal(count.total, before.records.length, 'Find includes each original loaded fenced answer, including deferred bodies')
    const after = await read(`(()=>{const rows=[...document.querySelectorAll('.conversation-native-thread__record[data-native-record-id^="integrity-answer-"]')];return {mounted:rows.filter(n=>n.querySelector('[data-conversation-body-presented="true"]')).map(n=>n.dataset.nativeRecordId),deferred:rows.filter(n=>n.querySelector('[data-conversation-body-presented="false"]')).map(n=>n.dataset.nativeRecordId),reads:readingProof.reads.length,readStarts:readingProof.events.filter(e=>e.type==='read-start').length}})()`)
    assert.deepEqual(after.mounted, before.mounted, 'Query does not mount every loaded heavy body')
    assert.equal(after.readStarts, before.readStarts, 'Query starts no history, resource or other Session request')
    assert.equal(after.reads, before.reads, 'Query does not read hidden history, resources or another Session')
    result.query = { before, count, after }
    await shot('find-loaded')
    for (const [direction, modifiers] of [['next', 0], ['previous', 8]]) {
      await key('Enter', 'Enter', 13, modifiers)
      const match = await until(async () => { const value = await currentMatch(); return value?.connected && value.visible && value.recordId && value.text === integrityCode ? value : null }, 'Native Find navigation reveals its exact original fenced body')
      assert.ok(before.records.includes(match.recordId))
      result.navigation.push({ direction, ...match })
    }
    assert.notEqual(result.navigation[0].recordId, result.navigation[1].recordId)
    await shot('find-code')
    await key('Escape', 'Escape', 27)
    await ready(`!document.querySelector('.reading-find__tools')&&document.activeElement===integrityOpener`, 'Native Escape closes Find and returns its original focus')
    result.focus = await read(`({returned:document.activeElement===integrityOpener,tag:document.activeElement.tagName})`)
    await click(`document.querySelector('.conversation-ruler__window[aria-label^="History window:"]')`)
    await ready(`!![...document.querySelectorAll('[role="menuitemradio"]')].find(n=>n.textContent==='All · bounded reading')`)
    await click(`[...document.querySelectorAll('[role="menuitemradio"]')].find(n=>n.textContent==='All · bounded reading')`)
    await ready(`document.querySelector('[aria-label="History window: All"]')&&(()=>{const c=readingProof.consumer();return c&&!c.loading&&!c.inFlight&&!c.watch.binding})()`, 'The original bounded all-time ruler settles without inventing a time domain')
    await focusReadingRuler({ read, click, key, ready })
    await key('Home', 'Home', 36)
    const start = await rulerSelection(read)
    await key('End', 'End', 35)
    const end = await rulerSelection(read)
    assert.ok(end.count > 1 && end.index === end.count && end.index !== start.index && end.focused, 'Native keyboard navigation traverses the already accepted ruler points and keeps focus')
    result.ruler = { start, end }

    const groupCandidates = await read(`(() => {
      const accepted = readingProof.consumer()?.accepted;
      const groups = new Map(readingProof.reads.filter(read => read.window.id === accepted?.id && read.window.revision <= accepted.revision)
        .flatMap(read => read.integrity.groups.filter(group => group.sources.includes('captured')).map(group => [group.id, group])));
      const feed = document.querySelector('.activity-feed');
      const record = id => [...feed.querySelectorAll('[data-message-source-key]')].find(node =>
        node.dataset.messageSourceKey === JSON.stringify([readingProof.ids.sessionId, 'captured', id]));
      const before = record(${JSON.stringify(beforeCapturedId)}), after = record(${JSON.stringify(afterCapturedId)});
      if (!before || !after) throw Error('Both original messages must bound the unread captured group');
      return [...feed.querySelectorAll('[data-conversation-process-group]')].flatMap(node => {
        const group = groups.get(node.dataset.conversationProcessGroup);
        return group && (before.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) &&
          (node.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING) ? [group] : [];
      });
    })()`)
    assert.equal(groupCandidates.length, 1, 'The two original messages delimit exactly one accepted captured group')
    const [issued] = groupCandidates
    const group = `[data-conversation-process-group=${JSON.stringify(issued.id)}]`
    const heading = locate(group + ' .wf-head'), step = `[data-deferred-process-id="${integrityCapturedId}"]`
    const stepNode = locate(group + ' ' + step), toggle = locate(group + ' ' + step + ' > button')
    const beforeDisclosure = await read(`(() => {
      if (readingProof.events.some(event => event.type === 'read-start' &&
        (event.detail.input.processDetails === 'deferred' || event.detail.input.anchor)))
        throw Error('The original process headers and body must remain unread until disclosure');
      return readingProof.events.length;
    })()`)
    if (!await read(`${heading}?.checkVisibility() === true`))
      await click(locate('.conversation-detail-summary > button[aria-expanded="false"]'))
    const initial = await read(`({expanded:${heading}?.getAttribute('aria-expanded'),headers:${locate(group)}.querySelectorAll('[data-deferred-process-id]').length,
      original:${locate(group)}.textContent.includes(${JSON.stringify(payload)})})`)
    assert.deepEqual(initial, { expanded: 'false', headers: 0, original: false }, 'The original parent summary is still folded and has mounted no step or body')
    await click(heading)
    await ready(`${stepNode}?.isConnected && ${toggle}?.getAttribute('aria-expanded') === 'false'`, 'Disclosure reads the original step header without its body')
    assert.equal(await read(`document.activeElement===${heading}`), true, 'Process disclosure retains the native group control focus')
    const header = await read(`readingProof.reads.findLast(read => read.window.group?.id === ${JSON.stringify(issued.id)} && read.window.complete && read.integrity.records.length === 1)`)
    assert.ok(header, 'The group response identifies the exact captured original')
    assert.deepEqual(header.window.group, { id: issued.id, revision: issued.revision, count: issued.count, offset: 0 })
    assert.equal(header.input.cursor, issued.read)
    assert.equal(header.input.processDetails, 'deferred')
    assert.equal(header.integrity.records[0].kind, 'deferred')
    const reference = { hostId: 'local', agentSessionId: await read('readingProof.ids.sessionId'), source: { kind: 'captured', recordId: integrityCapturedId } }
    assert.deepEqual(header.integrity.records[0].reference, reference)
    const requests = () => read(`readingProof.events.slice(${beforeDisclosure}).filter(event=>event.type==='read-start').map(event=>event.detail)`)
    const request = (input) => ({ method: 'readAgentConversation', input })
    const released = id => ready(`readingProof.events.find(event => event.type === 'view-released' &&
      event.detail.result.viewId === ${JSON.stringify(id)} && event.detail.result.released)`, 'The exact temporary child view is released')
    assert.deepEqual(await requests(), [request(header.input)], 'Revealing a header starts only the original group request and no body read')

    const view = `(() => {
      const node=${stepNode},body=node?.querySelector('.wf-native-process__body'),feed=${locate('.activity-feed')};
      const r=body?.getBoundingClientRect(),v=feed.getBoundingClientRect();
      return body?.checkVisibility()&&r.height>0&&r.bottom>v.top&&r.top<v.bottom&&body.textContent.includes(${JSON.stringify(payload)})
        ? {body:body.textContent,source:node.dataset.messageSourceKey} : null;
    })()`
    await click(toggle)
    const first = await ready(view, 'The exact captured original payload is visible in its own expanded step')
    const original = await read(`readingProof.reads.findLast(read => read.window.anchor?.record.source.recordId === ${JSON.stringify(integrityCapturedId)})`)
    assert.deepEqual(original.input.anchor, { record: reference, revision: header.integrity.records[0].revision, frontier: header.window.checkpoint })
    assert.deepEqual(original.window.anchor, original.input.anchor)
    assert.notEqual(original.window.id, header.window.id)
    const bodyRelease = await released(original.window.id)
    assert.equal(await read(`document.activeElement===${toggle}`), true, 'Opening the original payload preserves its step control focus')
    await read(`window.integrityCapturedOriginal=${stepNode};window.integrityCapturedBody=integrityCapturedOriginal.querySelector('.wf-native-process__body')`)
    await shot('group-captured')
    await click(toggle)
    await ready(`${toggle}.getAttribute('aria-expanded') === 'false'`)
    await click(heading)
    await ready(`${heading}.getAttribute('aria-expanded') === 'false'`)
    const afterSource = JSON.stringify([reference.agentSessionId, 'captured', afterCapturedId])
    const afterSelected = `${locate(`.log-turn[data-message-source-key=${JSON.stringify(afterSource)}][data-message-located]`)} !== null`
    const selectAfterCaptured = async () => {
      await focusReadingRuler({ read, click, key, ready })
      await key('End', 'End', 35)
      const tail = await rulerSelection(read)
      assert.ok(tail.focused && tail.axis === 'temporal' && tail.index === tail.count && tail.fraction === 1)
      for (let steps = 0; steps < 4 && !await read(afterSelected); steps++) await key('ArrowLeft', 'ArrowLeft', 37)
      await ready(afterSelected, 'Original keyboard traversal reaches the captured message immediately after the target')
      return { afterTick: await rulerSelection(read), tail }
    }
    const { afterTick } = await selectAfterCaptured()
    const beforeLocate = (await requests()).length
    const keyStart = await read('integrityInputs.length')
    assert.equal(await read(`${heading}.getAttribute('aria-expanded')`), 'false', 'The target group begins folded when the ruler receives the key')
    await key('ArrowLeft', 'ArrowLeft', 37)
    const keyPosition = await rulerSelection(read)
    assert.equal(keyPosition.index, afterTick.index - 1, 'The immediately preceding accepted ruler point is selected')
    assert.equal(keyPosition.focused, true, 'The ruler retains trusted keyboard focus after selecting the captured step')
    const keys = await read(`integrityInputs.slice(${keyStart})`)
    assert.ok(keys.some(event => event.type === 'keydown' && event.trusted && event.key === 'ArrowLeft' && event.ruler))
    const capturedPosition = await ready(visibleRulerOriginal(stepNode, first.source, payload), 'The trusted ruler key reveals the exact previously read captured step').catch(async error => {
      error.details = { stage: 'ruler-captured-reveal', keys, afterTick, selected: keyPosition,
        group: header.window.group, anchor: original.window.anchor, expanded: await read(`${heading}.getAttribute('aria-expanded')`) }
      throw error
    })
    const reopened = await ready(view)
    const sameNode = await read(`${stepNode}===integrityCapturedOriginal&&${stepNode}.querySelector('.wf-native-process__body')===integrityCapturedBody`)
    assert.equal(sameNode, true)
    assert.deepEqual(reopened, first)
    assert.equal(await read(`document.activeElement===${rulerTrack}`), true)
    assert.equal((await requests()).length, beforeLocate, 'Keyboard location neither reads another group page nor re-reads the original')
    await shot('group-reopened')
    await read(`document.querySelector('.reading-find__content').focus({preventScroll:true})`)
    await key('f', 'KeyF', 70, 4)
    await ready(`document.activeElement===document.querySelector('.reading-find__tools input')`)
    const payloadCount = await query(payload)
    assert.equal(payloadCount.total, 1, 'The shared captured payload is searchable once under its original record')
    await key('Enter', 'Enter', 13)
    await ready(`(()=>{const h=[...CSS.highlights].find(([name])=>name.endsWith('-current'));return h&&[...h[1]].some(r=>r.toString()===${JSON.stringify(payload)}&&r.startContainer.parentElement.closest(${JSON.stringify(step)})===integrityCapturedOriginal)})()`, 'Find highlights the exact captured tool payload')
    await shot('find-captured')
    await key('Escape', 'Escape', 27)
    await ready(`!document.querySelector('.reading-find__tools')&&document.activeElement===integrityOpener`)
    assert.deepEqual(await requests(), [request(header.input), request(original.input)], 'Opening, reopening, and finding the captured record reads only its group and its exact original')
    result.captured = { initial, first, reopened, sameNode, payloadCount, group: header.window.group, anchor: original.window.anchor,
      bodyRelease, ruler: { keys, afterTick, selected: keyPosition, position: capturedPosition } }

    const nativeAt = Date.parse(integrityNativeTime)
    const nativeParent = await read(`(() => {
      const accepted = readingProof.consumer()?.accepted;
      const candidates = new Map(readingProof.reads.filter(read => read.window.id === accepted?.id && read.window.revision <= accepted.revision)
        .flatMap(read => read.integrity.groups.map(group => [group.id, group])));
      return [...candidates.values()].filter(group => group.sources.includes('native') && group.updatedAt === ${nativeAt} &&
        [...document.querySelectorAll('[data-conversation-process-group]')].some(node => node.dataset.conversationProcessGroup === group.id));
    })()`)
    assert.equal(nativeParent.length, 1, 'The accepted outline delimits one original group ending at the native tool time')
    const [nativeIssued] = nativeParent
    const nativeGroup = `[data-conversation-process-group=${JSON.stringify(nativeIssued.id)}]`
    const nativeHead = locate(nativeGroup + ' .wf-head'), nativeStep = locate(nativeGroup + ` [data-deferred-process-id=${JSON.stringify(integrityNativeId)}]`)
    const nativeCall = locate(nativeGroup + ` [data-deferred-process-id=${JSON.stringify(integrityNativeCallId)}]`)
    const nativeToggle = `${nativeStep}?.querySelector(':scope > button')`
    const nativeSessionId = await read('readingProof.ids.nativeSessionId')
    const nativeReference = { hostId: 'local', agentSessionId: reference.agentSessionId,
      source: { kind: 'native', providerId: 'codex', nativeSessionId, recordId: integrityNativeId } }
    const nativeSource = JSON.stringify([reference.agentSessionId, 'native', 'codex', nativeSessionId, integrityNativeId])
    if (!await read(`${nativeHead}?.checkVisibility() === true`))
      await click(locate('.conversation-detail-summary > button[aria-expanded="false"]'))
    assert.equal(await read(`${nativeHead}.getAttribute('aria-expanded')`), 'false')
    const nativeOpen = (await requests()).length
    await click(nativeHead)
    await ready(`${nativeToggle}?.getAttribute('aria-expanded') === 'false'`, 'The native child has the exact original header, still closed')
    assert.equal(await read(`${nativeToggle}.hidden && ${nativeCall}.querySelector(':scope > button').checkVisibility()`), true,
      'The normal native result shares its visible invocation control with the original call')
    const nativeHeader = await read(`readingProof.reads.findLast(read => read.input.cursor === ${JSON.stringify(nativeIssued.read)} && read.window.complete)`)
    assert.deepEqual(nativeHeader.window.group, { id: nativeIssued.id, revision: nativeIssued.revision, count: nativeIssued.count, offset: 0 })
    assert.equal(nativeHeader.input.processDetails, 'deferred')
    const [nativeRecord] = nativeHeader.integrity.records.filter(record => record.reference.source.recordId === integrityNativeId)
    assert.ok(nativeRecord)
    assert.deepEqual(nativeRecord.reference, nativeReference)
    assert.equal(nativeRecord.kind, 'deferred')
    const [nativeCallRecord] = nativeHeader.integrity.records.filter(record => record.reference.source.recordId === integrityNativeCallId)
    assert.deepEqual(nativeCallRecord.reference, { ...nativeReference, source: { ...nativeReference.source, recordId: integrityNativeCallId } })
    assert.equal(nativeCallRecord.kind, 'deferred')
    assert.equal(nativeRecord.invocations.length, 1)
    assert.deepEqual(nativeCallRecord.invocations, nativeRecord.invocations)
    assert.deepEqual((await requests()).slice(nativeOpen), [request(nativeHeader.input)])
    const nativeView = visibleRulerOriginal(nativeStep, nativeSource, integrityNativePayload, true)
    const calibration = await selectAfterCaptured()
    const fraction = rulerFractionAt(nativeAt, { at: integrityRecordedAt + 1, fraction: calibration.afterTick.fraction },
      { at: Date.parse(integrityTailTime), fraction: calibration.tail.fraction })
    const firstPointer = await click(rulerTrack, fraction)
    const firstNativePosition = await ready(nativeView, 'The trusted ruler pointer reads the original of the accepted native header')
    assert.equal(firstNativePosition.controlId, integrityNativeCallId)
    const callBody = `${nativeCall}.querySelector(':scope > .wf-native-process__body')`
    assert.equal(await read(`${callBody}.hidden && !${callBody}.textContent.includes(${JSON.stringify(integrityNativeCallPayload)})`), true,
      'Reading a result does not load its adjacent call body')
    const nativeOriginal = await read(`readingProof.reads.findLast(read => read.window.anchor?.record.source.recordId === ${JSON.stringify(integrityNativeId)})`)
    assert.deepEqual(nativeOriginal.input.anchor, { record: nativeReference, revision: nativeRecord.revision, frontier: nativeHeader.window.checkpoint })
    assert.deepEqual(nativeOriginal.window.anchor, nativeOriginal.input.anchor)
    const nativeRelease = await released(nativeOriginal.window.id)
    await read(`window.integrityNativeOriginal=${nativeStep};window.integrityNativeBody=integrityNativeOriginal.querySelector('.wf-native-process__body')`)
    await click(nativeHead)
    await ready(`${nativeHead}.getAttribute('aria-expanded') === 'false'`)
    assert.equal(await read(`integrityNativeOriginal.querySelector(':scope > button').matches('[aria-expanded="true"]') && !integrityNativeBody.checkVisibility()`), true,
      'Closing only the parent keeps the original native step open inside the hidden group')
    const pointer = await click(rulerTrack, fraction)
    const nativePosition = await ready(nativeView, 'The trusted ruler pointer reveals the exact previously read native step')
    assert.equal(nativePosition.controlId, integrityNativeCallId)
    assert.equal(await read(`${callBody}.hidden && !${callBody}.textContent.includes(${JSON.stringify(integrityNativeCallPayload)})`), true)
    assert.equal(await read(`${nativeStep}===integrityNativeOriginal&&${nativeStep}.querySelector('.wf-native-process__body')===integrityNativeBody`), true)
    assert.deepEqual((await requests()).slice(nativeOpen), [request(nativeHeader.input), request(nativeOriginal.input)], 'The native ruler consumes just the previously accepted group and exact original')
    result.nativeRuler = { group: nativeHeader.window.group, anchor: nativeOriginal.window.anchor, nativeRelease, calibration, fraction,
      firstPointer, firstNativePosition, pointer, nativePosition }
    await shot('ruler-native')
    const sharedControl = `${nativeCall}.querySelector(':scope > button')`
    await click(sharedControl)
    await ready(`${sharedControl}.getAttribute('aria-expanded') === 'false' && !integrityNativeBody.checkVisibility()`,
      'A normal disclosure can close the exact result after ruler navigation')
    await click(sharedControl)
    await ready(`${sharedControl}.getAttribute('aria-expanded') === 'true' && integrityNativeBody.checkVisibility()
      && ${callBody}.textContent.includes(${JSON.stringify(integrityNativeCallPayload)})`,
      'The same disclosure reopens the preserved result and reads the explicitly requested call')
    const openedCall = await read(`readingProof.reads.findLast(read => read.window.anchor?.record.source.recordId === ${JSON.stringify(integrityNativeCallId)})`)
    assert.deepEqual(openedCall.input.anchor, { record: nativeCallRecord.reference, revision: nativeCallRecord.revision, frontier: nativeHeader.window.checkpoint })
    assert.deepEqual((await requests()).slice(nativeOpen), [request(nativeHeader.input), request(nativeOriginal.input), request(openedCall.input)])
    result.nativeRuler.reopenedFromSharedControl = { originalResult: nativeRecord.reference, callAnchor: openedCall.input.anchor }

    if (phase === 'restore') {
      const oldCount = (await rulerSelection(read)).count
      const oldGroupRelease = await read(`readingProof.events.some(event => event.type === 'view-released' && event.detail.result.viewId === ${JSON.stringify(header.window.id)})`)
      assert.equal(oldGroupRelease, false, 'Folding keeps the accepted group child available')
      const beforeVersion = await read('readingProof.consumer()?.accepted')
      const write = await updateCaptured()
      const newParent = await ready(`(() => {
        const accepted = readingProof.consumer()?.accepted;
        if (accepted?.id !== ${JSON.stringify(beforeVersion.id)} || accepted.revision <= ${beforeVersion.revision} ||
            !accepted.checkpoint.frontier.cuts.some(cut => cut.kind === 'captured' && cut.sequence >= ${write.evidence.sequence})) return null;
        const response = readingProof.reads.findLast(read => read.window.id === accepted?.id && read.window.revision <= accepted.revision &&
          read.method === 'readConversationChanges' && read.input.source?.kind === 'captured' &&
          read.integrity.groups.some(group => group.id === ${JSON.stringify(issued.id)} && group.revision !== ${JSON.stringify(issued.revision)}));
        const group = response?.integrity.groups.find(group => group.id === ${JSON.stringify(issued.id)});
        const evidence = readingProof.reads.flatMap(read => read.window.id === accepted?.id && read.window.revision <= accepted.revision ? read.integrity.records : [])
          .find(record => record.reference.source.recordId === ${JSON.stringify(versionEvidenceId)} && record.revision === ${JSON.stringify(write.evidence.revision)});
        return group && evidence && { group, accepted, evidence };
      })()`, 'The same accepted parent publishes the revised captured group')
      const evidenceSource = JSON.stringify([reference.agentSessionId, 'captured', versionEvidenceId])
      await ready(`${locate(`.log-turn[data-message-source-key=${JSON.stringify(evidenceSource)}]`)}?.isConnected &&
        Number(${rulerTrack}.getAttribute('aria-valuemax')) === ${oldCount}`, 'The captured observation adds one record while the changed group withdraws one old point')
      assert.equal(await read(`${stepNode}===integrityCapturedOriginal && integrityCapturedBody.textContent.includes(${JSON.stringify(payload)})`), true,
        'The original group keeps its old body until explicit refresh')
      const refresh = `[...${locate(group)}.querySelectorAll('button')].find(button => button.textContent === '读取更新后的步骤')`
      await click(refresh)
      const newHeader = await ready(`readingProof.reads.findLast(read => read.input.cursor === ${JSON.stringify(newParent.group.read)} && read.window.complete)`, 'The explicit refresh reads the new group capability')
      assert.deepEqual(newHeader.window.group, { id: issued.id, revision: newParent.group.revision, count: newParent.group.count, offset: 0 })
      assert.notEqual(newHeader.window.id, header.window.id)
      assert.equal(newHeader.integrity.records.length, 1)
      assert.deepEqual(newHeader.integrity.records[0].reference, reference)
      assert.notEqual(newHeader.integrity.records[0].revision, header.integrity.records[0].revision)
      assert.equal(newHeader.integrity.records[0].revision, write.updated.revision)
      const groupRelease = await released(header.window.id)
      await ready(`${stepNode}?.isConnected && Number(${rulerTrack}.getAttribute('aria-valuemax')) === ${oldCount + 1}`, 'The accepted new headers return the point to the time ruler')
      if (await read(`${toggle}.getAttribute('aria-expanded')`) === 'false') await click(toggle)
      await ready(`${stepNode}.querySelector('.wf-native-process__body').textContent.includes(${JSON.stringify(refreshedPayload)})`, 'The updated step displays its new original body')
      const nextOriginal = await read(`readingProof.reads.findLast(read => read.window.anchor?.record.source.recordId === ${JSON.stringify(integrityCapturedId)})`)
      assert.deepEqual(nextOriginal.window.anchor, { record: reference, revision: newHeader.integrity.records[0].revision, frontier: newHeader.window.checkpoint })
      assert.deepEqual(nextOriginal.input.anchor, nextOriginal.window.anchor)
      const nextRelease = await released(nextOriginal.window.id)
      assert.deepEqual(await read(`readingProof.consumer()?.accepted`), newParent.accepted, 'Releasing group and detail children leaves the accepted parent in place')
      result.rulerVersion = { write, evidence: newParent.evidence, previous: header.window.group, current: newHeader.window.group,
        groupRelease, anchor: nextOriginal.window.anchor, nextRelease }
    }
    const beforeReturn = await read(`({ ...${tailGeometry}, eventIndex: readingProof.events.length })`)
    const wheel = await read(`(()=>{const f=document.querySelector('.activity-feed'),r=f.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,deltaY:-f.clientHeight}})()`)
    await native('Input.dispatchMouseEvent', { type: 'mouseMoved', x: wheel.x, y: wheel.y })
    await native('Input.dispatchMouseEvent', { type: 'mouseWheel', ...wheel, deltaX: 0 })
    const motion = await ready(`readingProof.events.slice(${beforeReturn.eventIndex}).find(event =>
      (event.type==='scroll'||event.type==='wheel'&&event.detail.trusted&&event.detail.deltaY===${wheel.deltaY}) &&
      event.top<${beforeReturn.scrollTop}&&event.height===${beforeReturn.scrollHeight})`, 'The native wheel moves the original viewport before the long body changes its height')
    // Presenting a long earlier body can advance scrollTop while keeping the
    // reader away from the same tail. Compare distance in the current layout.
    const away = await ready(`(()=>{const t=${tailGeometry},n=document.querySelector('.activity-feed__jump');return t.tailDistance>${Math.max(0, beforeReturn.tailDistance)}+2&&n?.isConnected&&n.checkVisibility()&&!n.disabled&&n.getAttribute('aria-disabled')!=='true'?t:null})()`, 'Native upward reading exposes the original Current control')
    result.returnToCurrent = { before: beforeReturn, wheel, motion, away }
    await click('document.querySelector(".activity-feed__jump")')
    await ready(`(()=>{const t=${tailGeometry};return !t.consumer?.held&&t.tailDistance<=2})()`, 'Current returns the original accepted reading window to its tail')
    result.current = await read(tailGeometry)
  } finally {
    result.nativeInputs = await read(`(()=>{for(const type of ['keydown','keyup','input','wheel'])document.removeEventListener(type,integrityObserve,true);return integrityInputs})()`)
  }
  assert.ok(result.nativeInputs.length > 0 && result.nativeInputs.every(event => event.trusted))
  assert.ok(result.nativeInputs.some(event => event.type === 'keydown' && event.key === 'f' && event.meta))
  assert.ok(result.nativeInputs.some(event => event.type === 'input'))
  const wheels = result.nativeInputs.filter(event => event.type === 'wheel')
  assert.equal(wheels.length, 1, 'Current follows exactly one native upward wheel')
  assert.ok(wheels[0].deltaY === result.returnToCurrent.wheel.deltaY && wheels[0].inFeed && wheels[0].inPath, 'The original feed receives the exact trusted upward wheel before Current')
  return result
}
