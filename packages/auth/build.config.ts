import { defineBuildConfig } from 'unbuild'

export default defineBuildConfig({
  entries: [
    './src/index',
    './src/protocol',
    './src/client',
    './src/session',
    './src/server',
  ],
  declaration: true,
  clean: true,
  rollup: {
    emitCJS: true,
  },
})
