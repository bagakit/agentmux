// Only the native transports used by the mounted reading and export surfaces are provided.
const port = (window as any).blockPngPort
export const api = { files: { renderDiagram: port.render, cancelDiagram: port.cancel }, ui: {
  exportScreenshot: port.save, writeClipboardImage: port.copy, writeClipboardText: async () => {}
} }
