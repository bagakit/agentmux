import assert from 'node:assert/strict'
import { integrityCode } from './scene.mjs'
import { fixtureEpoch } from '../../../../../test/fixture-values.mjs'

export const integrityPayload = 'integrity captured original payload'
export const integrityCapturedId = 'integrity-captured-tool'
const beforeCapturedId = 'integrity-captured-before', afterCapturedId = 'integrity-captured-after'
const integrityRecordedAt = fixtureEpoch(1, 96, 500)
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
  const groups = page.items.flatMap(entry => entry.kind === 'group' && entry.group.sources.includes('captured') ? [entry.group] : [])
  const records = page.items.flatMap(entry => entry.kind === 'item' ? entry.item.records : [])
    .filter(record => record.reference?.source.kind === 'captured' && record.reference.source.recordId === integrityCapturedId)
    .map(({ reference, revision, original }) => ({ reference, revision, kind: original.kind }))
  return { groups, records }
}

/** The existing private App and original Core records; all actions use native
 * input. DOM access observes the real result and prepares focus, not handlers. */
export async function exerciseIntegrity({ read, click, shot, until, native, append, appendRow, phase }) {
  const result = { nativeInputs: [], query: null, navigation: [], captured: null, follow: null }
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
  await read(`(()=>{const feed=document.querySelector('.activity-feed');window.integrityInputs=[];window.integrityObserve=e=>integrityInputs.push({type:e.type,trusted:e.isTrusted,key:e.key??null,meta:e.metaKey??false,target:e.target?.tagName,...(e.type==='wheel'?{deltaY:e.deltaY,inFeed:feed.contains(e.target),inPath:e.composedPath().includes(feed)}:{})});for(const type of ['keydown','keyup','input','wheel'])document.addEventListener(type,integrityObserve,true)})()`)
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
    const locate = selector => `document.querySelector(${JSON.stringify(selector)})`
    const track = locate('.activity-ruler__track')
    await read(`${track}.focus({preventScroll:true})`)
    await key('Home', 'Home', 36)
    const start = await read(`${track}.getAttribute('aria-valuenow')`)
    await key('End', 'End', 35)
    const end = await read(`({value:${track}.getAttribute('aria-valuenow'),max:${track}.getAttribute('aria-valuemax'),focused:document.activeElement===${track}})`)
    assert.ok(Number(end.max) > 1 && end.value === end.max && end.value !== start && end.focused, 'Native keyboard navigation traverses the already accepted ruler points and keeps focus')
    result.ruler = { start, end }

    const groupCandidates = await read(`(() => {
      const accepted = readingProof.consumer()?.accepted;
      const groups = new Map(readingProof.reads.filter(read => read.window.id === accepted?.id && read.window.revision <= accepted.revision)
        .flatMap(read => read.integrity.groups.map(group => [group.id, group])));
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
      original:${locate(group)}.textContent.includes(${JSON.stringify(integrityPayload)})})`)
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
    assert.deepEqual(await requests(), [request(header.input)], 'Revealing a header starts only the original group request and no body read')

    const view = `(() => {
      const node=${stepNode},body=node?.querySelector('.wf-native-process__body'),feed=${locate('.activity-feed')};
      const r=body?.getBoundingClientRect(),v=feed.getBoundingClientRect();
      return body?.checkVisibility()&&r.height>0&&r.bottom>v.top&&r.top<v.bottom&&body.textContent.includes(${JSON.stringify(integrityPayload)})
        ? {body:body.textContent,source:node.dataset.messageSourceKey} : null;
    })()`
    await click(toggle)
    const first = await ready(view, 'The exact captured original payload is visible in its own expanded step')
    const original = await read(`readingProof.reads.findLast(read => read.window.anchor?.record.source.recordId === ${JSON.stringify(integrityCapturedId)})`)
    assert.deepEqual(original.input.anchor, { record: reference, revision: header.integrity.records[0].revision, frontier: header.window.checkpoint })
    assert.deepEqual(original.window.anchor, original.input.anchor)
    assert.equal(await read(`document.activeElement===${toggle}`), true, 'Opening the original payload preserves its step control focus')
    await read(`window.integrityCapturedOriginal=${stepNode}`)
    await shot('group-captured')
    await click(heading)
    await ready(`${heading}.getAttribute('aria-expanded') === 'false'`)
    await click(heading)
    const reopened = await ready(view, 'Reopening the same process restores its previously presented original')
    const sameNode = await read(`${stepNode}===integrityCapturedOriginal`)
    assert.equal(sameNode, true)
    assert.deepEqual(reopened, first)
    await shot('group-reopened')
    await read(`document.querySelector('.reading-find__content').focus({preventScroll:true})`)
    await key('f', 'KeyF', 70, 4)
    await ready(`document.activeElement===document.querySelector('.reading-find__tools input')`)
    const payloadCount = await query(integrityPayload)
    assert.equal(payloadCount.total, 1, 'The shared captured payload is searchable once under its original record')
    await key('Enter', 'Enter', 13)
    await ready(`(()=>{const h=[...CSS.highlights].find(([name])=>name.endsWith('-current'));return h&&[...h[1]].some(r=>r.toString()===${JSON.stringify(integrityPayload)}&&r.startContainer.parentElement.closest(${JSON.stringify(step)})===integrityCapturedOriginal)})()`, 'Find highlights the exact captured tool payload')
    await shot('find-captured')
    await key('Escape', 'Escape', 27)
    await ready(`!document.querySelector('.reading-find__tools')&&document.activeElement===integrityOpener`)
    assert.deepEqual(await requests(), [request(header.input), request(original.input)], 'Opening, reopening, and finding the captured record reads only its group and its exact original')
    result.captured = { initial, first, reopened, sameNode, payloadCount, group: header.window.group, anchor: original.window.anchor }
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
