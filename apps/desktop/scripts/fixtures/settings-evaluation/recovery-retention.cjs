const { strict: assert } = require('node:assert')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

async function captureRecoveryRetention({ win, evaluate, out, variants }) {
  const frames = []
  const field = 'document.querySelector(".general-settings__retention")'
  const dialog = 'document.querySelector(".confirmation-dialog")'
  async function until(expression, label) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate(expression)) return
      await wait(30)
    }
    assert.fail(label)
  }
  async function capture(variant, stage) {
    const name = `retention-${variant.mode}-${variant.width}x${variant.height}-${stage}.png`
    const image = await win.webContents.capturePage()
    assert.equal(image.isEmpty(), false)
    writeFileSync(join(out, name), image.resize({ width: variant.width, height: variant.height }).toPNG())
    frames.push({ name, stage, ...variant })
  }
  async function openRetention(variant, options = {}) {
    win.setContentSize(variant.width, variant.height)
    await evaluate(`settingsEvaluation.prepareRecoveryRetention(${JSON.stringify(options)}); settingsEvaluation.appearance(${JSON.stringify(variant.mode)});
      settingsEvaluation.show('appearance'); settingsEvaluation.show('diagnostics-recovery')`)
    await until(`${field}?.closest('details')?.querySelector('summary') != null`, 'The Diagnostics & recovery disclosure is mounted.')
    await evaluate(`${field}.closest('details').querySelector('summary').click()`)
    await until(`${field}?.querySelector('input')?.value === '${options.useDefault ? 1 : 2}'`, 'The opened field loads its fixture policy.')
    await evaluate(`${field}.scrollIntoView({block:'center'})`)
  }
  const fresh = { mode: 'light', width: 480, height: 680 }
  await openRetention(fresh, { useDefault: true })
  await wait(300)
  await capture(fresh, 'default')
  for (const variant of variants) {
    await openRetention(variant)
    {
      await evaluate(`${field}.scrollIntoView({block:'center'}); ${field}.querySelector('[aria-expanded=false]').click()`)
      await until(`${field}.textContent.includes('Used by a restore operation')`, 'The same-window read shows the original reasons.')
      await evaluate(`${field}.querySelector('.recovery-retention-review').scrollIntoView({block:'center'})`)
      await wait(150)
      await capture(variant, 'extra-points')
      await evaluate(`${field}.querySelector('[aria-expanded=true]').click()`)
    }
    await evaluate(`${field}.scrollIntoView({block:'center'}); ${field}.querySelector('input').focus(); ${field}.querySelector('input').select()`)
    await win.webContents.insertText('1')
    await until(`${field}.querySelector('button').textContent === 'Review change' && !${field}.querySelector('button').disabled`, 'The edited value makes the review action available.')
    await wait(300)
    await capture(variant, 'setting')
    await evaluate(`${field}.querySelector('button').click()`)
    await until(`${dialog}?.textContent.includes('15f1a9b587c1c2e3')`, 'The actual confirmation shows exact additional retained points.')
    await evaluate(`(async () => {
      const animation = ${dialog}.getAnimations().find(animation => animation.animationName === 'dialog-surface-enter')
      if (!animation) throw new Error('The real opening animation is unavailable.')
      animation.pause()
      animation.currentTime = animation.effect.getTiming().duration * .4
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })()`)
    await capture(variant, 'opening')
    await evaluate(`${dialog}.getAnimations().forEach(animation => animation.play())`)
    await wait(300)
    await capture(variant, 'review')
    await evaluate(`${dialog}.querySelector('[data-confirm-label]').click()`)
    await until(`${dialog}?.querySelector('[data-confirm-label]')?.textContent === 'Working…'`, 'The original confirm action enters its pending state.')
    await capture(variant, 'applying')
  }
  const reduced = { mode: 'dark', width: 480, height: 520 }
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await openRetention(reduced, { longId: true })
  await evaluate(`${field}.querySelector('input').focus(); ${field}.querySelector('input').select()`)
  await win.webContents.insertText('1')
  await until(`${field}.querySelector('button').textContent === 'Review change'`, 'The short dialog trigger is ready.')
  await evaluate(`${field}.querySelector('button').click()`)
  await until(`${dialog}?.textContent.includes('15f1a9b587c1c2e3')`, 'The actual short retention confirmation loads.')
  await wait(180)
  await capture(reduced, 'reduced-motion')
  return { boundary: 'Real Diagnostics & recovery Renderer, shared confirmation and CSS. Fixture readable workbench with no covering points, retention observations and held apply, isolated Electron profile. No production Host, stored backups or healthy Run accessed.', frames }
}

module.exports = { captureRecoveryRetention }
