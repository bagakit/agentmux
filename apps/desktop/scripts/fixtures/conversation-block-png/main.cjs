process.on('uncaughtException', error => { console.error(error); process.exit(1) })
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron')
const assert = require('node:assert/strict')
const { writeFile, readFile } = require('node:fs/promises')
const { join } = require('node:path')
const [temp, ui, out, mode] = process.argv.slice(2)

for (const path of ['home', 'appData', 'userData', 'sessionData']) {
  const dir = join(temp, path)
  require('node:fs').mkdirSync(dir, {recursive: true})
  app.setPath(path, dir)
  assert.equal(app.getPath(path), dir)
}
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
  const center = (selector, index = 0) => run(`(() => {const e=document.querySelectorAll(${JSON.stringify(selector)})[${index}];e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2)}})()`)
  const click = async (selector, index = 0) => {
    const pos = await center(selector, index)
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
  const writes = []
  ipcMain.handle('block-png:text', (_event, text) => {
    writes.push(text)
    if (writes.length === 1) throw Error('Private clipboard busy')
  })
  try {
    await win.loadFile(join(ui,'index.html'))
    console.log('Private renderer loaded')
    await win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
    await wait('!!window.pngScene && !!document.querySelector(".md-table")','actual Conversation renderer mounted')
    assert.ok(await run(`!!document.querySelector('[aria-label="Export table as PNG"]')`),'Original Conversation table must offer Export as PNG')
      const capture = async(name) => {if (mode !== 'current') return; await delay(70);await writeFile(join(out,name+'.png'),(await win.webContents.capturePage()).toPNG())}
      const copy = '[aria-label="Copy table"]'
      const copyState = `document.querySelector('${copy}').dataset.copyState`
      await run('pngScene.show("comparison")')
      await wait('document.querySelectorAll(".md-table").length === 2', 'Two tables in the same reply')
      assert.equal(await run(`document.querySelectorAll('${copy}').length`), 2, 'Each table offers its own copy action')
      await run('pngScene.updateThemeSelection({appAppearance:"dark"})')
      assert.ok(await run('[...document.querySelectorAll(".md-table-scroll")].every(e=>e.scrollWidth<=e.clientWidth+1)'), 'Both examples fit the wide reading column')
      await capture('comparison-dark')
      if (mode === 'current') {
        const row = '.md-table tbody tr:nth-child(3)'
        const rowColor = `getComputedStyle(document.querySelector('${row}')).backgroundColor`
        const before = await run(rowColor)
        win.webContents.sendInputEvent({type:'mouseMove', ...await center(row + ' code')})
        await wait(`${rowColor} !== ${JSON.stringify(before)}`, 'Hover over an inline value highlights its row')
        await capture('row-hover')
      }
      await click(copy)
      await wait(`${copyState} === "failed"`, 'failed clipboard receipt must allow retry')
      assert.ok(await run(`document.querySelector('${copy} [role=status]').getBoundingClientRect().left >= document.querySelector('.md-table-scroll').getBoundingClientRect().right`), 'Retry does not cover the last column')
      await capture('copy-failed')
      await click(copy)
      await wait(`${copyState} === "copied"`, 'successful clipboard receipt')
      const expected = '操作\t应发送\t实际发送\tmacOS\n按上键\t03 00\t03\t丢弃\n松开按键\t00 00\t00\t丢弃\n同时按两个键\t03 0B\t03 0B\t正常接收\n语音键\t独立协议\t正常\t正常接收'
      assert.deepEqual(writes, [expected, expected], 'Copy includes only the chosen table and preserves every cell')
      await capture('copy-confirmed')
      await click(copy, 1)
      await wait(`document.querySelectorAll('${copy}')[1].dataset.copyState === 'copied'`, 'Second table is independent')
      assert.equal(writes[2], '方案\t可行性\n官方 OTA 升级\t可以检查，需要配对 Chromecast with Google TV\n降级到已知正常的 26.2\t未找到可靠的固件包和降级工具\n直接通过 Mac 刷写\t未找到成熟方案\n软件兼容\t值得继续，上游已有成功案例')
      await wait(`[...document.querySelectorAll('${copy}')].every(b=>b.dataset.copyState === 'idle')`, 'Both actions return to Copy')
      await run('pngScene.updateThemeSelection({appAppearance:"light"})')
      await capture('comparison-light')
      win.setContentSize(390, 720)
      const scroller = 'document.querySelector(".md-table-scroll")'
      await wait(`${scroller}.hasAttribute('data-scroll-end')`, 'Narrow table should have its own keyboard scrolling')
      await capture('narrow-light')
      await run(`pngScene.updateThemeSelection({appAppearance:"dark"}); ${scroller}.scrollLeft = ${scroller}.scrollWidth;
        document.querySelector('${copy}').focus()`)
      await wait(`${scroller}.hasAttribute('data-scroll-start') && !${scroller}.hasAttribute('data-scroll-end')`, 'Scrolled to last column')
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'})
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13})
      await wait('document.activeElement.dataset.copyState === "copied"', 'Keyboard copy retains focus')
      assert.equal(writes[3], expected, 'Hidden columns remain in the copied data')
      assert.ok(await run(`${scroller}.scrollLeft > 0 && document.body.scrollWidth <= innerWidth`))
      assert.equal(await run('pngScene.painted.length'), 0, 'Copying the table never renders a PNG')
      await capture('narrow-dark')
      report.tableCopy = { attempts: writes.length, retry: true, keyboard: true, scrolled: true }
      win.setContentSize(1080, 760)
      await run('pngScene.updateThemeSelection({appAppearance:"light"})')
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
        assert.equal(await run('pngScene.painted.filter(p => p.text === "AMUX").length'), 1, 'One AMUX signature per exported block')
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
