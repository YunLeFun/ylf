import { resolve } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { supportArtworkPlugin } from './scripts/artwork-plugin.mjs'

export default defineConfig({
  plugins: [vue(), supportArtworkPlugin()],
  build: {
    emptyOutDir: false,
    cssCodeSplit: false,
    lib: {
      entry: {
        vue: resolve(import.meta.dirname, 'src/vue/index.ts'),
      },
      formats: ['es'],
      fileName: () => 'vue.mjs',
    },
    rollupOptions: {
      external: ['vue'],
      output: {
        assetFileNames: assetInfo => (
          assetInfo.names?.some(name => name.endsWith('.css')) ? 'vue.css' : 'assets/[name][extname]'
        ),
      },
    },
  },
})
