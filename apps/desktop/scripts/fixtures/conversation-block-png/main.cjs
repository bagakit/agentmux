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
  let imageWrites = 0, directPng
  ipcMain.handle('block-png:copy',(_event,image)=>{
    if (++imageWrites === 1) throw Error('Private image clipboard busy')
    copied=image
  })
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
    const actions = '[aria-label="复制选项与保存图片"]'
    assert.ok(await run(`!!document.querySelector('${actions}')`),'Original Conversation table must offer copy and save')
      const capture = async(name) => {if (mode !== 'current') return; await delay(70);await writeFile(join(out,name+'.png'),(await win.webContents.capturePage()).toPNG())}
      const copy = '[aria-label="复制 Markdown 源码"]'
      const copyState = `document.querySelector('${copy}').dataset.copyState`
      const menu = 'document.querySelector("[role=menu]")'
      const key = async (key, windowsVirtualKeyCode) => {
        for (const type of ['keyDown','keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',
          {type,key,code:key,windowsVirtualKeyCode,...(type==='keyDown' && key==='Enter' ? {text:'\r'} : {})})
      }
      const openActions = async (count = 4, index = 0) => {
        await click(actions, index)
        await wait(`!!${menu}?.querySelector("[role=menuitem]")`, 'Copy and save menu is open')
        assert.ok(await run(`(() => {
          const last = [...${menu}.querySelectorAll('[role=menuitem]')].at(-1)
          return last.textContent.includes('保存图片') && last.textContent.includes('PNG') &&
            !!last.querySelector('[data-semantic-icon="action.save-image"]')
        })()`), 'Save PNG needs its own image and arrow icon in the menu')
        assert.equal(await run(`${menu}.querySelectorAll("[role=menuitem]").length`), count, 'Only tables offer spreadsheet copy')
      }
      if (mode === 'current' || mode === 'edge-labels') {
        report.edgeLabels = {}
        for (const [direction, appearance] of [['horizontal','light'], ['vertical','dark']]) {
          await run(`pngScene.updateThemeSelection({appAppearance:"${appearance}"}); pngScene.show("${direction}")`)
          await wait(`document.querySelector('main').innerText.includes('Sizing check') &&
            document.querySelector(".md-diagram-image__thumb")?.naturalWidth > 0 &&
            (document.querySelector(".md-diagram-image__thumb").naturalWidth > document.querySelector(".md-diagram-image__thumb").naturalHeight) === ${direction==='horizontal'}`, 'Rendered '+direction+' flowchart')
          const ink = await run(`pngScene.edgeInk(${direction==='horizontal'})`)
          assert.ok(ink.before > 0 && ink.after > 0, 'The labeled connector remains visible on both sides')
          assert.equal(ink.inside, 0, 'Connector ink must not cross the label')
          report.edgeLabels[direction] = ink
          await capture('edge-'+appearance)
        }
      }
      await run('pngScene.show("comparison")')
      await wait('document.querySelectorAll(".md-table").length === 2', 'Two tables in the same reply')
      assert.equal(await run(`document.querySelectorAll('${copy}').length`), 2, 'Each table offers its own copy action')
      await run('pngScene.updateThemeSelection({appAppearance:"dark"})')
      assert.ok(await run('[...document.querySelectorAll(".md-table-scroll")].every(e=>e.scrollWidth<=e.clientWidth+1)'), 'Both examples fit the wide reading column')
      assert.ok(await run('[...document.querySelectorAll(".md-table tbody tr")].every(row=>row.clientHeight <= row.closest("table").querySelector("thead tr").clientHeight+1)'), 'The controls do not force either example to wrap')
      const compact = `[...document.querySelectorAll('.md-block-copy')].every(group=>{
        const [copy, options] = [...group.querySelectorAll('button')].map(e=>e.getBoundingClientRect())
        const [a,b] = [...group.querySelectorAll('svg')].map(e=>e.getBoundingClientRect())
        return getComputedStyle(group).backgroundColor==='rgba(0, 0, 0, 0)' &&
          copy.width>=24 && options.width>=24 && copy.right<=options.left &&
          (matchMedia('(pointer: coarse)').matches ? copy.width>=44 && options.width>=44 : b.x+b.width/2-a.x-a.width/2<=18)
      })`
      assert.ok(await run(compact), 'Compact table actions have separate targets without a shared fill')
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
      assert.ok(await run(`document.querySelector('.md-block-feedback button').getBoundingClientRect().left >= document.querySelector('.md-table-scroll').getBoundingClientRect().right`), 'Retry does not cover the last column')
      await capture('copy-failed')
      if (mode === 'current') {
        const receiptVisible = `(() => {
          const feedback = document.querySelector('.md-block-feedback')
          const r = feedback.getBoundingClientRect()
          return feedback.contains(document.elementFromPoint(r.left + r.width / 4, r.top + r.height / 2))
        })()`
        assert.ok(await run(receiptVisible), 'Retry is visible before opening the menu')
        await openActions()
        assert.equal(await run(receiptVisible), false, 'No half-covered receipt beside the menu')
        assert.ok(await run('document.querySelector(".md-block-feedback[role=status]").textContent.includes("重试")'), 'The live status remains mounted')
        await capture('retry-menu')
        await key('Escape',27)
        await wait(`!${menu} && ${receiptVisible}`, 'Retry is visible again after Escape')
      }
      await click(copy)
      await wait(`${copyState} === "copied"`, 'successful clipboard receipt')
      const [expected,,second] = (await run('pngScene.comparison')).split('\n\n')
      assert.deepEqual(writes, [expected, expected], 'Default copy preserves the selected Markdown source')
      await capture('copy-confirmed')
      await click(copy, 1)
      await wait(`document.querySelectorAll('${copy}')[1].dataset.copyState === 'copied'`, 'Second table is independent')
      assert.equal(writes[2], second)
      await wait(`[...document.querySelectorAll('${copy}')].every(b=>b.dataset.copyState === 'idle')`, 'Both actions return to Copy')
      await openActions()
      assert.ok(await run(`${menu}.getBoundingClientRect().left >= document.querySelector(".md-table-scroll").getBoundingClientRect().right`),'Use the space beside a short table')
      await capture('formats-dark')
      await click('[role=menuitem]', 2)
      await wait(`!${menu} && ${copyState} === "copied"`, 'Choosing TSV dismisses the menu')
      assert.equal(writes[3], '操作\t应发送\t实际发送\tmacOS\n按上键\t03 00\t03\t丢弃\n松开按键\t00 00\t00\t丢弃\n同时按两个键\t03 0B\t03 0B\t正常接收\n语音键\t独立协议\t正常\t正常接收', 'Copy includes only the chosen table and preserves every cell')
      await wait(`${copyState} === "idle"`, 'TSV selection expires')
      await run('pngScene.updateThemeSelection({appAppearance:"light"})')
      await capture('comparison-light')
      win.setContentSize(390, 720)
      const scroller = 'document.querySelector(".md-table-scroll")'
      await wait(`${scroller}.hasAttribute('data-scroll-end')`, 'Narrow table should have its own keyboard scrolling')
      assert.ok(await run(`document.querySelector(".md-block-actions").getBoundingClientRect().bottom <= ${scroller}.getBoundingClientRect().top`), 'Narrow controls leave the full width to the table')
      await capture('narrow-light')
      await run(`document.querySelector('${actions}').focus()`)
      await key('ArrowDown',40)
      await wait('document.activeElement.textContent.includes("Markdown") && document.activeElement.getAttribute("role")==="menuitem"', 'Keyboard opens on Markdown')
      await key('ArrowDown',40)
      await wait('document.activeElement.textContent.includes("PNG")', 'Image option accessible')
      await capture('formats-narrow-light')
      await key('Escape',27)
      await wait(`!${menu} && document.activeElement.matches('${actions}')`, 'Escape restores the trigger')
      assert.equal(writes.length,4)
      assert.equal(imageWrites,0)
      await run(`pngScene.updateThemeSelection({appAppearance:"dark"}); ${scroller}.scrollLeft = ${scroller}.scrollWidth;
        document.querySelector('${copy}').focus()`)
      await wait(`${scroller}.hasAttribute('data-scroll-start') && !${scroller}.hasAttribute('data-scroll-end')`, 'Scrolled to last column')
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'})
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13})
      await wait('document.activeElement.dataset.copyState === "copied"', 'Keyboard copy retains focus')
      assert.equal(writes[4], expected, 'Default stays Markdown after TSV including hidden columns')
      assert.ok(await run(`${scroller}.scrollLeft > 0 && document.body.scrollWidth <= innerWidth`))
      assert.equal(await run('pngScene.painted.length'), 0, 'Copying the table never renders a PNG')
      await capture('narrow-dark')
      report.tableCopy = { attempts: writes.length, retry: true, keyboard: true, scrolled: true }
      win.setContentSize(1080, 760)
      await run('pngScene.updateThemeSelection({appAppearance:"light"})')
      const sourceButton = '.md-code-toolbar [data-copy-state]'
      const sourceState = `document.querySelector('${sourceButton}')?.dataset.copyState`
      report.blockCopy = {}
      const copySource = async (subject) => {
        const before = writes.length
        await click(sourceButton)
        await wait(`${sourceState} === 'copied' && document.querySelector('.md-block-feedback').textContent === '已复制源码'`, 'Source clipboard receipt')
        assert.equal(writes.length,before+1)
        assert.equal(writes[before], await run(`pngScene.source("${subject}")`), subject+' copies only the original fence contents')
      }
      const findButton = `[...document.querySelectorAll('dialog button')].find(b=>b.textContent.trim()==='Copy PNG')`
      // sendInputEvent can return while the previous template is still ready.
      // Bind readiness to the requested choice, independently of the pixel assertions.
      const ready = `!!(${findButton}) && !(${findButton}).disabled`
      const templateReady = id => `${ready} && document.querySelector("dialog input:checked")?.value === ${JSON.stringify(id)}`
      const readings = {table:'Complete',code:'printTheme',diagram:null,wide:'最后一列',long:'final_line_75'}
      for (subject of [...Object.keys(readings),'table']) {
        directPng = undefined
        const unrelated = subject === 'table' && baselineBytes ? 48 : 0
        await run(`pngScene.show(${JSON.stringify(subject)},${unrelated});pngScene.painted.length=0`)
        const kind = {long:'code',wide:'table'}[subject] ?? subject
        await wait(`!!document.querySelector('${actions}')`, 'missing copy and save menu for '+subject)
        assert.ok(await run(`[...document.querySelectorAll('.md-block-actions')].every(group=>group.querySelectorAll('button').length===2)`),
          'Blocks show only the source button and the menu trigger')
        if(subject==='code') await wait('!!document.querySelector(".md-block-code .hljs-keyword")','existing syntax coloring must arrive')
        if(subject==='diagram') await wait('!!document.querySelector(".md-diagram-image__thumb")?.naturalWidth','real Mermaid source must render')
        await delay(100)
        assert.equal(await run('pngScene.painted.length'),0,'No offscreen PNG text layout for unrelated messages or before action')
        if (subject==='code' || subject==='diagram') {
          assert.equal(await run(`document.querySelectorAll('${sourceButton}').length`),1,'Code and Mermaid have one primary source action')
          const originalWrites = imageWrites, originalSaves = saves
          await capture(subject+'-before')
          await copySource(subject)
          await openActions(3)
          assert.ok(await run(`${menu}.innerText.includes("默认") && ${menu}.innerText.includes("复制为图片") && !${menu}.innerText.includes("TSV")`))
          assert.equal(await run('pngScene.painted.length'),0,'Copying source or opening formats does not allocate PNG layout')
          await capture(subject+'-formats')
          if (subject==='diagram') failRender=true
          await click('[role=menuitem]',1)
          if (subject==='diagram') {
            await wait(`${sourceState} === 'failed'`, 'A diagram rendering error must allow image retry')
            assert.equal(imageWrites,originalWrites)
            await capture('diagram-retry')
            await click('.md-block-feedback button')
          }
          await wait(`!${menu} && ${sourceState} === 'copied' && document.querySelector('.md-block-feedback').textContent === '已复制图片'`, 'Direct image receipt')
          assert.equal(imageWrites,originalWrites+1)
          assert.equal(saves,originalSaves)
          assert.ok(await run('!document.querySelector("dialog")'), 'Image menu bypasses preview')
          directPng = Buffer.from(copied.dataUrl.split(',')[1],'base64')
          await capture(subject+'-copied')
          await copySource(subject)
          await run('pngScene.painted.length=0')
        }
        if(subject==='table' && !unrelated) {
          await capture('conversation-before')
          await openActions()
          await click('[role=menuitem]',1)
          await wait(`!${menu} && ['copied','failed'].includes(${copyState})`, 'Image receipt')
          assert.equal(await run(copyState),'failed','Rejected image write offers image retry')
          assert.equal(await run('document.querySelector(".md-block-feedback button").textContent'),'重试图片')
          await capture('image-failed')
          if (mode === 'current') {
            await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]})
            await run(`document.querySelector(".md-block-copy").addEventListener("animationstart", event => {
              const confirmation = event.target.getAnimations().find(animation=>animation.animationName==='conversation-copy-confirm')
              if (confirmation) {
                confirmation.pause()
                confirmation.currentTime = confirmation.effect.getTiming().duration / 2
                pngScene.confirmation = confirmation
              }
            })`)
          }
          await click('.md-block-feedback button')
          await wait(`${copyState} === 'copied'`, 'Retry delivers the same format')
          if (mode === 'current') {
            await wait('!!pngScene.confirmation', 'Actual success animation reaches its midpoint')
            await capture('image-confirming')
            await run('pngScene.confirmation.play()')
            await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
          }
          assert.equal(imageWrites,2)
          assert.equal(saves,0)
          assert.equal(writes.length,5)
          assert.ok(await run('!document.querySelector("dialog")'), 'Direct copy bypasses preview')
          directPng = Buffer.from(copied.dataUrl.split(',')[1],'base64')
          await capture('image-copied')
          await run('pngScene.painted.length=0')
        }
        if(subject==='diagram') failRender=true
        const writesBeforePreview = imageWrites, savesBeforePreview = saves
        if(subject==='table') {
          await run(`document.querySelector('${actions}').focus()`)
          await key('ArrowDown',40)
          await wait(`document.activeElement.getAttribute("role")==="menuitem"`,'Keyboard opens copy and save')
          await key('End',35)
          await wait(`document.activeElement.textContent.includes("保存图片")`, 'Keyboard reaches Save image')
          if (!unrelated) await capture('save-image-keyboard')
          await key('Enter',13)
        } else {
          await openActions(kind==='table' ? 4 : 3)
          await click('[role=menuitem]',kind==='table' ? 3 : 2)
        }
        await wait(`!${menu} && !!document.querySelector("dialog[open]")`,'Save image opens preview and dismisses the menu')
        assert.equal(imageWrites,writesBeforePreview,'Preview must not copy the PNG')
        assert.equal(saves,savesBeforePreview,'Preview must wait for Save')
        if (subject==='diagram') {
          await wait('document.querySelector("dialog")?.innerText.includes("Diagram source unavailable")','generation failure must keep a local retry')
          await run(`[...document.querySelectorAll('dialog button')].find(b=>b.textContent.trim()==='Retry preview').click()`)
        }
        await wait(`!!(${findButton}) && !(${findButton}).disabled`,'preview must display a decoded PNG')
        assert.equal(await run('pngScene.painted.filter(p => p.text === "AMUX").length'), 1, 'One AMUX signature per exported block')
        assert.ok(await run('!document.querySelector("dialog .image-annotation-editor")'), 'Preview defers markup until requested')
        if(subject==='table' && !unrelated) await capture('preview-table')
        if(subject==='long') {
          await wait('document.querySelector("dialog img").naturalHeight>0','Decoded long image')
          assert.ok(await run('document.querySelector("dialog img").height <= document.querySelector("dialog").clientHeight'), 'Long image fits by default')
          await click('dialog [aria-label="Actual image size"]')
          await wait('document.querySelector("dialog img").height===document.querySelector("dialog img").naturalHeight', 'Long image at original scale')
          await click('dialog [aria-label="Fit image"]')
        }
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
        if (directPng) {
          assert.ok(directPng.equals(bytes), subject+' image menu and preview share the same PNG bytes')
          report.blockCopy[subject] = {bytes:directPng.length, retried:subject!=='code', preview:false}
          if (subject==='table') report.directImage = report.blockCopy.table
        }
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
          const button = label => `[...document.querySelectorAll('dialog button')].find(b=>b.textContent.trim()==='${label}')`
          await run(`(${button('Annotate')}).click()`)
          await wait(`!!(${button('Done')}) && !(${button('Done')}).disabled`, 'Markup tools available on demand')
          await click('dialog [aria-label="Rectangle"]')
          const at = await run(`(() => {const r=document.querySelector('dialog .image-annotation-editor__canvas-area').getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`)
          win.webContents.sendInputEvent({type:'mouseDown',...at,button:'left',clickCount:1})
          win.webContents.sendInputEvent({type:'mouseMove',x:at.x+65,y:at.y+28,button:'left'})
          win.webContents.sendInputEvent({type:'mouseUp',x:at.x+65,y:at.y+28,button:'left',clickCount:1})
          await wait(`!document.querySelector('dialog [aria-label="Undo"]').disabled`,'shared editor must commit the mark')
          await capture('preview-annotate')
          await run(`(${button('Done')}).click()`)
          await wait(templateReady('aurora'), 'Done returns to preview')
          const marked = await run('document.querySelector("dialog img").src')
          await click('dialog input[value="bloom"]')
          await wait(templateReady('bloom'), 'Second template ready')
          assert.ok(await run('document.querySelector("dialog img").src!=='+JSON.stringify('data:image/png;base64,'+bytes.toString('base64'))), 'Temporary template changes the displayed PNG')
          // The native dialog may stop accepting cancellation after a previous
          // Escape. Its DOM can remain mounted even when it is no longer open.
          const previewOpen = 'document.querySelector("dialog")?.matches(":modal")'
          for (let attempt = 0; attempt < 3; attempt++) {
            await key('Escape',27)
            await wait(`!${previewOpen} || document.activeElement?.textContent === "Keep editing"`, 'Discard confirmation focuses Keep editing')
            assert.ok(await run(`${previewOpen} && document.querySelector("dialog [role=alert]")?.innerText.includes("Aurora")`), 'Protect annotations on other templates')
            if (!attempt) await capture('preview-discard')
            await key('Escape',27)
            await wait(`!${previewOpen} || document.activeElement === document.querySelector("dialog input:checked")`, 'Return to chosen template')
            assert.ok(await run(`${previewOpen} && !document.querySelector("dialog").innerText.includes("Keep editing")`), 'Repeated Escape preserves the open preview and annotations')
          }
          await click('dialog input[value="aurora"]')
          await wait(templateReady('aurora'), 'First template ready again')
          await capture('preview-restored')
          assert.equal(await run('document.querySelector("dialog img").src===('+JSON.stringify(marked)+')'),true,'Restore the original annotation geometry')
          await run(`(${findButton}).click()`)
          await wait('document.querySelector("dialog").innerText.includes("PNG copied")','edited clipboard receipt')
          assert.ok(copied.dataUrl===marked, 'Copy the applied markup shown in preview')
          assert.notDeepEqual(Buffer.from(copied.dataUrl.split(',')[1],'base64'),bytes,'shared image editor composites the added markup')
          report.editedCopyConfirmed = true
        }
        if (subject==='diagram' && mode==='current') {
          failRender=true
          await click('dialog input[value="bloom"]')
          await wait('document.querySelector("dialog").innerText.includes("Diagram source unavailable")','Temporary render failure offers retry')
          assert.ok(await run('document.querySelector("dialog input:checked").value==="aurora" && document.querySelector("dialog img").src==='+JSON.stringify(copied.dataUrl)), 'Failed switch keeps the last usable preview')
          await run(`[...document.querySelectorAll('dialog button')].find(b=>b.textContent.trim()==='Retry preview').click()`)
          await wait(templateReady('bloom'), 'Retry the exact temporary choice')
          await run(`document.querySelector('dialog input[value="orbit"]').click();document.querySelector('dialog input[value="paper"]').click()`)
          await wait(templateReady('paper'), 'Last selection wins')
          await capture('preview-diagram')
        }
        await click('dialog [aria-label="Close preview"]')
        await wait('!document.querySelector("dialog")','return to original message')
        assert.ok(await run(`document.activeElement===document.querySelector('${actions}')`),'Closing preview returns to the menu trigger')
      }
      win.setContentSize(390,720)
      await run('pngScene.updateThemeSelection({appAppearance:"dark"});pngScene.show("combined")')
      await wait('!!document.querySelector(".md-diagram-image__thumb")?.naturalWidth && !!document.querySelector(".md-block-code .hljs-keyword")', 'Both blocks on the same narrow workface')
      await wait(`document.querySelectorAll('${sourceButton}').length === 2`, 'Independent copy actions')
      assert.ok(await run(compact), 'Compact code and Mermaid actions retain separate targets')
      await capture('combined-before-narrow')
      const codeScroller = 'document.querySelector(".md-block-code")'
      await run(`${codeScroller}.scrollLeft=${codeScroller}.scrollWidth`)
      await wait(`${codeScroller}.scrollLeft>0 && document.body.scrollWidth<=innerWidth`, 'Only the long code scrolls')
      await capture('combined-narrow-dark')
      await copySource('code')
      await run(`document.querySelectorAll('${actions}')[1].focus()`)
      await key('ArrowDown',40)
      await wait('document.activeElement.getAttribute("role")==="menuitem" && document.activeElement.textContent.includes("Mermaid")', 'Keyboard opens Mermaid source')
      await key('ArrowDown',40)
      await wait('document.activeElement.textContent.includes("PNG")', 'Keyboard reaches image option')
      await capture('combined-formats-narrow')
      await key('Enter',13)
      await wait(`!${menu} && document.querySelectorAll('${sourceButton}')[1].dataset.copyState==='copied'`, 'Keyboard directly copies second image')
      assert.ok(await run(`document.activeElement===document.querySelectorAll('${actions}')[1] && ${codeScroller}.scrollLeft>0 && !document.querySelector("dialog")`), 'Focus and code scroll position retained')
      await capture('combined-copied-narrow')
      if (mode === 'current' || mode === 'templates') {
        win.setContentSize(880,650)
        const styles = {}
        for (const [template, icon] of [['aurora','qingzhuan'],['sunrise','qingzhuan'],['orbit','qingzhuan'],['bloom','qingzhuan'],['blueprint','qingzhuan'],['paper','qingzhuan'],['paper','classic']]) {
          await run(`pngScene.updateThemeSelection({appAppearance:'${template==='sunrise'?'dark':'light'}'}); pngScene.settings('${icon}')`)
          const choice = '[data-settings-field="image-template"] input[value="'+template+'"]'
          await wait('document.querySelectorAll(".conversation-templates img").length===6 && [...document.querySelectorAll(".conversation-templates img")].every(e=>e.naturalWidth>0)', 'Six real template previews')
          await click(choice)
          await wait(`document.querySelector('${choice}').checked`, 'Template selected')
          if (icon==='qingzhuan') {
            if (template === 'paper') win.setContentSize(390,620)
            await capture('settings-'+template)
          }
          win.setContentSize(1080,760)
          for (const kind of icon==='classic' ? ['timing'] : ['timing','code','diagram']) {
            await run(`pngScene.show('${kind}');pngScene.painted.length=0`)
            await wait(`!!document.querySelector('${actions}')`,'Active template consumer')
            if (kind==='code') await wait('!!document.querySelector(".md-block-code .hljs-keyword")','Syntax coloring ready')
            if (kind==='diagram') await wait('!!document.querySelector(".md-diagram-image__thumb")?.naturalWidth','Mermaid ready')
            const before = imageWrites
            await openActions(kind==='timing' ? 4 : 3)
            await click('[role=menuitem]',1)
            await wait('!!document.querySelector(".md-block-actions [data-copy-state=copied]")','Template image copied')
            assert.equal(imageWrites, before+1)
            const bytes = Buffer.from(copied.dataUrl.split(',')[1],'base64')
            const name = template+'-'+kind+(icon==='classic' ? '-classic' : '')
            if (mode === 'current') await writeFile(join(out,name+'.png'),bytes)
            if (kind==='timing') {
              const text = await run('pngScene.painted.map(p=>p.text).join("")')
              assert.ok(text.includes('首轮及各轮间等待') && text.includes('92.400 秒'), 'Original table text and last value')
              assert.equal(await run('pngScene.painted.filter(p=>p.text==="AMUX").length'),1)
              if (icon==='classic') assert.ok(!bytes.equals(styles.paper), 'Changing the App icon changes the signature')
              else {
                assert.ok(!Object.values(styles).some(other=>bytes.equals(other)), 'Different templates change the exported pixels')
                styles[template] = bytes
                subject = name+'-saved'
                await openActions()
                await click('[role=menuitem]',3)
                await wait(`!!(${findButton}) && !(${findButton}).disabled`, 'Template preview ready')
                await click('dialog [aria-label="Save PNG"]')
                await wait('document.querySelector("dialog").innerText.includes("PNG saved")','Template saved')
                assert.ok(bytes.equals(await readFile(join(out,subject+'.png'))),'Copy and save use the same selected template')
                if (template==='blueprint') {
                  await run('pngScene.updateThemeSelection({appAppearance:"dark"})')
                  win.setContentSize(390,650)
                  await capture('preview-narrow')
                  const annotate = `[...document.querySelectorAll('dialog button')].find(b=>b.textContent.trim()==='Annotate')`
                  await run(`(${annotate}).click()`)
                  await wait('!!document.querySelector(\'dialog [aria-label="Markup tool"]\')','Compact toolbar loaded')
                  await click('dialog [aria-label="Markup tool"]')
                  await wait('!!document.querySelector(".image-annotation-tools-menu")','Compact tool menu opens')
                  await capture('preview-narrow-tools')
                  assert.ok(await run(`(() => {const e=document.querySelector('.image-annotation-tools-menu [aria-label="Arrow"]'),r=e.getBoundingClientRect()
                    return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`), 'Tool menu must be interactive inside modal preview')
                  await click('.image-annotation-tools-menu [aria-label="Arrow"]')
                  await wait('document.querySelector(\'dialog [aria-label="Markup tool"]\').innerText.includes("Arrow")', 'Choose markup tool')
                  await click('dialog .image-annotation-editor__cancel')
                  await wait(`!!(${annotate})`, 'Cancel returns to preview')
                  assert.ok(await run('document.querySelector("dialog").scrollWidth<=document.querySelector("dialog").clientWidth && document.querySelector(".png-export").scrollWidth<=document.querySelector(".png-export").clientWidth'), 'All actions fit narrow preview')
                  await run('document.querySelector("dialog input:checked").focus()')
                  await key('ArrowLeft',37)
                  await wait('document.querySelector("dialog input:checked").value==="bloom"','Keyboard selects the adjacent template')
                  await click('dialog input[value="orbit"]')
                  await wait(templateReady('orbit'), 'Temporary selection ready')
                  assert.ok(await run('document.querySelector("dialog img").src===('+JSON.stringify('data:image/png;base64,'+styles.orbit.toString('base64'))+')'), 'Temporary template changes the displayed PNG')
                  await capture('preview-orbit-narrow')
                  await run(`(${findButton}).click()`)
                  await wait('document.querySelector("dialog").innerText.includes("PNG copied")','Temporary clipboard receipt')
                  assert.ok(Buffer.from(copied.dataUrl.split(',')[1],'base64').equals(styles.orbit),'Temporary copy matches selected template')
                  subject = 'temporary-orbit'
                  await click('dialog [aria-label="Save PNG"]')
                  await wait('document.querySelector("dialog").innerText.includes("PNG saved")','Temporary save receipt')
                  assert.ok(styles.orbit.equals(await readFile(join(out,subject+'.png'))),'Temporary file matches selected template')
                  await key('Escape',27)
                  await wait('!document.querySelector("dialog")','Dismiss temporary preview')
                  await run('pngScene.updateThemeSelection({appAppearance:"light"})')
                  win.setContentSize(1080,760)
                  await openActions()
                  await click('[role=menuitem]',3)
                  await wait(templateReady('blueprint'), 'Reopen after temporary selection')
                  assert.ok(await run('document.querySelector("dialog input:checked").value==="blueprint"'),'Reopen starts with saved preference')
                  await capture('preview-blueprint')
                }
                await click('dialog [aria-label="Close preview"]')
                await wait('!document.querySelector("dialog")','Template preview dismissed')
              }
            }
          }
        }
        report.templates = Object.keys(styles)
      }
      await writeFile(join(out,'receipt.json'),JSON.stringify(report,null,2))
      console.log(JSON.stringify(report))
    renderer.dispose(); win.destroy(); app.exit(0)
  } catch(error) {
    console.error(error)
    if (!win.webContents.isCrashed()) console.error(await run('document.body.innerText.slice(0,1600)').catch(()=>'')); renderer.dispose(); app.exit(1)
  }
}).catch(e=>{console.error(e);app.exit(1)})
