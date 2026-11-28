process.on('uncaughtException', error => { console.error(error); process.exit(1) })
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron')
const assert = require('node:assert/strict')
const { writeFile, readFile } = require('node:fs/promises')
const { join } = require('node:path')
const [temp, ui, out, mode] = process.argv.slice(2)

app.setPath('userData', join(temp,'profile'))
app.on('window-all-closed',()=>{})
app.whenReady().then(async () => {
  const { FileDiagramRenderer, exportScreenshotPng, writeScreenshotFile } = require(join(temp,'native.cjs'))
  console.log('Opening private Conversation renderer')
  const renderer = new FileDiagramRenderer({rendererFile:join(ui,'engine.html')})
  const win = new BrowserWindow({width:1080,height:760,show:false,webPreferences:{preload:join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,backgroundThrottling:false}})
  win.webContents.on('console-message',(...args)=>{ const message = args[1]?.message ?? args[2]; if (String(message).includes('Error')) console.error(message) })
  const run = expression => win.webContents.executeJavaScript(expression,true)
  const delay = ms => new Promise(resolve=>setTimeout(resolve,ms))
  const wait = async (expr, why) => { const start=Date.now(); while (!await run(expr)) {assert.ok(Date.now()-start < 22000,why); await delay(35)} }
  const click = async selector => {
    const pos = await run(`(() => {const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2)}})()`)
    win.webContents.sendInputEvent({type:'mouseDown',...pos,button:'left',clickCount:1})
    win.webContents.sendInputEvent({type:'mouseUp',...pos,button:'left',clickCount:1})
  }
  let subject, outputMode='save', copied, saves=0, failRender=false, baselineWork, baselineBytes
  const report = { mode, outputs:{}, lazy:[], clipboard:'private bytes sink; user clipboard untouched' }
  ipcMain.handle('block-png:render',async (_event,req)=>{ if (failRender) { failRender=false; return {id:req.id,svg:'',error:'Diagram source unavailable'} } const value=await renderer.render(req); if (value.svg && req.kind==='mermaid') { assert.ok(value.svg.includes('Publish') && value.svg.includes('Draft')); } return value })
  ipcMain.handle('block-png:cancel',(_event,id)=>renderer.cancel(id))
  ipcMain.handle('block-png:save', (_event, {image,capturedAt}) => {
    if (outputMode==='error') return {status:'failed',message:'Destination unavailable'}
    return exportScreenshotPng(image,{capturedAt},{chooseFile:async()=>outputMode==='cancel'?null:join(out,subject+'.png'),writeFile:async(p,b)=>{await writeScreenshotFile(p,b);saves++},resize:()=>{throw Error('unexpected resize')}})
  })
  ipcMain.handle('block-png:copy',(_event,image)=>{copied=image})
  try {
    await win.loadFile(join(ui,'index.html'))
    console.log('Private renderer loaded')
    await win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
    await wait('!!window.pngScene && !!document.querySelector(".md-table")','actual Conversation renderer mounted')
    assert.ok(await run(`!!document.querySelector('[aria-label="Export table as PNG"]')`),'Original Conversation table must offer Export as PNG')
      const capture = async(name) => {await delay(70);await writeFile(join(out,name+'.png'),(await win.webContents.capturePage()).toPNG())}
      const findButton = `[...document.querySelectorAll('dialog button')].find(b=>b.textContent.trim()==='Copy PNG')`
      const readings = {table:'Complete',code:'printTheme',diagram:null,wide:'最后一列',long:'final_line_75'}
      for (subject of [...Object.keys(readings),'table']) {
        const unrelated = subject === 'table' && baselineBytes ? 48 : 0
        await run(`pngScene.show(${JSON.stringify(subject)},${unrelated});pngScene.painted.length=0`)
        const kind = {long:'code',wide:'table'}[subject] ?? subject
        const action=`[aria-label="Export ${kind} as PNG"]`
        await wait(`!!document.querySelector(${JSON.stringify(action)})`, 'missing actual '+action)
        if(subject==='code') await wait('!!document.querySelector(".md-block-code .hljs-keyword")','existing syntax coloring must arrive')
        if(subject==='diagram') await wait('!!document.querySelector(".md-diagram-image__thumb")?.naturalWidth','real Mermaid source must render')
        await delay(100)
        assert.equal(await run('pngScene.painted.length'),0,'No offscreen PNG text layout for unrelated messages or before action')
        if(subject==='table' && !unrelated) await capture('conversation-before')
        if(subject==='diagram') failRender=true
        if(subject==='table') {
          await run(`document.querySelector(${JSON.stringify(action)}).focus()`)
          await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'})
          await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13})
        } else await click(action)
        if (subject==='diagram') {
          await wait('document.querySelector("dialog")?.innerText.includes("Diagram source unavailable")','generation failure must keep a local retry')
          await run(`[...document.querySelectorAll('dialog button')].find(b=>b.textContent.trim()==='Retry preview').click()`)
        }
        await wait(`!!(${findButton}) && !(${findButton}).disabled`,'the actual image editor must display a decoded PNG')
        if(subject==='table' && !unrelated) await capture('preview-table')
        if (readings[subject]) {
          const painted = await run('pngScene.painted.map(p=>p.text).join("")')
          assert.ok(painted.includes(readings[subject]),'complete edge source present: '+readings[subject])
          if(subject==='long') assert.ok(painted.includes('_right_edge'),'long horizontal edge preserved')
        }
        if(subject==='table' && !unrelated) {
          outputMode='cancel'; await click('dialog [aria-label="Save PNG"]'); await delay(120); assert.equal(saves,0)
          outputMode='error'; await click('dialog [aria-label="Save PNG"]'); await wait('document.querySelector("dialog").innerText.includes("Destination unavailable")','delivery failure stays in preview')
          outputMode='save'
        }
        await click('dialog [aria-label="Save PNG"]')
        await wait('document.querySelector("dialog").innerText.includes("PNG saved")','authoritative file receipt')
        const bytes = await readFile(join(out,subject+'.png')), size=nativeImage.createFromBuffer(bytes).getSize()
        assert.ok(size.width>=600 && size.height>=100,'decoded PNG dimensions')
        await run(`(${findButton}).click()`)
        await wait('document.querySelector("dialog").innerText.includes("PNG copied")','clipboard receipt')
        assert.deepEqual(Buffer.from(copied.dataUrl.split(',')[1],'base64'),bytes,'both routes deliver the same pixels')
        report.outputs[subject]={...size,bytes:bytes.length}
        const work = await run('pngScene.painted.length')
        if (subject==='table') {
          if (unrelated) { assert.equal(work,baselineWork); assert.deepEqual(bytes,baselineBytes) }
          else { baselineWork=work; baselineBytes=bytes }
        }
        if(subject==='wide') assert.ok(await run('pngScene.painted.some(p=>p.text==="1 row  ·  4 columns")'),'singular data row')
        report.lazy.push({ unrelated, offscreenTextBefore:0, paintedRuns:work })
        if (subject==='table' && !unrelated) {
          await click('dialog [aria-label="Rectangle"]')
          const at = await run(`(() => {const r=document.querySelector('dialog .image-annotation-editor__canvas-area').getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`)
          win.webContents.sendInputEvent({type:'mouseDown',...at,button:'left',clickCount:1})
          win.webContents.sendInputEvent({type:'mouseMove',x:at.x+65,y:at.y+28,button:'left'})
          win.webContents.sendInputEvent({type:'mouseUp',x:at.x+65,y:at.y+28,button:'left',clickCount:1})
          await wait(`!document.querySelector('dialog [aria-label="Undo"]').disabled`,'shared editor must commit the mark')
          await run(`(${findButton}).click()`)
          await wait('document.querySelector("dialog").innerText.includes("PNG copied")','edited clipboard receipt')
          assert.notDeepEqual(Buffer.from(copied.dataUrl.split(',')[1],'base64'),bytes,'shared image editor composites the added markup')
          report.editedCopyConfirmed = true
        }
        await click('dialog .image-annotation-editor__cancel')
        await wait('!document.querySelector("dialog")','return to original message')
        assert.equal(await run('document.activeElement.getAttribute("aria-label")'),`Export ${kind} as PNG`)
      }
      await writeFile(join(out,'receipt.json'),JSON.stringify(report,null,2))
      console.log(JSON.stringify(report))
    renderer.dispose(); win.destroy(); app.exit(0)
  } catch(error) {
    console.error(error)
    if (!win.webContents.isCrashed()) console.error(await run('document.body.innerText.slice(0,1600)').catch(()=>'')); renderer.dispose(); app.exit(1)
  }
}).catch(e=>{console.error(e);app.exit(1)})
