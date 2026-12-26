const assert = require('node:assert/strict')
const fs = require('node:fs/promises'), path = require('node:path')
const { app, BrowserWindow } = require('electron')
const [url, privateRoot, evidence, slice] = process.argv.slice(2)
app.setPath('userData', path.join(privateRoot, 'user-data')); app.setPath('sessionData', path.join(privateRoot, 'session-data'))
const result = { passed: false, frames: [], operations: [], errors: [] }
let win
app.whenReady().then(async () => {
  try {
    win = new BrowserWindow({ width: 1024, height: 900, useContentSize: true, show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } })
    win.webContents.on('console-message', event => { if (event.level === 'error') result.errors.push(event.message) })
    const read = fn => win.webContents.executeJavaScript(`(${fn.toString()})()`)
    const settle = () => read(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    const until = async fn => {
      const end = Date.now() + 10_000
      while (!await read(fn)) { assert.ok(Date.now() < end, 'Expected reference state: ' + fn); await new Promise(done => setTimeout(done, 20)) }
    }
    const press = async keyCode => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode })
      if (keyCode === 'Enter') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode }); await settle()
    }
    const frame = async file => { await settle(); await fs.writeFile(path.join(evidence, file), (await win.webContents.capturePage()).toPNG()); result.frames.push({ file }) }
    await win.loadURL(url); win.webContents.focus(); await read(() => document.fonts.ready)
    if (slice === 'goal-decision-details') {
    await until(() => document.querySelector('[data-goal-detail-id="decision-goal"] .goals-activity'))
    for (const width of [1024, 390]) {
      win.setContentSize(width, 900); await settle()
      for (const mode of ['dark', 'light']) {
        await win.webContents.executeJavaScript(`window.referenceSurfaceFixture.theme('${mode}')`); await settle()
        if (!await read(() => document.querySelector('.goals-activity').open)) {
          await read(() => document.querySelector('.goals-activity > summary').focus()); await press('Enter')
        }
        for (const id of ['original-decision', 'unrecorded-reason']) {
          if (!await win.webContents.executeJavaScript(`document.querySelector('[data-decision-id="${id}"]').open`)) {
            await win.webContents.executeJavaScript(`document.querySelector('[data-decision-id="${id}"] > summary').focus()`); await press('Enter')
          }
        }
        await read(() => { document.querySelector('[data-decision-id="original-decision"] > summary').focus(); document.querySelector('.goals-activity').scrollIntoView({ block: 'end' }) })
        assert.equal(await read(() => document.querySelector('[data-decision-id="original-decision"]').textContent.includes('confirmed work and the unsent draft')), true)
        assert.equal(await read(() => document.querySelector('[data-decision-id="unrecorded-reason"]').textContent.includes('Unknown')), true)
        assert.equal(await read(() => document.documentElement.scrollWidth === innerWidth), true)
        assert.equal(await read(() => { const r=document.querySelector('[data-decision-id="original-decision"]').getBoundingClientRect(); return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight }), true)
        await frame(`${slice}-${mode}-${width}.png`)
        result.operations.push({ width, mode, actualAppGoalDetail: true, nativeKeyboardDisclosure: true, originalReason: true, unknownActor: true, withinViewport: true })
      }
    }
    await read(() => {
      const details=document.querySelector('[data-decision-id="original-decision"]'),r=document.createRange();r.selectNodeContents(details.querySelector('dd'))
      getSelection().removeAllRanges(); getSelection().addRange(r)
      window.referenceOriginalNode=details;window.referenceOriginalSelection=getSelection().toString();window.referenceSurfaceFixture.update()
    }); await settle()
    assert.equal(await read(() => document.querySelector('[data-decision-id="original-decision"]') === window.referenceOriginalNode), true)
    assert.equal(await read(() => getSelection().toString().length>0 && getSelection().toString() === window.referenceOriginalSelection), true)
    assert.equal(await read(() => document.querySelector('[data-decision-id="original-decision"]').open), true)
    await frame(`${slice}-reading-update-390.png`)
    await read(() => window.referenceSurfaceFixture.switchGoal()); await settle()
    assert.equal(await read(() => document.querySelector('[data-decision-id="original-decision"]').open), false)
    assert.equal(await read(() => document.querySelector('.goals-activity').open), false)
    result.operations.push({ originalNodeAndSelectionPreserved: true, changedGoalIsolated: true })
    } else if (slice === 'component-gallery-inspection') {
      await until(() => document.querySelector('.wf-gallery__examples .observation-gallery'))
      const setWidth = value => win.webContents.executeJavaScript(`(() => { const select=document.querySelector('[aria-label="Preview width"]');select.value='${value}';select.dispatchEvent(new Event('change',{bubbles:true})) })()`)
      await read(() => { const button=document.querySelector('.wf-card button[aria-expanded]');window.referenceCardButton=button;button.focus() });await press('Enter')
      await read(() => { window.referenceExpanded=window.referenceCardButton.getAttribute('aria-expanded') })
      for (const width of [1024,390]) {
        win.setContentSize(width,900);await settle();await setWidth(width === 1024 ? '640' : '320');await settle()
        for (const mode of ['dark','light']) {
          await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.wf-gallery__theme button')).find(button => button.textContent === '${mode === 'dark' ? '深色' : '浅色'}').click()`);await settle()
          assert.equal(await read(() => document.documentElement.dataset.appearance),mode)
          assert.equal(await read(() => document.documentElement.scrollWidth === innerWidth),true)
          assert.equal(await read(() => { const r=document.querySelector('.wf-gallery__examples').getBoundingClientRect();return r.width<=innerWidth&&r.left>=0&&r.right<=innerWidth }),true)
          assert.equal(await read(() => document.querySelector('.wf-gallery__examples').contains(document.querySelector('.observation-gallery'))),true)
          assert.equal(await read(() => {
            const viewport = document.querySelector('.wf-gallery__examples').closest('[data-workbench-reading-scroll]')
            viewport.scrollTop = 60
            return viewport.scrollTop === 60 && viewport.clientHeight <= innerHeight
          }), true, 'The reading viewport itself scrolls through the long gallery')
          assert.equal(await read(() => document.contains(window.referenceCardButton) && window.referenceCardButton.getAttribute('aria-expanded') === window.referenceExpanded),true)
          await read(() => { document.querySelector('.wf-gallery').scrollTop=0;document.querySelector('[aria-label="Preview width"]').focus({preventScroll:true}) })
          await frame(`${slice}-${mode}-${width}.png`)
          result.operations.push({width,mode,originalDeveloperEntry:true,originalExamples:true,availableWidth:true,expandedNodePreserved:true})
        }
      }
      await read(() => document.querySelector('.wf-gallery__inspect input').focus());await press('Space')
      assert.equal(await read(() => document.querySelector('.wf-gallery__examples').dataset.inspectBounds), 'true')
      await frame(`${slice}-boundaries-390.png`)
      await read(() => { document.querySelector('.wf-gallery__inspect button').focus();window.referenceExample=document.querySelector('.wf-gallery__examples') });await press('Enter')
      assert.equal(await read(() => document.querySelector('[aria-label="Preview width"]').value),'fit')
      assert.equal(await read(() => document.querySelector('.wf-gallery__examples').dataset.inspectBounds),'false')
      assert.equal(await read(() => window.referenceExample === document.querySelector('.wf-gallery__examples')),true)
      await read(() => document.querySelector('.observation-gallery').scrollIntoView({block:'start'}));await frame(`${slice}-observation-390.png`)
      result.operations.push({nativeBoundaryKeyboard:true,nativeResetKeyboard:true,resetKeepsOriginalExamples:true})
      await read(() => {
        const example = document.querySelector('#mixed-conversation-process')
        example.scrollIntoView({ block: 'start' })
        window.referenceProcessReply = example.querySelector('[data-native-record-id="process-reply"]')
        example.querySelector('[data-conversation-process-index] button').focus({ preventScroll: true })
      })
      assert.match(await read(() => document.querySelector('#mixed-conversation-process [data-conversation-process-index]').textContent), /4 段 · 5 条记录/)
      assert.equal(await read(() => document.querySelector('#mixed-conversation-process [data-native-record-id="system-notice"]').closest('[hidden]') !== null), true)
      await frame(`${slice}-mixed-folded-390.png`)
      await press('Enter'); await settle()
      const stepPresent = () => read(() => !!document.querySelector('#mixed-conversation-process [data-native-record-id="inspect-original"]'))
      assert.equal(await stepPresent(), false)
      await read(() => [...document.querySelectorAll('#mixed-conversation-process .wf-head')].find(button => button.textContent.includes('输出 13 tokens')).focus())
      await press('Enter'); await settle()
      assert.match(await read(() => document.querySelector('#mixed-conversation-process .native-process-observation__metrics').innerText), /60 tokens/)
      assert.equal(await stepPresent(), false)
      await read(() => document.querySelector('#mixed-conversation-process [data-conversation-process-group="record-inspection"] .wf-head').focus())
      await press('Enter')
      await until(() => !!document.querySelector('#mixed-conversation-process [data-native-record-id="inspect-original"]'))
      assert.equal(await read(() => document.querySelector('#mixed-conversation-process [data-native-record-id="review-order"]') === null), true)
      await read(() => document.querySelector('#mixed-conversation-process').scrollIntoView({ block: 'start' }))
      await frame(`${slice}-mixed-original-390.png`)
      await read(() => document.querySelector('#mixed-conversation-process .conversation-detail-summary button').focus())
      await press('Enter'); await settle()
      assert.match(await read(() => document.querySelector('#mixed-conversation-process [data-conversation-process-index]').textContent), /3 段 · 4 条记录/)
      assert.equal(await read(() => {
        const example = document.querySelector('#mixed-conversation-process'), notice = example.querySelector('[data-native-record-id="system-notice"]')
        return !notice.closest('[hidden]') && Boolean(notice.compareDocumentPosition(example.querySelector('[data-conversation-process-index]')) & Node.DOCUMENT_POSITION_FOLLOWING)
          && example.querySelector('[data-native-record-id="process-reply"]') === window.referenceProcessReply
      }), true)
      await frame(`${slice}-mixed-system-390.png`)
      result.operations.push({ mixedProcessExample: true, loadedUsageWithoutChild: true, onlySelectedOriginal: true, systemBoundaryRestored: true, originalReplyPreserved: true })
      const snapshotState = () => read(() => {
        const example = document.querySelector('#mixed-conversation-process')
        const summary = example.querySelector('[data-conversation-reply-snapshot-summary]')
        const originals = [...example.querySelectorAll('[data-captured-reply-observation]')]
        return { heading: summary?.textContent, expanded: summary?.getAttribute('aria-expanded'),
          shown: originals.filter(original => !original.closest('[hidden]')).length,
          replyPresent: example.querySelector('[data-native-record-id="process-reply"]') === window.referenceProcessReply }
      })
      assert.deepEqual(await snapshotState(), { heading: '回复快照2 条', expanded: 'false', shown: 0, replyPresent: true })
      await read(() => [...document.querySelectorAll('.wf-gallery__theme button')].find(button => button.textContent === '深色').click())
      await until(() => {
        const root = document.documentElement
        const channels = getComputedStyle(document.querySelector('.wf-gallery')).backgroundColor.match(/\d+(?:\.\d+)?/g)?.slice(0, 3)
        return root.dataset.appearance === 'dark' && !root.hasAttribute('data-theme-changing')
          && channels?.length === 3 && channels.every(channel => Number(channel) < 96)
      })
      await read(() => {
        const summary = document.querySelector('#mixed-conversation-process [data-conversation-reply-snapshot-summary]')
        summary.scrollIntoView({ block: 'center' })
        summary.focus({ preventScroll: true })
      })
      assert.equal(await read(() => document.activeElement.matches('[data-conversation-reply-snapshot-summary]')), true)
      await frame(`${slice}-reply-snapshots-folded-390.png`)
      await press('Enter'); await settle()
      assert.deepEqual(await snapshotState(), { heading: '回复快照2 条', expanded: 'true', shown: 2, replyPresent: true })
      await read(() => document.querySelector('[data-captured-reply-observation="reply-snapshot-second"] button[aria-expanded]').focus())
      await press('Enter'); await settle()
      assert.match(await read(() => document.querySelector('[data-captured-reply-observation="reply-snapshot-second"] .conversation-reply-observation__body').innerText), /原记录和用量已核对/)
      assert.equal(await read(() => document.querySelector('[data-captured-reply-observation="reply-snapshot-first"] button[aria-expanded]').getAttribute('aria-expanded')), 'false')
      await frame(`${slice}-reply-snapshots-original-390.png`)
      win.setContentSize(1024, 900); await settle()
      await read(() => {
        [...document.querySelectorAll('.wf-gallery__theme button')].find(button => button.textContent === '浅色').click()
        document.querySelector('#mixed-conversation-process [data-conversation-reply-snapshot-summary]').scrollIntoView({ block: 'center' })
      })
      assert.equal(await read(() => document.documentElement.dataset.appearance), 'light')
      assert.equal(await read(() => document.documentElement.scrollWidth === innerWidth), true)
      await frame(`${slice}-reply-snapshots-original-1024.png`)
      result.operations.push({ groupedReplySnapshots: true, twoOriginalsAccessible: true, oneReplyPreserved: true })
    } else if (slice === 'a2a-message-lineage' || slice === 'goal-human-choice' || slice === 'goal-outcomes') {
      await require(path.join(__dirname, 'fixtures', slice, 'scenario.cjs'))({ win, read, settle, until, press, frame, result })
    } else throw new Error('Unknown original surface scene')
    assert.deepEqual(result.errors, []); result.passed = true
  } catch (error) {
    result.failure = { name: error.name, message: error.message, stack: error.stack }
    if (win && !win.isDestroyed()) await fs.writeFile(path.join(evidence, 'failure.png'), (await win.webContents.capturePage()).toPNG())
  } finally {
    await fs.writeFile(path.join(privateRoot, 'actual.json'), JSON.stringify(result, null, 2) + '\n')
    if (win && !win.isDestroyed()) win.destroy()
    app.exit(result.passed ? 0 : 1)
  }
})
