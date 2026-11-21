const assert = require('node:assert/strict')
const { focus, taskLayoutControls } = require('./task-layout-controls.cjs')

module.exports = async function exerciseCardRecency({ win, read, until, settle, click, capture, result, restoreOnly }) {
  const original = ['branch-api', 'interrupted', 'branch-web', 'unobserved-run']
  const refreshed = ['branch-web', 'branch-api', 'interrupted', 'unobserved-run']
  const reentered = ['interrupted', 'branch-web', 'branch-api', 'unobserved-run']
  const bucket = focus + ' [data-project-id="ordinary-analysis"] .focus-context-group[data-bucket="idle"]'
  const order = () => read(`[...document.querySelectorAll(${JSON.stringify(bucket + ' [data-focus-presentation-session]')})]
    .map(node=>node.dataset.focusPresentationSession).filter(id=>${JSON.stringify(original)}.includes(id))`)
  const time = id => read(`document.querySelector('[data-focus-session-id="'+${JSON.stringify(id)}+'"] time, button.focus-context[data-session-id="'+${JSON.stringify(id)}+'"] time')?.dateTime ?? null`)
  const showBucket = () => read(`document.querySelector(${JSON.stringify(bucket)})?.scrollIntoView({block:'center'})`)
  const readable = id => read(`(() => {
    const card=document.querySelector('button.focus-context[data-session-id="'+${JSON.stringify(id)}+'"]'), clock=card?.querySelector('time')
    const r=clock?.getBoundingClientRect(), viewport=card?.closest('.focus-project-lanes__rows')?.getBoundingClientRect()
    return Boolean(r?.width && viewport && r.left>=viewport.left && r.right<=viewport.right && r.top>=viewport.top && r.bottom<=viewport.bottom)
  })()`)
  const layout = () => read(`document.querySelector(${JSON.stringify(focus)})?.dataset.taskLayout`)
  await until('original cards and exact project', async () => (await order()).length === original.length)
  assert.deepEqual(await order(), original, 'Original activity orders the whole status bucket across worktrees and keeps unknown last')
  if (restoreOnly) {
    assert.equal(await layout(), 'list')
    assert.equal(await read('window.taskLayoutProof.restored'), true)
    result.topology = await read('window.taskLayoutProof.topology()')
    result.layout = 'list'
    result.passed = true
    await showBucket()
    await until('restored timestamps are in view', () => readable('branch-api'))
    await capture('card-recency-restored.png', 'A different Electron process restores the original workface and rebuilds the order from current evidence')
    return
  }
  assert.equal(await layout(), 'cards')
  const before = await read('window.focusCardRecencyProof.runs()')
  const oldActivity = await time('branch-web')
  assert.ok(oldActivity, 'Visible old card has an actual clock')
  assert.ok(Date.now() - Date.parse(oldActivity) > 13 * 24 * 3_600_000, 'Receipt updates do not replace the old event time')
  await capture('card-recency-default.png', 'Known activity descends across worktree tags and an unknown card follows')
  await read('window.focusCardRecencyProof.addReply("branch-web", 2)')
  await until('the genuine event updates the visible clock', async () => (await time('branch-web')) > oldActivity)
  assert.deepEqual(await order(), original, 'Reading position is stable during genuine new activity')
  await capture('card-recency-held.png', 'New activity updates the card clock while the established scan order holds')

  await click(focus + ' button[aria-label="Focus actions"]')
  await until('the Focus actions menu shows a card-only refresh', () => read(`(() => {
    const item=[...document.querySelectorAll('[role="menuitem"]')].find(e=>e.textContent.trim()==='Refresh card order')
    if(!item)return false; item.dataset.focusProofRefresh='true'; return true
  })()`))
  await capture('card-recency-refresh-action.png', 'The card refresh is separate from the project order')
  await click('[data-focus-proof-refresh]')
  await until('refresh uses the latest activity', async () => (await order()).join() === refreshed.join())
  const oldInterrupted = await time('interrupted')
  await read('window.focusCardRecencyProof.addReply("interrupted", 0.5)')
  await until('the second genuine event arrives before re-entry', async () => (await time('interrupted')) > oldInterrupted)
  assert.deepEqual(await order(), refreshed, 'New activity still holds the refreshed reading order')
  await read('window.focusCardRecencyProof.enter(false)')
  await until('the actual Focus List has left the workface', () => read(`!document.querySelector(${JSON.stringify(focus)})`))
  await read('window.focusCardRecencyProof.enter(true)')
  await until('re-entering uses current activity', async () => (await order()).join() === reentered.join())
  await capture('card-recency-refreshed.png', 'New scan adopts the original recent task time')

  const controls = taskLayoutControls({ read, until, click })
  await controls.choose('list')
  await until('Compact list reads the same route', async () => await layout()==='list' && (await order()).join() === reentered.join())
  win.setContentSize(600, 860)
  await read('window.unifiedFocusProof.theme("light")')
  await settle()
  await showBucket()
  await until('known timestamps remain in view at narrow width', async () => (await readable('branch-web')) && (await readable('branch-api')) && (await readable('interrupted')))
  await capture('card-recency-compact.png', 'Compact list retains the same route with the original worktree labels')

  const trigger = focus + ' button[aria-label="Focus filters"]'
  await click(trigger)
  const slider = '.focus-filter-menu input[aria-label="Interacted within"]'
  await until('the original interaction range slider exists', () => read(`Boolean(document.querySelector(${JSON.stringify(slider)}))`))
  await read(`document.querySelector(${JSON.stringify(slider)}).focus()`)
  for (const type of ['keyDown','keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key:'Home', code:'Home', windowsVirtualKeyCode:36, nativeVirtualKeyCode:36 })
  await until('the selected recent interaction range uses the original human timestamps', async () => (await order()).join() === 'branch-web,branch-api')
  for (const type of ['keyDown','keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key:'Escape', code:'Escape', windowsVirtualKeyCode:27, nativeVirtualKeyCode:27 })
  assert.ok(await read(`document.querySelector('button[data-session-id="branch-web"] [data-focus-interaction-at]')?.title.includes('Last interaction')`))
  await capture('card-recency-interaction.png', 'A verified manual input determines the matching interaction clock and order')
  assert.deepEqual(await read('window.focusCardRecencyProof.runs()'), before)
  assert.equal(await read('window.taskLayoutProof.checkpoint()'), 'list')
  result.topology = await read('window.taskLayoutProof.topology()')
  result.passed = true
}
