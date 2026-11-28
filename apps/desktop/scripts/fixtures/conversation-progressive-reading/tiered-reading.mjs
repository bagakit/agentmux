import { tierGapOriginal, tierGapRecord, tierGapScene, tierOriginal, tierScenes, tierTool } from './scene.mjs'

export { tierScenes, tierGapScene }

/** Keep the fixture record within the Store mutation bound and exercise the public outline budget. */
export function tierReadingInput(input, scene) {
  return scene === tierGapScene && input.processDetails === 'outline' ? { ...input, maxBytes: 64 * 1024 } : input
}

/** Sample result shape and serialized weight without retaining full tool output in proof artifacts. */
export function tierReadingReceipt(input, page, started) {
  const responseMs = performance.now() - started
  const wire = JSON.stringify(page)
  return {
    mode: input.processDetails, cursor: input.cursor, anchor: page.window.anchor?.record.source.recordId,
    responseMs, windowId: page.window.id, groupPage: page.window.group, older: page.window.navigation.older,
    bytes: new TextEncoder().encode(wire).byteLength,
    groups: page.items.flatMap(entry => entry.kind === 'group' ? [entry.group] : []),
    hasTool: wire.includes(tierTool), hasOriginal: wire.includes(tierOriginal),
    ...(input.processDetails === 'outline' ? {
      gap: page.coverage.flatMap(source => source.gaps).find(gap => gap.record?.source.recordId === tierGapRecord),
      hasGapBody: wire.includes(tierGapOriginal),
    } : {})
  }
}

export async function exerciseProcessGap({ read, ready, click, shot, scene, feed, reads }) {
  const check = (value, description) => { if (!value) throw Error(description) }
  const query = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const coverage = feed + ' [data-conversation-coverage]'
  const gapRow = coverage + ' [data-conversation-gap="AGENT_SESSION_HISTORY_BUDGET"]'
  const original = gapRow + ' button[aria-haspopup="dialog"]'
  const answer = query(feed + ' [data-native-record-id=' + JSON.stringify(scene + '-answer') + ']')
  await ready(answer + '?.textContent.includes("原结论先显示")', 'The independent answer is readable')
  await read('window.originalTierAnswer = ' + answer)
  const parent = await ready(`(${reads}).find(event => event.tier?.gap)?.tier`, 'The private SQLite source issues the exact gap')
  check(parent.gap.continuation && !parent.hasGapBody, 'The outline keeps the gap capability without loading the payload')
  await click(coverage + ' > summary')
  check(!(await read(`${query(coverage)}.textContent.includes(${JSON.stringify(parent.gap.continuation)})`)), 'The opaque cursor is for the reader')
  await shot('current')
  await click(original)
  const dialog = query('.conversation-detail-popover[aria-label="原文"]')
  const child = await ready(`(${reads}).find(event => event.tier?.cursor === ${JSON.stringify(parent.gap.continuation)})?.tier`, 'The exact original cursor reaches the public Reader')
  check(child.windowId !== parent.windowId && child.anchor === tierGapRecord, 'The selected original opens a distinct versioned window')
  await ready(`${dialog}?.textContent.includes(${JSON.stringify(tierGapOriginal)})`, 'The original payload is readable in the popover')
  await shot('tier-original')
  await click('.conversation-detail-popover[aria-label="原文"] button[aria-label="关闭原文"]')
  await ready(`!${dialog}`, 'Closing the popover returns to the original read')
  check(await read(`window.originalTierAnswer === ${answer} && document.activeElement === ${query(original)}`), 'Closing preserves the answer node and returns focus')
  return { parent, child }
}

