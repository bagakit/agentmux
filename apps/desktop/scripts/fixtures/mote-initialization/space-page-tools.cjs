const assert = require('node:assert/strict')

module.exports = async ({ result, read, until, input, key, click, button, capture, visible, go, size, sendText, research, sample }) => {
  const quote = JSON.stringify
  const element = selector => `[...document.querySelectorAll(${quote(selector)})].find(${visible})`
  const frame = 'document.querySelector(".mote-space-frame[data-mote-page]")'
  const toolbar = '[data-surface-tools-toggle], [aria-label="Space tool selection"], [data-space-tool], .workspace-tool-context--explorer, [aria-label="File actions"], .file-explorer, .file-options-menu, .workspace-tools-resize-handle, .surface-tool-width-handle, .workspace-agents-tool, .surface-tool-create'
  const pageTab = name => button(name, frame + '.querySelector(".mote-space-frame__header")')
  const projects = element('[data-project-rail-toggle]')
  const toggle = element('[data-surface-tools-toggle]')
  const widthHandle = element('.surface-tool-width-handle')
  const splitHandle = element('.workspace-tools-resize-handle')
  const filesTool = element('[data-space-tool="files-branches"]')
  const agentsTool = element('[data-space-tool="agents"]')
  const tree = element('.file-explorer[data-file-root]')
  const fileSearch = element('.file-explorer input[placeholder="Find loaded files"]')
  const sourceFolder = element('[data-tree-path$="/Sources"]')
  const sourceFile = element('[data-tree-path$="/Sources/source-notes.txt"]')
  const threads = element('.mote-threads-panel[data-thread-view="members"]')
  const wideDirectory = element('.mote-thread-directory')
  const compactDirectory = element('.mote-thread-directory__compact .mote-thread-directory__picker')
  const memberRow = element('.mote-cooperation--threads [data-mote-conversation-choice]:has([data-mote-member="' + research.sessionId + '"])')
  const memberPane = element('.mote-cooperation--threads [data-mote-conversation-pane]')
  const memberBack = element('.mote-cooperation--threads [data-mote-reader-back]')
  const state = 'window.moteProfileConversations.tools()'
  const probe = () => read(`(()=>{
    const frame=${frame}, box=e=>e?.getBoundingClientRect().toJSON(), shown=${visible}
    const matches=[...document.querySelectorAll(${quote(toolbar)})].filter(shown)
    return { page:frame.dataset.motePage, props:${state},
      bars:matches.map(e=>e.getAttribute('aria-label')??e.dataset.spaceTool??e.className),
      nav:box(frame.querySelector('[aria-label="Mote pages"]')),
      shell:box(frame.querySelector('.workbench-shell')),
      main:box(frame.querySelector('.workspace-main-surface')),
      dock:box(frame.querySelector('[data-surface-tool-dock]')),
      projectToggle:!!${projects} }
  })()`)
  const near = (a, b, message) => assert.ok(Math.abs(a - b) <= 1, message + ': ' + a + ' vs ' + b)
  const sameNav = (a, b) => {
    for (const edge of ['left', 'top', 'width', 'height']) near(a.nav[edge], b.nav[edge], 'The page tabs stay in place (' + edge + ')')
  }
  const frames = result.pageOwnership = {}
  const withoutTools = async (name, selected = 'files-branches') => {
    const facts = await probe()
    frames[name] = facts
    assert.deepEqual(facts.bars, [], name + ' contains no available Workspace Tools UI')
    const { open, collapsed, selected: originalTool } = facts.props
    assert.deepEqual({ open, collapsed, originalTool }, { open: true, collapsed: false, originalTool: selected },
      name + ' preserves the open tools, expanded file area and selected tool')
    assert.equal(facts.projectToggle, true, name + ' retains the independent Projects control')
    if (facts.page === 'threads') {
      near(facts.main.left, facts.shell.left, 'Threads starts at the workbench edge')
      near(facts.main.width, facts.shell.width, 'Threads uses the full workbench width')
      near(facts.dock?.width ?? 0, 0, 'The Threads file dock leaves no width or divider')
    }
    return facts
  }
  const resize = async (handle, dx, dy) => {
    const point = await read(`(()=>{
      const e=${handle}, b=e.getBoundingClientRect(), x=b.x+b.width/2, y=b.y+b.height/2
      if (!e.contains(document.elementFromPoint(x,y))) throw Error('Original resize handle is covered')
      return {x,y}
    })()`)
    await input('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 })
    await input('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x + dx, y: point.y + dy, button: 'left', buttons: 1 })
    await input('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x + dx, y: point.y + dy, button: 'left', clickCount: 1 })
    result.input.push({ kind: 'drag', handle, dx, dy })
  }

  result.step = 'Discussion opens real work tools and directory'
  await until(toggle)
  await click(toggle)
  await until(filesTool + '?.getAttribute("aria-pressed")==="true"')
  await click(button('Show file tree'))
  await until(sourceFolder)
  await click(sourceFolder + '.querySelector("button")')
  await until(sourceFile)
  await click(sourceFile, 160, true, process.platform === 'darwin' ? 4 : 2)
  await until(sourceFile + '?.getAttribute("aria-selected")==="true"')
  await until(widthHandle)
  await until(splitHandle)
  const inspectFileOptions = async width => {
    await click(button('Explorer options'))
    await until(element('.file-options-menu'))
    await capture('space-ownership-file-menu-dark-' + width)
    await key('Escape')
    await until('!(' + element('.file-options-menu') + ') && document.activeElement===' + button('Explorer options'))
  }
  await inspectFileOptions('wide')
  const beforeDrag = await probe()
  const beforeHeight = await read(tree + '?.getBoundingClientRect().height')
  await resize(widthHandle, 38, 0)
  await until(frame + '.querySelector("[data-surface-tool-dock]").getBoundingClientRect().width > ' + (beforeDrag.dock.width + 10))
  await resize(splitHandle, 0, 50)
  await until(`Math.abs((${tree}).getBoundingClientRect().height - ${beforeHeight}) > 12`)
  const wideDiscussion = frames.discussionWide = await probe()
  assert.deepEqual(wideDiscussion.props, { open: true, projectRailOpen: false, collapsed: false, selected: 'files-branches' })
  sameNav(beforeDrag, wideDiscussion)
  await capture('space-ownership-discussion-files-dark-wide')
  await sendText(fileSearch, 'source')
  await until(fileSearch + '?.value==="source" && ' + sourceFile + ' && !(' + element('[data-tree-path$="/SOUL.md"]') + ')')

  result.step = 'Profile, Ideas and Calendar use their own work area while Files stays open'
  for (const [name, content] of [
    ['Profile', element('[role="tabpanel"][aria-label="Mote profile"]') + '?.innerText.includes(' + quote(sample.intro) + ')'],
    ['Ideas', element('[aria-label="Selected note"]') + '?.innerText.includes(' + quote(sample.noteBody) + ')'],
    ['Calendar', element('[data-schedule-id="' + sample.scheduleId + '"]')]
  ]) {
    await go(name)
    await until(content)
    const facts = await withoutTools(name.toLowerCase())
    sameNav(wideDiscussion, facts)
    await capture('space-ownership-' + name.toLowerCase() + '-dark-wide')
  }
  await go('Discussion')
  const restoredTree = async () => {
    await until(fileSearch + '?.value==="source" && ' + sourceFolder + '?.getAttribute("aria-expanded")==="true" && ' +
      sourceFile + '?.getAttribute("aria-selected")==="true"')
    assert.equal(await read(tree + '.dataset.fileRoot'), await read(sourceFolder + '.dataset.treePath.split("/Sources")[0]'))
  }
  await restoredTree()
  const returnedDiscussion = frames.discussionReturn = await probe()
  near(returnedDiscussion.dock.width, wideDiscussion.dock.width, 'Discussion restores the dragged tool dock width')
  sameNav(wideDiscussion, returnedDiscussion)

  result.step = 'Keyboard from Discussion to the full width Threads list'
  await click(pageTab('Discussion'))
  await until('document.activeElement===' + pageTab('Discussion'))
  await key('End', 0)
  await until('document.activeElement===' + pageTab('Threads') + ' && ' + threads + ' && ' + wideDirectory)
  await until(memberRow + '?.innerText.includes(' + quote(research.title) + ')')
  const wideThreads = await withoutTools('threadsWide')
  sameNav(wideDiscussion, wideThreads)
  const focus = []
  for (let offset = 0; offset < 5; offset++) {
    await key('Tab', 0)
    focus.push(await read(`(()=>{
      const target=document.activeElement
      return { label:target.getAttribute('aria-label')??target.textContent.trim(),
        tools:!!target.closest(${quote(toolbar)}), threadCategory:target.dataset.threadCategory??null }
    })()`))
  }
  assert.ok(focus.some(target => target.threadCategory), 'Keyboard reaches the original Thread categories from the page tab')
  assert.ok(focus.every(target => !target.tools), 'Keyboard focus skips hidden work tools')
  frames.keyboard = focus
  await capture('space-ownership-threads-list-dark-wide')
  await click(projects)
  await until(state + '.projectRailOpen && ' + element('.project-rail-shell'))
  await withoutTools('threadsWithProjects')
  await click(projects)
  await until('!' + state + '.projectRailOpen')

  result.step = 'Narrow Threads list, member Reader and return to its original row'
  await go('Discussion')
  await size('dark', 720, 740)
  await restoredTree()
  frames.discussionNarrow = await probe()
  await capture('space-ownership-discussion-files-dark-narrow')
  await inspectFileOptions('narrow')
  await size('dark', 420, 740)
  await go('Threads')
  await until(threads + ' && ' + compactDirectory + ' && ' + memberRow)
  await withoutTools('threadsNarrow')
  await capture('space-ownership-threads-list-dark-narrow')
  await click(compactDirectory)
  await until(element('.mote-thread-directory__menu'))
  await capture('space-ownership-threads-categories-dark-narrow')
  await key('Escape')
  await until('!(' + element('.mote-thread-directory__menu') + ')')
  await click(memberRow)
  await until(memberPane + '?.innerText.includes(' + quote(sample.reply) + ')')
  await until('document.activeElement===' + memberBack)
  await withoutTools('threadsMemberReader')
  const titleSize = await read(`(()=>{
    const header=(${memberPane}).querySelector('.mote-conversation-browser__heading')
    const title=header.querySelector('strong')
    return { subject:title.innerText, width:title.clientWidth, header:header.clientWidth, height:title.scrollHeight, visible:title.clientHeight }
  })()`)
  assert.equal(titleSize.subject, research.title)
  assert.ok(titleSize.width >= titleSize.header * 0.85 && titleSize.height <= titleSize.visible + 1, 'The original title fits under the narrow reader controls')
  await capture('space-ownership-threads-member-dark-narrow')
  await key('Enter', 0)
  await until('document.activeElement===' + memberRow + ' && !(' + memberPane + ')')
  assert.equal(await read(memberRow + '.getAttribute("aria-current")'), 'page', 'Returning to Threads restores the same selected member')

  result.step = 'Agents preference survives Threads and still selects the original tool on Discussion'
  await size('dark', 1180, 820)
  await go('Discussion')
  await restoredTree()
  await click(agentsTool)
  const agentList = element('[aria-label="Space Agents"]')
  await until(agentList + '?.querySelector("button") && ' + button('New Agent'))
  assert.equal(await read(element('.workspace-agents-tool__notice') + '?.innerText ?? ""'), '', 'The controlled Agent catalogue is readable')
  await capture('space-ownership-discussion-agents-dark-wide')
  await go('Threads')
  await until(threads)
  await withoutTools('threadsAfterAgents', 'agents')
  await capture('space-ownership-threads-after-agents-dark-wide')
  await go('Discussion')
  await until(agentsTool + '?.getAttribute("aria-pressed")==="true" && ' + agentList)
  await click(filesTool)
  await restoredTree()
  await click(element('.file-search button[title="Clear"]'))
  await until(sourceFolder + '?.getAttribute("aria-expanded")==="true" && ' + sourceFile + '?.getAttribute("aria-selected")==="true" && ' +
    element('[data-tree-path$="/SOUL.md"]'))
  await click(toggle)
  await until('!' + state + '.open && !(' + tree + ')')
}
