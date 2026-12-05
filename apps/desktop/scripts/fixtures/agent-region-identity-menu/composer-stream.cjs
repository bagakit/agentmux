const assert = require('node:assert/strict')
const { readFile } = require('node:fs/promises')
const { join } = require('node:path')
const { fixturePath } = require('../../lib/fixture-values.mjs')
const { contentTracing } = require('electron')

module.exports = async function ({ win, evaluate, waitFor, visible, painted, click, seed, capture, result, surface, privateRoot }) {
  const { keyTimings, stats } = await import('../composer-editing/event-timing.mjs')
  const field = `${surface}.querySelector('.composer .tiptap')`
  const send = (method, params) => win.webContents.debugger.sendCommand(method, params)
  async function press(key, code, windowsVirtualKeyCode, modifiers = 0) {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {
      type, key, code, windowsVirtualKeyCode, modifiers, ...(type === 'keyDown' && key.length === 1 ? { text: key } : {})
    })
  }
  const snapshot = async (name) => {
    const file = name + '.png'
    result.frames.push({ width: 530, state: name, file, png: await capture(name) })
  }
  async function verify(text) {
    const state = await evaluate(`(() => {
      const el=${field}, view=el.editor.view, caret=view.coordsAtPos(view.state.selection.head), box=el.getBoundingClientRect()
      return { focus:document.activeElement===el, match:identityMenu.draft()===${JSON.stringify(text)},
        visible:caret.top>=box.top-1 && caret.bottom<=box.bottom+1, top:el.scrollTop }
    })()`)
    assert.ok(state.focus && state.match && state.visible, 'Expected the original draft with a visible caret: ' + JSON.stringify(state))
    return state.top
  }
  // The four-line budget must show four complete text lines without a sliver of the previous one.
  async function verifyTail() {
    const lines = await evaluate(`(() => {
      const el = ${field}, viewport = el.getBoundingClientRect()
      return [...el.children].slice(-5).map(row => {
        const range = document.createRange()
        range.selectNodeContents(row)
        const rect = range.getBoundingClientRect()
        return { top: rect.top - viewport.top, bottom: rect.bottom - viewport.top, height: viewport.height }
      })
    })()`)
    assert.equal(lines.length, 5)
    assert.ok(lines[0].bottom <= 0, 'Previous line intrudes into the input by ' + lines[0].bottom + ' px')
    assert.ok(lines.slice(1).every(line => line.top >= 0 && line.bottom <= line.height && line.top < line.bottom),
      'The last four lines fit the viewport: ' + JSON.stringify(lines))
  }
  await evaluate('void (window.showImage = identityMenu.deferImage())')
  await seed(530)
  await waitFor(visible(field))
  await click(field)
  await evaluate(`(() => {
    let counter=0
    window.outputTimer=setInterval(()=>identityMenu.terminalOutput('Agent output '+ (++counter) +' · 正在检查草稿\\r\\n'), 16)
    window.stroke=undefined;
    ${field}.addEventListener('keydown',e=>{if(e.isTrusted)window.stroke=e.timeStamp})
  })()`)
  try {
    const output = `(() => {
      const terminal=identityTerminals.find(record=>record.terminal.element===${surface}.querySelector('.xterm')).terminal
      const b=terminal.buffer.active
      return b.getLine(b.baseY+b.cursorY-1)?.translateToString(true) ?? ''
    })()`
    await waitFor(`${output}.includes('Agent output')`)
    const before = await evaluate('identityMenu.terminal().id')
    const samples = []
    for (const [name, text] of [['short', 'Review the draft.'], ['long', '逐行验证草稿和光标。 Mixed text.\n'.repeat(500) + 'End']]) {
      result.stage = name
      await evaluate(`identityMenu.setDraft(${JSON.stringify(text)})`)
      await painted()
      const top = await verify(text)
      if (name === 'long') { assert.ok(top > 0); await verifyTail() }
      await snapshot(name)
      const original = await evaluate(output)
      await contentTracing.startRecording({ included_categories: ['devtools.timeline'] })
      const file = join(privateRoot, name + '.json')
      const batch = []
      try {
        for (let n=0; n<52; n++) {
          if (n%2) await press('Backspace', 'Backspace', 8)
          else await press('w', 'KeyW', 87)
          await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))')
          await verify(n%2 ? text : text + 'w')
          batch.push({ name, key:n%2 ? 'erase' : 'type', timeStamp:await evaluate('window.stroke') })
        }
        await painted()
      } finally { await contentTracing.stopRecording(file) }
      assert.notEqual(await evaluate(output), original, 'Ordered output progresses throughout the typing sample')
      keyTimings(JSON.parse(await readFile(file, 'utf8')).traceEvents, batch)
      samples.push(...batch.slice(4))
    }
    result.timing = { unit: 'Chromium EventTiming keydown duration (ms)', samples,
      rows: Object.entries(Object.groupBy(samples, s=>s.name+'/'+s.key)).map(([caseName, group])=>({ caseName, ...stats(group.map(s=>s.presentation)) })) }
    const initial = await evaluate('identityMenu.draft()')
    await press('Enter','Enter',13,8)
    await painted()
    await verify(initial + '\n')
    await send('Input.imeSetComposition',{text:'pinyin',selectionStart:6,selectionEnd:6})
    await painted()
    await verify(initial + '\npinyin')
    await send('Input.insertText',{text:'拼音'})
    await painted()
    await verify(initial + '\n拼音')
    await verifyTail()
    await snapshot('composition')
    result.stage = 'references'
    const lines = '甲\n'.repeat(10)
    const files = '[src/AgentSessionComposer.tsx](agentmux-file:src%2FAgentSessionComposer.tsx) '.repeat(3) + '尾'
    await evaluate(`identityMenu.setDraft(${JSON.stringify(lines + files)})`)
    await painted()
    await verify(lines + files)
    const labels = await evaluate(`(() => {
      const el = ${field}, viewport = el.getBoundingClientRect()
      return [...el.querySelectorAll('.composer-file__name, .composer-file__remove')].map(node => {
        const box = node.getBoundingClientRect()
        return box.top >= viewport.top && box.bottom <= viewport.bottom
      })
    })()`)
    assert.equal(labels.length, 6)
    assert.ok(labels.every(Boolean), 'All three file names and remove buttons must fit')
    await snapshot('references')
    await evaluate(`identityMenu.setDraft(${JSON.stringify(lines)})`)
    await painted()
    await verify(lines)
    await evaluate(`(() => {
      const clipboardData = new DataTransfer(), el = ${field}
      clipboardData.setData('text/plain', ${JSON.stringify(files)})
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
    })()`)
    await painted()
    await verify(lines + files)
    assert.ok(await evaluate(`${field}.editor.commands.undo()`))
    await painted()
    await verify(lines)

    result.stage = 'deferred-image'
    const image = lines + '@' + fixturePath('private/.agentmux/pasted/late.png') + ' 尾'
    await evaluate(`identityMenu.setDraft(${JSON.stringify(image)})`)
    await painted()
    await verify(image)
    await send('Input.imeSetComposition', { text: 'pin', selectionStart: 3, selectionEnd: 3 })
    await painted()
    await verify(image + 'pin')
    await evaluate('window.showImage()')
    const thumb = `${field}.querySelector('.composer-image img')`
    await waitFor(`${thumb}?.naturalWidth === 290`)
    await painted()
    // Unchanged preedit text may commit without another document transaction.
    await send('Input.insertText', { text: 'pin' })
    await painted()
    await verify(image + 'pin')
    await snapshot('image')
    // Reading older lines takes precedence over a later preview resize.
    const point = await evaluate(`(() => {
      const box = ${field}.getBoundingClientRect()
      return {x:box.left+box.width/2, y:box.top+box.height/2}
    })()`)
    await send('Input.dispatchMouseEvent', { type:'mouseWheel', ...point, deltaX:0, deltaY:-300 })
    await waitFor(`${field}.scrollTop === 0`)
    await painted()
    await evaluate(`${field}.querySelector('.composer-image').style.height = '64px'`)
    await painted()
    assert.equal(await evaluate(`${field}.scrollTop`), 0)
    await press('w', 'KeyW', 87)
    await painted()
    await verify(image + 'pinw')
    result.stage = 'model'
    const trigger = `${surface}.querySelector('.composer-model-picker')`
    const picker = "document.querySelector('.model-picker[data-choice-placed]')"
    await evaluate('identityMenu.toolbarModel(); identityMenu.toolbarFacts()')
    await waitFor(`${trigger}?.textContent.includes('Atlas Model Pro')`)
    await painted()
    await verify(image + 'pinw')
    await snapshot('model')
    await click(trigger)
    await waitFor(visible(picker))
    await painted()
    assert.ok(await evaluate(`${picker}.getBoundingClientRect().bottom <= ${field}.getBoundingClientRect().top`))
    await press('Escape', 'Escape', 27)
    await waitFor(`!${picker} && document.activeElement === ${trigger}`)
    assert.equal(await evaluate('identityMenu.draft()'), image + 'pinw')
    assert.equal(await evaluate('identityMenu.terminal().id'), before)
    assert.deepEqual(await evaluate('identityMenu.facts().menuInputs'), [])
    assert.deepEqual(await evaluate('identityMenu.facts().queues'), {})
  } finally { await evaluate('clearInterval(window.outputTimer)') }
}
