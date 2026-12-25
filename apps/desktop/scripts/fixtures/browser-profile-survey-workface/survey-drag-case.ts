import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WebContentsView, type BrowserWindow } from 'electron'

export async function surveyDragCase({ offlineInputs, phase, directory, window, evaluate, receipt, workspaceId, pageUrl }: {
  offlineInputs: string[] | null; phase: string; directory: string; window: BrowserWindow; evaluate(expression: string): Promise<any>; receipt: any; workspaceId: string; pageUrl: string
}) {
  const until = async <T>(observe: () => Promise<T> | T, timeout = 5000) => {
    const deadline = Date.now() + timeout
    do {
      const current = await observe()
      if (current) return current
      await new Promise(resolve => setTimeout(resolve, 30))
    } while (Date.now() < deadline)
    return null
  }
  const identityPath = join(directory, 'survey-drag-identity.json')
  const identity = phase === 'first'
    ? await evaluate(`profileSurveyNative.prepareSurveyDrag(${JSON.stringify(workspaceId)}, ${JSON.stringify(pageUrl)})`)
    : JSON.parse(await readFile(identityPath, 'utf8'))
  const state = () => evaluate('profileSurveyNative.read()')
  const composition = async (pages: { regionId: string; browserId: string }[]) => {
    const current = await state()
    const tabIds = pages.map(page => {
      const matches = Object.keys(current.tabs).filter(id => current.tabs[id].regions[page.regionId]?.browserId === page.browserId)
      assert.equal(matches.length, 1)
      return matches[0]!
    })
    const zoneId = current.tabs[tabIds[0]!].space.zoneId
    assert.ok(current.surveyCollectedZones[zoneId])
    assert.ok(tabIds.every(id => current.tabs[id].space.zoneId === zoneId))
    assert.equal(new Set(tabIds).size, pages.length)
    return { tabIds, zoneId }
  }
  const group = async () => (await state()).layouts[identity.workspaceId]?.groups.find((group: { id: string }) => group.id === identity.groupId)
  const selector = (tab: string) => `[data-survey-zone-id="${identity.zoneId}"] [data-survey-tab-id="${tab}"]`
  const visibleOrder = () => evaluate(`[...document.querySelectorAll(${JSON.stringify(`[data-survey-zone-id="${identity.zoneId}"] [data-survey-tab-id]`)})].map(node => node.dataset.surveyTabId)`)
  const recentRows = () => evaluate(`[...document.querySelectorAll('.survey-page-list > :is(.survey-list-item, .survey-list-group)')].map(row =>
    row.dataset.surveyPageOrder ?? row.dataset.surveyListGroup ?? row.querySelector('[data-survey-zone-id]').dataset.surveyZoneId)`)
  const clickSurvey = async () => evaluate(`[...document.querySelectorAll('button')].find(node => node.getAttribute('aria-label') === 'Survey: browse and explore').click()`)
  if (phase === 'restart' && (await state()).mainSurface !== 'survey') await clickSurvey()
  assert.ok(await until(async () => (await visibleOrder()).length === 3), 'Original multi-Tab research must render')
  const nativePage = () => window.contentView.children.find((view): view is WebContentsView => view instanceof WebContentsView &&
    view.getVisible() && view.webContents.getURL() === pageUrl + '?tab=two')
  assert.ok(await until(nativePage), 'The original selected Browser must be visibly mounted')
  const contents = window.webContents
  const mouse = async (type: string, point: { x: number; y: number }, pressed: boolean, modifiers = 0) => {
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type, modifiers, ...point, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }), buttons: pressed ? 1 : 0
    })
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  }
  const clickAt = async (at: { x: number; y: number }, modifiers = 0) => {
    await mouse('mouseMoved', at, false)
    await mouse('mousePressed', at, true, modifiers)
    await mouse('mouseReleased', at, false, modifiers)
  }
  const taskButton = async (query: string, text?: string, operation?: string) => {
    const position = await until(() => evaluate(`(() => {
      const button = [...document.querySelectorAll(${JSON.stringify(query)})].find(n =>
        !n.disabled && (${operation === undefined} ||
          n.closest('.survey-task-entry')?.querySelector('.survey-task small:last-child')?.textContent === ${JSON.stringify(operation ?? '')}) &&
        (${text === undefined} || n.textContent.trim() === ${JSON.stringify(text ?? '')}))
      if (!button) return null
      button.scrollIntoView({ block: 'nearest' })
      const r = button.getBoundingClientRect()
      return r.width && r.height && { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })()`))
    assert.ok(position, operation ?? text ?? query)
    await clickAt(position)
  }
  const primary = process.platform === 'darwin' ? 4 : 2
  const key = async (key: string, virtual: number, code = key, modifiers = 0) => {
    // Include the character event for an unmodified Return so native button activation is exercised.
    const enter = key === 'Enter' && !modifiers
    for (const type of [enter ? 'keyDown' : 'rawKeyDown', 'keyUp']) await contents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type, key, code, modifiers, windowsVirtualKeyCode: virtual, ...(type === 'keyDown' ? { text: '\r' } : {})
    })
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  }
  const rows = '.survey-task-list .survey-task'
  const oldest = '.survey-task-entry:last-of-type'
  const taskName = 'Reading list A'
  const operationsInView = (): Promise<(string | null)[]> =>
    evaluate(`[...document.querySelectorAll('${rows}')].map(row => row.querySelector('small:last-child')?.textContent ?? null)`)
  const searchTasks = '[aria-label="Search tasks"]'
  const focusedTask = () => evaluate(`document.activeElement.matches('${rows}') ?
    document.activeElement.querySelector('small:last-child')?.textContent ?? null : false`)
  const visitByKeyboard = async (operation: string, marker?: string, checkReply?: () => Promise<void>) => {
    assert.equal(await focusedTask(), operation)
    await key('Enter', 13)
    assert.ok(await until(() => evaluate(`document.querySelector('.survey-receipt-meta p:nth-of-type(2)')?.textContent.split(' · ').at(-1) === ${JSON.stringify(operation)}`)),
      'Return must open the focused original request')
    if (marker) assert.equal(await evaluate(`document.querySelector('.survey-derive-receipt .survey-task-identity')?.textContent.trim()`), marker)
    await checkReply?.()
    await key('Escape', 27)
    assert.ok(await until(async () => await focusedTask() === operation), 'Escape returns to the same task in the list')
  }
  const taskCount = async (count: string) => {
    const summary = await evaluate(`document.querySelector('.survey-task-summary [role="status"]')?.textContent`)
    assert.equal(summary?.split(' · ')[0], count)
  }
  const taskText = async (label: 'Task name' | 'Search tasks', text: string) => {
    const input = `[aria-label="${label}"]`
    assert.ok(await until(() => evaluate(`(() => {
      const field = document.querySelector('${input}')
      if (!field || field.disabled) return false
      field.scrollIntoView({block:'nearest'})
      field.focus()
      field.select()
      return document.activeElement === field
    })()`)), label)
    if (text) await contents.debugger.sendCommand('Input.insertText', { text })
    else await key('Backspace', 8)
    assert.ok(await until(() => evaluate(`document.querySelector('${input}')?.value === ${JSON.stringify(text)}`)), label)
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  }
  const findRenamedTask = async (operation: string, total: number) => {
    await taskText('Search tasks', 'rEADING lIST a')
    assert.ok(await until(async () => (await operationsInView()).length === 1), 'The renamed task must be searchable regardless of case')
    assert.deepEqual(await operationsInView(), [operation])
    assert.equal(await evaluate(`document.querySelector('${rows} strong')?.textContent`), taskName)
    await taskCount('1 / ' + total)
  }
  const taskViews = '.survey-task-views button'
  const bulk = (action: string) => taskButton('.survey-task-bulk button', action)
  const selectTask = (operation: string) => taskButton('.survey-task-entry input[type=checkbox]', undefined, operation)
  const selectVisible = () => taskButton('.survey-task-bulk input[type=checkbox]')
  const checkedTasks = () => evaluate(`[...document.querySelectorAll('.survey-task-entry input[type=checkbox]:checked')].map(box =>
    box.closest('.survey-task-entry').querySelector('.survey-task small:last-child')?.textContent).sort()`)
  const taskView = async (name: 'Active' | 'Archived') => {
    const selected = () => evaluate(`document.querySelector('${taskViews}[aria-pressed=true]')?.textContent.trim().startsWith('${name}')`)
    if (!await selected()) await taskButton(taskViews + '[aria-pressed=false]')
    assert.ok(await until(selected), name)
  }
  // Check the saved operation, not its current position. A draft is never a bulk target.
  const organized = async (expected: Record<string, 'pinned' | 'active' | 'archived'>) => {
    const read = () => evaluate(`[...document.querySelectorAll('.survey-task-entry')].flatMap(row => {
      const operation = row.querySelector('.survey-task small:last-child')?.textContent
      const box = row.querySelector('input[type=checkbox]')
      return operation || box ? [[operation, row.dataset.organization, box?.checked]] : []
    })`)
    const result = await until(async () => {
      const entries: [string, string, boolean][] = await read()
      return entries.length === Object.keys(expected).length &&
        entries.every(([id, state, checked]) => expected[id] === state && checked === false) && entries
    })
    assert.ok(result, JSON.stringify({ expected, observed: await read() }))
    assert.deepEqual(Object.fromEntries(result), expected)
    return result.map(([id]) => id)
  }
  if (phase === 'restart') {
    assert.deepEqual((await group()).tabOrder, identity.order, 'Core must restore the original saved order')
    assert.deepEqual(await visibleOrder(), identity.visibleOrder)
    assert.deepEqual((await state()).surveySelection, identity.selection)
    assert.deepEqual(await composition(identity.pages), identity.composed, 'Original merged Tab, Region and Browser identities survive restart')
    assert.deepEqual((await state()).surveyPageReferences, [])
    assert.deepEqual(await evaluate('profileSurveyNative.surveyGroups()'), identity.groups)
    assert.deepEqual(await recentRows(), identity.recentRows)
    assert.equal(await evaluate(`document.querySelector('.survey-list-view button[aria-pressed=true]').textContent.trim()`), 'Recent')
    const frame = async (scene: string) => {
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      const file = 'restart-' + scene + '.png', pixels = await window.capturePage()
      await writeFile(join(directory, file), pixels.toPNG())
      receipt.frames.push({ file, scene, size: pixels.getSize() })
    }
    const open = async (selector: string) => {
      assert.ok(await until(() => evaluate(`(() => {
        const node = document.querySelector(${JSON.stringify(selector)})
        if (!node) return false
        node.click()
        return true
      })()`)), selector)
    }
    const tools = '[aria-label="Review Derive tasks"]'
    assert.equal(await evaluate(`!!document.querySelector('.survey-derive-workspace:not([hidden])')`), false)
    await open(tools)
    if (identity.tasks.length === 1) await open('[aria-label="Choose Derive task"]')
    if (identity.tasks.length > 1) {
      const [newer, older] = identity.tasks
      contents.debugger.attach('1.3')
      try {
        await organized({ [older]: 'pinned' })
        assert.equal(await evaluate(`document.querySelector('${taskViews}[aria-pressed=true]').textContent.trim()`), 'Active 1')
        await frame('derive-pinned')
        await taskView('Archived')
        await organized({ [newer]: 'archived' })
        assert.equal(await evaluate(`document.querySelector('${taskViews}[aria-pressed=true]').textContent.trim()`), 'Archived 1')
        await frame('derive-archived')
        await taskButton('.survey-task-links button', 'Restore', newer)
        await organized({})
        await taskView('Active')
        assert.deepEqual(await organized({ [older]: 'pinned', [newer]: 'active' }), [older, newer])
        await frame('derive-restored')
        await selectTask(older)
        await bulk('Unpin')
        await organized({ [newer]: 'active', [older]: 'active' })
        receipt.recoveredOrganization = { pinned: older, archived: newer, normalized: await operationsInView() }
      } finally { contents.debugger.detach() }
    }
    assert.ok(await until(() => evaluate(`document.querySelectorAll('${rows}').length === ${identity.tasks.length}`)),
      await evaluate(`document.querySelector('.survey-derive-workspace')?.textContent`))
    const operations = await operationsInView()
    assert.deepEqual(operations, identity.tasks, 'Only submitted tasks return, newest first')
    // Only the first process has a loopback endpoint. Its two submitted operations identify this scenario.
    if (identity.tasks.length > 1) {
      assert.equal(identity.renamedTask, operations.at(-1))
      assert.ok(await evaluate(`document.querySelector('${oldest} .survey-task')?.textContent.includes(${JSON.stringify(taskName)})`))
      contents.debugger.attach('1.3')
      try {
        await findRenamedTask(identity.renamedTask, operations.length)
        await frame('derive-search')

        // Search in the new Renderer before a preview or receipt can populate any task content.
        const fullText = '[aria-label="Search full text"]'
        const quickMiss = async (phrase: string) => {
          assert.ok(await until(() => evaluate(`document.querySelector('${fullText}')?.getAttribute('aria-pressed') === 'false' &&
            document.querySelector('${searchTasks}')?.value === ${JSON.stringify(phrase)} && !document.querySelector('${rows}')`)),
            'Quick search must exclude restored content while retaining the query')
        }
        const findContent = async (phrase: string, expected: string, enable = false) => {
          await taskText('Search tasks', phrase)
          if (enable) {
            await quickMiss(phrase)
            await frame('derive-search-hint')
            await taskButton(fullText)
          }
          const ready = await until(() => evaluate(`(() => {
            const hit = document.querySelector('.survey-task-hit')
            return document.querySelector('${fullText}')?.getAttribute('aria-pressed') === 'true' &&
              document.querySelector('.survey-task-list')?.getAttribute('aria-busy') === 'false' &&
              hit?.checkVisibility() && hit.textContent.includes(${JSON.stringify(phrase)})
          })()`), 12000)
          assert.ok(ready, 'Wait for a visible matching passage: ' + phrase)
          const matches = await operationsInView()
          assert.deepEqual(matches, [expected], 'Only the original operation owns this passage')
          return matches[0]
        }
        const request = await findContent('Compare the four original pages', identity.renamedTask, true)
        await frame('derive-search-request')
        // Move to the other task on this Agent before searching the older task's answer.
        const other = await findContent('List the open questions', identity.tasks[0])
        const reply = 'Reviewed the original pages'
        const answer = await findContent(reply, identity.renamedTask)
        assert.ok(await evaluate(`(() => {
          const key = document.querySelector('.survey-task-open-hint kbd')
          const row = key?.closest('.survey-task')
          return key?.checkVisibility() && key.textContent === 'Enter' &&
            key.getBoundingClientRect().right <= row.getBoundingClientRect().right
        })()`), 'The original task shows its keyboard action beside the reply match')
        await frame('derive-search-answer')
        await key('ArrowDown', 40)
        await visitByKeyboard(identity.renamedTask, undefined, async () => {
          assert.ok(await until(() => evaluate(`document.querySelector('.survey-derive-answer mark')?.textContent === ${JSON.stringify(reply)} &&
            document.querySelector('.survey-derive-answer .survey-derive-citation')?.checkVisibility()`)), 'Reopen the verified reply with its match and intact citation')
          await frame('derive-search-original')
        })
        assert.equal(await evaluate(`document.querySelector('${searchTasks}').value`), reply)
        await taskButton(fullText)
        await quickMiss(reply)
        receipt.restoredSearch = { request, other, answer }
        await taskText('Search tasks', '')
        assert.ok(await until(async () => (await operationsInView()).length === operations.length))
        assert.deepEqual(await operationsInView(), operations)
        await taskCount('2 tasks')
        await key('ArrowDown', 40)
        assert.equal(await focusedTask(), operations[0])
        await key('ArrowDown', 40)
        assert.equal(await focusedTask(), identity.renamedTask)
        await key('ArrowUp', 38)
        assert.equal(await focusedTask(), operations[0])
        await key('End', 35)
        assert.equal(await focusedTask(), identity.renamedTask)
        await key('p', 80, 'KeyP')
        assert.ok(await until(() => evaluate(`document.querySelector('${oldest} .survey-task-preview')?.textContent === 'Compare the four original pages.'`)))
        assert.equal(await evaluate(`document.querySelectorAll('.survey-task-preview').length`), 1)
        await frame('derive-keys-preview')
        await key('p', 80, 'KeyP')
        assert.equal(await evaluate(`document.querySelectorAll('.survey-task-preview').length`), 0)
        await visitByKeyboard(identity.renamedTask)
        await frame('derive-keys-return')
        receipt.restoredKeys = { preview: identity.renamedTask, returned: await focusedTask() }
      } finally { contents.debugger.detach() }
    }
    await open(oldest + ' .survey-task-toggle')
    assert.ok(await until(() => evaluate(`document.querySelector('.survey-task-preview')?.textContent === 'Compare the four original pages.'`)))
    await evaluate(`document.querySelector('.survey-task-preview').scrollIntoView({ block: 'nearest' })`)
    await frame('derive-tasks')
    const browser = nativePage()!
    const file = 'restart-derive-native.png'
    await writeFile(join(directory, file), (await browser.webContents.capturePage()).toPNG())
    receipt.deriveNative = { file, content: browser.webContents.id, bounds: browser.getBounds() }
    await open(oldest + ' .survey-task')
    const receiptState = () => evaluate(`document.querySelector('.survey-derive-receipt [data-delivery]')?.dataset.delivery`)
    assert.ok(await until(receiptState), await evaluate(`document.querySelector('.survey-derive-workspace')?.textContent`))
    assert.equal(await evaluate(`document.querySelector('.survey-receipt-question')?.textContent`), 'Compare the four original pages.')
    assert.equal(await evaluate(`document.querySelectorAll('.survey-derive-references li').length`), 4)
    assert.equal(await evaluate(`document.querySelectorAll('.survey-derive-source').length`), 0)
    assert.ok(await evaluate(`document.querySelector('.survey-receipt-meta')?.textContent.includes(${JSON.stringify(identity.tasks.at(-1))})`))
    const restored = await receiptState()
    if (identity.tasks.length > 1) {
      assert.equal(restored, 'accepted')
      assert.equal(await evaluate(`document.querySelector('.survey-receipt-head h3')?.textContent`), taskName)
      const answer = await until(() => evaluate(`document.querySelector('.survey-derive-answer p')?.textContent ||
        document.querySelector('.survey-derive-check button')?.textContent`))
      receipt.restoredAnswer = answer
      assert.equal(answer, 'Reviewed the original pages [2].')
    } else assert.ok(['waiting', 'retained', 'unconfirmed'].includes(restored))
    await frame('derive-receipt')
    await open(identity.tasks.length > 1 ? '.survey-derive-citation' : '.survey-derive-references li:nth-child(2) summary')
    assert.ok(await evaluate(`document.querySelector('.survey-derive-references li:nth-child(2) details[open]')?.textContent.includes('?tab=three')`))
    await frame('derive-source')
    assert.deepEqual((await state()).surveySelection, identity.selection)
    receipt.restoredDerive = { operations, restored, sources: 4 }
    if (operations.length > 1) {
      const actions = '.survey-history-actions'
      await open(actions + ' button')
      await frame('derive-remove')
      await open(actions + ' button:last-child')
      assert.equal(await receiptState(), restored)
      await open(actions + ' button')
      await open(actions + ' button')
      assert.ok(await until(() => evaluate(`document.querySelectorAll('${rows}').length === 1`)))
      assert.equal(await evaluate(`document.querySelector('${rows} small:last-child')?.textContent`), operations[0])
      receipt.removedFromHistory = operations[1]
    }
    await open('[aria-label="Hide Derive"]')
    // The two recovered background Browsers are disposable fixture resources.
    // Verify both actual close receipts on the native client (preview has no durable disk ACK).
    for (const id of [identity.tabs[0], identity.tabs[2]]) await evaluate(`document.querySelector(${JSON.stringify(selector(id))}).dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))`)
    assert.ok(await until(() => evaluate('document.querySelectorAll(".survey-tab-cell input:checked").length === 2')))
    await evaluate(`document.querySelector('[aria-label="Actions for selected content"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`)
    const clickLabel = async (text: string) => {
      assert.ok(await until(() => evaluate(`(() => { const node = [...document.querySelectorAll('button,[role=menuitem]')].find(n => (n.querySelector(':scope > span') ?? n).textContent === ${JSON.stringify(text)}); if (!node) return false; node.click(); return true })()`)), text)
    }
    await clickLabel('Bookmark and close…')
    await clickLabel('Bookmark and close')
    for (const id of [identity.tabs[0], identity.tabs[2]]) {
      const closed = await until(async () => {
        if (!(await state()).tabs[id]) return true
        await evaluate(`[...document.querySelectorAll('.confirmation-dialog button')].find(n => n.textContent === 'Close')?.click()`)
        return false
      })
      assert.ok(closed, 'The selected Tab must close · ' + JSON.stringify([(await state()).error, await evaluate(`document.querySelector('.confirmation-dialog')?.textContent`)]))
    }
    assert.ok((await state()).tabs[identity.tabs[1]])
    const bookmarks = (await readdir(join(directory, 'workspace'))).filter(name => name.endsWith('.webloc'))
    assert.equal(bookmarks.length, 2)
    const addresses = await Promise.all(bookmarks.map(file => readFile(join(directory, 'workspace', file), 'utf8')))
    for (const tab of ['one', 'three']) assert.ok(addresses.some(text => text.includes(pageUrl + '?tab=' + tab)))
    receipt.batchClosed = bookmarks.length
    await evaluate('profileSurveyNative.loseNextSurveyAttachment()')
    await evaluate(`document.querySelector('[aria-label="New webpage"]').click()`)
    const recovered = () => evaluate(`(() => {
      const { surveySelection: selected, tabs, surveyPageReferences: pages } = profileSurveyNative.read()
      const surface = Object.values(tabs).map(tab => tab.regions[selected?.regionId]).find(Boolean)
      return { selected, surface, pages, error: document.querySelector('.survey-error')?.textContent }
    })()`)
    const held = await until(async () => {
      const value = await recovered()
      return value.error && value.surface?.kind === 'launcher' && value
    })
    assert.ok(held, 'Fault must leave the exact selected page on its Launcher')
    const { browserId, regionId } = held.selected
    const snapshot = () => evaluate(`profileSurveyNative.api.browser.restore(${JSON.stringify(browserId)}, {liveOnly: true, workspaceId: ${JSON.stringify(held.surface.workspaceId)}, mode:'normal', profileId:null, viewport:'responsive'})`)
    const originalPage = await snapshot()
    assert.ok(originalPage.presentationOwnerId && originalPage.navigationId)
    await frame('binding-failed')
    await clickLabel('Show original page')
    assert.ok(await until(async () => (await recovered()).surface?.kind === 'browser'))
    assert.deepEqual((await recovered()).pages, [])
    await frame('binding-shown')
    await clickLabel('Add to Survey')
    assert.ok(await until(async () => (await recovered()).pages.length === 1))
    const finished = await recovered()
    assert.deepEqual(finished.pages, [{ regionId, browserId }])
    assert.deepEqual(finished.selected, held.selected)
    assert.equal(finished.error, undefined)
    for (const page of [finished.surface, await snapshot()]) {
      assert.equal(page.id, browserId)
      assert.equal(page.navigationId, originalPage.navigationId)
      assert.equal(page.presentationOwnerId, originalPage.presentationOwnerId)
      assert.equal(page.profileId, originalPage.profileId)
    }
    await frame('binding-saved')
    receipt.reconnected = { browserId, regionId, navigationId: originalPage.navigationId }
    receipt.recoveredIdentity = identity
    receipt.cases.push({ kind: 'survey-drag', passed: true })
    return
  }

  contents.debugger.attach('1.3')
  const initial = await group(), selection = (await state()).surveySelection
  assert.ok(initial.tabOrder.includes(identity.unrelated))
  assert.deepEqual(await visibleOrder(), identity.tabs)
  const capture = async (name: string) => {
    const file = `first-survey-drag-${name}.png`
    const pixels = await window.capturePage()
    await writeFile(join(directory, file), pixels.toPNG())
    receipt.frames.push({ file, scene: name, size: pixels.getSize() })
  }
  const point = (tab: string) => evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(selector(tab))});
    node.scrollIntoView({block:'nearest'});
    const r = node.getBoundingClientRect();
    return {x: r.left + r.width * .45, y: r.top + r.height * .5};
  })()`)
  const probe = () => evaluate(`(() => {
    const d = window.surveyDragProbe;
    const preview = document.querySelector('.survey-composition-preview');
    const rect = preview?.getBoundingClientRect(), list = document.querySelector('.survey-page-list')?.getBoundingClientRect();
    const target = document.querySelector('[data-tab-order-edge]');
    const overlapping = node => {
      const bounds = node?.getBoundingClientRect();
      return !!rect && !!bounds && rect.top < bounds.bottom && rect.bottom > bounds.top;
    };
    return {active: !!document.querySelector('.survey-page-list[data-dragging]'),
      capture: !!d?.node.hasPointerCapture(d.pointer), pointerOverSource: d?.overSource, x: d?.x,
      preview: !!rect && rect.top >= list.top && rect.bottom <= list.bottom && preview.checkVisibility(),
      edge: target?.dataset.tabOrderEdge,
      overlappingTarget: overlapping(target),
      overlappingIndependent: overlapping(document.querySelector('[data-survey-independent-target]')),
      sidebarRight: document.querySelector('.survey-navigation').getBoundingClientRect().right,
      previewBounds:rect?.toJSON(), viewportHeight:innerHeight};
  })()`)
  const pick = async (tab: string) => {
    await evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector(tab))});
      node.addEventListener('pointerdown', event => { window.surveyDragProbe = {node: node.closest('.survey-page-list'), pointer: event.pointerId} }, {once:true});
      document.addEventListener('pointermove', event => {
        const d = window.surveyDragProbe;
        if (d) Object.assign(d, {x:event.clientX, overSource: event.target === d.node});
      }, {signal: (window.surveyDragProbeController = new AbortController()).signal});
    })()`)
    const target = await point(tab)
    await mouse('mousePressed', target, true)
    await mouse('mouseMoved', {x: target.x + 8, y: target.y}, true)
    const held = await until(async () => { const reading = await probe(); return reading.active && reading })
    assert.ok(held, 'The actual Survey PointerSensor must start the drag')
    receipt.surveyDrag = { started: true }
    assert.equal(held.capture, true, 'The Survey source owns the held pointer')
  }
  const moveFar = async () => {
    const nativeBounds = nativePage()!.getBounds()
    const guest = { x: nativeBounds.x + nativeBounds.width / 2, y: nativeBounds.y + nativeBounds.height / 2 }
    await mouse('mouseMoved', guest, true)
    assert.ok((await probe()).active, 'Crossing the visible Browser must keep the same drag')
    const far = await evaluate('({x: innerWidth - 40, y: innerHeight - 12})')
    await mouse('mouseMoved', far, true)
    const reading = await probe()
    receipt.surveyDrag.far = reading
    assert.ok(reading.active && reading.x > reading.sidebarRight && reading.preview,
      'The same gesture and preview must survive leaving the sidebar')
    assert.equal(reading.edge, undefined, 'Empty external space must not claim an insertion slot')
    return { far, reading }
  }
  const endObservation = () => evaluate('window.surveyDragProbeController.abort()')

  window.setContentSize(1180, 800)
  await evaluate('profileSurveyNative.appearance("light")')
  await pick(identity.tabs[0])
  await moveFar()
  await capture('away-light')
  const sibling = await point(identity.tabs[2])
  await mouse('mouseMoved', sibling, true)
  const insertion = await probe()
  assert.equal(insertion.edge, 'after', 'A sibling Tab must show its insertion edge')
  assert.equal(insertion.overlappingTarget, false, 'The floating preview must not cover the sibling thumbnail or title')
  assert.equal(insertion.overlappingIndependent, false, 'The floating preview must not cover the independent research drop target')
  await capture('insertion-light')
  await mouse('mouseReleased', sibling, false)
  await endObservation()
  const expected = [identity.tabs[1], identity.tabs[2], identity.tabs[0]]
  assert.ok(await until(async () => (await visibleOrder()).join() === expected.join()), 'Dropping a sibling reorders the original Tab')
  const members = new Set(identity.tabs)
  let index = 0
  const order = initial.tabOrder.map((tabId: string) => members.has(tabId) ? expected[index++] : tabId)
  assert.deepEqual((await group()).tabOrder, order, 'The unrelated original slot must stay fixed')
  assert.equal((await group()).activeTabId, initial.activeTabId)
  assert.deepEqual((await state()).surveySelection, selection)
  assert.ok(nativePage(), 'Reordering keeps the original selected native Browser')

  window.setContentSize(880, 580)
  await evaluate('profileSurveyNative.appearance("dark")')
  await pick(identity.tabs[1])
  const { far } = await moveFar()
  await capture('away-dark')
  await mouse('mouseReleased', far, false)
  await endObservation()
  assert.equal((await probe()).active, false)
  assert.deepEqual((await group()).tabOrder, order, 'Out-of-bounds release keeps the order')
  assert.deepEqual((await state()).surveySelection, selection)
  await capture('resting-dark')

  // Two ordinary pages in the actual Scratch workspace. No intermediate move after pickup.
  const center = (query: string, i = 0) => evaluate(`(() => {
    const button = document.querySelectorAll(${JSON.stringify(query)})[${i}]
    if (!button) return null
    const r = button.getBoundingClientRect()
    return {x: r.left + r.width / 2, y: r.top + r.height / 2}
  })()`)
  for (const suffix of ['alpha', 'beta']) await evaluate(`profileSurveyNative.openSurveyUrl(${JSON.stringify(pageUrl + '?page=' + suffix + (offlineInputs ? '&test=PRIVATE_QUEUE' : ''))})`)
  const page = '[data-survey-page-region-id] > .survey-item'
  assert.ok(await until(() => center(page, 1)))
  const originalRows = await recentRows()
  const first = originalRows[0], second = originalRows[1]
  assert.ok(first && second && first !== second)
  const settledRows = async (scene: string) => {
    assert.ok(await until(() => evaluate(`(() => {
      const rows = [...document.querySelectorAll('.survey-page-list > :is(.survey-list-item, .survey-list-group)')]
      return rows.length === 3 && rows.every((row, i) => !row.getAnimations().some(a => a.playState === 'running') &&
        getComputedStyle(row).transform === 'none' && (!i || row.getBoundingClientRect().top >= rows[i - 1].getBoundingClientRect().bottom))
    })()`)), 'Expected separate, stationary rows for ' + scene)
    await capture(scene)
  }
  const firstCenter = await center(page)
  const edge = await evaluate(`(() => {
    const rect = document.querySelector('[data-survey-zone-id]').closest('.survey-list-item').getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.bottom - 3 }
  })()`)
  await mouse('mouseMoved', firstCenter, false)
  await mouse('mousePressed', firstCenter, true)
  await mouse('mouseMoved', edge, true)
  assert.ok(await until(() => evaluate(`document.querySelector('.survey-list-item[data-sort-edge=after]') !== null`)), 'Insert at research edge')
  await capture('recent-insert-dark')
  await mouse('mouseReleased', edge, false)
  assert.deepEqual((await recentRows()).slice(0, 3), [second, identity.zoneId, first])
  await settledRows('recent-mixed-dark')
  // Move the last row into the actual gap, not the body of either neighbor.
  const gap = await evaluate(`(() => {
    const [a,b] = document.querySelectorAll('.survey-page-list > .survey-list-item')
    const upper = a.getBoundingClientRect(), lower = b.getBoundingClientRect()
    return { x: upper.left + 50, y: (upper.bottom + lower.top) / 2 }
  })()`)
  const lastPage = await center(page, 1)
  await mouse('mouseMoved', lastPage, false)
  await mouse('mousePressed', lastPage, true)
  await mouse('mouseMoved', gap, true)
  assert.ok(await until(() => evaluate(`!!document.querySelector('.survey-sortable-page[data-sort-edge=after]')`)))
  await mouse('mouseReleased', gap, false)
  assert.deepEqual(await recentRows(), [second, first, identity.zoneId])
  await settledRows('recent-gap-dark')
  await clickAt(await point(identity.tabs[1]))
  assert.equal((await recentRows())[0], identity.zoneId)
  assert.deepEqual(await visibleOrder(), expected)
  await clickAt(await center(page, 1))
  assert.deepEqual((await recentRows()).slice(0, 3), [first, identity.zoneId, second])
  await settledRows('recent-visit-dark')
  const start = await until(() => center(page, 1)), dest = await center(page)
  assert.ok(start && dest, 'Both original saved pages must render')
  const pages = (await state()).surveyPageReferences
  assert.equal(pages.length, 2)
  await mouse('mouseMoved', start, false)
  await mouse('mousePressed', start, true)
  await mouse('mouseMoved', dest, true)
  assert.ok(await until(() => evaluate(`document.querySelector('[data-survey-page-region-id]')?.dataset.composeOver === 'true'`)), 'The activation move itself must reach the neighboring page')
  await capture('page-merge-dark')
  await mouse('mouseReleased', dest, false)
  assert.ok(await until(async () => (await state()).surveyPageReferences.length === 0 &&
    await evaluate('!document.querySelector(".survey-composition-recovery")')), 'Composition must finish and save the original references')
  const composed = await composition(pages)
  assert.ok(composed.zoneId && composed.zoneId !== identity.zoneId)
  assert.equal(composed.tabIds.length, 2)
  const card = `[data-survey-zone-id="${composed.zoneId}"]`
  assert.ok(await until(() => evaluate(`(() => {
    const r = document.querySelector(${JSON.stringify(card)})?.getBoundingClientRect()
    const list = document.querySelector('.survey-page-list').getBoundingClientRect()
    return r && r.top >= list.top - 1 && r.bottom <= list.bottom + 1
  })()`)), 'The resulting group is visible without searching the list')
  await capture('page-result-dark')
  await clickAt(await point(identity.tabs[1]))
  assert.ok(await until(nativePage), 'The original page is reachable after grouping')
  const chosen = (await state()).surveySelection
  assert.deepEqual(chosen.active, selection.active)
  const checked = () => evaluate('document.querySelectorAll(".survey-tab-cell input:checked").length')
  await clickAt(await point(expected[0]), 4)
  await clickAt(await point(expected[1]), 8)
  assert.equal(await checked(), 2, 'Cmd and Shift select a range without navigation')
  await mouse('mouseMoved', await point(expected[2]), false)
  await key('Tab', 9)
  assert.equal(await checked(), 2)
  await capture('tab-selection-dark')
  const batchMenu = async (action: string, theme: string) => {
    await clickAt(await center('[aria-label="Actions for selected content"]'))
    const position = await until(() => evaluate(`(() => {
      const el = [...document.querySelectorAll('[role=menuitem]')].find(n => (n.querySelector(':scope > span') ?? n).textContent === ${JSON.stringify(action)})
      if (!el) return null
      const r = el.getBoundingClientRect()
      return {x:r.left + r.width/2, y:r.top + r.height/2}
    })()`))
    assert.ok(position)
    await capture('actions-' + theme)
    await clickAt(position)
    assert.ok(await until(() => center(action === 'Derive with Agent…' ? '.survey-derive-panel' : '.confirmation-dialog')))
  }
  await batchMenu('New list group…', 'new-group')
  await capture('new-list-group-dark')
  await key('Escape', 27)
  assert.equal(await checked(), 2)
  await batchMenu('Bookmark and close…', 'dark')
  await capture('bookmark-dark')
  await key('Escape', 27)
  assert.equal(await checked(), 2)
  const live = (await state()).tabs[identity.tabs[1]].regions[identity.regions[1]]
  const read = (navigation: string) => evaluate(`profileSurveyNative.api.browser.readPageSummary(${JSON.stringify(live.browserId)}, ${JSON.stringify(navigation)}, ${JSON.stringify(live.url)})`)
  assert.match(await read(live.navigationId), /Website workface/)
  await assert.rejects(read('replaced-navigation'))
  receipt.browserExcerpt = true
  window.setContentSize(1180, 800)
  await evaluate('profileSurveyNative.appearance("light")')
  await clickAt(await center(card + ' > .survey-item'), 4)
  assert.equal(await checked(), 4, 'The complete second research joins the same selection')
  await mouse('mouseMoved', await point(expected[2]), false)
  await key('Tab', 9)
  assert.equal(await checked(), 4)
  await capture('research-selection-light')
  // Hide just the synthetic document's readable content. The original Browser
  // remains loaded, so Retry can exercise recovery without changing its identity.
  const documentView = nativePage()
  assert.ok(documentView)
  await documentView.webContents.executeJavaScript('document.body.hidden = true')
  await batchMenu('Derive with Agent…', 'light')
  const preview = '.survey-derive-list > li'
  const inspector = '.survey-derive-workspace:not([hidden])'
  const originalBrowser = documentView.webContents.id
  const threeColumns = () => evaluate(`(() => {
    const [list, page, panel] = ['.survey-navigation', '.survey-page-content', '${inspector}'].map(s => document.querySelector(s)?.getBoundingClientRect())
    return !!(page && list && panel && list.width > 0 && page.width >= 320 && panel.width >= 310 &&
      list.right <= page.left + 1 && page.right <= panel.left + 1)
  })()`)
  assert.ok(await until(threeColumns), 'The three columns share the original Survey window without overlap')
  assert.ok(await until(() => {
    const current = nativePage()
    return current?.webContents.id === originalBrowser && current.getBounds().width <= 660
  }), 'The same live Browser fits the middle column')
  assert.ok(await until(() => evaluate(`document.querySelectorAll('${preview}').length === 4`)))
  // Check each individual read, not a shared timeout for the batch or the first excerpt only.
  for (let index = 0; index < 4; index++) {
    const row = await until(() => evaluate(`(() => {
      const item = document.querySelectorAll('${preview}')[${index}]
      const text = item?.querySelector('.survey-derive-issue, .survey-derive-excerpt')?.textContent
      return text && { text, original: item.textContent.includes('?tab=two') }
    })()`), 6000)
    assert.ok(row, 'Every page should report its own read result')
    assert.match(row.text, row.original ? /No readable page text/ : /Website workface/)
  }
  const readyExcerpts = () => evaluate(`[...document.querySelectorAll('${preview} .survey-derive-excerpt')].filter(n => n.textContent.includes('Website workface')).length`)
  assert.equal(await readyExcerpts(), 3)
  const retry = '.survey-derive-recovery [data-retry-page]'
  await evaluate(`document.querySelector('${retry}').scrollIntoView({ block: 'center' })`)
  await capture('derive-retry-light')
  await documentView.webContents.executeJavaScript('document.body.hidden = false')
  await clickAt(await center(retry))
  assert.ok(await until(async () => await readyExcerpts() === 4), 'Retry recovers only the unavailable page')
  assert.deepEqual((await state()).surveySelection, chosen)
  await evaluate(`document.querySelector('.survey-derive-editor').scrollTop = 0`)
  await capture('derive-light')
  await clickAt(await center('[aria-label="Existing Agent"]'))
  const recipient = '[role="option"][data-value=' + JSON.stringify(JSON.stringify(['local', receipt.surveyRecipient])) + ']'
  const chosenRecipient = await until(() => center(recipient))
  assert.ok(chosenRecipient, await evaluate(`document.querySelector('.selection-field__menu')?.textContent`))
  await clickAt(chosenRecipient)
  const sendButton = '.survey-derive-panel [aria-label="Send to Agent"]'
  assert.ok(await until(() => evaluate(`!!document.querySelector('${sendButton}:enabled')`)))
  const note = '.survey-derive-panel [aria-label="Additional instructions"]'
  await evaluate(`document.querySelector('${note}').scrollIntoView({block:'center'})`)
  await clickAt(await center(note))
  await contents.debugger.sendCommand('Input.insertText', { text: 'Compare the four original pages.' })
  assert.ok(await until(() => evaluate(`document.querySelector('${note}').value === 'Compare the four original pages.'`)))
  await capture('derive-ready-light')
  const details = preview + ' summary'
  await clickAt(await center(details))
  assert.ok(await until(() => evaluate(`document.querySelector('${preview} details')?.open`)))
  await capture('derive-expanded-light')
  await clickAt(await center(details))
  const hide = '[aria-label="Hide Derive"]'
  const history = '[aria-label="Review Derive tasks"]'
  await clickAt(await center(hide))
  assert.ok(await until(() => evaluate(`!document.querySelector('${inspector}')`)))
  assert.ok(await until(() => nativePage()?.webContents.id === originalBrowser))
  await clickAt(await center(history))
  assert.ok(await until(threeColumns))
  assert.equal(await evaluate(`document.querySelector('${note}').value`), 'Compare the four original pages.')
  assert.equal(await readyExcerpts(), 4)
  assert.ok(await evaluate(`document.querySelector('.existing-agent-field')?.textContent.includes(${JSON.stringify(receipt.surveyRecipient)})`))
  window.setContentSize(800, 600)
  await evaluate('profileSurveyNative.appearance("dark")')
  assert.ok(await until(() => evaluate(`document.querySelector('.survey-page-content').hidden && document.querySelector('${sendButton}').getBoundingClientRect().bottom <= innerHeight`)))
  assert.ok(await until(() => !nativePage()), 'The original native Browser cannot intercept the compact editor')
  await capture('derive-compact-dark')
  window.setContentSize(1180, 800)
  assert.ok(await until(threeColumns))
  assert.ok(await until(() => nativePage()?.webContents.id === originalBrowser))
  await evaluate(`document.querySelector('.survey-derive-editor').scrollTop = 0`)
  await capture('derive-wide-dark')
  // BrowserWindow.capturePage captures the renderer under a separate WebContentsView.
  // Capture the same mounted native document independently as well.
  const middle = nativePage()!
  const browserPixels = await middle.webContents.capturePage()
  const nativeFile = 'first-survey-drag-derive-native.png'
  await writeFile(join(directory, nativeFile), browserPixels.toPNG())
  receipt.deriveNative = { file: nativeFile, content: middle.webContents.id, bounds: middle.getBounds() }
  await evaluate('profileSurveyNative.appearance("light")')
  await clickAt(await center(sendButton))
  assert.ok(await until(() => evaluate(`document.querySelectorAll('.survey-derive-receipt .survey-derive-source').length === 4`)),
    await evaluate(`document.querySelector('${inspector}')?.textContent`))
  const delivery = () => evaluate(`profileSurveyNative.surveyDelivery(${JSON.stringify(receipt.surveyRecipient)})`)
  if (offlineInputs) {
    const messages = () => offlineInputs.filter(text => text.includes('?page=alpha') && text.includes('?page=beta') && text.includes('?tab='))
    await until(() => messages().length, 20000)
    receipt.surveyDelivery = await delivery()
    receipt.offlineRequests = offlineInputs.length
    assert.equal(messages().length, 1, 'Expected one Derive task at the private endpoint ' + JSON.stringify(receipt.surveyDelivery))
    assert.equal(messages()[0]!.match(/Website workface/g)?.length, 4)
    receipt.derivedPages = 4
  } else {
    // The repository fake has no native queue. It must retain one original
    // four-page input at Core without silently falling back to a PTY write.
    const held = await until(async () => {
      const current = await delivery()
      // An intermediate waiting receipt can precede the native queue observation.
      const input = current.pending?.[0]
      return input?.receipt === 'waiting' && input.reason === 'observation-failed' && current
    }, 12000)
    if (!held) receipt.surveyDelivery = await delivery()
    assert.ok(held, JSON.stringify(receipt.surveyDelivery))
    assert.equal(held.pending.length, 1)
    assert.equal(held.pending[0].pages, 4)
    assert.equal(held.pending[0].reason, 'observation-failed')
    receipt.surveyDelivery = held
    const record = await readFile(join(directory, 'native-records', 'rollout-' + receipt.surveyRecipient + '.jsonl'), 'utf8')
    assert.ok(!record.includes('Website workface'))
  }
  const status = () => evaluate(`document.querySelector('.survey-derive-receipt [data-delivery]')?.dataset.delivery`)
  // The endpoint can receive the request before the renderer observes the Core
  // acknowledgement, including when the queue item has already been archived.
  const expectedState = offlineInputs ? 'accepted' : 'waiting'
  const observed = await until(async () => await status() === expectedState, 12000)
  receipt.surveyDeriveState = await status()
  if (!observed) receipt.surveyDelivery = await delivery()
  assert.equal(receipt.surveyDeriveState, expectedState, JSON.stringify(receipt.surveyDelivery))
  assert.ok(await evaluate(`document.querySelector('.survey-derive-receipt')?.textContent.includes(${JSON.stringify(receipt.surveyRecipient)})`))
  const savedTask = async () => {
    const saved = await until(() => evaluate(`document.querySelector('.survey-history-actions')?.textContent.includes('Saved in this environment')`))
    assert.ok(saved, await evaluate(`document.querySelector('.survey-history-actions')?.textContent`))
    return evaluate(`document.querySelector('.survey-receipt-meta p:nth-of-type(2)')?.textContent.split(' · ').at(-1)`)
  }
  const tasks = [await savedTask()]
  assert.ok(tasks[0])
  await capture('derive-receipt-light')
  await clickAt(await center(hide))
  await clickAt(await center(history))
  assert.ok(await until(status))
  const source = '.survey-derive-source'
  const follow = async (index: number) => {
    await evaluate(`document.querySelectorAll('${source}')[${index}].scrollIntoView({ block:'center' })`)
    await clickAt(await center(source, index))
  }
  const labels = await evaluate(`[...document.querySelectorAll('${source} small')].map(n => n.textContent)`)
  assert.equal(new Set(labels).size, 4, 'Identical titles retain their original Survey labels')
  if (offlineInputs) {
    // The initial conversation has a different reply. Check only this original request.
    const citation = '.survey-derive-answer .survey-derive-citation'
    const read = async () => {
      if (await center(citation)) return true
      const check = await center('.survey-derive-check button')
      if (check && !await evaluate(`!!document.querySelector('.survey-derive-answer')`)) await clickAt(check)
      return !!await until(() => center(citation), 1200)
    }
    assert.ok(await until(read, 12000), await evaluate(`document.querySelector('.survey-derive-receipt')?.textContent`))
    const answer = await evaluate(`document.querySelector('.survey-derive-answer p')?.textContent`)
    assert.equal(answer, 'Reviewed the original pages [2].')
    assert.equal(await evaluate(`document.querySelector('${citation}').textContent`), '[2]')
    receipt.surveyVerifiedReply = answer
    await capture('derive-reply-light')
    await clickAt(await center(citation))
  } else await follow(1)
  assert.ok(await until(() => window.contentView.children.some(view => view instanceof WebContentsView &&
    view.getVisible() && view.webContents.getURL() === pageUrl + '?tab=three')), 'The second citation source selects the other original Tab')
  const otherSelection = (await state()).surveySelection
  assert.equal(otherSelection.active.tabId, identity.tabs[2])
  await follow(0)
  assert.ok(await until(() => nativePage()?.webContents.id === originalBrowser))
  // Visiting another Tab keeps its last Region in this Zone. The batch selection is independent.
  const returned = (await state()).surveySelection
  assert.deepEqual(returned.active, chosen.active)
  assert.equal(returned.zoneId, chosen.zoneId)
  assert.deepEqual(returned.selection, [
    ...chosen.selection.filter((item: { tabId: string }) => item.tabId !== chosen.active.tabId && item.tabId !== otherSelection.active.tabId),
    otherSelection.active, chosen.active
  ])
  receipt.surveySourceVisits = [otherSelection.active, returned.active]
  const newTask = '[aria-label="Derive selected pages"]'
  if (offlineInputs) {
    await clickAt(await center(newTask))
    assert.ok(await until(async () => await readyExcerpts() === 4))
    await clickAt(await center('[aria-label="Existing Agent"]'))
    await clickAt(await until(() => center(recipient)))
    await evaluate(`document.querySelector('${note}').scrollIntoView({block:'center'})`)
    await clickAt(await center(note))
    await contents.debugger.sendCommand('Input.insertText', { text: 'List the open questions.' })
    assert.ok(await until(() => evaluate(`!!document.querySelector('${sendButton}:enabled')`)))
    await clickAt(await center(sendButton))
    assert.ok(await until(async () => await status() === 'accepted', 20000))
    tasks.unshift(await savedTask())
    assert.ok(tasks[0] && tasks[0] !== tasks[1])
    await clickAt(await center(newTask))
    assert.ok(await until(async () => await readyExcerpts() === 4))
    await clickAt(await center(history))
    const allTasks = async () => {
      assert.ok(await until(async () => (await operationsInView()).length === 3))
      assert.deepEqual(await operationsInView(), [null, ...tasks], 'The draft precedes the two original submitted operations')
      await taskCount('3 tasks')
    }
    const filters = '[aria-label="Filter Derive tasks"] button'
    await allTasks()
    await capture('derive-tasks-light')
    const submittedNames = () => evaluate(`[...document.querySelectorAll('${rows}')].slice(1).map(row => {
      const marker = row.closest('.survey-task-entry').querySelector('.survey-task-identity')
      return { operation: row.querySelector('small:last-child').textContent, title: row.querySelector('strong').textContent,
        identity: marker?.checkVisibility() && marker.textContent.trim() }
    })`)
    const names = await submittedNames()
    assert.deepEqual(names.map((name: { operation: string }) => name.operation), tasks)
    assert.ok(names[0].title && names[0].title === names[1].title, 'Exercise two submissions with the same action name')
    assert.ok(names[0].identity && names[1].identity && names[0].identity !== names[1].identity,
      'Identical action names need distinguishable visible identities')
    await taskButton(searchTasks)
    await key('ArrowDown', 40)
    assert.equal(await focusedTask(), null, 'Search enters the first row, including the unsent draft')
    await key('End', 35)
    assert.equal(await focusedTask(), tasks[1])
    await key(' ', 32, 'Space')
    assert.deepEqual(await checkedTasks(), [tasks[1]])
    await key('a', 65, 'KeyA', primary)
    const selectedTasks = await checkedTasks()
    assert.deepEqual(selectedTasks, [...tasks].sort(), 'Select all excludes this window’s draft')
    await capture('derive-keys-selected-light')
    await key('Escape', 27)
    assert.deepEqual(await checkedTasks(), [])
    assert.equal(await focusedTask(), tasks[1])
    await key('F2', 113)
    assert.ok(await until(() => evaluate(`document.activeElement.matches('${oldest} [aria-label="Task name"]')`)))
    await contents.debugger.sendCommand('Input.insertText', { text: 'Cancelled edit' })
    assert.equal(await evaluate('document.activeElement.value'), 'Cancelled edit')
    await key('Escape', 27)
    assert.equal(await evaluate(`document.querySelectorAll('[aria-label="Task name"]').length`), 0)
    assert.deepEqual(await submittedNames(), names)
    await key('/', 191, 'Slash')
    assert.ok(await evaluate(`document.activeElement.matches('${searchTasks}') && !document.activeElement.value`))
    await key('ArrowDown', 40)
    await key('End', 35)
    await key('?', 191, 'Slash', 8)
    const shortcutsVisible = () => evaluate(`!!document.querySelector('.survey-task-help')?.checkVisibility()`)
    assert.ok(await until(shortcutsVisible))
    await capture('derive-keys-help-light')
    await key('Escape', 27)
    assert.equal(await shortcutsVisible(), false)
    await visitByKeyboard(tasks[1], names[1].identity)
    receipt.taskKeys = { names, selected: selectedTasks, returned: await focusedTask() }
    await allTasks()
    await taskButton(oldest + ' [aria-label="Rename task"]')
    await taskText('Task name', taskName)
    await capture('derive-rename-light')
    await taskButton('[aria-label="Save task name"]')
    assert.ok(await until(() => evaluate(`!document.querySelector('[aria-label="Task name"]') &&
      document.querySelector('${oldest} .survey-task')?.textContent.includes(${JSON.stringify(taskName)})`)), 'Rename the first submitted task in place')
    await allTasks()
    await findRenamedTask(tasks[1], 3)
    await capture('derive-search-light')
    await taskText('Search tasks', '')
    await allTasks()
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('${filters}')].map(n => n.textContent.trim())`),
      ['All', 'Saved', 'Drafts', 'This window'])
    await taskButton(filters, 'Saved')
    assert.deepEqual(await operationsInView(), tasks)
    await taskCount('2 / 3')
    await taskButton(filters, 'This window')
    assert.deepEqual(await operationsInView(), [])
    await taskCount('0 / 3')
    await taskButton(filters, 'Drafts')
    assert.deepEqual(await operationsInView(), [null])
    await taskCount('1 / 3')
    assert.ok(await evaluate(`document.querySelector('${rows}')?.textContent.includes('Draft')`))
    await capture('derive-drafts-light')
    await taskButton(filters, 'All')
    await allTasks()
    window.setContentSize(800, 600)
    await evaluate('profileSurveyNative.appearance("dark")')
    assert.ok(await until(() => evaluate(`document.querySelector('.survey-page-content').hidden`)))
    assert.ok(await until(() => evaluate(`document.querySelector('.survey-task-browser').getBoundingClientRect().width > 480`)))
    assert.ok(await until(() => !nativePage()))
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    await capture('derive-tasks-compact')
    await taskText('Search tasks', 'Reading list Z')
    assert.ok(await until(async () => (await operationsInView()).length === 0))
    await taskCount('0 / 3')
    assert.ok(await center('.survey-task-empty .survey-task-reset'), 'The empty result offers a way back to all tasks')
    await capture('derive-empty-compact')
    await taskText('Search tasks', '')
    await allTasks()
    await taskButton(oldest + ' .survey-task')
    assert.ok(await until(() => evaluate(`document.querySelector('.survey-receipt-question')?.textContent === 'Compare the four original pages.'`)))
    assert.equal(await savedTask(), tasks[1])
    assert.equal(await evaluate(`document.querySelector('.survey-receipt-head h3')?.textContent`), taskName)
    assert.ok(await until(async () => await status() === 'accepted'), 'Reopening the renamed task must resolve its original acceptance')
    // Wait for the asynchronous answer before measuring a source underneath it.
    assert.ok(await until(() => center('.survey-derive-answer .survey-derive-citation')))
    await follow(0)
    assert.ok(await until(() => nativePage()?.webContents.id === originalBrowser))
    await clickAt(await center(history))
    await allTasks()
    const current = rows + '[aria-current="true"]'
    assert.ok(await until(() => center(current)))
    assert.equal(await evaluate(`document.querySelector('${current} small:last-child').textContent`), tasks[1])
    assert.ok(await evaluate(`document.querySelector('${current}').textContent.includes(${JSON.stringify(taskName)})`))
    await evaluate(`document.querySelector('${current}').scrollIntoView({ block: 'nearest' })`)
    await capture('derive-return-compact')
    await taskButton(current)
    assert.ok(await until(() => evaluate(`document.querySelector('.survey-receipt-question')?.textContent === 'Compare the four original pages.'`)))
    window.setContentSize(1180, 800)
    await evaluate('profileSurveyNative.appearance("light")')
    assert.ok(await until(threeColumns))
    assert.equal(offlineInputs.filter(text => text.includes('?page=alpha') && text.includes('?page=beta')).length, 2,
      'Rename, search, filtering and reopening the older task must not resend either request')
  }
  await clickAt(await center(hide))
  assert.equal(await checked(), 4)
  await clickAt(await center('[aria-label="Cancel content selection"]'))
  assert.equal(await checked(), 0)
  assert.deepEqual((await state()).surveySelection, returned)
  await evaluate(`profileSurveyNative.prepareSurveyGroups(${JSON.stringify([identity.zoneId, composed.zoneId])})`)
  await clickAt(await center('.survey-list-view button', 1))
  assert.ok(await until(() => evaluate(`!!document.querySelector('.survey-list-ungrouped')`)))
  await capture('grouped-light')
  const heading = '.survey-list-group-toggle'
  const groupOrder = () => evaluate('profileSurveyNative.surveyGroups()')
  const original = await groupOrder()
  assert.equal(original.length, 3)
  const currentGroup = '.survey-list-group[data-selected="true"] ' + heading
  await clickAt(await until(() => center(currentGroup)))
  assert.ok(await until(() => center(currentGroup + '[aria-current="location"][aria-expanded="false"]')))
  await capture('collapsed-current-light')
  await clickAt(await center(currentGroup))
  assert.ok(await until(async () => await evaluate(`document.querySelector('${currentGroup}')?.getAttribute('aria-expanded') === 'true'`) &&
    JSON.stringify(await groupOrder()) === JSON.stringify(original)))
  assert.deepEqual((await state()).surveySelection, returned)
  const picked = () => evaluate(`document.querySelectorAll('.survey-list-group-toggle[aria-pressed="true"]').length`)
  // Start with the first heading. Traverse the visible children rather than assuming a fixed group size.
  const focusHeading = () => evaluate(`[...document.querySelectorAll('${heading}')].indexOf(document.activeElement)`)
  await evaluate(`document.querySelector('${heading}').focus()`)
  assert.equal(await focusHeading(), 0)
  await key('Enter', 13, 'Enter', primary)
  assert.equal(await picked(), 1)
  const rowCount = await evaluate(`document.querySelectorAll('.survey-page-list :is([data-survey-content-key], .survey-list-group-toggle)').length`)
  for (let step = 0; step < rowCount && await focusHeading() !== 1; step++) await key('ArrowDown', 40)
  assert.equal(await focusHeading(), 1)
  await key('Enter', 13, 'Enter', 8)
  const groupRange = await evaluate(`[...document.querySelectorAll('${heading}')].map(row => row.getAttribute('aria-pressed'))`)
  assert.deepEqual(groupRange, ['true', 'true', 'false'])
  await capture('group-keys-light')
  await key('Escape', 27)
  assert.equal(await picked(), 0)
  assert.deepEqual(await groupOrder(), original)
  assert.deepEqual((await state()).surveySelection, returned)
  receipt.groupKeys = { range: groupRange, focus: await focusHeading() }
  await clickAt(await until(() => center(heading)), 4)
  await clickAt(await center(heading, 1), 8)
  assert.equal(await picked(), 2)
  await mouse('mouseMoved', await center(heading, 2), false)
  await key('Tab', 9)
  await capture('group-selection-light')
  await clickAt(await center('[aria-label="Actions for selected groups"]'))
  assert.ok(await until(() => evaluate(`[...document.querySelectorAll('[role=menuitem]')].some(node => (node.querySelector(':scope > span') ?? node).textContent === 'Remove from group')`)))
  await capture('group-actions-light')
  await key('Escape', 27)
  const grab = await center(heading, 1), last = await center(heading, 2)
  await mouse('mouseMoved', grab, false)
  await mouse('mousePressed', grab, true)
  await mouse('mouseMoved', last, true)
  await mouse('mouseReleased', last, false)
  const groups = [original[2], original[0], original[1]]
  assert.ok(await until(async () => (await groupOrder())[0].groupId === groups[0].groupId))
  assert.deepEqual(await groupOrder(), groups)
  await clickAt(await center('[aria-label="Cancel group selection"]'))
  assert.equal(await picked(), 0)
  assert.deepEqual((await state()).surveySelection, returned)
  await evaluate('profileSurveyNative.checkpoint()')
  await clickAt(await center('.survey-list-view button'))
  assert.ok(await until(async () => (await recentRows()).length === 3))
  const beforeRecent = await recentRows()
  const startGroup = await center(heading), endGroup = await center(heading, 2)
  await mouse('mouseMoved', startGroup, false)
  await mouse('mousePressed', startGroup, true)
  await mouse('mouseMoved', endGroup, true)
  await mouse('mouseReleased', endGroup, false)
  assert.deepEqual(await recentRows(), [beforeRecent[1], beforeRecent[2], beforeRecent[0]])
  assert.deepEqual(await groupOrder(), groups, 'Manual organization is independent of recent presentation')
  await settledRows('recent-groups-light')
  await evaluate('profileSurveyNative.checkpoint()')
  receipt.savedIdentity = { ...identity, tasks, ...(offlineInputs ? { renamedTask: tasks[1] } : {}),
    order, visibleOrder: expected, selection: returned, pages, composed, groups, recentRows: await recentRows() }
  await writeFile(identityPath, JSON.stringify(receipt.savedIdentity))
  if (offlineInputs) {
    const [newer, older] = tasks
    const active = { [newer]: 'active', [older]: 'active' } as const
    const pinned = { [older]: 'pinned', [newer]: 'active' } as const
    const selectBoth = async () => {
      await selectTask(older)
      assert.deepEqual(await checkedTasks(), [older])
      await selectVisible()
      assert.deepEqual(await checkedTasks(), [...tasks].sort())
    }
    await clickAt(await center(history))
    assert.deepEqual(await organized(active), tasks)
    await selectTask(older)
    await bulk('Pin')
    assert.deepEqual(await organized(pinned), [older, newer])
    await capture('derive-pinned-light')
    await selectBoth()
    const actions = () => evaluate(`[...document.querySelectorAll('.survey-task-bulk button')].map(button => button.textContent.trim())`)
    const mixed = await actions()
    assert.ok(mixed.includes('Pin') && mixed.includes('Unpin'))
    await capture('derive-mixed-light')
    await bulk('Pin')
    await organized({ [older]: 'pinned', [newer]: 'pinned' })
    await selectBoth()
    await bulk('Unpin')
    assert.deepEqual(await organized(active), tasks)

    window.setContentSize(800, 600)
    assert.ok(await until(() => evaluate(`document.querySelector('.survey-page-content').hidden`)))
    assert.ok(await until(() => !nativePage()))
    await selectBoth()
    await bulk('Remove…')
    assert.ok((await actions()).includes('Remove 2 tasks'))
    await capture('derive-remove-compact')
    await bulk('Cancel')
    assert.deepEqual(await checkedTasks(), [...tasks].sort(), 'Cancelling removal must retain both original targets')
    assert.deepEqual(await operationsInView(), [null, ...tasks])
    await selectVisible()
    await organized(active)
    await selectBoth()
    await bulk('Archive')
    await organized({})
    assert.deepEqual(await operationsInView(), [null], 'The unsubmitted draft remains in Active')
    await taskView('Archived')
    await organized({ [older]: 'archived', [newer]: 'archived' })
    await capture('derive-archived-compact')
    await selectBoth()
    await bulk('Restore')
    await organized({})
    await taskView('Active')
    assert.deepEqual(await organized(active), tasks)
    await taskCount('3 tasks')

    window.setContentSize(1180, 800)
    assert.ok(await until(threeColumns))
    await taskButton('.survey-task-links button', 'Pin', older)
    await organized(pinned)
    await taskButton('.survey-task-links button', 'Archive', newer)
    await organized({ [older]: 'pinned' })
    assert.ok((await operationsInView()).includes(null))
    await capture('derive-organized-light')
    await clickAt(await center(hide))
    await evaluate('profileSurveyNative.checkpoint()')
    assert.deepEqual((await state()).surveySelection, returned)
    assert.deepEqual(await recentRows(), receipt.savedIdentity.recentRows)
    assert.equal(offlineInputs.filter(text => text.includes('?page=alpha') && text.includes('?page=beta')).length, 2,
      'Organizing saved tasks does not resend the original requests')
    receipt.savedOrganization = { pinned: older, archived: newer, cancelledRemoval: tasks }
  }
  await evaluate(`document.querySelector('[aria-label="Settings"]').click()`)
  assert.ok(await until(() => center('[data-settings-target="derived-actions"]')))
  await evaluate(`document.querySelector('[data-settings-target="derived-actions"]').click()`)
  assert.ok(await until(() => evaluate(`(() => {
    const add = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Add action')
    if (!add) return false
    add.click()
    return true
  })()`)))
  assert.ok(await until(() => center('.derive-inputs__browser')))
  await evaluate(`document.querySelector('.derive-inputs__browser').scrollIntoView({block:'center'})`)
  await clickAt(await center('.derive-inputs__browser'))
  assert.ok(await until(() => evaluate(`document.querySelector('.derive-inputs__browser input')?.checked`)))
  await capture('settings-browser-light')
  receipt.cases.push({ kind: 'survey-drag', passed: true })
}
