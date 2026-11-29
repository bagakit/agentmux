import type { SurveyPageOpening } from '../lib/survey-system-page'
import { SurfaceState } from './SurfaceState'

export function SurveyOpeningPage({ opening, modulePending }: { opening: SurveyPageOpening; modulePending?: boolean }) {
  const site = URL.parse(opening.url)?.hostname
  return <SurfaceState data-survey-opening-page="" data-browser-module-pending={modulePending ? '' : undefined} role="status" title="Opening webpage" description={site || 'Local webpage'} />
}
