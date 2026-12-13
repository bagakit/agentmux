const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')

module.exports = async function captureTopicLauncher({ win, read, click, key, until, settle, result, evidence }) {
  const initial = await read('window.appearanceProof.discussionFacts()')
  const panel = '[data-focus-project-launcher]'
  const heading = panel + ' .launcher-environment'
  const locations = panel + ' button[aria-label="New tab location"]'
  const items = '[role="listbox"][aria-label="New tab location"] [role="option"]'
  const find = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const exists = selector => read('Boolean(' + find(selector) + ')')
  result.before = await read('[...document.querySelectorAll(".focus-project-launcher-button")].map(e=>e.getAttribute("aria-label"))')
  result.topics = initial.memberTopics
  const launch = 'button[aria-label=' + JSON.stringify('New Agent · ' + initial.category.title) + ']'
  const prompt = panel + ' [aria-label="Agent prompt"]'
  const value = selector => read('(' + find(selector) + '?.value ?? ' + find(selector) + '?.textContent)')
  const readDraft = () => value(prompt)
  async function type(selector, text) {
    await click(selector)
    await win.webContents.debugger.sendCommand('Input.insertText', { text })
    await until('Input in ' + selector, async () => (await value(selector)) === text)
  }
  const draft = 'Keep the original Topic and my draft'
  async function shot(file, label) {
    await settle()
    const facts = await read('({width:innerWidth,height:innerHeight,theme:document.documentElement.dataset.appearance})')
    await fs.writeFile(path.join(evidence, file), (await win.webContents.capturePage()).toPNG())
    result.frames.push({ file, label, ...facts })
  }
  async function pending(source = launch) {
    await click(source)
    await until('Project opens directly on the shared Agent composer', () => exists(prompt))
    assert.equal(await read(find(locations) + '.dataset.value'), undefined)
    assert.equal(await read(find(heading + ' h2') + '.textContent'), initial.category.title)
    assert.equal(await read(find(heading + ' .launcher-environment__path') + '.title'), 'Choose a Topic to use files and launch.')
    assert.equal(await read(find(panel + ' .launcher-launch-button') + '.disabled'), true)
  }
  await pending()
  await type(prompt, draft)
  assert.equal(await read(find(panel + ' .launcher-launch-button') + '.disabled'), true)
  await shot('dark-pending.png', 'Project and editable prompt before choosing a Topic')
  await click(panel + ' [aria-label="Launch options"]')
  await until('Configure launch before choosing a Topic', () => exists('[aria-label="Close launch options"]'))
  await until('Options opened', () => read("getComputedStyle(document.querySelector('.launch-refine__panel')).opacity === '1'"))
  await shot('dark-pending-options.png', 'Prepare launch options before selecting a Topic')
  await click('[aria-label="Close launch options"]')
  assert.equal(await readDraft(), draft)
  async function select(topic) {
    await click(locations)
    await until('Topic locations', () => exists(items))
    const choices = await read('[...document.querySelectorAll(' + JSON.stringify(items) + ')].map(item => item.dataset.value)')
    result.choices = choices
    const labels = await read('[...document.querySelectorAll(' + JSON.stringify(items) + ')].map(node => node.textContent)')
    const match = labels.flatMap((label, i) => label.includes(topic.title) ? [choices[i]] : [])
    assert.equal(match.length, 1, 'Show each Topic once in the shared pane')
    const [value] = match
    assert.equal(await exists(items + ' .focus-launch-pane'), false, 'Single pane Topics do not need a layout map')
    if (!result.frames.some(frame => frame.file === 'dark-topics.png'))
      await shot('dark-topics.png', 'Choose an original Topic in the project')
    await click(items + '[data-value=' + JSON.stringify(value) + ']')
    await until('Topic location is selected', () => read(find(locations) + '.dataset.value === ' + JSON.stringify(value)))
    await until('Launcher header', () => exists(heading))
    await settle()
  }
  async function capture(topic, width, height, theme) {
    win.setContentSize(width, height)
    await read('window.filterProof.theme(' + JSON.stringify(theme) + ')')
    await until('Window size', () => read('innerWidth===' + width + ' && innerHeight===' + height))
    await settle()
    const file = theme + '-topic-' + width + '.png'
    const facts = await read(`(() => {
      const header=${find(heading)}, title=header.querySelector('h2'), directory=header.querySelector('.launcher-environment__path')
      return { title:title.textContent, directory:directory.title, device:header.querySelector('.launcher-environment__execution')?.textContent,
        focus:document.activeElement?.getAttribute('aria-label'), headerWidth:header.clientWidth, content:header.scrollWidth }
    })()`)
    await fs.writeFile(path.join(evidence, file), (await win.webContents.capturePage()).toPNG())
    result.frames.push({ file, width, height, theme, ...facts })
    assert.equal(facts.title, topic.title)
    assert.equal(facts.directory, topic.physicalDirectoryPath)
    assert.equal(await read(find(locations + ' .selection-field__choice') + '.textContent'), topic.title)
    assert.equal(facts.device, 'Agent deviceThis Computer')
    assert.equal(facts.focus, 'Agent prompt')
    assert.ok(facts.content <= facts.headerWidth + 1)
  }
  const [first, second] = initial.memberTopics
  await select(first)
  await until('First confirmed Topic takes the project draft', async () => (await readDraft()) === draft)
  await capture(first, 1440, 900, 'dark')
  await read(find(heading + ' .launcher-environment__device') + '.focus()')
  await key('Tab')
  assert.equal(await read("document.activeElement.getAttribute('aria-label')"), 'Remote work settings')
  await shot('dark-keyboard-settings.png', 'Keyboard focus on the separate remote settings action')
  await key('Enter')
  await until('Remote work settings', () => exists('[data-settings-page="remote-execution"]'))
  await shot('dark-remote-settings.png', 'Remote work settings reached by Enter')
  await click('[aria-label="Close settings"]')
  await until('Return to the original draft', async () => (await readDraft()) === draft)
  result.scenarios.push('Remote work settings via keyboard, same draft after close')
  await select(second)
  assert.notEqual(await readDraft(), draft)
  await capture(second, 900, 760, 'light')
  const control = label => panel + ' button[aria-label="' + label + '"]'
  const browser = panel + ' [aria-label="Browser address or search"]'
  const note = panel + ' [aria-label="Note draft"]'
  await click(panel + ' button[aria-label^="Choose Mote:"]')
  await until('Mote chooser', () => exists('.composer-menu [role="menuitem"]'))
  await until('Mote menu opened', () => read("getComputedStyle(document.querySelector('.composer-menu')).opacity === '1'"))
  await shot('light-mote.png', 'Choose a Mote from the active Topic')
  await key('Escape')
  await click(control('Expand Terminal'))
  await until('Expand Terminal', () => exists(control('Collapse Terminal')))
  await read(find(panel + ' [data-section="terminal"]') + '.scrollIntoView({block:"nearest"})')
  await shot('light-terminal.png', 'Terminal available after selecting the original Topic')
  await click(control('Collapse Terminal'))
  await click(control('Expand Browser'))
  await type(browser, 'project reading list')
  await key('Escape')
  await settle()
  await click(control('Expand Note'))
  await type(note, 'Original Topic note')
  await read(find(panel + ' [data-section="note"]') + '.scrollIntoView({block:"nearest"})')
  assert.equal(await read(find(panel + ' .launcher-note-actions span') + '.textContent'), 'Note · ' + second.title)
  await shot('light-tools.png', 'Edit Browser and Note drafts without submitting')
  await click(control('Collapse Note'))
  await click(control('Collapse Browser'))
  await click(prompt)
  await capture(second, 1160, 520, 'dark')
  await select(first)
  assert.equal(await readDraft(), draft)
  await click(panel + ' [aria-label="Return to previous Focus workface"]')
  win.setContentSize(900, 760)
  await read("window.filterProof.theme('light')")
  await click('[aria-label="Browse project workfaces"]')
  const tabGroup = '[data-focus-workface-project] header '
  await until('Project workfaces', () => exists(tabGroup + 'strong'))
  result.tabProjects = await read('[...document.querySelectorAll(' + JSON.stringify(tabGroup + 'strong') + ')].map(item => item.title)')
  await shot('light-tabs.png', 'Browse workfaces grouped by project')
  assert.equal(result.tabProjects.filter(name => name === initial.category.title).length, 1)
  await pending(tabGroup + launch)
  assert.notEqual(await readDraft(), draft)
  await shot('light-pending.png', 'Return to the project without exposing a Topic draft')
  await click(locations)
  await until('Same Topic locations in Tabs', () => exists(items))
  const tabsChoices = await read('[...document.querySelectorAll(' + JSON.stringify(items) + ')].map(item => item.dataset.value)')
  assert.deepEqual(tabsChoices, result.choices)
  await shot('light-tabs-topics.png', 'Tabs uses the same project destinations and shared form')
  await key('Escape')
  win.setContentSize(480, 760)
  await until('Narrow project draft', () => read('innerWidth===480'))
  await shot('light-pending-480.png', 'Narrow project draft')
  await click(panel + ' [aria-label="New Topic"]')
  await until('New Topic selected after registration', () => read(find(heading + ' h2') + '.textContent === "New Topic"'))
  const facts = await read('window.appearanceProof.discussionFacts()')
  assert.equal(facts.topicCreations.length, 1)
  const [created] = facts.topicCreations
  assert.equal(created.spaceId, initial.category.spaceId)
  assert.ok(initial.memberTopics.every(item => item.id !== created.topicId))
  const [registered] = facts.registered
  assert.equal(registered.topic.id, created.topicId)
  assert.equal(registered.binding.relations[created.spaceId], true)
  assert.equal(await read(find(heading + ' .launcher-environment__path') + '.title'), registered.topic.physicalDirectoryPath)
  await shot('light-new-topic.png', 'The new original Topic and its confirmed path')
  assert.equal(facts.launchers.length, initial.launchers.length)
  assert.deepEqual(facts.controls, initial.controls)
  assert.equal(await read('window.appearanceProof.preservation().sameRuns'), true)
  result.scenarios.push({ created, preservedRuns: true, noLaunch: true })
}
