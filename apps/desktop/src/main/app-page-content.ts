import type { BrowserWindow } from 'electron'
import type { AppCaptureRect } from '@agentmux/core/control'

export type Page = { surface: string; epoch: number; settings: boolean; ready: boolean; contentId?: string }

// World 998 owns this expando on the exact mounted element. Replacing the
// document or remounting the content loses it, even when paint epochs repeat.
// Ordinary window and Region observations do not require a page registration.
const observe = `(bindContent) => {
  const root = document.documentElement;
  root.dispatchEvent(new Event('agentmux-capture-observe'));
  const { capturePage, captureSettings, capturePagePending, captureSettingsPending } = root.dataset;
  if (capturePagePending !== undefined || captureSettingsPending !== undefined) return { receipt: 'painting' };
  const page = JSON.parse(capturePage ?? 'null'), settings = JSON.parse(captureSettings ?? 'null');
  let content = null;
  if (bindContent && page?.ready === true && page.settings === false && captureSettings === undefined && !document.hidden) {
    const nodes = [...document.querySelectorAll('[data-app-page-content]')].filter(element =>
      element.closest('[data-desktop-surface]')?.dataset.desktopSurface === page.surface &&
      !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
      element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
    if (nodes.length === 1) {
      content = nodes[0];
      page.contentId = content.agentmuxPageContentId ??= crypto.randomUUID();
    }
  }
  return { receipt: [page, settings], content };
}`

export const presentationCode = (bindContent: boolean) => `(${observe})(${bindContent}).receipt`

export function currentPageCode({ surface, epoch, contentId }: Page): string {
  return `() => {
    if (visualViewport?.scale !== 1 || document.querySelector(':popover-open, :modal')) return null;
    const expected = ${JSON.stringify({ surface, epoch, contentId })};
    const { receipt, content } = (${observe})(true);
    const page = receipt[0];
    return content && expected.contentId && page.contentId === expected.contentId &&
      page.epoch === expected.epoch && page.surface === expected.surface ? content : null;
  }`
}

// Chromium's visibility observation includes occlusion by sibling DOM layers,
// even when they ignore pointer events. The bounded wait matches timeline-keyframe.
export async function measurePage(window: BrowserWindow, page: Page) {
  const code = `(async () => {
    const current = ${currentPageCode(page)};
    const node = current();
    if (!node) return null;
    const entry = await new Promise(resolve => {
      const done = value => { observer.disconnect(); clearTimeout(timer); resolve(value) };
      const observer = new IntersectionObserver(([entry]) => done(entry), { trackVisibility: true, delay: 100 });
      const timer = setTimeout(() => done(null), 500);
      observer.observe(node);
    });
    if (!entry?.isVisible || entry.intersectionRatio !== 1 || current() !== node) return null;
    const rect = node.getBoundingClientRect();
    const edges = ['left', 'top', 'right', 'bottom'];
    if (edges.some(edge => rect[edge] !== entry.boundingClientRect[edge])) return null;
    return edges.map(edge => rect[edge]);
  })()`
  const zoom = window.webContents.getZoomFactor()
  const edges: unknown = await window.webContents.executeJavaScriptInIsolatedWorld(998, [{ code }])
  if (!Array.isArray(edges) || edges.length !== 4 || !edges.every(Number.isFinite) ||
      !Number.isFinite(zoom) || zoom <= 0 || zoom !== window.webContents.getZoomFactor()) return null
  // CSS pixels to Electron DIPs. Never round a fractional border out into
  // unrelated chrome. Retina backing-store pixels are already handled by Electron.
  const [width, height] = window.getContentSize()
  const x = Math.ceil(edges[0] * zoom), y = Math.ceil(edges[1] * zoom)
  const right = Math.floor(edges[2] * zoom), bottom = Math.floor(edges[3] * zoom)
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || x < 0 || y < 0 ||
      right > width! || bottom > height! || right <= x || bottom <= y) return null
  const crop: AppCaptureRect = { x, y, width: right - x, height: bottom - y }
  return { crop, zoom, edges }
}
