import { mergeConfig } from 'vitest/config'
import meshHome from './mesh-home.config.mts'

export default mergeConfig(meshHome, { test: { testNamePattern: 'settings observation' } })
