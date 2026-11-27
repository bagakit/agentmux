const assert = require('node:assert/strict')

module.exports = async function exerciseAgentMentions({ win, read, until, settle, click, capture, result }) {
  const cdp = win.webContents.debugger
  const options = '.composer__suggestions [role="group"][aria-label="Agents"] [role="option"]'
  const visible = selector => `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(node => node.getBoundingClientRect().width && !node.closest('[inert],[hidden]'))`
  const rows = () => read(`Array.from(document.querySelectorAll(${JSON.stringify(options)})).map(node => ({text:node.textContent, pinned:!!node.querySelector('[aria-label="Pinned"]'), time:node.querySelector('time')?.dateTime ?? null, focused:node === document.activeElement}))`)
  const key = async (name, code, modifiers = 0) => {
    for (const type of ['keyDown','keyUp']) await cdp.sendCommand('Input.dispatchKeyEvent', { type, key:name, code:name,
      windowsVirtualKeyCode:code, nativeVirtualKeyCode:code, modifiers, ...(type === 'keyDown' && name === 'Enter' ? {text:'\r'} : {}) })
    await settle()
  }
  await until('the original mention facts are ready', () => read('Boolean(window.agentMentionsProof)'))
  const {at, recap} = await read('({at:window.agentMentionsProof.at, recap:window.agentMentionsProof.recap})')
  const original = await read('window.agentMentionsProof.drafts().working')
  const prepare = async (editor, text) => {
    await until('the original editor is editable', () => read(`Boolean(${visible(editor)}?.isContentEditable)`))
    await read(`${visible(editor)}.editor.commands.focus('end')`)
    await until('the original editor has the insertion caret', () => read(`document.activeElement === ${visible(editor)}`))
    await cdp.sendCommand('Input.insertText', {text})
    await until('the exact Agent suggestions are painted', async () => (await rows()).length > 0)
  }
  const contents = editor => read(`({ text:${visible(editor)}.textContent, doc:${visible(editor)}.editor.getJSON(), focus:document.activeElement === ${visible(editor)} })`)
  const verifyInsertion = async (editor, id, prefix) => {
    await until('chosen semantic reference returns focus to the same draft', async () => {
      const value = await contents(editor)
      return value.focus && JSON.stringify(value.doc).includes('amux://agent/' + id) && value.text.includes(prefix)
    })
    const value = await contents(editor)
    const refs = value.doc.content.flatMap(paragraph => paragraph.content ?? []).filter(node => node.type === 'toolReference').map(node => node.attrs.reference)
    assert.deepEqual(refs, ['amux://agent/' + id])
    return refs[0]
  }
  async function twoChoices(editor, mode) {
    await prepare(editor, ' @发布核查')
    await until('two original same-name Agents appear', async () => (await rows()).length === 2)
    const candidates = await rows()
    assert.ok(candidates.every(row => row.text.includes('发布核查')))
    assert.ok(candidates[0].text.includes(recap) && candidates[0].text.includes('reading'))
    assert.ok(candidates[0].pinned)
    assert.equal(candidates[0].time, new Date(at).toISOString())
    assert.ok(candidates[1].text.includes('interrupted') && !candidates[1].text.includes(recap))
    assert.equal(candidates[1].time, null)
    assert.equal(candidates[1].pinned, false)
    await key('Tab', 9)
    assert.ok((await rows())[0].focused)
    await capture(mode + '-pinned.png', 'Tab focuses the original pinned Agent, with exact activity and its recap')
    await key('Tab', 9)
    assert.ok((await rows())[1].focused)
    await key('Tab', 9, 8)
    assert.ok((await rows())[0].focused, 'Reverse Tab returns to the first original Agent')
    await key('Tab', 9)
    await capture(mode + '-other.png', 'The second Agent has its own identity without borrowed activity or recap')
    await key('Enter', 13)
    return candidates
  }
  result.boundary = 'Production App and two composer consumers, isolated Electron. Typed local observations supply the two same-name Agents. No CLI or Provider is contacted.'
  await until('Focus shows the original message owner', () => read(`Boolean(${visible('.focus-context[data-session-id="working"]')})`))
  await click('.global-focus-surface:not([hidden]) button.focus-context[data-session-id="working"]')
  win.setContentSize(1100, 780)
  await read('window.unifiedFocusProof.theme("dark")')
  const composer = '.global-session-workspace [contenteditable="true"][role="textbox"]'
  result.sessionChoices = await twoChoices(composer, 'session-dark')
  result.sessionReference = await verifyInsertion(composer, 'interrupted', original)
  const submitted = await read('window.agentMentionsProof.drafts().working')
  const launcher = '.global-focus-surface:not([hidden]) .focus-project-launcher-button'
  await click(launcher)
  await until('the Focus project launcher opens its original workface', () => read(`Boolean(${visible('[data-focus-project-launcher]')})`))
  const input = '[data-focus-project-launcher] [contenteditable="true"][role="textbox"]'
  win.setContentSize(520, 800)
  await read('window.unifiedFocusProof.theme("light")')
  await prepare(input, 'Compare @reading')
  await until('only the original exact ID matches', async () => (await rows()).length === 1)
  await capture('launcher-light-single.png', 'One selectable Agent can be inserted directly by Tab')
  await key('Tab', 9)
  result.launcherReference = await verifyInsertion(input, 'reading', 'Compare')
  await prepare(input, ' @发布核查')
  await until('the launcher resolves the same two original identities', async () => (await rows()).length === 2)
  await key('Tab', 9, 8)
  assert.ok((await rows())[1].focused, 'Reverse Tab from the Launcher goes to the last result')
  await capture('launcher-light-other.png', 'Reverse Tab targets the unpinned Agent in a narrow Launcher')
  await key('Escape', 27)
  assert.ok((await contents(input)).focus)
  await prepare(input, ' @发布核查')
  await until('the launcher opens two choices before a live ranking change', async () => (await rows()).length === 2)
  await key('Tab', 9)
  const before = await rows()
  assert.ok(before[0].focused && before[0].text.includes('reading'))
  await read('window.agentMentionsProof.promoteOther()')
  await until('the other Agent moves ahead in the same open query', async () => (await rows())[0]?.text.includes('interrupted'))
  const after = await rows()
  const focus = await read('({tag:document.activeElement.tagName, role:document.activeElement.getAttribute("role"), context:document.activeElement.querySelector(".composer__suggestion-context")?.textContent})')
  await capture('launcher-light-reordered.png', 'Another Agent receives a pin and recent activity while the original choice is focused')
  await key('Enter', 13)
  const draft = await contents(input)
  const references = draft.doc.content.flatMap(paragraph => paragraph.content ?? []).filter(node => node.type === 'toolReference').map(node => node.attrs.reference)
  result.reorder = {before, after, focus, references, draftFocused:draft.focus}
  assert.ok(after[1].focused, 'Original Agent must retain focus after reorder. Active element: ' + JSON.stringify(focus))
  assert.deepEqual(references, ['amux://agent/reading', 'amux://agent/reading'])
  assert.equal(draft.focus, true)
  assert.equal(await read('window.agentMentionsProof.drafts().working'), submitted)
  result.passed = true
}
