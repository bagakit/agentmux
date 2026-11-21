import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { BrowserPresentationStage, useBrowserPresentationCapture } from '../../../src/renderer/src/components/BrowserPresentationStage'

declare global { interface Window { agentReturn: any } }
let setState: (next: any) => void
function Fixture() {
  const [state, update] = useState<any>(null)
  setState = update
  return state ? <Page key={state.id} state={state} /> : <p>Private presentation fixture ready</p>
}
function Page({ state }: { state: any }) {
  const media = useBrowserPresentationCapture(state.id)
  return <><header><strong>Survey · original Agent-owned {state.protocol} page</strong><span>{state.inputSelected === false ? 'Agent-first · passive Viewer' : state.visible ? 'Survey visible' : 'Focus hidden'}</span></header>
    <main className="workbench-region" style={{ display: state.visible ? 'block' : 'none', ...state.viewerSize }}>
      <BrowserPresentationStage browserId={state.id} navigationId={state.navigationId} blocked={false} inputSelected={state.inputSelected ?? true}
        control={state.control} media={media} presentation={{ occurrence: { presentationId: `survey:${state.id}`,
          surface: 'survey', location: { displayWorkspaceId: 'private-workspace', groupId: 'private-group', tabId: state.id, regionId: `region:${state.id}` } },
          stageHostId: 'survey-stage', visible: state.visible, active: true, yieldToFocusRing: false,
          target: { surface: 'survey' } as any }} />
    </main>{state.passive && <section className="workbench-region" style={{ height: 180, margin: '0 24px', ...state.passiveSize }}>
      <BrowserPresentationStage browserId={state.id} navigationId={state.navigationId} blocked={false} inputSelected={false}
        control={state.control} media={media} presentation={{ occurrence: { presentationId: `passive:${state.id}`,
          surface: 'survey', location: { displayWorkspaceId: 'private-workspace', groupId: 'private-group', tabId: state.id, regionId: `region:${state.id}` },
          ...(state.passiveLayoutHost ? { layoutHost: true } : {}) },
          stageHostId: 'passive-stage', visible: true, active: false, yieldToFocusRing: false,
          target: { surface: 'survey' } as any }} />
    </section>}<footer>Actual BrowserPresentationStage · original display-media frames · no OS focus claim</footer></>
}
createRoot(document.getElementById('root')!).render(<Fixture />)
window.agentReturn = {
  show: (state: any) => flushSync(() => setState(state)),
  nextPaint: () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve({ at: performance.now(), hidden: document.hidden, visibilityState: document.visibilityState })))),
  facts: (presentationId?: string) => {
    const stage = Array.from(document.querySelectorAll('[data-native-browser-stage]')).find(node => node.getBoundingClientRect().height > 0 &&
      (!presentationId || node.getAttribute('data-browser-presentation-id') === presentationId))
    const video = stage?.querySelector('video')
    let pixel: number[] | null = null
    if (video && video.readyState >= 2 && video.videoWidth > 0) {
      const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight
      canvas.getContext('2d')!.drawImage(video, 0, 0)
      pixel = Array.from(canvas.getContext('2d')!.getImageData(100, 100, 1, 1).data)
    }
    const rect = stage?.getBoundingClientRect(), cover = rect ? document.elementsFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2).map(node => ({ tag: node.tagName, class: node.className, id: node.id })) : []
    return { text: document.body.innerText, document: { hidden: document.hidden, visibilityState: document.visibilityState },
      presentationId: stage?.getAttribute('data-browser-presentation-id'), stage: rect?.toJSON(), cover, video: video ? {
      rect: video.getBoundingClientRect().toJSON(), visible: video.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
      style: { display: getComputedStyle(video).display, visibility: getComputedStyle(video).visibility, opacity: getComputedStyle(video).opacity },
      width: video.videoWidth, height: video.videoHeight, time: video.currentTime, readyState: video.readyState,
      frames: video.getVideoPlaybackQuality().totalVideoFrames, pixel,
      tracks: (video.srcObject as MediaStream | null)?.getTracks().map(t => ({ id: t.id, state: t.readyState, muted: t.muted,
        settings: t.getSettings(), constraints: t.getConstraints() }))
    } : null }
  }
}
