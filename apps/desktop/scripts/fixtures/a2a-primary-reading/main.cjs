const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto')
const [html, privateRoot, evidence] = process.argv.slice(2)
const metadata = process.argv.includes('--metadata')
app.setPath('userData', path.join(privateRoot, 'user-data')); app.setPath('sessionData', path.join(privateRoot, 'session-data'))
const receipt = { schema: 'agentmux.a2a-primary-reading-render.v1', passed: false, captureOnly: true, aestheticReview: 'not-performed', frames: [], scenarios: [], operations: [], userRunTouched: false, consoleErrors: [] }
let win
const evaluate = expression => win.webContents.executeJavaScript(expression)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const notice = `document.querySelector('.conversation-a2a-notice[data-a2a-notification-id]')`
const original = `document.querySelector('[data-a2a-original-message-id]')`
const retry = `${notice}.querySelector('.conversation-a2a-originals__pending button')`
const details = `${notice}.querySelector('.conversation-a2a-notice__details')`
async function waitFor(expression) {
  for (let i = 0; i < 240; i++) { try { if (await evaluate(expression)) return } catch {} await delay(25) }
  assert.fail('Expected actual Renderer fact: ' + expression)
}
async function painted() { await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))'); await delay(40) }
async function click(expression) {
  await evaluate(`(()=>{const e=${expression};if(!e)throw Error('Missing original input target');e.scrollIntoView({block:'center',inline:'nearest'})})()`)
  await painted()
  const target = await evaluate(`(()=>{const e=${expression};if(!e)throw Error('Missing original input target');const r=e.getBoundingClientRect(),point={x:r.x+r.width/2,y:r.y+r.height/2},hit=document.elementFromPoint(point.x,point.y);return{point,bounds:{left:r.left,top:r.top,right:r.right,bottom:r.bottom},unobstructed:hit===e||e.contains(hit),hit:hit?{tag:hit.tagName,id:hit.id,className:hit.className}:null}})()`)
  const point = target.point
  receipt.operations.push({ kind: 'native-pointer-click', target: expression, ...target })
  assert.equal(target.unobstructed, true, 'Original input target is covered: ' + JSON.stringify(target))
  for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
  await painted()
}
async function frame(name) {
  await painted(); const file = name + '.png', bytes = (await win.webContents.capturePage()).toPNG()
  assert.ok(bytes.length > 0); await fs.writeFile(path.join(evidence, file), bytes)
  receipt.frames.push({ file, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length })
}
async function scenario(surface, theme, width, generation) {
  const variant = theme === 'dark' ? width === 960 ? 'idle' : 'steer' : width === 960 ? 'legacy' : 'unconfirmed'
  receipt.stage = { surface, theme, width, ...(metadata ? { variant } : {}), action: 'seed' }
  await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: 850, deviceScaleFactor: 1, mobile: false })
  const source = await evaluate(`a2aPrimaryReading.seed(${JSON.stringify(surface)},${JSON.stringify(theme)},${generation},${JSON.stringify(variant)})`)
  await waitFor('a2aPrimaryReading.facts().pending===2')
  const edge = !metadata && theme === 'dark' && width === 360
  if (edge) {
    receipt.stage.action = 'focus-existing-draft'
    await click(`document.querySelector('[aria-label="Unsent draft"]')`)
    assert.equal(await evaluate('a2aPrimaryReading.facts().draftFocused'), true, 'The original draft received native pointer focus before settling the failed read')
    receipt.stage.action = 'failed-read'; await evaluate(`a2aPrimaryReading.settle('failure');a2aPrimaryReading.settle('original')`); await waitFor(retry)
    assert.equal(await evaluate(`document.querySelectorAll('[data-a2a-original-message-id]').length`), 1, 'Another sender remains readable during one failed read')
    assert.equal(await evaluate('a2aPrimaryReading.facts().draftFocused'), true, 'Read failure preserves existing draft focus')
    await frame(`${surface}-${theme}-${width}-failure`)
    await click(retry); await waitFor('a2aPrimaryReading.facts().pending===1')
    receipt.stage.action = 'refocus-existing-draft'
    await click(`document.querySelector('[aria-label="Unsent draft"]')`)
    assert.equal(await evaluate('a2aPrimaryReading.facts().draftFocused'), true, 'The original draft received native pointer focus before settling the successful retry')
  }
  receipt.stage.action = 'read-original'; await evaluate(`a2aPrimaryReading.settle('original')${edge ? '' : ";a2aPrimaryReading.settle('original')"}`)
  await waitFor(`document.querySelectorAll('[data-a2a-original-message-id]').length===2`); await painted()
  const facts = await evaluate('a2aPrimaryReading.facts()')
  assert.equal(facts.draft, source.draft); if (edge) assert.equal(facts.draftFocused, true, 'Successful read preserves existing draft focus')
  assert.deepEqual(facts.calls, [...source.messages.map(message => ({ reference: source.reference, messageId: message.messageId, notificationId: source.notificationId })), ...(edge ? [{ reference: source.reference, messageId: source.messageId, notificationId: source.notificationId }] : [])])
  const card = await evaluate(`(()=>{const n=${notice},o=${original},c=o.querySelector('.log-turn'),r=c.getBoundingClientRect();return{count:document.querySelectorAll('[data-a2a-original-message-id]').length,text:o.textContent,bubble:c.dataset.messageBubble,compact:c.dataset.compact,relation:c.dataset.speakerRelation,systemHead:!!n.querySelector(':scope > .log-turn__head'),left:r.left,right:r.right,width:r.width,scrollWidth:c.scrollWidth,clientWidth:c.clientWidth}})()`)
  assert.equal(card.count, 2); assert.equal(card.bubble, 'true'); assert.equal(card.compact, undefined); assert.equal(card.relation, 'other-agent'); assert.equal(card.systemHead, false)
  assert.ok(card.text.includes('原始协作消息')); assert.ok(card.left >= 0 && card.right <= width + 1 && card.width > 100)
  assert.ok(card.scrollWidth <= card.clientWidth + 1, 'Original card fits the actual consumer')
  if (metadata) {
    const receiptControl = `${details}.querySelector('summary.conversation-receipt-mark')`
    const header = await evaluate(`(() => {
      const header = ${notice}.querySelector('.conversation-a2a-batch__head')
      const kind = header.querySelector('.conversation-a2a-kind')
      const mark = ${receiptControl}, icon = mark.querySelector('svg'), brief = mark.querySelector('span')
      const middle = rect => rect.top + rect.height / 2
      const textMiddle = element => {
        const text = [...element.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim())
        const range = new Range()
        range.selectNodeContents(text)
        return middle(range.getBoundingClientRect())
      }
      const glyph = icon.querySelector('use').getBoundingClientRect()
      const centers = [middle(kind.querySelector('svg').getBoundingClientRect()), textMiddle(kind),
        textMiddle(kind.querySelector('small')), middle(glyph)]
      if (brief) centers.push(textMiddle(brief))
      return { centers, ink: glyph.toJSON(), symbol: icon.dataset.semanticIcon, brief: brief?.textContent ?? null,
        label: mark.getAttribute('aria-label') }
    })()`)
    assert.ok(header.ink.width > 0 && header.ink.height > 0)
    assert.ok(Math.max(...header.centers) - Math.min(...header.centers) <= 1, 'Visible batch title, count and receipt must align: ' + JSON.stringify(header))
    const timing = header.label
    const sendTime = await evaluate(`${original}.querySelector('.conversation-a2a-sent').textContent`)
    if (surface === 'focus') assert.ok(sendTime.length > 0 && !sendTime.includes('发送'))
    else assert.match(sendTime, /^\d{2}:\d{2}$/)
    assert.equal(timing, variant === 'legacy' ? '本批通知时间未记录' : variant === 'unconfirmed' ? '本批通知待核实' : '本批通知确认')
    assert.equal(header.symbol, variant === 'legacy' || variant === 'unconfirmed' ? 'status.info' : 'conversation.delivery-admitted')
    assert.equal(header.brief, variant === 'legacy' ? '时间未记录' : variant === 'unconfirmed' ? '通知待核实' : null)
    await evaluate(`${receiptControl}.scrollIntoView({block:'center',inline:'nearest'})`); await painted()
    const bounds = `${receiptControl}.getBoundingClientRect().toJSON()`
    const before = await evaluate(bounds)
    await click(receiptControl)
    const panel = `document.getElementById(${receiptControl}.getAttribute('aria-controls'))`
    await waitFor(`${panel}?.matches(':popover-open')`)
    const after = await evaluate(bounds)
    for (const axis of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(after[axis] - before[axis]) <= 1, 'Opening the receipt moved its control: ' + JSON.stringify({ before, after }))
    const body = await evaluate(`(() => {
      const facts = ${panel}.querySelector('.conversation-a2a-receipt-facts')
      const field = facts.querySelector('time') ?? facts.querySelector('dt')
      const range = new Range(); range.selectNodeContents(field)
      const rect = range.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      return { facts: facts.textContent, field: field.textContent, visible: rect.width > 0 && rect.height > 0 && field.contains(hit) }
    })()`)
    assert.ok(body.visible, 'The recorded time or its status label must receive the pointer: ' + body.field)
    const facts = body.facts
    assert.ok(facts.includes(variant === 'steer' ? '立即通知' : '空闲后通知'))
    await click(`${panel}.querySelector('header button')`)
    await waitFor(`!${details}.open`)
    receipt.operations.push({ kind: 'read-exact-notification-metadata', variant, timing, facts, field: body.field, header, before, after })
  }
  await frame(`${surface}-${theme}-${width}-original`)
  if (metadata && theme === 'dark' && width === 360) {
    await click(`${original}.querySelector('[aria-label="Message details"]')`)
    await waitFor(`${original}.querySelector('.conversation-a2a-metadata')`)
    const detail = await evaluate(`${original}.querySelector('.conversation-a2a-metadata').textContent`)
    assert.ok(detail.includes(source.notificationId)); assert.ok(detail.includes('通知准备'))
    assert.ok(detail.includes('不代表 Agent 已阅读'))
    await frame(`${surface}-${theme}-${width}-metadata-details`)
  }
  if (edge) {
    for (const message of source.messages) {
      await click(`document.querySelector('[data-a2a-original-message-id="${message.messageId}"] [aria-label="Copy message"]')`)
      await waitFor(`a2aPrimaryReading.facts().copied.at(-1)===${JSON.stringify(message.body)}`)
    }
    receipt.stage.action = 'inspect-notification-sources'
    const keyboardTarget = await evaluate(`(()=>{const e=${details}.querySelector('summary');e.scrollIntoView({block:'nearest'});e.focus();return{focused:document.activeElement===e,tag:e.tagName,text:e.textContent}})()`)
    assert.equal(keyboardTarget.focused, true, 'The original notification summary owns keyboard focus before Return')
    // Match the existing conversation-reading-density native keyboard activation, including the character event.
    for (const input of [{ type: 'keyDown', keyCode: 'Enter' }, { type: 'char', keyCode: '\r' }, { type: 'keyUp', keyCode: 'Enter' }]) {
      receipt.operations.push({ kind: 'native-keyboard-input', target: keyboardTarget, input })
      win.webContents.sendInputEvent(input)
    }
    await painted()
    await waitFor(`${details}.open`)
    const protocol = `${details}.querySelector('.conversation-a2a-notice__protocol')`
    assert.equal(await evaluate(`${protocol}.open`), false)
    await click(`${details}.querySelector('.conversation-a2a-notice__protocol > summary')`)
    await waitFor(`${protocol}.open`)
    await click(`${details}.querySelector('[aria-label="Copy notification protocol"]')`)
    await waitFor(`a2aPrimaryReading.facts().copied.at(-1)===${JSON.stringify(source.wire)}`)
    const summaries = await evaluate(`${details}.querySelectorAll('.conversation-original-record > summary').length`)
    assert.equal(summaries, 2)
    for (let i = 0; i < summaries; i++) await click(`${details}.querySelectorAll('.conversation-original-record > summary')[${i}]`)
    const evidence = await evaluate(`(()=>{const d=${details};return{copies:d.querySelectorAll('[aria-label="Copy notification protocol"]').length,pre:d.querySelectorAll('pre').length,cards:d.querySelectorAll('.log-turn,[data-a2a-original-message-id]').length,total:document.querySelectorAll('[data-a2a-original-message-id]').length}})()`)
    assert.deepEqual(evidence, { copies: 1, pre: 3, cards: 0, total: 2 })
    await frame(`${surface}-${theme}-${width}-sources`)
  }
  receipt.scenarios.push({ surface, theme, width, ...(metadata ? { variant } : {}), exactCalls: facts.calls, card, failureAndRetry: edge, sourceJsonWithoutMessageDuplication: edge })
}
app.whenReady().then(async () => {
  try {
    await fs.mkdir(evidence, { recursive: true })
    win = new BrowserWindow({ show: false, width: 960, height: 850, webPreferences: { backgroundThrottling: false, sandbox: false } })
    win.webContents.on('console-message', details => { if (details.level === 'error') receipt.consoleErrors.push(details.message) })
    win.webContents.debugger.attach('1.3'); await win.loadFile(html)
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    await waitFor('window.a2aPrimaryReading?.ready')
    let generation = 0
    for (const surface of ['desktop', 'mobile', 'focus']) for (const theme of ['dark', 'light']) for (const width of [960, 360]) await scenario(surface, theme, width, ++generation)
    assert.equal(receipt.frames.length, metadata ? 15 : 18); assert.deepEqual(receipt.consoleErrors, []); receipt.passed = true
  } catch (error) { receipt.failure = { name: error.name, message: error.message, stack: error.stack }; if (win) await frame('failure').catch(() => {}) }
  finally { await fs.writeFile(path.join(evidence, 'render.json'), JSON.stringify(receipt, null, 2) + '\n'); win?.destroy(); app.exit(receipt.passed ? 0 : 1) }
})
