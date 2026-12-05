import { createElement, useLayoutEffect } from 'react'
import { vi } from 'vitest'
import * as Placement from '../../src/renderer/src/components/FocusPlacementCard'

/** Count committed placements, including placeholders, without replacing their DOM or refs. */
export function observeFocusCardCommits(onCommit: (key: string) => void) {
  const original = Placement.FocusPlacementCard
  vi.spyOn(Placement, 'FocusPlacementCard').mockImplementation(function MeasuredCard(props) {
    useLayoutEffect(() => { onCommit(props.cardKey) })
    return createElement(original, props)
  })
}
