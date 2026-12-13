import assert from 'node:assert/strict'
import { measureResponse } from './response-window.mjs'
import { activate } from '../settings-cli/desktop.mjs'

// Runs only in the private packaged Desktop. All times use the same Renderer clock.
export function watchConversation(entry, region, key, expectedDrafts) {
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
    const found = {}
    if (!activity) return found
    const nodes = document.createTreeWalker(activity, NodeFilter.SHOW_TEXT)
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      if (!node.data.includes('Background conversation record ') || !visible(node.parentElement)) continue
      const preview = node.parentElement.closest('.conversation-reply-observation__preview')
      const owner = node.parentElement.closest(preview ? '[data-captured-reply-observation]' : '.log-turn[data-message-source-key]')
      const kind = preview ? 'preview' : 'body'
      if (!owner?.dataset.messageSourceKey || found[kind]) continue
      const range = new Range()
      for (const match of node.data.matchAll(/Background conversation record \d+\./g)) {
        range.setStart(node, match.index)
        range.setEnd(node, match.index + match[0].length)
        if ([...range.getClientRects()].some(box => box.width && box.height &&
          node.parentElement.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)))) {
          found[kind] = JSON.parse(owner.dataset.messageSourceKey)
          break
        }
      }
    }
    return found
  }
  const controller = new AbortController()
  const { signal } = controller
  // Preserve only fixture row identities. A hidden retained row may already
  // exist before the first click, even when no new read commits by visibility.
  const mounted = new Set([...document.querySelectorAll(region + ' .log-turn[data-message-source-key]')]
    .filter(row => row.textContent.includes('Background conversation record '))
    .map(row => row.dataset.messageSourceKey))
  const initial = { readable: Object.keys(findText()).length > 0, editable: Boolean(editor()) }
  let timing
  let frame
  let inputFrame
  const observed = () => region + ' [data-captured-reply-observation][data-message-source-key="' +
    CSS.escape(JSON.stringify(timing.preview)) + '"]'
  const disclosureEvents = []
  let tracing = false
  for (const type of ['pointerdown', 'pointerup', 'click']) {
    window.addEventListener(type, event => {
      if (!tracing || !event.isTrusted) return
      const toggle = document.querySelector(observed() + ' .conversation-reply-observation__toggle')
      disclosureEvents.push({ type, x: event.clientX, y: event.clientY, target: event.target.getAttribute('class'),
        onToggle: toggle?.contains(event.target), box: toggle?.getBoundingClientRect().toJSON() })
    }, { capture: true, signal })
  }
  window.addEventListener('click', event => {
    if (!event.isTrusted) return
    if (timing) {
      if (event.target.closest(region + ' .tiptap[contenteditable="true"]')) timing.editorClickAt ??= event.timeStamp
      const toggle = event.target.closest(region + ' .conversation-reply-observation__toggle[aria-expanded="false"]')
      if (toggle && toggle.closest('[data-captured-reply-observation]').dataset.messageSourceKey === JSON.stringify(timing.preview)) {
        timing.expandAt = event.timeStamp
      }
      if (timing.expandAt !== undefined && event.target.closest(observed() + ' .conversation-progressive-body__placeholder button')) {
        timing.showAt = event.timeStamp
      }
      return
    }
    if (!event.target.closest(entry)) return
    timing = { clickAt: event.timeStamp, clickHandledAt: performance.now() }
    function observeFrame() {
      if (!timing.body) {
        for (const [kind, source] of Object.entries(findText())) {
          if (timing[kind]) continue
          timing[kind] = source
          timing[kind + 'At'] = performance.now()
          if (kind === 'body') timing.bodyAlreadyMounted = mounted.has(JSON.stringify(source))
        }
      }
      if (timing.editableAt === undefined && editor()) timing.editableAt = performance.now()
      if (!timing.body || timing.editableAt === undefined) frame = requestAnimationFrame(observeFrame)
    }
    frame = requestAnimationFrame(observeFrame)
  }, { capture: true, signal })
  const isEditorEvent = event => event.isTrusted && editor()?.contains(event.target)
  window.addEventListener('keydown', event => {
    if (timing && event.key === key && isEditorEvent(event)) timing.keyAt ??= event.timeStamp
  }, { capture: true, signal })
  window.addEventListener('input', event => {
    if (timing?.keyAt !== undefined && event.data === key && isEditorEvent(event) && timing.inputAt === undefined) {
      timing.inputAt = performance.now()
      function observeDraft() {
        const text = editor()?.textContent
        if (expectedDrafts.includes(text)) { timing.draftAt = performance.now(); timing.draft = text }
        else inputFrame = requestAnimationFrame(observeDraft)
      }
      inputFrame = requestAnimationFrame(observeDraft)
    }
  }, { signal })
  return {
    initial,
    timing: () => timing,
    text() {
      timing.draftCheckAt = performance.now()
      return editor()?.textContent
    },
    toggle() {
      tracing = true
      return observed() + ' .conversation-reply-observation__toggle[aria-expanded="false"]'
    },
    disclosure() {
      const placeholder = observed() + ' .conversation-progressive-body__placeholder button'
      return { placeholder: visible(document.querySelector(placeholder)) ? placeholder : null, timing, disclosureEvents }
    },
    dispose() { controller.abort(); cancelAnimationFrame(frame); cancelAnimationFrame(inputFrame) },
  }
}

