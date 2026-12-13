const assert = require('node:assert/strict')

module.exports = async function captureInputHistory({ win, read, click, key, frame, until, settle, result }) {
  const root = '.focus-input-history'
  const card = root + ' .focus-input-history__card'
  const searchInput = root + ' [aria-label="Search input history"]'
  const motion = value => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] })
  const stable = () => read(`(async()=>{const dialog=document.querySelector('${root}');if(dialog)await Promise.all(dialog.getAnimations({subtree:true}).map(animation=>animation.finished.catch(()=>{})));await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))})()`)
  const mark = async (selector, label, exact = false) => {
    const found = await read(`(()=>{const target=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>{const text=(e.getAttribute('aria-label')??e.textContent).trim();return ${exact} ? text===${JSON.stringify(label)} : text.includes(${JSON.stringify(label)})});if(!target)return false;document.querySelector('[data-history-probe]')?.removeAttribute('data-history-probe');target.setAttribute('data-history-probe','');return true})()`)
    assert.equal(found, true, 'Original control or card: ' + label)
    return '[data-history-probe]'
  }
  const button = async label => click(await mark(root + ' button', label))
  const select = async label => click(await mark(root + ' button[aria-pressed]', label))
  const matchingPhrase = () => read(`[...document.querySelectorAll('${card}')].flatMap(row=>{
    if(row.querySelector('summary span')?.textContent.trim()!=='继续')return [];
    return [row.querySelector('.focus-input-history__status').dataset.status];
  }).sort()`)
  const sourceReads = () => read('({ local:window.appearanceProof.savedInputArchiveCalls().length, history:window.appearanceProof.inputHistoryCalls().length })')
  const hidden = count => read(`document.querySelector('${root} .focus-input-history__scope [role="status"]').textContent.split(' · ').includes('${count} hidden')`)
  const openHistory = async () => {
    await click('[aria-label="Focus actions"]')
    await click(await mark('.focus-scan-actions__menu [role="menuitem"]', 'Input history'))
  }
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
  await openHistory()
  await until('mixed original history and local records', () => read(`document.querySelectorAll('${card}').length >= 8`))
  await stable()
  await centered()
  await frame('dark-history-wide.png', 'Status distribution, filters and the unified input feed', 'local')

  await select('Confirmed')
  await until('accepted input and original Recall action', () => read(`document.querySelector('${card}')?.textContent.includes('Agent accepted') && Boolean(document.querySelector('${card} [aria-label="保存到今日日记"]'))`))
  const originalContext = await read('window.appearanceProof.knownInputContext()')
  const firstHeader = await read(`(()=>{const row=document.querySelector('${card}');return {
    agent:row.querySelector('.focus-input-history__agent strong')?.textContent,
    provider:row.querySelector('.focus-input-history__agent strong + span')?.textContent,
    mote:row.querySelector('.focus-input-history__mote span[dir=auto]')?.textContent,
    recordedAt:row.querySelector('time[datetime]')?.dateTime
  }})()`)
  assert.deepEqual(firstHeader, { agent: originalContext.agentName, provider: 'Codex', mote: originalContext.moteName, recordedAt: originalContext.recordedAt })
  result.originalInputContext = firstHeader
  await frame('dark-confirmed-wide.png', 'Original Agent, Mote, date and time, with the same Recall action', 'local')
  await click(card + ' details > summary')
  await until('full original body', () => read(`document.querySelector('${card} pre')?.textContent.includes('Keep the original Message Tool exchange available')`))
  await stable()
  await frame('dark-expanded-wide.png', 'Expanded message with original prose and per-record actions', 'local')
  const originalBody = await read(`document.querySelector('${card} pre').textContent`)
  await button('Copy original')
  await until('exact body copied', () => read(`window.appearanceProof.copiedInputs.at(-1)===${JSON.stringify(originalBody)}`))

  await select('All inputs')
  await search('继续')
  assert.deepEqual(await matchingPhrase(), ['confirmed', 'draft', 'other', 'pending'], 'Independent identical submissions are distinct before an explicit block')
  const repeat = await mark(card + ' details > summary', '继续', true)
  const prior = await sourceReads()
  const repeatCard = await read(`(()=>{const summary=document.querySelector('${repeat}'),row=summary?.closest('article');if(!row)return false;summary.removeAttribute('data-history-probe');row.setAttribute('data-history-probe','');return true})()`)
  assert.equal(repeatCard, true)
  assert.ok(await read(`!!document.querySelector('${repeat} [aria-label="Block matching messages"] [data-semantic-icon="action.dismiss"]')`), 'The block action retains its saved semantic identity')
  assert.ok(await read(`!!document.querySelector('${root} .focus-input-history__tools [data-semantic-icon="object.blocked-phrases"]')`), 'The rule list has an independent drawing before any rule exists')
  await click(repeat + ' [aria-label="Block matching messages"]')
  await until('both exact submitted messages were hidden', () => hidden(2))
  await until('exact block rule reached the preview workbench document', () =>
    read('window.appearanceProof.savedInputHistoryPhrases()?.继续 === true'))
  assert.deepEqual(await read('window.appearanceProof.savedInputHistoryPhrases()'), { '继续': true })
  assert.deepEqual(await matchingPhrase(), ['draft', 'pending'], 'Draft and pending input with the same body stay visible')
  assert.ok(await read(`document.querySelector('${root}').textContent.includes('继续这项审查。')`), 'Longer text with the same prefix stays visible')
  assert.deepEqual(await sourceReads(), prior, 'An exact phrase block performs no history read')
  await button('Blocked phrases')
  await frame('dark-blocked-phrases-wide.png', 'Exact-text block with similar messages, a waiting input, and a same-text draft still visible', 'local')
  await button('Blocked phrases')

  await search('brush')
  assert.deepEqual(await sourceReads(), prior, 'Search only filters loaded records')
  await frame('dark-search-wide.png', 'Loaded-range search across drafts and retained inputs', 'local')
  await button('Load earlier local inputs')
  await until('earlier archive loaded explicitly', () => read(`document.querySelector('${root}')?.textContent.includes('Earlier brush studies')`))
  await search('')
  await button('Load more history')
  await until('earlier original history and partial availability', () => read(`window.appearanceProof.inputHistoryCalls().length === ${prior.history + 1} && /unavailable/i.test(document.querySelector('${root}')?.textContent)`))
  await until('earlier matching original was hidden too', () => hidden(3))
  await frame('dark-partial-wide.png', 'Source availability following an explicit history continuation', 'local')

  win.setContentSize(420, 780); await read("window.appearanceProof.theme('light')"); await stable()
  await read(`document.querySelector('${root} [aria-label="Input activity"]').scrollTop=0`)
  await settle()
  await reachable(searchInput)
  await centered()
  await frame('light-history-narrow.png', 'Narrow history with reachable search and status filters', 'local')
  await search('Compare the final layout')
  const narrowIdentity = await read(`(()=>{const row=document.querySelector('${card}');return {
    name:row?.querySelector('.focus-input-history__agent strong')?.textContent,
    mote:row?.querySelector('.focus-input-history__mote span[dir=auto]')?.textContent,
    clips:row ? row.scrollWidth > row.clientWidth : null
  }})()`)
  assert.deepEqual(narrowIdentity, { name: originalContext.agentName, mote: originalContext.moteName, clips: false })
  await frame('light-long-identity-narrow.png', 'Long original Agent and Mote names share the narrow header with the receipt time', 'local')
  await search('继续')
  assert.deepEqual(await matchingPhrase(), ['draft', 'pending'])
  await button('Blocked phrases')
  const unblock = root + ' [aria-label="Unblock 继续"]'
  await reachable(unblock)
  await frame('light-blocked-phrases-narrow.png', 'Narrow blocked-phrase management keeps exact text, hidden count and restore reachable', 'local')
  const beforeUnblock = await sourceReads()
  await click(unblock)
  await until('exact submissions returned without reading any source again', async () => (await matchingPhrase()).length === 5)
  await until('rule removal reached the preview workbench document', () =>
    read('Object.keys(window.appearanceProof.savedInputHistoryPhrases() ?? {"继续":true}).length === 0'))
  assert.deepEqual(await matchingPhrase(), ['confirmed', 'draft', 'other', 'other', 'pending'])
  assert.deepEqual(await sourceReads(), beforeUnblock, 'Unblocking restores the original read projection without refetching')
  result.blockedPhrase = { rule: '继续', hidden: 3, sameTextDraftAndPendingPreserved: true, restored: 3, previewDocumentRoundTrip: true }
  await button('Blocked phrases')
  await search('')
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
  assert.equal(await read(`document.querySelectorAll('${card}').length`), 4, 'Drafts filter keeps every local draft')
  assert.equal(await read(`document.querySelectorAll('${root} .focus-input-history__continue').length`), 2, 'Only exact original drafts offer navigation')
  assert.equal(await read(`document.querySelectorAll('${root} .focus-input-history__time-unknown').length`), 4, 'Undated drafts state that their time is unknown')
  assert.equal(await read(`document.querySelector('${root}').textContent.includes('@/workspace')`), false, 'Raw attachment paths are absent from collapsed cards')
  await reachable(root + ' .focus-input-history__continue')
  await frame('light-drafts-narrow.png', 'Narrow drafts with short attachment names and precise Continue actions', 'local')

  await search('Recover the plan')
  await until('The retained project input remains readable without a destination', async () => read(
    `document.querySelectorAll('${card}').length === 1 && document.querySelector('${card}').textContent.includes('Project draft')`))
  assert.equal(await read(`document.querySelector('${card}').textContent.includes('private-project-address')`), false)
  assert.equal(await read(`document.querySelector('${card} .focus-input-history__continue')`), null)
  await click(card + ' details > summary')
  await frame('light-project-draft.png', 'A saved project draft without a remaining worktree can be read and copied', 'local')
  await search('')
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

  await read('window.appearanceProof.isolateSingleRecord()')
  await openHistory()
  await until('complete fixture with one submitted message', async () => (await matchingPhrase()).join() === 'confirmed')
  const focusedBlock = () => read(`document.activeElement?.getAttribute('aria-label') === 'Block matching messages'`)
  for (let step = 0; step < 30 && !await focusedBlock(); step++) await key('Tab')
  assert.equal(await focusedBlock(), true, 'A keyboard reader can reach the original phrase')
  await key('Enter')
  await until('complete history with all records hidden', () => read(`!document.querySelector('${card}') &&
    document.querySelector('${root} .focus-input-history__empty')?.textContent.includes('All loaded messages are hidden.')`))
  assert.equal(await read(`document.querySelector('${root} .focus-input-history__scope [role="status"]').textContent`), '0 shown · 1 loaded · 1 hidden')
  assert.equal(await read(`document.activeElement === document.querySelector('${root} .focus-input-history__manage')`), true)
  await key('Enter')
  await key('Tab')
  assert.equal(await read(`document.activeElement === document.querySelector('${unblock}')`), true)
  await reachable(unblock)
  await frame('light-all-hidden-narrow.png', 'All matching records hidden with keyboard focus on the exact restore action', 'local')
  await key('Enter')
  await until('only original message restored from the empty state', async () => (await matchingPhrase()).join() === 'confirmed')
  result.allHiddenRestored = true
  result.keyboardPhraseRestore = true
  await key('Escape')
  await until('keyboard returns from restored history', () => read(`!document.querySelector('${root}')`))
}
