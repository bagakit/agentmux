const assert = require('node:assert/strict')
const { focus } = require('./task-layout-controls.cjs')

module.exports = async function exerciseWorkfaces({ win, read, until, settle, click, capture, result, restoreOnly }) {
  const tab = id => `${focus} [data-focus-workface-tab="${id}"]`
  const shownTabs = () => read(`[...document.querySelectorAll(${JSON.stringify(focus + ' [data-focus-workface-tab]')})]
    .map(row => row.dataset.focusWorkfaceTab)`)
  const showWorkfaces = focus + ' [aria-label="Browse project workfaces"]'
  const showTasks = focus + ' [aria-label="Show Focus tasks"]'
  const filter = focus + ' [aria-label^="Filter workface types"]'
  const only = async expected => {
    await settle()
    assert.deepEqual((await shownTabs()).sort(), [...expected].sort())
  }
  const toggle = kind => click('[data-focus-workface-filter-kind="' + kind + '"]')
  const key = async name => {
    for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type, key: name, code: name, windowsVirtualKeyCode: name === 'Escape' ? 27 : 8, nativeVirtualKeyCode: name === 'Escape' ? 27 : 8,
    })
    await settle()
  }
  const topology = () => read(`(() => {
    const { tabs, layouts, drafts } = window.focusWorkfaceProof.topology()
    return { tabs: Object.fromEntries(Object.entries(tabs).map(([id, tab]) =>
      [id, { name:tab.name ?? null, workspaceId: tab.workspaceId, layout:tab.layout,
        regions: Object.values(tab.regions).map(region => [region.regionId, region.kind, region.sessionId ?? null]) }])),
      layouts, drafts }
  })()`)
  await until('the actual Focus App loads', () => read('Boolean(window.focusWorkfaceProof && document.querySelector(' + JSON.stringify(showWorkfaces) + '))'))
  const before = await topology()
  await click(showWorkfaces)
  await until('actual workfaces directory', () => read('Boolean(document.querySelector(' + JSON.stringify(tab('fixture-launcher-tab')) + '))'))
  assert.equal((await shownTabs()).filter(id => id === 'fixture-file-tab').length, 2, 'One original file Tab retains both qualified display occurrences')
  const mixedKinds = await read(`[...document.querySelectorAll(${JSON.stringify(tab('ordinary-tab') + ' [data-focus-workface-kind]')})].map(item => item.dataset.focusWorkfaceKind)`)
  assert.deepEqual(mixedKinds.slice().sort(), ['agent', 'browser'], 'One original mixed Tab row exposes both real Regions')
  if (restoreOnly) {
    assert.equal(await read('window.focusWorkfaceProof.restored'), true)
    const current = await read('window.focusWorkfaceProof.selection()')
    assert.equal(current.tabId, 'ordinary-tab')
    assert.ok(before.tabs['ordinary-tab'] && before.drafts.working)
    result.topology = before
    result.layout = 'workfaces'
    await capture('workfaces-restored.png', 'An independent Electron process reads the original selected split and its unsent draft')
    result.passed = true
    return
  }
  const originalHistory = await read('window.focusWorkfaceProof.history()')
  await click(filter)
  await toggle('browser')
  await only(['fixture-browser-tab', 'ordinary-tab'])
  await capture('workfaces-type-menu.png', 'Region type selection shows Browser and keeps the mixed Tab visible')
  await toggle('file')
  await only(['fixture-browser-tab', 'fixture-file-tab', 'fixture-file-tab', 'ordinary-tab'])
  await toggle('browser')
  await toggle('file')
  await toggle('terminal')
  await only(['fixture-terminal-tab'])
  await toggle('terminal')
  await toggle('launcher')
  await only(['fixture-launcher-tab'])
  await toggle('launcher')
  await key('Escape')
  const search = focus + ' [aria-label="Search workfaces"]'
  await click(search)
  await win.webContents.debugger.sendCommand('Input.insertText', { text:'checklist' })
  await only(['fixture-file-tab', 'fixture-file-tab'])
  await read(`document.querySelector(${JSON.stringify(search)}).select()`)
  await key('Backspace')
  assert.deepEqual(await read('window.focusWorkfaceProof.history()'), originalHistory, 'Type/search inspection does not write execution focus')
  assert.deepEqual(await topology(), before, 'Type/search inspection changes neither topology nor original input')
  result.unrelatedOutput = await read('window.focusWorkfaceProof.checkUnrelatedOutput()')
  assert.deepEqual(result.unrelatedOutput, { unchangedCatalog: true, unchangedRow: true },
    'Unrelated Agent output reuses the directory and leaves the represented original Tab stable')
  await capture('workfaces-wide-dark.png', 'Project rows show mixed and existing launcher workfaces')
  await click(tab('ordinary-tab') + ' [data-focus-workface-kind="browser"]')
  await until('Browser choice uses the original Region', () => read('window.focusWorkfaceProof.selection()?.regionId === "fixture-mixed-browser"'))
  assert.equal(await read('window.focusWorkfaceProof.mainSurface()'), 'agents')
  await until('explicit Region view is visible', () => read('!!document.querySelector(".global-session-workspace [data-focus-tab-id=ordinary-tab][data-focus-workface-level=region] .workbench-region-slot")'))
  await click(tab('ordinary-tab') + ' .focus-workface-row__open')
  await until('the same full Tab restores its original Agent sibling', () => read(`Boolean(
    document.querySelector('.global-session-workspace [data-focus-tab-id=ordinary-tab][data-focus-workface-level=tab]') &&
    [...document.querySelectorAll('[data-owner-tab=ordinary-tab][data-fixture-session=working]')].some(node => node.checkVisibility() && node.getBoundingClientRect().width > 50)
  )`))
  await read('window.unifiedFocusProof.theme("light")')
  win.setContentSize(980, 880)
  await capture('workfaces-narrow-light.png', 'Mixed Tab and both type markers remain usable in the narrow split')
  await click(showTasks)
  await until('original Agent task scan is still available', () => read('!!document.querySelector(".global-focus-main .global-board-columns:not([hidden])")'))
  assert.equal(await read('window.focusWorkfaceProof.selection()?.tabId'), 'ordinary-tab')
  assert.deepEqual(await topology(), before, 'Switching task and workface presentations keeps the original split, Tab layout and draft')
  await read('window.focusWorkfaceProof.checkpoint()')
  result.topology = await topology()
  result.layout = 'workfaces'
  result.passed = true
}
