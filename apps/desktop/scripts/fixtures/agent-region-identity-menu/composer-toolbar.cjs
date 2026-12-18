const assert = require('node:assert/strict')

module.exports = async function ({ win, evaluate, waitFor, visible, painted, click, key, seed, capture, result, surface }) {
  result.captureOnly = true; result.aestheticReview = 'not-performed'; result.toolbarLayouts = []
  const composer = `${surface}.querySelector('.composer')`, editor = `${composer}.querySelector('[role="textbox"]')`
  const toggle = `${composer}.querySelector('.composer-tool--mode')`
  const draft = 'Review this workspace. 保留原草稿。'
  async function settledComposer() {
    await painted()
    await waitFor(`(() => {
      const floating=${surface}.querySelector('.composer-pending[data-state="open"]')
      if (!floating) return true
      const card=floating.querySelector('.composer-pending__card'), tool=${composer}.getBoundingClientRect()
      const gap=card ? tool.top-card.getBoundingClientRect().bottom : 0
      return !card || floating.dataset.positioned==='true' && gap>=0 && gap<=80
    })()`)
    await painted()
  }
  async function phase(mode) {
    if (await evaluate(`${composer}.querySelector('.composer-tools').dataset.mode`) !== mode) await click(toggle)
    await waitFor(`${composer}.querySelector('.composer-tools').dataset.mode===${JSON.stringify(mode)}`); await settledComposer()
  }
  await evaluate('identityMenu.toolbarModel()')
  for (const theme of ['dark', 'light']) for (const width of [640, 400, 360, 320]) {
    await evaluate(`identityMenu.appearance(${JSON.stringify(theme)})`); await seed(width)
    await evaluate('identityMenu.toolbarFacts()')
    await waitFor(`${composer}.querySelector('.composer-model-picker')?.textContent.includes('Atlas Model Pro')`)
    if (width === 320) {
      await evaluate("identityMenu.mailboxLayout('delivery-controls')")
      await waitFor(`Boolean(${composer}.querySelector('.composer-mailbox__unread'))`)
    }
    await waitFor(`${composer}.querySelector('.composer__context').textContent.includes('58%')`)
    await waitFor(visible(editor)); await click(editor)
    for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', modifiers: 4, windowsVirtualKeyCode: 65 })
    await win.webContents.debugger.sendCommand('Input.insertText', { text: draft })
    await waitFor(`${editor}.textContent===${JSON.stringify(draft)}`)
    const before = await evaluate('identityMenu.terminal()')
    for (const mode of ['current', 'expanded', 'collapsed']) {
      result.stage = { width, theme, mode }; await phase(mode)
      const observed = await evaluate(`(() => {
        const c=${composer}, t=c.querySelector('.composer__toolbar'), left=t.firstElementChild, right=t.lastElementChild
        const rect=n=>{const r=n.getBoundingClientRect(); return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,height:r.height,width:r.width}}
        const model=right.querySelector('.composer-model-picker .selection-field__choice > span:last-child')
        const actions=[...right.querySelectorAll('button')].map(n=>({label:n.getAttribute('aria-label'),...rect(n)})).filter(r=>r.width>0&&r.height>0)
        return {composer:rect(c),left:rect(left),right:rect(right.querySelector('.composer-session-controls')),
          model:{label:model.textContent,width:model.clientWidth,required:model.scrollWidth},
          delivery:rect(right.querySelector('.composer__delivery-actions')),editorSlot:rect(c.querySelector('.composer-completion-editor')),
          actions,draft:${editor}.textContent,scrollWidth:left.scrollWidth,clientWidth:left.clientWidth}
      })()`)
      result.toolbarLayouts.push({ width, theme, mode, ...observed })
      assert.ok(observed.actions.length >= 3, 'Actual Session controls are nonempty')
      assert.ok(observed.left.top < observed.right.bottom && observed.right.top < observed.left.bottom, 'Left tools and Session controls share one toolbar row')
      assert.ok(observed.left.right <= observed.right.left + 1, 'Tools do not overlap Session controls')
      assert.equal(observed.model.label, 'Atlas Model Pro')
      assert.ok(observed.model.width > 0 && observed.model.required <= observed.model.width, 'The model name fits without hiding its version')
      if (observed.composer.width <= 420) {
        const actionGap = observed.delivery.left - observed.editorSlot.right
        assert.ok(actionGap >= 0 && actionGap <= 8 && observed.delivery.top < observed.left.top,
          'The original Messages and Send controls remain beside the editor, above the tool row')
      }
      if (width === 320 && mode === 'current') assert.ok(observed.scrollWidth > observed.clientWidth, 'The narrow scenario exercises actual tool overflow')
      for (const action of observed.actions) assert.ok(action.left >= observed.composer.left && action.right <= observed.composer.right, 'Every Session control remains fully visible')
      assert.equal(observed.draft, draft, 'Layout changes retain the original unsent draft')
      const state = `${theme}-${mode}`, file = `${width}-toolbar-${state}.png`, png = await capture(file.slice(0, -4))
      result.frames.push({ width, state, file, png })
      if (width === 320 && mode === 'collapsed') {
        const trigger = `${composer}.querySelector('.composer-model-picker')`
        const menu = "document.querySelector('.model-picker[data-choice-placed]')"
        await click(trigger)
        await waitFor(visible(menu))
        await painted()
        assert.ok(await evaluate(`${menu}.getBoundingClientRect().bottom <= ${composer}.getBoundingClientRect().top`),
          'The model menu clears the draft and delivery buttons')
        await key('Escape', 'Escape', 27)
        await waitFor(`!${menu} && document.activeElement===${trigger}`)
        assert.equal(await evaluate(`${editor}.textContent`), draft)
      }
      if (mode === 'current') {
        const tools = await evaluate(`Array.from(${composer}.querySelectorAll('.composer__tool-strip button:not(:disabled)')).filter(n=>n.getClientRects().length).map(n=>n.getAttribute('aria-label'))`)
        assert.ok(tools.includes('Choose a skill') && tools.includes('Choose a command') && tools.includes('Capture a screen region'), 'Original tools are present in the production consumer')
        // Real Tab navigation must scroll each original tool into view, including the last overflowed one.
        await click(editor)
        const pending = new Set(tools), tabOrder = []
        for (let step = 0; pending.size && step < tools.length + observed.actions.length + 2; step++) {
          await key('Tab', 'Tab', 9)
          await painted()
          const hit = await evaluate(`(() => {const n=document.activeElement,r=n.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2),left=${composer}.querySelector('.composer__tool-strip');return {tool:left.contains(n),label:n.getAttribute('aria-label'),visible:n===hit||n.contains(hit),left:r.left,right:r.right,hit:hit?.outerHTML,scrollLeft:left.scrollLeft,scrollWidth:left.scrollWidth,clientWidth:left.clientWidth}})()`)
          tabOrder.push(hit.label)
          if (!hit.tool || !pending.delete(hit.label)) continue
          result.keyboardTools ??= []; result.keyboardTools.push({ width, theme, ...hit })
          assert.equal(hit.visible, true, `Keyboard-reached tool has a real visible hit target: ${JSON.stringify(hit)}`)
        }
        assert.deepEqual([...pending], [], `Every original tool is keyboard reachable in the visual traversal: ${JSON.stringify(tabOrder)}`)
        if (width === 320) {
          const state = `${theme}-tools-end`, file = `${width}-toolbar-${state}.png`, png = await capture(file.slice(0, -4))
          result.frames.push({ width, state, file, png })
        }
        const commands = `${composer}.querySelector('[aria-label="Choose a command"]')`
        const dialog = "document.querySelector('.search-choice[role=dialog]')"
        if (width === 320) {
          // Focus restoration suppresses native page scrolling. The strip must still reveal the whole control.
          await click(editor)
          const restored = await evaluate(`(() => {
            const button=${commands}, strip=button.closest('.composer__tool-strip')
            strip.scrollLeft=0
            const before=button.getBoundingClientRect(), viewport=strip.getBoundingClientRect()
            button.focus({preventScroll:true})
            const after=button.getBoundingClientRect()
            return {clipped:before.right>viewport.right,visible:after.left>=viewport.left-1 && after.right<=viewport.right+1}
          })()`)
          assert.ok(restored.clipped, 'Command starts outside the visible tools')
          assert.ok(restored.visible, 'Keyboard-reached tool has a real visible hit target when restoring focus')
        } else await evaluate(`${commands}.focus()`)
        await key('ArrowDown', 'ArrowDown', 40)
        await waitFor(visible(dialog))
        await waitFor(`document.activeElement===${dialog}.querySelector('input')`)
        await win.webContents.debugger.sendCommand('Input.insertText', { text: 'preview workspace' })
        await waitFor(`${dialog}.querySelector('button[data-choice]')?.textContent.includes('/review')`)
        await key('ArrowDown', 'ArrowDown', 40)
        await waitFor(`document.activeElement===${dialog}.querySelector('button[data-choice]')`)
        await evaluate('Promise.all(' + dialog + '.getAnimations().map(animation => animation.finished.catch(() => {})))')
        await painted()
        const ownership = await evaluate('(()=>{const trigger=' + commands + ', panel=' + dialog +
          ',scope=trigger.closest("[data-workbench-region-id]"),a=scope.getBoundingClientRect(),b=panel.getBoundingClientRect();' +
          'return {opacity:+getComputedStyle(panel).opacity,within:b.left >= a.left && b.right <= a.right+1};})()')
        assert.deepEqual(ownership,{opacity:1,within:true},'Search is opaque and contained by the original Region')
        if (width === 320) {
          const state = theme + '-search-focus', file = width + '-toolbar-' + state + '.png', png = await capture(file.slice(0, -4))
          result.frames.push({ width, state, file, png })
        }
        await key('Escape', 'Escape', 27)
        await waitFor(`!${dialog} && document.activeElement===${commands}`)
        if (width === 320) {
          const neighbor = await evaluate('(()=>{const main=(' + commands + ').closest("[data-workbench-region-id]");' +
            'const button=[...document.querySelectorAll("[data-workbench-region-id] button")].find(node=>!main.contains(node)&&node.textContent.trim()==="Restore original");' +
            'const r=button?.getBoundingClientRect(),hit=r&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return !!button&&button.contains(hit);})()')
          assert.equal(neighbor,true,'The original neighboring recovery action is reachable after Escape')
        }
        assert.equal(await evaluate(`${editor}.textContent`), draft)
      }
    }
    const after = await evaluate('identityMenu.terminal()')
    assert.equal(after.id, before.id, 'The original terminal remains mounted')
  }
  assert.equal(result.frames.length, 28, 'All widths, themes, input modes and overflow endpoints are captured')
}

