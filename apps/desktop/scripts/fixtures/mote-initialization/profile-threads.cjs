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
  const checkSplit = async (item, reply) => {
    await until(`(${pane})?.innerText.includes(${quote(reply)}) && ${list}`)
    assert.equal(await read(`(${row(item)}).getAttribute('aria-current')`), 'page')
    assert.equal(await read(`(${pane}).querySelector('header strong').textContent`), item.title)
    assert.equal(await read(`Boolean(${back})`), false)
    const area = await read(`(()=>{
      const a=(${list}).getBoundingClientRect(), b=(${pane}).getBoundingClientRect()
      const panel = (${list}).closest('.mote-threads-panel'), selected = ${row(item)}
      const category = panel.querySelector('.mote-thread-directory [aria-current="page"]')
      const filled = node => !['transparent','rgba(0, 0, 0, 0)'].includes(getComputedStyle(node).backgroundColor)
      return { listRight:a.right, left:b.left, right:b.right, viewport:innerWidth, width:b.width,
        heights:[a.height,b.height], panelHeight:panel.clientHeight, selected:filled(selected)||filled(selected.parentElement),
        category:!category.getClientRects().length || filled(category),
        panes:[...document.querySelectorAll('${threads} [data-mote-conversation-pane]')].filter(${visible}).length }
    })()`)
    assert.ok(area.listRight <= area.left + 1 && area.width >= 320 && area.right <= area.viewport + 1 && area.panes === 1,
      'The selected reader occupies the right column: ' + quote(area))
    assert.ok(area.heights.every(height => height >= area.panelHeight - 4), 'Both columns fill the usable height: ' + quote(area))
    assert.ok(area.selected && area.category, 'Selected category and conversation have visible fills: ' + quote(area))
  }
  const selectSplit = async (item, reply, opener = row(item)) => {
    const before = await facts()
    await click(opener)
    await checkSplit(item, reply)
    assert.deepEqual((await facts()).selection, before.selection)
  }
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
      const rows = [...list.querySelectorAll(${quote(choiceSelector)})].map(row => {
        const avatar = row.querySelector('.focus-context__avatar').getBoundingClientRect()
        const title = row.querySelector('.focus-task-list__title').getBoundingClientRect()
        const project = row.querySelector('.mote-internal-threads__provenance')
        const range = document.createRange()
        if (project) range.selectNodeContents(project)
        return { gap:title.left - avatar.right, width:title.width,
          projectOffset:project ? range.getBoundingClientRect().left - title.left : null }
      })
      return { rows, width:list.clientWidth, scrollWidth:list.scrollWidth, scrollTop:list.scrollTop, viewport:innerWidth,
        left:box.left, right:box.right, groups:[...list.querySelectorAll('h3')].map(e=>e.innerText.trim()) }
    })()`)
    assert.ok(geometry.scrollWidth <= geometry.width + 1 && geometry.left >= 0 && geometry.right <= geometry.viewport + 1,
      'The directory stays within the actual window: ' + quote(geometry))
    assert.ok(geometry.rows.length > 0 && geometry.rows.every(row => row.width > 0 && row.gap >= 0 && row.gap <= 12),
      'Every visible title follows its avatar without a level or reserved gap: ' + quote(geometry))
    assert.ok(geometry.rows.every(row => row.projectOffset === null || Math.abs(row.projectOffset) <= 2),
      'Promotion provenance is aligned with the title: ' + quote(geometry))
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
    await size('dark', 1180, 820)
    await selectSplit(research, sample.reply)
    await capture('threads-original-reader-after-restart-dark-wide')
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
    ['members', 'promotion', 'rotation', 'initiated', 'group', 'handson', 'external-group', 'external-direct', 'work'])
  assert.deepEqual(await read(`[...document.querySelectorAll('.mote-thread-directory__label > span')].filter(${visible}).map(e=>e.textContent)`),
    ['自我', '外部交互', '记录'])
  assert.deepEqual(await read(`[...document.querySelectorAll('[data-thread-directory-group="self"] button > span')].filter(${visible}).map(e=>e.textContent)`),
    ['全部成员', '晋升', '轮转', '自行发起', '参与 Club', 'Hands-on'])
  assert.equal(await read(`Boolean(${pane})`), false)
  await click(category('group'))
  await until(element('.mote-threads-panel[data-thread-view="group"]'))
  const club = element('[data-mote-conversation-choice="original-club"]')
  const clubReader = element('[data-mote-conversation-pane="original-club"]')
  await until(club)
  await click(club)
  await until(`(${clubReader})?.innerText.includes(${quote(archiveReply)}) && ${club}`)
  assert.ok(await read(`(${clubReader}).getBoundingClientRect().left >= (${club}).getBoundingClientRect().right`))
  await capture('threads-club-light-wide')
  await click(category('handson'))
  await until(`(${element('.mote-handson-threads__empty')})?.innerText.includes('还没有项目会话')`)
  await capture('threads-hands-on-light-wide')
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
  result.step = 'Open each original source directly from the Self group'
  await click(category('promotion'))
  await until(row(research))
  await exactRows(research)
  await selectSplit(research, sample.reply)
  await view('threads-promotion-light-wide')
  await click(category('initiated'))
  await until(row(sources))
  await exactRows(writing, sources)
  await selectSplit(writing, sample.writingReply)
  await view('threads-initiated-light-wide')
  await click(category('rotation'))
  const period = element(choiceSelector + ':has([data-mote-period-reason="manual-takeover"])')
  const historical = element('[data-mote-history-reader]')
  await until(period)
  await click(period)
  await until(`(${historical})?.innerText.includes('消息边界')`)
  await capture('threads-rotation-light-wide')
  await click(button('打开原 Agent 对话', `(${historical})`))
  await until(`(${historical})?.innerText.includes(${quote(archiveReply)})`)
  await click(button('返回这段历史', `(${historical})`))
  await until(`(${historical})?.innerText.includes('消息边界')`)
  result.step = 'Read both external categories in place'
  for (const [id, generation, reply] of [['external-group', 'review-room', sample.writingReply], ['external-direct', 'review-direct', sourcesReply]]) {
    await click(category(id))
    const source = element(choiceSelector + ':has([data-mote-chat-generation="' + generation + '"])')
    await until(source)
    const selection = (await facts()).selection
    await click(source)
    const reader = element('.mote-private-source__pane [data-mote-conversation-pane]')
    await until(`(${reader})?.innerText.includes(${quote(reply)}) && ${source}`)
    assert.ok(await read(`(${reader}).getBoundingClientRect().left >= (${source}).getBoundingClientRect().right`))
    assert.deepEqual((await facts()).selection, selection)
    await capture('threads-' + id + '-light-wide')
  }
  await click(category('members'))
  await until(row(sources))
  await exactRows(research, writing, sources, archive)

  result.step = 'Keep the directory and original reader in the same workface across selection, search and resize'
  await selectSplit(research, sample.reply)
  await view('threads-reading-light-wide')
  await selectSplit(writing, sample.writingReply, crossGroup)
  await selectSplit(sources, sourcesReply)
  await read(`window.originalThreadPane=${pane};true`)
  await writeSearch(originalProject)
  await until(`(${row(research)}) && ! (${row(sources)})`)
  await exactRows(research)
  assert.equal(await read(`window.originalThreadPane===${pane}`), true)
  await writeSearch('')
  await until(row(sources))
  await size('dark', 1180, 820)
  await checkSplit(sources, sourcesReply)
  await view('threads-grouped-dark-wide')
  await size('dark', 720, 740)
  await checkSplit(sources, sourcesReply)
  await until(element('.mote-thread-directory__picker'))
  await view('threads-reading-dark-medium')
  await size('light', 420, 740)
  await until(back)
  assert.equal(await read(`window.originalThreadPane===${pane}`), true)
  await click(back)
  await until(`! (${pane}) && document.activeElement===${row(sources)}`)
  await view('threads-grouped-light-narrow')
  await click(element('.mote-thread-directory__picker'))
  await until(element('[role="option"][data-value="rotation"]'))
  assert.deepEqual(await read(`[...document.querySelectorAll('.mote-thread-directory__menu [role=option]')].filter(${visible}).map(e=>e.dataset.value)`),
    ['members', 'promotion', 'rotation', 'initiated', 'group', 'handson', 'external-group', 'external-direct', 'work'])
  await capture('threads-categories-light-narrow')
  await key('Escape')
  await until(`! (${element('[role="option"][data-value="rotation"]')})`)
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
  assert.equal(await read(`(${rowCard(sources)}).getAttribute('data-focus-creation-depth')`), null)
  await view('threads-filtered-child-dark-narrow')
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
  await size('dark', 332, 320)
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
  await click(element('.mote-thread-directory__picker'))
  const lastOption = element('[role="option"][data-value="work"]')
  await until(lastOption)
  await read(`(${lastOption}).scrollIntoView({block:'end'})`)
  await pause(160)
  assert.ok(await read(`(()=>{const el=${lastOption}, rect=el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2))})()`))
  await capture('threads-categories-end-dark-narrow-short')
  await key('Escape')
  await until(`! (${lastOption})`)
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
