import { defineBuildConfig } from 'unbuild'

export default defineBuildConfig({
  entries: [
    './src/index',
    './src/auth',
    './src/cards',
  ],
  declaration: true,
  clean: true,
  rollup: {
    emitCJS: true,
  },
})
