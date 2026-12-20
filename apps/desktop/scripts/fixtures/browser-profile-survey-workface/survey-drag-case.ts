import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WebContentsView, type BrowserWindow } from 'electron'

export async function surveyDragCase({ phase, directory, window, evaluate, receipt, workspaceId, pageUrl }: {
  phase: string; directory: string; window: BrowserWindow; evaluate(expression: string): Promise<any>; receipt: any; workspaceId: string; pageUrl: string
}) {
  const until = async <T>(observe: () => Promise<T> | T) => {
    const deadline = Date.now() + 5000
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
  const clickSurvey = async () => evaluate(`[...document.querySelectorAll('button')].find(node => node.getAttribute('aria-label') === 'Survey: browse and explore').click()`)
  if (phase === 'restart' && (await state()).mainSurface !== 'survey') await clickSurvey()
  assert.ok(await until(async () => (await visibleOrder()).length === 3), 'Original multi-Tab research must render')
  const nativePage = () => window.contentView.children.find((view): view is WebContentsView => view instanceof WebContentsView &&
    view.getVisible() && view.webContents.getURL() === pageUrl + '?tab=two')
  assert.ok(await until(nativePage), 'The original selected Browser must be visibly mounted')
  if (phase === 'restart') {
    assert.deepEqual((await group()).tabOrder, identity.order, 'Core must restore the original saved order')
    assert.deepEqual(await visibleOrder(), identity.visibleOrder)
    assert.deepEqual((await state()).surveySelection, identity.selection)
    assert.deepEqual(await composition(identity.pages), identity.composed, 'Original merged Tab, Region and Browser identities survive restart')
    assert.deepEqual((await state()).surveyPageReferences, [])
    assert.deepEqual(await evaluate('profileSurveyNative.surveyGroups()'), identity.groups)
    receipt.recoveredIdentity = identity
    receipt.cases.push({ kind: 'survey-drag', passed: true })
    return
  }

  const contents = window.webContents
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
  const mouse = async (type: string, point: { x: number; y: number }, pressed: boolean, modifiers = 0) => {
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type, modifiers, ...point, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }), buttons: pressed ? 1 : 0
    })
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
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
  const clickAt = async (at: { x: number; y: number }, modifiers = 0) => {
    await mouse('mouseMoved', at, false)
    await mouse('mousePressed', at, true, modifiers)
    await mouse('mouseReleased', at, false, modifiers)
  }
  const center = (query: string, i = 0) => evaluate(`(() => {
    const button = document.querySelectorAll(${JSON.stringify(query)})[${i}]
    if (!button) return null
    const r = button.getBoundingClientRect()
    return {x: r.left + r.width / 2, y: r.top + r.height / 2}
  })()`)
  for (const suffix of ['alpha', 'beta']) await evaluate(`profileSurveyNative.openSurveyUrl(${JSON.stringify(pageUrl + '?page=' + suffix)})`)
  const page = '[data-survey-page-region-id] > .survey-item'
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
  const key = async (key: string, code: number) => {
    for (const type of ['rawKeyDown', 'keyUp']) await contents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type, key, code: key, windowsVirtualKeyCode: code
    })
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  }
  await key('Tab', 9)
  assert.equal(await checked(), 2)
  await capture('tab-selection-dark')
  window.setContentSize(1180, 800)
  await evaluate('profileSurveyNative.appearance("light")')
  await clickAt(await center(card + ' > .survey-item'), 4)
  assert.equal(await checked(), 4, 'The complete second research joins the same selection')
  await mouse('mouseMoved', await point(expected[2]), false)
  await key('Tab', 9)
  assert.equal(await checked(), 4)
  await capture('research-selection-light')
  await clickAt(await center('[aria-label="Cancel content selection"]'))
  assert.equal(await checked(), 0)
  assert.deepEqual((await state()).surveySelection, chosen)
  await evaluate('profileSurveyNative.prepareSurveyGroups()')
  const heading = '.survey-list-group-toggle'
  const groupOrder = () => evaluate('profileSurveyNative.surveyGroups()')
  const original = await groupOrder()
  assert.equal(original.length, 3)
  await clickAt(await until(() => center(heading)), 4)
  await clickAt(await center(heading, 1), 8)
  const picked = () => evaluate(`document.querySelectorAll('.survey-list-group-toggle[aria-pressed="true"]').length`)
  assert.equal(await picked(), 2)
  await mouse('mouseMoved', await center(heading, 2), false)
  await key('Tab', 9)
  await capture('group-selection-light')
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
  assert.deepEqual((await state()).surveySelection, chosen)
  await evaluate('profileSurveyNative.checkpoint()')
  receipt.savedIdentity = { ...identity, order, visibleOrder: expected, selection: chosen, pages, composed, groups }
  await writeFile(identityPath, JSON.stringify(receipt.savedIdentity))
  receipt.cases.push({ kind: 'survey-drag', passed: true })
}
