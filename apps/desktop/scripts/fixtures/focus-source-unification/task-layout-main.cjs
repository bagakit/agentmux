const assert = require('node:assert/strict')
const { focus: root, mode, taskLayoutControls } = require('./task-layout-controls.cjs')

module.exports = async function exerciseTaskLayout({win, read, until, settle, click, capture, result, restoreOnly, addressingOnly}) {
  const layouts = taskLayoutControls({read, until, click})
  const map = '[data-desktop-focus-view="map"]:not([hidden])'
  const layout = () => read('document.querySelector(' + JSON.stringify(root) + ')?.dataset.taskLayout')
  const task = id => root + ' button.focus-context[data-session-id="' + id + '"]'
  const historyToggle = root + ' .focus-project-history__toggle'
  const arrange = root + ' .focus-toolbar [aria-label="Focus actions"]'
  const history = () => read(`(() => {
    const toggle = document.querySelector(${JSON.stringify(historyToggle)})
    return { expanded: toggle?.getAttribute('aria-expanded'), count: toggle?.textContent.trim(),
      saved: Boolean(document.querySelector('[data-project-history] [data-saved-focus-session="saved-release-check"]')) }
  })()`)
  const expectLayout = value => until('task layout ' + value, async () => await layout() === value)
  const key = async (value, code, virtualKeyCode) => {
    for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type, key: value, code, ...(type==='keyDown' && value==='Enter' ? {text:'\r'} : {}), windowsVirtualKeyCode: virtualKeyCode, nativeVirtualKeyCode: virtualKeyCode,
    })
    await settle()
  }
  const frame = async (name, caption) => {
    assert.equal(await read('document.documentElement.scrollWidth > innerWidth + 1'), false)
    await capture(name + '.png', caption)
  }
  const motion = value => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{name:'prefers-reduced-motion',value}],
  })
  if (addressingOnly) {
    const workface = '.global-session-workspace'
    const draft = () => read(`document.querySelector('${workface} [data-fixture-session="working"] textarea')?.value`)
    const collapsed = () => read(`document.querySelector('${workface}')?.hidden`)
    const focused = () => read('window.taskLayoutProof.selection()')
    const expand = '[aria-label="Expand map"]'
    const restore = '[aria-label="Restore Focus workspace"]'
    const waitForMap = async (expanded = false) => {
      try {
        await until('visible Map and expected workface layout', () => read(`(() => {
          const canvas = document.querySelector('${map}')?.getBoundingClientRect()
          const pane = document.querySelector('${workface}')
          const right = pane?.getBoundingClientRect()
          const text = pane?.querySelector('[data-fixture-session="working"] textarea')
          return Boolean(canvas?.width && document.querySelector('${map} .collaboration-agent') && pane &&
            (${expanded} ? pane.hidden && pane.inert && !right.width : !pane.hidden && !pane.inert &&
              right.width && canvas.right <= right.left && text?.getBoundingClientRect().width && text.value))
        })()`))
      } catch (error) {
        result.mapState = await read(`({collapsed: document.querySelector('${workface}')?.hidden, map: document.querySelector('.collaboration-map')?.textContent.slice(0, 500)})`)
        throw error
      }
    }
    await until('workbench and shared addressing controls', () => read(`Boolean(window.taskLayoutProof && document.querySelector(${JSON.stringify(mode('map'))}))`))
    if (restoreOnly) {
      assert.equal(await read('window.taskLayoutProof.restored'), true)
      await waitForMap()
      await layouts.checked('map')
    } else {
      await layouts.checked('cards')
      await until('original working Agent', () => read(`Boolean(document.querySelector(${JSON.stringify(task('working'))}))`))
      await read(`document.querySelector(${JSON.stringify(task('working'))}).focus()`)
      await key('Enter', 'Enter', 13)
      await layouts.choose('list')
      await until('selected Agent and original draft', async () => Boolean(await draft()) && !await collapsed())
      const original = { selection: await focused(), draft: await draft() }
      assert.ok(original.selection.regionId)
      const visibleTask = id => read(`Boolean(document.querySelector(${JSON.stringify(task(id))})?.getClientRects().length)`)
      await until('the expanded creation tree reaches its grandchild', () => visibleTask('audit'))
      const rows = () => read(`['working','coverage','audit','reviews','rollout','failed-report','reading'].map(id => {
        const slot = document.querySelector('[data-focus-presentation-session="' + id + '"]')
        const line = slot.querySelector('.focus-task-list__line')
        const name = line.querySelector('.focus-task-list__title')
        const title = name.getBoundingClientRect()
        const identity = line.firstElementChild.getBoundingClientRect()
        const action = slot.querySelector('[data-operation-action="details"]')
        const rect = action?.getBoundingClientRect()
        const guide = slot.querySelector('.focus-creation-guide')?.getBoundingClientRect()
        const box = slot.getBoundingClientRect()
        return { id, height:box.height, top:box.top, bottom:box.bottom, titleWidth: title.width, name:name.textContent,
          copy:line.textContent, titleLeft:title.left, identityGap:title.left - identity.right, columnGap:parseFloat(getComputedStyle(line).columnGap),
          status:line.querySelector('.focus-task-list__mark [data-focus-state-icon]')?.dataset.focusStateIcon,
          taskState:slot.querySelector('.focus-task-list__state')?.textContent,
          guide: guide && [guide.x, guide.top, guide.bottom], label: action?.textContent,
          inline: rect && rect.left >= title.right - 1 && rect.right <= box.right && Math.abs(rect.y + rect.height / 2 - title.y - title.height / 2) < 3 &&
            getComputedStyle(action).borderTopWidth === '0px' && action.scrollWidth <= action.clientWidth + 1 }
      })`)
      const assertInline = async before => {
        const after = await rows()
        result.inlineOperations ??= []
        result.inlineOperations.push(after)
        assert.deepEqual(after.map(item => item.height), before.map(item => item.height), 'Operation feedback must not add a row')
        const [root, first, nested, last, stopped, failed] = after
        assert.equal(failed.taskState, 'Failed')
        assert.equal(failed.height, stopped.height, 'Standalone task failure does not occupy its own line')
        assert.deepEqual([root.label, first.label, stopped.label], ['重启中','重启未确认','停止失败'])
        assert.ok([root,first,stopped,failed].every(item => item.inline && item.titleWidth >= 42), 'Visible title and borderless operation fit the same line')
        assert.ok(first.guide && nested.guide && !last.guide, 'Only unfinished branches have a continuing guide')
        assert.deepEqual(first.guide, [nested.guide[0],root.bottom,nested.top])
        assert.equal(nested.guide[2],last.top)
        assert.deepEqual([root.name, first.name, nested.name, last.name], ['核对发布版本与业务数据','补齐周报的渠道覆盖率','整理退款原因和核验材料','追踪待核对的退款记录'])
        assert.deepEqual([root.status, first.status, nested.status, last.status], ['working','working','results','results'])
        assert.ok(root.titleLeft < first.titleLeft && first.titleLeft < nested.titleLeft && first.titleLeft === last.titleLeft, 'The original child and grandchild titles follow their branch indents')
        for (const row of after) {
          assert.doesNotMatch(row.copy, /L\d+/, 'List text opens with the original task name')
          assert.ok(Math.abs(row.identityGap - row.columnGap) < 1, 'The title follows the identity with one column gap: ' + row.id)
        }
      }
      const wide = await rows()
      await read('window.taskLayoutProof.listOperations(true)')
      await settle()
      await assertInline(wide)
      await frame('addressing-list-wide', 'Pending restart, unconfirmed restart and failed stop beside their original tasks')
      const statusButton = '[data-operation-id="original-restart-coverage"] [data-operation-action="details"]'
      await read(`document.querySelector('${statusButton}').focus()`)
      await key('Enter', 'Enter', 13)
      await until('original restart details', () => read(`document.querySelector('.agent-operation-feedback__popover[data-kind="restart"]')?.textContent.includes('未收到原重启操作的回执。')`))
      await frame('addressing-list-operation', 'Keyboard operation details use the original unconfirmed restart')
      await key('Escape','Escape',27)
      await until('original operation regains keyboard focus', () => read(`document.activeElement === document.querySelector('${statusButton}')`))
      await read('window.taskLayoutProof.listOperations(false)')
      win.setContentSize(1000, 850)
      await read('window.unifiedFocusProof.theme("light")')
      await settle()
      const narrow = await rows()
      await read('window.taskLayoutProof.listOperations(true)')
      await settle()
      await assertInline(narrow)
      await frame('addressing-list-narrow', 'Compact hierarchy with inline restart and stop controls')
      const toggle = '[data-focus-presentation-session="working"] .focus-creation-disclosure'
      await read(`document.querySelector('${toggle}').focus()`)
      await key('Enter', 'Enter', 13)
      await until('folded tree keeps the original parent and independent task', async () =>
        await visibleTask('working') && await visibleTask('reading') && !await visibleTask('coverage') && !await visibleTask('audit') && !await visibleTask('reviews'))
      assert.equal(await read(`document.querySelectorAll('.focus-creation-guide, [data-local-children]').length`), 0)
      await frame('addressing-list-folded', 'Keyboard folding preserves independent rows')
      await read('window.taskLayoutProof.listOperations(false)')
      await key('Enter', 'Enter', 13)
      await until('keyboard reopens the same children', async () => await visibleTask('coverage') && await visibleTask('audit') && await visibleTask('reviews'))
      win.setContentSize(1440, 900)
      await read('window.unifiedFocusProof.theme("dark")')
      await settle()
      await layouts.choose('map')
      await waitForMap()
      await layouts.checked('map')
      assert.deepEqual(await focused(), original.selection)
      assert.equal(await draft(), original.draft)
      await until('relation reading spans both columns below Map, replacing the timeline', () => read(`(() => {
        const dock = document.querySelector('.focus-map-reading')
        const box = dock.getBoundingClientRect()
        const right = document.querySelector('${workface}').getBoundingClientRect()
        return box.width >= right.right - 1 && box.top >= right.bottom - 1 && dock.querySelector('.collaboration-relation') &&
          !document.querySelector('.focus-addressing-history').getClientRects().length
      })()`))
      const neighborhood = () => read(`(() => {
        const canvas = document.querySelector('.collaboration-canvas').getBoundingClientRect()
        const selected = document.querySelector('.collaboration-agent__body[data-selected=true]')?.getBoundingClientRect()
        const visible = ['working', 'coverage', 'permission', 'reviews', 'mobile'].filter(id => {
          const node = [...document.querySelectorAll('.collaboration-agent')].find(agent =>
            agent.dataset.collaborationAgent === JSON.stringify(['local', id]))
            ?.querySelector('[data-map-layer]:not([inert]) button:is(.collaboration-agent__mark, .focus-context)')
          const box = node?.getBoundingClientRect()
          return box?.width && box.left >= canvas.left && box.right <= canvas.right && box.top >= canvas.top &&
            box.bottom <= canvas.bottom && node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        })
        const rows = [...document.querySelectorAll('.focus-map-reading .collaboration-relation')]
        const bottom = document.querySelector('.focus-map-reading').getBoundingClientRect().bottom
        return { visible, centered: !!selected && Math.abs(selected.left + selected.right - canvas.left - canvas.right) < 4,
          visibleRows: rows.filter(row => row.getBoundingClientRect().bottom <= bottom).length }
      })()`)
      await until('the active Agent and three direct peers fit, above all four relation rows', async () => {
        const proof = await neighborhood()
        result.neighborhood = proof
        return proof.centered && proof.visible.includes('working') && proof.visible.length >= 4 && proof.visibleRows === 4
      })
      const shortCaptions = await read(`(() => {
        const paths = [...document.querySelectorAll('.collaboration-connections .react-flow__edge-path')]
        const canvas = document.querySelector('.collaboration-canvas').getBoundingClientRect()
        return [...document.querySelectorAll('.collaboration-edge__caption[data-detached]')].flatMap(label => {
          const box = label.getBoundingClientRect()
          if (box.left < canvas.left || box.right > canvas.right || box.top < canvas.top || box.bottom > canvas.bottom) return []
          const closest = path => {
            const matrix = path.getScreenCTM(), length = path.getTotalLength()
            let distance = Infinity
            for (let offset = 0; offset <= length; offset += 2) {
              const p = path.getPointAtLength(offset).matrixTransform(matrix)
              distance = Math.min(distance, Math.hypot(Math.max(0, box.left - p.x, p.x - box.right), Math.max(0, box.top - p.y, p.y - box.bottom)))
            }
            return distance
          }
          const owner = paths.find(path => path.closest('[data-id]').dataset.id === label.dataset.relationId)
          return [{ gap: closest(owner), clearsOthers: paths.every(path => path === owner || closest(path) > 1) }]
        })
      })()`)
      result.shortCaptions = shortCaptions
      assert.ok(shortCaptions.length >= 2 && shortCaptions.every(({ gap, clearsOthers }) => gap <= 12 && clearsOthers), JSON.stringify(shortCaptions))
      await frame('addressing-map-split', 'Map beside the selected Agent and the same draft')
      await click('[aria-label="Collapse map details"]')
      await until('collapsed map reading', () => read("document.querySelector('.collaboration-inspector').hidden"))
      await frame('addressing-map-folded', 'The legend and selected Agent remain when details are folded')
      await click('[aria-label="Expand map details"]')
      await until('restored map reading', () => read("!document.querySelector('.collaboration-inspector').hidden"))
      await click('[aria-label="Map settings"]')
      await until('Focus default view setting', () => read(`Boolean(document.querySelector('[data-settings-field="default-view"]'))`))
      await read(`document.querySelector('[data-settings-field="default-view"]').scrollIntoView({block:"center"})`)
      await settle()
      await frame('addressing-settings', 'List, Cards and Map in Settings, with Cards as the initial choice')
      await click('[aria-label="Close settings"]')
      await waitForMap()
      await click(expand)
      await waitForMap(true)
      assert.ok(await read(`document.querySelector('${map}').getBoundingClientRect().width > innerWidth - 150`), 'Map uses the released workface width')
      await until('the same neighborhood stays centered across expansion', async () => (await neighborhood()).centered)
      await frame('addressing-map-wide', 'Focus Map with the right workface collapsed')
      win.setContentSize(480, 900)
      await motion('reduce')
      await read('window.unifiedFocusProof.theme("light")')
      await settle()
      await frame('addressing-map-neighborhood', 'Relationship view at 480 px in the light theme, before explicit Locate')
      // The narrow reading area only fits three rows. Verify actual scroll
      // reach and hit testing for the fourth, independently of the wide count.
      result.narrowRelations = await read(`(() => {
        const port = document.querySelector('.focus-map-reading .collaboration-inspector')
        const rows = [...port.querySelectorAll('.collaboration-relation')]
        const prior = port.scrollTop, bounds = port.getBoundingClientRect()
        const visible = row => {
          const box = row.getBoundingClientRect()
          return box.height > 0 && box.top >= bounds.top && box.bottom <= bounds.bottom &&
            row.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        }
        const initial = rows.filter(visible).length
        port.scrollTop = port.scrollHeight
        const lastReachable = visible(rows.at(-1)), scrolled = port.scrollTop
        port.scrollTop = prior
        return {initial, count:rows.length, lastReachable, scrolled}
      })()`)
      assert.equal(result.narrowRelations.count, 4)
      assert.ok(result.narrowRelations.initial >= 3 && result.narrowRelations.lastReachable, JSON.stringify(result.narrowRelations))
      await read('window.unifiedFocusProof.theme("dark")')
      await click('.collaboration-map__locate')
      const locatedCardFits = () => read(`(() => {
        const card = document.querySelector('.collaboration-map button.focus-context[data-session-id="working"]')
        const canvas = document.querySelector('.collaboration-canvas')?.getBoundingClientRect()
        const box = card?.getBoundingClientRect()
        const hud = document.querySelector('.collaboration-canvas__hud')?.getBoundingClientRect()
        const title = card?.querySelector('strong')?.getBoundingClientRect()
        return Boolean(box?.width && canvas && hud && title && box.left >= canvas.left && box.right <= canvas.right && box.top >= canvas.top && box.bottom <= hud.top && card.contains(document.elementFromPoint((title.left + title.right) / 2, (title.top + title.bottom) / 2)))
      })()`)
      await until('the original located card fits inside the narrow canvas', locatedCardFits)
      await until('relation labels clear the narrow context locator', () => read(`(() => {
        const locator = document.querySelector('.collaboration-map__locate').getBoundingClientRect()
        const captions = [...document.querySelectorAll('.collaboration-edge__caption')].map(label => label.getBoundingClientRect())
        return captions.length > 0 && captions.every(box => box.right <= locator.left || box.left >= locator.right ||
          box.bottom <= locator.top || box.top >= locator.bottom)
      })()`))
      await frame('addressing-map-narrow', 'Focus Map at 480 px with reduced motion')
      await click(restore)
      await until('stacked Map and working Agent', () => read(`(() => {
        const canvas = document.querySelector('${map}')?.getBoundingClientRect()
        const pane = document.querySelector('${workface}')?.getBoundingClientRect()
        return canvas?.height && pane?.height && canvas.bottom <= pane.top
      })()`))
      await settle()
      await until('stacked Map keeps the selected Agent readable', locatedCardFits)
      await frame('addressing-map-stacked', 'Narrow Map above the working Agent with reduced motion')
      win.setContentSize(1440, 900)
      await motion('no-preference')
      await waitForMap()
      assert.equal(await draft(), original.draft)
      await click(expand)
      await waitForMap(true)
      await layouts.choose('cards')
      await until('original workface after switching to Cards', async () => await draft() === original.draft && !await collapsed())
      assert.deepEqual(await focused(), original.selection)
      await frame('addressing-return-wide', 'Cards and the original workface after leaving Map')
      await layouts.choose('map')
      await waitForMap()
      await click(expand)
      await waitForMap(true)
      assert.equal(await read('window.taskLayoutProof.checkpointView()'), 'map')
    }
    if (restoreOnly) {
      await layouts.choose('list')
      await until('original Agent and draft after restart', async () => Boolean(await draft()) && !await collapsed())
      await frame('addressing-restored-workface', 'The original Agent workface in the second Electron process')
    }
    result.selection = await focused()
    result.topology = await read('window.taskLayoutProof.topology()')
    result.layout = restoreOnly ? 'list' : 'map'
    result.passed = true
    return
  }
  const watchDisclosure = (selector, eventName) => read(`document.querySelector(${JSON.stringify(selector)}).addEventListener(${JSON.stringify(eventName)}, event => {
    if (event.currentTarget !== event.target) return
    for (const animation of event.target.getAnimations()) {
      animation.pause()
      animation.currentTime = animation.effect.getTiming().duration * 0.2
    }
  }, {once:true})`)
  const disclosureFrame = selector => read(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)})
    const animation = node?.getAnimations().find(item => (item.transitionProperty === 'opacity' || item.animationName === 'focus-detail-reveal') && item.playState === 'paused')
    return animation ? { duration: animation.effect.getTiming().duration, opacity: Number(getComputedStyle(node).opacity) } : null
  })()`)
  const playAnimations = expression => read(`Promise.allSettled((${expression}).getAnimations().map(animation => {animation.play(); return animation.finished}))`)
  const movePointer = async selector => {
    const point = await read(`(() => {
      const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
      return {x:rect.left + rect.width / 2,y:rect.top + rect.height / 2}
    })()`)
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseMoved',...point})
  }
  const rowFacts = id => read(`(() => {
    const button = document.querySelector(${JSON.stringify(task(id))})
    if (!button) return null
    const row = button.closest('[data-focus-card-key]')
    const title = button.querySelector('.focus-task-list__title')
    const summary = button.querySelector('.focus-task-list__summary')
    const detail = button.querySelector('.focus-task-list__detail')
    const status = button.querySelector('.focus-task-list__state')
    const time = button.querySelector('.focus-task-list__time')
    const subagents = button.querySelector('.focus-task-list__subagents')
    const subagentStates = subagents?.querySelector('.focus-task-list__subagent-states')
    const subagentCount = subagents?.querySelector('.focus-task-list__subagent-count')
    const tag = row.querySelector('[data-focus-zone-footer]')
    const visible = node => Boolean(node?.getClientRects().length && getComputedStyle(node).visibility === 'visible')
    const tagBounds = tag?.getBoundingClientRect()
    const listBounds = row.closest('.focus-project-lanes__rows').getBoundingClientRect()
    return {
      name: title?.textContent,
      width: button.getBoundingClientRect().width,
      height: button.getBoundingClientRect().height,
      titleWidth: title?.getBoundingClientRect().width,
      titleFits: title?.scrollWidth <= title?.clientWidth + 1,
      summary: visible(summary) ? { text: summary.textContent.trim(), top: summary.getBoundingClientRect().top,
        emphasis: summary.querySelector('.markdown-excerpt strong')?.textContent } : null,
      titleTop: title?.getBoundingClientRect().top,
      hasDetail: visible(detail),
      recovery: button.querySelector('[data-recovery]')?.dataset.recovery,
      explanation: detail?.querySelector('.focus-task-list__explanation')?.textContent,
      mark: button.querySelector('[data-focus-state-icon]')?.dataset.focusStateIcon,
      bucket: button.dataset.bucket,
      activity: button.dataset.activity,
      status: visible(status) ? status.textContent : null,
      time: visible(time),
      subagents: subagents ? {states: visible(subagentStates) ? subagentStates.textContent.trim() : null,
        statesWidth: visible(subagentStates) ? subagentStates.clientWidth : null,
        statesContentWidth: visible(subagentStates) ? subagentStates.scrollWidth : null,
        count: visible(subagentCount) ? subagentCount.textContent.trim() : null, title: subagents.title} : null,
      tag: visible(tag) ? tag.textContent.trim() : null,
      tagInViewport: visible(tag) && tagBounds.top >= listBounds.top && tagBounds.bottom <= listBounds.bottom,
      accessibleName: button.getAttribute('aria-label'),
      accessibleDescription: button.getAttribute('aria-description'),
    }
  })()`)
  async function checkList() {
    const [ordinary, request, web, api] = await Promise.all(['working','permission','branch-web','branch-api'].map(rowFacts))
    assert.ok(ordinary?.titleWidth > 0 && ordinary.mark, 'The actual List consumer gives the original task its own visible title and state shape')
    assert.equal(ordinary.status, null, 'Ordinary state text does not occupy the title column')
    assert.ok(ordinary.accessibleName.includes('Working'), 'The original ordinary state remains in the accessible name')
    assert.ok(request?.status?.includes('Request pending'), 'A real request retains its visible state')
    assert.ok(web?.name && web.name === api?.name, 'The two independently placed tasks carry the same original title')
    assert.equal(web.tag, 'web', 'The first original worktree remains readable beside its task')
    assert.equal(api.tag, 'api', 'The second original worktree remains readable beside its task')
    return {ordinary, request, web, api}
  }
  const listWidth = () => read('document.querySelector(".global-focus-layout > .global-focus-main").getBoundingClientRect().width')
  async function setSplitWidth(target) {
    let width = 1140
    for (let attempt=0; attempt<5; attempt++) {
      win.setContentSize(width, 900)
      await settle()
      const actual = await listWidth()
      if (Math.abs(actual-target) <= 2) return actual
      width += Math.round((target-actual) / (1-0.618))
    }
    throw Error('Could not size real split List to ' + target + ' px')
  }
  await until('Focus addressing control and original tasks', () => read('!!window.taskLayoutProof && document.querySelectorAll(".focus-context[data-session-id]").length >= 4 && !!document.querySelector(' + JSON.stringify(mode('list')) + ')'))
  await until('the original project has a folded History count', async () => (await history()).expanded === 'false')
  assert.deepEqual(await history(), { expanded: 'false', count: 'History3', saved: false })
  assert.equal(await read(`document.querySelectorAll(${JSON.stringify(arrange)}).length`), 1)
  assert.equal(await read(`Boolean(document.querySelector('.focus-task-toolbar'))`), false)
  if (restoreOnly) {
    await expectLayout('list')
    assert.equal(await read('window.taskLayoutProof.restored'), true)
    await layouts.checked('list')
    result.topology=await read('window.taskLayoutProof.topology()')
    result.layout = 'list'
    await frame('restored-list', 'The original private user document restores List in a second Electron process')
    result.passed = true
    return
  }

  await expectLayout('cards')
  assert.equal(await read('window.taskLayoutProof.restored'), false)
  const before = await read('window.unifiedFocusProof.facts()')
  const first = task('working')
  const rowHeight = () => read('document.querySelector(' + JSON.stringify(first) + ').getBoundingClientRect().height')
  const cardsHeight = await rowHeight()
  await read('window.unifiedFocusProof.theme("dark")')
  await frame('cards-dark', 'Default Cards in the original Focus project')
  await motion('no-preference')
  await layouts.checked('cards')
  await frame('addressing-control-dark', 'Cards is selected in the shared Focus view control')
  await layouts.choose('list')
  await expectLayout('list')
  const listHeight = await rowHeight()
  assert.ok(listHeight < cardsHeight, 'The actual Agent layout becomes denser: ' + listHeight + ' vs ' + cardsHeight)
  const filterButton = root + ' button[aria-label="Focus filters"]'
  const searchField = root + ' input[aria-label="Search contexts"]'
  const interactionSlider = '.focus-filter-menu input[aria-label="Interacted within"]'
  const shownTasks = () => read(`Array.from(document.querySelectorAll(${JSON.stringify(root + ' .focus-context[data-session-id]')})).map(item => item.dataset.sessionId).sort()`)
  assert.ok(await read(`document.querySelector(${JSON.stringify(searchField)}).closest('.focus-search-group').contains(document.querySelector(${JSON.stringify(filterButton)}))`))
  const beforeFilter = await read('window.taskLayoutProof.topology()')
  await click(filterButton)
  await until('the original filter contains a native interaction slider', () => read(`Boolean(document.querySelector(${JSON.stringify(interactionSlider)}))`))
  await key('Tab', 'Tab', 9)
  await key('Tab', 'Tab', 9)
  assert.equal(await read(`document.activeElement === document.querySelector(${JSON.stringify(interactionSlider)})`), true)
  await key('Home', 'Home', 36)
  assert.equal(await read(`document.querySelector(${JSON.stringify(interactionSlider)}).getAttribute('aria-valuetext')`), 'Past 15 minutes')
  assert.deepEqual(await shownTasks(), ['branch-api', 'working'], 'Recent interaction includes only an exact user visit or human input')
  const entryTimes = await read(`Object.fromEntries([...document.querySelectorAll(".focus-context[data-session-id]")].map(node => [node.dataset.sessionId, Number(node.querySelector("[data-focus-interaction-at]")?.dataset.focusInteractionAt)]))`)
  assert.ok(entryTimes.working > entryTimes['branch-api'], 'The selected reading uses the known visit and input timestamps, rather than fresh backend activity')
  const projectTime = await read('Number(document.querySelector(".focus-project-frame__heading [data-focus-interaction-at]")?.dataset.focusInteractionAt)')
  assert.equal(projectTime, entryTimes.working, 'The project header uses the latest visible matching interaction')
  assert.equal(await read("Boolean(document.querySelector('.focus-toolbar .focus-filter-chips'))"), false, 'Applied conditions cannot overflow the top bar')
  await frame('interaction-filter-wide', 'The original Focus menu filters by an observed recent interaction')
  const attentionFilter = '.focus-filter-menu [data-focus-state="attention"]'
  await click(attentionFilter)
  assert.deepEqual(await shownTasks(), [], 'Other facets intersect the interaction range')
  await click(attentionFilter)
  assert.deepEqual(await shownTasks(), ['branch-api', 'working'])
  await read(`document.querySelector('.focus-filter-menu__options').scrollTop = 0; document.querySelector(${JSON.stringify(interactionSlider)}).focus()`)
  await key('ArrowRight', 'ArrowRight', 39)
  assert.deepEqual(await shownTasks(), ['branch-api', 'reading', 'working'])
  await read(`document.querySelector(${JSON.stringify(interactionSlider)}).focus()`)
  for (const _ of [0, 1]) await key('ArrowRight', 'ArrowRight', 39)
  assert.equal(await read(`document.querySelector(${JSON.stringify(interactionSlider)}).getAttribute('aria-valuetext')`), 'Past 24 hours')
  assert.deepEqual(await shownTasks(), ['branch-api', 'reading', 'working'], 'A visit older than 24 hours is not replaced by task activity')
  for (const _ of [0, 1]) await key('ArrowLeft', 'ArrowLeft', 37)
  win.setContentSize(420, 900)
  await motion('reduce')
  await read('window.unifiedFocusProof.theme("light")')
  await frame('interaction-filter-narrow', 'Integrated Focus search and adjustable recent interaction at 420px')
  await key('ArrowLeft', 'ArrowLeft', 37)
  await key('Escape', 'Escape', 27)
  await until('Escape returns to the original filter', () => read(`document.activeElement === document.querySelector(${JSON.stringify(filterButton)})`))
  await read(`document.querySelector(${JSON.stringify(searchField)}).focus()`)
  await win.webContents.debugger.sendCommand('Input.insertText', {text:'灰度报告'})
  assert.deepEqual(await shownTasks(), ['branch-api'], 'Text search intersects the interaction range')
  await frame('interaction-search-narrow', 'Text search and the active interaction filter share one narrow control')
  await click(filterButton)
  assert.ok(await read(`[...document.querySelectorAll('.focus-filter-menu [role="menuitem"]')].some(item => item.textContent === 'Search conversations' && !item.hasAttribute('data-disabled'))`))
  await frame('interaction-search-menu-narrow', 'The narrow filter menu names the enabled conversation text search')
  await key('Escape', 'Escape', 27)
  win.setContentSize(1440, 900)
  await motion('no-preference')
  await read('window.unifiedFocusProof.theme("dark")')
  await frame('interaction-search-wide', 'Original conversation history, Drafts and sorting show distinct actions')
  await click(filterButton)
  const endOfRail = await read(`(() => { const box = document.querySelector(${JSON.stringify(interactionSlider)}).getBoundingClientRect(); return {x:box.right-6,y:box.top+box.height/2} })()`)
  for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type,...endOfRail,button:'left',clickCount:1})
  assert.equal(await read(`document.querySelector(${JSON.stringify(interactionSlider)}).getAttribute('aria-valuetext')`), 'Any time')
  assert.deepEqual(await shownTasks(), ['branch-api', 'branch-web'], 'Any time removes only the interaction filter')
  await key('Escape', 'Escape', 27)
  await read(`document.querySelector(${JSON.stringify(searchField)}).select()`)
  await key('Backspace', 'Backspace', 8)
  assert.equal(await read(`document.querySelector(${JSON.stringify(searchField)}).value`), '')
  assert.deepEqual(await read('window.taskLayoutProof.topology()'), beforeFilter)
  result.interactionFilter = { keyboard: true, pointer: true, textIntersection: true, facetIntersection: true, originalTopology: true }
  const chooseOrder = async label => {
    await click(arrange)
    const menu = '.focus-scan-actions__menu'
    await until('opened Focus actions', () => read(`!!document.querySelector(${JSON.stringify(menu)})`))
    const item = await read(`[...document.querySelectorAll('.focus-scan-actions__menu [role="menuitemradio"]')].findIndex(button => button.textContent.trim() === ${JSON.stringify(label)})`)
    assert.notEqual(item, -1)
    await click(menu + ' [role="group"] [role="menuitemradio"]:nth-child(' + (item + 1) + ')')
    await until('the project order menu closed', () => read(`!document.querySelector(${JSON.stringify(menu)})`))
    await settle()
  }
  const projectOrder = () => read(`[...document.querySelectorAll('.focus-project-lanes__rows > .focus-project-frame')].map(node => node.querySelector('.focus-project-frame__heading strong')?.textContent)`)
  const defaultOrder = await projectOrder()
  await chooseOrder('Project name')
  result.orderEvidence = { before: defaultOrder, after: await projectOrder(), choice: await read(`document.querySelector(${JSON.stringify(arrange)}).title`) }
  assert.notDeepEqual(result.orderEvidence.after, defaultOrder, JSON.stringify(result.orderEvidence))
  assert.equal((await projectOrder())[0], 'Archive')
  await click(arrange)
  assert.equal(await read("document.querySelector('.focus-scan-actions__menu [aria-checked=true]')?.textContent.trim()"), 'Project name')
  await frame('focus-project-sort', 'Project orders are explicit and the current order is checked')
  await key('Escape', 'Escape', 27)
  await chooseOrder('Task priority')
  assert.deepEqual(await projectOrder(), defaultOrder)
  result.projectSort = true

  const sourceNotice = '.recent-focus__controls .focus-source-status'
  await until('an original history source warning is present', () => read(`Boolean(document.querySelector("${sourceNotice}"))`))
  assert.equal(await read("Boolean(document.querySelector('.focus-toolbar .focus-source-status'))"), false)
  await click(sourceNotice + ' .service-disclosure__trigger')
  const noticeDetails = sourceNotice + ' .service-disclosure__details:popover-open'
  await until('visible original source details', () => read(`Boolean(document.querySelector("${noticeDetails}"))`))
  assert.equal(await read(`document.querySelector("${noticeDetails} .focus-source-status__entry button")?.textContent`), 'Connection settings')
  await frame('focus-source-action', 'History warnings stay beside the timeline with the exact affected Host')
  const checkAgain = noticeDetails + ' section > button'
  const initialReads = await read('window.focusSourceProof.reads()')
  await click(checkAgain)
  await until('one pending history check', () => read('window.focusSourceProof.pending()'))
  await until('pending read is visible', () => read(`document.querySelector("${checkAgain}")?.textContent === 'Checking history…'`))
  await read('window.focusSourceProof.settle()')
  await until('unchanged response is visible in the same disclosure', () => read(`document.querySelector("${noticeDetails} [role=status]")?.textContent === 'Some history is still unavailable.'`))
  await click(noticeDetails + ' .focus-source-status__entry button')
  await until('the exact original connection settings open', () => read("Boolean(document.querySelector('[data-settings-host=fixture-archive-device]'))"))
  await click('[aria-label="Close settings"]')
  await click(sourceNotice + ' .service-disclosure__trigger')
  await until('original source still has an unconfirmed read', () => read(`Boolean(document.querySelector("${noticeDetails}"))`))
  await click(checkAgain)
  await until('another explicit history check', () => read('window.focusSourceProof.pending()'))
  await read('window.focusSourceProof.recover()')
  await until('only a successful source read removes the notice', () => read(`!document.querySelector("${sourceNotice}")`))
  assert.equal(await read('window.focusSourceProof.reads()'), initialReads + 2)
  result.sourceChecks = true

  result.refinement = { wide: await checkList(), narrow: [] }
  const { ordinary } = result.refinement.wide
  assert.match(ordinary.summary?.text ?? '', /release-checklist\.md/, 'Working shows the actual observed activity on its title line')
  assert.ok(Math.abs(ordinary.summary.top - ordinary.titleTop) < 8 && !ordinary.hasDetail)
  assert.equal((await rowFacts('rollout'))?.subagents, null, 'A different Run cannot supply child observations to the current task')
  assert.equal((await rowFacts('retention'))?.subagents, null, 'A different native Session cannot supply child observations to the current task')
  const observedParent = await rowFacts('working')
  const summary = observedParent?.subagents
  assert.ok(summary, 'The exact original task displays its observed subagents')
  assert.ok(summary.states, 'The wide parent row shows its observed state mix')
  assert.ok(summary.statesWidth >= summary.statesContentWidth, 'All four states fit in the actual wide parent row')
  for (const expected of ['1 waiting', '1 running', '1 completed', '1 unknown']) {
    assert.ok(summary.title.includes(expected), `Original parent summary includes ${expected}`)
    assert.ok(observedParent.accessibleDescription?.includes(expected), `Original parent accessible description includes ${expected}`)
  }
  result.subagents = { initial: summary, differentRun: 'excluded', differentNativeSession: 'excluded' }
  await frame('list-dark', 'Compact project rows at desktop width')
  const firstRow = `document.querySelector(${JSON.stringify(first)}).closest('[data-focus-card-key]')`
  await read(`${firstRow}.addEventListener('transitionrun', event => {
    if (event.target !== event.currentTarget || event.propertyName !== 'background-color') return
    const animation = event.target.getAnimations().find(item => item.transitionProperty === 'background-color')
    if (animation) {
      animation.pause()
      animation.currentTime = animation.effect.getTiming().duration * 0.5
    }
  }, {once:true})`)
  const originalY = await read(`document.querySelector(${JSON.stringify(first)}).getBoundingClientRect().top`)
  const originalTag = await read(`${firstRow}.querySelector('[data-focus-zone-footer]').getBoundingClientRect().x`)
  await movePointer(first)
  await until('row color transition in flight', () => read(`${firstRow}.getAnimations().some(item => item.playState === 'paused' && item.transitionProperty === 'background-color')`))
  assert.equal(await read(`document.querySelector(${JSON.stringify(first)}).getBoundingClientRect().top`), originalY, 'Pointer feedback leaves the original task position stable')
  assert.equal(await read(`${firstRow}.querySelector('[data-focus-zone-footer]').getBoundingClientRect().x`), originalTag)
  await frame('row-hover-transition', 'Actual List row hover halfway through its background-color transition')
  await playAnimations(firstRow)
  const press = await read(`(() => {const {x,y,width,height} = document.querySelector(${JSON.stringify(first)}).getBoundingClientRect(); return {x:x+width/2,y:y+height/2}})()`)
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',...press,button:'left',clickCount:1})
  assert.ok(await read(`${firstRow}.matches(':active') && getComputedStyle(${firstRow}).transitionDuration==='0.08s'`))
  await movePointer(mode('list'))
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',x:1,y:1,button:'left',clickCount:1})
  assert.equal(await read(`${firstRow}.matches(':active')`), false)
  result.refinement.hoverStable = true
  result.refinement.pressResponds = true

  const resultSelector = JSON.stringify(task('audit'))
  await read(`document.querySelector(${resultSelector}).scrollIntoView({block:'center'})`)
  await until('the visible result mounts its original recap', () => read(`document.querySelector(${resultSelector})?.closest('[data-focus-card-key]').dataset.focusCardBody === 'mounted'`))
  const [resultRow, recoveryRow, staleRow, withoutRoster, unseen] = await Promise.all(['audit','interrupted','reading','coverage','unobserved-run'].map(rowFacts))
  assert.equal(resultRow.bucket, 'results')
  assert.equal(resultRow.activity, 'unknown', 'The completed Result has separate unconfirmed child activity')
  assert.equal(resultRow.status, null, 'A completed Result cannot grow a second line for Idle')
  assert.match(resultRow.accessibleName, /Idle/)
  assert.match(resultRow.summary?.text ?? '', /退款材料已复核/, 'Results reuse the original result excerpt')
  assert.equal(resultRow.summary.emphasis, '退款材料已复核')
  assert.match(resultRow.accessibleDescription, /退款材料已复核/)
  assert.ok(Math.abs(resultRow.summary.top - resultRow.titleTop) < 8 && !resultRow.hasDetail)
  assert.match(resultRow.subagents.title, /coverage unknown/i, 'An incomplete roster does not claim zero observed children as complete coverage')
  assert.equal(staleRow.bucket, 'idle')
  assert.match(staleRow.summary?.text ?? '', /Activity signal expired/)
  assert.match(staleRow.accessibleDescription, /Last confirmed working/)
  assert.equal(staleRow.hasDetail, false, 'An expired activity observation stays on one line')
  assert.equal(withoutRoster.subagents, null, 'A missing roster does not claim any child state')
  assert.equal(recoveryRow.hasDetail, false, 'A confirmed interruption stays on one line')
  assert.equal(recoveryRow.summary?.text, 'Activity not confirmed', 'The original Run ending does not establish the task outcome')
  assert.equal(recoveryRow.recovery, 'unconfirmed')
  assert.equal(recoveryRow.height, ordinary.height)
  assert.match(recoveryRow.accessibleDescription, /The Runtime restarted and interrupted this Run/)
  assert.match(unseen.status, /Run not observed/)
  assert.equal(unseen.recovery, 'unconfirmed')
  assert.equal(unseen.hasDetail, true)
  assert.equal(unseen.explanation, 'The original Run observation is unavailable.')
  result.refinement.resultRow = resultRow
  result.refinement.recoveryRow = recoveryRow
  result.refinement.unobservedRow = unseen
  result.refinement.staleRow = staleRow
  await settle()
  await frame('list-results-dark', 'Results stay single-line with the rest of the Focus list')
  const recovery = JSON.stringify(task('interrupted'))
  await read(`document.querySelector(${recovery}).scrollIntoView({block:'center'}); document.querySelector(${recovery}).focus()`)
  await frame('recovery-compact-wide', 'Activity and recovery stay distinct while the unobserved Run retains its explanation')
  await key(' ', 'Space', 32)
  await until('the original recovery reason opens in Quick Look', () => read(`document.querySelector('.agent-information-reader__service')?.textContent.includes('The Runtime restarted and interrupted this Run.')`))
  await frame('recovery-quick-look', 'Keyboard Quick Look reads the original recovery reason')
  await key('Escape', 'Escape', 27)
  await until('closing the reason returns to its original interrupted row', () => read(`document.activeElement===document.querySelector(${recovery}) && !document.querySelector('.agent-information-reader')`))
  await read(`document.querySelector(${JSON.stringify(historyToggle)}).scrollIntoView({block:'center'})`)
  result.projectHistory = { initial: await history() }
  await frame('history-folded-wide', 'The original project has only the folded History count')
  const historyContent = '.focus-project-history__content'
  await watchDisclosure(historyContent, 'transitionrun')
  await click(historyToggle)
  await until('the original saved task is visible in the open project History', async () => (await history()).saved)
  result.projectHistory.opened = await history()
  await read(`document.querySelector('[data-project-history] [role="list"]').lastElementChild.scrollIntoView({block:'end'})`)
  await settle()
  result.projectHistory.move = await disclosureFrame(historyContent)
  assert.ok(result.projectHistory.move?.opacity < 1, 'History content visibly enters after the original explicit click')
  await frame('history-opening', 'Opening frame of the original history disclosure')
  await playAnimations(`document.querySelector(${JSON.stringify(historyContent)})`)
  await frame('history-open-wide', 'Explicitly opening History reveals the original saved tasks')
  await read(`document.querySelector(${JSON.stringify(historyToggle)}).blur(); document.querySelector(${JSON.stringify(historyToggle)}).focus()`)
  await settle()
  assert.equal(await read(`document.querySelector(${JSON.stringify(historyContent)}).getAnimations().length`), 0, 'Refocusing open History does not restart the transition')
  result.projectHistory.refocusQuiet = true
  await click(historyToggle)
  assert.equal((await history()).saved, false)
  await read('document.querySelector(".focus-project-lanes__rows").scrollTop = 0')

  win.setContentSize(420, 800)
  await read('window.unifiedFocusProof.theme("light")')
  await motion('reduce')
  await settle()
  assert.equal(await read(`getComputedStyle(document.querySelector(${JSON.stringify(first)})).transitionDuration`), '0s')
  result.projectHistory.narrowArrangeVisible = await read(`(() => {
    const button = document.querySelector(${JSON.stringify(arrange)})
    const bounds = button?.getBoundingClientRect()
    const toolbar = button?.parentElement.getBoundingClientRect()
    return Boolean(bounds?.width && bounds.left >= toolbar.left && bounds.right <= Math.min(toolbar.right, innerWidth))
  })()`)
  assert.equal(result.projectHistory.narrowArrangeVisible, true, 'Arrange stays in reach at the narrow viewport')
  await frame('list-narrow-light', 'Light 420px scan in reduced motion')
  await read(`document.querySelector(${recovery}).scrollIntoView({block:'center'})`)
  await frame('recovery-compact-narrow', 'Task and recovery marks at 420px with reduced motion')
  await click(historyToggle)
  assert.ok((await history()).saved)
  await settle()
  assert.equal(await read(`document.querySelector(${JSON.stringify(historyContent)}).getAnimations().length`), 0)
  result.projectHistory.reducedMotion = true
  await click(historyToggle)
  await read('document.querySelector(".focus-project-lanes__rows").scrollTop = 0')
  await layouts.checked('list')
  await frame('addressing-control-420', 'List is selected at 420 px and the shared control remains available')
  win.setContentSize(1440, 900)
  await motion('no-preference')
  await settle()
  await read('document.querySelector(' + JSON.stringify(first) + ').focus()')
  await key('ArrowDown', 'ArrowDown', 40)
  const next = await read('document.activeElement?.closest("[data-focus-card-key]")?.dataset.focusCardKey')
  assert.ok(next, 'Down moves focus to another original task')
  assert.notEqual(next, await read('document.querySelector(' + JSON.stringify(first) + ').closest("[data-focus-card-key]").dataset.focusCardKey'))
  await key('ArrowUp', 'ArrowUp', 38)
  assert.equal(await read('document.activeElement===document.querySelector(' + JSON.stringify(first) + ')'), true)
  await key(' ', 'Space', 32)
  await until('Space opens the original reader', () => read('!!document.querySelector(".agent-information-reader")'))
  const details = '.agent-information-reader details.agent-subagent-details'
  await until('Quick Look contains the parent’s subagent disclosure', () => read(`Boolean(document.querySelector(${JSON.stringify(details + ' > summary')}))`))
  await watchDisclosure(details + ' > ul', 'animationstart')
  await click(details + ' > summary')
  const childRows = () => read(`Array.from(document.querySelectorAll(${JSON.stringify(details + '[open] [data-subagent-id]')})).map(item => ({id: item.dataset.subagentId, state: item.dataset.subagentState, label: item.textContent.trim()}))`)
  const expectedChildren = new Map([
    ['compare-release-data', ['running', /Running/]],
    ['check-payment-access', ['waiting', /Waiting for permission/]],
    ['review-release-notes', ['completed', /Completed/]],
    ['verify-rollback-plan', ['unknown', /Status unknown/]],
  ])
  const children = await childRows()
  assert.equal(children.length, expectedChildren.size)
  for (const child of children) {
    assert.ok(expectedChildren.has(child.id), `Quick Look retained exact child ${child.id}`)
    const [state, label] = expectedChildren.get(child.id)
    assert.equal(child.state, state)
    assert.match(child.label, label)
  }
  assert.equal(await read(`Boolean(document.querySelector(${JSON.stringify(details + ' [data-subagent-id] button, ' + details + ' [data-subagent-id] a')}))`), false)
  result.subagents.details = children
  await settle()
  result.subagents.move = await disclosureFrame(details + ' > ul')
  assert.ok(result.subagents.move?.opacity < 1, 'The original subagent disclosure has a visible entry')
  await frame('subagents-opening', 'Opening frame of the original Agent subagent disclosure')
  await playAnimations(`document.querySelector(${JSON.stringify(details + ' > ul')})`)
  await frame('quick-look-subagents', 'Original Agent Quick Look expands the read-only subagent states')
  await read('window.taskLayoutProof.settleChild()')
  await until('open Quick Look reflects the original child completion', async () =>
    (await childRows()).some(child => child.id === 'compare-release-data' && child.state === 'completed'))
  const changedParent = await rowFacts('working')
  assert.equal(changedParent.mark, result.refinement.wide.ordinary.mark, 'A child-only completion keeps the otherwise working parent')
  assert.equal(changedParent.height, result.refinement.wide.ordinary.height, 'A child-only update preserves the parent row height')
  assert.match(changedParent.subagents.title, /2 completed/, 'The same parent row reflects the child-only change')
  assert.doesNotMatch(changedParent.subagents.title, /running/)
  result.subagents.completed = {summary: changedParent.subagents, details: await childRows(), unchangedParent: changedParent.mark}
  await key('Escape', 'Escape', 27)
  await until('Escape returns to the original row', () => read('!document.querySelector(".agent-information-reader") && document.activeElement===document.querySelector(' + JSON.stringify(first) + ')'))
  await key('Enter', 'Enter', 13)
  const workface = '.global-session-workspace [data-fixture-session="working"]'
  await until('Enter opens the original Agent workface', () => read('!!document.querySelector(' + JSON.stringify(workface) + ')'))
  const draft = () => read('document.querySelector(' + JSON.stringify(workface + ' textarea') + ')?.value')
  assert.equal(await draft(), before.drafts.working)
  const originalKey = await read('document.querySelector(' + JSON.stringify(first) + ').closest("[data-focus-card-key]").dataset.focusCardKey')
  await frame('selected-workface', 'Original selection and draft with the list and workface open')
  await layouts.choose('map')
  await until('one Map action activates the original Map view', () => read(`Boolean(document.querySelector(${JSON.stringify(map)}))`))
  assert.equal(await read('document.querySelector(".global-session-workspace").hidden'), false, 'Map keeps the selected workface')
  await frame('addressing-map', 'Map and the selected workface share Focus')
  await layouts.choose('list')
  await expectLayout('list')
  await until('returning from Map restores the original selected workface', async () => await draft() === before.drafts.working)
  assert.equal(await read('document.querySelector("[data-focus-agent-selected=true]")?.dataset.focusCardKey'), originalKey)
  result.addressing = { mapDirect: true, collapsedWorkface: false, returnedLayout: 'list', restoredSelectedDraft: true }

  for (const width of [420, 360]) {
    const actual = await setSplitWidth(width)
    await read('document.querySelector(".focus-project-lanes__rows").scrollTop = 0')
    await settle()
    const rows = await checkList()
    assert.ok(rows.ordinary.titleFits, 'The original title remains readable in a narrow split')
    assert.equal(rows.ordinary.summary, null, 'Optional activity copy yields to the task and subagent count')
    assert.equal(rows.ordinary.subagents.count, '4', 'The narrow split keeps the exact observed subagent count visible')
    assert.equal(rows.ordinary.subagents.states, null, 'The narrow split reserves detailed state text for Quick Look')
    assert.ok(rows.web.tagInViewport && rows.api.tagInViewport, 'The actual split screenshot includes both worktree Tags')
    if (width === 360) assert.equal(rows.ordinary.time, false, 'Time yields at the most constrained List width')
    assert.equal(await draft(), before.drafts.working)
    result.refinement.narrow.push({width, actual, ...rows})
    assert.deepEqual(await read(`[...document.querySelectorAll('.focus-toolbar input, .focus-toolbar button')].filter(node => node.getClientRects().length).filter(node => {
      const r = node.getBoundingClientRect()
      return !node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    }).map(node => node.getAttribute('aria-label') ?? node.title)`), [], 'Visible toolbar controls keep independent pointer targets')
    await frame('split-list-'+width, 'Original workface and task List at an actual '+width+' px split, reduced motion')
  }
  win.setContentSize(1080, 480)
  await settle()
  const selectedVisible = () => read(`(() => {
    const row = document.querySelector('[data-focus-agent-selected="true"]')
    const port = row.closest('.focus-project-lanes__rows')
    const box = row.getBoundingClientRect(), viewport = port.getBoundingClientRect()
    return { key:row.dataset.focusCardKey, visible:box.top >= viewport.top - 1 && box.bottom <= viewport.bottom + 1, scrollable:port.scrollHeight > port.clientHeight, scroll:port.scrollTop }
  })()`)
  await read('document.querySelector(' + JSON.stringify(first) + ').scrollIntoView({block:"center"})')
  const beforeSwitch = await selectedVisible()
  assert.ok(beforeSwitch.scrollable && beforeSwitch.visible, 'Selected task starts within a truly scrollable project list')
  await layouts.choose('cards')
  await expectLayout('cards')
  const afterCards = await selectedVisible()
  assert.ok(afterCards.visible && afterCards.key === beforeSwitch.key, 'Card reflow preserves the visible original task')
  await read(`document.querySelector(${JSON.stringify(mode('cards'))}).focus()`)
  await layouts.checked('cards')
  for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
    type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9, modifiers: 8,
  })
  await until('Shift+Tab reaches the List view', () => read(`document.activeElement === document.querySelector(${JSON.stringify(mode('list'))})`))
  await key('Enter', 'Enter', 13)
  await expectLayout('list')
  assert.equal(await draft(), before.drafts.working)
  assert.equal(await read('document.querySelector("[data-focus-agent-selected=true]")?.dataset.focusCardKey'), originalKey)
  const afterList = await selectedVisible()
  assert.ok(afterList.visible && afterList.key === beforeSwitch.key, 'List reflow preserves the visible original task')
  result.scroll = {beforeSwitch, afterCards, afterList}
  const after = await read('window.unifiedFocusProof.facts()')
  assert.deepEqual(after.runs, before.runs)
  assert.deepEqual(after.drafts, before.drafts)
  const applyInteractionRange = async (uncapped = false) => {
    await click(filterButton)
    await until('open the range in the original split workface', () => read(`Boolean(document.querySelector(${JSON.stringify(interactionSlider)}))`))
    await read(`document.querySelector(${JSON.stringify(interactionSlider)}).focus()`)
    if (uncapped) await key('End', 'End', 35)
    else {
      await key('Home', 'Home', 36)
      for (const _ of [0, 1, 2]) await key('ArrowRight', 'ArrowRight', 39)
      assert.equal(await read(`document.querySelector(${JSON.stringify(interactionSlider)}).getAttribute('aria-valuetext')`), 'Past 24 hours')
    }
    await key('Escape', 'Escape', 27)
  }
  win.setContentSize(1440, 900)
  await read('window.unifiedFocusProof.theme("dark")')
  await layouts.choose('cards')
  await applyInteractionRange()
  assert.deepEqual(await shownTasks(), ['branch-api', 'reading', 'working'])
  assert.equal(await draft(), before.drafts.working)
  await frame('focus-cards-workface-24h', 'Matching Cards show interaction age in the original split workface')
  await layouts.choose('list')
  await setSplitWidth(360)
  for (const id of ['branch-api', 'reading', 'working']) assert.ok(await read(`Boolean(document.querySelector(${JSON.stringify(task(id) + ' .focus-interaction-age')})?.getClientRects().length)`), 'Matching task interaction time remains visible in the narrow split: ' + id)
  await frame('focus-list-workface-24h-narrow', 'Matching compact rows keep their explanation at a 360px scan width')
  await applyInteractionRange(true)
  await click(root + ' .focus-toolbar [aria-label="Drafts"]')
  const shelf = '.focus-input-history'
  await until('draft shelf opened', () => read(`Boolean(document.querySelector('${shelf}'))`))
  const continueDraft = shelf + ' .focus-input-history__continue'
  assert.equal(await read(`document.querySelectorAll('${continueDraft}').length`), 1, 'Only an exact original draft offers navigation')
  await frame('focus-draft-shelf', 'Exact input can be resumed; unassociated input remains readable')
  await click(continueDraft)
  await until('the original draft Region is selected', () => read("!document.querySelector('.focus-input-history') && window.taskLayoutProof.selection()?.regionId === 'region-branch-api'"))
  assert.deepEqual((await read('window.taskLayoutProof.topology()')).drafts, beforeFilter.drafts)
  await click(task('working'))
  result.draftLocation = true
  result.topology=await read('window.taskLayoutProof.topology()')
  result.layout = await read('window.taskLayoutProof.checkpoint()')
  assert.equal(result.layout, 'list', 'Persisted preference must be the current List setting')
  result.scenes.push({cardsHeight,listHeight,selected:originalKey,keyboard:true,originalDraft:true})
  result.passed = true
}
