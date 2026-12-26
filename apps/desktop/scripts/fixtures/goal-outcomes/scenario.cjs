const assert = require('node:assert/strict')
module.exports = async ({ win, read, settle, until, frame, result, press }) => {
  await until(() => document.querySelector('[data-goal-detail-id^="read-outcome"]'))
  const scenes = [
    [1240, 'dark', 'handoff', true], [410, 'light', 'handoff', false],
    [1060, 'light', 'review', false], [410, 'dark', 'review', true], [410, 'dark', 'accepted', true], [960, 'light', 'busy', false],
    [410, 'dark', 'renew', true]
  ]
  for (const [width, theme, mode, chinese] of scenes) {
    win.setContentSize(width, 820)
    await win.webContents.executeJavaScript(`window.referenceSurfaceFixture.scene('${mode}', '${theme}', ${chinese})`)
    await settle()
    await new Promise(done => setTimeout(done, 320))
    await settle()
    const measurements = await read(() => {
      const detail = document.querySelector('.goals-detail')
      const button = detail.querySelector('[data-goal-closeout-handoff] button, [data-goal-open-report]')
      if (!button) return { text: detail.textContent.slice(0, 256) }
      const box = button.getBoundingClientRect()
      const artwork = detail.querySelector('.goal-review__art')?.getBoundingClientRect()
      const report = detail.querySelector('.goal-review--report')
      const brief = detail.querySelector('.goals-detail__brief')
      const actions = [...detail.querySelectorAll('[data-goal-accept], [data-goal-finish]')].map(item => {
        const bounds = item.getBoundingClientRect()
        return { label: item.textContent, secondary: !item.classList.contains('primary-button'),
          hit: item.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)) }
      })
      return { ...(report && artwork ? {
        reviewPrimary: detail.querySelectorAll('.primary-button').length === 1 && button.matches('.primary-button'),
        actions,
        artVisible: artwork.left >= 0 && artwork.right <= innerWidth && artwork.width > 0,
        reportFirst: report.getBoundingClientRect().top < brief.getBoundingClientRect().top,
        summaries: detail.querySelectorAll('.goal-outcome__excerpt, [data-goal-result-summary]').length
      } : {}), overflow: detail.scrollWidth - detail.clientWidth, hit: button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
        state: detail.querySelector('[data-recipient-state]')?.dataset.recipientState, button: button.textContent }
    })
    const interfaceText = await read(() => {
      const detail = document.querySelector('.goals-detail')
      return { visible: detail.innerText, names: [...detail.querySelectorAll('[aria-label], [title]')].map(el => [el.getAttribute('aria-label'), el.getAttribute('title')].filter(Boolean).join(' ')) }
    })
    result.operations.push({ width, theme, mode, chinese, measurements, interfaceText })
    await frame(`${mode}-${width}-${theme}.png`)
    assert.equal(measurements.hit, true, JSON.stringify(measurements))
    assert.equal(measurements.overflow, 0)
    if (chinese) {
      assert.ok(interfaceText.names.includes('返回目标列表'))
      assert.ok(interfaceText.names.includes('编辑目标说明'))
      assert.ok(interfaceText.visible.includes('执行计划与时间线'))
      assert.ok(interfaceText.visible.includes('历史记录'))
      if (mode === 'renew') {
        assert.equal(measurements.button, '发起新交接')
        assert.ok(interfaceText.visible.includes('旧请求已保留'))
        assert.ok(!interfaceText.visible.includes('核对并继续交接'))
      }
      if (mode === 'handoff') {
        for (const label of ['核对并继续交接', '查看完整说明', '发起目标讨论', '持续推进设置', '团队与关系', '属性']) assert.ok(interfaceText.visible.includes(label), label)
      }
      if (mode === 'review') {
        assert.equal(measurements.button, '审阅报告和证据')
        assert.deepEqual(measurements.actions.map(item => item.label), ['验收并保持开放', '验收并结束'])
        for (const label of ['需要你审阅成果', '复制', '请求核验', '验收标准与证据']) assert.ok(interfaceText.visible.includes(label), label)
      }
    } else if (mode === 'review') {
      assert.equal(measurements.button, 'Review results')
      assert.deepEqual(measurements.actions.map(item => item.label), ['Accept and keep open', 'Accept and finish'])
    }
    if (mode === 'accepted' || mode === 'review') {
      assert.equal(measurements.artVisible, true)
      assert.equal(measurements.reportFirst, true)
      assert.equal(measurements.summaries, 1)
    }
    if (mode === 'handoff') {
      assert.equal(measurements.state, 'exited')
      await read(() => document.querySelector('[data-goal-open-brief]').focus())
      await press('Enter')
      await until(() => document.querySelector('.goals-intent__reading:not(.goals-intent__reading--clamped)'))
      await read(() => document.querySelector('.goal-plan-disclosure summary').focus())
      await press('Enter')
      await until(() => document.querySelector('.goal-plan-disclosure[open] .goal-plan'))
      await read(() => document.querySelector('.goal-plan-disclosure').scrollIntoView({block: 'center'}))
      await frame(`plan-${width}.png`)
      if (chinese) {
        await read(() => document.querySelector('.goals-detail__properties summary').click())
        await until(() => document.querySelector('.goals-detail__properties[open] .goals-common-properties'))
        await read(() => document.querySelector('.goals-properties summary').click())
        await until(() => document.querySelector('.goals-properties[open] [aria-label="目标标签"]'))
        await settle()
        await until(() => {
          const section = document.querySelector('.goals-detail__properties')
          return getComputedStyle(section, '::details-content').opacity === '1' &&
            !section.getAnimations({ subtree: true }).some(animation => animation.playState === 'running' && animation.effect?.getTiming().iterations !== Infinity)
        })
        await read(() => document.querySelector('.goals-properties [aria-label="目标标签"]').scrollIntoView({ block: 'center', behavior: 'instant' }))
        await settle()
        const properties = await read(() => {
          const tag = document.querySelector('.goals-properties [aria-label="目标标签"]')
          const box = tag.getBoundingClientRect()
          return { text: document.querySelector('.goals-detail__properties').innerText,
            hit: tag.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) }
        })
        result.operations.push({ width, properties })
        await frame('properties-1240.png')
        assert.ok(properties.hit)
        assert.ok(properties.text.includes('上级目标'))
      }
      if (width === 410) {
        await read(() => { const detail = document.querySelector('.goals-detail'); detail.scrollTop = detail.scrollHeight })
        await settle()
        const targets = await read(() => ['.goal-separate-check summary', '.goal-history summary'].map(selector => {
          const item = document.querySelector(selector), box = item.getBoundingClientRect()
          return { selector, hit: item.contains(document.elementFromPoint(box.x + 10, box.y + box.height / 2)), bottom: box.bottom }
        }))
        result.operations.push({ width, targets })
        await frame('bottom-410.png')
        assert.ok(targets.every(item => item.hit && item.bottom < 780), JSON.stringify(targets))
      }
    } else if (mode === 'review') {
      assert.ok(measurements.reviewPrimary)
      assert.equal(measurements.actions.length, 2)
      assert.ok(measurements.actions.every(item => item.secondary && item.hit))
      await read(() => document.querySelector('[data-goal-open-report]').focus())
      await press('Enter')
      await until(() => document.querySelector('[data-goal-result-state="reported"] .goal-review__disclosure[open]'))
      assert.ok(await read(() => !!document.querySelector('[data-goal-result-state="reported"] [data-goal-open-report].primary-button')))
      if (chinese) assert.equal(await read(() => document.querySelector('.goal-review__evidence summary').textContent), '1 条证据引用')
      await frame(`evidence-${width}-${theme}.png`)
    } else if (mode === 'busy') assert.equal(measurements.state, 'busy')
  }
}
