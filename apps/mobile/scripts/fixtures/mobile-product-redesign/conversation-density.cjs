const assert = require('node:assert/strict')

/** Actual MobileApp/Surface/shared Composer; no fixture CSS or rewritten presentation DOM. */
module.exports = async ({ win, read, until, resize, tap, button, capture, result }) => {
  const posture = await read('mobileProductScene.prepareDensity()')
  await button('Focus', '.mobile-navigation')
  await button(await read('mobileProductScene.facts().menuAgentName'), '.mobile-focus-project')
  await until('mobileProductScene.facts().record.selectedSessionId === "session-mote"')
  await until('!!document.querySelector(".mobile-conversation .composer [contenteditable=true]")')
  await until('![...document.querySelectorAll(".mobile-main")].some(n => n.getAnimations().some(a => a.playState === "running"))')
  const readingIssue = await read('document.querySelector(".mobile-conversation__notice")?.textContent')
  assert.ok(!readingIssue, 'Actual original reading must exist: ' + readingIssue)
  const composer = '.mobile-conversation .composer', editor = composer + ' [contenteditable=true]'
  const strip = composer + ' .composer__tool-strip'
  const resetStrip = () => read(`document.querySelector('${strip}').scrollLeft = 0`)
  const short = '保留原草稿。', full = '第一行保留原始输入。\n第二行确认工具与正文能完整阅读。\n第三行继续核对。'
  const original = await read(`(()=>{window.originalCaptureEditor=document.querySelector(${JSON.stringify(editor)});const f=mobileProductScene.facts();return{sid:f.record.selectedSessionId,identity:f.record.presentation.identity,run:f.sessionIds.find(v=>v.sessionId===f.record.selectedSessionId)}})()`)
  const settle = () => read('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))')
  async function fill(text) {
    await tap(editor, 'Original shared editor')
    await read(`(()=>{const n=document.querySelector(${JSON.stringify(editor)}),r=document.createRange();r.selectNodeContents(n);const s=getSelection();s.removeAllRanges();s.addRange(r)})()`)
    win.webContents.insertText(text)
    await until(`document.querySelector(${JSON.stringify(editor)}).textContent===${JSON.stringify(text.replaceAll('\n', ''))}||document.querySelector(${JSON.stringify(editor)}).innerText===${JSON.stringify(text)}`)
    await settle()
  }
  async function mode(next) {
    for (let index = 0; index < 3; index++) {
      if (await read(`document.querySelector(${JSON.stringify(composer)}+' .composer-tools').dataset.mode===${JSON.stringify(next)}`)) return
      await resetStrip()
      await tap(composer + ' .composer-tool--mode', 'Change original Composer mode')
    }
    throw Error('Original Composer mode did not reach ' + next)
  }
  const geometry = () => read(`(() => {
    const c = document.querySelector('${composer}'), e = c.querySelector('[contenteditable=true]')
    const l = c.querySelector('.composer__tool-strip')
    const h = document.querySelector('.mobile-header .mobile-session-tool-slot:not([hidden]) .mobile-message-tools__trigger')
    const r = node => node.getBoundingClientRect().toJSON()
    const target = node => {
      const rect = r(node), { x, y, width, height } = rect
      return { label: node.getAttribute('aria-label') || node.title, rect,
        hit: node.contains(document.elementFromPoint(x + width / 2, y + height / 2)), disabled: node.disabled }
    }
    const range = document.createRange()
    range.selectNodeContents(e)
    return {
      width: innerWidth, height: innerHeight, phase: c.querySelector('.composer-tools').dataset.mode, composer: r(c),
      editor: r(e), font: getComputedStyle(e).fontSize, sameEditor: e === window.originalCaptureEditor, draft: e.textContent,
      textLeft: range.getClientRects()[0]?.left ?? r(e).left + parseFloat(getComputedStyle(e).paddingLeft),
      left: r(l), leftClient: l.clientWidth, leftScroll: l.scrollWidth,
      controls: [...l.querySelectorAll('button')].filter(n => n.getClientRects().length).map(target),
      actions: [...c.querySelectorAll('.composer-send')].map(target),
      shortcuts: [...document.querySelectorAll('.mobile-session-shortcuts button')].map(target),
      history: target(h), historyIcon: r(h.querySelector('svg')), documentWidth: document.documentElement.scrollWidth
    }
  })()`)
  const center = r => r.y + r.height / 2
  function check(g, phase) {
    assert.equal(g.phase, phase)
    assert.equal(g.font, '16px')
    assert.equal(g.sameEditor, true, 'Density changes retain the original Composer DOM')
    assert.ok(g.documentWidth <= g.width, 'Actual mobile document has no horizontal overflow')
    assert.equal(g.shortcuts.length, 2)
    const [back, more] = g.shortcuts.map(n => n.rect)
    assert.ok(back.right <= g.editor.left && g.editor.right <= more.left, 'Editor clears both shortcut targets')
    assert.ok(g.textLeft >= g.editor.left && g.textLeft - back.width <= 18, 'Editor keeps a compact inset after the back shortcut')
    const [interrupt, options, send] = g.actions
    assert.deepEqual(g.actions.map(n => n.label), ['Interrupt the current turn', ...(g.draft ? ['Send options', 'Send'] : [])])
    for (const { label, rect } of [...g.controls, ...g.actions, ...g.shortcuts, g.history]) {
      assert.ok(rect.width >= 44 && rect.height >= 44, '44px target: ' + label)
    }
    for (const { label, rect, hit, disabled } of [...g.actions, ...g.shortcuts, g.history]) {
      assert.ok(hit && !disabled && rect.left >= 0 && rect.right <= g.width && rect.top >= 0 && rect.bottom <= g.height, 'Available target: ' + label)
    }
    const labels = g.controls.map(n => n.label)
    const modeLabels = { collapsed: 'Show the message tool row', current: 'Grow the input box for long text', expanded: 'Collapse the composer to one line' }
    for (const label of [modeLabels[phase], 'Choose a command', 'Reference files for the Agent to read', posture.label]) {
      assert.ok(labels.includes(label), 'Tool on original strip: ' + label)
    }
    for (const { label, rect, hit } of g.controls) {
      assert.ok(Math.abs(center(rect) - center(g.left)) <= 1, 'Tools share one row: ' + label)
      if (phase === 'collapsed' || g.leftScroll <= g.leftClient) {
        assert.ok(hit && rect.left >= g.left.left && rect.right <= g.left.right, 'Tool reachable: ' + label)
      }
    }
    if (send) {
      assert.ok(interrupt.rect.right <= options.rect.left && options.rect.right <= send.rect.left)
      assert.ok(g.actions.every(n => Math.abs(center(n.rect) - center(send.rect)) <= 1))
      if (g.width === 390 && phase === 'collapsed') {
        assert.ok(g.editor.bottom <= send.rect.top && g.left.right <= interrupt.rect.left &&
          Math.abs(center(g.left) - center(send.rect)) <= 1 && g.composer.height <= 100,
        'The original compact tools and delivery group share one unobstructed row')
      } else assert.ok(g.editor.bottom <= send.rect.top && send.rect.bottom <= g.left.top, 'Delivery gets a separate row between editor and tools')
    } else assert.ok(g.left.right <= interrupt.rect.left && Math.abs(center(interrupt.rect) - center(g.left)) <= 1)
    assert.ok(g.history.rect.bottom <= 52 && Math.abs(center(g.historyIcon) - center(g.history.rect)) <= 1, 'History is centered in the header')
    if (phase === 'expanded') assert.ok(g.editor.height >= 200)
    else {
      assert.equal(g.editor.height, 44, 'Short draft fills one touch row')
      assert.ok(g.composer.height <= (send ? 3 : 2) * 44 + 16, 'Only the required action rows and compact gaps')
    }
  }
  result.density = { original, cases: [], bodyCases: [] }
  for (const width of [320, 390]) for (const appearance of ['dark', 'light']) {
    await resize(width, 760)
    await read(`mobileProductScene.setAppearance(${JSON.stringify(appearance)})`)
    for (const [phase, text] of [['collapsed', ''], ['collapsed', short], ['current', short], ['expanded', full]]) {
      await mode(phase); await fill(text)
      await resetStrip()
      await settle()
      const g = await geometry()
      result.density.cases.push({ appearance, ...g })
      check(g, phase)
      if (phase === 'current') {
        await read(`[...document.querySelectorAll('${strip} button')].at(-1).focus()`)
        await settle()
        const reachable = await read(`(() => {
          const l = document.querySelector('${strip}'), n = document.activeElement
          const a = l.getBoundingClientRect(), b = n.getBoundingClientRect()
          return { scroll: l.scrollLeft, target: n.getAttribute('aria-label'), inside: b.left >= a.left - 1 && b.right <= a.right + 1 }
        })()`)
        assert.equal(reachable.target, g.controls.at(-1).label)
        result.operations.push({ action: 'density-last-tool-reachable', width, appearance, ...reachable })
        assert.ok(reachable.inside && (g.leftScroll <= g.leftClient || reachable.scroll > 0), 'Last real tool is keyboard-reachable, scrolling only when the original strip overflows')
        await resetStrip()
      }
      if (phase === 'collapsed' && text || phase === 'expanded') await capture(`density-${width}-${appearance}-${phase}`)
    }
    await mode('collapsed'); await fill(short)
    await read(`document.querySelector('[data-native-record-id="session-mote-user-short"]').scrollIntoView({block:'start'})`)
    await capture(`density-${width}-${appearance}-messages`)
    const additional = '.conversation-detail-summary > button'
    const report = '[data-native-record-id=session-mote-report]'
    const toggle = report + ' .log-turn__collaboration-toggle'
    await tap(additional + '[aria-expanded=false]', 'Reveal loaded additional records')
    await tap(toggle + '[aria-expanded=false]', 'Original native report disclosure')
    await until(`document.querySelector('${report} .log-turn__body')?.getClientRects().length`)
    const bodies = await read(`['user-short', 'user-original', 'answer-original', 'progress', 'report'].map(key => {
      const id = 'session-mote-' + key, n = document.querySelector('[data-native-record-id="' + id + '"] .log-turn')
      const body = n.querySelector('.log-turn__body')
      const author = n.querySelector('.log-turn__head .conversation-person .log-turn__who')
      return {id, author: author && {text: author.textContent, width: author.getBoundingClientRect().width},
        surface: n.getBoundingClientRect().toJSON(), header: n.querySelector('.log-turn__head')?.getBoundingClientRect().toJSON(),
        phase: n.dataset.messagePhase, bubble: n.dataset.messageBubble, role: n.dataset.speakerRole,
        text: body.innerText, bodyFont: getComputedStyle(body).fontSize, rect: body.getBoundingClientRect().toJSON()}
    })`)
    result.density.bodyCases.push({ width, appearance, bodies })
    for (const body of bodies) {
      assert.ok(body.text.trim() && body.rect.width > 0 && body.rect.left >= 0 && body.rect.right <= width, body.id)
      assert.ok(parseFloat(body.bodyFont) >= 13 && parseFloat(body.bodyFont) < 14, `Readable compact message: ${body.id}`)
    }
    const [brief, long, answer, progress, native] = bodies
    assert.ok(brief.author?.text === '我' && brief.author.width > 0 && brief.author.width <= 1, 'Self label stays accessible without repeating the avatar')
    assert.ok(answer.author?.width > 1, 'Recorded Agent name stays visible')
    assert.ok(brief.surface.left > long.surface.left && brief.surface.right === long.surface.right, 'Short and long bubbles align right')
    assert.ok(brief.rect.right <= brief.header.left && brief.surface.height <= 50, 'Short text and actions share one row without overlap')
    assert.ok(long.rect.bottom <= long.header.top, 'Long text gets a separate metadata row')
    assert.equal(answer.rect.left, progress.rect.left, 'Agent answer and progress share the reading column')
    assert.equal(answer.bubble, 'true')
    assert.equal(answer.phase, 'final')
    assert.equal(progress.phase, 'progress')
    assert.ok(native.text.includes('原生回报与完整来源保留'))
    await read(`document.querySelector('${report}').scrollIntoView({block:'nearest'})`)
    await capture(`density-${width}-${appearance}-native-report`)
    await tap(toggle + '[aria-expanded=true]', 'Close original native report')
    await tap(additional + '[aria-expanded=true]', 'Collapse loaded additional records')
    if (appearance === 'light') {
      // The narrow menu and details use separate dismissable popovers. Open details with the copy receipt still active.
      const reply = '[data-native-record-id=session-mote-answer-original]'
      await tap(reply + ' .log-turn__body', 'Reveal the original response actions')
      await tap(reply + ' .conversation-actions-trigger', 'Original response actions')
      await until(`!!document.querySelector('${reply} [role=menu]')`)
      await capture(`density-${width}-light-copy-menu`)
      await button('复制完整消息', reply + ' [role=menu]')
      await until(`!!document.querySelector('${reply} [data-copy-state=copied]')`)
      await tap(reply + ' .conversation-input-details > .conversation-input-details__toggle', 'Original message Info')
      await until(`document.querySelector('${reply} [role=dialog] .conversation-input-details__body')?.innerText.includes('${original.sid}')`)
      assert.ok(await read(`!!document.querySelector('${reply} [data-copy-state=copied]')`), 'Details retain the original copy receipt')
      await capture(`density-${width}-light-copy-info`)
      await button('关闭消息信息', reply + ' [role=dialog]')
      await until(`!document.querySelector('${reply} [role=dialog]')`)
    }
  }
  for (const { action, target, observed } of result.operations) {
    if (action === 'touch' && observed.tag === 'BUTTON') {
      const { width, height } = observed.rect
      assert.ok(width >= 44 && height >= 44, `${target} needs a 44px target, got ${width}×${height}`)
    }
  }
  const final = await read('mobileProductScene.facts()')
  assert.deepEqual(final.copiedTexts, [final.expectedReply, final.expectedReply])
  assert.equal(final.record.selectedSessionId, original.sid)
  assert.deepEqual(final.record.presentation.identity, original.identity)
  assert.deepEqual(final.sessionIds.find(v => v.sessionId === original.sid), original.run)
  assert.ok(final.record.conversation.drafts.some(([, text]) => text === short))
  const mutations = ['sdk.submitAgentPrompt', 'sdk.respondAgentInteraction', 'sdk.ensureAgentContinuity', 'agent.open']
  assert.deepEqual(final.calls.filter(c => mutations.includes(c.method)), [])
  assert.deepEqual(result.errors, [])
  const sameEditor = await read(`document.querySelector('${editor}') === window.originalCaptureEditor`)
  assert.ok(sameEditor, 'Reading and copying retain the original editor')
  result.density.final = { sid: final.record.selectedSessionId, run: original.run, draft: short, sameEditor }
}
