import { guideActionsGoalCreate, guideActionsSettings, guideActionsToolkit,
  guideActionsToolkitCreate, guideActionsToolkitInstall, guideActionsToolkitRun, guideActionsToolkitStop, guideActionsToolkitWatch } from './generated/agentmux-guides.js'
import { guideText } from './guide-text.js'
export const AGENTMUX_SETTINGS_RESOURCE_GUIDE = /* @__PURE__ */ guideText(guideActionsSettings)

export const AGENTMUX_TOOLKIT_GUIDE = /* @__PURE__ */ guideText(guideActionsToolkit)

export const AGENTMUX_GOAL_CREATE_GUIDE = /* @__PURE__ */ guideText(guideActionsGoalCreate)

export function toolkitGuide(path: string): string {
  switch (path) {
    case 'toolkit': return AGENTMUX_TOOLKIT_GUIDE
    case 'toolkit.create': return guideText(guideActionsToolkitCreate)
    case 'toolkit.install': return guideText(guideActionsToolkitInstall)
    case 'toolkit.run': return guideText(guideActionsToolkitRun)
    case 'toolkit.stop': return guideText(guideActionsToolkitStop)
    case 'toolkit.watch': return guideText(guideActionsToolkitWatch)
    default: return ''
  }
}
