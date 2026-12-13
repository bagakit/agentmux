const { app, BrowserWindow } = require('electron'),
  assert = require('node:assert/strict'),
  fs = require('node:fs/promises'),
  path = require('node:path'),
  { createHash } = require('node:crypto')
const [html, privateRoot, evidence] = process.argv.slice(2)
app.setPath('userData', path.join(privateRoot, 'user-data'))
app.setPath('sessionData', path.join(privateRoot, 'session-data'))
let win
const result = {
  schema: 'agentmux.mailbox-badge-native.v2',
  passed: false,
  userRunTouched: false,
  captureOnly: true,
  aestheticReview: 'not-performed',
  frames: [],
  scenes: [],
  mutations: [],
  keyboard: [],
  primaryActions: [],
  openNotices: [],
  console: []
}
const surface = `document.querySelector('[data-workbench-region-id="result-input-owner"] .agent-surface')`,
  trigger = `${surface}.querySelector('.composer__mailbox')`,
  mailbox = `${surface}.querySelector('.composer-mailbox')`,
  popover = `${surface}.querySelector('.composer-mailbox:popover-open')`,
  primary = `${surface}.querySelector('.composer-send')`,
  editor = `${surface}.querySelector('.composer [role="textbox"]')`,
  modeButton = `${surface}.querySelector('.composer-tool--mode')`,
  mode = `${surface}.querySelector('.composer-tools').dataset.mode`
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
async function evaluate(expression) {
  const value = await win.webContents.executeJavaScript(
    `
      ;(async () => {
        try {
          return await eval(${JSON.stringify(expression)})
        } catch (error) {
          return {
            __probeError: true,
            name: error.name,
            message: error.message,
            stack: error.stack
          }
        }
      })()
    `
  )
  if (value?.__probeError) {
    const error = new Error(value.message)
    error.name = value.name
    error.stack = value.stack
    throw error
  }
  return value
}
async function waitFor(expression) {
  for (let i = 0; i < 160; i++) {
    if (await evaluate(expression)) return
    await delay(25)
  }
  assert.fail('Actual Renderer fact did not arrive: ' + expression)
}
async function painted() {
  await evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))')
  await delay(30)
}
async function click(expression) {
  const p = await evaluate(
    `
      ;(() => {
        const e = ${expression}
        if (!e) throw Error('Missing actual click target')
        e.scrollIntoView({ block: 'nearest' })
        const r = e.getBoundingClientRect()
        const p = { x: r.x + r.width / 2, y: r.y + r.height / 2 }
        if (!e.contains(document.elementFromPoint(p.x, p.y)))
          throw Error('Original target is occluded: ' + e.getAttribute('aria-label') + ' at ' + JSON.stringify(p))
        return p
      })()
    `
  )
  for (const type of ['mousePressed', 'mouseReleased'])
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type,
      ...p,
      button: 'left',
      clickCount: 1
    })
  await painted()
}
async function geometry() {
  return evaluate(
    `
      ;(() => {
        const s = ${surface},
          t = ${trigger},
          rect = (e) => {
            if (!e) return null
            const r = e.getBoundingClientRect()
            return {
              x: r.x,
              y: r.y,
              width: r.width,
              height: r.height,
              right: r.right,
              bottom: r.bottom
            }
          },
          b = t.querySelector('.composer-mailbox__unread'),
          editor = s.querySelector('.composer [role="textbox"]'),
          envelope = t.querySelector('.composer-mailbox__envelope')
        let text = null
        if (b) {
          const range = document.createRange()
          range.selectNodeContents(b)
          text = {
            content: b.textContent,
            rect: rect(range),
            font: getComputedStyle(b).fontSize,
            color: getComputedStyle(b).color,
            background: getComputedStyle(s.querySelector('.composer')).backgroundColor,
            transform: getComputedStyle(b).transform
          }
        }
        return {
          trigger: rect(t),
          actions: rect(s.querySelector('.composer__delivery-actions')),
          mark: rect(t.querySelector('.composer-mailbox__mark')),
          envelope: rect(envelope),
          face: rect(envelope.querySelector('use')),
          envelopeIcon: envelope.dataset.semanticIcon,
          badge: rect(b),
          attention: rect(t.querySelector('.composer-mailbox__attention')),
          avatar: rect(s.querySelector('.composer-agent-identity')),
          model: rect(s.querySelector('.composer-session-controls .composer-model-picker')),
          context: rect(s.querySelector('.composer__context')),
          send: rect(s.querySelector('.composer-send')),
          editorSlot: rect(s.querySelector('.composer-completion-editor')),
          tools: rect(s.querySelector('.composer__tool-strip')),
          toolButtons: [...s.querySelectorAll('.composer__tool-strip button')].map(rect).filter(rect => rect.width > 0),
          mode: s.querySelector('.composer-tools').dataset.mode,
          region: rect(s.closest('[data-workbench-region-id]')),
          composer: rect(s.querySelector('.composer')),
          editor: rect(editor),
          editorCanScroll: editor.scrollHeight > editor.clientHeight,
          text,
          label: t.getAttribute('aria-label'),
          coarse: matchMedia('(pointer:coarse)').matches,
          terminal: mailboxBadge.terminal(),
          facts: mailboxBadge.facts()
        }
      })()
    `
  )
}
const separated = (a, b) =>
  a.right <= b.x + 0.1 || b.right <= a.x + 0.1 || a.bottom <= b.y + 0.1 || b.bottom <= a.y + 0.1
