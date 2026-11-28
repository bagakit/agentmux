const assert = require('node:assert/strict')

module.exports = async ({ window, read, until, settle, frame, keyboardActivate, keyboardEscape }) => {
  window.webContents.debugger.attach()
  const find = '.reading-find__field input', list = '.conversation-history-find__hit'
  await until(() => document.querySelector('[data-native-record-id="final-reply"] .log-turn__body'))
  await read(() => { window.originalFindOpener = document.querySelector('.reading-find__content'); window.originalFindOpener.focus({ preventScroll: true }) })
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers: ['meta'] })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F', modifiers: ['meta'] })
  await until(() => document.activeElement?.matches('.reading-find__field input'))
  await window.webContents.insertText(' 构建失败 ')
  await until(() => document.querySelector('.conversation-history-find__start'))
  assert.equal(await read(() => window.readingDensityPreview.searchCalls.length), 0)
  assert.equal(await read(() => document.querySelector('.reading-find__count').textContent), '0 / 0')
  await keyboardActivate('.conversation-history-find__start')
  await until(() => document.querySelectorAll('.conversation-history-find__hit').length === 2)
  for (const [width, appearance] of [[900, 'dark'], [332, 'light']]) {
    window.setContentSize(width, 648)
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: width === 332 ? 'reduce' : 'no-preference' }] })
    await read(`window.readingDensityPreview.appearance('${appearance}')`)
    await settle()
    assert.ok(await read(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('textarea').getBoundingClientRect().height > 0))
    await frame('history-find-' + width + '.png')
  }
  const ids = await read(() => [...document.querySelectorAll('.conversation-history-find__hit')].map(button => button.title))
  assert.deepEqual(await read(() => [...document.querySelectorAll('.conversation-history-find__meta code')].map(code => code.textContent)), ids)
  const originalHighlights = await read(() => [...CSS.highlights.keys()])
  for (const id of ids) {
    const before = await read(() => document.querySelector('.activity-feed').scrollTop)
    await keyboardActivate(list + '[title="' + id + '"]')
    await until(`Boolean(document.querySelector('[role="dialog"] [data-native-record-id="${id}"] [data-message-located]'))`)
    await settle()
    await frame(id === ids[0] ? 'history-find-original.png' : 'history-find-original-wide.png')
    const hit = await read(() => {
      const dialog = document.querySelector('.recall-original-record')
      const viewport = dialog.querySelector('.activity-feed').getBoundingClientRect()
      const ruler = dialog.querySelector('.activity-ruler')?.getBoundingClientRect()
      const ranges = [...CSS.highlights.values()].flatMap(group => [...group])
        .filter(range => dialog.contains(range.startContainer))
      return ranges.map(range => {
        const rect = range.getBoundingClientRect()
        const middle = (rect.top + rect.bottom) / 2
        const top = Math.max(viewport.top, ruler?.bottom ?? 0)
        const inset = (viewport.bottom - top) / 5
        return { text: range.toString(), id: range.startContainer.parentElement.closest('[data-native-record-id]')?.dataset.nativeRecordId,
          visible: rect.width > 0 && rect.height > 0 && middle >= top + inset && middle <= viewport.bottom - inset &&
            rect.bottom <= viewport.bottom && dialog.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)) }
      })
    })
    assert.deepEqual(hit, [{ text: ' 构建失败 ', id, visible: true }], 'Reveal the literal passage inside the selected original, below the ruler')
    await keyboardEscape()
    await until(`!document.querySelector('.recall-original-record') && document.activeElement?.title === ${JSON.stringify(id)}`)
    assert.equal(await read(() => document.querySelector('.activity-feed').scrollTop), before)
    assert.deepEqual(await read(() => [...CSS.highlights.keys()]), originalHighlights)
    if (id === ids[0]) {
      window.setContentSize(900, 648)
      await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
      await read("window.readingDensityPreview.appearance('dark')")
      await settle()
    }
  }
  await keyboardEscape()
  await until(() => !document.querySelector('.reading-find__tools') && document.activeElement === window.originalFindOpener)
  assert.equal(await read(() => document.querySelector('textarea').value === window.readingDensityPreview.data.expected.draft), true)
  assert.equal(await read(() => window.readingDensityPreview.searchCalls.length), 1)
  window.setContentSize(332, 648)
  await read("window.readingDensityPreview.appearance('light')")
  await settle()
  await keyboardActivate('.reading-find__trigger')
  await read(() => document.querySelector('.reading-find__field input').select())
  await window.webContents.insertText('保留')
  const reads = await read(() => window.readingDensityPreview.reads.length)
  await keyboardActivate('.conversation-history-find__start')
  await until(() => document.querySelectorAll('.conversation-history-find__hit').length >= 7)
  const answer = await read(() => {
    const excerpt = document.querySelector('.conversation-history-find__hit[title="original-answers"] .conversation-history-find__excerpt')
    excerpt?.scrollIntoView({ block: 'nearest' })
    return { text: excerpt?.textContent, marked: excerpt?.querySelector('mark')?.textContent,
      reads: window.readingDensityPreview.reads.length, calls: window.readingDensityPreview.searchCalls.length }
  })
  assert.deepEqual(answer, { text: '继续当前分支\n\n保留原配置', marked: '保留', reads, calls: 2 })
  assert.ok(await read(() => {
    const list = document.querySelector('.conversation-history-find__body')
    const feed = document.querySelector('.activity-feed'), draft = document.querySelector('textarea')
    const box = draft.getBoundingClientRect()
    const more = document.querySelector('.conversation-history-find__header button'), range = document.createRange()
    range.selectNodeContents(more)
    const ink = range.getBoundingClientRect(), button = more.getBoundingClientRect()
    return range.getClientRects().length === 1 && ink.left >= button.left && ink.right <= button.right && button.right <= innerWidth &&
      list.scrollHeight > list.clientHeight && feed.clientHeight > 150 && document.elementFromPoint(box.left + 25, box.top + 10) === draft
  }))
  await frame('history-find-many.png')
  window.webContents.debugger.detach()
  return { ids, query: ' 构建失败 ', exactQueryCalls: 1, draftPreserved: true, denseListScrolls: true, answer }
}
