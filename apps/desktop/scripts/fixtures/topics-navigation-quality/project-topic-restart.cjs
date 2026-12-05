const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')

module.exports = async ({ phase, result, win, spatial, evidence, temporary, read, click, until }) => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 350))
  const capture = async name => {
    await settle()
    await fs.writeFile(path.join(evidence, 'topics-restart-' + name + '.png'), (await win.webContents.capturePage()).toPNG())
  }
  const toggle = '.project-zone-views button'
  const selected = '[data-zone-id][aria-pressed="true"]'
  const facts = () => read('topicsRestartFacts()')
  const expectedPath = path.join(temporary, 'project-topic.json')
  await until('project directory', 'window.topicsRestartReady && document.querySelector(".project-zone-views")')
  if (phase === 'seed') {
    for (const title of ['Ranking', 'Indexing']) {
      await click('[aria-label="New project Topic"]')
      await until('title input', 'document.activeElement?.getAttribute("aria-label")==="Topic title"')
      await win.webContents.debugger.sendCommand('Input.insertText', { text: title })
      if (title === 'Ranking') await capture('new-topic')
      await click('.project-topic-create button[type="submit"]')
      await until(title, 'document.querySelector(\'' + selected + ' .workspace-zone-entry__name\')?.textContent === ' + JSON.stringify(title))
      await until('new tab', `[...document.querySelectorAll('[aria-label="New Tab"]')].some(node=>node.getClientRects().length)`)
      await click('[aria-label="New Tab"]')
      await until('Topic tab', 'topicsRestartFacts().selection?.tabId')
      await read('projectTopicLauncher()')
    }
    const original = (await facts()).selection
    await click(toggle + ':first-child')
    await until('three saved directories', 'document.querySelectorAll("[data-zone-id]").length===3')
    assert.deepEqual((await facts()).selection, original)
    await capture('directories')
    await click(toggle + ':nth-child(2)')
    await until('two Topics', 'document.querySelectorAll("[data-zone-id]").length===2')
    await click('.workspace-zone-item:first-child button')
    await until('return to Ranking', 'document.querySelector(\'' + selected + ' .workspace-zone-entry__name\')?.textContent === "Ranking"')
  }
  await until('selected original Topic launcher', 'topicsRestartFacts().selection?.regionId && topicsRestartFacts().regions.includes(topicsRestartFacts().selection.regionId)')
  await capture(phase)
  result.state = await facts()
  const saved = await spatial.readForLayout()
  result.topics = saved.graph.zones.filter(zone => zone.projectTopic)
  assert.equal(result.topics.length, 2)
  assert.equal(new Set(result.topics.map(zone => zone.directoryPath)).size, 1)
  assert.equal(new Set(result.topics.map(zone => zone.projectTopic.topicId)).size, 2)
  for (const zone of result.topics) {
    const tabs = saved.graph.tabs.filter(tab => tab.zoneId === zone.zoneId)
    assert.equal(tabs.length, 1)
    assert.equal(result.state.drafts[tabs[0].regionIds[0]], 'Original draft for ' + zone.zoneId)
  }
  assert.deepEqual(result.state.regions, [result.state.selection.regionId])
  assert.deepEqual(result.state.controls, [])
  assert.equal(result.state.error, null)
  const snapshot = Object.fromEntries(['tabs','layouts','selection','drafts','activeWorkspaceId','mainSurface','focus','regions'].map(key => [key,result.state[key]]))
  if (phase === 'seed') await fs.writeFile(expectedPath, JSON.stringify(snapshot))
  else assert.deepEqual(snapshot, JSON.parse(await fs.readFile(expectedPath, 'utf8')))
  if (phase === 'restore') {
    await click('button[aria-label="Project knowledge"]')
    await until('knowledge', 'document.querySelector(".project-knowledge details")')
    await capture('knowledge')
    await click('.project-knowledge-template button')
    await until('template preview', 'document.querySelectorAll(".project-knowledge-template li").length === 3')
    await capture('template')
    await click('.project-knowledge-template-actions button:last-child')
    await until('cancel preview', '!document.querySelector(".project-knowledge-template li")')
    await click('button[aria-label="Refresh sources"]')
    await until('Markdown result', 'document.querySelector(\'button[aria-label="Copy reference docs/ranking.md"]\')')
    await capture('markdown')
    await click('button[aria-label="Back to project"]')
    await until('back', 'document.querySelector(".project-zone-views")')
    assert.deepEqual((await facts()).selection, result.state.selection)
  }
  await win.webContents.session.flushStorageData()
}