// Query only after the two original clicks, so this cannot warm the first visit.
export async function readReplySources(history, { hostId, sessionId }) {
  const started = performance.now()
  const sources = []
  for (const source of ['captured', 'native']) {
    const input = { hostId, agentSessionId: sessionId, source, kind: 'text', query: 'Background conversation record 99.' }
    let page
    try { page = await history.call('agent.history', input) }
    catch (error) { sources.push({ source, error: error.message, keys: [] }); continue }
    assert.deepEqual([page.hostId, page.agentSessionId, page.source], [hostId, sessionId, source])
    const keys = []
    for (const { item } of page.items) {
      if (source === 'captured' && item.kind === 'assistant_message') {
        assert.equal(item.agentSessionId, sessionId)
        keys.push([sessionId, source, item.id])
      } else if (source === 'native' && item.kind === 'assistant-message') {
        keys.push([sessionId, source, page.nativeSource.providerId, page.nativeSource.nativeSessionId, item.id])
      }
    }
    sources.push({ source, revision: page.revision, keys })
  }
  return { elapsedMs: performance.now() - started, sources }
}

export function navigationSample(sample, sessionId, readiness) {
  const { clickAt, previewAt, bodyAt, expandAt, keyAt, inputAt, draftAt } = sample
  assert.ok([clickAt, sample.clickHandledAt, sample.editableAt, keyAt, inputAt, draftAt].every(Number.isFinite),
    'Expected click, editor, key, input and draft observations')
  assert.ok(clickAt <= keyAt && keyAt <= inputAt && inputAt <= draftAt, 'Expected the trusted key, input and draft frame in order')
  const previewFirst = previewAt !== undefined && (bodyAt === undefined || previewAt < bodyAt)
  const first = previewFirst ? previewAt : bodyAt
  assert.ok(Number.isFinite(first) && first >= clickAt, 'Expected a visible record on the original route')
  for (const [record, timestamp] of [[sample.preview, previewAt], [sample.body, bodyAt]]) {
    if (!record && timestamp === undefined) continue
    assert.ok(Array.isArray(record) && Number.isFinite(timestamp), 'Missing reply identity or frame time')
    assert.equal(record[0], sessionId, 'Visible reply belongs to another Session')
    if (readiness) assert.ok(readiness.sources.some(source => source.keys.some(key =>
      JSON.stringify(key) === JSON.stringify(record))), 'Revisit requires the exact reply in the original history before navigation')
  }
  if (expandAt !== undefined) {
    assert.ok(expandAt >= previewAt && bodyAt >= expandAt, 'Explicit expansion must reveal the original body')
    assert.deepEqual(sample.body, sample.preview, 'Expansion revealed another record')
  }
  // These intervals all use the same Renderer clock. A CDP click can spend
  // time waiting for the prior command, focus or a usable hit target.
  const { editableAt, draftCheckAt, editorClickAt } = sample
  const dispatchObserved = [draftCheckAt, editorClickAt].every(Number.isFinite) &&
    editableAt <= draftCheckAt && draftCheckAt <= editorClickAt && editorClickAt <= keyAt
  return {
    clickEventToCaptureMs: sample.clickHandledAt - clickAt,
    readableMs: first - clickAt, readableSource: previewFirst ? 'captured-preview' : 'body',
    previewMs: previewAt === undefined ? null : previewAt - clickAt, preview: sample.preview ?? null,
    bodyMs: bodyAt === undefined || expandAt !== undefined ? null : bodyAt - clickAt, body: sample.body ?? null,
    bodyAlreadyMounted: sample.bodyAlreadyMounted ?? null,
    expansionToBodyMs: expandAt === undefined ? null : bodyAt - expandAt,
    showBodyToFrameMs: sample.showAt === undefined ? null : bodyAt - sample.showAt,
    editableMs: sample.editableAt - clickAt,
    editableToKeyMs: keyAt - editableAt,
    editorDispatch: dispatchObserved ? {
      editableToDraftCheckMs: draftCheckAt - editableAt,
      draftCheckToEditorClickMs: editorClickAt - draftCheckAt,
      editorClickToKeyMs: keyAt - editorClickAt,
    } : null,
    navigationClickToScriptedInputMs: draftAt - clickAt,
    keyToInputMs: inputAt - keyAt, keyToDraftFrameMs: draftAt - keyAt,
  }
}

