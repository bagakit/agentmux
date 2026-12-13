const assert = require('node:assert/strict')

module.exports = async ({ win, report, read, until, capture, paint }) => {
  const send = (method, params) => win.webContents.debugger.sendCommand(method, params)
  win.webContents.debugger.attach('1.3')
  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const ids = await read('topicsQuality.projectTree()')
  const before = await read('topicsQuality.originalWork()')
  const project = id => '[data-project-entry-space=' + JSON.stringify(id) + ']'
  const query = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const resize = async (width, height) => {
    win.setContentSize(width, height)
    await until('Content size', 'innerWidth === ' + width + ' && innerHeight === ' + height)
    await paint()
  }
  const click = async (selector, button = 'left', index = 0) => {
    const node = 'document.querySelectorAll(' + JSON.stringify(selector) + ')[' + index + ']'
    await until(selector, node + '?.getBoundingClientRect().width > 0')
    await read('if (!' + node + '.closest(".project-home-surface")) ' + node + '.scrollIntoView({block:"nearest"})')
    await paint()
    const point = await read(`(() => {
      const element = ${node}
      const rect = element.getBoundingClientRect(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      return { x, y, reachable: element.contains(document.elementFromPoint(x,y)) }
    })()`)
    assert.ok(point.reachable, selector + ' must be reachable')
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button, clickCount: 1 })
    }
    await paint()
  }
  const home = async id => {
    const row = query('[data-space-nav=' + JSON.stringify(id) + ']')
    await read(row + '.scrollIntoView({block:"nearest"})')
    const point = await read('(() => { const r = ' + row + '.getBoundingClientRect(); return { x:r.x + r.width / 2, y:r.y + r.height / 2 } })()')
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
    await paint()
    await click(project(id))
    await until('Project Home', query('[data-project-home]') + '?.dataset.projectHomeSpace === ' + JSON.stringify(id))
    assert.equal(await read('topicsQuality.facts().selection?.spaceId'), id)
    const current = await read(`(() => {
      const selected = ${query(project(id))}
      const shell = selected.closest('.project-rail-row-shell')
      return { selected: selected.getAttribute('aria-current'), count: shell.querySelectorAll('[aria-current=page]').length,
        active: Boolean(shell.querySelector('.project-rail-row--active')) }
    })()`)
    assert.deepEqual(current, { selected: 'page', count: 1, active: true })
  }
  await until('One home per project', 'document.querySelectorAll("[data-project-entry-space]").length >= 5')
  const rows = await read(`[...document.querySelectorAll('[data-project-entry-space]')].map(node => {
    const row = node.closest('[data-space-entry]').querySelector('.project-rail-row[data-space-nav]')
    return { id: node.dataset.projectEntrySpace, nav: row?.dataset.spaceNav, name: row?.querySelector('strong')?.textContent }
  })`)
  report.projects = rows
  const all = [ids.inbox, ids.library, ids.hybrid, ids.repo, ids.folder].sort()
  assert.deepEqual(rows.map(item => item.id).sort(), all)
  assert.deepEqual(rows.map(item => item.nav).sort(), all)
  const pins = await read('[...document.querySelectorAll("[data-space-pin-owner]")].map(node => node.dataset.spaceParent)')
  assert.deepEqual(pins.sort(), [ids.inbox, ids.repo].sort())
  const grouped = await read(`[...document.querySelectorAll('[data-space-folder]')]
    .filter(node => node.querySelector('[data-space-pin-owner]') && getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)')
    .map(node => node.dataset.spaceFolder)`)
  assert.deepEqual(grouped.sort(), pins)
  const overview = '[aria-label="Projects with Topics"]'
  const members = [ids.hybrid, ids.inbox, ids.library].map(id => rows.find(row => row.id === id).name)
  const cards = members.map(name => '.project-home__card[aria-label=' + JSON.stringify(name) + '] button')
  await click('[data-space-nav="space:topics"]')
  await until('All Topics overview', query(overview) + '?.checkVisibility()')
  await resize(760, 560)
  const globalHome = await capture('all-topics-narrow-dark', 'All Topics shows only projects with Topics', cards, overview)
  assert.deepEqual([...globalHome.cards].sort(), [...members].sort())
  for (const selector of cards) {
    const row = query(overview + ' ' + selector)
    assert.ok(await read(row + '?.innerText.includes("This Mac")'), 'Use the same device label as the project home')
    assert.equal(await read(row + '.offsetWidth'), await read(row + '.parentElement.clientWidth'), 'The whole row opens the project')
  }
  await click(overview + ' ' + cards[0])
  await until('Original project from All Topics', query('[data-project-home]') + '?.dataset.projectHomeSpace === ' + JSON.stringify(ids.hybrid))
  assert.equal(await read('topicsQuality.facts().selection.spaceId'), ids.hybrid)
  report.assertions.push({ name: 'all-topics-projects', members, selected: ids.hybrid, passed: true })
  await resize(1200, 800)
  await home(ids.inbox)
  await until('Default project monogram', query(project(ids.inbox)) + '?.querySelector("[data-monogram]")?.textContent === "I"')
  const tab = '[aria-label="Open tabs"] button'
  await until('Original Agent Tab', query(tab) + '?.textContent.includes("Interview follow-up")')
  assert.ok(await read(query(tab) + '?.innerText.includes("Shared across projects")'))
  await capture('projects-inbox-dark', 'Inbox, pinned Topic, Git branch and registered projects', [tab])
  await resize(760, 560)
  await capture('projects-inbox-narrow-dark', 'The shared Agent tab is visible without scrolling', [tab])
  await click(tab)
  await resize(1200, 800)
  await home(ids.library)
  await click(tab)
  const targets = await read('topicsQuality.placements().map(request => request.target)')
  assert.deepEqual(targets.map(item => item.spaceId), [ids.inbox, ids.library])
  for (const item of targets) assert.deepEqual({ tabId: item.tabId, regionId: item.regionId, zoneId: item.zoneId }, ids.original)
  await capture('projects-library-dark', 'Another knowledge project opens the same Agent workface', [tab])
  await home(ids.hybrid)
  const directory = '[data-topics-visible] .workspace-topic-entry'
  const topics = '[data-project-home] [aria-label="Topics"] .project-home__recent-item'
  const browse = '.project-home__browse'
  const expectDirectory = async () => {
    await until('Project directory shows its six Topics',
      `[...document.querySelectorAll('${directory}')].filter(node => node.checkVisibility()).length === 6`)
    assert.equal(await read(`[...document.querySelectorAll('${topics}, ${browse}')].some(node => node.checkVisibility())`),
      false, 'The visible directory already lists the project Topics')
  }
  await expectDirectory()
  assert.equal(await read('document.querySelector("[data-project-home] .project-home__lead") === null'), true,
    'No known activity means no preferred Topic')
  await capture('projects-combined-dark', 'The project directory lists its Topics once', ['.project-home__guide', '[aria-label="Open project Knowledge"]'])
  const directoryTopic = await read(`document.querySelectorAll('${directory}')[1].dataset.topicId`)
  await click(directory, 'left', 1)
  assert.equal(await read('topicsQuality.facts().selection.topicId'), directoryTopic)
  await home(ids.hybrid)
  await click('[data-surface-tools-toggle][aria-pressed="true"]')
  await until('Collapsed directory', query(browse) + '?.checkVisibility()')
  assert.equal(await read(query('[aria-label="Topics"] ' + browse) + '?.innerText'), 'View all 6')
  const topicActions = [browse, topics + ':nth-of-type(1)', topics + ':nth-of-type(2)']
  await capture('projects-combined-collapsed-dark', 'Project Home offers choices while the directory is closed', topicActions)
  await click(browse)
  await expectDirectory()
  await click('[aria-label="Show Knowledge"]')
  await until('Project Knowledge', query('.topic-navigation-panel__knowledge') + '?.checkVisibility()')
  assert.equal(await read(query('[aria-label="Open project Knowledge"]') + '?.checkVisibility()'), false)
  await resize(760, 560)
  await capture('projects-combined-narrow-dark', 'Choose a Topic while reading project Knowledge', topicActions)
  const choices = await read(`[...document.querySelectorAll('${topics}')].map(node => node.querySelector('strong')?.innerText)`)
  assert.ok(choices.length >= 2, 'Multiple known Topics are available for selection')
  const selected = await read('topicsQuality.topics.find(item => item.title === ' + JSON.stringify(choices[1]) + ')')
  await click(topics, 'left', 1)
  const choice = await read('topicsQuality.facts().selection')
  assert.equal(choice.topicId, selected.id)
  assert.equal(choice.spaceId, ids.hybrid)
  assert.deepEqual(await read('topicsQuality.facts().controls'), [], 'Topic navigation preserves execution')
  report.assertions.push({ name: 'choose-project-topic', directoryTopic, choices, choice, passed: true })
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await read('topicsQuality.theme("light")')
  await resize(960, 680)
  await home(ids.folder)
  const branches = '[aria-label="Open branches and worktrees"]'
  const pinned = '[aria-label="Pinned branches"] [aria-label="Open pinned branch · review"]'
  const folderActions = ['[aria-label="Create first Topic"]', '[aria-label="Open project Knowledge"]']
  await capture('projects-folder-light', 'A directory with no Topics', folderActions)
  await resize(760, 560)
  await capture('projects-folder-narrow-light', 'The plain directory exposes its first action', folderActions)
  assert.equal(await read(query('[data-project-home] ' + branches + ', [data-project-home] [aria-label="Pinned branches"]') + ' === null'), true,
    'A plain directory cannot offer repository actions')
  await resize(960, 680)
  await home(ids.repo)
  await capture('projects-repo-light', 'A repository with a pinned worktree', [branches, pinned])
  await resize(760, 560)
  const repository = await capture('projects-repo-narrow-light', 'Open the pinned review worktree directly', [branches, pinned])
  assert.equal(repository.lead, '', 'A pinned checkout takes precedence over first Topic creation')
  const reads = await read('topicsQuality.branchReads()')
  assert.ok(reads.some(item => item.id === ids.folderWorkspace && item.kind === 'not-a-git-repository'))
  assert.ok(reads.some(item => item.id === ids.repoWorkspace && item.kind === 'git-repository'))
  await click('[data-project-home] ' + pinned)
  const workspace = await read('topicsQuality.activeWorkspace()')
  assert.equal(workspace, ids.reviewWorkspace)
  assert.deepEqual(await read('topicsQuality.facts().controls'), [], 'Worktree navigation preserves execution')
  report.assertions.push({ name: 'open-pinned-worktree', reads, workspace, passed: true })
  await resize(960, 680)
  await home(ids.inbox)
  const device = '[data-folder-host="local"] [data-space-disclosure]'
  await click(device)
  await until('Device folded', '!document.querySelector("[data-project-entry-space]")')
  await capture('projects-folded-light', 'Folding this device keeps the selected project open')
  await click(device)
  await until('Restored Inbox selection', query(project(ids.inbox)) + '?.getAttribute("aria-current") === "page"')
  await click(project(ids.inbox), 'right')
  await until('Rename available', '[...document.querySelectorAll("[role=menuitem]")].some(node => node.textContent.startsWith("Rename project"))')
  await capture('projects-menu-light', 'Inbox project actions')
  const rename = await read('[...document.querySelectorAll("[role=menuitem]")].findIndex(node => node.textContent.startsWith("Rename project"))')
  await click('[role=menuitem]', 'left', rename)
  const input = '[role=dialog] input'
  await until('Original project title', query(input) + '?.value === "Inbox"')
  await capture('projects-edit-light', 'Editing the default project name')
  await read(query(input) + '.select()')
  await send('Input.insertText', { text: 'Personal research' })
  await click('[role=dialog] button[type=submit]')
  await until('Renamed project', query(project(ids.inbox)) + '?.textContent.includes("Personal research") && !document.querySelector("[role=dialog] input")')
  await capture('projects-renamed-light', 'Renaming the default project keeps its original work')
  assert.deepEqual(await read('topicsQuality.originalWork()'), before)
  report.assertions.push({ name: 'same-project-navigation-and-original-work', targets, passed: true })
}
