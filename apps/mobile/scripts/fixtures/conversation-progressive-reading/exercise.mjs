import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import { exerciseProcessGap, exerciseTieredReading, tierGapScene } from '../../../../desktop/scripts/fixtures/conversation-progressive-reading/tiered-reading.mjs'
import { beginAnchorSample } from '../../../../desktop/scripts/fixtures/conversation-progressive-reading/anchor-sample.mjs'
import { connectAgentMuxRpc, AgentMuxError } from '@agentmux/core'
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const draft='保留这份移动端尚未发送的阅读反馈。'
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
  const tap=async (selector,block='nearest')=>{
    await read(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block:${JSON.stringify(block)}})`)
    const point=await until(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});if(!node)return null;const r=node.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;const hit=document.elementFromPoint(x,y);return hit===node||node.contains(hit)?{x,y,disabled:!!node.disabled}:null})()`, 'The original control accepts a native hit: '+selector)
    assert.equal(point.disabled,false)
    await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:point.x,y:point.y,radiusX:1,radiusY:1,force:1,id:1}]})
    await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await pause(90)
    result.operations.push({type:'tap',selector})
  }
  const button=async label=>{const id=await read(`(()=>{const n=[...document.querySelectorAll('.mobile-conversation button')].find(n=>n.getClientRects().length&&(n.textContent.trim()===${JSON.stringify(label)}||n.getAttribute('aria-label')===${JSON.stringify(label)}));if(!n)throw Error('Original named button absent: '+${JSON.stringify(label)});n.dataset.mobileProofControl='active';return '[data-mobile-proof-control=active]'})()`);try{await tap(id)}finally{await read(`document.querySelector('[data-mobile-proof-control=active]')?.removeAttribute('data-mobile-proof-control')`)}}
  try {
    win.webContents.on('console-message',event=>{if(event.level==='error')result.errors.push({kind:'console',message:event.message})})
    win.webContents.on('preload-error',(_event,_path,error)=>result.errors.push({kind:'preload',message:error.message,stack:error.stack}))
    await win.loadURL(new URL('mobile/index.html',mobile.url).href)
    win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1})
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
    const currentProgress=`(()=>{
      const facts=mobileReading.facts(),receipts=facts.conversationReads;
      const own=r=>r.hostId==='local'&&r.agentSessionId===${JSON.stringify(mobile.agentSessionId)};
      const complete=receipts.findLast(r=>own(r)&&r.complete);
      if(!complete)return null;
      const acceptedOriginal=receipts.some(r=>own(r)&&r.windowId===complete.windowId&&r.revision<=complete.revision&&r.nativeIds.includes(${JSON.stringify(latestNativeId)}));
      const feed=document.querySelector('.mobile-conversation__reading'),presented=[...feed.querySelectorAll('[data-native-record-id]')].some(n=>n.dataset.nativeRecordId===${JSON.stringify(latestNativeId)});
      const pending=facts.reads.some(r=>!r.finished&&r.method==='runtime.invoke'&&['readAgentConversation','readConversationChanges'].includes(r.params?.invocation?.method)&&r.params.invocation.args[0].hostId==='local'&&r.params.invocation.args[0].agentSessionId===${JSON.stringify(mobile.agentSessionId)});
      return !pending&&presented&&feed.scrollHeight-feed.clientHeight-feed.scrollTop<=2&&acceptedOriginal?{windowId:complete.windowId,revision:complete.revision,complete:complete.complete,nativeCut:complete.nativeCut,anchor:complete.anchor,navigation:complete.navigation,originalId:${JSON.stringify(latestNativeId)},mode:receipts.slice(${beforeCurrent.receiptCount}).some(r=>own(r)&&r.requestCursor===null)?'refreshed':'retained-live-frame',tailDistance:feed.scrollHeight-feed.clientHeight-feed.scrollTop}:null;
    })()`
    await until(`!!${currentProgress}`,'the actual Current action presents its complete original current frame at the tail')
    const current=await read(currentProgress)
    assert.equal(current.anchor,null,'The complete Core window is not anchored in historical mode')
    assert.equal(current.navigation.newer,null,'The complete Core window already contains its current tail')
    result.operations.push({type:'current-readable',receipt:current})
    await sample('current-before-selection')
    await read(`(()=>{const f=document.querySelector('.mobile-conversation__reading');const b=[...f.querySelectorAll('.log-turn__body:not(.conversation-progressive-body__placeholder)')].find(n=>n.closest('[data-native-record-id]')&&n.textContent.trim().length>14);if(!b)throw Error('No original readable body');b.scrollIntoView({block:'center'});const walker=document.createTreeWalker(b,NodeFilter.SHOW_TEXT);let t;while(t=walker.nextNode())if(t.textContent.trim().length>14)break;if(!t)throw Error('No original text');const range=document.createRange();range.setStart(t,0);range.setEnd(t,12);getSelection().removeAllRanges();getSelection().addRange(range);window.originalMobileSelection={node:t,body:b,text:getSelection().toString()}})()`)
    await pause(100)
    const selected=await read(`(()=>{const b=originalMobileSelection.body.getBoundingClientRect(),f=document.querySelector('.mobile-conversation__reading').getBoundingClientRect();return {text:originalMobileSelection.text,top:b.top,visible:b.bottom>f.top&&b.top<f.bottom}})()`)
    assert.equal(selected.visible,true,'The live selection belongs to a visible original body')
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
    await sample('selection');await capture('selection')
    assert.equal(await read('getSelection().toString()'),selected.text)
    assert.equal(await read('originalMobileSelection.node.isConnected'),true)
    assert.equal(await read('originalMobileSelection.body.isConnected'),true)
    assert.ok(Math.abs(await read('originalMobileSelection.body.getBoundingClientRect().top')-selected.top)<=2,'The original selected Mobile anchor remains in place')
    result.operations.push({type:'selection-retained',appendReceipt,appendComplete,appendPages,appendedRecordId:recordId,priorNativeCut:before.nativeCut,originalNode:true,originalText:true,originalAnchor:true})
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
    const group=await read(`(()=>{
      const feed=document.querySelector('.mobile-conversation__reading');
      const heading=[...feed.querySelectorAll('.wf-head[aria-expanded="false"]')].find(node=>node.checkVisibility()&&!node.closest('[inert]'));
      if(!heading)return false;
      heading.dataset.mobileProofProcess='true';return true;
    })()`)
    assert.equal(group,true,'The original reading frame offers a reachable folded process')
    await tap('[data-mobile-proof-process=true]','center')
    await until(`document.querySelector('[data-mobile-proof-process=true]')?.getAttribute('aria-expanded')==='true'`,'A native touch opens the original process')
    await sample('expanded-process');await capture('expanded-process')
    await tap('.mobile-reading-latest')
    await until(`(()=>{const feed=document.querySelector('.mobile-conversation__reading');return feed.scrollHeight-feed.clientHeight-feed.scrollTop<=2})()`,'the actual Current action returns the accepted live window to its tail')
    await sample('returned-current');await capture('returned-current')
    await read('mobileReading.disconnect()')
    await until('mobileReading.facts().connection.state==="disconnected"')
    const disconnected=await sample('disconnected')
    assert.equal(disconnected.facts.session,null,'Disconnected ownership is unknown, not a replacement Session')
    assert.equal(disconnected.facts.sessionError?.code,'RUNTIME_UNAVAILABLE')
    assert.equal(await read('document.querySelector("[contenteditable=true]").textContent'),draft)
    await capture('disconnected')
    await read('mobileReading.reconnect()')
    await until('mobileReading.facts().connection.state==="connected"&&mobileReading.facts().session?.agentSessionId==='+JSON.stringify(mobile.agentSessionId))
    assert.equal(await read('document.querySelector("[contenteditable=true]").textContent'),draft)
    const final=await sample('reconnected');await capture('reconnected')
    assert.equal(final.overflow,false,'The actual Mobile Surface remains inside its viewport')
    assert.equal(final.facts.session.run.runId,initial.facts.session.run.runId,'Reconnection preserves the original Run')
    assert.equal(final.facts.reads.filter(e=>e.method==='runtime.invoke'&&['submitAgentPrompt','submitAgentInput','respondAgentInteraction','replySessionQuestion'].includes(e.params.invocation?.method)).length,0,'Reading and reconnecting never invent an input')
    result.passed=true
  } catch(error){result.failure={name:error.name,message:error.message,stack:error.stack};result.failureFacts=await read('mobileReading.facts()').catch(()=>null);result.failureText=await read('document.body.innerText').catch(()=>null);await capture('failure').catch(()=>{})}
  finally{await read('mobileReading.disconnect()').catch(()=>{});await dispose();ipcMain.removeHandler(channel);await win.webContents.session.flushStorageData();await writeFile(join(evidence,`${scene}-${phase}-mobile.json`),JSON.stringify(result,null,2));win.destroy()}
  assert.equal(result.passed,true,result.failure?.message)
  return result
}
