const assert = require('node:assert/strict')

module.exports = async function verifyDirectoryCorners({ win, read, until, resize, tap, button, result }) {
  const nav = '.mobile-navigation'
  const element = selector => `document.querySelector(${JSON.stringify(selector)})`
  const send = (method, input) => win.webContents.debugger.sendCommand(method, input)
  const tab = async modifiers => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers })
    }
  }
  const sample = (group, selector, edge) => read(`(() => {
    const outer = ${element(group)}, row = ${element(selector)}
    const a = outer.getBoundingClientRect(), b = row.getBoundingClientRect()
    const outside = getComputedStyle(outer), inside = getComputedStyle(row)
    const top = ${edge === 'top'}
    const sides = top ? ['borderTopLeftRadius', 'borderTopRightRadius'] : ['borderBottomLeftRadius', 'borderBottomRightRadius']
    const vertical = top ? b.top - a.top : a.bottom - b.bottom
    const horizontal = [b.left - a.left, a.right - b.right]
    return {
      corners: sides.map(side => { const [x, y = x] = inside[side].split(' ').map(parseFloat); return [x, y] }),
      expected: sides.map((side, i) => {
        const radius = parseFloat(outside[side])
        return [Math.max(0, radius - horizontal[i]), Math.max(0, radius - vertical)]
      }),
      height: b.height, x: b.left + b.width / 2, y: b.top + b.height / 2, fill: inside.backgroundColor,
      hit: [-21, 0, 21].every(offset => row.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2 + offset))),
      focus: row === document.activeElement && row.matches(':focus-visible'), outline: inside.outlineOffset
    }
  })()`)
  const verify = async (group, selector, edge) => {
    await until(`Boolean(${element(selector)}?.getClientRects().length)`)
    await read(`${element(selector)}.scrollIntoView({block:'nearest'}); ${element(selector)}.focus()`)
    await tab(8); await tab(0)
    await until(`${element(selector)} === document.activeElement && ${element(selector)}.matches(':focus-visible')`)
    const focus = await sample(group, selector, edge)
    assert.ok(focus.focus && focus.outline === '-2px', 'End row focus stays within its original hit area')
    assert.ok(focus.height >= 44 && focus.hit, 'End row retains a 44px touch area')
    const { x, y } = focus
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x, y })
    try {
      await until(`${element(selector)}.matches(':active')`)
      const pressed = await sample(group, selector, edge)
      assert.notEqual(pressed.fill, focus.fill, 'The actual pressed fill is visible')
      assert.ok(pressed.corners.every((pair, i) => pair.every((radius, axis) => Math.abs(radius - pressed.expected[i][axis]) < .06)),
        'Pressed end corners follow both measured insets')
      result.operations.push({ action: 'directory-end', selector, edge, focus, pressed })
    } finally {
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, x: 1, y: 1 })
    }
  }

  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await resize(320, 440)
  await button('Topics', nav)
  const topics = '.mobile-topics-tree'
  const firstTopic = `${topics} > li:first-child > .mobile-topics-category`
  const lastTopic = `${topics} > li:last-child > .mobile-topics-category`
  await verify(topics, firstTopic, 'top')
  await verify(topics, lastTopic, 'bottom')
  await tap(lastTopic, 'Touch the last original Topic category')
  await until(`${element(lastTopic)}.getAttribute('aria-expanded') === 'true'`)

  await resize(430, 670)
  await read('mobileProductScene.setAppearance("light")')
  await until('document.documentElement.dataset.appearance === "light"')
  await button('Space', nav)
  const spaces = '.mobile-space-tree:has(> li[data-space-id="space-resources"])'
  const firstSpace = `${spaces} > li:first-child > .mobile-space-row`
  const lastSpace = `${spaces} > li:last-child > .mobile-space-row`
  await verify(spaces, firstSpace, 'top')
  await verify(spaces, lastSpace, 'bottom')
  await tap(lastSpace, 'Touch the last original Space directory row')
  await until(`${element(lastSpace)}.getAttribute('aria-expanded') === 'true'`)
}
