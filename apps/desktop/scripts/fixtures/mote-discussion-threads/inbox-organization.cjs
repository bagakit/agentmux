const assert = require('node:assert/strict')

module.exports = async ({ win, panel, read, until, click, type, capture, theme, restoring }) => {
  const groupId = 'visual-mote-group'
  const key = JSON.stringify(['group', groupId])
  const longName = '本周研究与交付安排及后续协作资料整理'
  const starter = await read('window.closedTabProof.ids.customId')
  win.webContents.debugger.attach('1.3')
  const input = win.webContents.debugger
  const press = async (key, windowsVirtualKeyCode, modifiers = 0) => {
    for (const type of ['rawKeyDown', 'keyUp']) await input.sendCommand('Input.dispatchKeyEvent', { type, key, windowsVirtualKeyCode, modifiers })
  }
  const hover = (x, y) => input.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  const openMenu = async choice => {
    await until('!document.querySelector(".tab-context-menu[role=menu]")', 'Previous shared menu completes close and focus return')
    await read(choice + '.focus()')
    await until('document.activeElement === ' + choice, 'Exact original row has keyboard focus')
    await press('ContextMenu', 93)
    await until('document.querySelector(".tab-context-menu[role=menu]:focus-within")?.checkVisibility()', 'Actual conversation menu opens and owns focus')
  }
  const byName = (selector, label) => 'js:Array.from(document.querySelectorAll(' + JSON.stringify(selector) +
    ')).find(node=>node.checkVisibility()&&(node.getAttribute("aria-label")===' + JSON.stringify(label) + '||node.textContent.trim()===' + JSON.stringify(label) + '))'
  const menu = label => byName('[role=menu] [role=menuitem]', label)
  const radio = label => byName('[role=menu] [role=menuitemradio]', label)
  const dialog = label => byName('.mote-inbox-organizer button', label)
  const submenu = async label => {
    await read(menu(label).slice(3) + '.focus()')
    await press('ArrowRight', 39)
    await until('document.querySelector(".mote-inbox-submenu")?.checkVisibility()', 'Shared submenu opens from the actual keyboard')
  }
  const groupChoice = panel + '.querySelector("button[aria-label=协作体验研究]")'
  const localChoice = panel + '.querySelector(' + JSON.stringify('[data-mote-topic-id="' + starter + '"]') + ')'
  const groupPlacement = groupChoice + '.closest("[data-mote-inbox-item]")'
  const localPlacement = localChoice + '.closest("[data-mote-inbox-item]")'
  const section = panel + '.querySelector("[data-mote-inbox-group]")'
  const headingLayout = () => read(`(() => {
    const toggle = ${section}, actions = toggle.nextElementSibling;
    const [mark, name, count, chevron] = toggle.children;
    const box = node => node.getBoundingClientRect();
    const hits = node => node.contains(document.elementFromPoint(box(node).x + box(node).width / 2, box(node).y + box(node).height / 2));
    const gap = box(count).left - box(name).right;
    return { nearName: gap >= 0 && gap <= 12, truncated: name.scrollWidth > name.clientWidth, controls: hits(toggle) && hits(actions) && box(chevron).right <= box(actions).left,
      compact: mark.checkVisibility() && !name.checkVisibility() && !count.checkVisibility(), title: toggle.getAttribute('aria-label'), count: count.textContent }
  })()`)
  await until(groupChoice + '?.checkVisibility()', 'Original Group is present in the single rail')
  assert.equal(await read('!!' + panel + '.querySelector("[data-mote-conversation-switcher]")'), false)
  if (restoring) {
    await until(section + '?.getAttribute("aria-expanded")==="false"', 'Original saved disclosure restored')
    assert.equal(await read(groupPlacement + '.dataset.moteInboxPlaced'), 'pinned')
    assert.equal(await read(localPlacement + '.hidden'), true)
    assert.equal(await read(localPlacement + '.dataset.moteInboxGroupPin'), 'true')
    assert.equal(await read(section + '?.getAttribute("aria-label")'), longName)
    assert.equal(await read('!!' + section + '?.querySelector(`[data-mote-inbox-tint="violet"]`)'), true)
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
  await submenu('移到分组')
  await click(menu('新建分组…'))
  await until('document.querySelector(".mote-inbox-organizer")?.checkVisibility()', 'Actual create-and-move editor')
  await type('.mote-inbox-organizer input', '项目')
  await click(dialog('创建并移动'))
  await until(section + '?.innerText.includes("项目")', 'Group is present in the same rail')
  assert.equal(await read(localPlacement + '.dataset.moteInboxPlaced'), 'group')

  await openMenu(groupChoice)
  await submenu('移到分组')
  assert.equal(await read('!!document.querySelector(".mote-inbox-organizer")'), false, 'Move stays in the shared menu')
  await capture('inbox-group-picker-wide-dark')
  await click(radio('项目'))
  assert.equal(await read(groupPlacement + '.dataset.moteInboxPlaced'), 'group')
  await openMenu(groupChoice)
  await click(menu('组内置顶'))
  assert.equal(await read(groupPlacement + '.nextElementSibling === ' + localPlacement), true)
  await hover(20, 20)
  assert.deepEqual(await headingLayout(), { nearName: true, truncated: false, controls: true, compact: false, title: '项目', count: '2' })
  await capture('inbox-group-heading-wide-dark')
  await openMenu(localChoice)
  await until('document.querySelector("[role=menu]").textContent.includes("编辑自我设定")', 'Localized object actions with both pin levels')
  await capture('floating-conversation-menu-wide-dark')
  await click(menu('组内置顶'))
  await openMenu(groupChoice)
  await click(menu('置顶'))
  assert.equal(await read(groupPlacement + '.dataset.moteInboxPlaced'), 'pinned')
  assert.equal(await read('Array.from(' + panel + '.querySelectorAll("[data-mote-inbox-item]")).filter(node=>node.dataset.moteInboxItem===' + JSON.stringify(key) + ').length'), 1)
  await capture('inbox-organized-wide-dark')

  await click(byName('button', '分组操作 项目'))
  await capture('inbox-group-actions-wide-dark')
  await click(menu('重命名…'))
  await type('.mote-inbox-organizer input', longName)
  await click(dialog('保存名称'))
  await until(section + '?.getAttribute("aria-label")===' + JSON.stringify(longName), 'Renaming keeps the same original group')

  win.setContentSize(740, 700)
  await theme(true)
  await click(byName('button', '分组操作 ' + longName))
  await submenu('分组颜色')
  await capture('inbox-group-colors-narrow-light')
  await click(radio('紫色'))
  await until('!!' + section + '?.querySelector(`[data-mote-inbox-tint="violet"]`)', 'Original grouped heading gains the chosen tint')
  win.setContentSize(550, 700)
  await until('innerWidth <= 560', 'True narrow viewport activates the compact card rail')
  await hover(20, 20)
  assert.deepEqual(await headingLayout(), { nearName: true, truncated: true, controls: true, compact: false, title: longName, count: '1' })
  await capture('inbox-group-heading-narrow-light')
  const headingTip = panel + '.querySelector("[role=tooltip]")?.textContent === ' + JSON.stringify(longName)
  await read(section + '.focus()')
  await until(headingTip, 'Full group name is visible from focus')
  await capture('inbox-group-heading-narrow-full-name')
  await press('Tab', 9)
  await until('document.activeElement === ' + section + '.nextElementSibling', 'Group menu is the next independent keyboard stop')
  await until('!(' + headingTip + ')', 'The full-name tooltip clears on blur')
  const target = await read(`(() => { const r = ${section}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`)
  await hover(target.x, target.y)
  await until(headingTip, 'Pointer hover reveals the same full group name')
  await hover(20, 20)
  await click(byName('button', 'Show Mote avatars only'))
  await until(panel + '.dataset.moteNavigation === "avatars"', 'The original compact rail is active')
  assert.ok((await headingLayout()).compact && (await headingLayout()).controls, 'Avatar rail keeps the folder and both independent click targets')
  await click(byName('button', '分组操作 ' + longName))
  await capture('inbox-group-actions-avatar-rail')
  await press('Escape', 27)
  await until('!document.querySelector(".mote-inbox-group-menu")', 'Escape closes the shared menu and keeps the float')
  await click(byName('button', 'Show Mote avatars only'))
  await until(panel + '.dataset.moteNavigation === "cards"', 'The original card rail is back')
  await read(`(() => {
    const arrow = ${section}.lastElementChild;
    const holdDisclosureFrame = () => {
      const rotation = arrow.getAnimations().find(animation => animation.transitionProperty === 'rotate');
      if (!rotation) { requestAnimationFrame(holdDisclosureFrame); return }
      rotation.pause(); rotation.currentTime = rotation.effect.getTiming().duration / 2;
      window.inboxDisclosureFrame = rotation;
    };
    requestAnimationFrame(holdDisclosureFrame);
  })()`)
  await click('js:' + section, { settleAfter: false })
  try {
    await until('!!window.inboxDisclosureFrame', 'Actual disclosure transition reaches a rendered intermediate frame')
    await capture('inbox-group-heading-collapse-midpoint', panel, false)
  } finally {
    await read('window.inboxDisclosureFrame?.finish()')
  }
  await until(localPlacement + '.hidden', 'Collapsed section hides its own original entries')
  assert.equal(await read(groupPlacement + '.hidden'), false)
  await input.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  assert.equal(await read('getComputedStyle(' + section + '.lastElementChild).transitionProperty'), 'none')
  await hover(20, 20)
  await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  const footerButton = await read(`(() => {
    const button = ${panel}.querySelector('.mote-chooser__actions [aria-label="新建分组"]'), r = button.getBoundingClientRect();
    return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)}
  })()`)
  await until(`!!document.elementFromPoint(${footerButton.x}, ${footerButton.y})?.closest('[aria-label="新建分组"]')`, 'The newly laid out footer owns the pointer target')
  await hover(footerButton.x, footerButton.y)
  await until(panel + '.querySelector("[role=tooltip]")?.textContent === "新建分组"', 'Actual hover exposes the rail action')
  await capture('inbox-organized-narrow-light')
  await until('JSON.parse(localStorage.getItem("agentmux-workbench-v1") || "{}").state?.pinnedItems?.["mote-inbox"]?.includes(' + JSON.stringify(key) + ')', 'Existing pin owner writes the private profile')
}
