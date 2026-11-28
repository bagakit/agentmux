const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')

module.exports = async function captureWorkbenchRecovery({ window, url, evaluate, frame, receipt }) {
  const pane = '[data-settings-pane="diagnostics-recovery"]:not([hidden])'
  const menuItem = '[data-settings-target="diagnostics-recovery"]'
  const wait = async expression => {
    for (let attempt = 0; attempt < 160; attempt++) {
      if (await evaluate(expression)) return
      await delay(50)
    }
    throw Error('Missing recovery fixture state: ' + expression)
  }

  const openRecovery = async () => {
    const target = '.settings-sidebar ' + menuItem
    await wait('document.querySelector(' + JSON.stringify(target) + ')?.checkVisibility()')
    await evaluate('document.querySelector(' + JSON.stringify(target) + ').click()')
    await wait('document.querySelector(' + JSON.stringify(pane) + ')?.checkVisibility()')
  }
  const clickButton = async (label, scope = pane) => {
    const value = '[...document.querySelectorAll(' + JSON.stringify(scope + ' button') + ')].find(button => button.textContent.trim() === ' + JSON.stringify(label) + ' && !button.disabled && button.checkVisibility())'
    await wait('Boolean(' + value + ')')
    await evaluate(value + '.click()')
  }
  const visibleText = 'document.querySelector(' + JSON.stringify(pane) + ')?.innerText'
  const dialog = '[role="dialog"], [role="alertdialog"]'
  const take = async (name, width, height) => {
    window.setContentSize(width, height)
    await evaluate('meshFixture.theme(' + JSON.stringify(width > 600 ? 'dark' : 'light') + ')')
    await frame(name)
    const metrics = await evaluate('(() => { const pane = document.querySelector(' + JSON.stringify(pane) + '); return { viewport: innerWidth, page: document.documentElement.scrollWidth, content: pane.scrollWidth, pane: pane.clientWidth } })()')
    assert.ok(metrics.page <= metrics.viewport + 1 && metrics.content <= metrics.pane + 1,
      'The complete workbench recovery page fits horizontally at ' + width)
    receipt.recoveryViewports ??= {}
    receipt.recoveryViewports[name] = metrics
  }
  for (const scenario of ['candidate', 'uncovered', 'unknown', 'interrupted']) {
    window.setContentSize(1280, 900)
    await window.loadURL(url + '?scenario=workbench-recovery-' + scenario)
    await openRecovery()
    const status = scenario === 'candidate' || scenario === 'interrupted' ? 'Check recovery point' : scenario === 'unknown' ? 'backup owner could not be read' : 'No retained recovery point'
    await wait(visibleText + '?.includes(' + JSON.stringify(status) + ')')
    if (scenario !== 'interrupted') {
      await take('workbench-' + scenario + '-wide-dark', 1280, 900)
      await take('workbench-' + scenario + '-narrow-light', 430, 800)
    }
    if (scenario === 'unknown') {
      const detail = pane + ' details:first-of-type'
      await evaluate('document.querySelector(' + JSON.stringify(detail + ' summary') + ').click()')
      await wait(visibleText + '?.includes("RUNTIME_OWNER_UNAVAILABLE")')
      await take('workbench-unknown-details-narrow-light', 430, 800)
    }
    if (scenario === 'uncovered') {
      await clickButton('Rebuild this Mac’s workbench')
      await take('workbench-rebuild-confirmation-narrow-light', 430, 800)
      await take('workbench-rebuild-confirmation-wide-dark', 1280, 900)
      await clickButton('Cancel', ':is(' + dialog + ')')
      await clickButton('Rebuild this Mac’s workbench')
      await clickButton('Create new workbench', ':is(' + dialog + ')')
      await wait(visibleText + '?.includes("New workbench is ready")')
      await take('workbench-rebuilt-wide-dark', 1280, 900)
      await take('workbench-rebuilt-narrow-light', 430, 800)
    }
    if (scenario === 'candidate' || scenario === 'interrupted') {
      await clickButton('Check recovery point')
      await wait('document.querySelector(' + JSON.stringify(dialog) + ')?.checkVisibility()')
      if (scenario === 'candidate') {
        await take('workbench-restore-confirmation-narrow-light', 430, 800)
        await take('workbench-restore-confirmation-wide-dark', 1280, 900)
      }
      if (scenario === 'interrupted') {
        window.webContents.debugger.attach('1.3')
        try {
          await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
          })
          await take('workbench-restore-confirmation-short-light', 480, 380)
        } finally { window.webContents.debugger.detach() }
      }
      await clickButton('Restore original workbench', ':is(' + dialog + ')')
      await wait(visibleText + '?.includes("Original recovery operation")')
      if (scenario === 'candidate') await take('workbench-restoring-wide-dark', 1280, 900)
      await evaluate('finishWorkbenchRecovery()')
      if (scenario === 'interrupted') {
        await wait(visibleText + '?.includes("recovery reply was interrupted")')
        assert.equal(await evaluate(visibleText + '.includes("Review restore")'), false)
        await take('workbench-reply-interrupted-narrow-light', 430, 800)
        await clickButton('Check original result')
      }
      await wait(visibleText + '?.includes("Return to your work")')
      if (scenario === 'candidate') {
        await take('workbench-restored-wide-dark', 1280, 900)
        await take('workbench-restored-narrow-light', 430, 800)
      }
    }
  }
}
