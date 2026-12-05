// Runs in the renderer. Measure the painted SVG against its actual marker, not the router's samples.
module.exports = function arrowApproach(path, reverse) {
  const marker = document.getElementById(path.getAttribute(reverse ? 'marker-start' : 'marker-end').slice(5, -1))
  const head = getComputedStyle(marker.querySelector('path')), stroke = getComputedStyle(path).stroke
  const open = head.fill === 'none'
  const sameInk = (open ? head.stroke : head.fill) === stroke
  const width = marker.markerWidth.baseVal.value, half = marker.markerHeight.baseVal.value / 2
  const length = path.getTotalLength(), origin = path.ownerSVGElement.getBoundingClientRect()
  const point = offset => path.getPointAtLength(reverse ? offset : length - offset)
  const tip = point(0), near = point(.5)
  const angle = Math.atan2(near.y - tip.y, near.x - tip.x)
  const dx = Math.cos(angle), dy = Math.sin(angle)
  let offset = 0
  for (let step = 1; step <= width; step++) {
    const center = point(step)
    offset = Math.max(offset, Math.hypot(center.x - tip.x - step * dx, center.y - tip.y - step * dy))
  }
  const x = tip.x + origin.left, y = tip.y + origin.top
  const left = Math.min(x, x + width * dx - half * Math.abs(dy)), right = Math.max(x, x + width * dx + half * Math.abs(dy))
  const top = Math.min(y, y + width * dy - half * Math.abs(dx)), bottom = Math.max(y, y + width * dy + half * Math.abs(dx))
  const board = path.closest('.focus-project-lanes__rows'), view = board.getBoundingClientRect()
  const fits = left >= view.left && top >= view.top && right <= view.left + board.clientWidth && bottom <= view.top + board.clientHeight
  const clear = rect => rect.right <= left || rect.left >= right || rect.bottom <= top || rect.top >= bottom
  const key = reverse ? path.dataset.focusMessageFrom : path.dataset.focusMessageTo
  const state = key && board.querySelector('[data-focus-card-key="' + CSS.escape(key) + '"] .focus-state-mark svg')
  const clearsMarks = [...board.querySelectorAll('.focus-creation-mark')].every(mark => clear(mark.getBoundingClientRect()))
  return { width, open, sameInk, offset, fits, clearsMarks, clearsState: Boolean(state && clear(state.getBoundingClientRect())) }
}
