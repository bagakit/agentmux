const assert = require('node:assert/strict')

// Measure real text fragments. With ellipsis Chromium may produce more than one
// fragment on the same line, so count distinct vertical positions.
function measureTitles() {
  return [...document.querySelectorAll('.global-focus-main [data-focus-presentation-session^="title-"]')].map(slot => {
    const pending = slot.dataset.focusCardBody === 'pending'
    const title = slot.querySelector(pending ? '.focus-context__pending-heading > strong' : '.focus-context__identity strong')
    const text = document.createRange()
    text.selectNodeContents(title)
    const box = slot.getBoundingClientRect()
    const bottom = title.getBoundingClientRect().bottom
    const lines = new Set([...text.getClientRects()].filter(rect => rect.top < bottom).map(rect => Math.round(rect.top)))
    return {
      id: slot.dataset.focusPresentationSession, phase: slot.dataset.focusCardBody, name: title.textContent,
      width: box.width, top: box.top, lines: lines.size, clipped: title.scrollWidth > title.clientWidth,
      overflow: getComputedStyle(title).textOverflow, bodyTop: pending ? null : slot.querySelector('.focus-context__detail').getBoundingClientRect().top
    }
  })
}

exports.verifyTitleLayout = async function ({ win, read, until, stable, shot, row, key, result }) {
  win.setContentSize(960, 620)
  const { titles, question } = await read("window.cardInteractionScene.theme('dark'); window.cardInteractionScene.titleLayout()")
  const measure = () => read('(' + measureTitles.toString() + ')()')
  await until('both visible task cards and untouched offscreen slots', async () => {
    const cards = await measure()
    return cards.some(card => card.phase === 'mounted') && cards.some(card => card.phase === 'pending')
  })
  await stable()
  const cards = await measure()
  const peers = cards.slice(0, 3)
  const pending = titles.map(name => cards.find(card => card.phase === 'pending' && card.name === name))
  assert.equal(peers.length, 3)
  assert.deepEqual(peers.map(card => card.name), titles)
  assert.ok(pending.every(Boolean), 'Three offscreen lightweight title variants')
  assert.ok(peers.every(card => card.phase === 'mounted' && card.top === peers[0].top), 'Mixed names share the first rendered row')
  result.titleLayout = { peers, pending }
  await shot('focus-card-titles-narrow.png', 'Mixed task names and summaries in the same row')

  await read(`document.querySelector(${JSON.stringify(row(peers[0].id))}).focus()`)
  await key('ArrowDown')
  await until('keyboard preview for the exact long name', () => read(`document.querySelector('.focus-context-hover .agent-information-reader__name strong')?.textContent === ${JSON.stringify(titles[0])}`))
  result.titleLayout.reader = await read(`(() => { const title = document.querySelector('.focus-context-hover .agent-information-reader__name strong'); return { name: title.innerText, height: title.clientHeight, contentHeight: title.scrollHeight } })()`)
  assert.ok(result.titleLayout.reader.contentHeight <= result.titleLayout.reader.height + 1, 'Complete preview name fits the reader')
  await shot('focus-card-titles-reader.png', 'Keyboard preview shows the complete original name')
  await key('Escape')

  win.setContentSize(1200, 620)
  await read("window.cardInteractionScene.theme('light'); window.cardInteractionScene.titleLayout(3)")
  await until('wide row', async () => { const all = await measure(); return all.length === 3 && all.every(card => card.width > 260) })
  await stable()
  const wide = await measure()
  await shot('focus-card-titles-wide.png', 'Wide cards retain the same title and summary baseline')
  result.titleLayout.wide = wide

  // A small population puts Attention and the three peers on the same track.
  // One configured reply line leaves the original narrow-card request exception observable.
  win.setContentSize(840, 620)
  await read("window.cardInteractionScene.theme('dark'); window.cardInteractionScene.titleLayout(3, 1)")
  const requestGeometry = () => read(`(() => { const button = document.querySelector(${JSON.stringify(row('permission'))}), detail = button.querySelector('.focus-context__detail'), style = getComputedStyle(detail); return {
    width: button.parentElement.getBoundingClientRect().width, text: detail.innerText, height: detail.getBoundingClientRect().height,
    lineHeight: parseFloat(style.lineHeight), replyLines: style.getPropertyValue('--focus-reply-lines').trim()
  } })()`)
  await until('narrow request with one configured reply line', async () => { const request = await requestGeometry(); return request.width <= 260 && request.replyLines === '1' })
  const request = await requestGeometry()
  result.titleLayout.request = request
  assert.equal(request.text, question)
  assert.ok(request.height > request.lineHeight * 1.8, 'The original narrow request can still occupy two visible lines')
  await shot('focus-card-titles-request.png', 'Original pending question has room below its single-line name')

  assert.ok([...peers, ...pending].every(card => card.width > 0 && card.width <= 260), 'Both card phases exercise the narrow container')
  for (const card of [...peers, ...pending, ...wide]) {
    assert.equal(card.lines, 1, `Single visible title line: ${card.phase} ${card.id}`)
    assert.equal(card.overflow, 'ellipsis')
    if (card.name === titles[1]) assert.equal(card.clipped, false, 'Short names fit in full')
    else if (card.width <= 260) assert.equal(card.clipped, true, 'Long names reach the ellipsis in narrow cards')
  }
  for (const group of [peers, wide]) {
    assert.ok(group.every(card => Math.abs(card.bodyTop - group[0].bodyTop) <= 1), 'Same-row summaries start on the same baseline')
  }
}
