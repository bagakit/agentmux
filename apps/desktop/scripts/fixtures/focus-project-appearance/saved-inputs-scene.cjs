const assert = require('node:assert/strict')

module.exports = async function captureInputHistory({ win, read, click, frame, until, settle, result }) {
  const root = '.focus-input-history'
  const card = root + ' .focus-input-history__card'
  const searchInput = root + ' [aria-label="Search input history"]'
  const motion = value => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] })
  const stable = () => read(`(async()=>{const dialog=document.querySelector('${root}');if(dialog)await Promise.all(dialog.getAnimations({subtree:true}).map(animation=>animation.finished.catch(()=>{})));await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))})()`)
  const mark = async (selector, label) => {
    const found = await read(`(()=>{const target=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>(e.getAttribute('aria-label')??e.textContent).includes(${JSON.stringify(label)}));if(!target)return false;document.querySelector('[data-history-probe]')?.removeAttribute('data-history-probe');target.setAttribute('data-history-probe','');return true})()`)
    assert.equal(found, true, 'Original control or card: ' + label)
    return '[data-history-probe]'
  }
  const button = async label => click(await mark(root + ' button', label))
  const select = async label => click(await mark(root + ' button[aria-pressed]', label))
  const reachable = async selector => {
    await read(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block:'nearest'})`); await settle()
    const visible = await read(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return false;const r=e.getBoundingClientRect(),p=e.closest('${root}').getBoundingClientRect();return r.top>=p.top&&r.bottom<=p.bottom&&r.left>=p.left&&r.right<=p.right&&e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`)
    assert.equal(visible, true, 'Input history control remains reachable ' + selector)
  }
  const centered = async () => {
    const box = await read(`(()=>{const r=document.querySelector('${root}').getBoundingClientRect();return{left:r.left,right:innerWidth-r.right,top:r.top,bottom:innerHeight-r.bottom}})()`)
    assert.ok(Math.min(box.left, box.right, box.top, box.bottom) >= 0, 'History fits the actual viewport')
    assert.ok(Math.abs(box.left - box.right) < 2 && Math.abs(box.top - box.bottom) < 2, 'History is centered in the actual viewport')
  }
  const search = async value => {
    await click(searchInput)
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 4, commands: ['selectAll'] })
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA' })
    if (value) await win.webContents.debugger.sendCommand('Input.insertText', { text: value })
    else for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    await until('input history query changed', () => read(`document.querySelector(${JSON.stringify(searchInput)}).value === ${JSON.stringify(value)}`))
    await stable()
  }

  win.setContentSize(1440, 900); await read("window.appearanceProof.theme('dark')")
  await click('[aria-label="Focus actions"]')
  await click(await mark('.focus-scan-actions__menu [role="menuitem"]', 'Input history'))
  await until('mixed original history and local records', () => read(`document.querySelectorAll('${card}').length >= 8`))
  await stable()
  await centered()
  await frame('dark-history-wide.png', 'Status distribution, filters and the unified input feed', 'local')

  await select('Confirmed')
  await until('accepted input and original Recall action', () => read(`document.querySelector('${card}')?.textContent.includes('Agent accepted') && Boolean(document.querySelector('${card} [aria-label="Save to Today’s Daily"]'))`))
  await frame('dark-confirmed-wide.png', 'Confirmed filter and original-message Recall action', 'local')
  await click(card + ' details > summary')
  await until('full original body', () => read(`document.querySelector('${card} pre')?.textContent.includes('Keep the original Message Tool exchange available')`))
  await stable()
  await frame('dark-expanded-wide.png', 'Expanded message with original prose and per-record actions', 'local')
  const originalBody = await read(`document.querySelector('${card} pre').textContent`)
  await button('Copy original')
  await until('exact body copied', () => read(`window.appearanceProof.copiedInputs.at(-1)===${JSON.stringify(originalBody)}`))

  await select('All inputs')
  const prior = await read('({ local:window.appearanceProof.savedInputArchiveCalls().length, history:window.appearanceProof.inputHistoryCalls().length })')
  await search('brush')
  assert.deepEqual(await read('({ local:window.appearanceProof.savedInputArchiveCalls().length, history:window.appearanceProof.inputHistoryCalls().length })'), prior, 'Search only filters loaded records')
  await frame('dark-search-wide.png', 'Loaded-range search across drafts and retained inputs', 'local')
  await button('Load earlier local inputs')
  await until('earlier archive loaded explicitly', () => read(`document.querySelector('${root}')?.textContent.includes('Earlier brush studies')`))
  await search('')
  await button('Load more history')
  await until('earlier original history and partial availability', () => read(`window.appearanceProof.inputHistoryCalls().length === ${prior.history + 1} && /unavailable/i.test(document.querySelector('${root}')?.textContent)`))
  await frame('dark-partial-wide.png', 'Source availability following an explicit history continuation', 'local')

  win.setContentSize(420, 780); await read("window.appearanceProof.theme('light')"); await stable()
  await read(`document.querySelector('${root} [aria-label="Input activity"]').scrollTop=0`)
  await settle()
  await reachable(searchInput)
  await centered()
  await frame('light-history-narrow.png', 'Narrow history with reachable search and status filters', 'local')
  await button('Refresh')
  await until('failed refresh keeps every previously read visible original', () => read(`(() => {
    const rows = [...document.querySelectorAll('${card}')]
    return document.querySelector('${root}')?.textContent.includes('The original history could not be refreshed')
      && rows.length > 0 && rows[0].querySelector('.focus-input-history__prior') !== null
  })()`))
  await frame('light-refresh-failed-narrow.png', 'Previously read inputs stay labeled when a refresh fails', 'local')
  await button('Retry history')
  await until('partial refresh keeps the prior original and explains coverage', () => read(`(() => {
    const text = document.querySelector('${root}')?.textContent ?? ''
    return text.includes('Includes previously read records') && text.includes('Retain the earlier design decision')
      && Boolean(document.querySelector('${card} .focus-input-history__prior'))
  })()`))
  await reachable(searchInput)
  await frame('light-refreshed-partial-narrow.png', 'Previously read inputs remain in the narrow feed after a partial refresh', 'local')
  await select('Drafts')
  assert.equal(await read(`document.querySelectorAll('${card}').length`), 3, 'Drafts filter keeps every local draft')
  assert.equal(await read(`document.querySelectorAll('${root} .focus-input-history__continue').length`), 2, 'Only exact original drafts offer navigation')
  assert.equal(await read(`document.querySelector('${root}').textContent.includes('@/workspace')`), false, 'Raw attachment paths are absent from collapsed cards')
  await reachable(root + ' .focus-input-history__continue')
  await frame('light-drafts-narrow.png', 'Narrow drafts with short attachment names and precise Continue actions', 'local')

  await motion('reduce')
  const draft = await mark(card, 'Refine the launch composition')
  await click(draft + ' details > summary'); await stable()
  assert.equal(await read("matchMedia('(prefers-reduced-motion: reduce)').matches"), true)
  assert.equal(await read(`document.querySelector('${draft}').getAnimations({subtree:true}).length`), 0, 'Reduced motion keeps the expanded card stable')
  await reachable(await mark(root + ' button', 'Copy original'))
  await frame('light-expanded-narrow.png', 'Reduced-motion draft reading with original text and reachable copy', 'local')
  await button('Close input history')
  await until('input history closed', () => read(`!document.querySelector('${root}')`))
  await motion('no-preference')

  result.savedInputArchiveCalls = await read('window.appearanceProof.savedInputArchiveCalls()')
  result.inputHistoryCalls = await read('window.appearanceProof.inputHistoryCalls()')
  result.preservation = await read('window.appearanceProof.preservation()')
  for (const name of ['sameTabs', 'sameLayouts', 'sameDrafts', 'sameQueues', 'sameRuns']) assert.equal(result.preservation[name], true, 'Reading preserves the original workface: ' + name)
  assert.ok(Object.values(result.preservation.controls).every(value => value === 0), 'Reading and copying never control a Session or Run')
}
