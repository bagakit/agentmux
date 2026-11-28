import assert from 'node:assert/strict'

export const rulerTrack = 'document.querySelector(".activity-ruler__track")'
const historyWindow = 'document.querySelector(\'.conversation-ruler__window[aria-label^="History window:"]\')'

export function rulerSelection(read) {
  return read(`(() => {
    const track = ${rulerTrack}, tick = track.querySelector('.activity-ruler__tick[data-selected]');
    return { index: Number(track.getAttribute('aria-valuenow')), count: Number(track.getAttribute('aria-valuemax')),
      axis: track.dataset.axis, fraction: tick ? parseFloat(tick.style.left) / 100 : null, focused: document.activeElement === track };
  })()`)
}

export async function focusReadingRuler({ read, click, key, ready }) {
  if (!await read(`document.activeElement === ${historyWindow}`)) {
    await click(historyWindow)
    await ready(`!!document.querySelector('[role="menuitemradio"]')`, 'The original ruler window menu opens')
    await key('Escape', 'Escape', 27)
    await ready(`document.activeElement === ${historyWindow}`, 'Closing the menu returns focus to its ruler trigger')
  }
  for (let tab = 0; tab < 8 && !await read(`document.activeElement === ${rulerTrack}`); tab++) await key('Tab', 'Tab', 9, 8)
  assert.equal(await read(`document.activeElement === ${rulerTrack}`), true, 'Trusted Tab reaches the visible original ruler')
}

/** Calibrate the pointer from actual selected ticks for two adjacent, known source instants. */
export function rulerFractionAt(at, first, second) {
  assert.ok(Number.isFinite(first.fraction) && Number.isFinite(second.fraction) && first.at < second.at && first.fraction < second.fraction,
    'Two distinct, loaded ticks define the temporal track')
  const fraction = first.fraction + (at - first.at) * (second.fraction - first.fraction) / (second.at - first.at)
  assert.ok(fraction > 0 && fraction < 1, 'The native original time lies inside the actionable track')
  return fraction
}

export function visibleRulerOriginal(step, sourceKey, payload, grouped = false) {
  return `(() => {
    const node = ${step}, feed = document.querySelector('.activity-feed');
    if (!node?.isConnected || node.dataset.messageSourceKey !== ${JSON.stringify(sourceKey)} ||
        node.closest('[hidden], [inert]') || !node.closest('[data-conversation-process-group]')?.querySelector('.wf-head[aria-expanded="true"]')) return null;
    const control = node.querySelector(':scope > button'), body = node.querySelector(':scope > .wf-native-process__body');
    if (!control?.matches('[aria-expanded="true"]') || !body?.checkVisibility() || !body.textContent.includes(${JSON.stringify(payload)})) return null;
    const shared = ${grouped} ? [...node.closest('[data-conversation-process-group]').querySelectorAll('button[data-observation-step-id][aria-expanded="true"]')].find(button =>
      button.checkVisibility() && button.getAttribute('aria-controls')?.split(' ').includes(body.id)) : null;
    if (${grouped} ? control.checkVisibility() || !shared : !control.checkVisibility()) return null;
    const v = feed.getBoundingClientRect(), h = (shared ?? control).getBoundingClientRect(), b = body.getBoundingClientRect();
    const top = Math.max(v.top, feed.querySelector('.activity-ruler').getBoundingClientRect().bottom);
    const current = feed.querySelector('.activity-feed__jump');
    const bottom = current?.checkVisibility() ? Math.min(v.bottom, current.getBoundingClientRect().top) : v.bottom;
    return h.height > 0 && (${grouped} || h.top >= top - 2 && h.bottom < bottom) && b.height > 0 && b.top >= top - 2 && b.top < bottom
      ? { sourceKey: node.dataset.messageSourceKey, controlId: (shared ?? control).dataset.observationStepId,
        top, bottom, stepTop: h.top, stepBottom: h.bottom, bodyTop: b.top } : null;
  })()`
}