export function verifyRevisits(receipt) {
  for (const route of [receipt.focus, receipt.revisit.focus, receipt.revisit.space]) {
    assert.ok(!route.mouseFailure, route.mouseFailure)
    assert.ok(!route.disclosureFailure, route.disclosureFailure?.message)
    assert.ok(route.body && (Number.isFinite(route.bodyMs) || Number.isFinite(route.expansionToBodyMs)),
      'A reply preview alone cannot certify a readable body')
  }
}

export async function measureConversationNavigation({ renderer, monitor, click, waitFor, opened, readRun, readSources, receipt }) {
  const { sessionId, tabId, regionId } = opened
  const original = await readRun()
  assert.ok(original.pid > 0 && original.id === opened.runId && original.state.type === 'running')
  async function reveal(route, result) {
    const toggle = await renderer.evaluate('chatNavigation.toggle()')
    const clicked = await click(toggle, 'chatNavigation.timing().body')
    const mouse = await renderer.evaluate('chatNavigation.disclosure()')
    result.mouse = mouse.disclosureEvents
    if (clicked === false) {
      assert.ok(mouse.timing.body && mouse.timing.expandAt === undefined && !mouse.disclosureEvents.length,
        'Only a body observed before any pointer event can replace the disclosure')
      return mouse.timing
    }
    if (mouse.timing.expandAt === undefined) {
      result.mouseFailure = 'No trusted click reached the original disclosure'
      assert.ok(!mouse.timing.body, result.mouseFailure)
      result.diagnosticInput = 'Enter'
      await activate(renderer, '[...document.querySelectorAll(' + JSON.stringify(toggle) + ')]')
    }
    const shown = mouse.timing.body ? mouse : await waitFor(`${route}: original expanded body`, async () => {
      const state = await renderer.evaluate('chatNavigation.disclosure()')
      return (state.timing.body || state.placeholder) && state
    })
    if (!shown.timing.body) await click(shown.placeholder)
    const expanded = shown.timing.body ? shown.timing : await waitFor(`${route}: original body after reveal`, () =>
      renderer.evaluate('(() => { const s = chatNavigation.timing(); return s?.body && s })()'))
    assert.ok(Number.isFinite(expanded.expandAt), 'Expected a trusted click on the matching disclosure')
    return expanded
  }

  let draft = ''
  const visits = []
  async function visit(route, key, output, readiness) {
    const entry = route === 'focus' ? `button.focus-context[data-session-id="${sessionId}"]` : `button.workbench-tab[data-workbench-tab-id="${tabId}"]`
    if (route === 'focus') await click('button.surface-navigation__focus')
    const region = `[data-workbench-region-id="${regionId}"]`
    const expectedDrafts = Array.from({ length: draft.length + 1 }, (_, i) => draft.slice(0, i) + key + draft.slice(i))
    const initial = await renderer.evaluate(`(globalThis.chatNavigation = (${watchConversation})(
      ${JSON.stringify(entry)}, ${JSON.stringify(region)}, ${JSON.stringify(key)}, ${JSON.stringify(expectedDrafts)})).initial`)
    const commands = {}
    const result = { probeCommandMs: commands }
    output[route] = result
    let failed = false
    try {
      assert.deepEqual(initial, { readable: false, editable: false }, `${route} starts with the original conversation out of view`)
      // Probe clock only. Keep command round trips separate from trusted
      // event timestamps, including time spent in the polling helper.
      const timed = async (name, action) => {
        const start = performance.now()
        try { return await action() }
        finally { commands[name] = performance.now() - start }
      }
      await measureResponse(monitor, result, async () => {
        await timed('entryClick', () => click(entry))
        await timed('waitEditable', () => waitFor(`${route}: original Composer editable`, () => renderer.evaluate('chatNavigation.timing()?.editableAt')))
        assert.equal(await timed('draftCheck', () => renderer.evaluate('chatNavigation.text()')), draft, `${route}: same draft owner`)
        await timed('editorClick', () => click(region + ' .tiptap[contenteditable="true"]'))
        const code = `Key${key.toUpperCase()}`
        const windowsVirtualKeyCode = key.toUpperCase().charCodeAt(0)
        await timed('keyDown', () => renderer.call('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text: key }))
        await timed('keyUp', () => renderer.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode }))
        await waitFor(`${route}: original conversation readable and key applied to the visible draft`, () => renderer.evaluate(
          '(() => { const s = chatNavigation.timing(); return (s?.preview || s?.body) && s.draftAt })()'))
      })
      // A native body can replace the preview while the metrics cross CDP.
      const sample = await renderer.evaluate('chatNavigation.timing()')
      draft = sample.draft
      Object.assign(result, navigationSample(sample, sessionId, readiness))
      visits.push({ clickAt: sample.clickAt, result })
      // Preserve both first clicks. Measure any subsequent disclosure separately.
      if ((route === 'focus' || readiness) && !sample.body) {
        try {
          const expanded = await reveal(route, result)
          Object.assign(result, navigationSample(expanded, sessionId, readiness))
        } catch (error) {
          result.disclosureFailure = { message: error.message, state: await renderer.evaluate('chatNavigation.disclosure()') }
        }
      }
      const current = await readRun()
      assert.deepEqual([current.id, current.pid, current.state.type], [original.id, original.pid, 'running'], `${route}: original Run and process`)
      await click('button[aria-label^="Space: show terminal"]')
      await opened.leaveConversation()
    } catch (error) {
      failed = true
      // Keep failure evidence separate from validated visits. Never copy draft content.
      try {
        const sample = await renderer.evaluate('chatNavigation.timing()')
        result.partial = Object.fromEntries(Object.entries(sample ?? {}).filter(([key, value]) =>
          key.endsWith('At') && Number.isFinite(value)))
      } catch (cause) { result.observationError = String(cause) }
      throw error
    } finally {
      try { await renderer.evaluate('chatNavigation.dispose()') }
      catch (cause) {
        if (!failed) throw cause
        result.disposeError = String(cause)
      }
    }
  }
  await visit('space', 'a', receipt)
  await visit('focus', 'b', receipt)
  receipt.beforeRevisit = { ...await readSources(), explicitlyExpanded: receipt.focus.expansionToBodyMs !== null }
  receipt.revisit = {}
  await visit('focus', 'c', receipt.revisit, receipt.beforeRevisit)
  await visit('space', 'd', receipt.revisit, receipt.beforeRevisit)
  verifyRevisits(receipt)
  return visits
}
