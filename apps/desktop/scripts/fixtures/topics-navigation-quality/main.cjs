const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path')
const { app, BrowserWindow } = require('electron')
const [html, temporary, evidence] = process.argv.slice(2)
app.setPath('userData', path.join(temporary, 'user-data')); app.setPath('sessionData', path.join(temporary, 'session-data'))
const report = { passed: false, pid: process.pid, frames: [], console: [], assertions: [] }
let win
app.whenReady().then(async () => { try {
  win = new BrowserWindow({ width: 1200, height: 760, useContentSize: true, show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } })
  win.webContents.on('console-message', (_event, level, message) => { if (level >= 2) report.console.push(String(message).slice(0, 1200)) })
  const read = code => win.webContents.executeJavaScript(code)
  const until = async (label, code) => { const deadline = Date.now() + 12000; do { if (await read(code)) return; await new Promise(done => setTimeout(done, 40)) } while (Date.now() < deadline); throw new Error('Scene not ready: ' + label) }
  const paint = () => read('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
  const click = async (selector, button = 'left') => {
    const point = await read(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) throw Error('Missing actual control'); const r = node.getBoundingClientRect(); return { x:r.x+r.width/2, y:r.y+r.height/2 } })()`)
    assert.ok(point.x > 0 && point.y > 0)
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button, clickCount: 1 })
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button, clickCount: 1 })
    await paint()
  }
  const hitTarget = async selector => {
    await paint()
    const geometry = await read(`(() => {
      const matches = document.querySelectorAll(${JSON.stringify(selector)})
      const node = matches[0]
      if (!node) return { count: 0 }
      const { x, y, width, height } = node.getBoundingClientRect()
      return { count: matches.length, x, y, width, height,
        visible: node.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
        reachable: node.contains(document.elementFromPoint(x + width / 2, y + height / 2)) }
    })()`)
    report.assertions.push({ name: 'visible-hit-target', selector, geometry })
    assert.ok(geometry.count === 1 && geometry.visible && geometry.reachable && geometry.height >= 16 && geometry.width >= 16,
      `${selector} must be visible and reachable ${JSON.stringify(geometry)}`)
    return geometry
  }
  const captureAction = async (name, label, selector) => {
    const geometry = await hitTarget(selector)
    await fs.writeFile(path.join(evidence, name + '.png'), (await win.webContents.capturePage()).toPNG())
    report.frames.push({ path: name + '.png', label, geometry })
  }
  const initialFiles = { expanded: true, root: 'topic--view--quality-0', topic: 0 }
  const revealedFiles = { expanded: true, root: 'topic--view--quality-1', topic: 1 }
  const collapsedFiles = { expanded: false, root: null, topic: 0 }
  const capture = async (name, label, expectedFiles, view = 'topics') => {
    await paint(); await new Promise(done => setTimeout(done, 180))
    const geometry = await read(`(() => {
      const rect = node => {
        const { x, y, width, height, bottom, right } = node.getBoundingClientRect()
        return { x, y, width, height, bottom, right }
      }
      const visible = node => {
        if (!node?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
        const { x, y, width, height, right, bottom } = rect(node)
        return width > 0 && height > 0 && x >= -1 && y >= -1 && right <= innerWidth + 1 && bottom <= innerHeight + 1
      }
      const directory = document.querySelector('.topic-navigation-panel')
      const files = document.querySelector('.workspace-topic-files')
      const toggle = files.querySelector('.workspace-tool-context__toggle')
      const explorer = files.querySelector('.file-explorer')
      const title = directory.querySelector('.workspace-topic-index-header strong')
      return {
        width: innerWidth, height: innerHeight, documentWidth: document.documentElement.scrollWidth,
        directory: rect(directory), files: rect(files), directoryVisible: visible(directory),
        activeView: directory.querySelector('[role=tab][aria-selected=true]')?.dataset.surfaceMode,
        categoryVisible: visible(title), knowledgeVisible: visible(directory.querySelector('.topic-knowledge-search input')),
        filesVisible: visible(files), toggleVisible: visible(toggle), expanded: toggle.getAttribute('aria-expanded'),
        fileTitle: files.querySelector('.workspace-tool-context small')?.textContent,
        fileTitleVisible: visible(files.querySelector('.workspace-tool-context small')),
        explorerVisible: visible(explorer), fileScope: explorer?.dataset.fileRoot ?? null,
        topicRows: [...document.querySelectorAll('.workspace-topic-entry')].map(rect),
        header: files.querySelector('.workspace-tool-context').textContent
      }
    })()`)
    assert.ok(geometry.directoryVisible, `${name} keeps the directory visible`)
    assert.equal(geometry.activeView, view, `${name} selected directory view`)
    assert.equal(geometry.categoryVisible, view === 'topics', `${name} project title visibility`)
    assert.equal(geometry.knowledgeVisible, view === 'knowledge', `${name} Knowledge search visibility`)
    assert.equal(geometry.filesVisible, expectedFiles !== null, `${name} Files panel visibility`)
    assert.equal(geometry.toggleVisible, expectedFiles !== null, `${name} Files toggle visibility`)
    assert.equal(geometry.explorerVisible, expectedFiles?.expanded ?? false, `${name} file tree visibility`)
    assert.equal(geometry.fileScope, expectedFiles?.root ?? null, `${name} original Topic file root`)
    if (expectedFiles !== null) {
      assert.ok(geometry.fileTitleVisible, `${name} Files shows the directory name`)
      assert.equal(geometry.fileTitle, await read(`topicsQuality.topics[${expectedFiles.topic}].title`), `${name} Files identifies the correct Topic`)
      assert.equal(geometry.expanded, String(expectedFiles.expanded), `${name} Files disclosure`)
      assert.ok(geometry.directory.bottom <= geometry.files.y + 2, 'Directory stays above Files')
      assert.ok(geometry.files.x >= -1 && geometry.files.right <= geometry.width + 1, 'Files stays within the window width')
      assert.ok(geometry.files.bottom <= geometry.height + 1, 'Files controls stay in the viewport')
      assert.ok(geometry.directory.height > geometry.files.height, 'Directory retains the primary share')
    }
    assert.ok(geometry.documentWidth <= geometry.width + 1, 'No horizontal document overflow')
    geometry.category=await read(`(() => {const node=document.querySelector('.workspace-topic-index-header strong');const r=node.getBoundingClientRect();const style=getComputedStyle(node);return {text:node.textContent,x:r.x,y:r.y,width:r.width,height:r.height,color:style.color,visibility:style.visibility,opacity:style.opacity,scrollLeft:node.scrollLeft,scrollTop:node.scrollTop,ancestors:[node.parentElement,node.closest('.workspace-topic-index'),node.closest('.topic-navigation-panel__topics')].filter(Boolean).map(n=>({className:n.className,scrollTop:n.scrollTop,scrollLeft:n.scrollLeft}))}})()`)
    await fs.writeFile(path.join(evidence, name + '.png'), (await win.webContents.capturePage()).toPNG())
    report.frames.push({ path: name + '.png', label, geometry })
  }
  await win.loadFile(html); win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  await until('original App Topics directory', 'window.topicsQuality?.ready && document.querySelectorAll(".workspace-topic-entry").length===8')
  await until('original file content', 'document.querySelector(".editor-pane")?.textContent.includes("Keep the important thing easy to find")')
  report.before = await read('topicsQuality.facts()')
  await capture('topics-directory-dark', 'Original App, category directory first and Files collapsed', collapsedFiles)
  const links = '[aria-label="Linked views"]', bookmark = 'button[aria-label="Project knowledge"]'
  await hitTarget(links)
  await click(links)
  await until('original linked views', `document.querySelector('.project-link-list[aria-busy="false"]') && !document.querySelector(".project-link-issue")`)
  await captureAction('topics-linked-views', 'Linked views of the selected managed Topic', '[aria-label="Refresh links"]')
  await click(links)
  await hitTarget(bookmark)
  await click(bookmark)
  await until('original project Markdown', 'document.querySelector(".project-knowledge")?.textContent.includes("research.md")')
  await until('single project title', 'document.querySelector(".project-knowledge__scope > strong")?.textContent==="Product research"')
  await read('topicsQuality.compareProjects()')
  await until('project selector', 'document.querySelector(".project-knowledge__scope .selection-field")!==null')
  await hitTarget('[aria-label="Original project for Markdown"]')
  const projectScope = await read(`(() => {
    const panel = document.querySelector('.project-knowledge')
    const bounds = panel.getBoundingClientRect()
    const control = panel.querySelector('[aria-label="Original project for Markdown"]').getBoundingClientRect()
    return { left: control.left - bounds.left, right: bounds.right - control.right, overflow: panel.scrollWidth - panel.clientWidth }
  })()`)
  report.assertions.push({ name: 'project-selector-fits-panel', ...projectScope })
  assert.ok(projectScope.left >= 0 && projectScope.right >= 0 && projectScope.overflow <= 1,
    'The original Markdown project chooser must fit inside the panel')
  await captureAction('topics-project-knowledge', 'Markdown from the managed Topic directory', '[aria-label="Markdown sections research.md"]')
  await click('[aria-label="Back to project"]')
  await until('return from project Markdown', 'document.querySelector(".project-knowledge") === null')
  assert.deepEqual(await read('topicsQuality.facts().selection'), report.before.selection)
  await click('[aria-label="Show file tree"]')
  await until('original file tree', 'document.querySelectorAll("[data-tree-path]").length>=4')
  const splitter = await read('(() => { const r=document.querySelector("[data-panel-resize-handle-id]").getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2} })()')
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mousePressed',...splitter,button:'left',clickCount:1})
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseMoved',x:splitter.x,y:60,button:'left',buttons:1})
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseReleased',x:splitter.x,y:60,button:'left',clickCount:1})
  await paint()
  const proportion = await read('(() => { const g=document.querySelector(".workspace-tools-split"),d=document.querySelector(".topic-navigation-panel"); return d.getBoundingClientRect().height/g.getBoundingClientRect().height })()')
  assert.ok(proportion>=.54 && proportion<.60, 'Dragging Files to the top stops at the directory reading minimum')
  report.assertions.push({name:'native-resize-retains-directory',proportion})
  await capture('topics-files-dark', 'Original App, explicit Files expansion retains directory reading', initialFiles)
  const secondTitle = await read('topicsQuality.topics[1].title')
  await click('[aria-label=' + JSON.stringify('Actions for ' + secondTitle) + ']')
  await until('original object menu', '[...document.querySelectorAll("[role=menuitem]")].some(n=>n.textContent==="Reveal in Files")')
  await read('[...document.querySelectorAll("[role=menuitem]")].find(n=>n.textContent==="Reveal in Files").setAttribute("data-reveal-proof", "")')
  await click('[data-reveal-proof]')
  await until('exact revealed directory', 'document.querySelector(".file-explorer")?.dataset.fileRoot==="topic--view--quality-1"')
  report.revealed = await read('topicsQuality.facts()')
  for (const key of ['tabs','layouts','drafts','selection']) assert.deepEqual(report.revealed[key], report.before[key], 'Reveal preserves original ' + key)
  await capture('topics-reveal-dark', 'Reveal another Topic directory while the original discussion stays selected', revealedFiles)
  await click('[aria-label="Show Knowledge"]')
  await click('.topic-knowledge-search input')
  await win.webContents.debugger.sendCommand('Input.insertText', { text: 'research findings' })
  await click('[aria-label="Hide file tree"]'); await click('[aria-label="Show file tree"]')
  assert.equal(await read('document.querySelector(".topic-knowledge-search input").value'), 'research findings')
  await capture('topics-knowledge-dark', 'Knowledge scope and query retained while Files toggles', revealedFiles, 'knowledge')
  await click('[aria-label="Show Topics"]')
  await read('topicsQuality.narrow(); topicsQuality.longTitle(); topicsQuality.theme("light")')
  win.setContentSize(820, 520); await paint()
  await capture('topics-narrow-light', 'Short and narrow original App, long category name and expanded Files', revealedFiles)
  await click('[aria-label="Show Topics"]')
  const expectedRows = await read('topicsQuality.topics.slice(0, 3).map(topic => topic.id)')
  const limit = await read('document.querySelectorAll(".topic-navigation-panel button, .topic-navigation-panel [tabindex]").length')
  report.tabPath = []
  for (let index = 0; index < limit; index++) {
    for (const type of ['keyDown', 'keyUp']) {
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
    }
    await paint()
    const step = await read(`(() => {
      const node = document.activeElement
      return {
        row: node.matches('.workspace-topic-entry') ? node.dataset.topicId : null,
        label: node.getAttribute('aria-label'),
        visible: node.matches('.topic-navigation-panel :focus-visible') &&
          node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      }
    })()`)
    report.tabPath.push(step)
    assert.ok(step.visible, `Tab left the visible directory controls: ${JSON.stringify(report.tabPath)}`)
    if (step.row === expectedRows.at(-1)) break
  }
  assert.equal(report.tabPath.at(-1)?.row, expectedRows.at(-1), 'Tab reaches the third Topic')
  assert.deepEqual(report.tabPath.map(step => step.row).filter(Boolean), expectedRows, 'Tab reaches each Topic in order')
  assert.deepEqual(await read('[...document.querySelectorAll(".workspace-topic-entry[aria-current=page]")].map(node => node.dataset.topicId)'),
    [report.before.selection.topicId], 'Keyboard focus remains distinct from the original current Topic')
  assert.deepEqual(await read('topicsQuality.facts().selection'), report.before.selection, 'Tab does not open the focused Topic')
  assert.equal(await read('getComputedStyle(document.activeElement).outlineStyle'),'solid')
  await capture('topics-focus-light', 'Keyboard focus remains distinct from the current Topic in the narrow directory', revealedFiles)
  await click('[aria-label="Hide file tree"]')
  await read('topicsQuality.empty()')
  await until('empty category', 'document.querySelector(".workspace-topic-state--empty")!==null')
  await until('project home', 'document.querySelector(".project-home-surface")!==null')
  assert.equal(await read('document.querySelector(".workspace-topic-state--empty button") === null'), true)
  assert.ok(await read(`document.querySelector('[aria-label="Create new Topic"]')!==null`))
  await capture('topics-empty-light', 'Empty category has a quiet explanation and accurate create action', null)
  await read('topicsQuality.unconfirmed(); topicsQuality.theme("dark")')
  await until('original Topic directory and workface retained during unavailable category description','document.querySelectorAll(".workspace-topic-entry").length===8 && document.querySelector(".editor-pane")?.textContent.includes("Keep the important thing easy to find")')
  await capture('topics-unconfirmed-dark', 'Unavailable category description remains explicit and nonblocking', collapsedFiles)
  await click('[aria-label="Refresh project description"]')
  await until('original category description refreshed','document.querySelector(".workspace-topic-category-status")===null')
  report.assertions.push({name:'category-refresh-keeps-original-workface',facts:await read('topicsQuality.facts()')})
  report.after = await read('topicsQuality.facts()')
  for (const key of ['tabs', 'layouts', 'drafts', 'selection']) assert.deepEqual(report.after[key], report.before[key], 'Refresh preserves original ' + key)
  assert.deepEqual(report.after.controls, [], 'Visual operations never invoke Agent lifecycle')
  win.setContentSize(1200, 760)
  await read('topicsQuality.mixed()')
  await until('All Topics overview', `document.querySelector('[aria-label="All Topics overview"]')!==null`)
  await click('[aria-label="All Topics overview"]')
  await until('both project sources', 'document.querySelectorAll(".workspace-topic-entry[data-topic-id]").length===2 && document.querySelectorAll(".workspace-topic-entry[data-zone-id]").length===1')
  assert.equal(await read('document.querySelector(".workspace-topic-index-header strong").textContent'), 'All Topics')
  await until('All Topics home', 'document.querySelector(".project-home-surface h1")?.textContent==="Projects"')
  assert.deepEqual(await read('[...document.querySelectorAll(".project-home__card")].map(node => node.getAttribute("aria-label")).sort()'), ['Product research', 'Search engine'])
  assert.deepEqual(await read('[...document.querySelectorAll(".project-home__card button strong")].map(node => node.textContent).sort()'), ['Product research', 'Search engine'])
  await capture('topics-mixed', 'All Topics keeps managed and directory Topics together', null)
  const zoneId = await read('document.querySelector(".workspace-topic-entry[data-zone-id]").dataset.zoneId')
  await click('.workspace-topic-entry[data-zone-id]')
  await until('original directory Zone', 'topicsQuality.facts().selection?.zoneId===' + JSON.stringify(zoneId))
  const selected = await read('topicsQuality.facts()')
  assert.deepEqual(selected.controls, [])
  assert.deepEqual(selected.drafts, report.before.drafts)
  assert.equal(selected.selection.workspaceId, 'search')
  report.assertions.push({name:'mixed-topics-direct-navigation',zoneId})
  const projectId = await read('topicsQuality.registerProjectFolder()')
  await until('one original Project row', `document.querySelector('[data-workspace-id="project-folder"]')?.closest('[data-space-entry]')?.querySelector('[data-project-entry-space]')?.dataset.projectEntrySpace === ${JSON.stringify(projectId)}`)
  const overviewFor = id => `[data-space-entry]:has([data-workspace-id="${id}"]) [data-project-entry-space]`
  const projects = await read('[...document.querySelectorAll("[data-project-entry-space]")].map(row => row.dataset.projectEntrySpace)')
  assert.equal(projects.length, 3)
  assert.equal(new Set(projects).size, 3)
  const searchId = await read(`document.querySelector('${overviewFor('search')}').dataset.projectEntrySpace`)
  await click(overviewFor('search'))
  await until('directory project home', `document.querySelector('[data-project-home-space]')?.dataset.projectHomeSpace === ${JSON.stringify(searchId)} && document.querySelector('.workspace-topic-index-header strong')?.textContent === 'Search engine'`)
  assert.equal(await read('document.querySelectorAll(".workspace-topic-entry[data-zone-id]").length'), 1)
  await captureAction('topics-directory-home', 'A registered directory offers a Topic overview and creation', '[aria-label="Create new Topic"]:enabled')
  await click(overviewFor('project-folder'))
  await until('original project overview', `topicsQuality.facts().selection?.spaceId === ${JSON.stringify(projectId)} && document.querySelector('.workspace-topic-index-header strong')?.textContent === 'Product research'`)
  assert.match(await read(`document.querySelector('[data-workspace-id="project-folder"] small')?.textContent`), /product$/)
  assert.match(await read(`document.querySelector('[data-workspace-id="research-notes"] small')?.textContent`), /notes$/)
  for (const id of ['project-folder', 'research-notes']) {
    const readable = await read(`(() => {
      const hint = document.querySelector('[data-workspace-id="${id}"] small')
      return hint.clientWidth > 0 && hint.scrollWidth <= hint.clientWidth
    })()`)
    assert.ok(readable, 'Show the distinguishing directory suffix for ' + id)
  }
  await capture('topics-registered-folder', 'A Project keeps both actions and a visible path beside its namesake', null)
  await click('.workspace-topic-entry[data-topic-id]', 'right')
  await until('move action', `[...document.querySelectorAll('[role="menuitem"]')].some(node => node.textContent.includes('Move to project'))`)
  await read(`[...document.querySelectorAll('[role="menuitem"]')].find(node => node.textContent.includes('Move to project')).click()`)
  await until('unavailable storage preserves work', `document.querySelector('[role="dialog"] [role="alert"]') && document.querySelector('[role="dialog"] button[type="submit"]:disabled') !== null`)
  await read('topicsQuality.reconnectFixture()')
  await click('[aria-label="Refresh Topic and projects"]')
  await until('original project rechecked', `document.querySelector('[role="dialog"] [role="alert"]') === null && document.querySelector('select[aria-label="Destination project"]:enabled') !== null`)
  await until('directory destination', `[...document.querySelectorAll('select[aria-label="Destination project"] option')].some(node => node.value === ${JSON.stringify(searchId)} && !node.disabled)`)
  await read(`(() => {
    const select = document.querySelector('select[aria-label="Destination project"]')
    select.value = ${JSON.stringify(searchId)}
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await until('confirmed owner and exact destination', `document.querySelector('[role="dialog"] button[type="submit"]:enabled') !== null`)
  await captureAction('topics-directory-destination', 'Choose a directory Project without relocating Topic files', 'select[aria-label="Destination project"]')
  const overview = await read('topicsQuality.facts()')
  assert.deepEqual(overview.drafts, report.before.drafts)
  assert.deepEqual(overview.controls, [])
  report.passed = true
} catch (error) { report.failure = { name:error.name, message:error.message, stack:error.stack }; if (win && !win.isDestroyed()) await fs.writeFile(path.join(evidence, 'failure.png'), (await win.webContents.capturePage()).toPNG()) }
finally { await fs.writeFile(path.join(evidence,'actual.json'),JSON.stringify(report,null,2)); if(win && !win.isDestroyed()) win.destroy(); app.exit(report.passed?0:1) } })
