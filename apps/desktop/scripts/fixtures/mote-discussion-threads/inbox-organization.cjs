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
  if (restoring) {
    await until(section + '?.getAttribute("aria-expanded")==="false"', 'Original saved disclosure restored')
    assert.equal(await read(groupPlacement + '.dataset.moteInboxPlaced'), 'pinned')
    assert.equal(await read(localPlacement + '.hidden'), true)
    assert.ok((await read('window.closedTabProof.facts()')).initialization.initialFloating.inboxGroups)
    await capture('inbox-restored-after-process-restart')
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
  await click(menu('置顶'))
  assert.equal(await read(groupPlacement + '.dataset.moteInboxPlaced'), 'pinned')
  assert.equal(await read('Array.from(' + panel + '.querySelectorAll("[data-mote-inbox-item]")).filter(node=>node.dataset.moteInboxItem===' + JSON.stringify(key) + ').length'), 1)
  await capture('inbox-organized-wide-dark')

  win.setContentSize(740, 700)
  await theme(true)
  await click('js:' + section)
  await until(localPlacement + '.hidden', 'Collapsed section hides its own original entries')
  assert.equal(await read(groupPlacement + '.hidden'), false)
  await capture('inbox-organized-narrow-light')
  await until('JSON.parse(localStorage.getItem("agentmux-workbench-v1") || "{}").state?.pinnedItems?.["mote-inbox"]?.includes(' + JSON.stringify(key) + ')', 'Existing pin owner writes the private profile')
}
