import { resolve } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vue()],
  build: {
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: {
        index: resolve(import.meta.dirname, 'src/index.ts'),
        headless: resolve(import.meta.dirname, 'src/headless.ts'),
        admin: resolve(import.meta.dirname, 'src/admin.ts'),
      },
      formats: ['es'],
      fileName: (_format, entryName) => `${entryName}.mjs`,
    },
    rollupOptions: {
      external: ['vue', '@yunlefun/comments'],
      output: {
        assetFileNames: assetInfo => (
          assetInfo.names?.some(n => n.endsWith('.css')) ? 'style.css' : 'assets/[name][extname]'
        ),
      },
    },
  },
})
