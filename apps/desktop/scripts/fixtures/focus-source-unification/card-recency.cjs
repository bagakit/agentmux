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
  async function checkCompactTitles(ids) {
    for (const id of ids) {
      const row = await read(`(() => {
        const card = document.querySelector('button.focus-context[data-session-id="'+${JSON.stringify(id)}+'"]')
        const bounds = card.getBoundingClientRect()
        const title = card.querySelector('.focus-task-list__title').getBoundingClientRect()
        const recovery = card.querySelector('.focus-recovery-mark').getBoundingClientRect()
        const marker = card.querySelector('.focus-task-list__mark').getBoundingClientRect()
        const time = card.querySelector('time')?.getBoundingClientRect()
        return { titleWidth: title.width, noticeBelow: recovery.top >= title.bottom,
          fits: [title, recovery, marker, time].every(box => !box || box.left >= bounds.left && box.right <= bounds.right) }
      })()`)
      assert.ok(row.titleWidth >= 44 && row.noticeBelow && row.fits, 'Narrow task identity and recovery must remain readable for ' + id + ' ' + JSON.stringify(row))
    }
  }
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
  await checkCompactTitles(original)
  await read('window.focusCardRecencyProof.addReply("unobserved-run", 0.1)')
  await until('first confirmed activity places the previously unknown row', async () => (await order())[0] === 'unobserved-run')
  assert.deepEqual(await order(), ['unobserved-run', ...reentered.slice(0, -1)])
  await showBucket()
  await until('first activity is visible', () => readable('unobserved-run'))
  await capture('card-recency-first-activity.png', 'The first confirmed reply places the unknown row without disturbing the other rows')
  await checkCompactTitles(original)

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
  await checkCompactTitles(['branch-web', 'branch-api'])
  await click(trigger)
  const clear = await read(`(() => {
    const item = [...document.querySelectorAll('[role="menuitem"]')].find(node => node.textContent.trim() === 'Clear filters')
    if (item) item.dataset.focusProofClear = 'true'
    return Boolean(item)
  })()`)
  assert.equal(clear, true)
  await click('[data-focus-proof-clear]')
  await controls.choose('cards')
  win.setContentSize(1440, 900)
  await read('window.unifiedFocusProof.theme("dark")')
  await until('Cards are back in the wide workface', async () => await layout() === 'cards')
  const project = focus + ' [data-project-id="ordinary-analysis"]'
  const results = project + ' .focus-context-group[data-bucket="results"]'
  const resultOrder = () => read(`[...document.querySelectorAll(${JSON.stringify(results + ' [data-focus-presentation-session]')})]
    .map(node=>node.dataset.focusPresentationSession)`)
  const search = focus + ' input[aria-label="Search contexts"]'
  const task = id => project + ' button.focus-context[data-session-id="' + id + '"]'
  const marker = id => project + ' [data-focus-presentation-session="' + id + '"] .focus-context__group-change'
  const marked = id => read(`Boolean(document.querySelector(${JSON.stringify(marker(id))}))`)
  const outlinedDiamond = id => read(`(() => {
    const style = getComputedStyle(document.querySelector(${JSON.stringify(marker(id))}))
    return style.rotate === '45deg' && parseFloat(style.borderTopWidth) > 0 &&
      style.borderTopColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor === 'rgba(0, 0, 0, 0)'
  })()`)
  const markerLayout = id => read(`(() => {
    const card = document.querySelector(${JSON.stringify(task(id))})
    const slot = card.querySelector('.focus-context__group-change-slot')
    const line = slot.closest('.focus-context__identity, .focus-context__pending-heading, .focus-task-list__line')
    const slotBox = slot.getBoundingClientRect(), lineBox = line.getBoundingClientRect()
    const box = slot.querySelector('.focus-context__group-change')?.getBoundingClientRect()
    const mid = rect => (rect.top + rect.bottom) / 2
    const time = line.querySelector('time')?.getBoundingClientRect()
    const trailing = line.querySelector('.focus-task-list__trailing')?.getBoundingClientRect() ?? lineBox
    const state = line.querySelector('.focus-task-list__mark')?.getBoundingClientRect()
    return { width: slotBox.width, trailingInset: trailing.right - slotBox.right,
      stateInset: state && lineBox.right - state.right,
      titleOffset: line.querySelector('strong').getBoundingClientRect().left - lineBox.left,
      timeInset: time && lineBox.right - time.right, verticalOffset: box && mid(box) - mid(lineBox) }
  })()`)
  const assertAligned = geometry => {
    assert.equal(geometry.width, 6, 'The fixed slot stays narrow')
    assert.ok(Math.abs(geometry.trailingInset) <= 1, 'The marker ends the heading metadata')
    if (geometry.stateInset != null) assert.ok(Math.abs(geometry.stateInset) <= 1, 'The compact state remains at the row edge')
    assert.ok(Number.isFinite(geometry.verticalOffset) && Math.abs(geometry.verticalOffset) <= 1,
      'The marker shares the heading center line')
  }
  const initialResults = await resultOrder()
  assert.ok(initialResults.length > 1, 'The destination has several established results')
  assert.equal(await read(`Boolean(document.querySelector(${JSON.stringify(project + ' .focus-context__group-change')}))`), false,
    'Initial presentation does not flag established results')
  await read(`document.querySelector(${JSON.stringify(task('coverage'))}).focus()`)
  await read(`document.addEventListener('animationstart', function hold(event) {
    if (event.target.className !== 'focus-context__group-change') return
    document.removeEventListener('animationstart', hold)
    const animation = event.target.getAnimations().find(item => item.animationName === event.animationName)
    animation.pause()
    animation.currentTime = 75
  }); window.focusCardRecencyProof.complete('coverage')`)
  await until('the focused card remains held in Working', () => read(`!!document.querySelector(${JSON.stringify(project + ' [data-bucket="working"] [data-position-pending]')})`))
  assert.deepEqual(await resultOrder(), initialResults)
  assert.equal(await marked('coverage'), false)
  await read(`document.querySelector(${JSON.stringify(search)}).focus({preventScroll:true})`)
  await until('the newly completed card leads Results', async () => (await resultOrder())[0] === 'coverage')
  assert.deepEqual(await resultOrder(), ['coverage', ...initialResults], 'Only the moved card changes scan position')
  const completionAge = Date.now() - Date.parse(await time('coverage'))
  assert.ok(completionAge >= 0 && completionAge < 60_000, 'The completed result projects its recent activity clock')
  assert.equal(await marked('coverage'), true)
  assert.ok(await outlinedDiamond('coverage'), 'The heading marker renders as a hollow diamond in dark appearance')
  await read(`document.querySelector(${JSON.stringify(task('coverage'))})?.scrollIntoView({block:'center'})`)
  await until('the entry animation is paused at an intermediate frame', () => read(`(() => {
    const mark = document.querySelector(${JSON.stringify(marker('coverage'))})
    const opacity = Number(getComputedStyle(mark).opacity)
    return mark.getAnimations().some(item => item.playState === 'paused') && opacity > .25 && opacity < 1
  })()`))
  assertAligned(await markerLayout('coverage'))
  await capture('card-group-entry-opening.png', 'The latest result enters with a small outlined diamond at the end of its heading')
  await read(`Promise.allSettled(document.querySelector(${JSON.stringify(marker('coverage'))}).getAnimations().map(animation => {
    animation.play(); return animation.finished
  }))`)
  await capture('card-group-entry-cards.png', 'The new result stays marked after the animation finishes')
  await read(`window.focusGroupEntryAnimations = []
    document.addEventListener('animationstart', event => {
      if (event.animationName === 'focus-group-change-in') {
        window.focusGroupEntryAnimations.push(event.target.closest('[data-focus-presentation-session]').dataset.focusPresentationSession)
      }
    })
    window.focusCardRecencyProof.complete('retention'); window.focusCardRecencyProof.complete('exports')`)
  await until('three recent movers have aligned heading markers', async () =>
    await marked('retention') && await marked('exports') && await marked('coverage'))
  for (const id of ['coverage', 'retention', 'exports']) assertAligned(await markerLayout(id))
  assert.equal((await markerLayout(initialResults[0])).width, 6, 'An unmarked heading reserves the same slot')
  await capture('card-group-entry-alignment.png', 'Multiple recently moved cards align their diamonds with the title and share the row-end inset')

  const animations = () => read('window.focusGroupEntryAnimations.slice().sort()')
  await until('each new arrival animates', async () => (await animations()).join() === 'exports,retention')
  const beforeRoundTrip = await resultOrder()
  assert.equal(beforeRoundTrip.indexOf('coverage'), 2, 'The protected card has two newer peers')
  await read(`document.querySelector(${JSON.stringify(task('coverage'))}).focus({preventScroll:true});
    window.focusCardRecencyProof.resumeWorking('coverage')`)
  await until('the original result is held as it starts working', () => read(`Boolean(document.querySelector(${JSON.stringify(results + ' [data-position-pending]')}))`))
  await read('window.focusCardRecencyProof.complete("coverage")')
  await until('the same card has returned to Results', () => read(`document.querySelector(${JSON.stringify(task('coverage'))}).dataset.bucket === 'results'`))
  assert.deepEqual(await resultOrder(), beforeRoundTrip, 'A canceled move keeps the original rank')
  assert.equal(await read('document.activeElement?.dataset.sessionId'), 'coverage')
  assert.equal(await marked('coverage'), true, 'The same unread marker remains')
  await capture('card-group-entry-held-return.png', 'A status round trip keeps the original Results card under keyboard focus')

  await controls.choose('list')
  win.setContentSize(600, 860)
  await read('window.unifiedFocusProof.theme("light")')
  await settle()
  assert.deepEqual(await animations(), ['exports', 'retention'], 'Changing layout does not replay the entry animation')
  await read(`document.querySelector(${JSON.stringify(search)}).focus()`)
  await win.webContents.debugger.sendCommand('Input.insertText', {text:'准备导出数据字典'})
  await until('the text filter hides the other result', async () => !await marked('coverage') && await marked('exports'))
  await read(`document.querySelector(${JSON.stringify(search)}).select()`)
  for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
    type, key:'Backspace', code:'Backspace', windowsVirtualKeyCode:8, nativeVirtualKeyCode:8
  })
  await until('clearing search returns the same result', () => marked('coverage'))
  assert.deepEqual(await resultOrder(), beforeRoundTrip, 'Revealing the same group preserves its accepted rank')
  await capture('card-group-entry-list-retained.png', 'The restored compact list keeps the original markers without replaying')
  assert.deepEqual(await animations(), ['exports', 'retention'], 'Filtering does not replay the entry animation')
  await read('window.focusCardRecencyProof.enter(false)')
  await until('the scan leaves its presentation', () => read(`!document.querySelector(${JSON.stringify(focus)})`))
  await read('window.focusCardRecencyProof.enter(true)')
  await until('the compact scan returns', async () => await layout() === 'list')
  const compactResults = await resultOrder()
  assert.ok(compactResults.includes('coverage'), 'The next scan shows the established result')
  assert.equal(await marked('coverage'), false, 'A new scan does not replay earlier entry feedback')
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  await read('window.focusCardRecencyProof.complete("rollout")')
  await until('a second completion leads the compact list', async () => (await resultOrder())[0] === 'rollout')
  assert.deepEqual(await resultOrder(), ['rollout', ...compactResults])
  assert.equal(await marked('rollout'), true)
  assert.ok(await outlinedDiamond('rollout'), 'The compact row renders the same hollow diamond in light appearance')
  assert.equal(await read(`document.querySelector(${JSON.stringify(marker('rollout'))}).getAnimations().length`), 0)
  assert.ok(await read(`document.querySelector(${JSON.stringify(task('rollout'))}).getAttribute('aria-description').includes('Moved to this group')`))
  await read(`document.querySelector(${JSON.stringify(task('rollout'))}).scrollIntoView({block:'center'})`)
  await capture('card-group-entry-list-reduced.png', 'Compact list displays its new marker immediately with reduced motion')
  await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {width:600, height:860, deviceScaleFactor:1, mobile:false})
  assert.equal(await read('devicePixelRatio'), 1)
  await capture('card-group-entry-list-1x.png', 'The outlined center stays legible at a 1x viewport scale')
  await win.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride')
  const beforeOpening = await markerLayout('rollout')
  assertAligned(beforeOpening)
  await click(task('rollout'))
  await until('opening the exact Agent clears the marker', async () => !await marked('rollout'))
  assert.equal(await read(`document.querySelector(${JSON.stringify(task('rollout'))})?.getAttribute('aria-pressed')`), 'true')
  const afterOpening = await markerLayout('rollout')
  for (const key of ['width', 'titleOffset', 'timeInset', 'trailingInset']) {
    assert.equal(beforeOpening[key], afterOpening[key], 'Opening the task keeps its heading and time in place: ' + key)
  }
  await capture('card-group-entry-opened.png', 'The opened Agent remains selected and its entry marker clears')
  assert.deepEqual(await read('window.focusCardRecencyProof.runs()'), before)
  assert.equal(await read('window.taskLayoutProof.checkpoint()'), 'list')
  result.topology = await read('window.taskLayoutProof.topology()')
  result.passed = true
}
