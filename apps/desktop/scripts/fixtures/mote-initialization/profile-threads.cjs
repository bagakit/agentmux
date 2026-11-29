const assert = require('node:assert/strict')
const { readFile } = require('node:fs/promises')
const { join } = require('node:path')

module.exports = async ({ phase, evidence, result, win, read, until, input, pause, key, click, button, capture, visible }) => {
  const quote = JSON.stringify
  const bridge = 'window.moteProfileConversations'
  const { conversations, evidence: sample } = await read(`({ conversations: ${bridge}.conversations, evidence: ${bridge}.evidence })`)
  const [main, research, writing, sources, archive] = conversations
  const { originalProject, otherProject, sourcesReply, archiveReply } = sample.threads
  const element = selector => `[...document.querySelectorAll(${quote(selector)})].find(${visible})`
  const threads = '.mote-cooperation--threads'
  const list = element(threads + ' [aria-label="对话列表"]')
  const choiceSelector = '[data-mote-conversation-choice]'
  const row = item => element(threads + ' ' + choiceSelector + ':has([data-mote-member="' + item.sessionId + '"])')
  const rowCard = item => `(${row(item)})?.closest("[data-focus-card-key]")`
  const disclosure = item => `(${rowCard(item)})?.querySelector(".focus-creation-disclosure")`
  const crossGroup = `(${rowCard(research)})?.querySelector(".focus-creation-references button")`
  const pane = element(threads + ' [data-mote-conversation-pane]')
  const back = element(threads + ' [data-mote-reader-back]')
  const search = element(threads + ' input[aria-label="查找空间成员"]')
  const mainEditor = element('.mote-composer-surface [contenteditable="true"][aria-label="Message Agent"]')
  const switcher = element('[data-mote-conversation-switcher] button[aria-label="切换对话"]')
  const shell = 'document.querySelector(".mote-space-frame__header")'
  const go = async page => {
    await click(button(page, shell))
    await until(`document.querySelector('[data-mote-page="${page.toLowerCase()}"]')`)
  }
  const size = async (theme, width, height) => {
    win.setContentSize(width, height)
    await read(`window.moteInit.theme(${quote(theme)})`)
    await until(`innerWidth===${width} && innerHeight===${height} && window.moteInit.facts().theme===${quote(theme)}`)
    await pause(100)
  }
  const writeSearch = async text => {
    await click(search)
    await read(`(${search}).select()`)
    if (text) await input('Input.insertText', { text })
    else await input('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    await until(`(${search}).value===${quote(text)}`)
  }
  const headings = () => read(`[...(${list}).querySelectorAll('h3')].map(e=>e.textContent.trim())`)
  const rowIds = () => read(`[...(${list}).querySelectorAll(${quote(choiceSelector)})].map(e=>e.querySelector('[data-mote-member]').dataset.moteMember)`)
  const exactRows = async (...items) => assert.deepEqual((await rowIds()).sort(), items.map(item => item.sessionId).sort())
  const originalIdentity = facts => facts.controls.map(control => [control.hostId, control.agentSessionId, control.run.runId]).sort()
  const topology = facts => conversations.map(item => {
    const tab = facts.tabs[item.tabId]
    return [item.tabId, tab?.space, tab?.layout, tab?.regions[item.regionId]?.sessionId]
  })
  const facts = () => read(bridge + '.facts()')
  const drafts = state => ({ agentDrafts: state.agentDrafts, drafts: state.drafts })
  const selectReader = async (item, reply, opener = row(item)) => {
    await click(opener)
    await until(`(${pane})?.innerText.includes(${quote(reply)}) && document.activeElement===${back}`)
    assert.equal(await read(`(${pane}).querySelector('header strong').textContent`), item.title)
  }
  const returnToRow = async (item, opener = row(item)) => {
    await key('Enter', 0)
    await until(`! (${pane}) && document.activeElement===${opener}`)
    assert.equal(await read(`(${row(item)}).getAttribute('aria-current')`), 'page')
  }
  const view = async name => {
    const geometry = await read(`(()=>{
      const list=${list}, box=list.getBoundingClientRect()
      return { width:list.clientWidth, scrollWidth:list.scrollWidth, scrollTop:list.scrollTop, viewport:innerWidth,
        left:box.left, right:box.right, groups:[...list.querySelectorAll('h3')].map(e=>e.innerText.trim()) }
    })()`)
    assert.ok(geometry.scrollWidth <= geometry.width + 1 && geometry.left >= 0 && geometry.right <= geometry.viewport + 1,
      'The directory stays within the actual window: ' + quote(geometry))
    result.threadViews ??= {}
    result.threadViews[name] = { ...geometry, rowIds: await rowIds() }
    await capture(name)
  }

  if (phase === 'restore') {
    result.step = 'Recover the private original Tab, Group, Region and input before revisiting Threads'
    const seed = JSON.parse(await readFile(join(evidence, 'seed.json'), 'utf8'))
    const atEntry = await read(bridge + '.inputAtEntry')
    assert.deepEqual(topology(atEntry), topology(seed.original))
    assert.deepEqual(atEntry.layouts, seed.original.layouts)
    assert.deepEqual(atEntry.selection, seed.original.selection)
    assert.deepEqual(drafts(atEntry), seed.persistedInputs)
    assert.deepEqual((await facts()).fixtureWrites, [])
    assert.deepEqual(originalIdentity(await facts()), originalIdentity(seed.original))
    await go('Discussion')
    await until(`(${mainEditor})?.textContent.includes(${quote(sample.draft)})`)
    await go('Threads')
    await until(row(sources))
    await exactRows(research, writing, sources, archive)
    await until(`(${row(research)}).innerText.includes(${quote(originalProject)})`)
    await selectReader(research, sample.reply)
    await capture('threads-original-reader-after-restart-dark-wide')
    await returnToRow(research)
    result.restored = { inputAtEntry: atEntry, ...await facts(), persistedInputs: await read(bridge + '.persistedDrafts()'), priorPid: seed.pid }
    return
  }

  result.step = 'Open the original directory without a matching promotion'
  await read(bridge + '.populate()')
  await go('Discussion')
  await until(mainEditor)
  await click(mainEditor)
  await input('Input.insertText', { text: sample.draft })
  await until(`(${mainEditor}).textContent.includes(${quote(sample.draft)})`)
  const initial = await facts()
  assert.equal(originalIdentity(initial).length, conversations.length)
  await go('Threads')
  await until(row(sources))
  await exactRows(research, writing, sources, archive)
  assert.deepEqual(await headings(), [], 'An ungrouped directory needs no group headings')
  assert.equal(await read(`(${row(archive)}).innerText.includes(${quote(otherProject)})`), false,
    'A receipt addressed to another Mote does not attribute a promotion here')
  await size('light', 1180, 820)
  await view('threads-without-promotion-light-wide')
  const category = name => element('[data-thread-category="' + name + '"]')
  assert.deepEqual(await read(`[...document.querySelectorAll('.mote-thread-directory [data-thread-category]')].filter(${visible}).map(e=>e.dataset.threadCategory)`),
    ['members', 'group', 'handson', 'external-group', 'external-direct', 'work'])
  await click(category('group'))
  await until(element('.mote-threads-panel[data-thread-view="group"]'))
  await click(category('members'))
  await until(row(research))

  result.step = 'Read observed promotion provenance, cross-group relation and original hierarchy'
  await read(bridge + '.observePromotion()')
  await until(`(${row(research)})?.innerText.includes(${quote('原项目 ' + originalProject)})`)
  await until(`${bridge}.spatialOwnerReads() > 0 && (${row(research)}).closest('.mote-conversation-browser__group')`)
  result.spatialOwnerReads = await read(bridge + '.spatialOwnerReads()')
  await exactRows(research, writing, sources, archive)
  assert.deepEqual((await headings()).map(text => text.match(/^(晋升接手|其他会话)\s*(\d+)/u)?.slice(1)), [
    ['晋升接手', '1'], ['其他会话', '3']
  ], 'The declared group counts reflect original members')
  const groupOf = item => read(`(${row(item)}).closest('.mote-conversation-browser__group')?.querySelector('h3')?.textContent`)
  assert.match(await groupOf(research), /^晋升接手/u)
  for (const item of [writing, sources, archive]) assert.match(await groupOf(item), /^其他会话/u)
  assert.equal(await read(`(${rowCard(sources)}).getAttribute('data-focus-creation-depth')`), '1')
  assert.equal(await read(`(${rowCard(writing)}).getAttribute('data-focus-creation-depth')`), null)
  assert.match(await read(`(${crossGroup})?.title`), /打开 Writing/)
  assert.doesNotMatch(await read(`(${row(research)}).innerText`), /晋升接手/)
  await view('threads-grouped-light-wide')
  await size('dark', 1180, 820)
  await view('threads-grouped-dark-wide')
  await size('light', 420, 740)
  await view('threads-grouped-light-narrow')
  await size('dark', 420, 740)
  await view('threads-grouped-dark-narrow')
  await selectReader(writing, sample.writingReply, crossGroup)
  await returnToRow(writing, crossGroup)

  result.step = 'Collapse with a distinct control and filter a hidden child'
  await selectReader(writing, sample.writingReply)
  await returnToRow(writing)
  await key('Tab', 0)
  await until(`document.activeElement===${disclosure(writing)}`)
  await key('Space', 0)
  await until(`(${disclosure(writing)})?.getAttribute('aria-expanded')==='false' && ! (${row(sources)}) && ! (${pane})`)
  assert.equal(await read(`(${disclosure(writing)}).matches(':focus-visible')`), true)
  await exactRows(research, writing, archive)
  await view('threads-collapsed-dark-narrow')
  await writeSearch('Index original citations')
  await until(row(sources))
  await exactRows(sources)
  await selectReader(sources, sourcesReply)
  await capture('threads-search-child-reader-dark-narrow')
  await returnToRow(sources)
  await writeSearch('')
  await until(`(${disclosure(writing)})?.getAttribute('aria-expanded')==='false' && ! (${row(sources)})`)
  await exactRows(research, writing, archive)

  result.step = 'Find the original project and return from the exact promoted reader'
  await writeSearch(originalProject)
  await until(`(${row(research)}) && ! (${row(writing)})`)
  await exactRows(research)
  await view('threads-search-original-project-dark-narrow')
  await selectReader(research, sample.reply)
  await capture('threads-promoted-reader-dark-narrow')
  await returnToRow(research)
  assert.equal(await read(`(${search}).value`), originalProject)
  await writeSearch('')
  await until(disclosure(writing))
  await click(disclosure(writing))
  await until(`(${disclosure(writing)})?.getAttribute('aria-expanded')==='true' && ${row(sources)}`)
  await size('dark', 332, 380)
  await read(`(${row(archive)}).scrollIntoView({ block: 'end' })`)
  const originalScroll = await read(`(${list}).scrollTop`)
  assert.ok(originalScroll > 0, 'The short directory actually scrolled to an original member')
  await selectReader(archive, archiveReply)
  await returnToRow(archive)
  assert.equal(await read(`(${list}).scrollTop`), originalScroll, 'Return restores the original reading scroll')
  await exactRows(research, writing, sources, archive)
  const readingFit = await read(`(()=>{
    const trigger = ${button('打开主对话', list)}, range = document.createRange()
    range.selectNodeContents(trigger)
    const box = ${list}.getBoundingClientRect(), last = (${row(archive)}).getBoundingClientRect()
    const launcher = ${element('.pmo-teams-topic-compact-launcher__surface')}
    const boundary = Math.min(box.bottom, launcher.getBoundingClientRect().top)
    return { mainActionLines: new Set([...range.getClientRects()].map(rect => rect.top)).size, focusClearance: boundary - last.bottom }
  })()`)
  await view('threads-returned-to-original-row-dark-narrow-short')
  assert.equal(readingFit.mainActionLines, 1, 'The main conversation action stays on a single line')
  assert.ok(readingFit.focusClearance > 0, 'The last row clears the compact launcher when restoring keyboard focus')
  await size('dark', 420, 740)

  result.step = 'Open the original workface without resetting the Session or durable input'
  await selectReader(research, sample.reply)
  await click(button('在工作区打开', `(${pane})`))
  await until(`${bridge}.facts().selection?.tabId===${quote(research.tabId)} &&
    ${bridge}.facts().selection?.regionId===${quote(research.regionId)}`)
  await click(switcher)
  await until(element('[data-mote-switcher-dialog][data-positioned] [data-mote-main-entry]'))
  await click(element('[data-mote-switcher-dialog][data-positioned] [data-mote-main-entry]'))
  await go('Discussion')
  await until(`(${mainEditor})?.textContent.includes(${quote(sample.draft)})`)
  await read(bridge + '.flush()')
  result.original = await facts()
  result.persistedInputs = await read(bridge + '.persistedDrafts()')
  assert.deepEqual(result.persistedInputs, drafts(result.original))
  assert.ok(Object.values(result.persistedInputs.drafts).some(value => value.prompt === sample.draft))
  assert.deepEqual(originalIdentity(result.original), originalIdentity(initial))
  assert.deepEqual(topology(result.original), topology(initial))
}
