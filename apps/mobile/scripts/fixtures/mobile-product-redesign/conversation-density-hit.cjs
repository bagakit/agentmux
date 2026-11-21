const assert = require('node:assert/strict')
module.exports = async ({ win, read, until, resize, tap, button, capture, result }) => {
  await read('mobileProductScene.prepareDensity()')
  await button('Focus', '.mobile-navigation')
  await button(await read('mobileProductScene.facts().menuAgentName'), '.mobile-focus-project')
  await until('mobileProductScene.facts().record.selectedSessionId === "session-mote"')
  const panel = '.mobile-conversation-panel:not([hidden])'
  const send = `${panel} .composer-send`
  const history = '.mobile-session-tool-slot:not([hidden]) .mobile-message-tools__trigger'
  const editor = `${panel} .composer [contenteditable=true]`, left = `${panel} .composer__toolbar > div:first-child`
  await until('!!document.querySelector(' + JSON.stringify(editor) + ')')
  const original = await read(`(()=>{window.originalCaptureEditor=document.querySelector(${JSON.stringify(editor)});const f=mobileProductScene.facts();return{sid:f.record.selectedSessionId,identity:f.record.presentation.identity,run:f.sessionIds.find(v=>v.sessionId===f.record.selectedSessionId)}})()`)
  for (let i=0;i<2;i++) await tap('.mobile-conversation .composer-tool--mode','Expand the original editor')
  await until('document.querySelector(".mobile-conversation .composer-tools").dataset.mode==="expanded"')
  result.expandedHits = []
  for (const width of [320,390]) for (const appearance of ['dark','light']) {
    await resize(width,760);await read(`mobileProductScene.setAppearance(${JSON.stringify(appearance)})`)
    const draft = `实际点击核对 ${width} ${appearance}，保留原身份。`
    await tap(editor,'Original expanded editor')
    await read(`(()=>{const n=document.querySelector(${JSON.stringify(editor)}),r=document.createRange();r.selectNodeContents(n);const s=getSelection();s.removeAllRanges();s.addRange(r)})()`)
    win.webContents.insertText(draft)
    await until(`document.querySelector(${JSON.stringify(editor)}).textContent===${JSON.stringify(draft)}`)
    await read(`document.querySelector(${JSON.stringify(left)}).scrollLeft=0`)
    const painted = await read(`
      (() => {
        const controls = ${JSON.stringify([send, history])}.map(selector => {
          const button = document.querySelector(selector)
          const svg = button.querySelector('svg')
          const rect = button.getBoundingClientRect()
          const glyph = svg.getBoundingClientRect()
          const hit = box => document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          return {
            selector, rect: rect.toJSON(), glyph: glyph.toJSON(), disabled: button.disabled,
            hit: button.contains(hit(rect)), glyphHit: button.contains(hit(glyph)),
            visibility: getComputedStyle(svg).visibility, opacity: getComputedStyle(svg).opacity
          }
        })
        return {
          controls,
          left: document.querySelector(${JSON.stringify(left)}).getBoundingClientRect().toJSON(),
          editorHeight: document.querySelector(${JSON.stringify(editor)}).getBoundingClientRect().height
        }
      })()
    `)
    result.expandedHits.push({width,appearance,painted})
    assert.ok(painted.editorHeight>=200)
    for (const control of painted.controls) {
      assert.ok(control.hit && control.glyphHit && !control.disabled,
        'Actual control and glyph are hit-testable: ' + control.selector)
      assert.notEqual(control.visibility, 'hidden')
      assert.notEqual(control.opacity, '0')
      if (control.selector === send) {
        assert.ok(painted.left.right <= control.rect.left + 0.5)
        assert.ok(control.rect.width >= 44 && control.rect.height >= 44)
        assert.equal(control.glyph.width, 16)
      }
    }
    await capture(`density-hit-${width}-${appearance}-expanded`)
    await tap(history,'Actual expanded History')
    await until('!!document.querySelector("[role=dialog] .mobile-message-tools__records")')
    if(appearance==='light') await capture(`density-hit-${width}-${appearance}-history`)
    await button('关闭通信记录','[role=dialog]')
    await until('!document.querySelector("[role=dialog]")')
    const before = await read('mobileProductScene.facts().calls.filter(c=>c.method==="sdk.submitAgentPrompt").length')
    await tap(send,'Actual expanded Send into the controlled original SDK')
    await until(`mobileProductScene.facts().calls.filter(c=>c.method==='sdk.submitAgentPrompt').length===${before+1}`)
    const call = await read('mobileProductScene.facts().calls.filter(c=>c.method==="sdk.submitAgentPrompt").at(-1)')
    assert.equal(call.params.agentSessionId,original.sid);assert.equal(call.params.expectedRun.runId,original.run.runId);assert.equal(call.params.prompt,draft)
    await until(`document.querySelector(${JSON.stringify(editor)}).textContent===''`)
    assert.equal(await read(`document.querySelector(${JSON.stringify(editor)})===window.originalCaptureEditor`),true)
    result.expandedHits.at(-1).actualInput={method:call.method,agentSessionId:call.params.agentSessionId,runId:call.params.expectedRun.runId,prompt:call.params.prompt,operationId:call.params.operationId}
  }
  const final=await read('mobileProductScene.facts()')
  assert.equal(final.record.selectedSessionId,original.sid);assert.deepEqual(final.record.presentation.identity,original.identity)
  assert.deepEqual(final.sessionIds.find(v=>v.sessionId===original.sid),original.run)
  assert.equal(final.calls.filter(c=>c.method==='sdk.submitAgentPrompt').length,4)
  assert.equal(final.calls.filter(c=>c.method==='sdk.ensureAgentContinuity'||c.method==='agent.open').length,0)
}
