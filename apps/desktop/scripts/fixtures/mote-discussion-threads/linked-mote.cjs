const assert = require('node:assert/strict')

module.exports = async ({ win, panel, read, until, click, type, capture, theme }) => {
  const linked = panel + '.querySelector(".linked-mote-row")'
  const face = linked + '?.querySelector(".linked-mote-avatar")'
  await until('Boolean(window.moteLinkedRemoteCapture)', 'Original remote fixture is ready')
  const originalFacts = await read('window.moteDiscussionCapture.facts()')
  assert.ok(originalFacts.drafts['mote-primary']?.trim(), 'The original open Mote has a nonempty unsent draft')
  const linkedHint = 'document.getElementById(' + face + '?.getAttribute("aria-describedby") || "")'
  const assertOriginalState = async () => {
    const current = await read('window.moteDiscussionCapture.facts()')
    assert.deepEqual(current.drafts, originalFacts.drafts, 'Disconnection and reconnect keep the original unsent drafts')
    assert.deepEqual(current.identities, originalFacts.identities, 'Disconnection and reconnect keep the original Session bindings')
    assert.deepEqual(current.writes, originalFacts.writes, 'Reading the original Mote does not submit the draft')
  }

  await click('js:' + panel + '.querySelector(' + JSON.stringify('[aria-label="链接其他设备上的 Mote"]') + ')')
  await until('document.querySelector(".linked-mote-dialog")?.checkVisibility()', 'Link dialog opens through the real rail')
  await capture('linked-mote-add-dialog', 'document.querySelector(".linked-mote-dialog")')
  await type('.linked-mote-dialog input', await read('window.moteLinkedRemoteCapture.url'))
  await until('document.querySelector(".linked-mote-dialog select")?.value === "studio-base"', 'The Runtime selects the confirmed Base')
  await click('.linked-mote-dialog [type=submit]')
  await until(face + '?.querySelector("img")?.naturalWidth === 256', 'Original configured remote avatar is visible')
  const point = await read('(() => { const r = ' + face + '.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()')
  win.webContents.sendInputEvent({ type: 'mouseMove', ...point })
  await until(linkedHint + '?.checkVisibility() && ' + linkedHint + '.textContent.includes("Base · Studio Base")', 'Hover shows the verified Base and source')
  await capture('linked-mote-base-hover')
  win.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 })
  await until('!(' + linkedHint + ')', 'Leaving the avatar closes the Base hint')
  await read('window.moteLinkedRemoteCapture.baseState("disconnected")')
  await until(face + '?.dataset.baseConnection === "disconnected"', 'Confirmed disconnection changes the exact row')
  assert.match(await read('getComputedStyle(' + face + '.querySelector(".linked-mote-avatar__face")).filter'), /grayscale\(1\)/)
  win.setContentSize(720, 700)
  await theme(true)
  win.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 })
  await until('!(' + linkedHint + ')', 'Offline label is readable independently of its Base hint')
  assert.ok(await read(linked + '.innerText.includes("设备离线")'))
  await assertOriginalState()
  await capture('linked-mote-offline-narrow')
  await read('window.moteLinkedRemoteCapture.baseState("connected")')
  await click('js:' + linked + '.querySelector("button")')
  await until(linked + '?.innerText.includes("还没有主对话")', 'An empty original Main keeps the exact rail and existing conversation')
  await assertOriginalState()
  await capture('linked-mote-empty-main')
  assert.deepEqual(await read('window.moteLinkedRemoteCapture.calls.filter(method=>method==="linkedMote")'), ['linkedMote', 'linkedMote'])
  const select = selector => 'js:' + panel + '.querySelector(' + JSON.stringify(selector) + ')'
  const named = label => 'js:[...' + panel + '.querySelectorAll("button")].find(button => button.textContent.trim()===' + JSON.stringify(label) + ')'
  win.setContentSize(1180, 850)
  await until(panel + '.querySelector("button[aria-label=跨设备协作]")?.checkVisibility()', 'The real rail includes the established Group')
  await click(select('button[aria-label=跨设备协作]'))
  await click(named('群资料'))
  await click(select('.mote-group-settings__invite summary'))
  const peer = panel + '.querySelector(".mote-group-settings__invite-option:has(.linked-mote-avatar)")'
  await click('js:' + peer + '.querySelector("input")')
  await until(peer + '?.querySelector(".selection-field")', 'The authorizing Base requires a choice among its two exact routes')
  await theme(false)
  await click('js:' + peer + '.querySelector(".selection-field")')
  await until('document.querySelector(".selection-field__option[data-value=工作室中继]")?.checkVisibility()', 'Exact saved routes appear in the actual anchored picker')
  await capture('linked-group-route-choice-dark')
  await click('.selection-field__option[data-value=工作室中继]')
  await click(named('邀请成员'))
  const invited = panel + '.querySelector(".mote-group-settings__member:has(.linked-mote-avatar)")'
  await until(invited + '?.querySelector("img")?.naturalWidth===256', 'The original roster shows the configured peer face')
  await read('window.moteLinkedRemoteCapture.baseState("disconnected")')
  await until(invited + '?.querySelector(".linked-mote-avatar")?.dataset.baseConnection==="disconnected" && ' + invited + '.innerText.includes("设备离线")', 'The roster retains and names the exact offline member')
  win.setContentSize(720, 700)
  await theme(true)
  await capture('linked-group-offline-member-narrow')
  await read('window.moteLinkedRemoteCapture.baseState("connected")')
  await click('js:' + invited + '.querySelector("button")')
  await until(`(() => {
    const thread = ${panel}.querySelector('.mote-group__original-thread');
    if (!thread) return false;
    const message = [...thread.querySelectorAll('.log-turn__body')].find(item => item.innerText.includes('引用和原操作身份已经整理好'));
    if (!message) return false;
    const reading = thread.querySelector('.mote-session-conversation__scroll').getBoundingClientRect();
    const record = message.getBoundingClientRect();
    return record.top >= reading.top && record.bottom <= reading.bottom && record.bottom <= window.innerHeight;
  })()`, 'The member’s original record is fully visible in the actual reading viewport')
  await capture('linked-group-original-thread-narrow')
  assert.ok(await read('window.moteLinkedRemoteCapture.groupCalls.some(call=>call.method==="conversation.read"&&call.input.runtimeId==="studio-runtime")'))
}