export async function exerciseTieredReading({ read, ready, click, shot, scene, feed, reads }) {
  const check = (condition, message) => { if (!condition) throw new Error(message) }
  const parent = await ready('(' + reads + ').find(event => event.tier?.mode === "outline" && event.tier.groups.some(group => group.count >= 8 && group.sources.includes("native")))?.tier', 'original folded native group')
  const group = parent.groups.reduce((largest, entry) => entry.count > largest.count ? entry : largest)
  const outer = '[data-conversation-process-group=' + JSON.stringify(group.id) + ']'
  const header = outer + ' .wf-head', step = outer + ' [data-deferred-process-id]'
  const query = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const count = selector => read('document.querySelectorAll(' + JSON.stringify(selector) + ').length')
  const receipt = (predicate, description) => ready('(' + reads + ').find(event => event.tier && (' + predicate + '))?.tier', description)
  const answer = query(feed + ' [data-native-record-id=' + JSON.stringify(scene + '-answer') + ']')
  await ready(answer + '?.textContent.includes("原结论先显示")', 'the original answer is readable')
  await read('window.originalTierAnswer = ' + answer)
  await ready(query(header) + '?.getAttribute("aria-expanded") === "false"')
  check(!(await count(feed + ' [data-deferred-process-id]')), 'A folded process outline never mounts step headers')
  check(!parent.hasTool && !parent.hasOriginal, 'The folded reading response contains no tool names or original payload')
  const foldedNodes = await count(feed + ' *')
  const foldedGroupNodes = await count(outer + ' *')
  const groupBytes = new TextEncoder().encode(JSON.stringify({ kind: 'group', group })).byteLength
  await shot('current')
  const beforeOpen = await read('performance.now()')
  await click(header)
  // An independent source can settle after the original group first appears.
  // The clicked current version must use a capability already issued by that same parent.
  const heads = await receipt(`event.tier.groupPage?.id === ${JSON.stringify(group.id)} &&
    event.tier.groupPage.revision === ${JSON.stringify(group.revision)} &&
    event.tier.groupPage.offset === 0 && (${reads}).some(parent =>
      parent.tier?.windowId === ${JSON.stringify(parent.windowId)} &&
      parent.tier.groups.some(issued => issued.id === event.tier.groupPage.id && issued.read === event.tier.cursor))`, 'the exact group page response')
  await ready(query(step) + '?.textContent.includes(' + JSON.stringify(tierTool) + ')')
  check(heads.windowId !== parent.windowId, 'Group disclosure opens an independent child reading view')
  const headsCount = await count(step)
  check(headsCount > 0 && headsCount <= 24 && heads.hasTool && !heads.hasOriginal, 'An explicit group disclosure yields at most 24 lightweight step headers')
  const firstHeadersMs = await read('performance.now()') - beforeOpen
  await shot('tier-heads')

  const beforeBody = await read('performance.now()')
  await click(step + ' > button')
  const original = await receipt('event.tier.anchor && event.tier.hasOriginal', 'the exact original step response')
  await ready(query(step + ' .wf-native-process__body') + '?.textContent.includes(' + JSON.stringify(tierOriginal) + ')')
  await ready(`(() => {
    const viewport = ${query(feed)}.getBoundingClientRect();
    const title = ${query(step + ' > button')}.getBoundingClientRect();
    const body = ${query(step + ' .wf-native-process__body')}.getBoundingClientRect();
    return title.top >= viewport.top - 2 && title.bottom <= viewport.bottom + 2 && body.top < viewport.bottom;
  })()`, 'the clicked step title and start of its original body are visible together')
  const selected = await read(query(step) + '.dataset.deferredProcessId')
  check(original.anchor === selected, 'The body was read at exactly the selected original identity')
  const firstBodyMs = await read('performance.now()') - beforeBody
  await shot('tier-original')
  let next = null
  if (scene === 'tier-large') {
    check(typeof heads.older === 'string', 'The large group exposes semantic pagination')
    const earlier = await ready(`(() => {
      const buttons = [...${query(outer)}.querySelectorAll('button')];
      const next = buttons.find(button => button.textContent === '读取更早步骤');
      if (!next) return null;
      next.dataset.tierEarlierProof = 'true';
      return '[data-tier-earlier-proof]';
    })()`)
    await read('window.originalTierStep = ' + query(step))
    await click(earlier)
    next = await receipt('event.tier.cursor === ' + JSON.stringify(heads.older), 'the next page from this exact child view')
    await ready('document.querySelectorAll(' + JSON.stringify(step) + ').length > ' + headsCount)
    check(next.windowId === heads.windowId && next.hasTool && !next.hasOriginal, 'Earlier pages retain the same header-only child view')
    check(await read('window.originalTierStep.isConnected'), 'Loading steps preserves the exact opened node')
  }
  check(await read('window.originalTierAnswer === ' + answer), 'Disclosing details retains the original answer node')
  return { parent, group, foldedNodes, foldedGroupNodes, groupBytes, headsCount, heads, original, next, firstHeadersMs, firstBodyMs }
}
