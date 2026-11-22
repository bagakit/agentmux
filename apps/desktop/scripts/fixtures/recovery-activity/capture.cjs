const { app, BrowserWindow } = require('electron')
const { writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const [url, profile, output] = process.argv.slice(2)
app.setPath('userData', profile)
app.disableHardwareAcceleration()
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 1260, height: 980, webPreferences: { backgroundThrottling: false } })
  window.webContents.on('console-message', ({ level, message }) => { if (level === 'error') console.error(message) })
  const evaluate = code => window.webContents.executeJavaScript(code)
  const waitFor = async code => {
    for (let i = 0; i < 80; i++) {
      if (await evaluate(code)) return
      await delay(50)
    }
    throw Error('Fixture did not show ' + code)
  }
  const capture = async name => {
    await evaluate('document.fonts.ready.then(() => true)')
    await delay(200)
    await writeFile(join(output, name + '.png'), (await window.webContents.capturePage()).toPNG())
  }
  const load = async scenario => {
    const page = new URL(url)
    page.searchParams.set('scenario', scenario)
    await window.loadURL(page.href)
  }
  try {
    await load('live')
    await waitFor('Boolean(document.querySelector(".recovery-heatmap"))')
    await capture('recovery-activity')
    await load('light')
    window.setContentSize(960, 910)
    await waitFor('Boolean(document.querySelector(".recovery-operation-row"))')
    await evaluate(`(() => {
      const row = [...document.querySelectorAll('.recovery-operation-row')].find(row => row.textContent.includes('Result unconfirmed'))
      row.click()
    })()`)
    await waitFor('Boolean(document.querySelector(".recovery-receipt"))')
    await evaluate("document.querySelector('.recovery-receipt').scrollIntoView({block:'center'})")
    assert.equal(await evaluate('document.querySelector(".recovery-receipt h3").textContent'), 'Result unconfirmed')
    await capture('original-operation')
    window.setContentSize(620, 850)
    await load('light')
    await waitFor('Boolean(document.querySelector(".recovery-heatmap"))')
    await capture('narrow-activity')
    await evaluate('document.querySelector(".recovery-operation-row").click()')
    await waitFor('Boolean(document.querySelector(".recovery-receipt"))')
    await evaluate("document.querySelector('.recovery-receipt').scrollIntoView({block:'center'})")
    await capture('narrow-operation')
    await load('unavailable')
    await waitFor('document.body.textContent.includes("original Host could not report recovery activity")')
    await capture('host-unavailable')
    window.setContentSize(1260, 980)
    await load('outcomes')
    await waitFor('document.body.textContent.includes("Run verification pending")')
    await evaluate('document.querySelector(".recovery-operations").scrollIntoView({block:"end"})')
    await capture('observed-outcomes')
    await evaluate('[...document.querySelectorAll(".recovery-operation-row")].find(row => row.textContent.includes("Run verification pending")).click()')
    await waitFor('document.body.textContent.includes("Earlier Run continuation accepted")')
    await evaluate('document.querySelector(".recovery-receipt").scrollIntoView({block:"center"})')
    await capture('historical-continuation')
    app.exit(0)
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
})
