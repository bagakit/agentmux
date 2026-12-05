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
  await click('button[aria-label=' + JSON.stringify('New Agent · ' + initial.category.title) + ']')
  await until('Topic selector', () => exists(locations))
  async function select(topic) {
    await click(locations)
    await until('Topic locations', () => exists(items))
    const choices = await read('[...document.querySelectorAll(' + JSON.stringify(items) + ')].map(item => item.dataset.value)')
    result.choices = choices
    const value = choices.find(id => JSON.parse(id.slice('focus-project:'.length))[2] === topic.directoryPath)
    assert.ok(value, 'Exact Topic directory is available')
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
    assert.equal(facts.directory, topic.directoryPath)
    assert.equal(await read(find(locations + ' .selection-field__choice') + '.textContent'), topic.title)
    assert.equal(facts.device, 'Agent deviceThis Computer')
    assert.equal(facts.focus, 'Agent prompt')
    assert.ok(facts.content <= facts.headerWidth + 1)
  }
  const [first, second] = initial.memberTopics
  await select(first)
  await capture(first, 1440, 900, 'dark')
  const prompt = panel + ' [aria-label="Agent prompt"]'
  const draft = 'Keep the original Topic and my draft'
  await click(prompt)
  await win.webContents.debugger.sendCommand('Input.insertText', { text: draft })
  const readDraft = () => read('(' + find(prompt) + '?.value ?? ' + find(prompt) + '?.textContent)')
  await until('Typed draft', async () => (await readDraft()) === draft)
  await read(find(heading + ' .launcher-environment__device') + '.focus()')
  await key('Tab')
  assert.equal(await read("document.activeElement.getAttribute('aria-label')"), 'Remote work settings')
  const settingsFrame = async (file, label) => {
    await settle()
    await fs.writeFile(path.join(evidence, file), (await win.webContents.capturePage()).toPNG())
    result.frames.push({ file, label, theme: 'dark', width: 1440, height: 900 })
  }
  await settingsFrame('dark-keyboard-settings.png', 'Keyboard focus on the separate remote settings action')
  await key('Enter')
  await until('Remote work settings', () => exists('[data-settings-page="remote-execution"]'))
  await settingsFrame('dark-remote-settings.png', 'Remote work settings reached by Enter')
  await click('[aria-label="Close settings"]')
  await until('Return to the original draft', async () => (await readDraft()) === draft)
  result.scenarios.push('Remote work settings via keyboard, same draft after close')
  await select(second)
  assert.notEqual(await readDraft(), draft)
  await capture(second, 900, 760, 'light')
  await capture(second, 1160, 520, 'dark')
  assert.equal((await read('window.appearanceProof.discussionFacts()')).launchers.length, initial.launchers.length)
}
