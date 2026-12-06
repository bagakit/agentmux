import type { NativeImage } from 'electron'
import { projectAppearance as readProject, type ProjectIconDecoder } from '@agentmux/host/project-appearance'

/** Share the original Host discovery and publication limits. Only decoding is native to Desktop. */
export function projectAppearance(root: string, createImage: (bytes: Buffer) => NativeImage, home?: string) {
  const decode: ProjectIconDecoder = (bytes, _mime, source, target) => {
    const image = createImage(bytes)
    if (image.isEmpty()) return null
    const decoded = image.getSize()
    if (decoded.width !== source.width || decoded.height !== source.height) return null
    return image.resize({ ...target, quality: 'best' }).toPNG()
  }
  return readProject(root, decode, home)
}
