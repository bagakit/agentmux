const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')

// Host-shaped preview inputs enter the normal App. All navigation below uses its rendered controls.
module.exports = async ({ evaluate, size, click, capture, waitFor, paint, result, keyEscape, debuggerSession }) => {
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`
  const readReportPreview = async (selector, expectedTitle) => {
    const facts = await evaluate(`(() => {
      const box = ${selector}
      const detail = box.querySelector('.goal-time-reading')
      const rect = box.getBoundingClientRect()
      return { title: box.querySelector('strong').textContent, time: detail.querySelector('time').dateTime,
        summary: detail.querySelector('.goal-time-reading__note').textContent, actor: detail.querySelector('.goal-time-reading__byline').textContent,
        outcome: detail.querySelector('.goal-time-reading__facts').textContent,
        visible: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight &&
          box.scrollHeight <= box.clientHeight + 1 && box.scrollWidth <= box.clientWidth + 1 && detail.getBoundingClientRect().bottom <= rect.bottom }
    })()`)
    assert.equal(facts.title, expectedTitle)
    assert.match(facts.summary, /^The original identities and saved content/u)
    assert.match(facts.actor, /Atlas.*plan-worker-session/u)
    assert.match(facts.outcome, /1\/1 reported met/u)
    assert.ok(facts.visible, JSON.stringify(facts))
    return facts
  }
  const timelineOnly = process.env.AGENTMUX_GOAL_EXECUTION_TIMELINE_CAPTURE === '1'
  if (process.env.AGENTMUX_GOAL_TIMELINE_VIEWPORT_CAPTURE === '1') {
    const timeline = '[data-goal-execution-time]'
    const viewport = '.goal-execution-time__scroll'
    const open = '[aria-label="Open timeline full screen"]'
    const close = '[aria-label="Exit full screen"]'
    const zoom = '[aria-label="Zoom in timeline"]'
    const fit = '[aria-label="Fit timeline to window"]'
    const full = '.goal-timeline-fullscreen'
    const point = '[data-goal-time-row="attempt:drafts"] [data-goal-time-event="Report recorded"]'
    const details = '.goal-execution-time__detail'
    const original = '.goal-plan__reading'
    const center = `(() => {
      const view = ${query(viewport)}
      const gutter = view.querySelector('.goal-execution-time__axis-label').offsetWidth
      return (view.scrollLeft + (view.clientWidth - gutter) / 2) / (view.scrollWidth - gutter)
    })()`
    const cost = `(() => {
      const chart = ${query(timeline)}
      return {
        rows: chart.querySelectorAll('[data-goal-time-row]').length,
        points: chart.querySelectorAll('[data-goal-time-event]:not([data-beside-group])').length +
          [...chart.querySelectorAll('[data-goal-time-group]')].reduce((n, group) => n + JSON.parse(group.dataset.goalTimeGroup).length, 0),
        controls: chart.querySelectorAll('.goal-execution-time__point').length,
        gridPaths: chart.querySelectorAll('.goal-execution-time__grid path').length,
        gridTicks: chart.querySelector('.goal-execution-time__grid path').getAttribute('d').split('M').length - 1
      }
    })()`
    const selectionOnly = process.env.AGENTMUX_GOAL_TIMELINE_SELECTION_ONLY === '1'
    for (const [width, theme] of [[1260, 'dark'], [620, 'light']]) {
      await size(width)
      await evaluate(`goalsPlan.seed(false, true, false, undefined, 85000, true); goalsVisual.appearance(${JSON.stringify(theme)})`)
      await waitFor(`Boolean(${query('.goal-execution-time__grid path')})`)
      if (selectionOnly) {
        const task = '[data-goal-time-row="attempt:drafts"] [data-goal-time-open]'
        await hitControl(task)
        await waitFor(`${query(task)}.getAttribute('aria-pressed') === 'true'`)
        await evaluate(`${query(task)}.scrollIntoView({block:'center'})`)
        await paint()
        const selected = await evaluate(`(() => {
          const button = ${query(task)}, row = button.closest('[data-goal-time-row]')
          const other = row.parentElement.querySelector('[data-goal-time-row]:not([data-selected]) .goal-execution-time__task-name strong')
          const label = button.querySelector('.goal-execution-time__task-name strong')
          return { title: label.textContent, weight: +getComputedStyle(label).fontWeight,
            normal: +getComputedStyle(other).fontWeight, surface: getComputedStyle(row).backgroundColor,
            labelSurface: getComputedStyle(button).backgroundColor, shadow: getComputedStyle(button).boxShadow }
        })()`)
        assert.equal(selected.surface, selected.labelSurface)
        assert.equal(selected.shadow, 'none')
        assert.ok(selected.weight > selected.normal, JSON.stringify(selected))
        const hover = await evaluate(`(() => {
          const button = ${query(task)}
          const previous = button.closest('[data-goal-time-row]').previousElementSibling.querySelector('[data-goal-time-open]')
          const rect = previous.getBoundingClientRect()
          button.focus({preventScroll:true})
          return { x: rect.x + 12, y: rect.y + rect.height / 2 }
        })()`)
        await debuggerSession.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...hover })
        const focused = 'button[data-goal-time-open]:focus-visible'
        for (let i = 0; i < 20; i++) {
          for (const type of ['keyDown', 'keyUp']) {
            await debuggerSession.sendCommand('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
          }
          if (await evaluate(`Boolean(${query(focused)})`)) break
        }
        await paint()
        const interaction = await evaluate(`(() => {
          const hover = document.querySelector('button[data-goal-time-open]:hover')
          const focus = ${query(focused)}
          const active = ${query(task)}
          const style = focus && getComputedStyle(focus)
          return { hover: hover?.ariaLabel, focus: focus?.ariaLabel, outline: style?.outlineStyle,
            width: parseFloat(style?.outlineWidth), offset: parseFloat(style?.outlineOffset),
            distinct: !!hover && !!focus && new Set([active, hover, focus]).size === 3,
            pressed: active.getAttribute('aria-pressed') }
        })()`)
        assert.ok(interaction.distinct && interaction.outline !== 'none' && interaction.pressed === 'true', JSON.stringify(interaction))
        assert.ok(interaction.width > 0 && interaction.width + interaction.offset <= 0, JSON.stringify(interaction))
        await capture(`${width}-${theme}-timeline-selection`, width)
        result.observations.push({ scene: 'timeline-selection', width, theme, selected, interaction })
        continue
      }
      const sparse = await evaluate(cost)
      const screenshot = async name => {
        await paint()
        const { data } = await debuggerSession.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
        const revision = 'sha256:' + createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex')
        return { path: 'artifacts/recovery/' + name + '.png', revision, data }
      }
      // Genuine frames of this isolated App. No live user screen or files.
      const brief = await screenshot('brief')
      await evaluate(`${query(timeline)}.scrollIntoView({block:'center'})`)
      const schedule = await screenshot('schedule')
      assert.notEqual(brief.revision, schedule.revision)
      await evaluate(`goalsPlan.setFilm(${JSON.stringify([brief, schedule])})`)
      await evaluate(`goalsPlan.seed(false, true, false, undefined, 85000, true, false, true); goalsVisual.appearance(${JSON.stringify(theme)})`)
      await waitFor(`Boolean(${query(open)}) && document.querySelectorAll('[data-goal-time-row]').length > 14`)
      const dense = await evaluate(cost)
      assert.ok(dense.rows > sparse.rows && dense.points > sparse.points && dense.controls < dense.points, JSON.stringify({ sparse, dense }))
      assert.equal(sparse.gridPaths, 1)
      assert.equal(dense.gridPaths, sparse.gridPaths, 'Additional attempts do not add grid paths')
      await evaluate(`${query(timeline)}.scrollIntoView({block:'center'})`)
      await paint()
      const filmButton = '[data-goal-time-row="attempt:outline"] [data-goal-time-event="Report recorded"]'
      const strip = filmButton + ' .timeline-film-strip'
      const previewFrame = index => `.timeline-film-preview[data-frame-index="${index}"] .timeline-film-screen canvas[data-state="ready"]`
      await waitFor(`Boolean(${query(strip + ' canvas[data-state="ready"]')})`)
      assert.equal(await evaluate(`document.querySelectorAll('${timeline} .timeline-film-strip').length`), 1, 'Only the exact report with recorded image revisions gains a film strip')
      const heights = await evaluate(`(() => {
        const visible = [...document.querySelectorAll('[data-goal-time-row]')].filter(row => row.getClientRects().length)
        return visible.map(row => {
          const box = row.getBoundingClientRect()
          const track = row.querySelector('.goal-execution-time__track').getBoundingClientRect()
          const inside = [...row.querySelectorAll('.goal-execution-time__point,.goal-execution-time__clip,.goal-execution-time__milestone,.timeline-film-strip')]
            .every(item => { const rect = item.getBoundingClientRect()
              return rect.top >= box.top && rect.bottom <= box.bottom && rect.left >= track.left - 12.1 && rect.right <= track.right + 12.1 })
          return { row: row.dataset.goalTimeRow, height: box.height, inside }
        })
      })()`)
      assert.ok(heights.length > 6 && heights.every(item => item.height === heights[0].height && item.height <= 36 && item.inside), JSON.stringify(heights))
      assert.ok(await evaluate(`${query(strip)}.getBoundingClientRect().left >= ${query(filmButton)}.getBoundingClientRect().right - 1`),
        'The report film is on the output side of its original event')
      await capture(`${width}-${theme}-timeline-inline`, width, { direct: true })
      const scrub = async (index, fraction = index ? .78 : .22) => {
        const cursor = await evaluate(`(() => {
          const film = ${query(strip)}, rect = film.getBoundingClientRect()
          const x = rect.left + rect.width * ${fraction}, y = rect.top + rect.height / 2
          if (!${query(filmButton)}.contains(document.elementFromPoint(x, y))) throw new Error('Film is not on the original button')
          return { x, y }
        })()`)
        await debuggerSession.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...cursor })
        await waitFor(`Boolean(${query(previewFrame(index))})`)
      }
      // Pause only the original CSS transition, after its pointer-triggered start.
      const motion = value => debuggerSession.sendCommand('Emulation.setEmulatedMedia',
        { features: value ? [{ name: 'prefers-reduced-motion', value }] : [] })
      await motion('no-preference')
      await evaluate(`(() => {
        const hold = event => {
          if (!event.target.matches('.timeline-film-popup')) return
          const animation = event.target.getAnimations().find(animation => animation.animationName === event.animationName)
          if (!animation) return
          document.removeEventListener('animationstart', hold, true)
          animation.pause()
          animation.currentTime = animation.effect.getTiming().duration / 2
        }
        document.addEventListener('animationstart', hold, true)
      })()`)
      await scrub(0)
      const popup = query('.timeline-film-popup')
      // Small stills are intentionally deferred for a short hover. A final
      // frame must include their actual pixels as well as the large preview.
      const readyStills = `${popup}?.querySelectorAll('.timeline-film-contact canvas[data-state="ready"]').length`
      await waitFor(`${popup}?.getAnimations().some(animation => animation.playState === 'paused')`)
      const midway = await evaluate(`(() => {
        const overlay = ${popup}, animation = overlay.getAnimations().find(a => a.playState === 'paused')
        const {duration, progress} = animation.effect.getComputedTiming()
        return { name: animation.animationName, duration, progress, elapsed: animation.currentTime,
          opacity: Number(getComputedStyle(overlay).opacity), hovered: ${query(filmButton)}.matches(':hover') }
      })()`)
      assert.ok(midway.hovered && midway.duration > 0 && Math.abs(midway.elapsed / midway.duration - .5) < .01 &&
        midway.progress > 0 && midway.progress < 1 && midway.opacity > 0 && midway.opacity < 1, JSON.stringify(midway))
      await capture(`${width}-${theme}-timeline-film-motion`, width, { direct: true })
      assert.equal(await evaluate(`Boolean(${popup}) && ${query(filmButton)}.matches(':hover')`), true)
      await evaluate(`${popup}.getAnimations().forEach(animation => animation.play())`)
      await scrub(1)
      const visibleFilm = `(() => {
        const canvas = ${query(previewFrame(1))}
        const overlay = canvas?.closest('.timeline-film-popup')
        if (!overlay?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
        const rect = overlay.getBoundingClientRect()
        return rect.width > 100 && rect.height > 80 && rect.x >= 0 && rect.y >= 0 &&
          rect.right <= window.innerWidth && rect.bottom <= window.innerHeight
      })()`
      await waitFor(visibleFilm)
      await waitFor(`${readyStills} === 2`)
      await evaluate(`Promise.all(${query('.timeline-film-popup')}.getAnimations({subtree: true}).map(animation => animation.finished.catch(() => {})))`)
      await paint()
      const context = await readReportPreview(popup, 'Agree on the recovery contract')
      assert.equal(Date.parse(context.time), Number(await evaluate(`${query(filmButton)}.dataset.timelineAt`)))
      const clip = await evaluate(`(() => {
        const box = ${query(previewFrame(1))}.getBoundingClientRect()
        return { x: Math.round(box.x), y: Math.round(box.y), width: Math.floor(box.width), height: Math.floor(box.height) }
      })()`)
      await capture(`${width}-${theme}-timeline-film`, width, { direct: true })
      assert.equal(await evaluate(visibleFilm), true, 'The photo overlay remains on screen through composition ' +
        JSON.stringify(await evaluate(`({hover: ${query(filmButton)}.matches(':hover'),
          index: ${query('.timeline-film-preview')}?.dataset.frameIndex, popup: ${query('.timeline-film-popup')}?.getBoundingClientRect().toJSON()})`)))
      const pixels = name => {
        const frame = require('electron').nativeImage.createFromPath(
          require('node:path').join(process.argv[4], `${width}-${theme}-timeline-${name}.png`))
        assert.equal(frame.getSize().width, width, 'Compare the same physical pixels in every frame')
        return frame.crop(clip).toBitmap()
      }
      const baseline = pixels('inline'), display = pixels('film')
      let changed = 0
      for (let i = 0; i < display.length; i += 4) if (Math.abs(display[i] - baseline[i]) +
        Math.abs(display[i + 1] - baseline[i + 1]) + Math.abs(display[i + 2] - baseline[i + 2]) > 12) changed++
      assert.ok(changed > clip.width * clip.height * .12, 'The captured canvas contains a real image overlay')
      await scrub(0)
      await debuggerSession.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
      await waitFor(`!${popup}`)
      await motion('reduce')
      await scrub(1)
      await waitFor(visibleFilm)
      await waitFor(`${readyStills} === 2`)
      const reduced = await evaluate(`(() => {
        const overlay = ${popup}
        return { enabled: matchMedia('(prefers-reduced-motion: reduce)').matches,
          running: overlay.getAnimations({subtree:true}).length, entered: getComputedStyle(overlay).opacity, stills: ${readyStills} }
      })()`)
      assert.deepEqual(reduced, { enabled: true, running: 0, entered: '1', stills: 2 })
      await capture(`${width}-${theme}-timeline-film-reduced`, width, { direct: true })
      assert.equal(await evaluate(visibleFilm), true)
      // A move inside one frame updates the playhead only. Observe actual
      // mounted data rows, excluding the independent ruler and its pointer.
      await evaluate(`(() => {
        const writes = { head: 0, other: 0 }
        const observer = new MutationObserver(records => {
          for (const record of records) {
            if (record.target.matches?.('.timeline-film-head') && record.attributeName === 'style') writes.head++
            else writes.other++
          }
        })
        for (const row of document.querySelectorAll('[data-goal-time-row]')) {
          observer.observe(row, {subtree:true, attributes:true, childList:true, characterData:true})
        }
        window.finishGoalFilmSample = () => { observer.disconnect(); delete window.finishGoalFilmSample; return writes }
      })()`)
      const steps = 12
      for (let i = 0; i < steps; i++) await scrub(1, .56 + i * .03)
      await paint()
      const writes = await evaluate('window.finishGoalFilmSample()')
      assert.ok(writes.head > 0 && writes.head <= steps && writes.other === 0, JSON.stringify(writes))
      await scrub(0)
      await motion(null)
      assert.equal(await evaluate('goalsPlan.filmReads()'), 2, 'Two original screenshots, with no repeat read on hover and scrub')
      await hitControl(strip)
      await waitFor(`Boolean(${query(details)}?.innerText.includes('reply:outline'))`)
      await keyEscape()
      await waitFor(`!${query(details)} && document.activeElement === ${query(filmButton)}`)
      await debuggerSession.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
      result.observations.push({ scene: 'report-film', width, theme, source: 'Isolated App screenshots via a bounded file transport fixture',
        revisions: [brief.revision, schedule.revision], order: [0, 1, 0, 1, 0], context, reads: 2, midway, reduced, steps, writes, clip, changed, original: 'reply:outline' })
      const history = '.goal-execution-time__history'
      const summary = history + ' > summary'
      const before = await evaluate('goalsSpace.facts()')
      assert.equal(await evaluate(`${query(history)}.open`), false)
      assert.equal(await evaluate(`(() => {
        const column = ${query('.goal-execution-time__axis-label')}.getBoundingClientRect()
        const label = ${query(summary)}.querySelector('.goal-execution-time__task').getBoundingClientRect()
        const top = ${query('.goal-execution-time__axis .timeline-band')}.getBoundingClientRect()
        const band = ${query(summary)}.querySelector('.timeline-band').getBoundingClientRect()
        return Math.abs(column.left - label.left) < 1 && Math.abs(column.right - label.right) < 1 &&
          band.width > 0 && Math.abs(top.left - band.left) < 1 && Math.abs(top.right - band.right) < 1
      })()`), true, 'Folded attempts share the same task column and time coordinates')
      await hitControl(summary)
      await waitFor(`${query(history)}.open`)
      await paint()
      const cursor = await evaluate(`(() => {
        const rect = ${query('.goal-execution-time__ticks')}.getBoundingClientRect()
        return { x: rect.x + rect.width * .42, y: rect.y + 8 }
      })()`)
      await debuggerSession.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...cursor })
      await waitFor(`Boolean(${query('.goal-execution-time__ticks .timeline-guide:not([hidden])')}?.dataset.clock)`)
      await capture(`${width}-${theme}-timeline-history`, width)
      await hitControl(summary)
      await waitFor(`!${query(history)}.open`)
      // The same report, event counts and viewport remain reachable at every
      // compression. Use the rendered control and actual guide in both themes.
      const selector = timeline + ' select[aria-label="Timeline scale"]'
      const changeScale = async value => {
        await evaluate(`(() => {
          const element = ${query(selector)}
          element.focus()
          element.value = "${value}"
          element.dispatchEvent(new Event('change', { bubbles: true }))
        })()`)
        await waitFor(`${query(selector)}.value === "${value}"`)
        await paint()
      }
      const measured = `(() => {
        const view = ${query(viewport)}
        const ruler = view.querySelector('.goal-execution-time__axis .goal-execution-time__ticks')
        const ticks = [...ruler.querySelectorAll('[data-tick-at]')].map(node => {
          const rect = node.querySelector('time').getBoundingClientRect()
          return { at: Number(node.dataset.tickAt), left: rect.left, right: rect.right }
        })
        const report = ${query(filmButton)}, chart = ${query(timeline)}, tools = chart.querySelector('.goal-execution-time__tools')
        return { ticks, x: parseFloat(report.style.left), at: report.dataset.timelineAt,
          controlsFit: tools.scrollWidth <= tools.clientWidth + 1 && tools.getBoundingClientRect().right <= innerWidth,
          arrows: [...chart.querySelectorAll('[data-direction] .focus-relation-key[data-kind="communication"]')].filter(arrow =>
            arrow.getBoundingClientRect().width > 0).map(arrow => arrow.parentElement.dataset.direction),
          span: chart.querySelector('[data-goal-time-span]').textContent }
      })()`
      const linear = await evaluate(measured)
      assert.equal(await evaluate(`${query(selector)}.value`), '1')
      await changeScale(3)
      const expanded = await evaluate(measured)
      assert.ok(expanded.controlsFit && expanded.x < linear.x && expanded.x > 0, JSON.stringify(expanded))
      assert.equal(expanded.at, linear.at)
      assert.equal(expanded.span, linear.span)
      assert.equal(expanded.ticks[0].at, linear.ticks[0].at)
      assert.equal(expanded.ticks.at(-1).at, linear.ticks.at(-1).at)
      assert.ok(expanded.ticks.slice(1).every((tick, i) => tick.left > expanded.ticks[i].right), JSON.stringify(expanded))
      assert.equal((await evaluate(cost)).points, dense.points)
      if (width === 1260) for (const direction of ['dispatch', 'reply']) assert.ok(expanded.arrows.includes(direction), JSON.stringify(expanded))
      await capture(`${width}-${theme}-timeline-exponential`, width)
      await evaluate(`${query(filmButton)}.focus()`)
      await waitFor(`Boolean(${query('.goal-execution-time__ticks .timeline-guide:not([hidden])')}?.dataset.clock)`)
      const focusGuide = await evaluate(`(() => {
        const guide = ${query('.goal-execution-time__ticks .timeline-guide')}
        const report = ${query(filmButton)}.getBoundingClientRect()
        return { offset: Math.abs(report.left + report.width / 2 - guide.getBoundingClientRect().left),
          clock: guide.dataset.clock, expected: new Intl.DateTimeFormat(undefined, {hour:'numeric',minute:'2-digit',second:'2-digit'}).format(${Number(expanded.at)}) }
      })()`)
      assert.ok(focusGuide.offset < 1 && focusGuide.clock === focusGuide.expected, JSON.stringify(focusGuide))
      await changeScale(5)
      const strongest = await evaluate(measured)
      assert.ok(strongest.x < expanded.x && strongest.x > 0)
      await changeScale(1)
      assert.equal((await evaluate(measured)).x, linear.x)
      assert.equal(await evaluate('goalsPlan.filmReads()'), 2)
      result.observations.push({ scene: 'goal-compression', width, theme, linear, expanded, strongest, focusGuide })

      const widthAtFit = await evaluate(`${query(viewport)}.scrollWidth`)
      await hitControl(zoom)
      await waitFor(`${query(viewport)}.scrollWidth > ${widthAtFit}`)
      const centerBeforeOpen = await evaluate(center)
      await hitControl(open)
      await waitFor(`document.activeElement === ${query(close)}`)
      assert.equal(await evaluate(`${query(full)}.getBoundingClientRect().height === window.innerHeight`), true)
      assert.ok(Math.abs(await evaluate(center) - centerBeforeOpen) < .025, 'The full-screen chart keeps the viewed time centered')
      await paint()
      // A long clip may scroll under the fixed task column. Its caption
      // stays legible while it fits, without shifting its time coordinates.
      const caption = await evaluate(`(() => {
        const view = ${query(viewport)}
        const gutter = view.querySelector('.goal-execution-time__axis-label').getBoundingClientRect().right
        const plan = view.querySelector('[data-goal-planned-period]')
        const copy = plan.querySelector('.goal-execution-time__clip-copy')
        const text = document.createRange()
        text.selectNodeContents(copy)
        const bounds = plan.getBoundingClientRect(), label = text.getBoundingClientRect()
        return { gutter, start: bounds.left, end: Math.min(bounds.right, view.getBoundingClientRect().right),
          left: label.left, right: label.right, title: copy.textContent }
      })()`)
      assert.ok(caption.title && caption.left >= Math.max(caption.gutter, caption.start) + 3 &&
        caption.right <= caption.end + 1, 'Zoomed schedule caption must clear the task column ' + JSON.stringify(caption))
      result.observations.push({ scene: 'goal-zoomed-caption', width, theme, caption })
      await capture(`${width}-${theme}-timeline-fullscreen-zoom`, width)
      await hitControl(fit)
      await waitFor(`${query(viewport)}.scrollLeft === 0`)
      await hitControl(point)
      await waitFor(`Boolean(${query(full + ' ' + details)})`)
      await paint()
      assert.equal(await evaluate(`(() => {
        const point = ${query(point)}.getBoundingClientRect(), view = ${query(viewport)}
        return point.bottom <= view.getBoundingClientRect().top + view.clientHeight + 1 &&
          ${query(details)}.scrollHeight <= ${query(details)}.clientHeight + 1
      })()`), true, 'The selected marker and complete event detail are visible together')
      assert.equal(await evaluate(`(() => {
        const label = ${query('.goal-execution-time__axis-label')}, rect = label.getBoundingClientRect()
        return label.contains(document.elementFromPoint(rect.x + 20, rect.y + rect.height / 2))
      })()`), true, 'The original ruler header paints above rows after scrolling')
      await capture(`${width}-${theme}-timeline-fullscreen-event`, width)
      await keyEscape()
      await waitFor(`document.activeElement === ${query(point)}`)
      await keyEscape()
      await waitFor(`document.activeElement === ${query(open)} && !${query(full)}`)
      await hitControl(open)
      await hitControl(point)
      await hitControl(details + ' > button')
      await waitFor(`Boolean(${query(original)}) && !${query(full)} && ${query(original)}.contains(document.activeElement)`)
      await hitControl(original + ' .goal-plan__reading-header button')
      await waitFor(`document.activeElement === ${query(point)}`)
      assert.deepEqual(await evaluate('goalsSpace.facts()'), before)
      await hitControl(open)
      await evaluate('goalsPlan.clearTimelineEvidence()')
      await waitFor(`Boolean(${query(full + ' ' + close)}) && ${query(full)}.innerText.includes('No times recorded')`)
      await paint()
      assert.ok(await evaluate(`window.innerWidth - ${query(close)}.getBoundingClientRect().right < 24`), 'The full-screen exit retains its header position when times are missing')
      await capture(`${width}-${theme}-timeline-fullscreen-records-unavailable`, width)
      await hitControl(close)
      await waitFor(`document.activeElement === ${query('[data-goal-time-open]')} && !${query(full)}`)
      await evaluate('goalsPlan.setFilm([])')
      result.observations.push({ scene: 'timeline-viewport', width, theme, zoomed: true, fit: true, fullscreen: true, returnedFocus: true, heights, sparse, dense, exitAfterMissingRecords: true })
    }
    if (process.env.AGENTMUX_GOAL_APPROVAL_CAPTURE !== '1') return
  }
  if (process.env.AGENTMUX_GOAL_APPROVAL_CAPTURE === '1') {
    const point = '[data-goal-time-event="Linked permission response"]'
    const detail = '.goal-execution-time__detail'
    const original = '[aria-label="Original permission receipt"]'
    for (const [width, theme] of [[1260, 'dark'], [620, 'light']]) {
      await size(width)
      await evaluate(`goalsPlan.seed(false, true, false, undefined, 85000, true, true); goalsVisual.appearance(${JSON.stringify(theme)})`)
      await waitFor(`Boolean(${query(point)})`)
      assert.equal(await evaluate(`${query(point)}.closest('[data-goal-time-row]').dataset.goalTimeRow`), 'start:authored-recovery-start')
      const before = await evaluate('goalsSpace.facts()')
      await hitControl(point)
      await waitFor(`Boolean(${query(detail)} && ${query(detail)}.textContent.includes('Provider causality is unknown'))`)
      assert.match(await evaluate(`${query(detail)}.innerText`), /Linked permission response.*Device workspace-console.*Approved.*Delivery unconfirmed.*Open original response/su)
      await evaluate(`${query(detail)}.scrollIntoView({block:'center'})`)
      await paint()
      await capture(`${width}-${theme}-linked-permission-event`, width)
      await hitControl(detail + ' > button')
      await waitFor(`Boolean(${query(original)}) && document.activeElement === ${query(original)}`)
      assert.match(await evaluate(`${query(original)}.innerText`), /permission-read-workspace.*authored-recovery-start.*Delivery unconfirmed/su)
      assert.equal((await evaluate(`${query(detail)}.innerText`)).match(/Delivery unconfirmed/gu)?.length, 1)
      await evaluate(`${query(detail)}.scrollIntoView({block:'center'})`)
      await paint()
      await capture(`${width}-${theme}-original-permission-read`, width)
      await evaluate(`(() => {
        const detail = ${query(detail)}, text = ${query(original + ' code')}.firstChild
        const range = document.createRange()
        range.selectNodeContents(text)
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
        window.goalTimelineOriginalReading = { detail, text }
        ${query('[aria-label="Open timeline full screen"]')}.click()
      })()`)
      await waitFor(`Boolean(${query('.goal-timeline-fullscreen ' + original)})`)
      const retained = `(() => {
        const selection = window.getSelection(), stored = window.goalTimelineOriginalReading
        return { sameReader: stored.detail === ${query(detail)}, sameAnchor: selection.anchorNode === stored.text,
          selectedText: selection.toString(), timelineCount: document.querySelectorAll('[data-goal-execution-time]').length }
      })()`
      const expected = { sameReader: true, sameAnchor: true, selectedText: 'permission-read-workspace', timelineCount: 1 }
      assert.deepEqual(await evaluate(retained), expected, 'Full screen retains the mounted reader and exact selected source text')
      await paint()
      await capture(`${width}-${theme}-original-permission-fullscreen`, width)
      const confirmation = query('[data-goal-time-event="Goal confirmed"]')
      const hover = await evaluate(`(() => {
        const rect = ${confirmation}.getBoundingClientRect()
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      })()`)
      await debuggerSession.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...hover })
      const preview = `[...document.querySelectorAll('[role="tooltip"]')].find(node => node.textContent.includes('Goal confirmed'))`
      await waitFor(`Boolean(${preview} && getComputedStyle(${preview}).visibility === 'visible')`)
      assert.equal(await evaluate(`${preview}.closest('[data-overlay-modal-scope]') === ${query('.goal-timeline-fullscreen')}.closest('[data-overlay-modal-scope]')`), true,
        'The moved time point opens its preview within the original full-screen dialog scope')
      await debuggerSession.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 8, y: 8 })
      await waitFor(`!${preview}`)
      assert.deepEqual(await evaluate(retained), expected, 'Reading another point preview retains the selected text')
      await evaluate(`${query('[aria-label="Exit full screen"]')}.click()`)
      await waitFor(`Boolean(${query(original)} && !${query('.goal-timeline-fullscreen')})`)
      assert.deepEqual(await evaluate(retained), expected, 'Returning inline retains the mounted reader and exact selection')
      await evaluate('delete window.goalTimelineOriginalReading')
      await hitControl(detail + ' .goal-execution-time__detail-heading button')
      await waitFor(`document.activeElement === ${query(point)}`)
      assert.deepEqual(await evaluate('goalsSpace.facts()'), before)
      result.observations.push({ scene: 'linked-permission', width, theme, exactStart: true, originalRead: true, focusedOriginal: true, returnedFocus: true, retainedAcrossFullscreen: true, sameMountedSelection: true, previewFollowsModal: true })
    }
    return
  }
  if (process.env.AGENTMUX_GOAL_PARTICIPATION_CAPTURE === '1') {
    const goalRow = '[data-goal-time-row="goal-participation"]'
    const point = goalRow + ' [data-goal-time-event="Goal confirmed"]'
    const request = goalRow + ' [data-goal-time-event="Continuation requested"]'
    const ticket = '[data-goal-time-row="node:workspace"] [data-goal-time-event="Executor assigned"]'
    const review = '[data-goal-time-row="attempt:history"] [data-goal-time-event="Changes requested"]'
    const detail = '.goal-execution-time__detail'
    const detailOpen = detail + ' > button'
    const originalAssignment = '[data-goal-coordination="plan:original-assignment"] details'
    const originalRequest = '[data-goal-coordination="patrol:original-continue-request"] details'
    const reminder = '[data-goal-coordination="patrol:original-supervisor-reminder"]'
    const supervisorToggle = '[data-goal-supervisor-toggle]'
    const task = '[data-goal-time-row="start:authored-recovery-start"] [data-goal-time-event="Task requested"]'
    const originalTask = '[data-goal-work-operation="authored-recovery-start"]'
    const proposal = '[aria-label="Criteria and results"]'
    const reader = '.goal-plan__reading'
    for (const [width, theme] of [[1260, 'dark'], [620, 'light']]) {
      await size(width)
      await evaluate(`goalsPlan.seed(false, true, false, undefined, 85000, true); goalsVisual.appearance(${JSON.stringify(theme)})`)
      await waitFor(`Boolean(${query(point)} && ${query(request)} && ${query(ticket)} && ${query(review)} && ${query(task)})`)
      const before = await evaluate('goalsSpace.facts()')
      const scoped = await evaluate(`[...document.querySelectorAll('[data-goal-time-participant]')].map(point =>
        [point.closest('[data-goal-time-row]').dataset.goalTimeRow, point.dataset.goalTimeParticipant, point.dataset.goalTimeEvent])`)
      assert.deepEqual(scoped, [
        ['goal-participation', 'user', 'Goal confirmed'], ['goal-participation', 'device', 'Continuation requested'],
        ['node:workspace', 'user', 'Executor assigned'], ['attempt:history', 'user', 'Changes requested'],
        ['start:authored-recovery-start', 'user', 'Task requested'],
      ])
      const separateSupervisor = await evaluate(`getComputedStyle(${query(supervisorToggle)}).display !== 'none'`)
      if (separateSupervisor) await hitControl(supervisorToggle)
      await waitFor(`Boolean(${query(reminder)})`)
      assert.equal(await evaluate(`${query(reminder + ' .goal-supervisor-rail__author')}.textContent`), 'AgentMux')
      await evaluate(`${query(reminder)}.scrollIntoView({block:'center', behavior:'instant'})`)
      await hitControl(reminder + ' summary')
      await waitFor(`${query(reminder + ' details')}.open`)
      assert.match(await evaluate(`${query(reminder)}.innerText`), /Supervisor reminder prepared.*original-supervisor-reminder.*AgentMux/su)
      await evaluate(`${query(reminder)}.scrollIntoView({block:'center'})`)
      await paint()
      await capture(`${width}-${theme}-supervisor-reminder`, width)
      await hitControl(reminder + ' summary')
      if (separateSupervisor) await hitControl(supervisorToggle)
      await evaluate(`${query('[data-goal-execution-time]')}.scrollIntoView({block:'center'})`)
      await paint()
      await capture(`${width}-${theme}-participation-overview`, width)
      await evaluate(`${query(request)}.scrollIntoView({block:'center'})`)
      const mouse = await evaluate(`(() => { const rect = ${query(request)}.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } })()`)
      await debuggerSession.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...mouse })
      const tooltip = `[...document.querySelectorAll('[role="tooltip"]')].find(node => node.textContent.includes('Device workspace-console'))`
      await waitFor(`Boolean(${tooltip} && getComputedStyle(${tooltip}).visibility === 'visible')`)
      assert.match(await evaluate(`${tooltip}.textContent`), /Continuation requested.*Original request recorded/su)
      await capture(`${width}-${theme}-participation-preview`, width)
      await hitControl(request)
      await waitFor(`Boolean(${query(detailOpen)})`)
      assert.match(await evaluate(`${query(detail)}.innerText`), /Continuation requested.*Device workspace-console.*original-continue-request/su)
      await evaluate(`${query(detail)}.scrollIntoView({block:'center'})`)
      await paint()
      await capture(`${width}-${theme}-participation-request`, width)
      await hitControl(detailOpen)
      await waitFor(`document.activeElement === ${query(originalRequest + ' summary')}`)
      await hitControl(originalRequest + ' button')
      await waitFor(`document.activeElement === ${query(request)}`)
      await hitControl(point)
      await waitFor(`${query(detailOpen)}?.innerText === 'Open original proposal'`)
      await hitControl(detailOpen)
      await waitFor(`document.activeElement === ${query(proposal)} && Boolean(${query(proposal + ' [data-goal-alignment-revision]')})`)
      await hitControl(proposal + ' > button')
      await waitFor(`document.activeElement === ${query(point)}`)
      await hitControl(ticket)
      await waitFor(`Boolean(${query(detailOpen)})`)
      assert.match(await evaluate(`${query(detail)}.innerText`), /Executor assigned.*original-assignment.*plan-worker-session/su)
      await hitControl(detailOpen)
      await waitFor(`document.activeElement === ${query(originalAssignment + ' summary')}`)
      await evaluate(`${query(originalAssignment)}.scrollIntoView({block:'center'})`)
      await paint()
      await capture(`${width}-${theme}-participation-original-assignment`, width)
      await hitControl(originalAssignment + ' button')
      await waitFor(`document.activeElement === ${query(ticket)}`)
      await hitControl(review)
      await waitFor(`${query(detailOpen)}?.innerText === 'Open original review'`)
      await hitControl(detailOpen)
      const verdict = reader + ' [data-goal-delivery="attempt:history"] [data-goal-plan-verdict]'
      await waitFor(`${query(verdict)}?.textContent.includes('recovery-owner')`)
      await evaluate(`${query(reader + ' .goal-plan__reading-header')}.scrollIntoView({block:'nearest'})`)
      await paint()
      await capture(`${width}-${theme}-participation-original-review`, width)
      await hitControl(reader + ' .goal-plan__reading-header button')
      await waitFor(`document.activeElement === ${query(review)}`)
      await hitControl(task)
      await waitFor(`Boolean(${query(detailOpen)})`)
      assert.match(await evaluate(`${query(detail)}.innerText`), /Task requested.*User recovery-owner.*authored-recovery-start/su)
      const requestedAt = await evaluate(`${query(detail + ' time')}.dateTime`)
      await evaluate(`${query(detail)}.scrollIntoView({block:'center'})`)
      await paint()
      await capture(`${width}-${theme}-start-participation-event`, width)
      await hitControl(detailOpen)
      await waitFor(`document.activeElement === ${query(originalTask)}`)
      await hitControl(originalTask + ' .goal-request-reader > summary')
      await waitFor(`${query(originalTask)}.innerText.includes('unsent drafts are still available')`)
      const executionDetails = `[...(${query(originalTask)}.querySelectorAll('button'))].find(button => button.textContent === 'Execution details')`
      await click(executionDetails)
      await waitFor(`Boolean(${query(originalTask + ' time')})`)
      assert.match(await evaluate(`${query(originalTask)}.innerText`), /User recovery-owner.*authored-recovery-start/su)
      assert.equal(await evaluate(`${query(originalTask + ' time')}.dateTime`), requestedAt)
      await evaluate(`${query(originalTask + ' time')}.scrollIntoView({block:'center'})`)
      await paint()
      await capture(`${width}-${theme}-start-participation-original`, width)
      assert.deepEqual(await evaluate('goalsSpace.facts()'), before, 'Reading keeps the same Goal, plan, draft and Runs')
      result.observations.push({ scene: 'goal-participation', width, theme, scoped, exactOriginalsOpened: true, exactPointReturned: true })
    }
    return
  }
  if (process.env.AGENTMUX_GOAL_TICKET_DISCOVERY_CAPTURE === '1') {
    const region = query('[aria-label="Active tickets"]')
    const detail = query('[data-ticket-detail]')
    for (const [width, theme] of [[1260, 'dark'], [620, 'light']]) {
      await size(width)
      const motion = theme === 'light' ? 'reduce' : 'no-preference'
      await debuggerSession.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: motion }] })
      // Freeze only the product's own browser effects; capture uses the same mounted reader.
      async function clickWithMotion(selector, frame, expected) {
        await evaluate(`(() => {
          const effects = new Set()
          const hold = event => {
            if (!event.target.closest('.goals-ticket-row, .goals-ticket-detail, .goals-ticket-bar__toggle')) return
            for (const effect of event.target.getAnimations()) {
              if (effects.has(effect) || !${JSON.stringify(expected)}.includes(effect.animationName || effect.transitionProperty)) continue
              effects.add(effect)
              effect.pause()
              effect.currentTime = effect.effect.getTiming().duration / 4
            }
          }
          const events = ['animationstart', 'transitionstart']
          events.forEach(name => document.addEventListener(name, hold, true))
          window.ticketProbe = { effects, release() {
            events.forEach(name => document.removeEventListener(name, hold, true))
            return Promise.all([...effects].map(effect => { effect.play(); return effect.finished }))
          } }
        })()`)
        await click(query(selector))
        if (motion === 'reduce') {
          assert.equal(await evaluate('window.ticketProbe.effects.size'), 0)
        } else {
          await waitFor(`window.ticketProbe.effects.size >= ${expected.length}`)
          const sample = await evaluate(`[...window.ticketProbe.effects].map(effect => ({
            name: effect.animationName || effect.transitionProperty, progress: effect.effect.getComputedTiming().progress,
            duration: effect.effect.getTiming().duration, opacity: getComputedStyle(effect.effect.target).opacity,
            transform: getComputedStyle(effect.effect.target).transform, dash: getComputedStyle(effect.effect.target).strokeDasharray
          }))`)
          assert.ok(expected.every(name => sample.some(entry => entry.name === name && entry.progress > 0 && entry.progress < 1)), JSON.stringify(sample))
          await capture(`${width}-${theme}-${frame}-midpoint`, width)
          result.observations.push({ frame, sample })
        }
        await evaluate('window.ticketProbe.release().then(() => true)')
      }
      await evaluate(`goalsVisual.seedMaturity(); goalsVisual.appearance(${JSON.stringify(theme)})`)
      await waitFor(`Boolean(${query('[data-goal-summary-stage="you"]')})`)
      await capture(`${width}-${theme}-goals-overview`, width)
      await click(query('[data-goal-summary-stage="you"]'))
      await waitFor(`Boolean(${query('[data-goal-group="you"] [data-goal-next-entry]')})`)
      assert.deepEqual(await evaluate('Array.from(document.querySelectorAll("[data-goal-summary-stage]"), item => item.dataset.goalSummaryStage)'), ['you'])
      await capture(`${width}-${theme}-needs-you`, width)
      await evaluate(`goalsPlan.activeTickets(false, true); goalsVisual.appearance(${JSON.stringify(theme)})`)
      await waitFor(`Boolean(${query('[data-surface-mode="tickets"]')})`)
      await click(query('[data-surface-mode="tickets"]'))
      await waitFor(`${region}?.querySelectorAll('[data-active-ticket]').length === 6 && ${region}.innerText.includes('The saved connection is unavailable')`)
      await paint()
      await capture(`${width}-${theme}-ticket-discovery-partial`, width)
      await click(query('[aria-label="Refresh tickets from Studio"]'))
      await waitFor(`${query('[data-ticket-source="studio"]')}.hidden`)
      assert.equal(await evaluate('document.querySelector(".goals-ticket-bar").scrollWidth <= document.querySelector(".goals-ticket-bar").clientWidth'), true)
      assert.equal(await evaluate('document.querySelectorAll("[data-ticket-stage=you]").length'), 1)
      assert.match(await evaluate(`document.querySelector('[data-ticket-result="coverage"][data-ticket-stage="results"]')?.innerText`), /Check coverage/)
      await capture(`${width}-${theme}-ticket-discovery-healthy`, width)
      await clickWithMotion('.goals-ticket-bar__toggle', 'ticket-sources', ['transform'])
      await waitFor(`${query('[data-ticket-source="studio"]')}.innerText.includes('0 tickets')`)
      await capture(`${width}-${theme}-ticket-sources`, width)
      assert.ok(await evaluate(`Boolean(${query('[data-goal-plan-ring="2/5"]')})`))
      await clickWithMotion('[aria-label="Refresh tickets from This device"]', 'ticket-progress', ['stroke-dasharray'])
      await waitFor(`Boolean(${query('[data-goal-plan-ring="3/5"]')})`)
      await capture(`${width}-${theme}-ticket-progress`, width)
      await click(query('.goals-ticket-bar__toggle'))
      await click(query('[aria-label="Filter ticket project"]'))
      await waitFor('document.querySelectorAll(".selection-field__menu [role=option]").length === 3')
      await capture(`${width}-${theme}-ticket-projects`, width)
      await click(`[...document.querySelectorAll('.selection-field__menu [role=option]')].find(option => option.innerText.includes('Build Mac'))`)
      await waitFor(`!${query('[data-ticket-host="local"]')}`)
      await clickWithMotion('[data-ticket-result="release"]', 'goal-delivery', ['goal-ticket-open', 'transform'])
      await waitFor(`${detail}?.innerText.includes('draft-restore.log:18')`)
      assert.equal(await evaluate(`getComputedStyle(${detail}).animationName`), motion === 'reduce' ? 'none' : 'goal-ticket-open')
      await paint()
      await capture(`${width}-${theme}-goal-delivery`, width)
      await clickWithMotion('[data-ticket-host="build"][data-active-ticket]', 'ticket-delivery', ['goal-ticket-open', 'transform'])
      await waitFor(`${detail}?.innerText.includes('pnpm test -- workspace-recovery')`)
      assert.match(await evaluate(`${detail}.innerText`), /build-agent · Build Mac/)
      await evaluate(`${detail}.scrollIntoView({block:'nearest'})`)
      await capture(`${width}-${theme}-ticket-delivery`, width)
      await click(query('[data-ticket-detail] .goals-ticket-address summary'))
      await waitFor(`${detail}?.innerText.includes('preview-release-store')`)
      await evaluate(`${detail}.scrollIntoView({block:'nearest'})`)
      await paint()
      assert.equal(await evaluate(`${region}.scrollWidth <= ${region}.clientWidth && ${detail}.scrollWidth <= ${detail}.clientWidth`), true)
      await capture(`${width}-${theme}-ticket-discovery-plan`, width)
      result.observations.push({ width, theme, motion, independentRetry: true, originalPlan: true, exactResult: true, projectScoped: true })
    }
    return
  }
  if (process.env.AGENTMUX_GOAL_WORKFLOW_REVIEW_CAPTURE === '1') {
    const attempt = query('[data-goal-delivery="attempt:outline"]')
    const view = query('[data-goal-review-delivery="outline"]')
    for (const [width, theme] of [[1260, 'dark'], [620, 'light']]) for (const state of ['prepared', 'confirmed', 'configuration-unavailable', 'reviewer-incomplete', 'reviewer-is-worker']) {
      await size(width)
      await evaluate(`goalsPlan.seed(false,true,false,${JSON.stringify(state)}); goalsVisual.appearance(${JSON.stringify(theme)})`)
      await waitFor(`Boolean(${view})`)
      await click(view)
      await waitFor(`Boolean(${attempt}?.querySelector('[data-goal-workflow-review]'))`)
      await evaluate(`${attempt}.querySelector('[data-goal-workflow-review]').scrollIntoView({block: 'center', behavior: 'instant'})`)
      await paint()
      const read = await evaluate(`(() => {
        const attempt = ${attempt}, notice = attempt.querySelector('[data-goal-workflow-review]'), manualReview = attempt.querySelector('.goal-delivery__form > summary')
        const visible = element => {
          const rect = element.getBoundingClientRect()
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
          return rect.top >= 80 && rect.bottom <= innerHeight - 24 && element.contains(hit)
        }
        return { status: notice.textContent, width: attempt.clientWidth, overflow: attempt.scrollWidth - attempt.clientWidth,
          visible: visible(notice), manualReview: manualReview.textContent === 'Record review' && visible(manualReview) }
      })()`)
      assert.ok(read.visible && read.manualReview && read.width > 0 && read.overflow <= 1, JSON.stringify(read))
      assert.match(read.status, {
        confirmed: /reviewer received the original delivery/,
        prepared: /Waiting for the original independent reviewer/,
        'configuration-unavailable': /Workflow settings were unavailable/,
        'reviewer-incomplete': /reviewer’s identity was incomplete/,
        'reviewer-is-worker': /reviewer submitted this report/
      }[state])
      await capture(`${width}-${theme}-workflow-review-${state}`, width)
      if (state === 'reviewer-is-worker') {
        await hitControl('[data-goal-workflow-review="reviewer-is-worker"] button')
        await waitFor(`Boolean(${query('[data-settings-field="goal-workflow-reviewer"]')})`)
      }
      result.observations.push({ width, theme, state, ...read })
    }
    return
  }
  async function hitControl(selector) {
    const target = query(selector)
    await evaluate(`${target}.scrollIntoView({block: 'nearest'})`)
    await paint()
    const hittable = await evaluate(`(() => { const element = ${target}, rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      return { hit: element.contains(hit), targetY: rect.y, hitClass: hit?.className, margin: getComputedStyle(element).scrollMarginTop } })()`)
    assert.equal(hittable.hit, true, selector + ' remains clickable below the sticky reading navigation ' + JSON.stringify(hittable))
    await click(target)
  }
  for (const scene of timelineOnly ? [] : ['inspection', 'parallel']) for (const [width, theme] of [[1600, 'dark'], [620, 'light']]) {
    await size(width)
    await evaluate(scene === 'inspection' ? 'goalsPlan.inspection()' : 'goalsPlan.seed(false, true)')
    await evaluate(`goalsVisual.appearance(${JSON.stringify(theme)})`)
    await waitFor(scene === 'inspection' ? `Boolean(${query('[data-goal-plan-origin]')})` : 'document.querySelectorAll("[data-goal-plan-node]").length === 7')
    await evaluate('document.querySelector(".goals-detail").scrollTop = 0')
    await paint()
    const before = await evaluate('goalsSpace.facts()')
    const first = await evaluate(`(() => {
      const detail = document.querySelector('.goals-detail'), graph = detail.querySelector('.goal-plan__canvas')
      const rail = detail.querySelector('.goals-detail__side'), graphBox = graph.getBoundingClientRect()
      return { theme: document.documentElement.dataset.appearance, width: detail.clientWidth,
        pageOverflow: detail.scrollWidth - detail.clientWidth, canvasTop: graphBox.top, canvasHeight: graphBox.height,
        firstNodeTop: graph.querySelector('[data-goal-plan-node]').getBoundingClientRect().top,
        endpoints: [...graph.querySelectorAll('[data-goal-plan-boundary]')].map(node => node.dataset.goalPlanBoundary),
        railVisible: rail.getBoundingClientRect().width > 0, timelineRows: detail.querySelectorAll('[data-goal-time-row]').length }
    })()`)
    assert.equal(first.theme, theme)
    assert.ok(first.pageOverflow <= 1 && first.firstNodeTop < 690 && first.canvasHeight > 80, JSON.stringify(first))
    assert.deepEqual(first.endpoints, ['start', 'finish'])
    assert.ok(first.timelineRows > 0)
    assert.equal(first.railVisible, width === 1600)
    await capture(`${width}-${theme}-${scene}`, width)
    if (scene === 'inspection') {
      assert.equal(await evaluate(`Boolean(${query('[data-goal-time-row="start:workspace-check"] [data-goal-time-event="Request saved"]')})`), true)
      assert.equal(await evaluate('document.querySelectorAll(".goal-execution-time__live, .goal-execution-time__planned").length'), 0)
      const target = '[data-goal-work-kind="patrol"][data-goal-work-operation="inspection:workspace/original"]'
      assert.equal(await evaluate(`${query('.goals-detail__stage .goals-detail__current-work')}.textContent`), 'View original inspection')
      await click(query('.goals-detail__stage .goals-detail__current-work'))
      assert.equal(await evaluate(`document.activeElement === ${query(target)}`), true, 'Read the exact retained patrol operation')
      if (width === 620) await click(query('[data-goal-supervisor-toggle]'))
    } else {
      const guide = '[data-goal-plan-node="guide"]'
      assert.equal(await evaluate(`${query(guide + ' [data-claim-open]')}.textContent`), 'Open to claim')
      await click(query('[aria-label="Goal actions"]'))
      await waitFor(`[...document.querySelectorAll('[role="menuitem"]')].some(item => item.textContent.trim() === 'Copy goal link')`)
      await keyEscape()
      await waitFor(`!document.querySelector('[role="menu"]')`)
      await click(query(guide + ' button'))
      const assignments = '[aria-label="Node assignment"]'
      assert.ok(await evaluate(`${query(assignments)}.innerText.includes('Close claims')`))
      assert.ok(await evaluate(`${query(assignments)}.innerText.includes('Assign')`))
      const scope = await evaluate(`(() => {
        const work = document.querySelector('[data-goal-work-area]'), report = [...work.querySelectorAll('[data-goal-work-kind="delegation"]')].find(element => element.getBoundingClientRect().height > 0)
        return { heading: work.querySelector('h2').textContent, operation: report.dataset.goalWorkOperation,
          node: report.querySelector('[data-goal-work-node]').dataset.goalWorkNode,
          selectedTitle: document.querySelector('.goal-plan__reading h3').textContent }
      })()`)
      assert.equal(scope.heading, 'Execution records')
      assert.equal(scope.selectedTitle, 'Write the recovery guide')
      assert.equal(scope.operation, 'attempt:' + scope.node)
      assert.notEqual(scope.node, 'guide', 'The visible original report belongs to its own recorded task')
      await evaluate(`${query(assignments)}.scrollIntoView({block: 'center'})`)
      await paint()
      await capture(`${width}-${theme}-open-node`, width)
      const index = '.goal-plan__assignments'
      assert.equal(await evaluate(`${query(index)}.hidden`), true)
      await hitControl('.goal-plan__assignment-toggle')
      assert.equal(await evaluate(`${query(index)}.hidden`), false)
      assert.equal(await evaluate(`${query(index)}.querySelectorAll('nav button').length`), 7)
      await hitControl(index + ' nav button')
      assert.ok(await evaluate(`Boolean(${query('.goal-plan__reading h3')})`))
    }
    if (width === 620) {
      await click(query('[data-goal-supervisor-toggle]'))
      assert.ok(await evaluate(`${query('.goals-detail__side')}.getBoundingClientRect().width > 0`))
      await capture(`${width}-${theme}-${scene}-supervisor`, width)
      await click(query('[data-goal-supervisor-toggle]'))
      assert.equal(await evaluate(`${query('.goals-detail')}.dataset.goalView`), 'work')
    }
    assert.deepEqual(await evaluate('goalsSpace.facts()'), before, 'Reading preserves the same goal, plan, draft and Runs')
    result.observations.push({ scene, width, theme, first })
  }
  for (const [width, theme] of [[1260, 'dark'], [620, 'light']]) {
    const scene = 'execution-timeline'
    await size(width)
    const duration = width === 1260 ? 85_000 : 12_000
    await evaluate(`goalsPlan.seed(false, true, false, undefined, ${duration})`)
    await evaluate(`goalsVisual.appearance(${JSON.stringify(theme)})`)
    const row = '[data-goal-time-row="attempt:drafts"]'
    const point = row + ' [data-goal-time-event="Report recorded"]'
    const observed = '[data-goal-time-row="attempt:workspace"]'
    const observedButton = observed + ' [data-goal-time-open]'
    const details = '.goal-execution-time__detail'
    const openEventRecord = details + ' > button'
    const bar = observed + ' [data-goal-observed-activity]'
    const reading = '.goal-plan__reading'
    const back = reading + ' .goal-plan__reading-header button'
    await waitFor(`Boolean(${query(point)} && ${query(bar)})`)
    const before = await evaluate('goalsSpace.facts()')
    const key = async (name, code, text) => {
      for (const type of ['keyDown', 'keyUp']) {
        await debuggerSession.sendCommand('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code,
          ...(text && type === 'keyDown' ? { text, unmodifiedText: text } : {}) })
      }
    }
    const enter = () => key('Enter', 13, '\r')
    const tab = () => key('Tab', 9)
    await evaluate(`${query('[data-goal-execution-time]')}.scrollIntoView({block:'center'})`)
    await paint()
    const focusSummary = observed + ' .goal-execution-time__activity-focus'
    const barEvidence = await evaluate(`(() => { const bar = ${query(bar)};
      const request = ${query(width === 1260 ? bar + ' .goal-execution-time__clip-copy' : observed + ' .goal-execution-time__short-request')};
      const recap = ${query(point + ' .goal-execution-time__recap')}, track = recap.closest('.goal-execution-time__track');
      const box = recap.closest('.goal-execution-time__milestone').getBoundingClientRect(), bounds = track.getBoundingClientRect();
      const plan = ${query('[data-goal-planned-period]')};
      const boxOfText = node => {
        const range = document.createRange()
        range.selectNodeContents(node)
        return range.getBoundingClientRect()
      }
      const caption = boxOfText(request), area = bar.getBoundingClientRect();
      const planCaption = boxOfText(plan.querySelector('.goal-execution-time__clip-copy'))
      const inset = parseFloat(getComputedStyle(bar).getPropertyValue('--clip-inset'))
      return { text: bar.textContent, title: bar.title, accessible: bar.getAttribute('aria-label'), planTitle: plan.title,
        planText: plan.textContent, planCopy: plan.querySelector('.goal-execution-time__clip-copy').textContent,
        planVisible: plan.querySelector('.goal-execution-time__clip-copy').clientWidth > 80,
        requestOutside: Boolean(bar.dataset.outside),
        request: request.textContent, requestVisible: request.clientWidth > 60 && request.clientHeight > 0,
        sameLine: Math.abs(caption.y + caption.height / 2 - area.y - area.height / 2) < 3,
        requestPadding: caption.left - (bar.dataset.outside ? area.right : area.left + inset),
        planPadding: planCaption.left - plan.getBoundingClientRect().left,
        barBorder: getComputedStyle(bar).borderTopStyle, planSide: getComputedStyle(plan).borderLeftStyle,
        recap: recap.textContent, recapFits: box.width > 60 && box.left >= bounds.left - 1 && box.right <= bounds.right + 1 &&
          box.bottom <= bounds.bottom + 1 && [...track.querySelectorAll('[data-goal-time-event]')].every(point => {
            const rect = point.getBoundingClientRect()
            return rect.right <= box.left + 1 || rect.left >= box.right - 1
          }),
        fraction: bar.getBoundingClientRect().width / bar.parentElement.getBoundingClientRect().width,
        fill: getComputedStyle(bar).backgroundColor, planStyle: getComputedStyle(${query('[data-goal-planned-period]')}).borderTopStyle } })()`)
    const durationText = width === 1260 ? '1m25s' : '12.0s'
    assert.equal(barEvidence.text, barEvidence.request)
    assert.ok(barEvidence.title.includes('Observed activity · ' + durationText))
    assert.equal(barEvidence.accessible, barEvidence.title)
    assert.equal(barEvidence.planText, barEvidence.planCopy)
    assert.ok(barEvidence.planText.trim() && barEvidence.planTitle.includes(barEvidence.planText))
    assert.equal(barEvidence.planVisible, true)
    assert.equal(barEvidence.requestOutside, width === 620)
    assert.equal(barEvidence.request, 'Restore tabs, splits and the original selection.')
    assert.equal(barEvidence.requestVisible, true, JSON.stringify(barEvidence))
    assert.equal(barEvidence.sameLine, true, JSON.stringify(barEvidence))
    for (const padding of [barEvidence.requestPadding, barEvidence.planPadding]) {
      assert.ok(padding >= 0 && padding <= 8, JSON.stringify(barEvidence))
    }
    assert.equal(barEvidence.barBorder, 'none')
    assert.equal(barEvidence.planSide, 'none')
    assert.match(barEvidence.recap, /^The original identities/u)
    assert.equal(barEvidence.recapFits, true, JSON.stringify(barEvidence))
    assert.ok(Math.abs(barEvidence.fraction - duration / 180_000) < 0.001, JSON.stringify(barEvidence))
    assert.equal(barEvidence.planStyle, 'dashed')
    assert.notEqual(barEvidence.fill, 'rgba(0, 0, 0, 0)')
    const hover = async selector => {
      const mouse = await evaluate(`(() => { const rect = ${query(selector)}.getBoundingClientRect();
        return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2} })()`)
      await debuggerSession.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...mouse })
      await waitFor(`${query(selector)}.matches(':hover')`)
    }
    await debuggerSession.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 12, y: 54 })
    await waitFor(`!${query(observed)}.matches(':hover')`)
    const normal = await evaluate(`getComputedStyle(${query(observed)}).backgroundColor`)
    await hover(observed + ' strong')
    await paint()
    assert.equal(await evaluate(`${query(observed + ' .goal-execution-time__task')}.title.includes(${query(bar)}.title)`), true)
    const hovered = await evaluate(`getComputedStyle(${query(observed)}).backgroundColor`)
    assert.notEqual(hovered, normal)
    // Keep the verified hover style while capturing the private compositor.
    await debuggerSession.sendCommand('DOM.enable')
    await debuggerSession.sendCommand('CSS.enable')
    const { root } = await debuggerSession.sendCommand('DOM.getDocument')
    const { nodeId } = await debuggerSession.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: observed })
    await debuggerSession.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] })
    try {
      assert.equal(await evaluate(`getComputedStyle(${query(observed)}).backgroundColor`), hovered)
      await capture(`${width}-${theme}-${scene}`, width)
    } finally {
      await debuggerSession.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] })
    }
    await hitControl(bar)
    await waitFor(`${query(reading + ' h3')}?.textContent === 'Restore the whole workspace'`)
    assert.equal(await evaluate(`${query(observedButton)}.getAttribute('aria-pressed')`), 'true')
    await hitControl(back)
    assert.equal(await evaluate(`document.activeElement === ${query(observedButton)}`), true)
    await enter()
    await waitFor(`${query(reading + ' h3')}?.textContent === 'Restore the whole workspace'`)
    await tab()
    assert.equal(await evaluate(`document.activeElement === ${query(back)}`), true)
    await enter()
    await waitFor(`document.activeElement === ${query(observedButton)} && ${query(observedButton)}.matches(':focus-visible')`)
    await paint()
    assert.equal(await evaluate(`Boolean(${query(focusSummary)}.getClientRects().length) && ${query(focusSummary)}.textContent`), durationText + ' observed')
    if (width === 620) await capture(`${width}-${theme}-${scene}-short-focus`, width)
    const preview = '[role="tooltip"]'
    // Several reports have the same note. Moving the track can briefly leave
    // the previous tooltip mounted, so wait for the event under the pointer.
    const hoverPreview = `[...document.querySelectorAll(${JSON.stringify(preview)})].find(element =>
      element.textContent.includes('Worker report saved') &&
      Date.parse(element.querySelector('.goal-time-reading time')?.dateTime) === Number(${query(point)}.dataset.timelineAt))`
    await evaluate(`${query(point)}.scrollIntoView({block: 'center'})`)
    await paint()
    await hover(point)
    await waitFor(`Boolean(${hoverPreview}?.getBoundingClientRect().width && getComputedStyle(${hoverPreview}).visibility === 'visible')`)
    assert.match(await evaluate(`${hoverPreview}.textContent`), /Report recorded.*plan-worker-session.*Worker report saved/su)
    const context = await readReportPreview(hoverPreview, 'Keep every unsent draft')
    assert.equal(Date.parse(context.time), Number(await evaluate(`${query(point)}.dataset.timelineAt`)))
    await capture(`${width}-${theme}-${scene}-event-preview`, width, { direct: true })
    await hitControl(point)
    await waitFor(`document.activeElement === ${query(details + ' h4')} && Boolean(${query(openEventRecord)})`)
    assert.match(await evaluate(`${query(details)}.innerText`), /Report recorded.*reply:drafts.*The original identities/su)
    await evaluate(`${query(details)}.scrollIntoView({block:'center'})`)
    await paint()
    await capture(`${width}-${theme}-${scene}-event-detail`, width)
    await keyEscape()
    await waitFor(`!${query(details)} && document.activeElement === ${query(point)}`)
    await enter()
    await waitFor(`document.activeElement === ${query(details + ' h4')}`)
    await hitControl(openEventRecord)
    await waitFor(`Boolean(${query(reading + ' [data-goal-delivery="attempt:drafts"]')})`)
    assert.equal(await evaluate(`${query(row + ' [data-goal-time-open]')}.getAttribute('aria-pressed')`), 'true')
    await capture(`${width}-${theme}-${scene}-attempt`, width)
    await hitControl(back)
    await waitFor(`document.activeElement === ${query(point)}`)
    const group = '[data-goal-time-row="attempt:history"] [data-goal-time-group]'
    const menu = '.goal-execution-time__menu'
    const unknown = menu + ' [data-goal-time-event="Original dispatch linked"]'
    const keyboardPoint = menu + ' [data-goal-time-event="Report recorded"]'
    await evaluate(`${query(group)}.scrollIntoView({block:'center'})`)
    await paint()
    await hover(group)
    await waitFor(`Boolean(${query(unknown)}?.getBoundingClientRect().width)`)
    await paint()
    const overlap = await evaluate(`(() => {
      const a = ${query(unknown)}, b = ${query(keyboardPoint)}
      const first = a.getBoundingClientRect(), second = b.getBoundingClientRect()
      return { sameTime: a.querySelector('time').dateTime === b.querySelector('time').dateTime,
        firstBottom: first.bottom, secondTop: second.top, firstHeight: first.height, secondHeight: second.height }
    })()`)
    assert.equal(overlap.sameTime, true)
    assert.ok(overlap.firstBottom <= overlap.secondTop && Math.min(overlap.firstHeight, overlap.secondHeight) >= 24,
      'Each original event has its own menu target')
    assert.match(await evaluate(`${query(menu + ' .goal-time-menu-heading')}.textContent`), /Preserve terminal reading.*Atlas/u)
    assert.equal(await evaluate(`(() => {
      const copy = ${query(keyboardPoint)}.querySelector('small')
      return copy.innerText.endsWith('during live output.') && copy.scrollWidth <= copy.clientWidth + 1 && copy.scrollHeight <= copy.clientHeight + 1
    })()`), true, 'The grouped report shows the complete short note')
    await capture(`${width}-${theme}-${scene}-group-preview`, width, { direct: true })
    await debuggerSession.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
    await waitFor(`!${query(menu)}`)
    async function touch(selector) {
      const target = await evaluate(`(() => { const box = ${query(selector)}.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 } })()`)
      await debuggerSession.sendCommand('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [target]})
      await debuggerSession.sendCommand('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []})
    }
    await touch(group)
    await waitFor(`Boolean(${query(unknown)})`)
    await paint()
    await touch(unknown)
    await waitFor(`${query(details)}?.innerText.includes('Unknown author')`)
    await keyEscape()
    await waitFor(`document.activeElement === ${query(group)}`)
    await key('ArrowDown', 40)
    await waitFor(`Boolean(${query(unknown)})`)
    await key('End', 35)
    await waitFor(`document.activeElement === ${query(keyboardPoint)}`)
    await paint()
    await capture(`${width}-${theme}-${scene}-event-focus`, width)
    await enter()
    await waitFor(`${query(details)}?.innerText.includes('reply:history') && document.activeElement === ${query(details + ' h4')}`)
    await keyEscape()
    await waitFor(`document.activeElement === ${query(group)}`)
    assert.deepEqual(await evaluate('goalsSpace.facts()'), before)
    result.observations.push({ scene, width, theme, dispatch: 'attempt:workspace', report: 'attempt:drafts', normal, hovered, barEvidence,
      hoverCapturedWithPseudoState: true, eventPreview: true, context, exactEventReturn: true, keyboardOpened: true, touchOpened: true, overlap })
  }
  if (timelineOnly) return
  for (const [width, theme] of [[1600, 'dark'], [620, 'light']]) {
    await size(width)
    await evaluate('goalsPlan.seed(false, true, true)')
    await evaluate(`goalsVisual.appearance(${JSON.stringify(theme)})`)
    const avatar = query('[data-goal-confirm-agent]')
    const criteria = query('[aria-label="Review goal criteria before confirming"]')
    await waitFor(`Boolean(${avatar})`)
    await hitControl('[data-goal-plan-node="guide"] .goal-plan-node__head')
    await waitFor(`Boolean(${criteria})`)
    assert.equal(await evaluate(`${query('[data-goal-finite-start]')}.closest('details').open`), false)
    await capture(`${width}-${theme}-criteria-from-ticket`, width)
    await click(criteria)
    await waitFor(`document.activeElement === ${query('[aria-label="Criteria and results"]')}`)
    await evaluate(`${avatar}.closest('button').scrollIntoView({block:'center'})`)
    await paint()
    await capture(`${width}-${theme}-confirm-and-continue`, width)
    const point = await evaluate(`(() => {const r = ${avatar}.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}})()`)
    await debuggerSession.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
    await waitFor(`[...document.querySelectorAll('[role="tooltip"]')].some(element => element.textContent.includes('Supervisor') && element.textContent.includes('Mira') && element.textContent.includes('Idle'))`)
    await capture(`${width}-${theme}-confirm-agent-hover`, width)
  }
  for (const [width, theme] of [[1260, 'dark'], [620, 'light']]) {
    await size(width)
    await evaluate('goalsPlan.activeTickets()')
    await evaluate(`goalsVisual.appearance(${JSON.stringify(theme)})`)
    await click(query('[data-surface-mode="tickets"]'))
    await waitFor('document.querySelectorAll("[data-active-ticket]").length === 5')
    assert.equal(await evaluate(`${query('[data-surface-mode="tickets"]')}.scrollWidth <= ${query('[data-surface-mode="tickets"]')}.clientWidth`), true)
    assert.equal(await evaluate(`${query('[aria-label="Active tickets"]')}.scrollWidth <= ${query('[aria-label="Active tickets"]')}.clientWidth`), true)
    await capture(`${width}-${theme}-active-tickets`, width)
  }
  await evaluate('goalsVisual.seed("one")')
  await evaluate('goalsPlan.activeTickets(true);goalsVisual.appearance("light")')
  await waitFor(`Boolean(${query('[data-surface-mode="tickets"]')})`)
  await click(query('[data-surface-mode="tickets"]'))
  await waitFor(`document.body.innerText.includes('Active tickets are unavailable')`)
  await capture('620-light-active-tickets-unavailable', 620)

}
