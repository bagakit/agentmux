const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path')
const {app,BrowserWindow,ipcMain}=require('electron')
const [html,root,evidence,sceneMode='collection-layout']=process.argv.slice(2),headingMode=sceneMode==='heading-menu-join',selectionMode=sceneMode==='selection-menu'
app.setPath('userData',path.join(root,'user-data'));app.setPath('sessionData',path.join(root,'session-data'))
const result={schema:selectionMode?'agentmux.focus-selection-menu-scene-actual.v1':headingMode?'agentmux.focus-group-heading-menu-scene-actual.v1':'agentmux.focus-collection-scene-actual.v1',mode:sceneMode,passed:false,frames:[],userRuntimeTouched:false}
let win
app.whenReady().then(async()=>{try{
  win=new BrowserWindow({width:1200,height:960,useContentSize:true,show:false,webPreferences:{...(headingMode?{preload:path.join(root,'avatar-preload.cjs')}:{}),contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:false}})
  if (selectionMode) win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 3) console.error(message)
  })
  await win.loadFile(html,{query:{proofMode:sceneMode}});win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
  const read=source=>win.webContents.executeJavaScript(source)
  async function until(label,predicate){const end=Date.now()+12000;do{if(await predicate())return;await new Promise(done=>setTimeout(done,30))}while(Date.now()<end);throw new Error('Private collection scene did not settle: '+label)}
  const painted=()=>read(`(async()=>{await Promise.allSettled(document.getAnimations().filter(a=>a.playState==='running'&&Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a=>a.finished));await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))})()`)
  async function shot(file,state){await painted();const bytes=selectionMode?Buffer.from((await win.webContents.debugger.sendCommand('Page.captureScreenshot',{format:'png',fromSurface:true})).data,'base64'):(await win.webContents.capturePage()).toPNG();assert.ok(bytes.length>0);await fs.writeFile(path.join(evidence,file),bytes);result.frames.push({file,state})}
  const resize=async width=>{await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width,height:960,deviceScaleFactor:1,mobile:false});await painted()}
  async function mode(value){await read(`collectionProof.mode(${JSON.stringify(value)})`);await until('actual mode '+value,()=>read(`document.querySelector('.global-focus-surface')?.dataset.focusTopicPresentation===${JSON.stringify(value)}`));await painted()}
  async function click(selector) {
    const point = await read(`(() => {
      const target = document.querySelector(${JSON.stringify(selector)})
      if (!target) throw new Error('Missing control ' + ${JSON.stringify(selector)})
      // The settings action bar can cover controls at the viewport edge.
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      const rect = target.getBoundingClientRect()
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      const hit = document.elementFromPoint(x, y)
      if (!target.contains(hit) && hit?.closest('label')?.control !== target) {
        throw new Error('Obscured control ' + ${JSON.stringify(selector)})
      }
      return { x, y }
    })()`)
    for (const type of ['mousePressed', 'mouseReleased']) {
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
    }
  }
  const cards=()=>read(`[...document.querySelectorAll('.global-focus-main button.focus-context[data-session-id]')].map(n=>n.dataset.sessionId).sort()`)
  async function scanStart(){
    await until('scan top and visible original first project',()=>read(`(async()=>{const rows=document.querySelector('.global-focus-main .focus-project-lanes__rows');rows.scrollTop=0;await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));const first=rows.querySelector('.focus-project-lanes__row'),r=rows.getBoundingClientRect(),f=first.getBoundingClientRect();return rows.scrollTop===0&&f.top>=r.top-1&&f.top<r.bottom})()`))
  }
  async function checkGroupBars(theme, width) {
    const bars = await read(`(() => {
      // Composite the actual theme and project tints, including translucent layers.
      const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
      function tone(node) {
        const layers = []
        for (; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor)
        paint.clearRect(0, 0, 1, 1)
        for (const layer of layers) {
          paint.fillStyle = layer
          paint.fillRect(0, 0, 1, 1)
        }
        const [r, g, b] = paint.getImageData(0, 0, 1, 1).data
        return Math.round((r + g + b) / 3)
      }
      return [...document.querySelectorAll('.global-focus-main .focus-project-lanes__title')].map(bar => {
        const { left, right, top, height } = bar.getBoundingClientRect()
        const controls = bar.querySelectorAll('button, .focus-context-group__bucket, .focus-context-group__count')
        const misplaced = [...controls].filter(node => {
          const rect = node.getBoundingClientRect()
          // Narrow bars move Zone layout to the project's preferences.
          if (innerWidth === 360 && node.matches('[data-focus-zone-layout]') && getComputedStyle(node).display === 'none') return false
          if (!rect.width || rect.left < left - 1 || rect.right > right + 1) return true
          // Counts intentionally sit a little higher than their glyph.
          if (node.classList.contains('focus-context-group__count')) return rect.top < top || rect.bottom > top + height
          return Math.abs(rect.y + rect.height / 2 - top - height / 2) > 2
        })
        return {
          kind: bar.closest('[data-focus-collection]') ? 'collection' : 'project',
          title: tone(bar), body: tone(bar.parentElement), height,
          nameWidth: bar.querySelector('.focus-project-lanes__label strong')?.offsetWidth,
          menuWidth: bar.querySelector('.focus-project-preferences__trigger')?.offsetWidth,
          misplaced: misplaced.map(node => node.getAttribute('aria-label') || node.className)
        }
      })
    })()`)
    result.groupBars ??= []
    result.groupBars.push({ theme, width, bars })
    assert.deepEqual([...new Set(bars.map(bar => bar.kind))].sort(), ['collection', 'project'])
    for (const { kind, title, body, height, nameWidth, menuWidth, misplaced } of bars) {
      const scene = `${theme} ${width} ${kind}`
      assert.ok(height <= 36, `${scene} heading wrapped to ${height}px`)
      assert.ok(nameWidth > 0 && menuWidth >= 20, `${scene} missing title or menu`)
      assert.deepEqual(misplaced, [], `${scene} controls left the heading row`)
      assert.ok(Math.abs(title - body) >= 16, `${theme} ${width} ${kind} bar blends into its lane (${title} vs ${body})`)
    }
  }
  async function inspectPreview(){
    await click('[data-settings-preview-open="project-scanning"]')
    await until('actual narrow preview reached through original View preview action',()=>read(`(()=>{const pane=document.querySelector('[data-settings-pane]'),preview=document.querySelector('.focus-settings-preview'),a=pane.getBoundingClientRect(),b=preview.getBoundingClientRect();return document.activeElement===preview&&b.top>=a.top-1&&b.bottom<=Math.min(a.bottom,innerHeight)+1&&b.width>0})()`))
    await painted()
  }

  async function board(){await read(`collectionProof.view('board')`);await until('original board',()=>read(`!!document.querySelector('.global-focus-surface:not([hidden]) .focus-project-lanes__row[data-focus-source="collection"]')`));await painted()}
  async function bindCategoryAvatar({subject,preset}){
    const {ConfigOwner,SpaceObjectAvatarOwner,SpaceObjectImages,directoryIdentity}=require(path.join(root,'avatar-owner.cjs'))
    const source=await read('collectionProof.avatarSource()'),{category}=source
    const {hostId,categoryId,spaceId:key}=subject
    assert.equal(hostId,'local');assert.equal(category.categoryId,categoryId);assert.equal(category.hostId,hostId)
    assert.equal(directoryIdentity(hostId,category.directoryPath),key)
    const target={kind:'category',categoryId,objectKey:key},actor={kind:'user',id:'private-focus-heading'}
    let config=source.config,write,baseline,saved,readbacks=0,enabled=false,submitted=false
    const checkSender=event=>{
      assert.equal(event.sender,win.webContents);assert.equal(event.senderFrame,win.webContents.mainFrame)
    }
    const resolve=async candidate=>{
      assert.deepEqual(candidate,target)
      const current=await read('collectionProof.avatarSource().category')
      assert.deepEqual(current,category)
      return {hostId,directoryPath:current.directoryPath}
    }
    const owner=new ConfigOwner({
      read:()=>config,
      async save(next,attempt){
        assert.ok(submitted && !write)
        const before=config.appearance.spaceObjectIcons??{},after=next.appearance.spaceObjectIcons
        assert.deepEqual(after,{...before,[key]:preset});assert.ok(next.appearance.spaceObjectIconRevisions[key])
        attempt();write={accepted:true,subject,key,choice:after[key],before,after}
        return structuredClone(next)
      },
      publish:value=>{config=value}
    })
    const avatars=new SpaceObjectAvatarOwner(owner,{async confirmSaved(){throw Error('No image publication in this preset scene')}},new SpaceObjectImages(resolve),resolve)
    ipcMain.handle('spaceObjects:avatar',async(event,method,input)=>{
      checkSender(event)
      const saving=method==='space.object.avatar.save'
      assert.ok(saving || method==='space.object.avatar.read')
      assert.deepEqual(input.target,target);assert.equal(input.operationId,undefined)
      if(saving){
        assert.ok(enabled && !write);assert.equal(input.choice,preset);assert.equal(input.beforeRevision,baseline.revision)
        enabled=false;submitted=true
      }
      const response=await avatars.call(method,input,{actor,async assertCurrent(){checkSender(event);await resolve(input.target)}})
      const current=saving?response.current:response
      assert.deepEqual(current.target,target);assert.deepEqual(current.readerIdentity,actor)
      if(!saving){baseline=current;return {response}}
      assert.equal(response.state,'saved');assert.equal(response.mode,'configuration-only')
      assert.equal(current.choice,preset);assert.notEqual(current.revision,baseline.revision)
      saved={target,actor,beforeRevision:baseline.revision,revision:current.revision}
      return {response,write}
    })
    ipcMain.handle('focus:avatar-config',event=>{
      checkSender(event);assert.ok(saved);readbacks++
      return owner.inspect(current=>current)
    })
    return {enable(){assert.ok(baseline && !write);enabled=true},verify(){
      assert.ok(saved && write && readbacks>0)
      return {...saved,readbacks}
    }}
  }
  async function headingScenes(){
    const target=await read('collectionProof.headingTargets()'),checks=[]
    const node=id=>`document.querySelector('button.focus-context[data-session-id="${id}"]').closest('.focus-project-lanes__row').querySelector('.focus-project-lanes__axis')`
    const key=async(name,code,virtual)=>{for(const type of ['keyDown','keyUp'])await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:name,code,windowsVirtualKeyCode:virtual})}
    const noMenu=()=>read(`!document.querySelector('[role="menu"],.topic-dialog,.space-icon-picker')`)
    async function atHeading(id){await read(`(()=>{const n=${node(id)};n.scrollIntoView({block:'center',inline:'nearest'});collectionProof.rememberHeading(${JSON.stringify(id)})})()`);await painted();return read(`(()=>{const n=${node(id)},r=n.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('.focus-project-lanes__axis')===n}})()`)}
    async function pointer(id,button='left'){const p=await atHeading(id);assert.equal(p.hit,true,'Original heading is really hit-testable');for(const type of ['mousePressed','mouseReleased'])await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,x:p.x,y:p.y,button,buttons:type==='mousePressed'?(button==='right'?2:1):0,clickCount:1})}
    async function open(id,keyboard=false){const before=await read(`collectionProof.headingFacts(${JSON.stringify(id)})`);await atHeading(id)
      if(keyboard){for(const type of ['keyDown','keyUp'])await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'F10',code:'F10',windowsVirtualKeyCode:121,modifiers:8})}
      else await pointer(id,'right')
      await until('actual heading menu',()=>read(`!!document.querySelector('[role="menu"]')`));assert.deepEqual(await read(`collectionProof.headingFacts(${JSON.stringify(id)})`),before,'Opening object menu never runs original fold/filter/navigation')
    }
    async function menuItem(label){const p=await read(`(()=>{const a=[...document.querySelectorAll('[role="menuitem"]')].filter(n=>n.textContent.trim()===${JSON.stringify(label)});if(a.length!==1)throw new Error('Expected one original menu item '+${JSON.stringify(label)});const n=a[0],r=n.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);for(const type of ['mousePressed','mouseReleased'])await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,...p,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1})}
    async function dialogButton(selector,label){const p=await read(`(()=>{const a=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(n=>n.textContent.trim()===${JSON.stringify(label)});if(a.length!==1)throw new Error('Expected one original Dialog button');const r=a[0].getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);for(const type of ['mousePressed','mouseReleased'])await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,...p,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1})}
    async function returned(id,label){await until(label,()=>read(`collectionProof.headingReturned(${JSON.stringify(id)})&&!document.querySelector('[role="menu"],.topic-dialog,.space-icon-picker')`));checks.push({id,label,returnedToOriginal:true})}
    async function escape(id){await key('Escape','Escape',27);await returned(id,'Escape returns original heading')}
    async function geometry(kind){const bounds=await read(`(()=>{const nodes=[...document.querySelectorAll(${JSON.stringify(kind)})];return nodes.map(n=>{const r=n.getBoundingClientRect();return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height,viewport:[innerWidth,innerHeight]}})})()`);assert.ok(bounds.length>0);for(const b of bounds)assert.ok(b.width>0&&b.height>0&&b.left>=-1&&b.top>=-1&&b.right<=b.viewport[0]+1&&b.bottom<=b.viewport[1]+1,JSON.stringify(bounds));return bounds}
    await board();await modeChange('cards');await resize(1200);await read(`collectionProof.theme('dark')`)
    const avatar=await bindCategoryAvatar(target.category)
    const leftBefore=await read(`collectionProof.headingFacts('task1')`);await pointer('task1');await until('original left fold',()=>read(`collectionProof.headingFacts('task1').collapsed==='true'`));assert.equal(await noMenu(),true)
    await pointer('task1');await until('original left unfold',()=>read(`collectionProof.headingFacts('task1').collapsed===null`));assert.deepEqual(await read(`collectionProof.headingFacts('task1')`),leftBefore)
    await pointer('task5');await until('original left Project filter',()=>read(`collectionProof.headingFacts('task5').projectFilter`));assert.equal(await noMenu(),true);assert.deepEqual(await cards(),['task5']);await click('[aria-label="Remove Project filter agentmux"]');await until('original clear Project filter',async()=>!(await read(`collectionProof.headingFacts('task5').projectFilter`)))
    result.headingLeftClick={collectionFoldAndExpand:true,projectFilterAndClear:true,noExtraMenuOrDialog:true}
    for(const [theme,width]of[['dark',1200],['light',360]]){
      await resize(width);await read(`collectionProof.theme(${JSON.stringify(theme)})`);await scanStart()
      await open('task1',width===360);await geometry('[role="menu"]');await shot(`heading-category-${theme}-${width}.png`,'Actual single Category object menu, accurate original Space');await escape('task1')
      await open('task1');await menuItem('Copy project link');await returned('task1','Copy returns original Category heading');assert.equal((await read('collectionProof.facts().headingTransport.clipboard')).at(-1),target.category.link)
      await open('task1');await menuItem('Rename project…');await until('original Category Dialog',()=>read(`!!document.querySelector('.topic-dialog input')`))
      await read(`(()=>{const input=document.querySelector('.topic-dialog input');input.focus();input.select()})()`);await win.webContents.debugger.sendCommand('Input.insertText',{text:'MAC · 未提交的分组名称'})
      assert.equal(await read(`document.querySelector('.topic-dialog input').value`),'MAC · 未提交的分组名称');await geometry('.topic-dialog');await shot(`heading-rename-${theme}-${width}.png`,'Original Category rename Dialog; unsaved draft remains local');await click('.topic-dialog .confirmation-dialog__cancel');await returned('task1','Cancel returns original Category heading')
      await open('task1');await menuItem('Change avatar…');await until('original shared Picker',()=>read(`!!document.querySelector('.space-icon-picker')`));await geometry('.space-icon-picker');await shot(`heading-picker-${theme}-${width}.png`,'Original shared Category Picker; no avatar or icon save')
      await dialogButton('.space-icon-picker button','Cancel');await returned('task1','Picker Cancel returns original Category heading')
      await open('task5',true);await geometry('[role="menu"]');await shot(`heading-project-${theme}-${width}.png`,'Original registered Project menu, bounded path and resource actions');await menuItem('Copy Path');await returned('task5','Project Copy returns original Project heading');assert.equal((await read('collectionProof.facts().headingTransport.clipboard')).at(-1),target.projectPath)
      await open('task6');await read(`(()=>{const n=[...document.querySelectorAll('[role="menuitem"]')].find(n=>n.textContent.trim()===${JSON.stringify(target.secondCategory.title)});if(!n)throw new Error('Original second Category missing');n.focus()})()`);await key('ArrowRight','ArrowRight',39);await until('actual multi-Category submenu',()=>read(`document.querySelectorAll('[role="menu"]').length===2`));await geometry('[role="menu"]');await shot(`heading-multi-${theme}-${width}.png`,'Multiple confirmed Categories retain each exact target; second Category submenu')
      await menuItem('Copy project link');await returned('task6','Second Category copy returns original multi heading');assert.equal((await read('collectionProof.facts().headingTransport.clipboard')).at(-1),target.secondCategory.link)
      if(theme==='dark'){await open('task9',true);assert.deepEqual(await read(`[...document.querySelectorAll('[role="menuitem"]')].map(n=>n.textContent.trim())`),['Collapse group']);await geometry('[role="menu"]');await shot('heading-unknown-dark-1200.png','Unknown membership keeps only its own presentation fold action');await escape('task9')}
    }
    await modeChange('sections');result.headingInteractions=checks;assert.ok(checks.length>=10)
    const facts=await read('collectionProof.facts()');for(const name of ['topicWrites','avatarWrites','iconWrites','reveals','terminalOpens','workspaceSelections'])assert.deepEqual(facts.headingTransport[name],[],name)
    assert.deepEqual(facts.selections,[]);assert.equal(facts.sameIcons,true)
    await resize(1200);await read(`collectionProof.theme('dark')`);await modeChange('cards');await scanStart()
    await open('task1');await menuItem('Change avatar…');await until('original Picker for saved preset',()=>read(`!!document.querySelector('.space-icon-picker')`))
    await click(`.space-icon-picker [data-space-icon-choice="${target.category.preset}"]`)
    assert.equal(await read(`document.querySelector('.space-icon-picker [data-space-icon-choice="${target.category.preset}"]').getAttribute('aria-pressed')`),'true')
    const readsBeforeSave=await read('collectionProof.facts().headingTransport.appearanceReads.length')
    await until('original avatar baseline before Save',()=>read("document.querySelector('.space-icon-picker__save')?.disabled===false"))
    avatar.enable()
    await click('.space-icon-picker__save');await returned('task1','Original preset Save returns original Category heading')
    await until('saved preset on exact original Category heading',()=>read(`!!(${node('task1')}).querySelector('[data-space-icon-kind="category"][data-space-icon-source="manual"][data-space-icon="${target.category.preset}"]')`))
    const feedback=await read(`(()=>{const f=collectionProof.facts(),n=${node('task1')},icon=n.querySelector('[data-space-icon-kind="category"]'),key=collectionProof.headingTargets().category.subject.spaceId;return{subject:collectionProof.headingTargets().category.subject,choice:icon.dataset.spaceIcon,key,source:icon.dataset.spaceIconSource,storeChoice:f.spaceObjectIcons[key],appearanceSpaceObjectIcons:f.configuredSpaceObjectIcons,configurationWrite:f.headingTransport.iconWrites[0],writeCount:f.headingTransport.iconWrites.length,appearanceReadCount:f.headingTransport.appearanceReads.length,originalActorsPreserved:f.sameSessions&&f.sameTabs&&f.sameLayouts&&f.sameDrafts&&f.sameFocus}})()`)
    assert.equal(feedback.choice,target.category.preset);assert.equal(feedback.source,'manual');assert.deepEqual(feedback.subject,target.category.subject);assert.equal(feedback.writeCount,1);assert.equal(feedback.configurationWrite.accepted,true);assert.equal(feedback.configurationWrite.key,target.category.subject.spaceId);assert.equal(feedback.configurationWrite.choice,target.category.preset)
    assert.deepEqual(feedback.configurationWrite.after,{...feedback.configurationWrite.before,[target.category.subject.spaceId]:target.category.preset});assert.deepEqual(feedback.appearanceSpaceObjectIcons,feedback.configurationWrite.after);assert.equal(feedback.storeChoice,target.category.preset);assert.equal(feedback.appearanceReadCount,readsBeforeSave,'Saved symbol does not probe default appearance or an image asset');assert.equal(feedback.originalActorsPreserved,true)
    result.savedAvatarFeedback={...feedback,publication:avatar.verify(),appearanceReadsAfterSave:feedback.appearanceReadCount-readsBeforeSave,originalStoreSave:true,privateConfigurationOnly:true}
    await shot('saved-category-avatar-dark-1200.png','Original Category Picker saves Book preset through private configuration; exact project heading updates immediately')
    await modeChange('sections')
  }
  const modeChange=mode
  await until('current source board',()=>read(`window.collectionProof?.ready&&document.querySelectorAll('.global-focus-main button.focus-context[data-session-id]').length===9`))
  const expected=await cards();assert.equal(new Set(expected).size,9)
  result.before=await read('collectionProof.facts()')
  if (selectionMode) {
    await resize(1200)
    await read("collectionProof.theme('dark', 'graphite')")
    const selectAgents = async ids => { for (const id of ids) {
      const selector = `[data-focus-presentation-session="${id}"] .focus-derive-selection input`
      await read(`document.querySelector(${JSON.stringify(selector)}).focus()`)
      for (const type of ['keyDown','keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:' ',code:'Space',windowsVirtualKeyCode:32})
      await until('checkbox selects ' + id,()=>read(`document.querySelector(${JSON.stringify(selector)}).checked`))
    } }
    await selectAgents(['task1','task5'])
    const first = 'button.focus-context[data-session-id="task1"]'
    const point = await read(`(()=>{const n=document.querySelector('${first}');n.scrollIntoView({block:'nearest'});const r=n.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
    for (const type of ['mousePressed','mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,...point,button:'right',buttons:type==='mousePressed'?2:0,clickCount:1})
    const menu = '[role="dialog"][aria-label="Actions for 2 selected Agents"]'
    await until('full selection actions',()=>read(`!!document.querySelector(${JSON.stringify(menu + ' [data-mote-task-action-id="organize"]')})`))
    for (const type of ['keyDown','keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9})
    assert.equal(await read(`!!document.activeElement?.closest(${JSON.stringify(menu)}) && document.activeElement.matches('button')`),true,'Tab reaches the Derive controls')
    const appearance = () => read('document.documentElement.dataset.appearance')
    // Derive previews use a top-layer popover. Check what the user can see beside the menu.
    const sideBySide = () => read(`(()=>{const m=document.querySelector(${JSON.stringify(menu)}),p=m.querySelector('.derive-panel__preview:popover-open');if(!p)return false
      const a=m.getBoundingClientRect(),b=p.getBoundingClientRect()
      return b.width>0 && b.right<=innerWidth && b.left>=0 && (b.left>=a.right-6 || b.right<=a.left+6)})()`)
    assert.equal(await appearance(),'dark')
    await until('wide preview beside actions',sideBySide)
    await shot('selection-menu-wide-dark.png','Right-click an Agent checked alongside an Agent in another group')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
    await resize(420)
    await read("collectionProof.theme('light', 'graphite')")
    assert.equal(await appearance(),'light')
    await until('light menu surface painted',()=>read(`(()=>{const fill=document.createElement('canvas').getContext('2d')
      fill.fillStyle=getComputedStyle(document.querySelector('${menu}')).backgroundColor
      fill.fillRect(0,0,1,1)
      return fill.getImageData(0,0,1,1).data[1]>170})()`))
    await until('narrow single pane',async()=>!await sideBySide() && await read(`!!document.querySelector(${JSON.stringify(menu + ' .derive-panel[data-derive-compact]')})`))
    await shot('selection-menu-narrow-light.png','Same selection at narrow width with reduced motion')
    for (const type of ['keyDown','keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27})
    await until('Escape returns the original selected card',()=>read(`document.activeElement?.matches('${first}') && !document.querySelector(${JSON.stringify(menu)})`))
    const escape=async()=>{for(const type of ['keyDown','keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27})}
    const derive = '.focus-batch [aria-label="Derive from selected Agents"]'
    await click(derive)
    await until('toolbar offers the checked group presets',()=>read("document.querySelectorAll('.focus-derive-menu [data-mote-task-action-id]').length===3"))
    await shot('selection-derive-light.png','Opened Derive from the footer without opening an Agent')
    await escape()
    await until('return to Derive',()=>read(`document.activeElement?.matches('${derive}')`))
    await click('.focus-batch [aria-label="Send query to selected Agents"]')
    await until('query editor',()=>read("document.activeElement?.matches('.focus-workspace-stage textarea')"))
    await win.webContents.debugger.sendCommand('Input.insertText',{text:'请分别说明当前进展、遇到的阻塞和下一步计划。'})
    const covered=()=>read("getComputedStyle(document.querySelector('.focus-batch')).visibility==='hidden'")
    assert.equal(await covered(),true)
    await shot('selection-query-narrow-light.png','Narrow query with checked recipients')
    await escape()
    await until('query closes separately',()=>read("!document.querySelector('.focus-workspace-stage textarea') && !!document.querySelector('.focus-batch')"))
    await until('return keyboard focus to uncovered send button',()=>read("document.activeElement.matches('.focus-batch__query')"))
    await resize(1200)
    await read("collectionProof.theme('dark', 'graphite')")
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:10,y:10})
    await shot('selection-toolbar-dark.png','Checked Agents and selection actions')
    const rightClick=async()=>{
      const spot=await read(`(()=>{const n=document.querySelector('${first}');n.scrollIntoView({block:'nearest'});const r=n.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
      for(const type of ['mousePressed','mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,...spot,button:'right',buttons:type==='mousePressed'?2:0,clickCount:1})
      await until('checked card menu',()=>read("!!document.querySelector('[data-copy-selected]')"))
    }
    await rightClick()
    await click('[data-copy-selected]')
    await until('copy both original links',()=>read("collectionProof.facts().headingTransport.clipboard.length===1"))
    assert.deepEqual(await read('collectionProof.facts().headingTransport.clipboard'),['amux://agent/canonical-task1\namux://agent/canonical-task5'])
    await rightClick()
    await click('[data-query-selected]')
    await until('retained query editor',()=>read("document.activeElement?.matches('.focus-workspace-stage textarea') && document.activeElement.value.includes('当前进展')"))
    assert.equal(await covered(),true)
    await shot('selection-query-wide-dark.png','Reopen the original query from the context menu')
    await click('.focus-workspace-stage .derive-recipient__actions button')
    await until('partial delivery',()=>read("document.querySelector('.focus-query-agents')?.textContent.includes('Check conversation')"))
    assert.equal(await covered(),true)
    await shot('selection-receipts-dark.png','One queue admission and one missing Host receipt')
    const submitted=await read('collectionProof.facts().submissions')
    assert.deepEqual(submitted.map(item=>item.id),['task1','task5'])
    assert.equal(new Set(submitted.map(item=>item.operation)).size,2)
    assert.ok(submitted.every(item=>item.text==='请分别说明当前进展、遇到的阻塞和下一步计划。'))
    await escape()
    await until('return to the task list',()=>read("!document.querySelector('.focus-workspace-stage textarea')"))
    await escape()
    await until('clear all checkboxes',()=>read("!document.querySelector('.focus-batch, .focus-derive-selection input:checked')"))
    await selectAgents(['task2','task3','task6'])
    await click('.focus-batch__query')
    await until('second query editor',()=>read("document.activeElement?.matches('.focus-workspace-stage textarea')"))
    await win.webContents.debugger.sendCommand('Input.insertText',{text:'本周能开放设备管理预览吗？请说明进度、风险和建议。'})
    await click('.focus-workspace-stage .derive-recipient__actions button')
    await until('view replies',()=>read("!!document.querySelector('.focus-workspace-stage .derive-recipient__actions button:nth-child(2)')"))
    await click('.focus-workspace-stage .derive-recipient__actions button:nth-child(2)')
    const replyCount=()=>read("document.querySelectorAll('.focus-replies input[type=checkbox]').length")
    await until('two original replies and one unconfirmed input',async()=>await replyCount()===2)
    assert.equal(await read("document.querySelectorAll('.focus-replies__row').length"),3)
    await shot('replies-dark.png','Two new replies and one outstanding recipient')
    await click('.focus-replies__tabs button:nth-child(2)')
    for(const i of [1,2]) await click(`.focus-replies li:nth-child(${i}) input`)
    await click('.focus-replies__actions button:nth-child(2)')
    await until('compare the two original replies',()=>read("document.querySelectorAll('.focus-replies__compare section').length===2"))
    await shot('compare-dark.png','Compare the selected responses')
    await click('.focus-replies__actions button')
    await until('follow up only the pair',()=>read("document.activeElement.matches('textarea')"))
    await win.webContents.debugger.sendCommand('Input.insertText',{text:'如果只开放只读预览，哪些风险仍然存在？'})
    await resize(360)
    await read("collectionProof.theme('light', 'graphite')")
    await shot('follow-up-light-360.png','Only the two selected recipients will receive the new question')
    await escape()
    await until('seen answers remain visibly selected outside New',()=>read("document.querySelector('.focus-replies__actions [role=status]')?.textContent.includes('2 outside New')"))
    await click('.focus-replies__selected summary')
    await until('check both hidden recipients',()=>read("document.querySelectorAll('.focus-replies__selected button').length===2"))
    await shot('filtered-selection-light-360.png','Review both selected authors after comparison marked them read')
    await click('.focus-replies__tabs button:first-child')
    await resize(1200)
    await read("collectionProof.theme('dark', 'graphite')")
    await until('back to replies',async()=>await replyCount()===2)
    await click('[data-reply-origin="derive"]')
    await until('Derive target',()=>read("!!document.querySelector('.existing-agent-field button')"))
    await click('.existing-agent-field button')
    await until('eligible existing recipient',()=>read("!!document.querySelector('.selection-field__menu [data-value*=canonical-task4]')"))
    await click('.selection-field__menu [data-value*=canonical-task4]')
    await until('review original material',()=>read("!!document.querySelector('[data-task-confirm]:enabled')"))
    await click('.reply-material summary')
    await shot('derive-summary-dark.png','Review the two originals and selected summary Agent before delivery')
    await click('[data-task-confirm]')
    await until('summary and exact citations',()=>read("document.querySelectorAll('.focus-digest .reply-link').length===2 && !!document.querySelector('.focus-digest [role=status]')"))
    assert.deepEqual(await read("collectionProof.facts().submissions.map(s=>s.id)"),['task1','task5','task2','task3','task6','task4'])
    await shot('cited-summary-dark.png','Two verified citations and one unsupported reference')
    await click('[data-derive-again]')
    await until('one previous result selected',()=>read("document.querySelectorAll('.material-form ol li').length===1"))
    await shot('derive-again-dark.png','Review the earlier result separately from this draft')
    await escape()
    await resize(360)
    await read("collectionProof.theme('light', 'graphite')")
    await shot('cited-summary-light-360.png','Summary and recipients in a narrow window')
    await click('[data-derive-again]')
    await until('narrow new draft',()=>read("!!document.querySelector('.material-previous')"))
    await shot('derive-again-light-360.png','Inspect collapsed evidence and the single new input')
    await escape()
    await click('.focus-digest .reply-link')
    await until('citation restores the correct original answer',()=>read("document.querySelector('.focus-replies__compare')?.textContent.includes('登录流程')"))
    await shot('original-reply-light-360.png','Original author, text and conversation link after opening citation 1')
    await escape()
    await escape()
    await until('return to Focus',()=>read("!document.querySelector('.focus-replies')"))
    await click('[aria-label="Query history"]')
    await until('revisit the same summary',()=>read("document.querySelectorAll('.focus-digest .reply-link').length===2"))
    const longReply='.focus-replies__row[data-reply-origin="1"]'
    await until('original recipients reloaded',async()=>await replyCount()===2)
    await read(`document.querySelector('${longReply}').scrollIntoView({block:'center',behavior:'instant'})`)
    await painted()
    const before=await read("document.querySelector('.focus-replies').scrollTop")
    assert.ok(before>0, 'The long reply is opened from a scrolled list')
    await click(longReply)
    await until('long reply opens at the first line',()=>read(`(()=>{
      const n=document.querySelector('.focus-replies')
      return n?.scrollHeight>n?.clientHeight && n.scrollTop===0 && !!n.querySelector('.focus-replies__compare')
    })()`))
    await shot('long-reply-light-360.png','Read a long response from the top after scrolling through a summary')
    await click('.focus-replies__actions button')
    await until('editor is visible after leaving the end of the long answer',()=>read(`(()=>{
      const editor=document.activeElement, r=editor.getBoundingClientRect()
      return editor.matches('.focus-replies textarea') && r.top>=0 && r.bottom<=innerHeight
    })()`))
    await escape()
    await until('focus and offset return to the original row',()=>read(`document.activeElement.matches('${longReply}') && Math.abs(document.querySelector('.focus-replies').scrollTop-${before})<2`))
    result.after=await read('collectionProof.facts()')
    for (const key of ['sameSessions','sameTabs','sameLayouts','sameDrafts','sameFocus']) assert.equal(result.after[key],true,key)
    assert.deepEqual(result.after.controls,{stop:0,resume:0,write:0,launchAgent:0,interrupt:0})
    result.passed=true
    return
  }
  for(const theme of ['dark','light'])for(const width of [1200,360]){
    await resize(width);await read(`collectionProof.theme(${JSON.stringify(theme)})`)
    for(const value of ['cards','sections']){
      await board();await mode(value)
      await scanStart()
      await checkGroupBars(theme, width)
      if (width === 360 && value === 'cards') {
        await click('.global-focus-main [data-focus-collection] .focus-project-preferences__trigger')
        await until('Zone layout remains reachable in narrow Project preferences', () =>
          read("!!document.querySelector('[data-focus-project-preferences] .focus-zone-layout__choices button')?.offsetWidth"))
        for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
        await until('Project preferences closed', () => read("!document.querySelector('[data-focus-project-preferences]')"))
        await scanStart()
      }
      assert.deepEqual(await cards(),expected,'Mode/width/theme never duplicates or drops an original Agent')
      const geometry=await read(`(()=>{const root=document.querySelector('.global-focus-main'),r=root.getBoundingClientRect();return{left:r.left,right:r.right,viewport:innerWidth,scrollWidth:root.scrollWidth,clientWidth:root.clientWidth}})()`)
      assert.ok(geometry.left>=0&&geometry.right<=geometry.viewport+1&&geometry.scrollWidth<=geometry.clientWidth+1,JSON.stringify(geometry))
      if(value==='cards')assert.equal(await read(`document.querySelectorAll('.global-focus-main [data-focus-topic-section]').length`),0)
      else assert.ok(await read(`document.querySelectorAll('.global-focus-main [data-focus-topic-section]').length`)>0)
      if(value==='cards'){
        const longTitle = await read(`(() => {
          const label = [...document.querySelectorAll('.global-focus-main .focus-zone-tags .focus-context__topic')]
            .find(item => item.textContent.length > 40)
          if (!label) return null
          const text = label.lastElementChild
          const range = document.createRange()
          range.selectNodeContents(text)
          return { name: text.textContent, accessible: label.getAttribute('aria-label'), tooltip: label.title,
            lines: new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size,
            width: text.clientWidth, available: label.clientWidth, content: text.scrollWidth }
        })()`)
        assert.ok(longTitle && longTitle.width > 0 && longTitle.width <= longTitle.available &&
          longTitle.lines === 1 && longTitle.accessible.includes(longTitle.name) && longTitle.tooltip.includes(longTitle.name),
          'Keep the original long Topic in one visible tag with its full accessible name and tooltip: ' + JSON.stringify(longTitle))
        result.longTopic??=[];result.longTopic.push({theme,width,...longTitle})
      }
      await shot(`board-${value}-${theme}-${width}.png`,`${value} · ${theme} · ${width} · project and topic scan`)
      if(theme==='dark'){
        await read(`(()=>{const rows=document.querySelector('.focus-project-lanes__rows');rows.scrollTop=rows.scrollHeight})()`);await painted()
        await shot(`sources-${value}-${width}.png`,`${value} · ${width} · all memberships, confirmed Inbox and unknown sources`)
      }
    }
  }
  await resize(1200);await read(`collectionProof.theme('dark')`);await mode('cards');await read(`collectionProof.metadataError(true)`);await painted()
  await scanStart()
  await until('original visible Category service notice',()=>read(`!![...document.querySelectorAll('.focus-project-lanes__recovery')].find(n=>n.textContent==='Details unconfirmed')`))
  const notice=await read(`(()=>{const n=[...document.querySelectorAll('.focus-project-lanes__collection-notice')].find(n=>n.textContent==='Details unconfirmed'),r=n.getBoundingClientRect(),s=getComputedStyle(n);return{x:r.left+r.width/2,y:r.top+r.height/2,width:r.width,scrollWidth:n.scrollWidth,clientWidth:n.clientWidth,text:n.textContent}})()`)
  assert.ok(notice.width>0&&notice.scrollWidth<=notice.clientWidth+1,'Complete unconfirmed service meaning is visibly readable')
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:notice.x,y:notice.y,buttons:0})
  await until('original full Category failure tooltip visible',()=>read(`document.querySelector('.workbench-tab-name-tooltip')?.textContent.includes('Private Project metadata read failed')`))
  await painted()
  result.categoryNotice={...notice,fullExplanation:await read(`document.querySelector('.workbench-tab-name-tooltip').textContent`)}
  await shot('category-service-notice.png' ,'Original Category read failure keeps membership and Agent capability')
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:2,y:2,buttons:0});await read(`collectionProof.metadataError(false)`);await painted()
  for(const width of [1200,360]){
    await resize(width);await read(`collectionProof.view('settings')`)
    await until('original settings',()=>read(`!!document.querySelector('.focus-settings [data-settings-field="topic-presentation"]')`))
    await click('[data-settings-field="topic-presentation"] input[value="sections"]')
    await until('same shared preview uses sections',()=>read(`!!document.querySelector('.focus-settings-preview [data-focus-topic-section]')`))
    await shot(`settings-sections-${width}.png`,'Actual settings draft changes the original shared preview before save')
    if(width===360){await inspectPreview();await shot('settings-preview-sections-360.png','Original View preview reaches the complete narrow shared Topic sections')}
    assert.equal(await read('collectionProof.facts().mode'),'cards','Unsaved draft does not change actual Focus')
    await click('[data-settings-field="topic-presentation"] input[value="cards"]')
    await until('shared preview returns cards',()=>read(`!document.querySelector('.focus-settings-preview [data-focus-topic-section]')`))
    await shot(`settings-cards-${width}.png`,'Actual settings default card Topic treatment')
    if(width===360){await inspectPreview();await shot('settings-preview-cards-360.png','Original View preview reaches the complete narrow shared Topic card provenance')}
    if(headingMode&&width===1200){
      const origin=await read(`(()=>{const pane=document.querySelector('[data-settings-pane]'),n=document.querySelector('.focus-settings-preview .focus-project-lanes__axis');if(!n)throw new Error('Original example heading missing');const scroll=pane.scrollTop;n.scrollIntoView({block:'nearest'});n.focus();const r=n.getBoundingClientRect();return{scroll,x:r.x+r.width/2,y:r.y+r.height/2}})()`)
      for(const type of ['mousePressed','mouseReleased'])await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,x:origin.x,y:origin.y,button:'right',buttons:type==='mousePressed'?2:0,clickCount:1})
      await painted();assert.equal(await read(`!!document.querySelector('[role="menu"],.topic-dialog,.space-icon-picker')`),false,'Settings examples never resolve real resource menus on right click')
      for(const type of ['keyDown','keyUp'])await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'F10',code:'F10',windowsVirtualKeyCode:121,modifiers:8})
      await painted();assert.equal(await read(`!!document.querySelector('[role="menu"],.topic-dialog,.space-icon-picker')`),false,'Settings example keyboard never opens a real resource menu')
      await read(`(()=>{document.querySelector('[data-settings-field="topic-presentation"] input[value="cards"]').focus();document.querySelector('[data-settings-pane]').scrollTop=${origin.scroll}})()`)
      result.previewHeadingIsolation={nativeRightClick:true,nativeShiftF10:true,noBusinessMenu:true}
    }
  }
  await resize(1200);await click('[data-settings-field="topic-presentation"] input[value="sections"]')
  await click('[data-settings-save-bar] button')
  await until('original authored preference saved via private transport',()=>read(`collectionProof.facts().mode==='sections'`))
  await board();await until('actual scan matches saved mode',()=>read(`document.querySelector('.global-focus-surface').dataset.focusTopicPresentation==='sections'`))
  await shot('saved-mode-on-board.png','Saved authored preference reaches actual Focus; private transport only')
  if(headingMode)await headingScenes()
  result.after=await read('collectionProof.facts()')
  for(const key of ['sameSessions','sameTabs','sameLayouts','sameDrafts','sameFocus'])assert.equal(result.after[key],true,key)
  assert.deepEqual(result.after.controls,{stop:0,resume:0,write:0,launchAgent:0,interrupt:0})
  for(const key of ['topicWrites','avatarWrites','reveals','terminalOpens','workspaceSelections'])assert.deepEqual(result.after.headingTransport[key],[],key)
  assert.equal(result.after.headingTransport.iconWrites.length,headingMode?1:0)
  assert.deepEqual(await cards(),expected)
  result.passed=true
}catch(error){if(win)try{result.previewDiagnostics=await win.webContents.executeJavaScript(`(()=>{const p=document.querySelector('[data-settings-pane]'),v=document.querySelector('.focus-settings-preview');return{visibility:document.visibilityState,active:document.activeElement?.outerHTML.slice(0,300),pane:p?.getBoundingClientRect().toJSON(),scroll:[p?.scrollTop,p?.scrollHeight,p?.clientHeight],preview:v?.getBoundingClientRect().toJSON(),enabled:v?.dataset.active}})()`)}catch{};result.failure={name:error?.name??typeof error,message:error?.message??String(error),stack:error?.stack};if(win)try{await fs.writeFile(path.join(evidence,'failure.png'),(await win.webContents.capturePage()).toPNG())}catch{}}
finally{await fs.writeFile(path.join(evidence,'actual.json'),JSON.stringify(result,null,2)+'\n');if(win&&!win.isDestroyed())win.destroy();app.exit(result.passed?0:1)}})