module.exports.delivery = async function ({ win, evaluate, waitFor, painted, click, key, seed, capture, result, surface }) {
  const composer = `${surface}.querySelector('.composer')`
  const editor = `${composer}.querySelector('[role="textbox"]')`
  const mailbox = `${composer}.querySelector('.composer__mailbox')`
  const primaryButton = `${composer}.querySelector('.composer-send:not(.composer-send--working, .composer-send--options), .composer-send--working:last-child')`
  const interruptButton = `${composer}.querySelector('[aria-label="Interrupt the current turn"]')`
  const optionsButton = `${composer}.querySelector('[aria-label="Send options"]')`
  const panel = `${composer}.querySelector('.composer-mailbox')`
  const debug = win.webContents.debugger
  const draft = 'Review the current draft'
  const send = { glyph: 'conversation.send-draft', label: 'Send', disabled: false }
  const disabledSend = { ...send, disabled: true }
  const interrupt = { glyph: 'conversation.interrupt-turn', label: 'Interrupt the current turn', disabled: false }
  result.delivery = []
  await evaluate('identityMenu.recordDeliveryInterrupts()')

  async function observe(width, theme, state, expected = send, independentActions = []) {
    await painted()
    const facts = await evaluate(`(() => {
      const bounds = node => { const { width, height, left, right, top } = node.getBoundingClientRect(); return { width, height, left, right, top } }
      const first = ${mailbox}, primary = ${primaryButton}, mark = first.querySelector('.composer-mailbox__mark')
      const actions = [...${composer}.querySelectorAll('.composer-send, .composer-delivery-action')]
      return { mailbox: bounds(first), send: bounds(primary), mark: bounds(mark),
        unread: first.querySelector('.composer-mailbox__unread')?.textContent ?? '',
        attention: Boolean(first.querySelector('.composer-mailbox__attention')), disabled: primary.disabled,
        glyph: primary.querySelector('[data-semantic-icon]')?.dataset.semanticIcon,
        label: primary.getAttribute('aria-label'), actions: actions.map(button => ({...bounds(button), label:button.getAttribute('aria-label')})) }
    })()`)
    const labels = [...independentActions, expected.label]
    if (!state.endsWith('empty')) labels.splice(independentActions.includes(interrupt.label) ? 1 : 0, 0, 'Schedule a copy of this message')
    assert.equal(facts.glyph, expected.glyph, `${state} uses the correct primary glyph`)
    assert.deepEqual(facts.actions.map(action => action.label), labels, `${state} offers the expected independent controls`)
    assert.equal(facts.label, expected.label, `${state} names the correct action`)
    assert.equal(facts.disabled, expected.disabled, `${state} has the correct enabled state`)
    const row = [facts.mailbox, ...facts.actions]
    for (let index = 1; index < row.length; index++) {
      assert.equal(row[index - 1].right, row[index].left, 'Message actions are adjacent, independent targets')
      assert.equal(row[index].top, facts.mailbox.top)
      assert.equal(row[index].height, facts.mailbox.height)
    }
    assert.ok(facts.mark.left >= facts.mailbox.left && facts.mark.right <= facts.mailbox.right, 'The full Mailbox mark fits its own target')
    if (state.startsWith('touch')) {
      assert.ok(row.every(control => control.width >= 44 && control.height >= 44), 'Each control has a 44px touch target')
    } else if (!facts.unread) {
      assert.equal(facts.mailbox.width, facts.send.width, 'Mailbox without a count has the same compact width as Send')
      assert.equal(facts.mailbox.height, 24, 'Fine-pointer controls remain 24px high')
    } else if (state === 'unread') {
      assert.match(facts.unread, /^\d{2}$/u)
      assert.ok(facts.mailbox.width > facts.send.width, 'The full unread count earns room without widening Send')
    }
    result.delivery.push({ width, theme, state, ...facts })
    const file = `${width}-delivery-${theme}-${state}.png`, png = await capture(file.slice(0, -4))
    result.frames.push({ width, state: `${theme}-${state}`, file, png })
  }

  for (const theme of ['dark', 'light']) for (const width of [640, 320]) {
    result.stage = { width, theme }
    await evaluate(`identityMenu.appearance(${JSON.stringify(theme)})`); await seed(width)
    await evaluate("identityMenu.toolbarFacts(); identityMenu.deliveryState('running')")
    await waitFor(`Boolean(${mailbox} && ${primaryButton} && ${editor})`)
    await click(editor)
    for (const type of ['keyDown', 'keyUp']) await debug.sendCommand('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', modifiers: 4, windowsVirtualKeyCode: 65 })
    await key('Backspace', 'Backspace', 8)
    await waitFor(`!${editor}.textContent`)
    await observe(width, theme, 'empty', disabledSend)
    const original = await evaluate("identityMenu.deliveryState('working')")
    await observe(width, theme, 'working-empty', interrupt)
    await debug.sendCommand('Input.insertText', { text: draft })
    await waitFor(`${editor}.textContent === ${JSON.stringify(draft)}`)
    await observe(width, theme, 'working-draft', send, [interrupt.label, 'Send options'])
    if ((theme === 'dark' && width === 640) || (theme === 'light' && width === 320)) {
      const menu = `document.querySelector('[role="menu"][aria-label="Send options"]')`
      await evaluate(`${optionsButton}.focus()`)
      await key('ArrowDown', 'ArrowDown', 40)
      await waitFor(`${menu}?.contains(document.activeElement) && document.activeElement.textContent === 'Send now'`)
      await key('ArrowDown', 'ArrowDown', 40)
      await waitFor(`${menu}?.contains(document.activeElement) && document.activeElement.textContent === 'Queue for later'`)
      await painted()
      const facts = await evaluate(`(() => {
        const menu = ${menu}, rect = menu.getBoundingClientRect()
        const items = [...menu.querySelectorAll('[role="menuitem"]')]
        const itemRects = items.map(item => item.getBoundingClientRect())
        return { background: getComputedStyle(menu).backgroundColor,
          focusBackground: getComputedStyle(document.activeElement).backgroundColor,
          menuFits: rect.top >= 0 && rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
          itemsFit: itemRects.every(item => item.top >= rect.top && item.left >= rect.left && item.right <= rect.right && item.bottom <= rect.bottom)
            && items.every(item => item.scrollWidth <= item.clientWidth),
          separateRows: itemRects.length === 2 && itemRects[0].bottom <= itemRects[1].top }
      })()`)
      assert.notEqual(facts.background, 'rgba(0, 0, 0, 0)', 'Send options uses an opaque theme surface')
      assert.notEqual(facts.focusBackground, 'rgba(0, 0, 0, 0)', 'The keyboard-selected action has a visible highlight')
      assert.ok(facts.menuFits && facts.itemsFit && facts.separateRows, 'Both menu actions stay inside the viewport and keep their full labels')
      const file = `${width}-delivery-${theme}-send-options.png`
      const png = await capture(file.slice(0, -4))
      result.frames.push({ width, state: `${theme}-send-options`, file, png })
      await key('Escape', 'Escape', 27)
      await waitFor(`document.activeElement === ${optionsButton}`)
    }
    if (theme === 'dark' && width === 640) {
      await click(interruptButton)
      const calls = await evaluate('identityMenu.deliveryInterrupts()')
      assert.deepEqual(calls, [original], 'Interrupt targets the original Host, Session and Run exactly once')
      result.deliveryInterrupt = calls[0]
      assert.equal(await evaluate(`${editor}.textContent`), draft, 'Interrupt preserves the current draft')
    }
    await evaluate("identityMenu.deliveryState('done')")
    await observe(width, theme, 'draft')
    await evaluate(`${mailbox}.focus()`)
    for (const type of ['keyDown', 'keyUp']) await debug.sendCommand('Input.dispatchKeyEvent', {
      type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {})
    })
    await waitFor(`${panel}.matches(':popover-open')`)
    await key('Escape', 'Escape', 27)
    await waitFor(`!${panel}.matches(':popover-open') && document.activeElement === ${mailbox}`)
    if (width === 320) {
      await debug.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
      try {
        await waitFor("matchMedia('(pointer: coarse)').matches")
        await observe(width, theme, 'touch')
        await evaluate("identityMenu.deliveryState('working')")
        await observe(width, theme, 'touch-interrupt', send, [interrupt.label, 'Send options'])
        await evaluate("identityMenu.deliveryState('done')")
      } finally { await debug.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false }) }
    }
    assert.equal(await evaluate(`${editor}.textContent`), draft, 'Opening Mailbox preserves the original draft')
  }
  await evaluate("identityMenu.deliveryState('working', 'permission')")
  await observe(320, 'light', 'working-with-permission', { ...send, label: 'Send after the Agent request ends' }, [interrupt.label])
  await evaluate("identityMenu.deliveryState('waiting', 'permission')")
  await observe(320, 'light', 'waiting-for-permission', { ...send, label: 'Send after the Agent request ends' })
  await evaluate("identityMenu.deliveryState('disconnected')")
  await observe(320, 'light', 'recoverable')
  await evaluate("identityMenu.deliveryState('exited', 'no-resume')")
  await observe(320, 'light', 'resume-unavailable', disabledSend)
  assert.equal(await evaluate(`${editor}.textContent`), draft, 'Recovery state changes preserve the original draft')
  await evaluate("identityMenu.deliveryState('running')")
  await evaluate("identityMenu.mailbox('delivery-controls-attention')")
  await waitFor(`Boolean(${mailbox}.querySelector('.composer-mailbox__attention'))`)
  await observe(320, 'light', 'attention')
  await evaluate("identityMenu.mailboxLayout('delivery-controls')")
  await waitFor(`/^\\d{2}$/u.test(${mailbox}.querySelector('.composer-mailbox__unread')?.textContent ?? '')`)
  await observe(320, 'light', 'unread')
  assert.ok(result.delivery.some(facts => !facts.unread && !facts.disabled && facts.state === 'draft'), 'A real enabled Send is captured with the compact Mailbox')
}
