const assert = require('node:assert/strict')
const { readFile } = require('node:fs/promises')
const { join } = require('node:path')

module.exports = async function readingInterruption({win, evaluate, waitFor, visible, painted, click, key, seed, capture, result, surface, more, open, close, item, privateRoot}) {
  const data = JSON.parse(await readFile(join(privateRoot,'reading/reading.json'),'utf8'))
  const find = selector => `${surface}.querySelector(${JSON.stringify(selector)})`
  const service = '.activity-feed__reading-service'
  const trigger = service + ' .service-disclosure__trigger'
  const panel = service + ' .service-disclosure__details'
  const retry = '.conversation-reading-retry'
  const body = '[data-native-record-id="progress-one"] .log-turn__body'
  const rangeMeasures = []
  result.reading = rangeMeasures
  const facts = () => evaluate('readingInterruption.facts()')
  async function measure() {
    return evaluate(`(() => {
      const surface=${surface}, rect=(e,f=.5)=>{
        if(!e)return null
        const r=e.getBoundingClientRect(),x=r.x+r.width*f,y=r.y+r.height/2,hit=document.elementFromPoint(x,y)
        return {x:r.x,y:r.y,w:r.width,h:r.height,hit:!!hit&&e.contains(hit),hitClass:hit?.getAttribute('class')}
      }
      const q=s=>surface.querySelector(s),body=window.readingBody,sel=getSelection()
      return {pane:rect(surface),feed:rect(q('.activity-feed')),body:rect(body),bodyAttached:!!body?.isConnected,
        selected:sel.toString(),scroll:q('.activity-feed')?.scrollTop,ruler:rect(q('.activity-ruler')),track:rect(q('.activity-ruler__track'),.15),
        name:rect(q('.agent-region-header__name')),more:rect(q('.agent-region-header__more')),terminal:rect(q('.xterm')),composer:rect(q('.agent-input-stack')),
        field:rect(q('.reading-find__field input')),find:rect(q('.reading-find__trigger')),details:rect(q('${trigger}')),notice:rect(q('${service}')),
        panel:rect(q('${panel}')),retry:rect(q('${retry}')),latest:rect(q('.activity-feed__jump')),originalTerminal:q('.xterm')===window.originalReadingTerminal,
        title:q('.agent-region-header__name')?.textContent,preview:surface.innerText.includes('Latest preview'),draft:q('.composer textarea')?.value??q('.composer [contenteditable="true"]')?.textContent,mode:q('.agent-surface')?.dataset.agentSurfaceMode}
    })()`)
  }
  const frame = async (scene, state) => {
    await painted()
    const name=`${scene.width}-${scene.origin}-${state}`
    scene[state] = { geometry:await measure(),reading:await facts(),png:await capture(name) }
    result.frames.push({width:scene.width,state:scene.origin+' / '+state,file:name+'.png',png:scene[state].png})
  }
  const rectStable = (a,b,label) => {
    assert.ok(a&&b,label+' exists')
    assert.ok(a.y===b.y && a.h===b.h,label+' owns its healthy y/height: '+JSON.stringify([a,b]))
  }
  for(const [width,origin] of [[680,'conversation'],[340,'terminal-history'],[340,'empty']]) {
    result.stage=width+'-'+origin
    await seed(width)
    await evaluate(`identityMenu.readingInterruption(${JSON.stringify(data)},${origin==='empty'})`)
    const scene={width,origin};rangeMeasures.push(scene)
    try {
      await waitFor(visible(find('.xterm')))
      await evaluate(`window.originalReadingTerminal=${find('.xterm')};window.readingBody=null`)
      await waitFor(`${find('.agent-region-header__name')}.textContent==='对话阅读修复与验收'`)
      if(origin==='terminal-history') scene.originalOutput=await evaluate('identityMenu.terminalContext()')
      await frame(scene,'terminal')
      if(origin==='terminal-history') {
        await open();await click(item('Conversation history'))
      } else await click(find('.composer-tool--view-toggle'))
      if(origin!=='empty') {
        await waitFor(visible(find(body)))
        await waitFor('readingInterruption.facts().observing>0')
        // Actual wheel input pauses following at an original reading position.
        const f=await evaluate(`${find('.activity-feed')}.getBoundingClientRect().toJSON()`)
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseWheel',x:f.x+40,y:f.y+f.height/2,deltaY:-2000,deltaX:0})
        await painted()
        const selection=await evaluate(`(()=>{
          const feed=${find('.activity-feed')}, floor=${find('.activity-ruler')}.getBoundingClientRect().bottom
          const body=[...feed.querySelectorAll('.log-turn__body')].find(e=>{
            const r=e.getBoundingClientRect();return r.top>=floor-1&&r.top<feed.getBoundingClientRect().bottom&&e.textContent.trim()
          })
          if(!body)throw Error('No visible retained message')
          window.readingBody=body
          const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT),node=walker.nextNode()
          const r=document.createRange();r.setStart(node,0);r.setEnd(node,Math.min(8,node.length));const b=r.getBoundingClientRect()
          return {start:b.left+.25,end:b.right-.25,y:b.top+b.height/2,text:r.toString()}
        })()`)
        const input=win.webContents.debugger
        await input.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:selection.start+2,y:selection.y,buttons:0})
        for(const clickCount of [1,2]) for(const type of ['mousePressed','mouseReleased'])
          await input.sendCommand('Input.dispatchMouseEvent',{type,x:selection.start+2,y:selection.y,button:'left',buttons:type==='mousePressed'?1:0,clickCount})
        await waitFor(`getSelection().toString().trim().length>0 && window.readingBody.contains(getSelection().anchorNode)`)
        // A wheel and a saved-view opening both schedule a follow/anchor update.
        // Compare settled positions on both sides of the transport interruption.
        await evaluate(`(async()=>{
          const feed=${find('.activity-feed')};let last='',stable=0,start=performance.now()
          while(stable<160){
            await new Promise(requestAnimationFrame)
            const now=performance.now(),key=[feed.scrollTop,feed.scrollHeight,window.readingBody.getBoundingClientRect().y].join('/')
            if(key!==last){last=key;start=now}stable=now-start
          }
        })()`)
        await frame(scene,'healthy')
        assert.ok(scene.healthy.geometry.selected)
        await evaluate('readingInterruption.fail()')
      }
      await waitFor(visible(find(trigger)))
      await frame(scene,'failed')
      if(origin==='terminal-history'){
        const originalScroll=await evaluate(`(()=>{const e=${find('.activity-feed')};const top=e.scrollTop;e.scrollTop=e.scrollHeight;return top})()`)
        await painted()
        scene.tail=await evaluate(`(()=>{
          const feed=${find('.activity-feed')},body=[...feed.querySelectorAll('.log-turn__body')].filter(e=>e.getBoundingClientRect().height>0).at(-1)
          const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT),glyphs=[]
          for(let n=walker.nextNode();n;n=walker.nextNode())for(let i=0;i<n.length;i++){
            if(!n.data[i].trim())continue
            const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+1);const b=r.getBoundingClientRect()
            if(!b.height||!b.width)continue
            const hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)
            glyphs.push({char:n.data[i],y:b.y,h:b.height,readable:body.contains(hit),blocked:!!hit?.closest('.activity-feed__overlay')})
          }
          return {scroll:feed.scrollTop,max:feed.scrollHeight-feed.clientHeight,text:body.textContent,glyphs}
        })()`)
        const file='340-terminal-history-physical-tail'
        const png=await capture(file)
        result.frames.push({width,state:'terminal-history / physical tail',file:file+'.png',png})
        await evaluate(`${find('.activity-feed')}.scrollTop=${originalScroll}`);await painted()
      }
      const g=scene.failed.geometry
      assert.ok(g.details.hit,'Details receives a real pointer in the original Region')
      await evaluate(`${find(trigger)}.focus()`)
      if(origin==='empty') {
        for(const [type,keyCode] of [['keyDown','Enter'],['char','\r'],['keyUp','Enter']]) win.webContents.sendInputEvent({type,keyCode})
      } else await click(find(trigger))
      await waitFor(`${find(panel)}.matches(':popover-open')`)
      await frame(scene,'details')
      const diagnostic=await evaluate(`${find(panel)}.textContent`)
      assert.match(diagnostic,/Private original conversation read interrupted/)
      const resolution=find(panel+' button[aria-label^="Retry"]')
      assert.ok(await evaluate(visible(resolution)),'Original source retry is visible in details')
      scene.details.retry=await evaluate(`(()=>{const e=${resolution},r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`)
      assert.equal(scene.details.retry,true)
      await evaluate(`${find(panel+' .service-disclosure__close')}.focus()`)
      await key('Escape','Escape',27)
      await waitFor(`!${find(panel)}.matches(':popover-open')`)
      scene.returnedFocus=await evaluate(`document.activeElement===${find(trigger)}`)
      await click(find('.reading-find__trigger'))
      await waitFor(visible(find('.reading-find__field input')))
      if(origin!=='empty'){
        await win.webContents.insertText('已确认重复')
        await waitFor(`${find('.reading-find__count')}?.textContent==='1 / 1'`)
      }
      await frame(scene,'find')
      assert.ok(scene.find.geometry.field.hit,'Find receives a real pointer')
      await click(find('[aria-label="Close find"]'))
      await waitFor(visible(find('.reading-find__trigger')))
      await evaluate('readingInterruption.arm()')
      if(origin!=='empty'&&await evaluate(visible(find(retry)))) await click(find(retry))
      else { await click(find(trigger)); await waitFor(`${find(panel)}.matches(':popover-open')`);await click(resolution) }
      await waitFor("readingInterruption.facts().calls.some(c=>c.phase==='retrying')")
      await frame(scene,'busy')
      await evaluate('readingInterruption.finish()')
      await waitFor(`!${find(service)}&&Boolean(${find(body)})`)
      await frame(scene,'recovered')
      if(origin!=='empty'){
        await click(find('.activity-ruler__track'))
        scene.rulerAction=await evaluate(`${find('.activity-ruler__track')}.getAttribute('aria-valuenow')`)
        assert.ok(Number(scene.rulerAction)>1,'A true timeline click locates its loaded record')
        await open();await close()
        scene.moreAction=await evaluate(`document.activeElement===${more}`)
      }
      if(origin==='terminal-history' && scene.failed.geometry.latest){
        await waitFor('readingInterruption.facts().observing>0')
        await evaluate('readingInterruption.fail()')
        await waitFor(visible(find(trigger)))
        await click(find(trigger));await waitFor(`${find(panel)}.matches(':popover-open')`)
        await click(find(panel+' .service-disclosure__close'));await waitFor(`!${find(panel)}.matches(':popover-open')`)
        const before=(await facts()).calls.length
        await click(find('.activity-feed__jump'))
        await waitFor(`readingInterruption.facts().calls.length>${before}`)
        scene.latestRead=(await facts()).calls.slice(before)
        assert.ok(scene.latestRead.some(call=>call.method==='opening'&&call.subject==='local/'+data.expected.sessionId),'Latest performs the public current read for this Region')
      }
      if(origin==='terminal-history') {
        await click(find('[aria-label="Return to Terminal"]'))
        await waitFor(visible(find('.xterm')))
        await frame(scene,'returned')
        scene.returnedTerminal=await evaluate(`(()=>{const e=identityTerminals.find(entry=>entry.terminal.element===window.originalReadingTerminal);return {id:e.id,disposed:e.disposed,line:e.terminal.buffer.active.getLine(0).translateToString(true)}})()`)
        assert.equal(scene.returnedTerminal.disposed,false)
        assert.match(scene.returnedTerminal.line,/Original full-screen output/)
      }
    } catch(error) {
      scene.diagnostic=await evaluate(`({selected:getSelection().toString(),focus:document.activeElement?.outerHTML.slice(0,280),triggers:[...document.querySelectorAll('.activity-feed__reading-service .service-disclosure__trigger')].map(e=>[e.getAttribute('aria-controls'),e.getAttribute('aria-expanded'),e.checkVisibility(),e.popoverTargetElement?.matches(':popover-open')]),panels:[...document.querySelectorAll('.activity-feed__reading-service .service-disclosure__details')].map(e=>[e.id,e.matches(':popover-open')]),text:${surface}.innerText.slice(0,2500),buttons:[...${surface}.querySelectorAll('button')].filter(e=>e.checkVisibility()).map(e=>e.getAttribute('aria-label')||e.textContent).slice(0,90),reader:readingInterruption.facts()})`)
      await capture(`${width}-${origin}-diagnostic`)
      throw error
    }
  }
  for(const scene of rangeMeasures){
    const g=scene.failed.geometry
    assert.ok(g.name.hit,'Region title remains readable and unoccluded')
    assert.equal(g.title,'对话阅读修复与验收')
    assert.ok(g.more.hit,'Region More remains independently hittable')
    assert.ok(g.find.hit,'Closed Find trigger receives pointer')
    const panel=scene.details.geometry.panel,owner=g.pane
    assert.ok(panel.x>=owner.x && panel.x+panel.w<=owner.x+owner.w+1 && panel.y>=owner.y && panel.y+panel.h<=owner.y+owner.h+1,'The open diagnostic stays inside its Region')
    assert.ok(scene.failed.geometry.retry.hit,'The immediate retry receives its own pointer')
    assert.equal(scene.returnedFocus,true,'Escape returns keyboard focus to the original disclosure')
    assert.equal(scene.recovered.reading.run,scene.terminal.reading.run)
    assert.equal(scene.recovered.reading.draft,data.expected.draft)
    assert.equal(scene.failed.geometry.originalTerminal,true)
    assert.ok(scene.recovered.reading.calls.some(c=>c.phase==='retrying'&&c.subject==='local/'+data.expected.sessionId))
    if(scene.origin==='empty')continue
    const healthy=scene.healthy.geometry
    assert.equal(g.selected,healthy.selected,'An observation failure preserves the original text selection')
    assert.ok(g.track.hit,'An actual timeline position receives pointer')
    for(const state of ['failed','busy','recovered']) for(const k of ['body','ruler','composer','terminal'])
      rectStable(healthy[k],scene[state].geometry[k],scene.origin+'/'+state+'/'+k)
    if(g.latest)assert.ok(g.latest.hit,'Latest remains independently hittable')
    if(scene.tail){
      assert.ok(Math.abs(scene.tail.scroll-scene.tail.max)<=1,'Measured the last message at the physical scroll limit')
      assert.ok(scene.tail.glyphs.length>0 && scene.tail.glyphs.every(glyph=>glyph.readable),'Every glyph of the final original record is readable at the physical scroll limit')
    }
    if(scene.returned)rectStable(scene.terminal.geometry.terminal,scene.returned.geometry.terminal,'Returned original Terminal')
  }

}
