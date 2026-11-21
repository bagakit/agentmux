const assert = require('node:assert/strict')

module.exports = async function ({ win, evaluate, waitFor, painted, click, key, point, seed, capture, result, surface }) {
  const protocol = win.webContents.debugger
  const composer = `${surface}.querySelector('.composer')`
  const panel = `${composer}.querySelector('.composer-mailbox')`
  const track = `${panel}.querySelector('.composer-mailbox__folders')`
  const tab = id => `${track}.querySelector('[data-mailbox-folder="${id}"]')`
  const lens = `${track}.querySelector('.liquid-selection')`
  const selected = `${track}.querySelector('[aria-selected="true"]')`
  const workingFace = `(() => {const {drafts, queues, tab, regionAddress, sessions}=identityMenu.facts();
    return {drafts, queues, tab, regionAddress, sessions, terminal:identityMenu.terminal()}})()`
  result.mailboxRadius = []

  const geometry = () => evaluate(`(() => {
    const host=${track}, target=${selected}, decoration=${lens};
    const radii=node=>['TopLeft','TopRight','BottomRight','BottomLeft'].map(corner=>getComputedStyle(node)['border'+corner+'Radius']);
    const rect=node=>node.getBoundingClientRect().toJSON();
    const tabs=[...host.querySelectorAll('[role="tab"]')].map(button=>{
      const label=button.querySelector('.composer-mailbox__folder-label'), labelRect=rect(label), bounds=rect(button);
      const range=document.createRange();range.selectNodeContents(label);
      const hit=document.elementFromPoint(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
      return {label:label.textContent, fits:range.getClientRects().length===1&&range.getBoundingClientRect().width<=labelRect.width+.5,
        radius:radii(button), hit:hit?.closest('button')===button, bounds};
    });
    const style=getComputedStyle(target);
    return {host:rect(host), hostRadius:radii(host), tabs, box:rect(decoration), radius:radii(decoration),
      target:rect(target), key:target.dataset.mailboxFolder, owners:host.querySelectorAll('[aria-selected="true"]').length,
      visiblePanel:!document.getElementById(target.getAttribute('aria-controls')).hidden,
      focus:document.activeElement===target&&target.matches(':focus-visible')&&style.outlineStyle==='solid'&&style.outlineWidth==='1px',
      paused:decoration.dataset.liquidPaused, effects:decoration.getAnimations().length};
  })()`)
  const aligned = (facts, expected) => {
    assert.equal(facts.key, expected)
    assert.equal(facts.owners, 1)
    assert.equal(facts.visiblePanel, true)
    for (const edge of ['left', 'right', 'top', 'bottom']) {
      assert.ok(Math.abs(facts.box[edge] - facts.target[edge]) < .5, `Selection reaches the original tab's ${edge} edge`)
    }
  }

  for (const [width, mode, theme, outer, reduced] of [
    [640, 'light', 'graphite', 9, false], [320, 'dark', 'graphite', 9, false], [320, 'light', 'fallout4', 2, true]
  ]) {
    const inner = Math.max(0, outer - 3), radius = Array(4).fill(`${inner}px`)
    const scenario = { width, mode, theme, reduced, endpoints: [], motion: [] }
    result.mailboxRadius.push(scenario)
    const frame = async state => {
      const file = `${width}-mailbox-radius-${mode}-${theme}-${state}`
      result.frames.push({ width, state: `${mode}-${theme}-${state}`, file: `${file}.png`, png: await capture(file) })
    }
    await protocol.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] })
    await seed(width)
    assert.equal(await evaluate(`identityMenu.appearance('${mode}','${theme}').applied`), true)
    await evaluate(`identityMenu.mailboxLayout('${mode}-${theme}')`)
    await click(`${composer}.querySelector('.composer__mailbox')`)
    await waitFor(`${panel}.matches(':popover-open') && ${panel}.dataset.state==='open'`)
    await painted()
    await click(tab('user'))
    await painted()
    const before = await evaluate(workingFace)
    const initial = await geometry()
    aligned(initial, 'user')
    assert.deepEqual(initial.hostRadius, Array(4).fill(`${outer}px`))
    assert.deepEqual(initial.tabs.map(t => t.label), ['Inputs', 'Agent messages', 'Notices'])
    assert.ok(initial.tabs.every(t => t.fits && t.hit), 'All three full labels have independent native hit targets')
    for (const button of initial.tabs) assert.deepEqual(button.radius, radius)
    for (const inset of [initial.tabs[0].bounds.left - initial.host.left, initial.host.right - initial.tabs[2].bounds.right,
      initial.target.top - initial.host.top, initial.host.bottom - initial.target.bottom]) assert.ok(Math.abs(inset - 3) < .5)
    assert.deepEqual(initial.radius, radius, 'Static selection uses the tab corner radius')
    scenario.endpoints.push(initial)

    await protocol.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...await point(tab('agents')) })
    await waitFor(`${tab('agents')}.matches(':hover') && getComputedStyle(${tab('agents')}).backgroundColor!=='rgba(0, 0, 0, 0)'`)
    await painted()
    await frame('inputs-hover-agents')
    await click(tab('agents'))
    if (!reduced) {
      await waitFor(`${lens}.getAnimations().some(animation=>animation.playState==='running')`)
      // Sample a held interpolation of the actual WAAPI effect, including the
      // last keyframe before the underlying static style takes over.
      const sample = fraction => evaluate(`(async()=>{const effect=window.mailboxRadiusEffect;
        effect.currentTime=effect.effect.getComputedTiming().duration*${fraction};
        await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);return true})()`)
      await evaluate(`window.mailboxRadiusEffect=${lens}.getAnimations()[0]; window.mailboxRadiusEffect.pause(); window.mailboxRadiusEffect.effect.updateTiming({fill:'both'}); true`)
      await sample(.15)
      const start = await geometry()
      await sample(.34)
      const middle = await geometry()
      assert.ok(Math.abs(start.box.x - middle.box.x) > 1 && Math.abs(middle.box.x - middle.target.x) > 1, 'Native selection actually travels between tabs')
      await frame('pointer-slide')
      await sample(1)
      const end = await geometry()
      aligned(end, 'agents')
      assert.deepEqual(end.radius, radius, 'WAAPI terminal keyframe uses the tab corner radius')
      scenario.motion.push({ start, middle, end })
      await evaluate(`window.mailboxRadiusEffect.effect.updateTiming({fill:'none'}); window.mailboxRadiusEffect.play(); true`)
      await painted()
    }
    const pointer = await geometry()
    aligned(pointer, 'agents')
    assert.deepEqual(pointer.radius, radius)
    scenario.endpoints.push(pointer)
    await frame('agents-selected')

    await protocol.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 })
    assert.equal(await evaluate(`document.activeElement===${tab('agents')}`), true)
    await key('ArrowRight', 'ArrowRight', 39)
    await waitFor(`${tab('system')}.getAttribute('aria-selected')==='true'`)
    const keyboardStart = await geometry()
    assert.equal(keyboardStart.effects > 0, !reduced, 'Keyboard honors the actual reduced motion preference')
    if (reduced) aligned(keyboardStart, 'system')
    await painted()
    const keyboard = await geometry()
    aligned(keyboard, 'system')
    assert.deepEqual(keyboard.radius, radius)
    assert.equal(keyboard.focus, true, 'Keyboard focus remains visible on the actual selected tab')
    assert.equal(keyboard.paused, String(reduced))
    if (reduced) assert.equal(pointer.effects, 0, 'Pointer also selects immediately with reduced motion')
    scenario.endpoints.push(keyboard)
    await frame('notices-keyboard-focus')
    if (width === 320 && !reduced) {
      // Keep the same open Mailbox and change the theme before the next key.
      await evaluate(`identityMenu.appearance('${mode}','fallout4')`)
      await painted()
      const changed = await geometry()
      aligned(changed, 'system')
      assert.deepEqual(changed.hostRadius, Array(4).fill('2px'))
      assert.deepEqual(changed.radius, Array(4).fill('0px'))
      await key('ArrowLeft', 'ArrowLeft', 37)
      await waitFor(`${lens}.getAnimations().some(animation=>animation.playState==='running')`)
      await evaluate(`(async()=>{const animation=${lens}.getAnimations()[0];
        animation.pause();animation.effect.updateTiming({fill:'both'});animation.finish();
        await new Promise(requestAnimationFrame);return true})()`)
      const changedEnd = await geometry()
      aligned(changedEnd, 'agents')
      assert.deepEqual(changedEnd.radius, Array(4).fill('0px'), 'Keyboard WAAPI endpoint follows a live theme change')
      scenario.liveTheme = { changed, end: changedEnd }
    }
    assert.deepEqual(await evaluate(workingFace), before, 'Mailbox navigation preserves the original working face, draft, queue and Terminal')
  }
}
