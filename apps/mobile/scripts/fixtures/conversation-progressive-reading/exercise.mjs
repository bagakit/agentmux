import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import { exerciseProcessGap, exerciseTieredReading, tierGapScene } from '../../../../desktop/scripts/fixtures/conversation-progressive-reading/tiered-reading.mjs'
import { beginAnchorSample } from '../../../../desktop/scripts/fixtures/conversation-progressive-reading/anchor-sample.mjs'
import { appendRow, sceneRows } from '../../../../desktop/scripts/fixtures/conversation-progressive-reading/scene.mjs'
import { connectAgentMuxRpc, AgentMuxError } from '@agentmux/core'
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const draft='保留这份移动端尚未发送的阅读反馈。'

// Runs in Chromium. A multi-screen body can intersect the feed while the
// selected line is far outside it. Never move the reader to repair a miss.
function mobileLine(feed, body, action, ending) {
  if (!body?.isConnected || !feed.contains(body)) return null
  const bounds = feed.getBoundingClientRect(), selection = getSelection()
  const inspect = range => {
    const node = range.startContainer, parent = node.parentElement
    if (!body.contains(node) || !parent.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return null
    const [rect, extra] = range.getClientRects()
    if (!rect || extra || !rect.width || !rect.height || rect.top < bounds.top || rect.bottom > bounds.bottom ||
      rect.left < bounds.left || rect.right > bounds.right) return null
    const y = rect.top + rect.height / 2
    if (![.1,.5,.9].every(f => document.elementFromPoint(rect.left + rect.width*f, y) === parent)) return null
    return {text:range.toString(), start:range.startOffset, end:range.endOffset, line:rect.toJSON(),
      bodyTop:body.getBoundingClientRect().top, recordId:body.closest('[data-native-record-id]').dataset.nativeRecordId,
      source:body.closest('[data-message-source-key]')?.dataset.messageSourceKey}
  }
  if (action === 'inspect') {
    const original = window.originalMobileSelection, range = selection.rangeCount === 1 && selection.getRangeAt(0)
    if (!range || range.startContainer !== original.node || range.endContainer !== original.node) return null
    return inspect(range)
  }
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT), range = document.createRange()
  if (action === 'tail') {
    let node = walker.lastChild()
    while (node && !node.data.trim()) node = walker.previousNode()
    if (node?.data.trim() !== ending) return null
    range.selectNodeContents(node)
    while (!range.collapsed && range.getClientRects().length > 1) range.setStart(node,range.startOffset+1)
    return inspect(range)
  }
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const box = node.parentElement.getBoundingClientRect()
    if (box.bottom <= bounds.top || box.top >= bounds.bottom) continue
    for (let start = 0; start + 12 <= node.length; start += 12) {
      range.setStart(node,start); range.setEnd(node,start+12)
      const line = inspect(range)
      if (!line?.text.trim()) continue
      selection.removeAllRanges(); selection.addRange(range)
      window.originalMobileSelection = {node,body}
      return line
    }
  }
  return null
}

