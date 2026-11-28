const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const [html, profile, evidence, phase, nativeModule] = process.argv.slice(2)
app.setPath('userData', path.join(profile, 'user-data'))
app.setPath('sessionData', path.join(profile, 'session-data'))
let window, files, observations, spatial, userState
const reads = [], writes = [], commands = [], observed = [], checkpoints = []
const report = { phase, pid: process.pid, reads, writes, commands, observed, checkpoints }
const value = script => window.webContents.executeJavaScript(script).catch(error => { throw new Error(script + ': ' + error.message, { cause: error }) })
async function clickInRegion(selector, label) {
  return await value(`(() => {
    const region = document.querySelector(${JSON.stringify(selector)});
    const button = [...(region?.querySelectorAll('button') ?? [])].find(entry => entry.textContent.trim() === ${JSON.stringify(label)});
    button?.click(); return Boolean(button);
  })()`)
}
async function wait(script) {
  for (let count = 0; count < 250; count++) {
    if (await value(script)) return
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  assert.fail('Expected Renderer state: ' + script)
}
function positions(state) {
  return {
    activeWorkspaceId: state.activeWorkspaceId,
    groups: Object.entries(state.layouts).map(([id, layout]) => [id, layout.activeGroupId,
      layout.groups.map(group => [group.id, group.activeTabId, group.tabOrder])]),
    tabLayouts: Object.values(state.tabs).map(tab => [tab.id, tab.layout.root]),
    files: Object.values(state.tabs).flatMap(tab => Object.values(tab.regions).filter(region => region.kind === 'file')
      .map(region => [tab.id, tab.layout.activeRegionId, region.regionId, region.workspaceId, region.path])).sort()
  }
}
async function checkpoint() {
  await value('filePreviewProbe.flush()')
  const receipt = userState.observe().lastConfirmedWrite
  const raw = await userState.read()
  assert.ok(raw)
  assert.equal(receipt?.diskDurability, 'confirmed')
  assert.equal(userState.observe().contentDigest, receipt.contentDigest)
  return { document: JSON.parse(raw), receipt }
}
app.whenReady().then(async () => {
  try {
    const native = await import(nativeModule)
    const config = JSON.parse(await fs.readFile(path.join(profile, 'fixture-host.json'), 'utf8'))
    const workspace = config.workspaces[0]
    const current = config.hosts.find(host => host.id === workspace.hostId)
    report.workspace = workspace
    report.currentHost = current
    const ssh = new native.SshExecutionHost({ ...current, runner: async (program, args, options) => {
      assert.equal(program, 'ssh')
      assert.equal(args.at(-2), current.user ? current.user + '@' + current.hostname : current.hostname)
      commands.push({ program, hostId: current.id, host: args.at(-2), syntax: args.at(-1) })
      if (process.env.AMUX_COLD_SSH_CLIENT_CONFIG) {
        return native.runProcess('/usr/bin/ssh', ['-F', process.env.AMUX_COLD_SSH_CLIENT_CONFIG, ...args], options)
      }
      // Separate namespaces are mapped by a private symlink at the same requested root.
      return native.runProcess('/bin/sh', ['-c', args.at(-1)], options)
    } })
    files = new native.WorkspaceFiles(id => { assert.equal(id, current.id); return ssh })
    const documents = native.createWorkspaceFileOperations({
      workspace: id => id === workspace.id ? workspace : undefined,
      host: id => id === current.id ? current : undefined,
      executionHost: id => { assert.equal(id, current.id); return ssh },
      read: (resource, requested) => files.read(resource, requested),
      write: () => { throw new Error('Probe has no file write transport') }
    })
    observations = new native.FileObservationRegistry()
    spatial = new native.AgentMuxSpatialStateStore(path.join(profile, 'original-spatial.json'))
    userState = new native.WorkbenchUserStateStore(path.join(profile, 'original-workbench.json'))
    if (phase === 'legacy-restart') {
      const saved = JSON.parse(await userState.read())
      delete saved.state.sshFileTargets
      await userState.write(JSON.stringify(saved))
    }
    ipcMain.on('fixture:boot', event => { event.returnValue = { config, phase } })
    ipcMain.handle('spatial:read', () => spatial.read())
    ipcMain.handle('spatial:commit', async (_event, input) => ({ ok: true, value: await spatial.commit(input) }))
    ipcMain.handle('spatial:retainLabels', (_event, values) => spatial.retainDisplayLabels(values))
    spatial.subscribe(state => window?.webContents.send('spatial:changed', state))
    ipcMain.handle('ui:readWorkbenchState', () => userState.read())
    ipcMain.handle('ui:importWorkbenchState', (_event, text) => userState.importIfAbsent(text))
    ipcMain.handle('ui:writeWorkbenchState', async (event, request) => {
      const result = await userState.writeFromRenderer(event.senderFrame, request, () => event.sender === window.webContents)
      checkpoints.push(result)
      return result
    })
    ipcMain.handle('ui:requestStorageFlush', async () => {
      assert.ok(await userState.read())
      const state = userState.observe()
      assert.equal(state.contentDigest, state.lastConfirmedWrite?.contentDigest)
    })
    ipcMain.on('ui:themeBootstrap', event => { event.returnValue = null })
    ipcMain.handle('git:status', () => ({ kind:'not-a-git-repository', hostId:workspace.hostId, workspacePath:workspace.path }))
    ipcMain.handle('files:readDirectory', (_event, id, requested) => { assert.equal(id, workspace.id); return files.readDirectory(workspace, requested) })
    ipcMain.handle('files:read', async (_event, id, requested, expected) => {
      const result = await documents.read(id, requested, expected)
      reads.push({ requested, host: current, expected, status: result.status, code: result.code, revision: result.document?.revision })
      return result
    })
    ipcMain.handle('files:observe', async (event, id, requested, reportUnsupported) => {
      assert.equal(id, workspace.id)
      try {
        const result = await observations.observe(id + '\0' + requested, () => files.observe(workspace, requested,
          () => event.sender.send(native.WORKSPACE_FILE_INVALIDATED_CHANNEL, { workspaceId: id, path: requested })), reportUnsupported)
        observed.push({ requested, result })
        return result
      } catch (error) { observed.push({ requested, code: error.code }); throw error }
    })
    ipcMain.handle('files:unobserve', (_event, id, requested) => observations.unobserve(id + '\0' + requested))
    ipcMain.handle('files:write', (_event, id, request, target) => {
      writes.push([id, request.path])
      return documents.write(id, request, target)
    })
    for (const channel of ['files:openSystem','files:reveal']) ipcMain.handle(channel, () => { throw new Error('Probe has no system action transport') })
    window = new BrowserWindow({ show: false, width: 1100, height: 580, webPreferences: {
      sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false,
      preload: path.join(__dirname, 'preload.cjs')
    } })
    await window.loadFile(html, { query: { phase } })
    await wait('Boolean(window.filePreviewProbe)')
    const cleanKey = workspace.id + '\0clean.txt', dirtyKey = workspace.id + '\0notes.md'
    if (phase === 'seed') {
      await value('filePreviewProbe.split("clean.txt", 0.52, "light")')
      await wait('Boolean(filePreviewProbe.facts().documents[filePreviewProbe.key("notes.md")])')
      await value(`filePreviewProbe.edit("notes.md", ${JSON.stringify("Original unsaved SSH draft\n")})`)
      await wait('filePreviewProbe.facts().dirtyDocuments[filePreviewProbe.key("notes.md")] === true')
      const before = await value('filePreviewProbe.facts()')
      const saved = await checkpoint()
      const after = await value('filePreviewProbe.facts()')
      const savedDocs = saved.document.state.documents
      assert.equal(savedDocs[cleanKey], undefined)
      assert.deepEqual(saved.document.state.sshFileTargets[cleanKey], { host: current, workspacePath: workspace.path })
      assert.equal(savedDocs[dirtyKey]?.content, 'Original unsaved SSH draft\n')
      const proof = { positions: positions(after), draft: savedDocs[dirtyKey], dirty: saved.document.state.dirtyDocuments[dirtyKey],
        cleanAtSeed: before.documents[cleanKey], diskReceipt: saved.receipt }
      assert.equal(proof.cleanAtSeed?.content, 'Original SSH clean content\n')
      await fs.writeFile(path.join(evidence, 'seed-expected.json'), JSON.stringify(proof,null,2))
      report.confirmed = proof
    } else {
      const expected = JSON.parse(await fs.readFile(path.join(evidence, 'seed-expected.json'), 'utf8'))
      report.durableBeforeMount = await value('filePreviewProbe.beforeFixture')
      const originalPositions = positions(report.durableBeforeMount)
      assert.deepEqual(originalPositions, expected.positions)
      assert.deepEqual(report.durableBeforeMount.documents[dirtyKey], expected.draft)
      assert.equal(report.durableBeforeMount.documents[cleanKey], undefined)
      await wait('Boolean(filePreviewProbe.facts().documents[filePreviewProbe.key("clean.txt")] || filePreviewProbe.facts().issues[filePreviewProbe.key("clean.txt")])')
      const cleanSelector = `[data-workbench-region-id="${expected.positions.files.find(file => file[4] === 'clean.txt')[2]}"]`
      const dirtySelector = '[data-workbench-region-id="preview-neighbor:clean.txt"]'
      const match = phase === 'same-restart' || phase === 'recovered-restart'
      const legacy = phase === 'legacy-restart'
      const issueCode = legacy ? 'WORKSPACE_FILE_HOST_UNCONFIRMED' : 'WORKSPACE_FILE_HOST_CHANGED'
      const beforeCheck = await value('filePreviewProbe.facts()')
      if (match) {
        assert.equal(beforeCheck.documents[cleanKey]?.content, expected.cleanAtSeed.content)
        assert.equal(beforeCheck.documents[cleanKey]?.revision, expected.cleanAtSeed.revision)
      } else {
        assert.equal(beforeCheck.documents[cleanKey], undefined)
        assert.equal(beforeCheck.issues[cleanKey]?.code, issueCode)
        assert.equal(reads.length, 0)
      }
      await value(`filePreviewProbe.theme(${JSON.stringify(phase === 'rebound-restart' || legacy ? 'light' : 'dark')})`)
      if (phase === 'rebound-restart') window.setContentSize(790, 580)
      await wait(`document.querySelector(${JSON.stringify(dirtySelector)})?.textContent.includes('Check original file')`)
      await value('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      await fs.writeFile(path.join(evidence, phase + '.png'), (await window.webContents.capturePage()).toPNG())
      if (legacy) {
        assert.ok(await clickInRegion(cleanSelector, 'Read current connection'))
        await wait('Boolean(filePreviewProbe.facts().documents[filePreviewProbe.key("clean.txt")])')
        assert.equal(reads.length, 1)
        assert.equal(reads[0].revision, expected.cleanAtSeed.revision)
      } else if (!match) {
        assert.ok(await clickInRegion(cleanSelector, 'Retry'))
        assert.ok(await clickInRegion(dirtySelector, 'Check original file'))
        const [tabId, , regionId] = expected.positions.files.find(file => file[2] === 'preview-neighbor:clean.txt')
        await value(`filePreviewProbe.save(${JSON.stringify(tabId)}, ${JSON.stringify(regionId)})`)
        assert.equal(reads.length, 0)
      } else {
        const originalReads = reads.length
        assert.ok(await clickInRegion(dirtySelector, 'Check original file'))
        await wait('Boolean(filePreviewProbe.facts().documents[filePreviewProbe.key("notes.md")])')
        for (let attempt = 0; attempt < 100 && reads.length === originalReads; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 20))
        }
        assert.equal(reads.length, originalReads + 1)
        assert.equal(reads.at(-1).requested, 'notes.md')
      }
      const after = await value('filePreviewProbe.facts()')
      report.observations = { positions: originalPositions, originalDraftRetained: after.documents[dirtyKey]?.content === expected.draft.content,
        draftStillDirty: after.dirtyDocuments[dirtyKey] === true,
        cleanBody: after.documents[cleanKey]?.content ?? null,
        cleanRevision: after.documents[cleanKey]?.revision ?? null,
        cleanIssue: after.issues[cleanKey] ?? null, dirtyIssue: after.issues[dirtyKey] ?? null,
        contractSatisfied: true }
      assert.equal(report.observations.originalDraftRetained, true)
      assert.equal(report.observations.draftStillDirty, true)
      assert.equal(writes.length, 0)
    }
    report.passed = true
  } catch (error) {
    report.failure = { message: error.message, stack: error.stack }
    if (window) report.failureFacts = await value('window.filePreviewProbe?.facts()').catch(() => null)
  } finally {
    await observations?.dispose()
    await files?.dispose()
    await fs.writeFile(path.join(evidence, phase + '.json'), JSON.stringify(report,null,2))
    app.exit(report.passed ? 0 : 1)
  }
})
