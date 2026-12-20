import type { AppScrollRequest } from '@agentmux/core/control'

/**
 * The isolated world observes the route again and performs one synchronous
 * local step. Only closed enums and the previously observed paint epoch are
 * interpolated. No selector, script, offset or document text crosses RPC.
 */
export function appScrollCode(input: AppScrollRequest, epoch: number): string {
  const expected = { surface: input.surface, viewport: input.viewport, direction: input.direction, epoch }
  return `(() => {
    const expected = ${JSON.stringify(expected)};
    const root = document.documentElement;
    root.dispatchEvent(new Event('agentmux-capture-observe'));
    const { capturePage, captureSettings, capturePagePending, captureSettingsPending } = root.dataset;
    if (capturePagePending !== undefined || captureSettingsPending !== undefined || captureSettings !== undefined) return null;
    const page = JSON.parse(capturePage ?? 'null');
    if (!page || page.epoch !== expected.epoch || page.surface !== expected.surface ||
        page.settings !== false || page.ready !== true) return null;
    const areas = [...document.querySelectorAll('[data-app-page-viewport]')].filter(element =>
      element.dataset.appPageViewport === expected.viewport &&
      !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
      element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
    if (areas.length !== 1) return null;
    const area = areas[0], rect = area.getBoundingClientRect();
    if (!area.isConnected || rect.width <= 0 || rect.height <= 0 || rect.left < 0 || rect.top < 0 ||
        rect.right > innerWidth + 1 || rect.bottom > innerHeight + 1 ||
        !['auto', 'scroll', 'overlay'].includes(getComputedStyle(area).overflowY)) return null;
    for (const x of [0.1, 0.5, 0.9]) for (const y of [0.1, 0.5, 0.9]) {
      const hit = document.elementFromPoint(rect.left + rect.width * x, rect.top + rect.height * y);
      if (!hit || !area.contains(hit)) return null;
    }
    const before = area.scrollTop, height = area.clientHeight, max = area.scrollHeight - height;
    if (!Number.isFinite(before) || !(height > 0) || !(max >= 0) || before < -1 || before > max + 1) return null;
    const next = expected.direction === 'up' ? Math.max(0, before - height) : Math.min(max, before + height);
    if (expected.direction === 'up' ? before <= 0.5 : before >= max - 0.5) return 'boundary';
    area.scrollTo({ top: next, behavior: 'instant' });
    const distance = (area.scrollTop - before) * (expected.direction === 'down' ? 1 : -1);
    return distance > 0 && distance <= height + 1 ? 'moved' : 'unconfirmed';
  })()`
}
