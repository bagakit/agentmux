const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')

module.exports = async ({ phase, result, win, evidence, read, click, until }) => {
  const selector = '[data-project-entry-space]'
  const entry = await read(`[...document.querySelectorAll('${selector}')].map(node => ({
    spaceId:node.dataset.projectEntrySpace, host:node.closest('[data-folder-host]')?.dataset.folderHost,
    selected:node.getAttribute('aria-current'), title:node.querySelector('strong').textContent
  }))`)
  assert.deepEqual(entry, [{spaceId:result.state.selection.spaceId,host:'local',selected:'page',title:'Product research'}])
  assert.equal(result.spatial.graph.bindings.filter(b=>b.spaceId===entry[0].spaceId).length,8)
  result.projectEntry = entry
  if (phase === 'restore') {
    await click('[aria-label="Actions for project Product research"]')
    await until('original project actions', '[...document.querySelectorAll(\'[role="menuitem"]\')].some(node=>node.textContent.includes("Rename project"))')
    await new Promise(resolve => setTimeout(resolve, 300))
    await fs.writeFile(path.join(evidence,'topics-restart-entry-menu.png'),(await win.webContents.capturePage()).toPNG())
    const after = await read('topicsRestartFacts()')
    for (const key of ['tabs','layouts','selection','drafts','documents','dirtyDocuments','focus','regions'])
      assert.deepEqual(after[key],result.state[key],key+' retained after inspecting project actions')
  }
}
