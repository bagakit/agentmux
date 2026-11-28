const assert = require('node:assert/strict')

const focus = '.global-focus-surface:not([hidden])'
const modes = focus + ' .focus-view-switch [data-surface-mode]'
const mode = value => focus + ` .focus-view-switch [data-surface-mode="${value}"]`

function taskLayoutControls({ click, read, until }) {
  async function checked(value) {
    const choices = await read(`Array.from(document.querySelectorAll(${JSON.stringify(modes)})).map(item => ({mode: item.dataset.surfaceMode, selected: item.getAttribute('aria-pressed')}))`)
    assert.deepEqual(choices, ['cards', 'list', 'map'].map(mode => ({ mode, selected: String(value === mode) })))
  }

  async function choose(value) {
    await click(mode(value))
    await until('selected Focus view ' + value, () => read(`document.querySelector(${JSON.stringify(mode(value))})?.getAttribute('aria-pressed') === 'true'`))
  }

  return { checked, choose }
}

module.exports = { focus, mode, modes, taskLayoutControls }