// Run in Chromium so the original DOM identities survive layout and input dispatch.
function prepareProcessTap(current, next) {
  const feed = document.querySelector('.mobile-conversation__reading')
  const original = originalMobileSelection.body.closest('[data-native-record-id]')
  const records = [...feed.querySelectorAll('[data-native-record-id]')]
  const record = id => records.find(node => node.dataset.nativeRecordId === id)
  if (!records.includes(original) || !current.includes(original.dataset.nativeRecordId)) throw Error('The copied original left the reading frame')
  // A bounded window can start with an answer whose question and process precede the cut.
  const partialHead = original === records[0] && original === record(current[1]) && !record(current[0])
  const pair = partialHead ? next : current
  const [question,answer] = pair.map(record)
  if (!question || !answer || records[records.indexOf(question)+1] !== answer ||
    (partialHead && question !== records[1]) || [question,answer].some(node => node.dataset.nativeSource !== original.dataset.nativeSource))
    throw Error('Missing adjacent original question and answer for the selected process')
  const headings = [...feed.querySelectorAll('[data-conversation-process-group] button.wf-head[aria-expanded="false"]')]
    .filter(node => (question.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      (node.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING) && node.checkVisibility() && !node.closest('[inert]'))
  if (headings.length !== 1) throw Error('The original reading frame must offer one reachable folded process for this turn')
  const [button] = headings, group = button.closest('[data-conversation-process-group]').dataset.conversationProcessGroup
  button.dataset.mobileProofProcess = 'true'
  button.scrollIntoView({block:'center'})
  return new Promise(resolve => {
    let previous, stable = 0, frames = 0
    function measure() {
      const r = button.getBoundingClientRect(), bounds = feed.getBoundingClientRect()
      const x = r.left+r.width/2, y = r.top+r.height/2
      const hit = button.contains(document.elementFromPoint(x,y))
      const mounted = [question,answer].every(node => node.isConnected &&
        node.querySelector('.log-turn__body:not(.conversation-progressive-body__placeholder)')?.checkVisibility())
      const layout = [r.left,r.top,r.width,r.height,feed.scrollTop,feed.scrollHeight,
        question.getBoundingClientRect().top,answer.getBoundingClientRect().top]
      const ready = mounted && hit && button.isConnected && !button.disabled && r.top >= bounds.top && r.bottom <= bounds.bottom
      stable = !ready ? 0 : previous?.every((value,i) => value === layout[i]) ? stable+1 : 1
      previous = layout
      if (++frames < 240 && stable < 3) return requestAnimationFrame(measure)
      const events = [], controller = new AbortController()
      const observe = event => {
        const {clientX,clientY} = event.changedTouches?.[0] ?? event
        events.push({type:event.type,trusted:event.isTrusted===true,target:button.contains(event.target),
          hit:button.contains(document.elementFromPoint(clientX,clientY)),x:clientX,y:clientY,top:button.getBoundingClientRect().top})
      }
      for (const type of ['touchstart','touchend','touchcancel','click'])
        document.addEventListener(type,observe,{capture:true,passive:true,signal:controller.signal})
      window.mobileProcessTap = {events,finish(){controller.abort();return events}}
      resolve({pair,partialHead,group,frames,stable,mounted,hit,layout,x,y})
    }
    requestAnimationFrame(measure)
  })
}

export async function runMobile({BrowserWindow,setup,evidence,phase,scene,preload,appendDuringSelection,readingPattern=false,tiered=false}) {
  const mobile=setup.mobile??setup
  const result={passed:false,scene,phase,images:[],samples:[],operations:[],errors:[],boundary:'Actual MobileConversationSurface → original Hosted SDK → private IPC transport bridge → original authenticated HTTP RPC → shared Core and Run in private Chromium. No physical phone or Relay claim.'}
  const win=new BrowserWindow({width:390,height:844,show:false,webPreferences:{preload,nodeIntegration:false,contextIsolation:true,sandbox:true,offscreen:true,backgroundThrottling:false,partition:'persist:conversation-progressive-mobile'}})
  const channel='reading-mobile:rpc', controllers=new Map(), readers=new Map()
  let rpc
  const dispose=async()=>{for(const controller of controllers.values())controller.abort();controllers.clear();readers.clear();await rpc?.dispose();rpc=undefined}
  const failure=error=>({agentMux:error instanceof AgentMuxError,fields:{...error,name:error.name,message:error.message,stack:error.stack}})
  const dispatch=async(event,operation,...args)=>{
    assert.equal(event.sender.id,win.webContents.id,'Only the exact private Mobile renderer owns this transport')
    if(operation==='connect'){
      const [url,token]=args;assert.equal(url,mobile.url);assert.equal(token,mobile.token)
      await dispose();rpc=await connectAgentMuxRpc({endpoint:{transport:'http',url,token}});return
    }
    if(operation==='dispose')return dispose()
    if(operation==='cancel'){
      const [id]=args;controllers.get(id)?.abort();controllers.delete(id)
      const reader=readers.get(id);readers.delete(id);await reader?.dispose();return
    }
    assert.ok(rpc,'The original authenticated HTTP transport is connected')
    assert.ok(operation==='call'||operation==='subscribe','Known private transport operation')
    const [method,params,id,options]=args,controller=new AbortController();controllers.set(id,controller)
    if(operation==='call'){
      try{return await rpc.call(method,params,{...options,signal:controller.signal})}finally{controllers.delete(id)}
    }
    const send=(kind,value)=>{if(!win.isDestroyed())win.webContents.send('reading-mobile:rpc-event',id,kind,value)}
    try{const reader=await rpc.subscribe(method,params,{...options,signal:controller.signal,
      onInitial:value=>send('initial',value),onEvent:value=>send('event',value),onEnd:error=>send('end',error?failure(error):undefined)})
      readers.set(id,reader)
    }catch(error){controllers.delete(id);throw error}
  }
  ipcMain.handle(channel,async(...args)=>{
    try{return {ok:true,value:await dispatch(...args)}}catch(error){return {ok:false,error:failure(error)}}
  })
  const read=code=>win.webContents.executeJavaScript(code)
  const until=async(code,label=code)=>{for(let i=0;i<240;i++){const result=await read(code);if(result)return result;await pause(35)}throw Error('Original Mobile condition absent: '+label)}
  const sample=async name=>{await pause(80);const state=await read(`(()=>{const feed=document.querySelector('.mobile-conversation__reading'),bounds=feed.getBoundingClientRect();return {facts:mobileReading.facts(),nodes:feed.querySelectorAll('*').length,bodies:feed.querySelectorAll('.log-turn__body:not(.conversation-progressive-body__placeholder)').length,markdown:feed.querySelectorAll('[data-markdown-root],.md-paragraph').length,scroll:{top:feed.scrollTop,height:feed.scrollHeight,client:feed.clientHeight},visible:[...feed.querySelectorAll('[data-native-record-id]')].filter(n=>{const r=n.getBoundingClientRect();return r.bottom>bounds.top&&r.top<bounds.bottom}).map(n=>n.getAttribute('data-native-record-id')),editor:document.querySelector('[contenteditable=true]')?.textContent,overflow:document.querySelector('.mobile-app').scrollWidth>document.querySelector('.mobile-app').clientWidth}})()`);result.samples.push({name,...state});return state}
  const capture=async name=>{const file=`${scene}-${phase}-mobile-${name}.png`;await writeFile(join(evidence,file),(await win.webContents.capturePage()).toPNG());result.images.push(file)}
  const touchAt=async point=>{
    await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:point.x,y:point.y,radiusX:1,radiusY:1,force:1,id:1}]})
    await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  }
  const tap=async (selector,block='nearest')=>{
    await read(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block:${JSON.stringify(block)}})`)
    const point=await until(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});if(!node)return null;const r=node.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;const hit=document.elementFromPoint(x,y);return hit===node||node.contains(hit)?{x,y,disabled:!!node.disabled}:null})()`, 'The original control accepts a native hit: '+selector)
    assert.equal(point.disabled,false)
    await touchAt(point);await pause(90)
    result.operations.push({type:'tap',selector})
  }
  const button=async label=>{const id=await read(`(()=>{const n=[...document.querySelectorAll('.mobile-conversation button')].find(n=>n.getClientRects().length&&(n.textContent.trim()===${JSON.stringify(label)}||n.getAttribute('aria-label')===${JSON.stringify(label)}));if(!n)throw Error('Original named button absent: '+${JSON.stringify(label)});n.dataset.mobileProofControl='active';return '[data-mobile-proof-control=active]'})()`);try{await tap(id)}finally{await read(`document.querySelector('[data-mobile-proof-control=active]')?.removeAttribute('data-mobile-proof-control')`)}}
  try {
    win.webContents.on('console-message',event=>{if(event.level==='error')result.errors.push({kind:'console',message:event.message})})
    win.webContents.on('preload-error',(_event,_path,error)=>result.errors.push({kind:'preload',message:error.message,stack:error.stack}))
    await win.loadURL(new URL('mobile/index.html',mobile.url).href)
    win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1})
    // A hidden window can change activeElement without delivering focus events.
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
    assert.equal(await read('document.hasFocus()'),true)
    await until('typeof mountOriginalMobile==="function"')
    await read(`mountOriginalMobile(${JSON.stringify({...mobile,tiered,scene})})`)
    await until('!!document.querySelector(".mobile-conversation [contenteditable=true]")&&!!document.querySelector("[data-native-record-id]")','original Surface records and Composer')
    await until('mobileReading.facts().session?.agentSessionId==='+JSON.stringify(mobile.agentSessionId),'original SID')
    const initial=await sample('initial')
    const latestNativeId=await read(`[...document.querySelectorAll('.mobile-conversation__reading [data-native-record-id]')].at(-1)?.dataset.nativeRecordId`)
    assert.equal(typeof latestNativeId,'string','The original current window exposes its latest native record')
    assert.equal(initial.facts.owner.runtimeId,mobile.runtimeId)
    if (readingPattern) {
      const start = await read(`(() => {
        const feed=document.querySelector('.mobile-conversation__reading'), bounds=feed.getBoundingClientRect();
        for (const part of [.35, .45, .55]) {
          const x=bounds.left+bounds.width*.4, y=bounds.top+bounds.height*part;
          if (feed.contains(document.elementFromPoint(x,y))) return {x,y};
        }
        throw Error('No native hit belongs to the original Mobile reader');
      })()`)
      const touch = (type, y) => win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',
        { type, touchPoints: y === undefined ? [] : [{ x: start.x, y, id: 1 }] })
      await touch('touchStart', start.y)
      for (let frame = 1; frame <= 10; frame++) await touch('touchMove', start.y + 24 * frame)
      await touch('touchEnd')
      await until(`(() => { const feed=document.querySelector('.mobile-conversation__reading'); return feed.scrollHeight-feed.clientHeight-feed.scrollTop>64 })()`, 'normal touch gesture leaves the live tail')
      await capture('current')
      const finish = await beginAnchorSample(read, win.webContents.debugger, '.mobile-conversation__reading')
      const ordinary = await appendDuringSelection('seed-anchor-sample')
      const receipt = await until(`(() => {
        const receipts=mobileReading.facts().conversationReads, id=${JSON.stringify(ordinary.recordId)};
        const recorded=receipts.findLast(r=>r.hostId==='local'&&r.agentSessionId===${JSON.stringify(mobile.agentSessionId)}&&r.nativeIds.includes(id));
        return recorded && [...document.querySelectorAll('.mobile-conversation__reading [data-native-record-id]')].some(n=>n.dataset.nativeRecordId===id) && recorded;
      })()`, 'The original accepted native append reaches its unchanged mobile reading section')
      await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      result.anchorSample = { ...await finish(), recordId: ordinary.recordId, receipt }
      await capture('ordinary-append')
      result.passed = true
      return result
    }
    if (phase === 'seed') {
      await tap('.mobile-conversation [contenteditable=true]');win.webContents.insertText(draft)
    }
    await until('document.querySelector("[contenteditable=true]").textContent==='+JSON.stringify(draft),
      phase === 'seed' ? 'the original draft edit' : 'the original device draft restored without refilling')
    result.draftStorage = await read('mobileReading.confirmDraftStorage()')
    assert.equal(result.draftStorage.confirmed, true, 'The original storage owner acknowledged already-requested saves')
    assert.deepEqual(result.draftStorage.drafts.map(([, text]) => text), [draft])
    if (tiered) {
      const exercise = scene === tierGapScene ? exerciseProcessGap : exerciseTieredReading
      result.tiered = await exercise({ read, ready: until, shot: capture, scene,
        click: tap, feed: '.mobile-conversation__reading', reads: 'mobileReading.facts().conversationReads' })
      assert.equal(await read('document.querySelector(".mobile-conversation [contenteditable=true]").textContent'), draft)
      assert.equal(await read(`(() => {
        const glyph = document.querySelector('[data-conversation-process-group] .wf-head [data-semantic-icon] use');
        return Boolean(glyph && document.getElementById(glyph.getAttribute('href').slice(1)));
      })()`), true, 'The original theme sprite resolves disclosure controls')
      assert.ok(!result.errors.some(error => error.message.includes('Failed to load module script')), 'Original worker modules must load in the proof artifact')
      result.passed = true
      return result
    }
    const latest = appendRow(scene, `desktop-${phase}`).payload
    assert.equal(latestNativeId,latest.id,'Mobile opens at the exact Desktop append for this phase')
    await capture('current')
    for(let demand=0;demand<3;demand++){
      await until(`document.querySelector('.mobile-reading-action')?.disabled===false`, 'The original Earlier control is ready')
      const before=await read(`(()=>{const receipts=mobileReading.facts().conversationReads,source=receipts.findLast(r=>r.hostId==='local'&&r.agentSessionId===${JSON.stringify(mobile.agentSessionId)}&&r.complete);return {ids:[...document.querySelectorAll('[data-native-record-id]')].map(n=>n.dataset.nativeRecordId),started:performance.now(),windowId:source?.windowId,revision:source?.revision,olderCursor:source?.olderCursor,receiptCount:receipts.length}})()`)
      assert.equal(typeof before.olderCursor,'string','The original accepted source supplies the next older cursor')
      await button('更早消息')
      const progress=await until(`(()=>{
          const before=${JSON.stringify(before)},facts=mobileReading.facts(),ids=[...document.querySelectorAll('[data-native-record-id]')].map(n=>n.dataset.nativeRecordId);
          const own=r=>r.hostId==='local'&&r.agentSessionId===${JSON.stringify(mobile.agentSessionId)};
          const receipts=facts.conversationReads.slice(before.receiptCount);
          const receipt=receipts.find(r=>own(r)&&r.method==='readAgentConversation'&&r.finished>before.started&&
            r.earlierWindow&&own(r.earlierWindow)&&r.earlierWindow.windowId===before.windowId&&r.earlierWindow.revision>=before.revision&&
            r.earlierWindow.cursors.includes(r.requestCursor)&&r.windowId===r.earlierWindow.windowId&&r.revision>=r.earlierWindow.revision);
          const complete=receipt&&receipts.find(r=>own(r)&&r.windowId===receipt.windowId&&r.revision===receipt.revision&&r.complete);
          const originalId=receipt&&receipts.filter(r=>own(r)&&r.windowId===receipt.windowId&&r.revision===receipt.revision).flatMap(r=>r.nativeIds).find(id=>!before.ids.includes(id)&&ids.includes(id));
          return complete&&originalId?{windowId:receipt.windowId,revision:receipt.revision,requestCursor:receipt.requestCursor,originalId}:null;
        })()`, 'The Earlier tap finishes its original source read and presents a new original record')
      result.operations.push({type:'earlier-readable',demand,mode:'manual',receipt:progress,latency:await read('performance.now()')-before.started})
      await sample('earlier-'+demand)
    }
    await capture('earlier')
    const beforeCurrent=await read('({started:performance.now(),receiptCount:mobileReading.facts().conversationReads.length})')
    await tap('.mobile-reading-latest')
    const held = '.mobile-conversation__reading .conversation-native-thread > p.conversation-metrics__notice[role="status"]'
    const ending = latest.content[0].text.split('\n\n').at(-1)
    const currentSource=(id,from,cut)=>`
      const facts=mobileReading.facts(),receipts=facts.conversationReads.slice(${from}),id=${JSON.stringify(id)},cut=${JSON.stringify(cut)};
      const own=r=>r.hostId==='local'&&r.agentSessionId===${JSON.stringify(mobile.agentSessionId)};
      const complete=receipts.findLast(r=>own(r)&&r.complete&&r.nativeCut&&(!cut||r.nativeCut===cut)&&receipts.some(page=>
        own(page)&&page.windowId===r.windowId&&page.revision<=r.revision&&page.nativeIds.includes(id)));
      if(!complete)return null;`
    const currentProgress=(id,from=0,cut=null)=>`(()=>{
      ${currentSource(id,from,cut)}
      if(document.querySelector(${JSON.stringify(held+', .mobile-reading-latest')}))return null;
      const feed=document.querySelector('.mobile-conversation__reading');
      const last=[...feed.querySelectorAll('[data-native-record-id]')].at(-1);
      const pending=facts.reads.some(r=>!r.finished&&r.method==='runtime.invoke'&&['readAgentConversation','readConversationChanges'].includes(r.params?.invocation?.method)&&own(r.params.invocation.args[0]));
      const line=!pending&&last?.dataset.nativeRecordId===id&&feed.scrollHeight-feed.clientHeight-feed.scrollTop<=2&&
        (${mobileLine})(feed,last.querySelector('.log-turn__body'),'tail',${JSON.stringify(ending)});
      return line?{windowId:complete.windowId,revision:complete.revision,complete:complete.complete,nativeCut:complete.nativeCut,anchor:complete.anchor,navigation:complete.navigation,originalId:id,line,
        mode:facts.conversationReads.slice(${beforeCurrent.receiptCount}).some(r=>own(r)&&r.requestCursor===null)?'refreshed':'retained-live-frame',tailDistance:feed.scrollHeight-feed.clientHeight-feed.scrollTop}:null;
    })()`
    const current=await until(currentProgress(latestNativeId),'the actual Current action presents its complete original current frame at the tail')
    assert.equal(current.anchor,null,'The complete Core window is not anchored in historical mode')
    assert.equal(current.navigation.newer,null,'The complete Core window already contains its current tail')
    result.operations.push({type:'current-readable',receipt:current})
    await sample('current-before-selection')
    await read(`(()=>{
      const feed=document.querySelector('.mobile-conversation__reading');
      const bodies=[...feed.querySelectorAll('[data-native-record-id] .log-turn__body:not(.conversation-progressive-body__placeholder)')]
        .filter(b=>b.checkVisibility()&&b.textContent.trim().length>14);
      const body=bodies.find(b=>b.clientHeight>feed.clientHeight)??bodies[0];
      if(!body)throw Error('No original readable body');
      body.scrollIntoView({block:'center'});
      return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
    })()`)
    const selected=await until(`(()=>{
      const feed=document.querySelector('.mobile-conversation__reading'),bounds=feed.getBoundingClientRect();
      const jump=document.querySelector('.mobile-reading-latest')?.getBoundingClientRect();
      if(!jump?.height||jump.top<bounds.bottom)return null;
      for(const b of feed.querySelectorAll('[data-native-record-id] .log-turn__body:not(.conversation-progressive-body__placeholder)')){
        const r=b.getBoundingClientRect();
        if(r.top>=bounds.bottom||r.bottom<=bounds.top)continue;
        const line=(${mobileLine})(feed,b,'select');
        if(line)return line;
      }
    })()`,'A visible original line can be selected without overlap from the Mobile latest control')
    assert.ok(selected.source&&selected.recordId)
    const inspect=`(${mobileLine})(document.querySelector('.mobile-conversation__reading'),originalMobileSelection.body,'inspect')`
    assert.deepEqual(await read(inspect),selected,'Selection starts on the exact original line')
    assert.equal(typeof appendDuringSelection,'function','The original source append is required')
    const before=await read('({started:performance.now(),nativeCut:mobileReading.facts().conversationReads.at(-1)?.nativeCut})')
    const {recordId}=await appendDuringSelection()
    assert.equal(typeof recordId,'string','The append returns its original source record identity')
    const appendProgress=`(()=>{
      const receipts=mobileReading.facts().conversationReads,own=r=>r.hostId==='local'&&r.agentSessionId===${JSON.stringify(mobile.agentSessionId)};
      const complete=receipts.findLast(r=>own(r)&&r.finished>${before.started}&&r.windowId===${JSON.stringify(current.windowId)}&&r.complete&&r.nativeCut!==${JSON.stringify(before.nativeCut)});
      if(!complete)return null;
      const pages=receipts.filter(r=>own(r)&&r.finished>${before.started}&&r.windowId===complete.windowId&&r.revision===complete.revision);
      const receipt=pages.find(r=>r.nativeIds.includes(${JSON.stringify(recordId)}));
      return receipt?{receipt,complete,pages}:null;
    })()`
    await until(`!!${appendProgress}`,'the live original Surface reader completes the appended source frame with its exact record identity and changed native cut')
    const {receipt:appendReceipt,complete:appendComplete,pages:appendPages}=await read(appendProgress)
    const during=await sample('selection');await capture('selection')
    const retained=await read(inspect)
    assert.equal(during.editor,draft)
    assert.equal(during.facts.selection,selected.text)
    assert.ok(retained&&Math.abs(retained.line.top-selected.line.top)<=2&&Math.abs(retained.bodyTop-selected.bodyTop)<=2,
      'The original selected Mobile line stays visible, hittable and in place')
    assert.deepEqual({...retained,line:selected.line,bodyTop:selected.bodyTop},selected,'Selection retains both endpoints, text and original source')
    result.operations.push({type:'selection-retained',appendReceipt,appendComplete,appendPages,appendedRecordId:recordId,priorNativeCut:before.nativeCut,originalNode:true,originalText:true,originalAnchor:true,selected,retained})
    await read('getSelection().removeAllRanges()')
    await until(`[...document.querySelectorAll('.mobile-conversation__reading [data-native-record-id]')].some(n=>n.dataset.nativeRecordId===${JSON.stringify(recordId)})`,'the original appended native record is presented after the selection releases')
    result.operations.push({type:'append-presented',recordId,windowId:appendReceipt.windowId,revision:appendReceipt.revision})
    const copyMenu=await read(`(()=>{
      const trigger=originalMobileSelection.body.closest('[data-message-id]')?.querySelector('.conversation-actions-trigger');
      if(!trigger)return false;
      trigger.dataset.mobileProofCopyMenu='true';return true;
    })()`)
    assert.equal(copyMenu,true,'The original long message has its own touch action menu')
    await tap('[data-mobile-proof-copy-menu=true]','center')
    await until(`(()=>{
      const trigger=document.querySelector('[data-mobile-proof-copy-menu=true]');
      const panel=trigger?.getAttribute('aria-controls')&&document.getElementById(trigger.getAttribute('aria-controls'));
      const copy=[...(panel?.querySelectorAll('[role="menuitem"]')??[])].find(item=>item.textContent.trim()==='复制完整消息');
      if(!copy)return null;
      copy.dataset.mobileProofCopy='true';return true;
    })()`, 'The exact original touch menu offers whole-message Copy')
    const copiesBefore=await read('mobileReading.facts().copies.length')
    await tap('[data-mobile-proof-copy=true]')
    await until(`mobileReading.facts().copies.length===${copiesBefore}+1&&document.querySelector('[data-mobile-proof-copy-menu=true]')?.getAttribute('aria-expanded')==='false'`,'The original menu closes and confirms one copy')
    const copied=await read('mobileReading.facts().copies.at(-1)');assert.ok(copied.includes(selected.text));result.operations.push({type:'copy',characters:copied.length,selectedOriginalIncluded:true,privateClipboardSink:true})
    const turns=new Map()
    for(const {payload} of sceneRows(scene)) if(payload.type==='message'){
      const turn=payload.internal_chat_message_metadata_passthrough.turn_id
      if(!turns.has(turn))turns.set(turn,[])
      turns.get(turn).push(payload.id)
    }
    const pairs=[...turns.values()],index=pairs.findIndex(pair=>pair.includes(selected.recordId))
    assert.ok(index>=0,'The copied original belongs to the controlled native conversation')
    const processTap={type:'tap',selector:'[data-mobile-proof-process=true]',original:pairs[index]}
    result.operations.push(processTap)
    const point=await read(`(${prepareProcessTap})(${JSON.stringify(pairs[index])},${JSON.stringify(pairs[index+1])})`)
    processTap.point=point
    try {
      assert.ok(point.group&&point.stable>=3,'The original folded process and its bodies settle with the exact hit')
      await touchAt(point)
      await until(`mobileProcessTap.events.some(event=>event.type==='click'||event.type==='touchcancel')`,'The original touch delivers its click')
    } finally { processTap.events=await read('mobileProcessTap.finish()') }
    assert.deepEqual(processTap.events.map(event=>event.type),['touchstart','touchend','click'])
    assert.ok(processTap.events.every(event=>event.trusted&&event.target&&event.hit),'Every native event hits the original process button')
    await until(`document.querySelector('[data-mobile-proof-process=true]')?.getAttribute('aria-expanded')==='true'`,'A native touch opens the original process')
    await sample('expanded-process');await capture('expanded-process')
    await tap('.mobile-reading-latest')
    assert.ok(appendComplete.nativeCut)
    const tail=async from=>{
      const receipt=await until(currentProgress(recordId,from,appendComplete.nativeCut),'The same appended native record and cut are visible at the current tail')
      assert.equal(receipt.anchor,null);assert.equal(receipt.navigation.newer,null)
      return receipt
    }
    const returned=await tail(0)
    await sample('returned-current');await capture('returned-current')
    await read('mobileReading.disconnect()')
    await until('mobileReading.facts().connection.state==="disconnected"')
    const disconnected=await sample('disconnected')
    assert.equal(disconnected.facts.session,null,'Disconnected ownership is unknown, not a replacement Session')
    assert.equal(disconnected.facts.sessionError?.code,'RUNTIME_UNAVAILABLE')
    assert.equal(disconnected.editor,draft)
    await capture('disconnected')
    const from=disconnected.facts.conversationReads.length
    await read('mobileReading.reconnect()')
    await until('mobileReading.facts().connection.state==="connected"&&mobileReading.facts().session?.agentSessionId==='+JSON.stringify(mobile.agentSessionId))
    // Release focus only after the reconnected reader has the complete append.
    // A late source refresh must not stand in for the focus release event.
    const pending=await until(`(()=>{
      ${currentSource(recordId,from,appendComplete.nativeCut)}
      const focus=document.querySelector('[data-mobile-proof-process=true]');
      if(document.querySelector(${JSON.stringify(held)}))return {held:true,focused:focus===document.activeElement,
        latest:!!document.querySelector('.mobile-reading-latest'),draft:document.querySelector('[contenteditable=true]').textContent};
      return (${currentProgress(recordId,from,appendComplete.nativeCut)})&&{held:false};
    })()`,'Reconnected reader completes the original append before focus can move')
    if(pending.held){
      assert.deepEqual(pending,{held:true,focused:true,latest:true,draft})
      await read(`(()=>{
        const process=document.activeElement, editor=document.querySelector('.mobile-conversation [contenteditable=true]')
        window.focusTransfer=[]
        process.addEventListener('focusout',()=>focusTransfer.push('process-out'),{once:true})
        editor.addEventListener('focusin',()=>focusTransfer.push('editor-in'),{once:true})
      })()`)
      await tap('.mobile-conversation [contenteditable=true]')
      await until(`document.activeElement===document.querySelector('.mobile-conversation [contenteditable=true]')`,'Native touch transfers focus to the original draft')
      result.focusTransfer=await read('window.focusTransfer')
      assert.deepEqual(result.focusTransfer,['process-out','editor-in'])
    }
    const reconnected=await tail(from)
    assert.equal(await read('document.querySelector("[contenteditable=true]").textContent'),draft)
    result.operations.push({type:'current-reconnected',returned,pending,reconnected})
    const final=await sample('reconnected');await capture('reconnected')
    assert.ok(await read(currentProgress(recordId,from,appendComplete.nativeCut)),'The confirmed tail remains readable after reconnection settles')
    assert.equal(final.overflow,false,'The actual Mobile Surface remains inside its viewport')
    assert.equal(final.facts.session.run.runId,initial.facts.session.run.runId,'Reconnection preserves the original Run')
    assert.equal(final.facts.reads.filter(e=>e.method==='runtime.invoke'&&['submitAgentPrompt','submitAgentInput','respondAgentInteraction','replySessionQuestion'].includes(e.params.invocation?.method)).length,0,'Reading and reconnecting never invent an input')
    result.passed=true
  } catch(error){result.failure={name:error.name,message:error.message,stack:error.stack};result.failureFacts=await read('mobileReading.facts()').catch(()=>null);result.failureText=await read('document.body.innerText').catch(()=>null);await capture('failure').catch(()=>{})}
  finally{await read('mobileReading.disconnect()').catch(()=>{});await dispose();ipcMain.removeHandler(channel);await win.webContents.session.flushStorageData();await writeFile(join(evidence,`${scene}-${phase}-mobile.json`),JSON.stringify(result,null,2));win.destroy()}
  assert.equal(result.passed,true,result.failure?.message)
  return result
}
