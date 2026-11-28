import assert from 'node:assert/strict'

// Runs only in the private packaged Desktop. All times use the same Renderer clock.
function watchConversation(entry, region, expectedDrafts) {
  const visible = element => element?.checkVisibility({
    visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true
  }) && !element.closest('[hidden],[inert]')
  const target = selector => {
    const matches = [...document.querySelectorAll(`${region} ${selector}`)].filter(visible)
    return matches.length === 1 ? matches[0] : undefined
  }
  const editor = () => {
    const element = target('.tiptap[contenteditable="true"]')
    const box = element?.getBoundingClientRect()
    if (box?.width && box.height && element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))) return element
  }
  const findText = () => {
    const activity = target('[data-agent-surface-mode="activity"] .activity-feed')
    if (!activity) return false
    const nodes = document.createTreeWalker(activity, NodeFilter.SHOW_TEXT)
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      if (!node.data.includes('Background conversation record ') || !visible(node.parentElement)) continue
      const range = new Range()
      for (const match of node.data.matchAll(/Background conversation record \d+\./g)) {
        range.setStart(node, match.index)
        range.setEnd(node, match.index + match[0].length)
        if ([...range.getClientRects()].some(box => box.width && box.height &&
          node.parentElement.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)))) {
          return node.parentElement.closest('.conversation-reply-observation__preview') ? 'captured-preview' : 'body'
        }
      }
    }
    return false
  }
  const controller = new AbortController()
  const { signal } = controller
  const initial = { readable: Boolean(findText()), editable: Boolean(editor()) }
  let timing
  let frame
  let inputFrame
  window.addEventListener('click', event => {
    if (timing || !event.isTrusted || !event.target.closest(entry)) return
    timing = { clickAt: event.timeStamp, clickHandledAt: performance.now() }
    function observeFrame() {
      if (timing.readableAt === undefined) {
        const source = findText()
        if (source) { timing.readableAt = performance.now(); timing.readableSource = source }
      }
      if (timing.editableAt === undefined && editor()) timing.editableAt = performance.now()
      if (timing.readableAt === undefined || timing.editableAt === undefined) frame = requestAnimationFrame(observeFrame)
    }
    frame = requestAnimationFrame(observeFrame)
  }, { capture: true, signal })
  const isEditorEvent = event => event.isTrusted && editor()?.contains(event.target)
  window.addEventListener('keydown', event => {
    if (timing && event.key.length === 1 && isEditorEvent(event)) timing.keyAt ??= event.timeStamp
  }, { capture: true, signal })
  window.addEventListener('input', event => {
    if (timing?.keyAt !== undefined && isEditorEvent(event) && timing.inputAt === undefined) {
      function observeDraft() {
        if (expectedDrafts.includes(editor()?.textContent)) timing.inputAt = performance.now()
        else inputFrame = requestAnimationFrame(observeDraft)
      }
      inputFrame = requestAnimationFrame(observeDraft)
    }
  }, { signal })
  return {
    initial,
    timing: () => timing,
    text: () => editor()?.textContent,
    dispose() { controller.abort(); cancelAnimationFrame(frame); cancelAnimationFrame(inputFrame) },
  }
}

export async function measureConversationNavigation({ renderer, click, waitFor, opened, readRun, receipt }) {
  const { sessionId, tabId, regionId } = opened
  const original = await readRun()
  assert.ok(original.pid > 0)
  for (const [route, entry, key] of [
    ['space', `button.workbench-tab[data-workbench-tab-id="${tabId}"]`, 'a'],
    ['focus', `button.focus-context[data-session-id="${sessionId}"]`, 'b'],
  ]) {
    if (route === 'focus') await click('button.surface-navigation__focus')
    const region = `[data-workbench-region-id="${regionId}"]`
    const expectedDrafts = route === 'space' ? ['a'] : ['ab', 'ba']
    const initial = await renderer.evaluate(`(globalThis.chatNavigation = (${watchConversation})(
      ${JSON.stringify(entry)}, ${JSON.stringify(region)}, ${JSON.stringify(expectedDrafts)})).initial`)
    try {
      assert.deepEqual(initial, { readable: false, editable: false }, `${route} starts with the original conversation out of view`)
      await renderer.evaluate('productResponseWindow.start()')
      await click(entry)
      await waitFor(`${route}: original Composer editable`, () => renderer.evaluate('chatNavigation.timing()?.editableAt'))
      assert.equal(await renderer.evaluate('chatNavigation.text()'), route === 'space' ? '' : 'a', `${route}: same draft owner`)
      await click(region + ' .tiptap[contenteditable="true"]')
      const code = `Key${key.toUpperCase()}`
      const windowsVirtualKeyCode = key.toUpperCase().charCodeAt(0)
      await renderer.call('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text: key })
      await renderer.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode })
      const sample = await waitFor(`${route}: original conversation readable and key applied to the visible draft`, () => renderer.evaluate(
        '(() => { const sample = chatNavigation.timing(); return sample?.readableAt && sample.inputAt && sample })()'))
      receipt[route] = {
        clickEventToCaptureMs: sample.clickHandledAt - sample.clickAt,
        readableMs: sample.readableAt - sample.clickAt,
        readableSource: sample.readableSource,
        editableMs: sample.editableAt - sample.clickAt,
        navigationClickToScriptedInputMs: sample.inputAt - sample.clickAt,
        keyToDraftFrameMs: sample.inputAt - sample.keyAt,
        renderer: await renderer.evaluate('productResponseWindow.stop()'),
      }
      const current = await readRun()
      assert.deepEqual([current.id, current.pid, current.state.type], [original.id, original.pid, 'running'], `${route}: original Run and process`)
      await click('button[aria-label^="Space: show terminal"]')
      await opened.leaveConversation()
    } finally {
      await renderer.evaluate('chatNavigation.dispose()')
    }
  }
}
