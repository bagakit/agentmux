import { renderAsync } from '@resvg/resvg-js'
import type { ProjectIconDecoder } from './project-icon-image.js'

/** Headless hosts use the existing static image renderer. Only the checked PNG/JPEG
 * bytes are embedded in this fixed document, never a project path or its markup. */
export const resizeProjectIcon: ProjectIconDecoder = async (bytes, mime, _source, { width, height }, signal) => {
  const size = 'width="' + width + '" height="' + height + '"'
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ' + size +
    '><image ' + size + ' xlink:href="data:' + mime + ';base64,' + bytes.toString('base64') + '"/></svg>'
  const image = await renderAsync(svg, { font: { loadSystemFonts: false } }, signal ? AbortSignal.any([signal]) : undefined)
  signal?.throwIfAborted()
  // resvg can omit an undecodable <image> and return an empty canvas.
  const pixels = image.pixels
  for (let index = 3; index < pixels.length; index += 4) if (pixels[index]) return image.asPng()
  return null
}
