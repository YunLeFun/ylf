import { defineBuildConfig } from 'unbuild'

export default defineBuildConfig({
  entries: ['src/index', 'src/catalog', 'src/server', 'src/feishu', 'src/cli'],
  declaration: 'node16',
  clean: true,
  // dist/vue.mjs, dist/vue.css, and dist/vue/index.d.ts are emitted by vite + vue-tsc right after unbuild.
  failOnWarn: false,
})
