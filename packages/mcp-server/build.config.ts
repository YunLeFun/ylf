import { defineBuildConfig } from 'unbuild'

export default defineBuildConfig({
  entries: [
    './src/index',
    './src/auth',
    './src/cards',
    './src/mutations',
  ],
  declaration: true,
  clean: true,
  rollup: {
    emitCJS: true,
  },
})
