import type { FileDiagramRequest, FileDiagramResult } from '../protocols/diagram'

/** Called only in a disposable private WebContents, never in the App Renderer. */
export async function render(request: FileDiagramRequest): Promise<FileDiagramResult> {
  const { default: mermaid } = await import('mermaid')
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: request.theme === 'dark' ? 'dark' : 'default',
    htmlLabels: false, flowchart: { htmlLabels: false },
    // Rounded nodes also use the sketch renderer. Keep repeated copies and saves identical.
    handDrawnSeed: 1,
    // Mermaid fades both the SVG label rectangle and the light theme's fill.
    // Keep its measured padding and cover the path only inside that rectangle.
    themeVariables: { edgeLabelBackground: request.theme === 'dark' ? '#383838' : '#f5f5f5' },
    themeCSS: '.edgeLabel .label rect.background { opacity: 1; rx: 3px; }',
    // Diagram frontmatter cannot relax the host's execution/resource policy.
    secure: ['securityLevel', 'startOnLoad', 'htmlLabels', 'secure', 'maxTextSize', 'maxEdges'] })
  try {
    const result = await mermaid.render('diagram-preview', request.content)
    return { id: request.id, svg: result.svg }
  } catch (error) {
    return { id: request.id, svg: '', error: error instanceof Error ? error.message : String(error) }
  }
}
