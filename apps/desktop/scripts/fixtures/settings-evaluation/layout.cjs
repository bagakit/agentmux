const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')

async function verifySettingsLayout({ win, evaluate, analysis, out }) {
  const results = { screenshots: [], checks: [], mutations: [] }
  const q = selector => `document.querySelector(${JSON.stringify(selector)})`
  async function waitFor(expression, message) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate(expression)) return
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    assert.fail(message)
  }
  async function click(selector) {
    const target = q(selector)
    await waitFor(`Boolean(${target}?.getClientRects().length)`, `Visible control: ${selector}`)
    await evaluate(`${target}.click()`)
  }
  async function clickText(selector, text) {
    const target = `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(el => el.getClientRects().length && el.textContent.trim() === ${JSON.stringify(text)})`
    await waitFor(`Boolean(${target})`, `Visible control: ${text}`)
    await evaluate(`(${target}).click()`)
  }
  const layout = () => evaluate('settingsEvaluation.layout()')
  async function heading(expected, reference) {
    await waitFor(`(${q('.settings-content__title')}.innerText === ${JSON.stringify(expected)})`, `Heading: ${expected}`)
    assert.deepEqual(analysis.layoutIssues(await layout(), reference), [], expected)
    results.checks.push(expected)
  }
  async function screenshot(name) {
    await new Promise(resolve => setTimeout(resolve, 220))
    const size = win.getContentSize()
    const image = (await win.webContents.capturePage()).resize({ width: size[0], height: size[1] })
    writeFileSync(join(out, `${name}.jpg`), image.toJPEG(88))
    results.screenshots.push(`${name}.jpg`)
  }
  async function proveMutation(css, check) {
    const key = await win.webContents.insertCSS(css)
    try {
      const issues = await check()
      assert.ok(issues.length, 'The rendered regression must fail its original geometry check.')
      results.mutations.push(issues)
    } finally {
      await win.webContents.removeInsertedCSS(key)
    }
  }

  win.setContentSize(1440, 860)
  await evaluate('settingsEvaluation.appearance("dark"); settingsEvaluation.show("appearance")')
  await heading('Appearance')
  const wide = await layout()
  const search = q('[aria-label="Search settings"]')
  await evaluate(`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(${search}, 'devices'); ${search}.dispatchEvent(new Event('input', { bubbles: true }))`)
  await heading('Search results', wide)
  await click('[data-settings-search-section="devices"]')
  await heading('Devices', wide)
  await evaluate('settingsEvaluation.show("devices")')
  await heading('Devices', wide)
  await waitFor(`Boolean(${q('.cluster-machine-disclosure')}?.getClientRects().length)`, 'Devices must have a disclosure row')
  assert.deepEqual(analysis.deviceColumnIssues((await layout()).devices), [])
  await click('.cluster-machine-disclosure')
  await waitFor(`${q('.cluster-machine-disclosure')}.getAttribute('aria-expanded') === 'true'`, 'Original device disclosure opens')
  assert.deepEqual(analysis.deviceColumnIssues((await layout()).devices), [])
  await screenshot('wide-devices-expanded')
  await proveMutation('.cluster-machine-row { padding-inline-end: 54px !important; grid-template-columns: var(--device-columns) !important; column-gap: 16px !important; }', async () => analysis.deviceColumnIssues((await layout()).devices))
  await evaluate('settingsEvaluation.show("appearance")')
  await heading('Appearance', wide)
  await proveMutation('.settings-content { --settings-inset: max(var(--settings-gutter), (100% - var(--settings-content-width)) / 2) !important; }', async () => analysis.layoutIssues(await layout(), wide))

  win.setContentSize(480, 680)
  await evaluate('settingsEvaluation.appearance("light"); settingsEvaluation.show("derived-actions")')
  await heading('Derived actions')
  const narrow = await layout()
  await click('[data-derived-action-id="take-over"]')
  await heading('Take over', narrow)
  await screenshot('narrow-derived-action')
  await evaluate(`${q('.derived-actions__editor [type=button]')}.closest('.derived-actions__editor').scrollTop = 10000`)
  await screenshot('narrow-derived-action-scrolled')
  await click('[aria-label="Back to Derived actions"]')
  await heading('Derived actions', narrow)
  await waitFor(`document.activeElement === ${q('[data-derived-action-id="take-over"]')}`, 'Original action row regains focus')

  await evaluate('settingsEvaluation.show("browser-profiles")')
  await waitFor(`Boolean(${q('.browser-profile-editor')}?.getAttribute('aria-label'))`, 'The original Profile editor is mounted')
  const profileName = await evaluate(`${q('.browser-profile-editor')}.getAttribute('aria-label')`)
  await heading(profileName, narrow)
  await screenshot('narrow-browser-profile')
  await click('[aria-label="Back to All Profiles"]')
  await heading('Browser Profiles', narrow)
  await evaluate('settingsEvaluation.prepareRecycledProfiles()')
  await clickText('[data-settings-pane="browser-profiles"] .settings-pane-toolbar button', 'Recycled Profiles')
  await heading('Recycled Profiles', narrow)
  await waitFor(`Boolean(${q('.browser-profile-trash__entry')}?.getClientRects().length)`, 'A recycled Profile and its original actions appear')
  await screenshot('narrow-recycled-profiles')
  await click('[aria-label="Back to All Profiles"]')
  await heading('Browser Profiles', narrow)
  await evaluate('settingsEvaluation.show("derived-actions")')
  await heading('Derived actions', narrow)
  await clickText('[data-settings-pane="derived-actions"] button', 'Add action')
  await heading('New action', narrow)
  await evaluate('void (window.originalSettingsInput = document.activeElement)')
  await win.webContents.insertText('Keep this draft')
  const retained = `document.activeElement === window.originalSettingsInput && window.originalSettingsInput.value === 'Keep this draft'`
  await waitFor(retained, 'Native input writes to the original action field')
  win.setContentSize(1440, 860)
  await heading('Derived actions', wide)
  await waitFor(retained, 'Widening keeps the same draft field and focus')
  win.setContentSize(480, 680)
  await heading('New action', narrow)
  await waitFor(retained, 'Narrowing keeps the same draft field and focus')
  return results
}

module.exports = { verifySettingsLayout }
