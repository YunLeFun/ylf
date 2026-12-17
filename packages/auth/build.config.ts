import { defineBuildConfig } from 'unbuild'

export default defineBuildConfig({
  entries: [
    './src/index',
    './src/ledger',
    './src/host',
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