function stable(a, b) {
  for (const name of ['envelope', 'actions', 'trigger', 'composer', 'editor', 'editorSlot', 'avatar', 'model', 'context', 'send', 'terminal'])
    assert.deepEqual(b[name], a[name], 'Original geometry/terminal preserved: ' + name)
  for (const name of ['sessions', 'tab', 'layout', 'drafts', 'resizes', 'writes'])
    assert.deepEqual(b.facts[name], a.facts[name], 'Original workface preserved: ' + name)
}
function luminance(rgb) {
  const [red, green, blue] = rgb.match(/[\d.]+/g).map(value => {
    const channel = Number(value) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}
function verifyLayout(g) {
  assert.ok(g.avatar.right <= g.model.x && g.model.right <= g.context.x,
    'Executor, model and Context read left to right with independent targets')
  assert.ok(g.avatar.y < g.context.bottom && g.context.y < g.avatar.bottom,
    'Session controls share one baseline')
  assert.ok(g.actions && g.trigger.x === g.actions.x && g.trigger.right === g.send.x && g.send.right === g.actions.right &&
    g.trigger.y === g.send.y && g.trigger.height === g.send.height,
    'Messages and the primary action share one uninterrupted control with independent hit areas')
  if (g.mode === 'collapsed' || g.composer.width > 420) {
    assert.ok(g.context.right <= g.actions.x, 'The lower row keeps the action group after Context')
  } else {
    assert.ok(g.actions.y - g.editorSlot.y <= 8 && g.actions.right <= g.composer.right &&
      g.actions.y < g.context.y && g.editorSlot.right <= g.actions.x,
      'Narrow expanded modes place the complete action group beside the editor without covering it')
    assert.ok(g.toolButtons.length >= 2 && g.toolButtons.every(button => button.right <= g.tools.right + 1),
      'Narrow expanded tools are fully visible, individually reachable and never half clipped')
  }
}
async function verify(count, hasNotice) {
  const g = await geometry()
  assert.equal(g.trigger.width, g.coarse ? 44 : 42, 'Messages owns one fixed tool width')
  assert.equal(g.trigger.height, g.coarse ? 44 : 24, 'Original fine/coarse hit height')
  assert.equal(g.send.width, g.coarse ? 44 : 28, 'The compact primary region stays independently reachable')
  assert.equal(g.actions.width, g.coarse ? 88 : 70, 'The combined control reclaims inline space on a fine pointer')
  verifyLayout(g)
  assert.equal(g.envelopeIcon, 'object.session-messages')
  assert.equal(g.envelope.width, 16, 'Envelope is on the original glyph scale')
  assert.equal(g.envelope.height, 16)
  assert.ok(g.face.width > 0 && g.face.height > 0, 'The filled glyph is visibly loaded')
  const center = (rect, axis, size) => rect[axis] + rect[size] / 2
  assert.ok(Math.abs(center(g.mark, 'x', 'width') - center(g.trigger, 'x', 'width')) < 1,
    'The fixed indicator grid fills its Messages segment')
  assert.ok(Math.abs(center(g.envelope, 'y', 'height') - center(g.trigger, 'y', 'height')) < 1,
    'The envelope remains vertically centered in every state')
  assert.ok(Math.abs(center(g.face, 'y', 'height') - center(g.trigger, 'y', 'height')) < 1,
    'The visible envelope face shares the action baseline')
  assert.ok(g.mark.width <= g.trigger.width && g.mark.height <= g.trigger.height, 'The complete mark fits its target')
  assert.equal(Boolean(g.badge), count > 0, 'Only actual journal unread creates a number')
  assert.equal(Boolean(g.attention), !count && hasNotice, 'The trigger shows at most one hint')
  assert.ok(g.label.includes('Agent messages ' + count + ' unread in loaded messages'), 'Accessible count remains exact')
  if (g.attention) assert.ok(separated(g.attention, g.face), 'The notice cue leaves the envelope face clear')
  if (g.badge) {
    assert.equal(g.text.content, count > 99 ? '99+' : String(count))
    assert.ok(parseFloat(g.text.font) >= 10)
    assert.ok(separated(g.face, g.text.rect), 'Unread glyphs leave the full envelope face clear')
    assert.ok(g.badge.x >= g.envelope.right && g.text.rect.right <= g.trigger.right + 0.5,
      'The complete count reads beside the envelope')
    const textLightness = luminance(g.text.color), surfaceLightness = luminance(g.text.background)
    assert.ok((Math.max(textLightness, surfaceLightness) + 0.05) / (Math.min(textLightness, surfaceLightness) + 0.05) >= 4.5,
      'Unread text has sufficient contrast against the Composer')
  }
  return g
}
async function frame(scene, name) {
  await painted()
  const file = `${scene.width}-${scene.appearance}-${scene.touch ? 'coarse' : 'fine'}-${name}.png`,
    bytes = (await win.webContents.capturePage()).toPNG()
  await fs.writeFile(path.join(evidence, file), bytes, { flag: 'wx' })
  result.frames.push({ scene, file, sha256: createHash('sha256').update(bytes).digest('hex') })
}
async function cssMutation({ name, selector, property = 'inset-inline', value, failure, count, notices, check = () => verify(count, notices) }) {
  const declaration = await evaluate(
    `
      ;(() => {
        const matches = []
        function walk(rules, sheet) {
          for (const rule of rules) {
            if (rule.selectorText === ${JSON.stringify(selector)}) matches.push({ rule, sheet })
            if (rule.cssRules) walk(rule.cssRules, sheet)
          }
        }
        for (const sheet of document.styleSheets) walk(sheet.cssRules, sheet)
        if (matches.length !== 1) throw Error('The original imported CSS rule must be unique')
        const { rule, sheet } = matches[0]
        globalThis.mailboxOriginalRule = {
          rule,
          declarations: rule.style.cssText,
          cssText: rule.cssText
        }
        const original = rule.cssText
        const property = ${JSON.stringify(property)}
        rule.style.setProperty(property, ${JSON.stringify(value)})
        return {
          href: sheet.href,
          selector: rule.selectorText,
          property,
          mutatedValue: rule.style.getPropertyValue(property),
          original,
          mutated: rule.cssText
        }
      })()
    `
  )
  await painted()
  let failed
  try {
    await check()
  } catch (error) {
    failed = { name: error.name, message: error.message }
  }
  assert.equal(
    failed?.name,
    'AssertionError',
    'The loaded CSS mutant must fail an actual geometry assertion'
  )
  assert.match(failed.message, failure)
  await evaluate(
    `
      ;(() => {
        const saved = mailboxOriginalRule
        saved.rule.style.cssText = saved.declarations
        if (saved.rule.cssText !== saved.cssText)
          throw Error('The exact original CSS declaration was not restored')
      })()
    `
  )
  await painted()
  await check()
  result.mutations.push({
    name,
    actualImportedCSS: true,
    declaration,
    failed,
    restored: 'same-page geometry green',
    sharedSourceWritten: false
  })
}
const automationReads = 'mailboxBadge.facts().reads.filter(x => ["progress", "schedules"].includes(x.kind))'
async function readAutomation(expected, s) {
  const before = await evaluate(`${automationReads}.length`)
  if (!(await evaluate(`Boolean(${popover})`))) await click(trigger)
  await waitFor(`${popover}?.dataset.state === 'open'`)
  assert.equal(await evaluate(`${trigger}.title.includes('Automation') || !!${popover}.querySelector('[aria-label*="Automation"], .continuous-progress-control')`), false)
  await click(`${popover}.querySelector('[aria-label="Close mailbox"]')`)
  await waitFor(`!${popover}`)
  assert.equal(await evaluate(`${automationReads}.length`), before, 'Reading the mailbox never observes Automation')
  const entry = `${surface}.querySelector('button.agent-automation-entry[aria-label^="Automation for "]')`
  const page = `document.querySelector('.automation-window[data-mode="session"]')`
  if (s && !s.touch) await frame(s, 'automation-entry-empty')
  await click(entry)
  await waitFor(`${page}?.querySelector('.automation-overview')`)
  if (s && !s.touch) {
    const sampled = await evaluate(`
      ;(() => {
        const animation = ${page}.getAnimations({ subtree: true }).find(item => item.animationName === 'automation-reveal')
        if (!animation) return false
        animation.pause()
        animation.currentTime = animation.effect.getComputedTiming().duration * 0.22
        globalThis.automationOpeningFrame = animation
        const opacity = Number(getComputedStyle(animation.effect.target).opacity)
        return opacity > 0 && opacity < 1
      })()
    `)
    assert.equal(sampled, !s.reducedMotion, 'Automation reveals with a visible intermediate frame when motion is allowed')
    if (sampled) {
      await frame(s, 'automation-opening')
      await evaluate('automationOpeningFrame.play(); delete globalThis.automationOpeningFrame')
      await evaluate(`Promise.all(${page}.getAnimations({ subtree: true }).filter(item=>item.animationName==='automation-reveal').map(item => item.finished.catch(() => {})))`)
    }
  }
  await waitFor(`${page}.querySelector('.continuous-progress-control')?.dataset.progressState === ${JSON.stringify(expected)}`)
  await waitFor(`${automationReads}.slice(${before}).some(x=>x.kind==='schedules')`)
  const reads = await evaluate(`${automationReads}.slice(${before})`)
  assert.ok(reads.some(x => x.kind === 'progress'))
  const ownerId = await evaluate('mailboxBadge.sessionId')
  assert.ok(reads.every(x => x.target.agentSessionId === ownerId), 'Automation reads stay scoped to the visible original Session')
  if (expected === 'unconfirmed') await waitFor(`${page}.textContent.includes('Original progress observation failed')`)
  if (s && !s.touch) {
    await waitFor(`${page}.innerText.includes('No automations yet')`)
    await frame(s, 'automation-open')
    if (s.width === 640) {
      await click(`${page}.querySelector('.automation-button--primary')`)
      await waitFor(`${page}.querySelector('[data-automation-view="editor"]:not([hidden])')`)
      await click(`${page}.querySelector('[aria-label="Back to automations"]')`)
    }
  }
  await click(`${page}.querySelector('[aria-label="Close Automation"]')`)
  await waitFor(`!${page} && document.activeElement===${entry}`)
}
async function press(key, code, nativeVirtualKeyCode) {
  for (const type of ['keyDown', 'keyUp']) {
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type, key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode,
      ...(key === 'Enter' && type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {})
    })
  }
}
async function setMode(expected) {
  await evaluate(`globalThis.originalComposerLayout = { editor: ${editor}, trigger: ${trigger}, mailbox: ${mailbox}, draft: ${editor}.textContent }`)
  for (let i = 0; i < 2 && await evaluate(mode) !== expected; i++) await click(modeButton)
  assert.equal(await evaluate(mode), expected)
  assert.ok(await evaluate(`originalComposerLayout.editor === ${editor} && originalComposerLayout.trigger === ${trigger} && originalComposerLayout.mailbox === ${mailbox} && originalComposerLayout.draft === ${editor}.textContent`),
    'Mode changes retain the original editor, draft, Messages button and panel')
}
async function keyboardToggle(fromEditor = false) {
  const before = await evaluate('mailboxBadge.facts().inputs.length')
  if (fromEditor) {
    await evaluate(`${editor}.focus({ preventScroll: true })`)
    await press('Tab', 9, 48)
  } else {
    await evaluate(`${trigger}.focus({ preventScroll: true })`)
  }
  assert.equal(await evaluate(`document.activeElement === ${trigger}`), true, 'Tab from the editor reaches upper Messages before the footer')
  await press('Enter', 13, 36)
  await waitFor(`Boolean(${popover})`)
  await press('Escape', 27, 53)
  await waitFor(`!${popover}`)
  assert.equal(
    await evaluate(`document.activeElement === ${trigger}`),
    true,
    'The original Messages trigger keeps keyboard focus after dismissal'
  )
  const inputs = await evaluate(`mailboxBadge.facts().inputs.slice(${before})`)
  for (const key of ['Enter', 'Escape']) {
    assert.ok(
      inputs.some((input) => input.type === 'keydown' && input.key === key && input.trusted),
      `The actual Renderer consumed trusted ${key}`
    )
  }
  result.keyboard.push({
    fromEditor,
    openedWith: 'Enter',
    closedWith: 'Escape',
    originalTriggerFocused: true,
    inputs
  })
}
async function verifyNoticeReading() {
  const layout = await evaluate(`
    ;(() => {
      const panel = ${popover}
      const row = panel.querySelector('.composer-notice .composer-mailbox__row')
      const head = row.querySelector('.composer-mailbox__row-head')
      const title = head.querySelector('strong')
      const state = head.querySelector('.composer-notice__state')
      const time = head.querySelector('time')
      const preview = row.querySelector('.composer-mailbox__preview')
      const box = (node) => node.getBoundingClientRect().toJSON()
      return {
        head: box(head), title: box(title), state: box(state), time: box(time), preview: box(preview),
        tabs: [...panel.querySelectorAll('[role="tab"]')].map(tab => {
          const label = tab.querySelector('.composer-mailbox__folder-label')
          const range = document.createRange()
          range.selectNodeContents(label)
          return { button: box(tab), label: range.getBoundingClientRect().toJSON() }
        })
      }
    })()
  `)
  assert.ok(layout.title.width >= layout.head.width - 1 && layout.state.top >= layout.title.bottom,
    'Notice metadata stays below a full-width title')
  assert.ok(Math.abs(layout.state.top - layout.time.top) <= 1 && layout.preview.top >= layout.state.bottom,
    'Notice state and time form one quiet row before the impact preview')
  assert.equal(layout.tabs.length, 3)
  for (const {button, label} of layout.tabs) {
    assert.ok(label.left >= button.left && label.right <= button.right && label.top >= button.top && label.bottom <= button.bottom,
      'Primary tab text stays fully within its target')
  }
}
async function verifyPrimaryAction(s) {
  const read = () => evaluate(`
    ;(() => {
      const button = ${primary}
      const glyph = button.querySelector('svg')
      const rect = button.getBoundingClientRect()
      const symbol = glyph.getBoundingClientRect()
      return {
        width: rect.width, height: rect.height,
        centered: Math.abs(symbol.x + symbol.width / 2 - rect.x - rect.width / 2) < 0.5 &&
          Math.abs(symbol.y + symbol.height / 2 - rect.y - rect.height / 2) < 0.5,
        iconSize: symbol.width,
        hit: button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
        background: getComputedStyle(button).backgroundColor,
        icon: glyph.dataset.semanticIcon
      }
    })()
  `)
  const transparent = 'rgba(0, 0, 0, 0)'
  const capture = (name) => s.width === 320 && !s.touch ? frame(s, name) : Promise.resolve()
  await waitFor(`${primary}.classList.contains('composer-send--working') && !${primary}.disabled`)
  const interrupt = await read()
  await capture('primary-interrupt')
  if (s.width === 640) {
    await click(primary)
    await waitFor('mailboxBadge.facts().interrupts.length === 1')
    const route = await evaluate(`
      ;(() => {
        const { sessions, interrupts } = mailboxBadge.facts()
        return { sent: interrupts[0], original: sessions.find(session => session.id === mailboxBadge.sessionId).control }
      })()
    `)
    assert.deepEqual(route.sent, route.original, 'Only the original Session and Run receive Interrupt')
  }
  await evaluate('resultReady.done(); mailboxBadge.draft("")')
  await waitFor(`!${primary}.classList.contains('composer-send--working') && ${primary}.disabled`)
  const checkQuiet = async () => {
    assert.equal((await read()).background, transparent, 'Disabled Send has no separate filled tile')
  }
  await checkQuiet()
  if (s.width === 640) await cssMutation({
    name: 'disabled-send-regains-a-filled-tile', selector: '.composer-send:disabled',
    property: 'background', value: 'var(--surface-2)', check: checkQuiet,
    failure: /Disabled Send has no separate filled tile/
  })
  const disabled = await read()
  await capture('primary-send-disabled')
  await evaluate(`mailboxBadge.draft(${JSON.stringify(s.draft)})`)
  await waitFor(`!${primary}.disabled && !${primary}.classList.contains('composer-send--working')`)
  const send = await read()
  await capture('primary-send-enabled')
  assert.equal(disabled.icon, send.icon, 'The same Send glyph reflects either availability')
  assert.equal(send.icon, 'conversation.send-draft')
  assert.equal(interrupt.icon, 'conversation.interrupt-turn')
  assert.notEqual(send.background, transparent, 'Available Send has an accent surface')
  assert.notEqual(send.background, interrupt.background, 'Interrupt keeps a neutral surface')
  for (const action of [send, disabled, interrupt]) {
    assert.ok(action.centered && action.hit, 'The primary glyph is centered in its hit target')
    assert.equal(action.iconSize, 16, 'Send and Interrupt share the same glyph canvas')
    assert.equal(action.width, s.touch ? 44 : 28, 'The primary hit box has a fixed width')
    assert.equal(action.height, s.touch ? 44 : 24, 'The primary hit box preserves tool height')
  }
  result.primaryActions.push({ scene: s, send, disabled, interrupt })
  await evaluate('resultReady.working()')
  await waitFor(`${primary}.classList.contains('composer-send--working')`)
}
async function previewNotices(s) {
  await evaluate('mailboxBadge.unread(0); mailboxBadge.notices(true)')
  await waitFor(`${trigger}.title.includes('Notices 1')`)
  const reads = await evaluate(`${automationReads}.length`)
  const { trigger: button, editor: draft } = await verify(0, true, false)
  const point = { x: button.x + button.width / 2, y: button.y + button.height / 2 }
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
  await waitFor(`${popover}?.querySelector('[aria-label="Current service notices"]')`)
  if (s.width === 640) {
    await waitFor(`${popover}.dataset.state === 'open'`)
    const sampled = await evaluate(`
      ;(() => {
        const panel = ${popover}
        const page = panel.querySelector('[id$="-system"]')
        const entrance = page.getAnimations().find(animation => animation.animationName === 'composer-mailbox-page-arrive')
        if (entrance?.playState !== 'running') return false
        const reveal = panel.getAnimations().find(animation =>
          animation.effect.getKeyframes().some(frame => frame.clipPath))
        globalThis.noticeOpeningFrame = reveal ? [entrance, reveal] : [entrance]
        for (const animation of noticeOpeningFrame) {
          animation.pause()
          animation.currentTime = animation.effect.getComputedTiming().duration * 0.55
        }
        const opacity = Number(getComputedStyle(page).opacity)
        return opacity > 0 && opacity < 1 && Number(getComputedStyle(panel).opacity) > 0
      })()
    `)
    assert.ok(sampled, 'The actual opening animation has a visible intermediate frame')
    await frame(s, 'notices-opening')
    await evaluate('noticeOpeningFrame.forEach(animation => animation.play()); delete globalThis.noticeOpeningFrame')
  }
  await evaluate(`Promise.all(${popover}.getAnimations({ subtree: true })
    .map(animation => animation.finished.catch(() => {})))`)
  await painted()
  await verifyNoticeReading()
  assert.equal(await evaluate(`${automationReads}.length`), reads, 'Hovering notices never observes Automation')
  const bottom = await evaluate(`${popover}.getBoundingClientRect().bottom`)
  assert.ok(bottom <= button.y, 'Open Notices leave the entire Messages button visible')
  assert.ok(await evaluate(`${trigger}.contains(document.elementFromPoint(${point.x}, ${point.y}))`),
    'Messages stays reachable with Notices open')
  await frame(s, 'notices-preview-open')
  result.openNotices.push({ scene: s, panelBottom: bottom, trigger: button, reachable: true })
  if (s.width === 640) {
    await cssMutation({
      name: 'notice-title-shares-line-with-state-and-time',
      selector: '.composer-notice .composer-mailbox__row-head', property: 'display', value: 'flex',
      check: verifyNoticeReading, failure: /Notice metadata stays below a full-width title/
    })
  }
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
    type: 'mouseMoved', x: draft.x + draft.width / 2, y: draft.y + draft.height / 2
  })
  await waitFor(`!${popover}`)
  await evaluate('mailboxBadge.unread(100); mailboxBadge.notices(false)')
}
async function scene(s) {
  result.stage = s
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: s.reducedMotion ? 'reduce' : 'no-preference' }]
  })
  await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
    width: s.width * 2 + 1,
    height: 620,
    deviceScaleFactor: 1,
    mobile: Boolean(s.touch)
  })
  await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', {
    enabled: Boolean(s.touch),
    maxTouchPoints: 1
  })
  await evaluate(
    `
      mailboxBadge.seed()
      mailboxBadge.appearance(${JSON.stringify(s.appearance)})
      mailboxBadge.draft(${JSON.stringify(s.draft)})
      mailboxBadge.notices(false)
    `
  )
  await waitFor(`Boolean(${editor}) && Boolean(${trigger}) && ${surface}.querySelector('.composer-model-picker')?.textContent.includes('Original Model')`)
  if (s.width === 320 && s.mode === 'current') {
    await setMode('collapsed')
    verifyLayout(await geometry())
  }
  await setMode(s.mode)
  await waitFor(`${trigger}&&${trigger}.title.includes('Agent messages 25 unread')`)
  await verifyPrimaryAction(s)
  if (!s.touch) await previewNotices(s)
  if (s.width === 640 || (!s.touch && s.appearance === 'light')) {
    await evaluate('mailboxBadge.unread(1)')
    await waitFor(`${trigger}.title.includes('Agent messages 1 unread')`)
    await verify(1, false, false)
    await frame(s, 'unread-1-before-reading')
    if (s.width === 640) {
      await evaluate('mailboxBadge.unread(12)')
      await cssMutation({
        name: 'unread-covers-the-envelope',
        selector: '.composer-mailbox__unread', property: 'margin-inline-start', value: '-16px',
        check: () => verify(12, false, false), failure: /Unread glyphs leave the full envelope face clear/
      })
    }
    await evaluate('mailboxBadge.unread(100)')
  }
  // Read the four legitimate 25-message pages through the actual mailbox consumer.
  await click(trigger)
  await waitFor(popover)
  for (let page = 1; page < 4; page++) {
    await waitFor(
      `[...${popover}.querySelectorAll('button')].some(b=>b.textContent==='Read earlier messages'&&!b.disabled)`
    )
    await click(
      `[...${popover}.querySelectorAll('button')].find(b=>b.textContent==='Read earlier messages')`
    )
  }
  await waitFor(
    `!([...${popover}.querySelectorAll('button')].some(b=>b.textContent==='Read earlier messages'))`
  )
  assert.equal(
    await evaluate(
      `Object.keys(mailboxBadge.facts().receipts['mail:'+mailboxBadge.sessionId]??{}).length`
    ),
    100,
    'Actual received-message pagination records the original human-read receipts'
  )
  await readAutomation('not-configured', s)
  await evaluate('mailboxBadge.progress("active")')
  await readAutomation('active')
  if (s.width === 640 || s.mode === 'expanded') await keyboardToggle(s.mode === 'expanded')
  await evaluate('mailboxBadge.unread(0)')
  await click(`${surface}.querySelector('.terminal-view__xterm')`)
  await waitFor(`mailboxBadge.terminal().visibleLines.some(line=>line.includes('typed prompt'))`)
  await painted()
  const baseline = await verify(0, false, true)
  assert.ok(Math.abs(baseline.region.width - s.width) <= 1, 'The rendered Region matches the requested width')
  assert.equal(baseline.coarse, Boolean(s.touch), 'Actual emulated pointer family is explicit')
  if (s.mode === 'expanded') assert.ok(baseline.editorCanScroll, 'The original tall editor retains its own scroll area')
  await frame(s, 'unread-0')
  const observations = []
  for (const count of [1, 12, 100]) {
    await evaluate(`mailboxBadge.unread(${count})`)
    await painted()
    const g = await verify(count, false, true)
    stable(baseline, g)
    observations.push({ count, geometry: g })
    if (count === (s.width === 640 ? 1 : s.appearance === 'light' ? 12 : 100))
      await frame(s, `unread-${count > 99 ? '99plus' : count}`)
  }
  await evaluate('mailboxBadge.unread(0);mailboxBadge.progress("inactive")')
  await readAutomation('inactive')
  await evaluate('mailboxBadge.notices(true)')
  await painted()
  const noticesOnly = await verify(0, true, false)
  stable(baseline, noticesOnly)
  await frame(s, 'notices-only')
  await evaluate('mailboxBadge.notices(false);mailboxBadge.progress("active")')
  await readAutomation('active')
  await evaluate('mailboxBadge.unread(100);mailboxBadge.notices(true)')
  await painted()
  const mixed = await verify(100, true, true)
  stable(baseline, mixed)
  await frame(s, 'mixed')
  if (s.width === 640) await cssMutation({
    name: 'unread-repositions-the-envelope', selector: '.composer__mailbox[data-unread="true"] .composer-mailbox__envelope',
    property: 'transform', value: 'translateX(-2px)',
    check: async () => stable(baseline, await verify(100, true)),
    failure: /Original geometry\/terminal preserved: envelope/
  })
  if (s.mode === 'expanded') await cssMutation({
    name: 'narrow-message-actions-slip-down', selector: '.composer__delivery-actions',
    property: 'transform', value: 'translateY(48px)', count: 100, notices: true,
    failure: /Narrow expanded modes place the complete action group/
  })
  if (s.width === 640 || s.mode === 'expanded') {
    if (s.width === 640) await setMode('current')
    const model = `${surface}.querySelector('.composer-model-picker')`
    await evaluate('mailboxBadge.modelUnconfirmed(true)')
    await click(model)
    await waitFor(`${model}.textContent.includes('Last:') && document.querySelector('.model-picker').textContent.includes('Native model observation unavailable')`)
    const checkArrow = async () => assert.equal(await evaluate(`getComputedStyle(${model}.querySelector('svg')).visibility`), 'visible',
      'The model dropdown arrow stays visible during an observation failure')
    await checkArrow()
    if (s.width === 640) await cssMutation({
      name: 'model-warning-hides-dropdown-direction', selector: '.composer-model-picker > svg',
      property: 'visibility', value: 'hidden', check: checkArrow, failure: /model dropdown arrow stays visible/
    })
    assert.equal(await evaluate(`document.querySelector('.model-picker [data-value="other-model"]').disabled`), false)
    await frame(s, 'model-menu-with-observation-issue')
    await click(model)
    await waitFor("!document.querySelector('.model-picker')")
    await verify(100, true)
    await frame(s, 'model-issue-with-unread')
    await evaluate('mailboxBadge.modelUnconfirmed(false)')
    if (s.width === 640) await setMode(s.mode)
  }
  if (s.width === 640) {
    await click(trigger)
    await waitFor(popover)
    await click(`${popover}.querySelector('[data-mailbox-folder="system"]')`)
    await click(`${popover}.querySelector('[aria-label="Current service notices"] .composer-mailbox__row')`)
    await waitFor(`Boolean(${popover}.querySelector('.composer-mailbox__detail.composer-notice'))`)
    await click(`${popover}.querySelector('[aria-label="Back to Notices"]')`)
    await waitFor(`Boolean(${popover}.querySelector('[aria-label="Current service notices"]'))`)
    await click(`${popover}.querySelector('[aria-label="Close mailbox"]')`)
    await waitFor(`!${popover}`)
  }
  if (s.width === 640) {
    await evaluate('mailboxBadge.progress("failed")')
    await readAutomation('unconfirmed')
    await evaluate('mailboxBadge.progress("active")')
    await readAutomation('active')
  }
  result.scenes.push({ scene: s, baseline, observations, noticesOnly, mixed })
}
app.whenReady().then(async () => {
  try {
    win = new BrowserWindow({
      width: 1281,
      height: 620,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    })
    win.webContents.on('console-message', (_event, level, message) =>
      result.console.push({ level, message })
    )
    await win.loadFile(html)
    win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', {
      enabled: true
    })
    await waitFor('Boolean(window.mailboxBadge)')
    for (const s of [
      { width: 640, appearance: 'dark', mode: 'collapsed', draft: 'Original short draft' },
      {
        width: 320,
        appearance: 'light',
        reducedMotion: true,
        mode: 'current',
        draft: 'Original long draft remains in the same editor, close to its natural wrap boundary.'
      },
      {
        width: 320,
        appearance: 'dark',
        mode: 'expanded',
        draft: Array.from({ length: 24 }, (_, i) => `Original unsent draft line ${i + 1}`).join('\n')
      },
      { width: 320, appearance: 'light', mode: 'current', touch: true, draft: 'Original touch draft' }
    ])
      await scene(s)
    assert.equal(result.scenes.length, 4)
    assert.equal(result.mutations.length, 6)
    assert.equal(result.primaryActions.length, 4)
    assert.equal(result.openNotices.filter(scene => scene.reachable).length, 3)
    assert.equal(result.keyboard.length, 2)
    result.passed = true
  } catch (error) {
    result.failure = { name: error.name, message: error.message, stack: error.stack }
    result.failureFacts = await geometry().catch(() => null)
    result.failureDom = await evaluate('document.body.innerHTML').catch(() => null)
  } finally {
    await fs.writeFile(path.join(evidence, 'render.json'), JSON.stringify(result, null, 2))
    win?.destroy()
    app.exit(result.passed ? 0 : 1)
  }
})
