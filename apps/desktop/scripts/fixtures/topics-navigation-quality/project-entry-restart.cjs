const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')

module.exports = async ({ phase, result, win, evidence, read, click, until }) => {
  const selector = '[data-project-entry-space]'
  const entry = await read(`[...document.querySelectorAll('${selector}')].map(node => ({
    spaceId:node.dataset.projectEntrySpace, host:node.closest('[data-folder-host]')?.dataset.folderHost,
    selected:node.getAttribute('aria-current'), title:node.querySelector('strong').textContent
  }))`)
  assert.deepEqual(entry, [{spaceId:result.state.selection.spaceId,host:'local',selected:null,title:'Product research'}])
  const current = await read(`[...document.querySelectorAll('.workspace-topic-entry[aria-current="page"]')].map(node => node.dataset.topicId)`)
  assert.deepEqual(current, [result.state.selection.topicId], 'Only the restored Topic is current')
  assert.equal(result.spatial.graph.bindings.filter(b=>b.spaceId===entry[0].spaceId).length,8)
  result.projectEntry = entry
  if (phase === 'restore') {
    const actions = '[aria-label="Actions for project Product research"]'
    const point = await read(`(() => {
      const r = document.querySelector('${selector}').getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })()`)
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
    await until('original project hover', `document.querySelector('${selector}').matches(':hover')`)
    result.projectActions = await read(`(() => {
      const button = document.querySelector('${actions}')
      const rect = button.getBoundingClientRect()
      return {
        visible: button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
        hittable: button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
      }
    })()`)
    assert.deepEqual(result.projectActions, { visible: true, hittable: true }, 'Project hover exposes its actions to the pointer')
    await click(actions)
    await until('original project actions', '[...document.querySelectorAll(\'[role="menuitem"]\')].some(node=>node.textContent.includes("Rename project"))')
    await new Promise(resolve => setTimeout(resolve, 300))
    await fs.writeFile(path.join(evidence,'topics-restart-entry-menu.png'),(await win.webContents.capturePage()).toPNG())
    const after = await read('topicsRestartFacts()')
    for (const key of ['tabs','layouts','selection','drafts','documents','dirtyDocuments','focus','regions'])
      assert.deepEqual(after[key],result.state[key],key+' retained after inspecting project actions')
  }
}
