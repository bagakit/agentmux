const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { app, BrowserWindow } = require('electron')
const [html, privateRoot, mode, generationJson] = process.argv.slice(2)
const generation = JSON.parse(generationJson)
app.setPath('userData', path.join(privateRoot, 'user-data'))
app.setPath('sessionData', path.join(privateRoot, 'session-data'))
const result = { passed: false, pid: process.pid, generation, operations: [], images: [], matrix: [], boundary: 'Actual WorkspaceSidebar, SpaceTopicsTree, store disclosure/density and CSS; controlled preview API resource facts; native mouse and keyboard; private Electron profile. No user App or real Run. Legacy restore uses fixture state injection.' }
result.processGeneration=`${generation.id}:${mode ?? 'seed'}:${process.pid}`
let win
let original
app.whenReady().then(async () => {
  const read = expression => win.webContents.executeJavaScript(expression)
  const until = async expression => {
    const deadline = Date.now() + 5000
    do {
      if (await read(expression)) return
      await new Promise(resolve => setTimeout(resolve, 20))
    } while (Date.now() < deadline)
    throw new Error(`Space tree did not settle: ${expression}`)
  }
  const settle = async () => {
    await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    await read('Promise.allSettled(document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().iterations)).map(animation => animation.finished))')
  }
  const capture = async name => {
    await settle()
    const bytes = (await win.webContents.capturePage()).toPNG()
    fs.writeFileSync(path.join(privateRoot, name), bytes)
    result.images.push({file:name,sha256:createHash('sha256').update(bytes).digest('hex'),scene:name.slice(0,-4),phase:mode ?? 'seed',pid:process.pid,generation:generation.id})
  }
  const aligned = (a, b, message) => assert.ok(Math.abs(a - b) < .5, `${message}: ${a} vs ${b}`)
  const checkRestraint = async expectedGap => {
    const facts = await read('window.spaceVisualRestraint()')
    assert.equal(facts.boundaries.length, 2)
    aligned(facts.boundaries[0], expectedGap, 'Motes to All Topics follows the selected density')
    aligned(facts.boundaries[1], expectedGap, 'All Topics to Devices follows the selected density')
    assert.equal(facts.rowGap, '2px', 'section-internal rhythm remains unchanged')
    assert.equal(facts.sectionContainerGap, '0px', 'section container cannot add a second gap')
    assert.equal(facts.indent, 12)
    assert.equal(facts.controls.length, 2)
    const active = facts.controls.filter(control => control.active)
    assert.ok(active.length > 0, 'real Space selected controls must be present')
    for (const control of active) {
      assert.equal(control.hovered, false)
      assert.equal(control.pressed, false)
      assert.equal(control.fill, facts.surface2, 'Space static active fill is restrained')
      assert.equal(control.shadow, 'none', 'Space static active has no strengthening shadow')
      assert.equal(control.radius, '6px')
      assert.equal(control.box.width, 28); assert.equal(control.box.height, 28)
      assert.ok(control.box.x >= 80, 'Space controls stay clear of traffic lights')
    }
    const globalActive = facts.globalControls.filter(control => control.active)
    assert.ok(globalActive.length > 0, 'actual shared global Chrome controls are mounted')
    for (const control of globalActive) {
      assert.equal(control.fill, facts.surface3, 'global active fill stays unchanged')
      assert.notEqual(control.shadow, 'none', 'global active strengthening stays unchanged')
    }
    return facts
  }
  const check = g => {
    assert.equal(g.topicCount, 0, 'All Topics owns the overview; Topic members are not duplicated in the left tree')
    assert.equal(g.allTopicsCount, 13, 'All Topics keeps the real Topic count')
    for (const key of ['mote', 'topics', 'category', 'pinnedTopic', 'standalone', 'alpha', 'core', 'beta', 'group']) {
      assert.ok(g[key]?.titleVisible && g[key].icon?.width > 0 && g[key].title?.width > 0, `${key} must be rendered and readable`)
    }
    for (const [name, section] of Object.entries(g.sections)) {
      assert.ok(section?.titleVisible && section.icon?.width > 0 && section.glyph?.width > 0 && section.title?.width > 0, `${name} heading must be visible`)
      aligned(section.icon.x, g.topics.icon.x, `${name} heading shares the top-level icon column`)
      aligned(section.title.x, g.topics.title.x, `${name} heading shares the top-level title column`)
    }
    for (const member of [g.standalone, g.group, g.category]) {
      aligned(member.icon.x - g.sections.folders.icon.x, g.indent, 'project identity adds one level under its device')
      assert.ok(member.title.x - g.sections.folders.title.x >= g.indent - .5, 'project title remains indented')
    }
    assert.ok(g.indent >= 12, 'every density retains meaningful nesting')
    aligned(g.alpha.icon.x - g.group.icon.x, g.indent, 'group adds exactly one level')
    aligned(g.core.icon.x - g.alpha.icon.x, g.indent, 'nested Folder adds exactly one level')
    aligned(g.alpha.icon.x, g.beta.icon.x, 'group siblings align')
    assert.ok(g.topics.title.width > 0, 'section label remains readable')
    assert.ok(g.category.title.width > 0, 'Category project entry remains readable')
    aligned(g.category.box.height, g.standalone.box.height, 'Topic project and Folder row rhythm')
    assert.ok(g.category.text.includes('Knowledge') && g.category.text.includes('13') && g.category.label.includes('13 Topics'), 'Category row shows the real project name and Topic count')
    assert.ok(g.pinnedTopic.label.includes('Open pinned Topic'), 'confirmed pinned Topic remains a reachable child row')
    aligned(g.pinnedTopic.icon.x - g.category.icon.x, g.indent, 'pinned Topic adds exactly one Category child level')
    assert.ok(g.mote.box.y >= g.sections.motes.box.bottom, 'collaborators follow the Motes heading')
    assert.equal(g.moteAvatarSize, 45, 'the collaborator default is independent of row density')
    aligned(g.mote.icon.width, g.moteAvatarSize, 'collaborator avatar width')
    aligned(g.mote.icon.height, g.moteAvatarSize, 'collaborator avatar height')
    aligned(g.mote.glyph.width, g.mote.icon.width, 'Mote glyph fills the avatar cell')
    assert.equal(g.moteNames.length, 2)
    for (const { size, box, tile, avatar } of g.moteNames) {
      assert.ok(size >= 10, `Collaborator names must meet the 10px minimum, got ${size}px`)
      assert.ok(box.width > 0 && box.height > 0 && box.x >= tile.x && box.right <= tile.right &&
        box.y >= avatar.bottom && box.bottom <= tile.bottom, 'collaborator name stays below its avatar inside the tile')
    }
    assert.ok(g.moteMore?.width > 0 && g.moteMore.height > 0 && g.moteMore.x >= g.mote.box.x &&
      g.moteMore.right <= g.mote.box.right && g.moteMore.bottom <= g.mote.box.bottom, 'Mote actions stay inside the tile')
    assert.ok(g.scroll && g.scroll.scrollWidth <= g.scroll.clientWidth, 'one bounded scroll surface')
    assert.ok(g.activity.length > 0, 'real status consumer must render a nonempty metric cluster')
    for (const activity of g.activity) assert.ok(activity.box.right <= g.rail.right, 'status cluster stays inside the rail')
    assert.ok(g.standalone.title.right <= g.standalone.activity.x, 'status cluster does not overlap the Folder title')
    assert.deepEqual(g.original, original)
  }
  const checkIdentities = async () => {
    const facts = await read('window.spaceTreeIdentityFacts()')
    assert.ok(facts.sprite?.visible && facts.sprite.symbols > 0, 'actual client-ui theme runtime sprite must be mounted')
    const visibleSemanticIcons = facts.semanticIcons.filter(icon => icon.visible)
    assert.ok(visibleSemanticIcons.length > 0 && facts.pins.length >= 4 && facts.folders.length >= 4)
    for (const icon of visibleSemanticIcons) {
      assert.ok(icon.box?.width > 0 && icon.box?.height > 0 && icon.visible, `semantic icon ${icon.name} must be visible in the real rail`)
      assert.ok(icon.name && icon.href === `#agentmux-icon-${icon.name}`, `semantic icon ${icon.name} must reference the mounted runtime sprite`)
    }
    const category = facts.sections.find(section => section.label && !['Motes', 'All Topics'].includes(section.label))
    assert.ok(category?.glyph && category.semantic && category.href && facts.groupGlyphs.length > 0, 'actual device/folder identity and path-group glyphs must be present')
    for(const glyph of facts.groupGlyphs) {
      const distinct = category.semantic && glyph.semantic
        ? glyph.semantic !== category.semantic
        : glyph.glyph !== category.glyph
      assert.ok(glyph.glyph && distinct, 'automatic path group is distinct from the actual device/folder identity')
    }
    const monograms=facts.icons.filter(icon=>icon.monogram)
    assert.ok(monograms.length > 0,'real automatic monograms are mounted')
    for(const icon of monograms) {
      assert.ok(icon.box?.width > 0 && icon.box?.height > 0,'Space automatic monograms are visible')
      assert.notEqual(icon.color,'rgba(0, 0, 0, 0)','Space automatic monograms retain a visible identity color')
    }
    assert.ok(facts.icons.some(icon=>icon.image),'detected automatic asset has a real consumer')
    for(const pin of facts.pins) {
      assert.ok(pin.box.width>=10&&pin.box.width<=11.1&&pin.box.height>=10&&pin.box.height<=11.1,'actual pin SVG stays small')
      assert.ok(pin.target.width>pin.box.width&&pin.target.height>pin.box.height,'pin retains a larger target')
    }
    const pinned=facts.folders.filter(folder=>folder.ownPins.length>0)
    assert.equal(pinned.length, 3, 'The Topic project, parent repository and nested repository each have their own pins')
    assert.equal(pinned.flatMap(folder => folder.ownPins).filter(pin => pin.owner === '__scratch__').length, 1)
    for(const folder of facts.folders) {
      assert.deepEqual(folder.nestedFolders,[],'Folder background excludes real nested Folder descendants')
      assert.equal(folder.pinned,folder.ownPins.length>0)
      if(!folder.pinned) { assert.equal(folder.fill,'rgba(0, 0, 0, 0)'); continue }
      assert.notEqual(folder.fill,'rgba(0, 0, 0, 0)','continuous pinned owner has a real background')
      assert.ok(folder.row.width>0&&folder.box.width>0)
      for(const pin of folder.ownPins) {
        assert.equal(pin.parent, folder.id)
        if (pin.owner !== '__scratch__') assert.equal(pin.owner, folder.id)
        assert.ok(pin.box.y>=folder.box.y&&pin.box.bottom<=folder.box.bottom+.5,'self pin is inside Folder background')
        assert.ok(pin.box.x>=folder.box.x&&pin.box.right<=folder.box.right+.5)
        aligned(pin.icon.x-folder.icon.x,12,'a pinned branch or Topic adds one real child level')
      }
      for(const other of facts.folders.filter(other=>other.id!==folder.id))
        assert.ok(other.box.y>=folder.box.bottom-.5||other.box.bottom<=folder.box.y+.5,'background does not swallow sibling or nested Folder')
    }
    return facts
  }
  try {
    win = new BrowserWindow({ width: 260, height: 760, useContentSize: true, show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling:false } })
    await win.loadFile(html)
    await until('window.spaceTreeGeometry && document.querySelectorAll(".space-mote-row").length === 2')
    const initialGeometry = await read('window.spaceTreeGeometry()')
    assert.equal(initialGeometry.topicCount, 0, `left tree still contains Topic rows: ${JSON.stringify(initialGeometry)}`)
    assert.equal(initialGeometry.allTopicsCount, 13, `All Topics count is not the real fixture count: ${JSON.stringify(initialGeometry)}`)
    original = await read('window.spaceTreeBaseline')
    if (mode === 'restore') {
      const retained = await read('window.spaceTreeRetained')
      assert.ok(retained && retained.sessions.length > 0 && Object.keys(retained.tabs).length > 0)
      assert.equal(await read('document.querySelector(".project-rail").dataset.railDensity'), 'dense')
      assert.deepEqual(await read('window.spaceTreeDisclosure()'), retained.collapsedProjectGroups)
      assert.equal(await read('document.querySelectorAll(".space-topic-row").length'), 0)
      assert.ok(await read('!!document.querySelector(".space-mote-row")'))
      assert.equal(await read('document.querySelector(".space-mote-row").dataset.spaceNav'), 'topic:launcher:review')
      assert.deepEqual(retained.pinnedItems.__scratch__, ['view:0', 'launcher:review'])
      assert.equal(await read('document.querySelector("[data-space-pin-owner=\\"__scratch__\\"]").getAttribute("aria-label")'), 'Open pinned Topic · Release planning and decisions')
      assert.deepEqual((await read('window.spaceTreeGeometry()')).original, original)
      await capture('restart.png')
      result.restart = { retained, distinctProcess: true }
      result.workface={before:original,after:(await read('window.spaceTreeGeometry()')).original,preserved:true}
      result.operations.push({input:'legacy-fixture-state-readback',productionInitialize:false})
      result.passed = true
      return
    }

    assert.equal(original.sessions.length, 30)
    assert.equal(Object.keys(original.tabs).length, 1)
    assert.ok(original.layouts.standalone)
    if(mode==='baseline') {
      result.baseline={captureOnly:true,newContracts:'not-asserted'}
      win.webContents.debugger.attach('1.3')
      const input=(method,params)=>win.webContents.debugger.sendCommand(method,params)
      for(const tier of ['default','compact','dense']) {
        while((await read('document.querySelector(".project-rail").dataset.railDensity ?? "default"'))!==tier) {
          const point=await read('(() => {const node=document.querySelector(".space-tree-search > button:last-child");const r=node.getBoundingClientRect();if(!r.width||!r.height)throw new Error("Missing density control");return {x:r.x+r.width/2,y:r.y+r.height/2}})()')
          for(const type of ['mousePressed','mouseReleased']) await input('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...point})
          result.operations.push({input:'native-pointer',selector:'.space-tree-search > button:last-child'})
        }
        for(const width of [180,240]) for(const appearance of ['dark','light']) {
          win.setContentSize(width,1040)
          await until(`innerWidth===${width}&&innerHeight===1040`)
          await read(`window.spaceTreeTheme(${JSON.stringify(appearance)})`)
          await input('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1})
          const geometry=await read('window.spaceTreeGeometry()')
          assert.ok(geometry.mote?.box.width>0&&geometry.category?.title.width>0&&geometry.alpha?.title.width>0,'Historical scene is mounted and nonempty')
          assert.equal(geometry.topicCount,0)
          assert.equal(geometry.allTopicsCount,13)
          assert.deepEqual(geometry.original,original)
          const file=`matrix-${tier}-${width}-${appearance}.png`
          await capture(file)
          result.matrix.push({density:tier,width,appearance,geometry,file,pid:process.pid,generation:generation.id})
          result.operations.push({input:'native-density-and-viewport',density:tier,width,appearance})
        }
      }
      result.workface={before:original,after:(await read('window.spaceTreeGeometry()')).original,preserved:true}
      result.passed=true
      return
    }
    await capture('default.png')
    const g = await read('window.spaceTreeGeometry()')
    result.default = g
    check(g)
    result.restraint = { default:await checkRestraint(12) }
    const rich = await read('(() => { const category = document.querySelector("[data-space-nav][data-project-entry-space]"); return { title:category?.querySelector("strong")?.textContent ?? "", count:category?.closest(".project-rail-row-shell")?.querySelector(".project-topic-overview")?.textContent ?? "", categoryLabel:category?.getAttribute("aria-label") ?? "", topicRows:document.querySelectorAll(".space-topic-row").length } })()')
    assert.equal(rich.topicRows, 0)
    assert.equal(rich.title, 'Knowledge')
    assert.equal(rich.count, '13')
    assert.equal(rich.categoryLabel, 'Knowledge overview · 13 Topics')
    for (const width of [274, 180]) {
      win.setContentSize(width, 760)
      await until(`innerWidth === ${width}`)
      const richGeometry = await read('window.spaceTreeGeometry()')
      check(richGeometry)
      assert.ok(richGeometry.category.title.width >= 20, 'Category name stays readable in the narrow rail')
      await capture(`rich-${width}.png`)
    }
    win.setContentSize(260, 760)
    await until('innerWidth === 260')
    result.rich = rich
    win.webContents.debugger.attach('1.3')
    const input = (method, params) => win.webContents.debugger.sendCommand(method, params)
    await input('Emulation.setFocusEmulationEnabled', { enabled: true })
    const click = async selector => {
      const r = await read(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); node.scrollIntoView({block:'nearest'}); const r = node.getBoundingClientRect(); return {x:r.x + r.width/2, y:r.y + r.height/2} })()`)
      for (const type of ['mousePressed', 'mouseReleased']) await input('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...r })
      result.operations.push({input:'native-pointer',selector})
    }
    const clickMenuItem = async text => {
      const r = await read(`(() => { const node = [...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === ${JSON.stringify(text)}); if (!node) throw new Error('Missing menu item: ' + ${JSON.stringify(text)}); node.scrollIntoView({block:'nearest'}); const r = node.getBoundingClientRect(); return {x:r.x + r.width/2, y:r.y + r.height/2} })()`)
      for (const type of ['mousePressed', 'mouseReleased']) await input('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...r })
      result.operations.push({input:'native-pointer',selector:`[role="menuitem"]:${text}`})
    }
    const originalDisclosure = await read('window.spaceTreeDisclosure()')
    await click('[data-space-pin-owner][aria-label="review/long-branch-name"]')
    result.pinNavigation=await read('window.spaceTreeOpenCalls')
    assert.deepEqual(result.pinNavigation,[{kind:'folder',id:'alpha-review'}],'actual branch pin reaches its registered worktree')
    await read('window.spaceTreeOpenCalls.length=0')
    for (const label of ['Create Mote', 'New Topic in Inbox']) {
      await click('[aria-label="Add Space"]')
      await clickMenuItem(label)
    }
    await click('[aria-label="Open Folder"]')
    await until('window.spaceTreeOpenCalls.length === 3')
    result.creationCalls = await read('window.spaceTreeOpenCalls')
    assert.deepEqual(result.creationCalls, [{kind:'mote'}, {kind:'topic'}, {kind:'open-folder'}])
    assert.deepEqual(await read('window.spaceTreeDisclosure()'), originalDisclosure)
    await read('window.spaceTreeOpenCalls.length = 0')
    for (const tier of ['compact', 'dense']) {
      await click('.space-tree-search > button:last-child')
      await until(`document.querySelector('.project-rail').dataset.railDensity === '${tier}'`)
      result[tier] = await read('window.spaceTreeGeometry()'); check(result[tier])
      result.restraint[tier] = await checkRestraint(tier === 'compact' ? 8 : 6)
      assert.equal(result[tier].indent, result.default.indent)
      assert.ok(result[tier].standalone.icon.width < (tier === 'compact' ? result.default.standalone.icon.width : result.compact.standalone.icon.width))
      assert.ok(result[tier].standalone.box.height < (tier === 'compact' ? result.default.standalone.box.height : result.compact.standalone.box.height))
      await capture(`${tier}.png`)
    }
    for(const tier of ['default','compact','dense']) {
      while((await read('document.querySelector(".project-rail").dataset.railDensity ?? "default"'))!==tier)
        await click('.space-tree-search > button:last-child')
      for(const width of [180,240]) for(const appearance of ['dark','light']) {
        win.setContentSize(width,1040)
        await until(`innerWidth===${width} && innerHeight===1040`)
        await read(`window.spaceTreeTheme(${JSON.stringify(appearance)})`)
        await input('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1})
        await read('window.spaceTreeIdentityFacts()')
        await settle()
        await new Promise(resolve=>setTimeout(resolve,160))
        const geometry=await read('window.spaceTreeGeometry()')
        check(geometry)
        const facts=await checkIdentities()
        const restraint=await checkRestraint(tier==='default'?12:tier==='compact'?8:6)
        const file=`matrix-${tier}-${width}-${appearance}.png`
        await capture(file)
        result.matrix.push({density:tier,width,appearance,geometry,facts,restraint,file,pid:process.pid,generation:generation.id})
        result.operations.push({input:'native-density-and-viewport',density:tier,width,appearance})
      }
    }
    assert.equal(result.matrix.length,12)
    await read('window.spaceTreeTheme("dark")')
    win.setContentSize(260,760)
    await until('innerWidth===260&&innerHeight===760')
    assert.equal((await read('window.spaceTreeGeometry()')).topicExpanded, undefined)
    assert.ok(await read('!!document.querySelector(\'[data-workspace-id="alpha"]\')'))
    await click('.project-rail-group__header')
    await until('!document.querySelector(\'[data-workspace-id="alpha"]\')')
    assert.ok(await read('document.querySelector(".project-rail-group__label").getBoundingClientRect().width > 0'))
    assert.equal((await read('window.spaceTreeGeometry()')).topicCount, 0)
    await click('.project-rail-group__header')
    await until('!!document.querySelector(\'[data-workspace-id="alpha"]\')')
    const press = async key => {
      const codes = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, Escape: 27, Enter: 13, Tab: 9 }
      for (const type of ['keyDown', 'keyUp']) await input('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: codes[key], ...(key === 'Enter' && type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {}) })
      result.operations.push({input:'native-keyboard',key})
    }
    const tabThroughRail = async target => {
      await click('[aria-label="Find Spaces"]')
      const steps = []
      const limit = await read('document.querySelectorAll(".project-rail button").length')
      for (let index = 0; index < limit; index++) {
        await press('Tab')
        await settle()
        const step = await read(`(() => {
          const node = document.activeElement
          return {
            label: node.getAttribute('aria-label'), target: node.matches(${JSON.stringify(target)}),
            density: node.matches('.space-tree-search > button:last-child'),
            disclosure: node.matches('.space-motes-heading [data-space-disclosure]'),
            more: node.matches('.space-mote-entry .mote-directory-more'),
            visible: node.matches('.project-rail button:focus-visible') &&
              node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
          }
        })()`)
        steps.push(step)
        assert.ok(step.visible, `Tab left the visible rail controls: ${JSON.stringify(steps)}`)
        if (step.target) return steps
      }
      assert.fail(`Tab did not reach ${target}: ${JSON.stringify(steps)}`)
    }
    result.topicTabPath = await tabThroughRail('[aria-label="All Topics overview"]')
    assert.ok(result.topicTabPath[0].density && result.topicTabPath[1].disclosure)
    assert.equal(result.topicTabPath.filter(step => step.more).length, 2, 'keyboard focus reveals both collaborators’ actions')
    result.focus = (await read('window.spaceTreeGeometry()')).focus
    assert.equal(result.focus.visible, true)
    assert.notEqual(result.focus.outline, 'none')
    win.setContentSize(180, 340)
    await until('innerWidth === 180 && innerHeight === 340')
    result.narrow = await read('window.spaceTreeGeometry()'); check(result.narrow)
    assert.ok(result.narrow.scroll.scrollHeight > result.narrow.scroll.clientHeight)
    await capture('narrow.png')
    const scroll = result.narrow.scroll.box
    await input('Input.dispatchMouseEvent', { type: 'mouseWheel', x: scroll.x + scroll.width / 2,
      y: scroll.y + scroll.height / 2, deltaX: 0, deltaY: 10000 })
    await until('document.querySelector(".space-tree").scrollTop > 0')
    const bottom = await read('window.spaceTreeGeometry()')
    assert.ok(bottom.beta.box.bottom <= bottom.scroll.box.bottom + .5)
    assert.deepEqual(bottom.header, result.narrow.header, 'heading stays fixed while tree scrolls')
    result.scrolled = bottom
    await capture('scrolled.png')
    await click('.project-rail-group__header')
    await until('!document.querySelector(\'[data-workspace-id="alpha"]\')')
    result.collapsed = await read('window.spaceTreeGeometry()')
    assert.ok(result.collapsed.group.title.width >= 20, 'collapsed group keeps a readable name beside address and live counts')
    assert.equal(result.collapsed.activity.length, 3, 'collapsed Folder view keeps all three real visible activity owners')
    assert.ok(result.collapsed.activity.every(item => item.label.includes('Agent activity')))
    assert.ok(result.collapsed.group.title.right <= result.collapsed.group.activity.x)
    assert.ok(result.collapsed.scroll.scrollWidth <= result.collapsed.scroll.clientWidth)
    assert.deepEqual(result.collapsed.original, original)
    await capture('collapsed.png')
    const disclosureHover = await read('(() => { const node = document.querySelector(".space-motes-heading [data-space-disclosure]"); node.scrollIntoView({block:"nearest"}); const r=node.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2} })()')
    await input('Input.dispatchMouseEvent', { type:'mouseMoved', ...disclosureHover })
    await capture('disclosure-hover.png')
    await input('Input.dispatchMouseEvent', { type:'mouseMoved', x:10, y:10 })
    result.disclosureTabPath = await tabThroughRail('.space-motes-heading [data-space-disclosure]')
    assert.deepEqual(result.disclosureTabPath.map(step => step.density), [true, false],
      'Tab from search reaches density and then the independent Mote disclosure')
    result.disclosureFocus = await read('({ visible:document.activeElement.matches(":focus-visible"), outline:getComputedStyle(document.activeElement).outlineStyle, label:document.activeElement.getAttribute("aria-label") })')
    assert.equal(result.disclosureFocus.visible, true)
    assert.notEqual(result.disclosureFocus.outline, 'none')
    await capture('disclosure-focus.png')
    result.disclosureGlyph = await read('(() => { const control=document.querySelector(".space-motes-heading [data-space-disclosure]"); const icon=control.querySelector(".space-disclosure__hint svg"); return {expanded:control.getAttribute("aria-expanded"), hint:getComputedStyle(control.querySelector(".space-disclosure__hint")).opacity, width:control.getBoundingClientRect().width, semantic:icon.getAttribute("data-semantic-icon"), href:icon.querySelector("use")?.getAttribute("href"), label:control.getAttribute("aria-label")} })()')
    assert.equal(result.disclosureGlyph.expanded, 'true')
    assert.equal(result.disclosureGlyph.semantic, 'navigation.down')
    assert.equal(result.disclosureGlyph.href, '#agentmux-icon-navigation.down')
    assert.ok(result.disclosureGlyph.width <= 15)
    assert.equal(result.disclosureGlyph.hint, '1')
    await click('.space-motes-heading [data-space-disclosure]')
    await until('document.querySelector(".space-motes-heading [data-space-disclosure]")?.getAttribute("aria-expanded") === "false"')
    const collapsedDisclosureGlyph = await read('(() => { const icon=document.querySelector(".space-motes-heading [data-space-disclosure] .space-disclosure__hint svg"); return {semantic:icon.getAttribute("data-semantic-icon"), href:icon.querySelector("use")?.getAttribute("href")} })()')
    assert.equal(collapsedDisclosureGlyph.semantic, 'navigation.disclosure')
    assert.equal(collapsedDisclosureGlyph.href, '#agentmux-icon-navigation.disclosure')
    await click('.space-motes-heading [data-space-disclosure]')
    await until('document.querySelector(".space-motes-heading [data-space-disclosure]")?.getAttribute("aria-expanded") === "true"')
    const savedDisclosure = await read('window.spaceTreeDisclosure()')
    const savedScroll = await read('document.querySelector(".space-tree").scrollTop')
    const deviceStatus = () => read(`[...document.querySelectorAll('.space-devices-title button, .space-tree > .mesh-space-status summary')]
      .filter(node => node.checkVisibility()).map(node => node.getAttribute('aria-label') ?? node.textContent)`)
    const savedDeviceStatus = await deviceStatus()
    assert.ok(savedDeviceStatus.includes('Refresh Mesh devices'))
    const visibleMessages = () => read(`[...document.querySelectorAll('.space-tree-empty[role="status"]')]
      .filter(node => node.getClientRects().length).map(node => node.textContent)`)

    await click('[aria-label="Find Spaces"]')
    await input('Input.insertText', { text: 'core' })
    await until('!!document.querySelector(\'[data-workspace-id="core"]\') && !document.querySelector(\'[data-workspace-id="beta"]\')')
    result.found = await read('window.spaceTreeGeometry()')
    result.foundIdentityFacts=await read('window.spaceTreeIdentityFacts()')
    assert.ok(result.foundIdentityFacts.folders.length>0)
    for(const folder of result.foundIdentityFacts.folders) {
      assert.equal(folder.pinned,false,'search reveals Folder ancestors without unrelated pin-background')
      assert.deepEqual(folder.ownPins,[])
    }
    assert.equal(result.found.topicCount, 0)
    assert.ok(result.found.alpha && result.found.core, 'search reveals the original collapsed ancestor and its matching child')
    assert.ok(result.found.core.box.y >= result.found.scroll.box.y && result.found.core.box.bottom <= result.found.scroll.box.bottom,
      'the matching child is visible without scrolling the narrow rail')
    assert.deepEqual(await deviceStatus(), savedDeviceStatus)
    assert.deepEqual(await visibleMessages(), [], 'a Folder match suppresses all empty search notices')
    assert.equal(await read('document.activeElement.matches(\'[aria-label="Find Spaces"]\')'), true)
    assert.deepEqual(await read('window.spaceTreeDisclosure()'), savedDisclosure)
    await capture('found.png')
    await click('[data-workspace-id="core"]')
    await read('window.spaceTreeOpenCalls.length = 0')
    await press('ArrowLeft')
    assert.equal(await read('document.activeElement.dataset.workspaceId'), 'alpha')
    await press('ArrowRight')
    assert.equal(await read('document.activeElement.dataset.workspaceId'), 'core')
    await press('Home')
    assert.equal(await read('document.activeElement.dataset.spaceNav'), 'space:motes')
    await press('End')
    assert.equal(await read('document.activeElement.dataset.workspaceId'), 'core')
    assert.deepEqual(await read('window.spaceTreeOpenCalls'), [], 'protocol navigation focuses without activating')
    await press('Enter')
    assert.deepEqual(await read('window.spaceTreeOpenCalls'), [{ kind: 'folder', id: 'core' }], 'native Enter reaches the exact original Folder owner')
    await click('[aria-label="Find Spaces"]')
    await press('Escape')
    await until('document.querySelector(\'[aria-label="Find Spaces"]\').value === "" && window.spaceTreeGeometry().topicCount === 0 && window.spaceTreeGeometry().allTopicsCount === 13')
    assert.deepEqual(await read('window.spaceTreeDisclosure()'), savedDisclosure)
    assert.equal(await read('document.querySelector(".space-tree").scrollTop'), savedScroll)
    assert.ok(!await read('!!document.querySelector(\'[data-workspace-id="alpha"]\')'))
    await input('Input.insertText', { text: 'Release coordinator' })
    await until('document.querySelector(".space-mote-row strong")?.textContent === "Release coordinator"')
    assert.equal(await read('document.querySelectorAll(".space-device, .space-topic-row").length'), 0)
    assert.deepEqual(await visibleMessages(), [], 'a Mote-only match suppresses the empty search notice')
    await capture('found-mote.png')
    await press('Escape')
    await until('document.querySelector(\'[aria-label="Find Spaces"]\').value === ""')
    await input('Input.insertText', { text: 'Release planning' })
    await until('!!document.querySelector("[data-space-nav][data-project-entry-space]") && !document.querySelector("[data-workspace-id]")')
    result.topicSearch = await read('(() => { const row = document.querySelector("[data-space-nav][data-project-entry-space]"); return { title:row.querySelector("strong")?.textContent ?? "", count:row.closest(".project-rail-row-shell").querySelector(".project-topic-overview")?.textContent ?? "", label:row.getAttribute("aria-label"), topicRows:document.querySelectorAll(".space-topic-row").length, pinnedRows:document.querySelectorAll("[data-space-pin-owner=\\"__scratch__\\"]").length, pinnedParent:document.querySelector("[data-space-pin-owner=\\"__scratch__\\"]")?.dataset.spaceParent } })()')
    assert.equal(result.topicSearch.title, 'Knowledge')
    assert.equal(result.topicSearch.count, '13')
    assert.equal(result.topicSearch.label, 'Knowledge overview · 13 Topics')
    assert.equal(result.topicSearch.topicRows, 1)
    assert.deepEqual(await visibleMessages(), [])
    assert.deepEqual(await read(`[...document.querySelectorAll('.space-topic-row')].map(row => ({
      title: row.querySelector('strong')?.textContent, id: row.dataset.spaceNav, parent: row.dataset.spaceParent
    }))`), [{ title: 'Release planning and decisions', id: 'topic-match:managed:view:0', parent: 'space:topics' }])
    assert.equal(result.topicSearch.pinnedRows, 1)
    assert.equal(result.topicSearch.pinnedParent, await read('document.querySelector("[data-space-nav][data-project-entry-space]").dataset.projectEntrySpace'))
    await click('[aria-label="Clear Space search"]')
    await until('document.querySelector(\'[aria-label="Find Spaces"]\').value === ""')
    await input('Input.insertText', { text: 'Shared knowledge' })
    await until('document.querySelector("[data-space-nav][data-project-entry-space] strong")?.textContent === "Knowledge"')
    assert.equal(await read('document.querySelectorAll(".space-topic-row").length'), 0, 'Summary matches retain just the project in search')
    await click('[aria-label="Clear Space search"]')
    await until('document.querySelector(\'[aria-label="Find Spaces"]\').value === ""')
    await input('Input.insertText', { text: 'nothing-available' })
    await until('document.querySelectorAll(".space-device, .space-mote-row, .space-topic-row").length === 0')
    assert.deepEqual(await visibleMessages(), ['No matches in loaded Spaces'])
    assert.deepEqual(await deviceStatus(), savedDeviceStatus)
    assert.equal(await read('document.querySelectorAll(".space-topic-row, [data-workspace-id]").length'), 0)
    await capture('no-results.png')
    await click('[aria-label="Clear Space search"]')
    await until('window.spaceTreeGeometry().topicCount === 0 && window.spaceTreeGeometry().allTopicsCount === 13')
    assert.equal(await read('document.querySelector(".space-tree").scrollTop'), savedScroll)
    assert.deepEqual(await read('window.spaceTreeDisclosure()'), savedDisclosure)
    assert.deepEqual((await read('window.spaceTreeGeometry()')).original, original)
    await capture('restored.png')
    result.navigation = { input: 'CDP Input.insertText and keyDown/keyUp through actual mounted handlers', query: 'core', savedDisclosure, savedScroll, preserved: true, exactFolderEnter: true }
    result.visual = await read('(() => { const node=document.querySelector("[data-space-nav][data-project-entry-space]"); return { categoryTitle:node ? (node.querySelector("strong")?.textContent ?? null) : null, categoryIcon:node ? (node.closest(".project-rail-row-shell").querySelector("[data-monogram]")?.textContent ?? null) : null, topicRows:document.querySelectorAll(".space-topic-row").length } })()')
    assert.equal(result.visual.categoryTitle, 'Knowledge')
    assert.equal(result.visual.categoryIcon, 'K')
    assert.equal(result.visual.topicRows, 0)
    const category = (await read('window.spaceTreeGeometry()')).category.box
    await input('Input.dispatchMouseEvent', { type: 'mouseMoved', x: category.x + category.width / 2, y: category.y + category.height / 2 })
    await settle()
    result.projectHover = await read(`(() => {
      const row = document.querySelector('[data-space-nav][data-project-entry-space]')
      const active = document.querySelector('[data-workspace-id="standalone"].project-rail-row--active')
      return { hovered: row.matches(':hover'), fill: getComputedStyle(row).backgroundColor,
        selectedFill: getComputedStyle(active).backgroundColor, weight: getComputedStyle(row.querySelector('strong')).fontWeight,
        selectedWeight: getComputedStyle(active.querySelector('strong')).fontWeight }
    })()`)
    assert.ok(result.projectHover.hovered && Number(result.projectHover.selectedWeight) > Number(result.projectHover.weight))
    assert.equal(result.projectHover.fill, result.restraint.dense.surface2)
    assert.equal(result.projectHover.selectedFill, result.restraint.dense.surface3)
    assert.notEqual(result.projectHover.fill, result.projectHover.selectedFill)
    await capture('project-hover.png')
    const deviceDisclosure = '[data-folder-host="local"] [data-space-disclosure]'
    await click(deviceDisclosure)
    await until('!document.querySelector("[data-workspace-id]") && !document.querySelector("[data-space-nav][data-project-entry-space]")')
    result.folderSummary = await read(`(() => {
      const node = document.querySelector('[data-folder-host="local"] .space-section-heading .project-activity')
      return { label: node.getAttribute('aria-label'), metrics: node.querySelectorAll('.project-activity__metric').length,
        right: node.getBoundingClientRect().right, title: window.spaceTreeGeometry().sections.folders.title }
    })()`)
    const summary = result.folderSummary
    assert.ok(summary.label.includes('1 Needs you') && summary.label.includes('1 Error') && summary.label.includes('2 Working'), summary.label)
    assert.equal(summary.metrics, 2)
    assert.ok(summary.title.width > 0 && summary.right <= result.narrow.width)
    await capture('device-collapsed.png')
    await click(deviceDisclosure)
    await until('!!document.querySelector("[data-space-nav][data-project-entry-space]")')
    assert.deepEqual((await read('window.spaceTreeGeometry()')).original, original)
    win.setContentSize(260, 760)
    await until('innerWidth === 260 && innerHeight === 760')
    assert.equal(await read('document.querySelector(".space-mote-row").dataset.spaceNav'), 'topic:launcher:leader')
    await tabThroughRail('[aria-label="More actions for Release coordinator"]')
    await press('Enter')
    await until('document.querySelector("[role=menuitem]") !== null')
    assert.ok(await read('[...document.querySelectorAll("[role=menuitem]")].some(item => item.textContent.trim() === "Edit persona")'))
    await capture('mote-actions.png')
    await clickMenuItem('Pin Mote')
    await until('document.querySelector(".space-mote-row").dataset.spaceNav === "topic:launcher:review"')
    result.durable = await read('window.spaceTreePersist()')
    assert.deepEqual(result.durable.pinnedItems, { ...original.pinnedItems, __scratch__: ['view:0', 'launcher:review'] })
    await input('Input.dispatchMouseEvent', { type:'mouseMoved', x:10, y:10 })
    await read('window.spaceTreeTheme("light")')
    const themeFacts = () => read(`(() => { const root = document.documentElement; const style = getComputedStyle(root); const mote = getComputedStyle(document.querySelector('.space-mote-row')); const active = document.querySelector('.project-rail-row--active'); const activeStyle = active ? getComputedStyle(active) : null; return { dataset:{...root.dataset}, inlineStyle:root.getAttribute('style'), text:style.getPropertyValue('--text').trim(), text2:style.getPropertyValue('--text-2').trim(), surface3:style.getPropertyValue('--surface-3').trim(), moteColor:mote.color, selectedColor:activeStyle?.color ?? null, selectedFill:activeStyle?.backgroundColor ?? null, transitions:document.getAnimations().map(animation => ({type:animation.constructor.name, iterations:animation.effect?.getComputedTiming().iterations})) } })()`)
    result.lightTransition = await themeFacts()
    await capture('light.png')
    result.lightStable = await themeFacts()
    result.restraint.light = await checkRestraint(6)
    assert.equal(result.lightStable.dataset.appearance, 'light')
    assert.equal(result.lightStable.text, '#17201a')
    assert.equal(result.lightStable.text2, '#46554b')
    assert.equal(result.lightStable.surface3, '#d7dfda')
    assert.equal(result.lightStable.moteColor, 'rgb(70, 85, 75)')
    assert.equal(result.lightStable.selectedColor, 'rgb(23, 32, 26)')
    assert.equal(result.lightStable.selectedFill, 'rgb(215, 223, 218)')
    const after = (await read('window.spaceTreeGeometry()')).original
    assert.deepEqual(after, { ...original, pinnedItems: result.durable.pinnedItems })
    result.workface = { before: original, after, preserved: true, changed: 'Pin Release coordinator' }
    result.passed = true
  } catch (error) { result.failure = { message: error.message, stack: error.stack } }
  finally {
    fs.writeFileSync(path.join(privateRoot, 'native.json'), JSON.stringify(result, null, 2))
    if (win && !win.isDestroyed()) { win.webContents.session.flushStorageData(); win.destroy() }
    app.exit(result.passed ? 0 : 1)
  }
})
