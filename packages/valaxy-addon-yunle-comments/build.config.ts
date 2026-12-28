import { defineBuildConfig } from 'unbuild'

export default defineBuildConfig({
  entries: ['src/index', 'src/headless'],
  declaration: 'node16',
  clean: true,
})
