import { guideActionsToolkit,
  guideActionsToolkitCreate, guideActionsToolkitInstall, guideActionsToolkitRun, guideActionsToolkitStop, guideActionsToolkitWatch } from './generated/agentmux-guides.js'
import { guideText } from './guide-text.js'

export function toolkitGuide(path: string): string {
  switch (path) {
    case 'toolkit': return guideText(guideActionsToolkit)
    case 'toolkit.create': return guideText(guideActionsToolkitCreate)
    case 'toolkit.install': return guideText(guideActionsToolkitInstall)
    case 'toolkit.run': return guideText(guideActionsToolkitRun)
    case 'toolkit.stop': return guideText(guideActionsToolkitStop)
    case 'toolkit.watch': return guideText(guideActionsToolkitWatch)
    default: return ''
  }
}
