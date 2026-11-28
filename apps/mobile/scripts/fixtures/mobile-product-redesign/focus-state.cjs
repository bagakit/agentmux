const assert = require('node:assert/strict')
module.exports = async ({ read, until, resize, button, capture, result }) => {
  await read('mobileProductScene.prepareFocusState()')
  await button('Focus', '.mobile-navigation')
  await until('document.querySelectorAll(".mobile-focus-project .mobile-row-status .focus-state-mark").length >= 2')
  result.focusState = []
  for (const width of [320, 390]) for (const appearance of ['dark', 'light']) {
    await resize(width, 760); await read(`mobileProductScene.setAppearance(${JSON.stringify(appearance)})`)
    const facts = await read(`(()=>{const rows=[...document.querySelectorAll('.mobile-focus-project .mobile-agent-row__open')];return rows.map(row=>{const label=row.querySelector('.mobile-row-status[title]'),icon=row.querySelector('.mobile-row-status .semantic-icon'),name=row.querySelector('.mobile-session-copy strong'),more=row.parentElement.querySelector('.mobile-agent-row__more'),r=n=>n?.getBoundingClientRect().toJSON();return {name:name?.textContent,status:label?.title,accessible:label?.title,recovery:row.querySelector('[data-agent-recovery]')?.textContent,mark:row.querySelector('[data-focus-state-icon]')?.getAttribute('data-focus-state-icon'),icon:r(icon),nameRect:r(name),row:r(row),more:r(more),visual:icon?.getAttribute('width')}})})()`)
    const long = facts.find(row => row.mark === 'unknown'), working = facts.find(row => row.mark === 'working')
    assert.ok(long && working, 'Original working and long unknown status remain visible')
    assert.ok(facts.some(row => row.mark === 'results' && row.recovery === '待恢复'), 'Result and pending resume are both visible')
    assert.equal(long.accessible, long.status); assert.equal(long.visual, '12'); assert.equal(working.visual, '12')
    assert.ok(long.nameRect.width >= 95, 'Long status preserves readable Agent name space')
    assert.ok(long.more.width >= 44 && long.more.height >= 44, 'Agent actions retain the full touch target')
    result.focusState.push({ width, appearance, facts }); await capture(`focus-state-${width}-${appearance}`)
  }
  result.focusStateBoundary = 'Real MobileApp Focus row and shared themed icons in private Chromium with controlled original catalog facts; physical phone and live Host are not observed.'
}
