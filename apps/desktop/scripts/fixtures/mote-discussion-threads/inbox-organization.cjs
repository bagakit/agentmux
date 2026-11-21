const assert = require('node:assert/strict')

module.exports = async ({ win, panel, read, until, click, type, capture, theme, restoring }) => {
  const groupId = 'visual-mote-group'
  const key = JSON.stringify(['group', groupId])
  const starter = await read('window.closedTabProof.ids.customId')
  const openMenu = async choice => {
    await read(choice + '.focus()')
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F10', modifiers: ['shift'] })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F10', modifiers: ['shift'] })
    await until(panel + '.querySelector("[role=menu]")?.checkVisibility()', 'Actual conversation menu opens')
  }
  const byName = (selector, label) => 'js:Array.from(document.querySelectorAll(' + JSON.stringify(selector) +
    ')).find(node=>node.checkVisibility()&&(node.getAttribute("aria-label")===' + JSON.stringify(label) + '||node.textContent.trim()===' + JSON.stringify(label) + '))'
  const menu = label => byName('[role=menu] [role=menuitem]', label)
  const dialog = label => byName('.mote-inbox-organizer button', label)
  const groupChoice = panel + '.querySelector("button[aria-label=协作体验研究]")'
  const localChoice = panel + '.querySelector(' + JSON.stringify('[data-mote-topic-id="' + starter + '"]') + ')'
  const groupPlacement = groupChoice + '.closest("[data-mote-inbox-item]")'
  const localPlacement = localChoice + '.closest("[data-mote-inbox-item]")'
  const section = panel + '.querySelector("[data-mote-inbox-group]")'
  await until(groupChoice + '?.checkVisibility()', 'Original Group is present in the single rail')
  assert.equal(await read('!!' + panel + '.querySelector("[data-mote-conversation-switcher]")'), false)
  if (restoring) {
    await until(section + '?.getAttribute("aria-expanded")==="false"', 'Original saved disclosure restored')
    assert.equal(await read(groupPlacement + '.dataset.moteInboxPlaced'), 'pinned')
    assert.equal(await read(localPlacement + '.hidden'), true)
    assert.equal(await read(localPlacement + '.dataset.moteInboxGroupPin'), 'true')
    assert.ok((await read('window.closedTabProof.facts()')).initialization.initialFloating.inboxGroups)
    await capture('inbox-restored-after-process-restart')
    const mainChoice = panel + '.querySelector(".mote-chooser__choice[aria-pressed=true]")'
    await openMenu(mainChoice)
    await click(menu('编辑自我设定'), { settleAfter: false })
    await until('Array.from(document.querySelectorAll(".editor-header")).some(node=>node.checkVisibility()&&node.textContent.includes("SOUL.md"))', 'Exact self instructions open in the real File Editor')
    await until('Array.from(document.querySelectorAll(".editor-pane .monaco-editor .view-lines")).some(node=>node.checkVisibility()&&node.textContent.includes("原自我设定"))', 'The visible source editor renders the original Markdown')
    const line = await read(`(() => {
      const node = document.querySelector('.editor-pane .monaco-editor .view-line'), r = node.getBoundingClientRect();
      return {x: Math.round(r.left + 8), y: Math.round(r.top + r.height / 2)}
    })()`)
    for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, button: 'left', clickCount: 1, ...line })
    await until('!!document.activeElement.closest(".editor-pane .monaco-editor")', 'The original source editor owns native focus')
    await win.webContents.insertText('编辑草稿 ')
    await until('document.querySelector(`.editor-pane[data-file-state="dirty"] .view-lines`)?.textContent.includes("编辑草稿")', 'Native input edits the original file draft')
    assert.ok(await read(`(() => {
      const bar = document.querySelector('.mote-space-frame__header'), lamp = bar.querySelector('.mote-heartbeat-lamp'), pages = bar.querySelector('.mote-page-bar__pages');
      return lamp.getBoundingClientRect().right <= pages.getBoundingClientRect().left
    })()`), 'Status control and page tabs never cover each other')
    await capture('self-instructions-editor', 'document.body', false)
    return
  }
  await openMenu(localChoice)
  await click(menu('移到分组…'))
  await until('document.querySelector(".mote-inbox-organizer")?.checkVisibility()', 'Original Move group editor')
  await click(dialog('新建分组'))
  await type('.mote-inbox-organizer input', '本周研究')
  await click(dialog('创建并移动'))
  await until(section + '?.innerText.includes("本周研究")', 'Group is present in the same rail')
  assert.equal(await read(localPlacement + '.dataset.moteInboxPlaced'), 'group')

  await openMenu(groupChoice)
  await click(menu('移到分组…'))
  await capture('inbox-group-picker-wide-dark')
  await click(dialog('本周研究'))
  assert.equal(await read(groupPlacement + '.dataset.moteInboxPlaced'), 'group')
  await openMenu(groupChoice)
  await click(menu('组内置顶'))
  assert.equal(await read(groupPlacement + '.nextElementSibling === ' + localPlacement), true)
  win.webContents.sendInputEvent({ type: 'mouseMove', x: 20, y: 20 })
  await openMenu(localChoice)
  await until('document.querySelector("[role=menu]").textContent.includes("编辑自我设定")', 'Localized object actions with both pin levels')
  await capture('floating-conversation-menu-wide-dark')
  await click(menu('组内置顶'))
  await openMenu(groupChoice)
  await click(menu('置顶'))
  assert.equal(await read(groupPlacement + '.dataset.moteInboxPlaced'), 'pinned')
  assert.equal(await read('Array.from(' + panel + '.querySelectorAll("[data-mote-inbox-item]")).filter(node=>node.dataset.moteInboxItem===' + JSON.stringify(key) + ').length'), 1)
  await capture('inbox-organized-wide-dark')

  win.setContentSize(740, 700)
  await theme(true)
  await click('js:' + section)
  await until(localPlacement + '.hidden', 'Collapsed section hides its own original entries')
  assert.equal(await read(groupPlacement + '.hidden'), false)
  const footerButton = await read(`(() => {
    const button = ${panel}.querySelector('.mote-chooser__actions [aria-label="管理会话分组"]'), r = button.getBoundingClientRect();
    return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)}
  })()`)
  win.webContents.sendInputEvent({ type: 'mouseMove', ...footerButton })
  await until(panel + '.querySelector("[role=tooltip]")?.textContent === "管理会话分组"', 'Actual hover exposes the rail action')
  await capture('inbox-organized-narrow-light')
  await until('JSON.parse(localStorage.getItem("agentmux-workbench-v1") || "{}").state?.pinnedItems?.["mote-inbox"]?.includes(' + JSON.stringify(key) + ')', 'Existing pin owner writes the private profile')
}
