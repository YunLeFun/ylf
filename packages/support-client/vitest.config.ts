import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'
import { supportArtworkPlugin } from './scripts/artwork-plugin.mjs'

export default defineConfig({
  plugins: [vue(), supportArtworkPlugin()],
  test: {
    environment: 'node',
  },
})
