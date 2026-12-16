import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {},
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          'muse-chrome': resolve('src/preload/muse-chrome.ts'),
        },
      },
    },
  },
  renderer: {
    plugins: [react()],
  },
})
