import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fileSource from '../file-save-recovery/vitest.config.mts'

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  define: fileSource.define,
  resolve: fileSource.resolve,
  plugins: [react()],
})
