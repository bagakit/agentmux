import { fileTypeIconId, semanticIconComponent, type SemanticIconComponent } from '@agentmux/client-ui/icons'

export function getFileTypeIcon(filePath: string | undefined | null): SemanticIconComponent {
  return semanticIconComponent(fileTypeIconId(filePath))
}
